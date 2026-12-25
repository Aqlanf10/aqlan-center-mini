import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, browsePatients, createPatientWithDuplicateReview, doctorOwnedPatientIds, findUserByUsername, getSettings, isPeriodLocked, recordAudit, searchPatients, setPatientOpeningBalance } from "@/lib/db";
import { parseListFilter, parseListSort } from "@/lib/patient-browse";
import { openingBalanceAccess, parseOpeningInput, type OpeningInput } from "@/lib/opening-access";
import { PATIENT_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { IDEMPOTENCY_KEY_PATTERN } from "@/lib/idempotency-key";
import { validatePatient } from "@/lib/patient";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { duplicateWarning } from "@/lib/duplicates";
import { isRestrictedRole } from "@/lib/role-routes";
import { financeAccessFor } from "@/lib/finance-permissions";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const PAGE_SIZE = 25;

function identity(patient: { id: number; patientNumber: string; fullName: string; phone: string | null }) {
  const { id, patientNumber, fullName, phone } = patient;
  return { id, patientNumber, fullName, phone };
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewPatients"))) {
    return receptionPermissionDenied("canViewPatients");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
    return staffRolePermissionDenied(session.role, "canViewPatients");
  }
  const params = new URL(request.url).searchParams;
  const term = params.get("q") ?? "";

  // Match canAccessPatient: use the current doctor account and honor the explicit
  // all-patient grant before requiring its current party link. Null is the SQL
  // all-patients scope, so a missing link or failed account read must never reach it.
  let doctorPartyId: number | null = null;
  let linkedDoctor: number | null = null;
  let doctorCanViewMoney = false;
  let doctorCanViewAppointments = true;
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!user || user.isActive !== true || user.id !== session.userId
      || user.username.toLowerCase() !== session.username.toLowerCase()
      || user.role !== session.role) return denied();
    if (user.permissions?.canViewPatients === false) return staffRolePermissionDenied(session.role, "canViewPatients");
    linkedDoctor = typeof user.partyId === "number" && Number.isSafeInteger(user.partyId) && user.partyId > 0 ? user.partyId : null;
    doctorCanViewMoney = user.permissions?.canViewPatientPayments === true && linkedDoctor !== null;
    doctorCanViewAppointments = user.permissions?.canViewAppointments !== false;
    if (user.permissions?.canViewAllPatients !== true) {
      if (typeof user.partyId !== "number" || !Number.isSafeInteger(user.partyId) || user.partyId <= 0) {
        return NextResponse.json({ message: "لا يمكنك عرض المرضى دون ربط حسابك بطبيب." }, { status: 403 });
      }
      doctorPartyId = user.partyId;
    }
  }

  try {
    // Explicit server projection: finance staff never receive clinical fields,
    // even when requesting this API directly rather than through the UI.
    const identityOnly = session.role === "reception" || isRestrictedRole(session.role);

    if (term.trim()) {
      const rows = await searchPatients(term, 20, doctorPartyId);
      return NextResponse.json(identityOnly ? rows.map(identity) : rows);
    }

    // بلا كلمة بحث: صفحة من كل المرضى. الحدّ مغلق هنا لا مأخوذ من الطلب — رقم ضخم
    // في `offset` أو `limit` يجرّ الجدول كله إلى هاتف الاستقبال.
    // (PAT-1) المرشّح والترتيب على الخادم — يعملان على كل المرضى لا على الصفحة المعروضة.
    const page = Math.max(0, Math.floor(Number(params.get("page") ?? 0)) || 0);
    const filter = parseListFilter(params.get("filter"));
    const sort = parseListSort(params.get("sort"));
    const canViewMoney = session.role === "doctor" ? doctorCanViewMoney
      : session.role === "reception" ? await hasLiveReceptionPermission(session, "canViewPatientPayments")
      : session.role === "admin" ? await hasLiveStaffRolePermission(session, "canViewPatientPayments")
      : isRestrictedRole(session.role) ? financeAccessFor(session.role, session.financeAccess).viewPatientLedger : false;
    const canViewAppointments = session.role === "doctor" ? doctorCanViewAppointments
      : session.role === "reception" ? await hasLiveReceptionPermission(session, "canViewAppointments")
      : session.role === "admin" ? await hasLiveStaffRolePermission(session, "canViewAppointments") : false;
    if (filter === "debt" && !canViewMoney) return staffRolePermissionDenied(session.role, "canViewPatientPayments");
    if (filter === "no_next" && !canViewAppointments) return staffRolePermissionDenied(session.role, "canViewAppointments");
    // (PAT-3) علَمٌ بعينه — نصٌّ قصير يُقارن حرفيًّا بأعلام المريض (مُعامَلٌ لا يُلصق في SQL).
    const flag = (params.get("flag") ?? "").trim().slice(0, 30) || null;
    const { rows, total } = await browsePatients({
      offset: page * PAGE_SIZE, limit: PAGE_SIZE, filter, sort,
      doctorPartyId: filter === "debt" && session.role === "doctor" ? linkedDoctor : doctorPartyId, flag,
      today: clinicDateString(new Date(), CLINIC_TIME_ZONE),
    });
    const owned = session.role === "doctor" && canViewMoney && !doctorPartyId && linkedDoctor
      ? await doctorOwnedPatientIds(linkedDoctor, rows.map(row => row.id)).catch(() => new Set<number>()) : null;
    const visibleRows = rows.map(row => {
      if (identityOnly) return identity(row);
      const projected: Partial<typeof row> = { ...row };
      if (!canViewMoney || (owned !== null && !owned.has(row.id))) delete projected.balances;
      if (!canViewAppointments) delete projected.nextAppointment;
      return projected;
    });
    return NextResponse.json({
      // الأدوار المالية: هوية المريض فقط (عقد الأمن القائم) — لا أعمدة القائمة الإضافية.
      rows: visibleRows,
      total, page, pageSize: PAGE_SIZE, filter, sort, flag,
    });
  } catch {
    return NextResponse.json({ message: "تعذّر البحث. أعد المحاولة." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canAddPatient"))) {
    return receptionPermissionDenied("canAddPatient");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canAddPatient"))) {
    return staffRolePermissionDenied(session.role, "canAddPatient");
  }
  /* صلاحيات الوكيل المساعد: الطبيب الذي أغلق المدير عليه «إضافة مريض» لا ينشئ
     ملفات — الاستقبال والإدارة يبقى لهم الحق دائمًا. */
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!user) return denied();
    if (user.permissions && user.permissions.canAddPatient === false) {
      return NextResponse.json(
        { message: "إضافة المرضى مخفية عنك بحسب صلاحياتك." },
        { status: 403 },
      );
    }
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const validation = validatePatient((body ?? {}) as Record<string, unknown>, today);
  if (!validation.ok) {
    return NextResponse.json({ message: validation.message, field: validation.field }, { status: 400 });
  }

  const headerKeyRaw = request.headers.get("Idempotency-Key");
  const headerKey = headerKeyRaw !== null ? headerKeyRaw.trim() : null;
  if (headerKey !== null && !IDEMPOTENCY_KEY_PATTERN.test(headerKey)) {
    return NextResponse.json({ message: "مفتاح إعادة التسجيل غير صالح." }, { status: 400 });
  }
  const rawBodyRequestId = (body as Record<string, unknown> | null)?.requestId;
  let bodyKey: string | null = null;
  if (rawBodyRequestId !== undefined && rawBodyRequestId !== null) {
    if (typeof rawBodyRequestId !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(rawBodyRequestId.trim())) {
      return NextResponse.json({ message: "مفتاح إعادة التسجيل غير صالح.", field: "requestId" }, { status: 400 });
    }
    bodyKey = rawBodyRequestId.trim();
  }
  if (headerKey !== null && bodyKey !== null && headerKey !== bodyKey) {
    return NextResponse.json(
      { message: "مفتاح إعادة التسجيل في الترويسة لا يطابق معرّف الطلب في الجسم.", field: "requestId" },
      { status: 400 },
    );
  }
  const replayKey = bodyKey ?? headerKey;

  /* (DAY1 — قرار المالك) مريضٌ سابق عليه مبلغٌ من قبل النظام: يُسجَّل رصيده السابق مع
     ملفه في الطلب نفسه — يُتحقق من الصلاحية والمبلغ **قبل** إنشاء الملف فلا يولد ملفٌ
     ناقص؛ والاستقبال يضيف (إن فعّله الإعداد) والمدير يضيف ويعدّل. */
  const rawOpening = (body as Record<string, unknown> | null)?.openingBalance;
  let opening: OpeningInput | null = null;
  let openingDateSpecified = false;
  if (rawOpening && typeof rawOpening === "object" && String((rawOpening as Record<string, unknown>).amount ?? "").trim()) {
    const settings = await getSettings().catch(() => null);
    const access = openingBalanceAccess(session.role, settings?.["finance.reception_adds_opening_balance"] === "true");
    if (!access.add) {
      return NextResponse.json({ message: "تسجيل الرصيد السابق ليس من صلاحيتك — اتركه للمدير." }, { status: 403 });
    }
    const fields = rawOpening as Record<string, unknown>;
    openingDateSpecified = typeof fields.asOfDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fields.asOfDate);
    const parsed = parseOpeningInput(fields, today);
    if (!parsed.ok) return NextResponse.json({ message: parsed.message, field: "openingBalance" }, { status: 400 });
    if (await isPeriodLocked(parsed.value.asOfDate)) {
      return NextResponse.json({ message: "تاريخ الرصيد السابق في فترة مقفلة. اختر تاريخًا بعد تاريخ الإقفال." }, { status: 409 });
    }
    opening = parsed.value;
  }

  try {
    /*
     * كشف التكرار — **تحذير لا منع**.
     *
     * سجلٌّ ثانٍ لمريض موجود لا يظهر ثمنه يوم الإنشاء بل بعد شهور: تاريخٌ نصفه في
     * ملف ونصفه في آخر، ورصيدٌ منقسم فيبدو المريض غير مدين وهو مدين. ودمج ملفين
     * يحمل كلٌّ منهما فواتير ودفعات عملٌ محاسبي لا زرّ.
     *
     * ولا يُمنع الإنشاء: التوائم موجودة، والأب وابنه قد يتشاركان رقمًا. ونظامٌ يمنع
     * يعلّم الاستقبال أن تحتال عليه بنقطة في الاسم — فيصير التكرار أخفى لا أقلّ.
     * ولذلك يُرسل `confirmDuplicate` من الواجهة بعد أن يراها الموظف بعينه.
     */
    const confirmed = (body as Record<string, unknown>)?.confirmDuplicate === true;
    const registration =
      replayKey === null
        ? await createPatientWithDuplicateReview(validation.value, confirmed)
        : await createPatientWithDuplicateReview(validation.value, confirmed, {
            actor: session.username,
            actorId: session.userId,
            actorRole: session.role,
            key: replayKey,
            opening: opening
              ? {
                  amountMinor: opening.amountMinor,
                  currency: opening.currency,
                  asOfDate: opening.asOfDate,
                  note: opening.note,
                  dateSpecified: openingDateSpecified,
                }
              : null,
          });
    if (!registration.ok) {
      if ("status" in registration) {
        return NextResponse.json(
          { message: registration.message, code: registration.code },
          { status: registration.status },
        );
      }
      return NextResponse.json(
        { message: duplicateWarning(registration.duplicates), duplicates: session.role === "reception"
          ? registration.duplicates.map(({ reason, patient }) => ({ reason, patient: identity(patient) })) : registration.duplicates },
        { status: 409 },
      );
    }
    const created = registration.patient;
    const result = session.role === "reception" ? identity(created) : created;

    if (replayKey !== null) {
      if ("warning" in registration && typeof registration.warning === "string") {
        return NextResponse.json({ ...result, warning: registration.warning }, { status: 201 });
      }
      return NextResponse.json(result, { status: 201 });
    }

    // (P1-4) الإنشاء يُدقَّق بلقطته — ومع علامة إن أُكِّد رغم تحذير التكرار.
    await recordAudit({
      action: "patient.create",
      entity: "patient", entityId: created.id, entityLabel: `${created.fullName} (${created.patientNumber})`,
      details: { ...auditSnapshot(created as unknown as Record<string, unknown>, PATIENT_AUDIT_FIELDS), تأكيد_رغم_التكرار: confirmed },
      actor: session.username, actorRole: session.role,
    });
    if (opening) {
      try {
        await setPatientOpeningBalance({
          patientId: created.id, currency: opening.currency, amountMinor: opening.amountMinor,
          asOfDate: opening.asOfDate, note: opening.note, createdBy: session.username, addOnly: true,
        });
        await recordAudit({
          action: "opening_balance.set", entity: "patient", entityId: created.id, entityLabel: created.fullName,
          details: { المبلغ: opening.amountMinor, العملة: opening.currency, التاريخ: opening.asOfDate, ملاحظة: opening.note, عند_التسجيل: true },
          actor: session.username, actorRole: session.role,
        });
      } catch {
        // الملف وُلد — والرصيد يُعاد من ملفه؛ يُقال ذلك صراحةً لا يُبلَع.
        return NextResponse.json({
          ...result,
          warning: "حُفظ المريض لكن تعذّر حفظ الرصيد السابق — أضفه من ملفه ← الحساب ← «رصيد سابق».",
        }, { status: 201 });
      }
    }
    return NextResponse.json(result, { status: 201 });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ المريض. أعد المحاولة." }, { status: 500 });
  }
}
