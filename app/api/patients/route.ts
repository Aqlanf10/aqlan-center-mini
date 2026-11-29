import { intakeGuard, intakeVisible, usualIntakeRole } from "@/lib/staff-intake-authority";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, browsePatients, createPatientWithDuplicateReview, findUserByUsername, searchPatients } from "@/lib/db";
import { parseListFilter, parseListSort } from "@/lib/patient-browse";
import { parseOpeningInput, type OpeningInput } from "@/lib/opening-access";
import { IDEMPOTENCY_KEY_PATTERN } from "@/lib/idempotency-key";
import { validatePatient } from "@/lib/patient";
import { clinicDateString } from "@/lib/schedule";
import { staffActionVisible } from "@/lib/staff-access-types";
import { requireSession } from "@/lib/session";
import { duplicateWarning } from "@/lib/duplicates";
import { isRestrictedRole } from "@/lib/role-routes";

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
  const params = new URL(request.url).searchParams;
  const term = params.get("q") ?? "";

  // Match canAccessPatient: use the current doctor account and honor the explicit
  // all-patient grant before requiring its current party link. Null is the SQL
  // all-patients scope, so a missing link or failed account read must never reach it.
  let doctorPartyId: number | null = null;
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!user || user.isActive !== true || user.id !== session.userId
      || user.username.toLowerCase() !== session.username.toLowerCase()
      || user.role !== session.role) return denied();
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

    const viewVitals = staffActionVisible(session, "clinical.vitals.view", true);
    const showHistory = staffActionVisible(session, "clinical.medical-history.view", true);
    if (term.trim()) {
      const rows = await searchPatients(term, 20, doctorPartyId);
      return NextResponse.json(identityOnly ? rows.map(identity) : viewVitals ? rows : rows.map(row => ({...row, medicalAlert:null})));
    }

    // بلا كلمة بحث: صفحة من كل المرضى. الحدّ مغلق هنا لا مأخوذ من الطلب — رقم ضخم
    // في `offset` أو `limit` يجرّ الجدول كله إلى هاتف الاستقبال.
    // (PAT-1) المرشّح والترتيب على الخادم — يعملان على كل المرضى لا على الصفحة المعروضة.
    const page = Math.max(0, Math.floor(Number(params.get("page") ?? 0)) || 0);
    const filter = parseListFilter(params.get("filter"));
    if ((!viewVitals || !showHistory) && filter === "alert") return NextResponse.json({message:"لا تملك إذن تصفية التنبيهات الطبية."}, {status:403});
    const sort = parseListSort(params.get("sort"));
    // (PAT-3) علَمٌ بعينه — نصٌّ قصير يُقارن حرفيًّا بأعلام المريض (مُعامَلٌ لا يُلصق في SQL).
    const flag = (params.get("flag") ?? "").trim().slice(0, 30) || null;
    const { rows, total } = await browsePatients({
      offset: page * PAGE_SIZE, limit: PAGE_SIZE, filter, sort, doctorPartyId, flag,
      today: clinicDateString(new Date(), CLINIC_TIME_ZONE),
    });
    return NextResponse.json({
      // الأدوار المالية: هوية المريض فقط (عقد الأمن القائم) — لا أعمدة القائمة الإضافية.
      rows: identityOnly ? rows.map(identity) : viewVitals && showHistory ? rows : rows.map(row => ({...row, medicalAlert:null})),
      total, page, pageSize: PAGE_SIZE, filter, sort, flag,
    });
  } catch {
    return NextResponse.json({ message: "تعذّر البحث. أعد المحاولة." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  /* صلاحيات الوكيل المساعد: الطبيب الذي أغلق المدير عليه «إضافة مريض» لا ينشئ
     ملفات — الاستقبال والإدارة يبقى لهم الحق دائمًا. */
  const actor = session.role === "doctor" ? await findUserByUsername(session.username).catch(() => null) : null;
  if (session.role === "doctor" && !actor) return denied();
  const standard = usualIntakeRole(session.role) && (session.role !== "doctor" || actor?.permissions?.canAddPatient !== false);
  if (!intakeVisible(session, "patients.create", standard)) return NextResponse.json({ message: "لا تملك صلاحية تسجيل مريض." }, {status:403});
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  if (!standard && (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some(key => !["fullName","phone","gender","confirmDuplicate"].includes(key)))) {
    return NextResponse.json({message:"تتيح الصلاحية تسجيل الهوية الأساسية فقط."}, {status:403});
  }
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const validation = validatePatient((body ?? {}) as Record<string, unknown>, today);
  if (!validation.ok) {
    return NextResponse.json({ message: validation.message, field: validation.field }, { status: 400 });
  }

  /* (DAY1 — قرار المالك) مريضٌ سابق عليه مبلغٌ من قبل النظام: يُسجَّل رصيده السابق مع
     ملفه في الطلب نفسه — يُتحقق من الصلاحية والمبلغ **قبل** إنشاء الملف فلا يولد ملفٌ
     ناقص؛ والاستقبال يضيف (إن فعّله الإعداد) والمدير يضيف ويعدّل. */
  const key = request.headers.get("Idempotency-Key");
  if (key !== null && !IDEMPOTENCY_KEY_PATTERN.test(key))
    return NextResponse.json({ message: "مفتاح إعادة التسجيل غير صالح." }, { status: 400 });
  const rawOpening = (body as Record<string, unknown> | null)?.openingBalance;
  let opening: OpeningInput | null = null;
  let openingDateSpecified = false;
  if (rawOpening && typeof rawOpening === "object" && String((rawOpening as Record<string, unknown>).amount ?? "").trim()) {
    const fields = rawOpening as Record<string, unknown>;
    openingDateSpecified = typeof fields.asOfDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fields.asOfDate);
    const parsed = parseOpeningInput(fields, today);
    if (!parsed.ok) return NextResponse.json({ message: parsed.message, field: "openingBalance" }, { status: 400 });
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
    const registration = await createPatientWithDuplicateReview(validation.value, confirmed, {
      actor: session.username, actorId: session.userId, actorRole: session.role, key, opening, openingDateSpecified,
      authorize: intakeGuard(session, "patients.create"),
    });
    if (!registration.ok) {
      if ("status" in registration)
        return NextResponse.json({ message: registration.message }, { status: registration.status });
      if (!standard || (session.role === "doctor" && !actor?.permissions?.canViewAllPatients)) {
        return NextResponse.json({message:"قد يوجد ملف مطابق. تحقق من الهوية قبل متابعة التسجيل.",code:"duplicate-review"}, {status:409});
      }
      return NextResponse.json(
        { message: duplicateWarning(registration.duplicates), duplicates: session.role === "reception"
          ? registration.duplicates.map(({ reason, patient }) => ({ reason, patient: identity(patient) })) : registration.duplicates },
        { status: 409 },
      );
    }
    const created = registration.patient;
    const result = !standard || session.role === "reception" ? identity(created) : created;
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message}, {status:error.status});
    return NextResponse.json({ message: "تعذّر حفظ المريض. أعد المحاولة." }, { status: 500 });
  }
}
