import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  CLINIC_TIME_ZONE, closeOrthoCase, findUserByUsername, getOrthoCase, linkOrthoCasePlan, recordAdjustment,
  getPool, insertAuditRow, setOrthoPhase, setRetainer, type DbClient,
} from "@/lib/db";
import { isElasticClass, PHASE_LABEL, RETAINER_LABEL } from "@/lib/ortho";
import { clinicDateString } from "@/lib/schedule";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import type { SessionPayload } from "@/lib/auth";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const forbidden = (msg = "غير مصرّح لك بالوصول لهذه الحالة.") =>
  NextResponse.json({ message: msg }, { status: 403 });

async function maintainOrthoCase<T>(session: SessionPayload, patientId: number,
  write: (client?: DbClient) => Promise<T>, lockPatientForClosure = false): Promise<{ allowed: true; result: T } | { allowed: false }> {
  // Preserve other roles’ existing gates. A doctor’s current account row is
  // held through the matching case mutation so a completed revoke is honored.
  if (session.role !== "doctor") return { allowed: true, result: await write() };
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const current = await revalidateSessionInTransaction(session, client);
    const actor = current?.role === "doctor" ? await findUserByUsername(current.username, client) : null;
    if (!current || !actor?.permissions || actor.id !== current.userId ||
        actor.permissions.blockOrthoCaseMaintenance === true ||
        !(await hasLiveStaffRolePermission(current, "canManageOrthoCases", client))) {
      await client.query("ROLLBACK");
      return { allowed: false };
    }
    // Closure already takes this lock. Do not upgrade a shared ownership-witness
    // lock on the patient row later: simultaneous closures could deadlock.
    if (lockPatientForClosure) {
      await client.query("SELECT id FROM patients WHERE id = $1 FOR NO KEY UPDATE NOWAIT", [patientId]);
    }
    if (!await canAccessPatient(current, patientId, undefined, client, "nowait", undefined, "write")) {
      await client.query("ROLLBACK");
      return { allowed: false };
    }
    const result = await write(client);
    await client.query("COMMIT");
    return { allowed: true, result };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if ((error as { code?: string }).code === "55P03") return { allowed: false };
    throw error;
  } finally {
    client.release();
  }
}

const maintenanceDenied = () => forbidden("غير مصرّح لك بتعديل مرحلة الحالة أو المثبّت أو إغلاقها.");

/** تسجيل شدّة. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role !== "admin" && session.role !== "doctor") return forbidden("تسجيل الشدّة للطبيب والإدارة فقط.");
  if (!(await hasLiveStaffRolePermission(session, "canRecordOrthoAdjustment"))) return staffRolePermissionDenied(session.role, "canRecordOrthoAdjustment");
  const caseId = await idFrom(context);
  if (!caseId) return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400 });

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const found = await getOrthoCase(caseId, today);
  if (!found) return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404 });
  if (!(await canAccessPatient(session, found.patientId, undefined, undefined, undefined, undefined, "write"))) {
    return forbidden("غير مصرّح لك بتسجيل شدّة لهذه الحالة.");
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const doneOn = typeof source.doneOn === "string" && DATE_PATTERN.test(source.doneOn)
    ? source.doneOn : today;
  const phase = typeof source.phase === "string" && Object.prototype.hasOwnProperty.call(PHASE_LABEL, source.phase)
    ? (source.phase as keyof typeof PHASE_LABEL) : null;
  const elastics = isElasticClass(source.elastics) ? source.elastics : "none";
  const nextWeeks = Math.round(Number(source.nextWeeks ?? 4));
  if (!Number.isFinite(nextWeeks) || nextWeeks < 1 || nextWeeks > 52) {
    return NextResponse.json({ message: "المدة حتى الشدّة القادمة بين أسبوع و52 أسبوعًا." }, { status: 400 });
  }

  const text = (value: unknown, limit: number) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : null;

  try {
    const result = await recordAdjustment({
      caseId,
      visitId: Number.isInteger(Number(source.visitId)) && Number(source.visitId) > 0
        ? Number(source.visitId) : null,
      doneOn, phase,
      upperWire: text(source.upperWire, 64),
      lowerWire: text(source.lowerWire, 64),
      elastics,
      elasticNote: text(source.elasticNote, 120),
      done: text(source.done, 400),
      nextWeeks,
      note: text(source.note, 300),
      recordedBy: session.username,
      actorRole: session.role,
      actorUserId: session.userId,
    });
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: result.forbidden ? 403 : 409 });
    // (CASE-1) شدّةٌ لهذه الزيارة موجودة سلفًا (نقرة مزدوجة/إعادة محاولة): تُعاد هي ولا يُدرج صفٌّ ثانٍ.
    // (VISIT-FLOW-1) visitId: زيارة اليوم التي رُبطت بها الشدّة (أو null) — لتقول الشاشة ذلك.
    return result.created
      ? NextResponse.json({ id: result.id, visitId: result.visitId, attachedToToday: result.attachedToToday }, { status: 201 })
      : NextResponse.json({ id: result.id, existing: true, visitId: result.visitId, attachedToToday: result.attachedToToday }, { status: 200 });
  } catch {
    return NextResponse.json({ message: "تعذّر تسجيل الشدّة." }, { status: 500 });
  }
}

/** تغيير المرحلة، أو تسجيل المثبّت، أو إغلاق الحالة. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const caseId = await idFrom(context);
  if (!caseId) return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400 });

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const found = await getOrthoCase(caseId, today);
  if (!found) return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404 });
  if (!(await canAccessPatient(session, found.patientId))) {
    return forbidden("غير مصرّح لك بتعديل هذه الحالة.");
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (session.role === "reception" && (Object.keys(source).length !== 1 || !Object.hasOwn(source, "planId"))) {
    return forbidden("صلاحية الاستقبال هنا تقتصر على ربط اتفاق المريض.");
  }


  try {
    if ("responsibleDoctorId" in source) {
      if (session.role !== "admin") return forbidden("تعيين طبيب الحالة من صلاحيات الإدارة.");
      if (!(await hasLiveStaffRolePermission(session, "canAssignOrthoDoctor"))) return staffRolePermissionDenied(session.role, "canAssignOrthoDoctor");
      const doctorId = source.responsibleDoctorId;
      const expected = source.expectedResponsibleDoctorId;
      const id = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
      if (!id(doctorId) || (expected !== null && !id(expected))) {
        return NextResponse.json({ message: "اختر طبيبًا صالحًا من قائمة الأطباء." }, { status: 400 });
      }
      const db = await getPool().connect();
      try {
        await db.query("BEGIN");
        const authorized = await revalidateSessionInTransaction(session, db);
        if (authorized?.role !== "admin" || !(await hasLiveStaffRolePermission(authorized, "canAssignOrthoDoctor", db))) return forbidden("تعيين طبيب الحالة من صلاحيات الإدارة.");
        const { rows: [current] } = await db.query<{ responsible_doctor_id: number | null }>(
          "SELECT responsible_doctor_id FROM ortho_cases WHERE id = $1 AND patient_id = $2 AND status IN ('active','retention') FOR UPDATE",
          [caseId, found.patientId],
        );
        if (!current || current.responsible_doctor_id !== expected) {
          return NextResponse.json({ message: "تغيّرت الحالة. حدّث بياناتها قبل تعيين الطبيب." }, { status: 409 });
        }
        const { rows: [doctor] } = await db.query<{ name: string }>(
          "SELECT name FROM parties WHERE id = $1 AND kind = 'doctor' AND is_active FOR SHARE", [doctorId],
        );
        if (!doctor?.name.trim()) return NextResponse.json({ message: "الطبيب المحدد غير نشط أو غير موجود." }, { status: 409 });
        if (current.responsible_doctor_id !== doctorId) {
          await db.query("UPDATE ortho_cases SET responsible_doctor_id = $2 WHERE id = $1", [caseId, doctorId]);
          await insertAuditRow(db, {
            action: "ortho.responsible_doctor", entity: "ortho_cases", entityId: caseId,
            actor: authorized.username, actorRole: authorized.role,
            details: { الطبيب_السابق: current.responsible_doctor_id, الطبيب_الجديد: doctorId },
          });
        }
        await db.query("COMMIT");
        return NextResponse.json({ ok: true, doctorId, doctorName: doctor.name });
      } finally {
        try { await db.query("ROLLBACK"); } finally { db.release(); }
      }
    }
    /* (P1-B) ربط الحالة باتفاقها المالي أو فكّه — يغيّر مصدر فوترة الشدّات القادمة، فلمن يملك الخطط. */
    if ("planId" in source) {
      if (!["admin", "doctor", "reception"].includes(session.role)) {
        return forbidden("ربط حالة التقويم بالاتفاق للإدارة والطبيب والاستقبال.");
      }
      if (session.role === "reception") {
        for (const key of ["canViewPlans", "canViewPatientPayments", "canLinkOrthoAgreement"]) {
          if (!(await hasLiveStaffRolePermission(session, key))) return staffRolePermissionDenied(session.role,key);
        }
      } else if (!(await hasLiveStaffRolePermission(session,"canEditPlans")) ||
          !(await canAccessPatient(session, found.patientId, "canEditPlans", undefined, undefined, undefined, "write"))) {
        return forbidden("غير مصرّح لك بتعديل خطط العلاج لهذا المريض.");
      }
      const raw = source.planId;
      const planId = raw === null ? null : Number(raw);
      if (planId !== null && !(Number.isInteger(planId) && planId > 0)) {
        return NextResponse.json({ message: "الخطة المختارة غير صالحة." }, { status: 400 });
      }
      const linked = await linkOrthoCasePlan({ caseId, planId, actor: session.username, actorRole: session.role });
      if (!linked.ok) return NextResponse.json({ message: linked.message }, { status: linked.status });
      return NextResponse.json(linked);
    }

    if (session.role !== "admin" && session.role !== "doctor") return maintenanceDenied();
    // The doctor branch repeats current grant AND own-patient scope under its existing
    // mutation transaction; do not retire the lock-protected admission early.
    if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canManageOrthoCases"))) return staffRolePermissionDenied(session.role, "canManageOrthoCases");

    if (typeof source.phase === "string") {
      if (!Object.prototype.hasOwnProperty.call(PHASE_LABEL, source.phase)) {
        return NextResponse.json({ message: "مرحلة غير معروفة." }, { status: 400 });
      }
      const change = await maintainOrthoCase(session, found.patientId, client => setOrthoPhase(caseId, source.phase as keyof typeof PHASE_LABEL, client));
      if (!change.allowed) return maintenanceDenied();
      if (!change.result) return NextResponse.json({ message: "الحالة مغلقة أو غير موجودة." }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    if (typeof source.retainer === "string") {
      if (!Object.prototype.hasOwnProperty.call(RETAINER_LABEL, source.retainer)) {
        return NextResponse.json({ message: "نوع مثبّت غير معروف." }, { status: 400 });
      }
      const explicitOn = typeof source.retainerOn === "string" && DATE_PATTERN.test(source.retainerOn)
        ? source.retainerOn : null;
      const save = await maintainOrthoCase(session, found.patientId, client => setRetainer({
        id: caseId,
        retainer: source.retainer as keyof typeof RETAINER_LABEL,
        deliveredOn: source.retainer === "none" ? null : explicitOn ?? today,
        preserveExistingDeliveryDate: explicitOn === null,
      }, client));
      if (!save.allowed) return maintenanceDenied();
      if (!save.result) return NextResponse.json({ message: "الحالة مغلقة أو غير موجودة." }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    if (source.status === "completed" || source.status === "discontinued") {
      const status = source.status;
      const close = await maintainOrthoCase(session, found.patientId, client => closeOrthoCase({
        id: caseId,
        status,
        actor: session.username,
        note: typeof source.note === "string" ? source.note.slice(0, 300) : null,
      }, client), true);
      if (!close.allowed) return maintenanceDenied();
      if (!close.result.ok) return NextResponse.json({ message: close.result.message }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ message: "إجراء غير معروف." }, { status: 400 });
  } catch {
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء." }, { status: 500 });
  }
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role === "reception") return NextResponse.json({ message: "الملف السريري مخصّص للفريق المعالج." }, { status: 403 });
  const caseId = await idFrom(context);
  if (!caseId) return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400 });
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const found = await getOrthoCase(caseId, today);
  if (!found) return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404 });
  if (!(await canAccessPatient(session, found.patientId))) {
    return forbidden("غير مصرّح لك بالاطلاع على هذه الحالة.");
  }
  const photosVisible = await canAccessPatient(session, found.patientId, "canViewXrays");
  return NextResponse.json({
    ...found,
    photosVisible,
    adjustments: found.adjustments.map((entry) => ({ ...entry, photos: photosVisible ? entry.photos : [] })),
  });
}
