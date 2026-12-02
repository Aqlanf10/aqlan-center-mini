import { labBacklogVisible, labDirectoryVisible, labServiceDirectoryRow, labBoardCostVisible, labOperationsRole, labOrderGrants, labTrackingReceipt } from "@/lib/staff-access-lab";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createLabOrder, findUserByUsername, getSettings, labCounts, listLabNames, listLabOrders, listLabServices, listParties, recordAudit } from "@/lib/db";
import { IDEMPOTENCY_KEY_PATTERN } from "@/lib/idempotency-key";
import { clinicalLabOrder, DEFAULT_LAB_DAYS, PENDING_LAB_NAME, labToothInputProblem, parseLabTeeth } from "@/lib/lab";
import { LabOrderPricingConflict } from "@/lib/lab-order-pricing";
import { lookupLabOrderCost } from "@/lib/lab-order-cost-lookup";
import { isCurrency, parseAmount, type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { toWhatsAppNumber } from "@/lib/reminders";
import { rateFromSettings } from "@/lib/settings";
import { addDays, clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";

import { parseLabShadeSpecification } from "@/lib/lab-shades";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const url = new URL(request.url);
  if (url.searchParams.getAll("view").includes("order-cost")) return lookupLabOrderCost(session, url.searchParams);
  const summaryOnly = url.searchParams.get("summary") === "1";
  const patientIdRaw = url.searchParams.get("patientId");
  const patientId = patientIdRaw ? Number(patientIdRaw) : null;
  // Keep the existing nonzero-integer filter contract, including invalid-ID fallback.
  const patientFilter = patientId && Number.isInteger(patientId) ? patientId : null;
  // patient_id is a PostgreSQL INTEGER. These IDs previously matched no rows;
  // do not turn them into a database overflow now that filtering happens in SQL.
  const patientOutOfRange = patientFilter !== null
    && (patientFilter < -2_147_483_648 || patientFilter > 2_147_483_647);
  const withServices = url.searchParams.get("services") === "1";

  /* صلاحيات الوكيل المساعد: أسعار تكلفة المعامل من «المالية المخفية» — تُحجب
     عن الطبيب ما لم يصرّح المدير. الطلب نفسه يبقى مرئيًا: مسار العمل سريري. */
  if (!["admin", "doctor", "reception"].includes(session.role) || !await staffActionAllowed(session, "clinical.lab.view", true)) {
    return NextResponse.json({ message: "غير مصرّح بقراءة أعمال المختبر." }, { status: 403 });
  }
  const doctor = session.role === "doctor" ? await findUserByUsername(session.username).catch(() => null) : null;
  const ownScope = session.role === "doctor" && doctor?.permissions?.canViewAllPatients !== true;
  if (session.role === "doctor" && (!doctor || (ownScope && !doctor.partyId))) {
    return NextResponse.json({ message: "تعذّر التحقق من نطاق الطبيب." }, { status: 403 });
  }
  const scopeDoctorPartyId = ownScope ? doctor?.partyId ?? undefined : undefined;
  const filters = { ...(scopeDoctorPartyId ? { scopeDoctorPartyId } : {}), ...(patientFilter === null ? {} : { patientId: patientFilter }) };
  const showCosts = labBoardCostVisible(session, doctor?.permissions);
  try {
    if (summaryOnly) {
      return NextResponse.json(scopeDoctorPartyId ? await labCounts(undefined, scopeDoctorPartyId) : await labCounts());
    }
    const [rawOrders, labs, labServices] = await Promise.all([
      patientOutOfRange
        ? Promise.resolve([])
        : listLabOrders(scopeDoctorPartyId || patientFilter !== null ? filters : undefined),
      labDirectoryVisible(session) ? listLabNames(scopeDoctorPartyId) : Promise.resolve([]),
      withServices && labDirectoryVisible(session) ? listLabServices() : Promise.resolve([]),
    ]);
    const orders = showCosts ? rawOrders : rawOrders.map(clinicalLabOrder);
    return NextResponse.json({ orders, labs, ...(withServices ? { labServices: labServices.map(service => labServiceDirectoryRow(service, labBacklogVisible(session))) } : {}) });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل أعمال المختبر." }, { status: 500 });
  }
}

function labReplayConflict(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "LAB_REQUEST_KEY_REUSED" || code === "LAB_REQUEST_KEY_USED") return NextResponse.json({
    code: code.toLowerCase(), message: "استُعمل مفتاح الطلب سابقاً. راجع الطلب قبل إنشاء طلب آخر.",
  }, { status: 409 });
  return null;
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({message:"طلب غير صالح."}, {status:400});
  const { requestKey: bodyKey, ...source } = body as Record<string, unknown>;
  const headerKey = request.headers.get("Idempotency-Key");
  if ((bodyKey !== undefined && (typeof bodyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(bodyKey)))
    || (headerKey !== null && (!IDEMPOTENCY_KEY_PATTERN.test(headerKey) || (bodyKey !== undefined && bodyKey !== headerKey)))) {
    return NextResponse.json({message:"مفتاح إعادة طلب المختبر غير صالح."}, {status:400});
  }
  const key = headerKey ?? (typeof bodyKey === "string" ? bodyKey : null);
  const receipt = key ? { key, body: source } : undefined;

  const operational = new URL(request.url).searchParams.get("view") === "operations";
  if (
    !(await staffActionAllowed(session, labOrderGrants.create, labOperationsRole(session.role))) ||
    (!operational && !labOperationsRole(session.role))
  ) {
    return NextResponse.json({ message: "لا تملك صلاحية إنشاء طلب مختبر." }, { status: 403 });
  }
  if (operational) {
    const allowed = ["patientId", "visitId", "workType", "note", "toothCode"];
    if (
      !source ||
      typeof source !== "object" ||
      Array.isArray(source) ||
      Object.keys(source).some((key) => !allowed.includes(key)) ||
      !Number.isSafeInteger(source.patientId) ||
      Number(source.patientId) <= 0 ||
      !Number.isSafeInteger(source.visitId) ||
      Number(source.visitId) <= 0 ||
      typeof source.workType !== "string" ||
      !source.workType.trim() ||
      source.workType.length > 80 ||
      (source.note !== undefined && (typeof source.note !== "string" || source.note.length > 300)) ||
      (source.toothCode !== undefined &&
        (!Number.isInteger(source.toothCode) || !/^[1-4][1-8]$|^[5-8][1-5]$/.test(String(source.toothCode))))
    ) {
      return NextResponse.json({ message: "راجع رقم المريض والزيارة ونوع العمل." }, { status: 400 });
    }
    const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    try {
      const order = await createLabOrder({
        request: receipt,
        session,
        operational: true,
        patientId: Number(source.patientId),
        visitId: Number(source.visitId),
        toothCode: source.toothCode === undefined ? null : Number(source.toothCode),
        workType: source.workType.trim(),
        note: typeof source.note === "string" ? source.note.trim() : null,
        details: null,
        source: "manual",
        labName: PENDING_LAB_NAME,
        labPhone: null,
        sentDate: today,
        dueDate: addDays(today, DEFAULT_LAB_DAYS),
        status: "needed",
        partyId: null,
        costMinor: null,
        costCurrency: null,
        exchangeRate: 1,
        baseCurrency: CLINIC_BASE_CURRENCY,
        isPosted: false,
        createdBy: session.username,
        actorRole: session.role,
        doctorId: session.role === "doctor" ? session.partyId : null,
      });
      if (!order)
        return NextResponse.json({ message: "يوجد طلب سابق مرتبط بهذه الزيارة والسن." }, { status: 409 });
      return NextResponse.json(labTrackingReceipt(order), { status: order.replayed ? 200 : 201 });
    } catch (error) {
      const conflict = labReplayConflict(error);
      if (conflict) return conflict;
      const code = error instanceof Error ? error.message : "";
      if (code === "LAB_ACTION_DENIED" || code === "LAB_PATIENT_SCOPE_DENIED")
        return NextResponse.json({ message: "الزيارة أو الإجراء غير متاح." }, { status: 403 });
      return NextResponse.json(
        { message: "تعذّر التحقق من إنشاء الطلب. راجع سجل الزيارة." },
        { status: 500 },
      );
    }
  }
  const patientId = Number(source.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "اختر المريض أولًا." }, { status: 400 });
  }

  /*
   * الطلب السياقي من الإجراء (§١٩): طبيبُ التاج نفّذ الإجراء فيريد طلب المختبر
   * من الزيارة نفسها — بلا نموذج ولا اسم مختبر. يُنشأ «لم يُرسل بعد»، ومن يعمل
   * مع المختبر يكمله من لوحة الأعمال. تاريخه اليوم ومهلته الافتراضية أسبوعًا.
   */
  const visitIdRaw = Number(source.visitId);
  const visitId = Number.isInteger(visitIdRaw) && visitIdRaw > 0 ? visitIdRaw : null;
  const toothCodeRaw = Number(source.toothCode);
  const toothCode = Number.isInteger(toothCodeRaw) && toothCodeRaw > 0 ? toothCodeRaw : null;
  const quickNeeded = source.status === "needed" && visitId !== null;

  const workType = typeof source.workType === "string" ? source.workType.trim() : "";
  if (!workType || workType.length > 80) {
    return NextResponse.json({ message: "اختر نوع العمل." }, { status: 400 });
  }

  const todayISO = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

  let labName: string;
  let sentDate: string;
  let dueDate: string;
  if (quickNeeded) {
    labName = PENDING_LAB_NAME;
    sentDate = todayISO;
    dueDate = addDays(todayISO, DEFAULT_LAB_DAYS);
  } else {
    labName = typeof source.labName === "string" ? source.labName.trim() : "";
    if (!labName || labName.length > 80) {
      return NextResponse.json({ message: "اكتب اسم المختبر." }, { status: 400 });
    }
    sentDate = typeof source.sentDate === "string" ? source.sentDate : "";
    dueDate = typeof source.dueDate === "string" ? source.dueDate : "";
    if (!DATE_PATTERN.test(sentDate) || !DATE_PATTERN.test(dueDate)) {
      return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
    }
    // موعد تسليم قبل الإرسال يجعل العمل «متأخرًا» لحظة إنشائه، فيسمّم قائمة المتأخر كلها.
    if (dueDate < sentDate) {
      return NextResponse.json({ message: "موعد التسليم قبل تاريخ الإرسال." }, { status: 400 });
    }
  }

  let labPhone: string | null = null;
  if (typeof source.labPhone === "string" && source.labPhone.trim()) {
    labPhone = toWhatsAppNumber(source.labPhone) ?? source.labPhone.trim().slice(0, 30);
  }

  const details = typeof source.details === "string" && source.details.trim()
    ? source.details.trim().slice(0, 300) : null;
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;

  // تكلفة العمل اختيارية، لكن متى ذُكرت لزم معها المختبر المسجّل: تكلفةٌ بلا جهة
  // لا تصير التزامًا يُطالَب به، فتظهر العيادة رابحة وهي مدينة.
  const settings = await getSettings();
  // (TD-05) الأساس دستوري من الكود — والإعدادات لأسعار الصرف.
  const base = CLINIC_BASE_CURRENCY;

  const partyIdRaw = Number(source.partyId);
  const labParties = new Set((await listParties("lab")).map((party) => party.id));
  const partyId = Number.isInteger(partyIdRaw) && labParties.has(partyIdRaw) ? partyIdRaw : null;

  let costMinor: number | null = null;
  let costCurrency: Currency | null = null;
  let exchangeRate = 1;
  if (source.cost !== undefined && String(source.cost).trim() !== "") {
    costCurrency = isCurrency(source.costCurrency) ? source.costCurrency : base;
    costMinor = parseAmount(String(source.cost), costCurrency);
    if (costMinor === null || costMinor <= 0) {
      return NextResponse.json({ message: "اكتب تكلفة صحيحة أو اتركها فارغة." }, { status: 400 });
    }
    if (!partyId) {
      return NextResponse.json(
        { message: "اختر المختبر من قائمة الجهات لتُسجَّل التكلفة عليه." },
        { status: 400 },
      );
    }
    const rate = rateFromSettings(settings, costCurrency, base);
    if (rate === null) {
      return NextResponse.json({ message: "سعر الصرف غير مضبوط في الإعدادات." }, { status: 409 });
    }
    exchangeRate = rate;
  }

  // الترحيل المحاسبي عند الإنشاء: بند المصروف وحساباه وحالة الترحيل —
  // من نموذج الإرسال للمختبر (المسؤول المالي يحدد البند قبل الإرسال).
  const expenseCategoryIdRaw = Number(source.expenseCategoryId);
  const expenseCategoryId = Number.isInteger(expenseCategoryIdRaw) && expenseCategoryIdRaw > 0
    ? expenseCategoryIdRaw : null;
  const expenseAccountCode = typeof source.expenseAccountCode === "string" && source.expenseAccountCode.trim()
    ? source.expenseAccountCode.trim().slice(0, 10) : null;
  const payableAccountCode = typeof source.payableAccountCode === "string" && source.payableAccountCode.trim()
    ? source.payableAccountCode.trim().slice(0, 10) : null;
  const isPosted = source.isPosted !== undefined ? Boolean(source.isPosted) : true;

  const toothNumbers = typeof source.toothNumbers === "string" ? source.toothNumbers.trim() : null;
  const toothProblem = labToothInputProblem(toothNumbers, workType);
  if (toothProblem) return NextResponse.json({ message: toothProblem }, { status: 400 });
  const shadeResult = parseLabShadeSpecification(source.shadeSpecification ?? null, Object.keys(parseLabTeeth(toothNumbers)).map(Number));
  if (!shadeResult.ok) return NextResponse.json({ message: shadeResult.error }, { status: 400 });
  if (typeof source.shade === "string" && source.shade.length > 30) return NextResponse.json({ message: "رمز اللون العام أطول من الحد المسموح." }, { status: 400 });
  const submittedDoctorId = source.doctorId == null || source.doctorId === "" ? null : Number(source.doctorId);
  if (submittedDoctorId !== null && (!Number.isSafeInteger(submittedDoctorId) || submittedDoctorId <= 0)) {
    return NextResponse.json({ message: "اختر طبيبًا صحيحًا للإرسالية." }, { status: 400 });
  }
  const boundDoctorId = session.role === "doctor" && typeof session.partyId === "number" && session.partyId > 0 ? session.partyId : null;
  if (session.role === "doctor" && submittedDoctorId !== null && submittedDoctorId !== boundDoctorId) {
    return NextResponse.json({ message: "لا يمكن إرسال العمل باسم طبيب آخر من هذا الحساب." }, { status: 403 });
  }
  const doctorId = session.role === "doctor" ? boundDoctorId : submittedDoctorId;
  if (!quickNeeded && doctorId === null) {
    return NextResponse.json({ message: "حدّد الطبيب المعالج قبل إرسال العمل إلى المختبر." }, { status: 400 });
  }

  try {
    if (doctorId !== null) {
      const doctors = await listParties("doctor");
      if (!doctors.some(doctor => doctor.id === doctorId && doctor.kind === "doctor" && doctor.isActive)) {
        return NextResponse.json({ message: "الطبيب غير متاح أو غير نشط؛ حدّد طبيبًا نشطًا." }, { status: 409 });
      }
    }
    const selectedLabServiceId = Number(source.labServiceId);
    if (Number.isSafeInteger(selectedLabServiceId) && selectedLabServiceId > 0) {
      const selectedService = (await listLabServices()).find(service => service.id === selectedLabServiceId && service.isActive);
      if (!selectedService) return NextResponse.json({ message: "خدمة المختبر غير متاحة؛ أعد اختيار الخدمة." }, { status: 409 });
      const serviceProblem = labToothInputProblem(toothNumbers, selectedService.name, selectedService.code);
      if (serviceProblem) return NextResponse.json({ message: serviceProblem }, { status: 400 });
    }
    const created = await createLabOrder({
      request: receipt,
      session,
      patientId, labName, labPhone, workType, details, sentDate, dueDate, note,
      partyId, costMinor, costCurrency, baseCurrency: base, exchangeRate,
      createdBy: session.username,
      visitId, toothCode,
      source: source.source === "auto" ? "auto" : "manual",
      status: quickNeeded ? "needed" : "sent",
      /* المختبرات السنية V2: الحقول السريرية الموسّعة — تُقرأ إن وُجدت وصفتها. */
      labServiceId: Number.isInteger(Number(source.labServiceId)) && Number(source.labServiceId) > 0
        ? Number(source.labServiceId) : null,
      doctorId,
      toothNumbers,
      shadeSpecification: shadeResult.value,
      shade: typeof source.shade === "string" ? source.shade.slice(0, 30) : null,
      stumpShade: typeof source.stumpShade === "string" ? source.stumpShade.slice(0, 30) : null,
      priority: source.priority === "urgent" || source.priority === "rush" ? source.priority : "normal",
      impressionType: source.impressionType === "digital_scan" || source.impressionType === "alginate"
        || source.impressionType === "silicone" || source.impressionType === "other"
        ? source.impressionType : "physical",
      technicianName: typeof source.technicianName === "string" && source.technicianName.trim()
        ? source.technicianName.trim().slice(0, 80) : null,
      actorRole: session.role,
      /* الترحيل المحاسبي (بنود المصروفات): البند يحدد الحساب إن غاب الصريح. */
      expenseCategoryId,
      expenseAccountCode,
      payableAccountCode,
      isPosted,
    });
    if (!created) {
      // الفهرس الفريد: سنّ واحد في الزيارة طلبٌ واحد — سؤال ثانٍ للسنّ نفسه ليس خطأ
      // خادم بل عملٌ مسجّل سلفًا.
      if (visitId && toothCode) {
        return NextResponse.json(
          { message: "طلب مختبر مسجَّل سلفًا لهذا السن في هذه الزيارة." },
          { status: 409 },
        );
      }
      return NextResponse.json({ message: "تعذّر حفظ العمل." }, { status: 500 });
    }
    // (TD-06) أمر المختبر يحمل تكلفةً على الذمم — يُسجَّل من أنشأه كما يُسجَّل من مساعد AI.
    if (!receipt) await recordAudit({
      action: "lab_order.create", entity: "lab_order", entityId: String(created.id),
      entityLabel: `أمر معمل: ${created.patientName} (${created.labName})`,
      details: {
        العمل: created.workType, الموعد: created.dueDate, المصدر: source.source === "auto" ? "auto" : "manual",
        // التكلفة المحسومة فعلًا (قد تُشتق من جدول تسعير المختبر حين لا تُرسَل صراحةً).
        ...(created.costMinor != null ? { التكلفة: created.costMinor, العملة: created.costCurrency ?? null } : {}),
      },
      actor: session.username, actorRole: session.role,
    });
    // A concurrent retry can wait for the first transaction. Recheck disclosure against the current account.
    const current = receipt ? await requireSession() : session;
    if (!current || current.userId !== session.userId || current.username !== session.username || current.role !== session.role) return denied();
    const { replayed, ...order } = created;
    const status = replayed ? 200 : 201;
    if (!await staffActionAllowed(current,"clinical.lab.view",true)) return NextResponse.json(labTrackingReceipt(order),{status});
    const reader = current.role === "doctor" ? await findUserByUsername(current.username) : null;
    const costs = labBoardCostVisible(current, reader?.permissions);
    return NextResponse.json(costs ? order : clinicalLabOrder(order), { status });

  } catch (error) {
    const conflict = labReplayConflict(error);
    if (conflict) return conflict;
    if (["LAB_ACTION_DENIED","LAB_PATIENT_SCOPE_DENIED"].includes((error as Error).message)) return NextResponse.json({ message: "الملف غير متاح." }, { status: 403 });
    if (error instanceof LabOrderPricingConflict) {
      return NextResponse.json({ code: error.code, message: error.message }, { status: 409 });
    }
    // المريض المحذوف أو غير الموجود يسقط على قيد المفتاح الأجنبي.
    return NextResponse.json({ message: "تعذّر حفظ العمل. تأكد من المريض وأعد المحاولة." }, { status: 500 });
  }
}
