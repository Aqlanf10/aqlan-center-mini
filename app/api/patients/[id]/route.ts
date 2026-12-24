import { getAssistantPatientFile } from "@/lib/assistant-patient-file";
import { receptionRead } from "./reception-read";
import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { patientAppointmentsResponse } from "@/lib/patient-appointments-response";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import * as dbModule from "@/lib/db";
import {
  CLINIC_TIME_ZONE,
  deletePatientCascade,
  doctorOwnsPatient, patientHasVisitToday,
  findUserByUsername,
  getPatientFile,
  getSettings,
  recordAudit,
  updatePatient,
} from "@/lib/db";
import { PATIENT_AUDIT_FIELDS, auditChanges } from "@/lib/audit-diff";
import { validatePatient, type Patient } from "@/lib/patient";
import { isPreferredChannel, normalizePatientEmail, normalizePatientFlags, parseFlagList } from "@/lib/patient-identity";
import { isAdmin } from "@/lib/roles";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

function readId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function loadPatientForPatch(id: number): Promise<Patient | null> {
  let reader: typeof dbModule.getPatient | undefined;
  try {
    reader = dbModule.getPatient;
  } catch {
    reader = undefined;
  }
  if (typeof reader === "function") {
    return reader(id);
  }
  const file = await getPatientFile(id);
  return file?.patient ?? null;
}

type LookedUpUser = Awaited<ReturnType<typeof findUserByUsername>>;

/** عزل الطبيب (§٣٩): طبيبٌ مربوطٌ لا يفتح ملفًا ليس من مرضاه — والفحص في الخادم.
 * صلاحيات الوكيل المساعد: منحه المدير «عرض جميع المرضى» يرفع الحجب عنه. */
async function doctorBlocked(
  patientId: number,
  session: SessionPayload,
  skipAllGrant = false,
  prefetchedDoctorUser?: LookedUpUser,
): Promise<string | null> {
  /* (P0-F) المساعد السريري: ملفات مرضى زيارات اليوم وحدها. */
  if (session.role === "assistant") {
    return (await patientHasVisitToday(patientId).catch(() => false)) ? null : "المساعد السريري يرى مرضى زيارات اليوم وحدهم.";
  }
  if (session.role === "doctor") {
    const user =
      prefetchedDoctorUser !== undefined
        ? prefetchedDoctorUser
        : await findUserByUsername(session.username).catch(() => null);
    // A second lookup must fail closed; never fall back to a stale signed party
    // association if the current account is missing, inactive or no longer linked.
    if (!user || !user.isActive) return "انتهت الجلسة. سجّل الدخول من جديد.";
    const doctorPartyId = user.partyId;
    if (!doctorPartyId) {
      return "حساب الطبيب غير مرتبط بجهة سريرية معتمدة. تواصل مع إدارة المركز.";
    }
    // An all-patients grant changes scope, not the requirement for a current clinician association.
    if (!skipAllGrant && user.permissions?.canViewAllPatients) return null;
    const owns = await doctorOwnsPatient(doctorPartyId, patientId).catch(() => false);
    if (!owns) return "هذا الملف ليس من مرضاك.";
  }
  return null;
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const privateHeaders = { "Cache-Control": "private, no-store" };
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers: privateHeaders });
  const { id: rawId } = await context.params;
  const query = new URL(_request.url).searchParams;
  const mode = query.get("projection");
  if (
    mode === "reception" ||
    mode === "reception-money" ||
    mode === "reception-booking" ||
    mode === "reception-summary"
  ) {
    return receptionRead(_request, session, rawId);
  }
  const id = readId(rawId);
  if (id === null) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: privateHeaders });

  // The clinical assistant uses this same URL for the chairside shell, but
  // never receives the full record. This reader proves today's scope itself.
  const projectionRequested = query.has("projection");
  if (!projectionRequested && session.role === "assistant") {
    if (!(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
      return staffRolePermissionDenied(session.role, "canViewPatients");
    }
    try {
      const shell = await getAssistantPatientFile(id);
      return NextResponse.json(shell ?? { message: "المساعد السريري يرى مرضى زيارات اليوم وحدهم." },
        { status: shell ? 200 : 403, headers: privateHeaders });
    } catch {
      return NextResponse.json({ message: "تعذّر التحقق من ملف زيارة اليوم." }, { status: 500, headers: privateHeaders });
    }
  }
  // Other roles must use an explicit scope-limited projection.
  if (!projectionRequested && session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "الملف السريري الكامل متاح فقط للطبيب المخوّل والإدارة؛ استخدم واجهات المواعيد أو التحصيل المصرّح بها." },
      { status: 403, headers: privateHeaders },
    );
  }

  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
    return staffRolePermissionDenied(session.role, "canViewPatients");
  }
  const blocked = await doctorBlocked(id, session);
  if (blocked) {
    return NextResponse.json({ message: blocked }, { status: blocked.includes("جلسة") ? 401 : 403, headers: privateHeaders });
  }

  // The existing patient authorization runs first. This explicit, bounded read mode
  // never invokes the full patient/financial file and does not change ordinary GET.
  if (projectionRequested) {
    return patientAppointmentsResponse(_request, session, rawId);
  }

  try {
    const file = await getPatientFile(id);
    if (!file) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: privateHeaders });
    return NextResponse.json(file, { headers: privateHeaders });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل ملف المريض." }, { status: 500, headers: privateHeaders });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (id === null) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });

  /* صلاحيات الوكيل المساعد: تعديل بيانات المريض بابٌ يغلقه المدير على من يشاء،
     والعزل يبقى قائمًا حتى على من أُذن له بالعرض — الرؤية شيء والكتابة شيء. */
  let prefetchedDoctorUser: LookedUpUser | undefined;
  if (session.role === "doctor") {
    prefetchedDoctorUser = await findUserByUsername(session.username).catch(() => null);
    if (!prefetchedDoctorUser) return denied();
    if (prefetchedDoctorUser.permissions && prefetchedDoctorUser.permissions.canEditPatient === false) {
      return NextResponse.json(
        { message: "تعديل بيانات المرضى مخفي عنك بحسب صلاحياتك." },
        { status: 403 },
      );
    }
  }

  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canEditPatient"))) {
    return staffRolePermissionDenied(session.role, "canEditPatient");
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewPatients"))) {
    return receptionPermissionDenied("canViewPatients");
  }
  const blocked = await doctorBlocked(id, session, true, prefetchedDoctorUser);
  if (blocked) {
    return NextResponse.json({ message: blocked }, { status: blocked.includes("جلسة") ? 401 : 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  // التعديل يمرّ من نفس تحقّق الإنشاء: قاعدتان مختلفتان للاسم أو سنة الميلاد تعنيان
  // أن ما يُرفض عند الإنشاء يدخل من باب التعديل.
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const currentPatient = await loadPatientForPatch(id).catch(() => null);
  if (!currentPatient) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404 });

  if (session.role === "reception") {
    if (
      source.medicalAlert !== undefined &&
      String(source.medicalAlert ?? "") !== String(currentPatient.medicalAlert ?? "")
    ) {
      return NextResponse.json(
        { message: "التنبيه الطبي السريري خارج صلاحيات الاستقبال." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (
      source.note !== undefined &&
      String(source.note ?? "") !== String(currentPatient.note ?? "")
    ) {
      return NextResponse.json(
        { message: "الملاحظة السريرية في ملف المريض خارج صلاحيات الاستقبال." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const nameChanged =
      source.fullName !== undefined &&
      String(source.fullName).trim() !== currentPatient.fullName.trim();
    if (nameChanged && !(await hasLiveReceptionPermission(session, "canEditPatientName"))) {
      return receptionPermissionDenied("canEditPatientName");
    }
    const adminFieldsChanged =
      (source.phone !== undefined && String(source.phone ?? "") !== String(currentPatient.phone ?? "")) ||
      (source.altPhone !== undefined && String(source.altPhone ?? "") !== String(currentPatient.altPhone ?? "")) ||
      (source.gender !== undefined && String(source.gender ?? "") !== String(currentPatient.gender ?? "")) ||
      (source.birthYear !== undefined && String(source.birthYear ?? "") !== String(currentPatient.birthYear ?? "")) ||
      (source.birthDate !== undefined && String(source.birthDate ?? "") !== String(currentPatient.birthDate ?? "")) ||
      (source.address !== undefined && String(source.address ?? "") !== String(currentPatient.address ?? "")) ||
      (source.guardianName !== undefined && String(source.guardianName ?? "") !== String(currentPatient.guardianName ?? "")) ||
      (source.guardianPhone !== undefined && String(source.guardianPhone ?? "") !== String(currentPatient.guardianPhone ?? "")) ||
      (source.nationalId !== undefined && String(source.nationalId ?? "") !== String(currentPatient.nationalId ?? "")) ||
      (source.referralSource !== undefined && String(source.referralSource ?? "") !== String(currentPatient.referralSource ?? "")) ||
      (source.referredBy !== undefined && String(source.referredBy ?? "") !== String(currentPatient.referredBy ?? "")) ||
      source.email !== undefined ||
      source.preferredChannel !== undefined ||
      source.flags !== undefined;
    if ((adminFieldsChanged || !nameChanged) && !(await hasLiveReceptionPermission(session, "canEditPatient"))) {
      return receptionPermissionDenied("canEditPatient");
    }
  }

  const merged = {
    fullName: source.fullName ?? currentPatient.fullName,
    phone: source.phone ?? currentPatient.phone ?? "",
    altPhone: source.altPhone ?? currentPatient.altPhone ?? "",
    gender: source.gender ?? currentPatient.gender,
    birthYear: source.birthYear ?? currentPatient.birthYear ?? "",
    address: source.address ?? currentPatient.address ?? "",
    medicalAlert: source.medicalAlert ?? currentPatient.medicalAlert ?? "",
    note: source.note ?? currentPatient.note ?? "",
    /* (P2-8) تعديل سنة الميلاد وحدها يُسقط تاريخًا كاملًا لم يعد يوافقها — لا يُترك
       الملف بتاريخين متناقضين ولا يُرفض تعديلٌ صحيح. */
    birthDate: source.birthDate !== undefined
      ? source.birthDate
      : source.birthYear !== undefined && currentPatient.birthDate
        && Number(currentPatient.birthDate.slice(0, 4)) !== Number(source.birthYear)
        ? "" : currentPatient.birthDate ?? "",
    guardianName: source.guardianName ?? currentPatient.guardianName ?? "",
    guardianPhone: source.guardianPhone ?? currentPatient.guardianPhone ?? "",
    nationalId: source.nationalId ?? currentPatient.nationalId ?? "",
    referralSource: source.referralSource ?? currentPatient.referralSource ?? "",
    referredBy: source.referredBy ?? currentPatient.referredBy ?? "",
  };

  const validation = validatePatient(merged, today);
  if (!validation.ok) {
    return NextResponse.json({ message: validation.message, field: validation.field }, { status: 400 });
  }

  /* (PAT-3) البريد والقناة المفضّلة والأعلام — تُحدَّث فقط إن أُرسلت. */
  const identity: { email?: string | null; preferredChannel?: "whatsapp" | "sms" | "email" | "call" | null; flags?: string[] } = {};
  if (source.email !== undefined) {
    const email = normalizePatientEmail(source.email);
    if (!email.ok) return NextResponse.json({ message: email.message, field: "email" }, { status: 400 });
    identity.email = email.email;
  }
  if (source.preferredChannel !== undefined) {
    if (source.preferredChannel !== null && source.preferredChannel !== "" && !isPreferredChannel(source.preferredChannel)) {
      return NextResponse.json({ message: "القناة المفضّلة: واتساب أو رسالة نصية أو بريد أو اتصال.", field: "preferredChannel" }, { status: 400 });
    }
    identity.preferredChannel = isPreferredChannel(source.preferredChannel) ? source.preferredChannel : null;
  }
  if (source.flags !== undefined) {
    const settings = await getSettings().catch(() => null);
    if (!settings) return NextResponse.json({ message: "تعذّر قراءة قائمة الأعلام. أعد المحاولة." }, { status: 500 });
    const flags = normalizePatientFlags(source.flags, parseFlagList(settings["patients.flags"]), currentPatient.flags ?? []);
    if (!flags.ok) return NextResponse.json({ message: flags.message, field: "flags" }, { status: 400 });
    identity.flags = flags.flags;
  }

  try {
    const updated = await updatePatient(id, { ...validation.value, ...identity });
    if (!updated) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404 });
    // (P1-4) ما تغيّر فقط، بقيمته قبل وبعد — «من غيّر هاتف هذا المريض؟» له جواب.
    const changes = auditChanges(
      currentPatient as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>,
      PATIENT_AUDIT_FIELDS,
    );
    if (Object.keys(changes).length > 0) {
      await recordAudit({
        action: "patient.update",
        entity: "patient", entityId: id, entityLabel: `${updated.fullName} (${updated.patientNumber})`,
        details: changes,
        actor: session.username, actorRole: session.role,
      });
    }
    if (session.role === "reception") {
      const { id, fullName, patientNumber, phone } = updated;
      return NextResponse.json({ id, fullName, patientNumber, phone }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ التعديل. أعد المحاولة." }, { status: 500 });
  }
}

/* حذف ملف المريض نهائيًا بكل سجلاته — المدير وحده: يمحو الزيارات والمواعيد
 * والفواتير والدفعات والخطط والأشعة وأعمال المعمل في معاملة واحدة، ويترك
 * صورةً كاملة في سجل التدقيق. التأكيد بالإجابة برقم الملف نفسه من الواجهة. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return NextResponse.json(
      { message: "حذف ملفات المرضى للمدير وحده." },
      { status: 403 },
    );
  }
  if (!(await hasLiveStaffRolePermission(session, "canDeletePatient"))) {
    return staffRolePermissionDenied(session.role, "canDeletePatient");
  }
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (id === null) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });

  /* عزلة الطبيب تسري حتى على العرض، فتسري على الحذف من باب أولى — لكن الحذف
   * مديريّ أصلًا، والفحص صمّام إضافي. */
  const blocked = await doctorBlocked(id, session, true);
  if (blocked) {
    return NextResponse.json({ message: blocked }, { status: blocked.includes("جلسة") ? 401 : 403 });
  }

  let reason: string | null = null;
  let confirmNumber: string | null = null;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const source = (body ?? {}) as Record<string, unknown>;
    if (typeof source.reason === "string" && source.reason.trim()) {
      reason = source.reason.trim().slice(0, 300);
    }
    if (typeof source.confirmPatientNumber === "string") {
      confirmNumber = source.confirmPatientNumber.trim();
    }
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    /* الجسم فارغ — يُرفض التحذير أدناه */
  }

  /* تأكيد صارم: رقم الملف نفسه — حذف سجلٍ كامل بضغطة عابرة كارثةٌ لا تُدار. */
  const file = await getPatientFile(id).catch(() => null);
  if (!file) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404 });
  if (confirmNumber !== file.patient.patientNumber) {
    return NextResponse.json(
      { message: "تأكيد الحذف يتطلب كتابة رقم ملف المريض نفسه." },
      { status: 400 },
    );
  }

  try {
    const result = await deletePatientCascade(id, {
      actor: session.username,
      actorRole: session.role,
      reason,
    });
    if (!result.ok) {
      if (result.reason === "has_financial_history") {
        return NextResponse.json({
          message: "هذا الملف له أثر مالي (دفعات/فواتير/رصيد افتتاحي/حركات مخزون/التزامات أعمال معمل أو صرفها) لا يجوز محوه — السجل المالي يبقى شاهدًا، والتصحيح بأحداث معاكسة، وأي محو قانوني/GDPR مستقبلًا workflow منفصل مصرَّح ومدقَّق.",
          counts: result.counts ?? {},
        }, { status: 409 });
      }
      if (result.reason === "has_clinical_history") {
        return NextResponse.json({
          message: "هذا الملف يحمل سجلًّا طبيًّا (زيارات موقّعة/أشعة ومستندات/سيفالو/تقويم/تشخيصات/وصفات/إحالات/تاريخ طبي وعلامات حيوية) يجب حفظه — لا يُحذف. الحذف متاحٌ فقط لملفٍّ سُجّل خطأً بلا سجلٍّ طبي.",
          counts: result.counts ?? {},
        }, { status: 409 });
      }
      return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404 });
    }
    return NextResponse.json({
      message: `حُذف ملف «${file.patient.fullName}» بكل سجلاته وسُجّل الحذف في التدقيق.`,
      counts: result.counts ?? {},
    });
  } catch {
    return NextResponse.json(
      { message: "تعذّر حذف الملف — أعد المحاولة أو راجع سجل التدقيق." },
      { status: 500 },
    );
  }
}
