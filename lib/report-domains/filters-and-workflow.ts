import {
  commissionDetailReport, ensureSchema, getPool, getSettings, listParties, listServices,
} from "../db";
import { CLINIC_BASE_CURRENCY, CURRENCIES, isCurrency, type Currency } from "../money";
import { REFERRAL_SPECIALTY_LABEL, WORKFLOW_STATE_LABEL, type ReferralSpecialty, type WorkflowState } from "../referrals";
import { isDisbursementReport, type DisbursementReportId } from "../report-access";
import { CHAIR_EVENT_ROW_CAP, REFERRAL_HISTORY_ROW_CAP, loadChairFlow, loadInternalReferrals } from "../reports-ops";
import { PAYMENT_METHOD_LABEL } from "../reports-types";
import type {
  CompareMode, CurrencyFilter, DebtMode, DebtStatusFilter, PatientStatusFilter,
  PeriodPreset, ReportFilters, ReportOptions, ReportResult,
} from "../reports-types";
import { CATEGORY_LABEL } from "../services-catalog";
import {
  ReportInputError, countKpi, filtersLabelOf, formatArabicDate, fromUTC,
  moneyKpis, resolvePeriod, toUTC,
} from "./shared";
import type { ReportContext } from "./types";

// ─── خيارات الفلاتر ─────────────────────────────────────────────────────────

export async function reportOptions(): Promise<ReportOptions> {
  const [doctors, services, settings] = await Promise.all([
    listParties("doctor"),
    listServices(),
    getSettings(),
  ]);
  await ensureSchema();
  const receiversRes = await getPool().query<{ receiver: string | null }>(
    `SELECT DISTINCT created_by AS receiver FROM payments WHERE created_by IS NOT NULL ORDER BY created_by`,
  );
  return {
    doctors: doctors.map((party) => ({ id: party.id, name: party.name })),
    specialties: Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label })),
    services: services.map((service) => ({ id: service.id, name: service.name })),
    methods: Object.entries(PAYMENT_METHOD_LABEL).map(([value, label]) => ({ value, label })),
    receivers: receiversRes.rows.map((row) => row.receiver ?? "").filter(Boolean),
    baseCurrency: CLINIC_BASE_CURRENCY,
    clinicName: String(settings["clinic.name"] ?? "مركز الأسنان"),
  };
}

// ─── تحويل معاملات الطلب إلى فلاتر ──────────────────────────────────────────

/**
 * سقف تقني لحجم الطلب الواحد، لا حد للاحتفاظ بالتاريخ المالي.
 * يمكن طلب تاريخ أطول في نوافذ منفصلة؛ 120 شهرًا ميزانية محافظة لا ضمان أداء.
 */
const MAX_REPORT_MONTHS = 120;

/** يتحقق من التقويم والمدى قبل تحميل المالية؛ لا يقتطع أي جزء منه بصمت. */
function validateMonthRange(from: string | null | undefined, to: string | null | undefined, kind: "annual" | "movement") {
  const title = kind === "annual" ? "التقرير السنوي" : "تقرير حركة المديونية";
  const forReport = kind === "annual" ? "للتقرير السنوي" : "لتقرير حركة المديونية";
  const parseDate = (value: string | null | undefined): { date: string; month: number } => {
    const invalid = () => new ReportInputError(`أدخل تاريخي بداية ونهاية صالحين ${forReport} بصيغة YYYY-MM-DD.`);
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) throw invalid();
    const instant = toUTC(value);
    if (!Number.isFinite(instant) || fromUTC(instant) !== value) throw invalid();
    const [year, month] = value.split("-").map(Number);
    return { date: value, month: year * 12 + month - 1 };
  };
  const first = parseDate(from);
  const last = parseDate(to);
  const firstMonth = Math.min(first.month, last.month);
  const lastMonth = Math.max(first.month, last.month);
  if (lastMonth - firstMonth + 1 > MAX_REPORT_MONTHS) {
    throw new ReportInputError(
      `${title} يدعم حتى ${MAX_REPORT_MONTHS} شهرًا في الطلب الواحد. اختر فترة أقصر، ويمكن عرض التاريخ الأطول على فترات منفصلة.`,
    );
  }
  return {
    from: first.date <= last.date ? first.date : last.date,
    to: first.date <= last.date ? last.date : first.date,
    firstMonth,
    lastMonth,
  };
}

export function validateAnnualReportRange(from: string | null | undefined, to: string | null | undefined) {
  return validateMonthRange(from, to, "annual");
}

export function validateReportMonthRange(
  report: string | null, debtMode: string | null, from: string | null, to: string | null,
) {
  if (report === "annual") return validateAnnualReportRange(from, to);
  if (report === "debt" && debtMode === "movement") return validateMonthRange(from, to, "movement");
}

const EXPENSE_SELECTOR = /^[0-9a-f]{64}$/;
export function validateDisbursementDays(report: DisbursementReportId, from: string | null, to: string | null): void {
  const date = (value: string | null) => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return NaN;
    const instant = toUTC(value);
    return Number.isFinite(instant) && fromUTC(instant) === value ? instant : NaN;
  };
  const first = date(from), last = date(to);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) {
    throw new ReportInputError("اختر تاريخي بداية ونهاية صحيحين بالترتيب.");
  }
  // Count both clinic dates; two calendar years can include one leap day.
  const inclusiveDays = (last - first) / 86_400_000 + 1;
  const maxDays = report === "expense-payees" ? 731 : 366;
  if (inclusiveDays > maxDays) {
    const limit = maxDays.toLocaleString("ar-YE-u-nu-arab", { useGrouping: false });
    throw new ReportInputError(`اختر فترة لا تتجاوز ${limit} يومًا. يمكنك تصدير فترات أطول على دفعات.`);
  }
}

export function validateCustomReportRange(params: URLSearchParams) {
  const report = params.get("report");
  if (isDisbursementReport(report)) {
    for (const key of ["report", "currency", "preset", "from", "to", "expenseRecipient", "expenseCategory"]) {
      if (params.getAll(key).length > 1) throw new ReportInputError("الفلاتر المكررة غير صالحة.");
    }
    const currency = params.get("currency");
    if (currency !== null && currency !== "all" && !isCurrency(currency)) {
      throw new ReportInputError("اختر عملة صحيحة.");
    }
    if (report === "expense-payees") {
      for (const key of ["expenseRecipient", "expenseCategory"]) {
        const value = params.get(key);
        if (value !== null && !EXPENSE_SELECTOR.test(value)) throw new ReportInputError("اختيار المستفيد أو البند غير صالح.");
      }
    }
    if (params.get("preset") === "custom") validateDisbursementDays(report, params.get("from"), params.get("to"));
    return;
  }

  if (params.get("preset") === "custom") {
    validateReportMonthRange(params.get("report"), params.get("debtMode"), params.get("from"), params.get("to"));
  }
}

export function parseFilters(params: URLSearchParams, today?: string): ReportFilters {
  const presetRaw = params.get("preset") ?? (isDisbursementReport(params.get("report")) ? "today" : "this_month");
  const preset = (["today", "yesterday", "this_week", "this_month", "prev_month", "this_quarter", "this_year", "prev_year", "custom"] as const)
    .includes(presetRaw as PeriodPreset) ? (presetRaw as PeriodPreset) : "this_month";
  // فحص تواريخ الرابط الخام قبل أن يستبدل محلّل الفلاتر القيم الناقصة.
  validateCustomReportRange(params);
  const { from, to } = resolvePeriod(preset, params.get("from"), params.get("to"), today);

  const doctorIdRaw = params.get("doctorId");
  const doctorId = doctorIdRaw && /^\d+$/.test(doctorIdRaw) && Number(doctorIdRaw) > 0 ? Number(doctorIdRaw) : null;
  const patientIdRaw = params.get("patientId");
  const patientId = patientIdRaw && /^\d+$/.test(patientIdRaw) && Number(patientIdRaw) > 0 ? Number(patientIdRaw) : null;
  const serviceIdRaw = params.get("serviceId");
  const serviceId = serviceIdRaw && /^\d+$/.test(serviceIdRaw) && Number(serviceIdRaw) > 0 ? Number(serviceIdRaw) : null;

  const debtModeRaw = params.get("debtMode") ?? "outstanding";
  const debtMode = (["outstanding", "accrued", "collected", "movement"] as const).includes(debtModeRaw as DebtMode)
    ? (debtModeRaw as DebtMode) : "outstanding";

  const patientStatusRaw = params.get("patientStatus") ?? "all";
  const patientStatus = (["all", "active", "completed", "stopped"] as const).includes(patientStatusRaw as PatientStatusFilter)
    ? (patientStatusRaw as PatientStatusFilter) : "all";

  const debtStatusRaw = params.get("debtStatus") ?? "all";
  const debtStatus = (["all", "indebted", "settled", "overdue"] as const).includes(debtStatusRaw as DebtStatusFilter)
    ? (debtStatusRaw as DebtStatusFilter) : "all";

  const currencyRaw = params.get("currency") ?? "all";
  const currency: CurrencyFilter = (["all", "YER", "SAR", "USD"] as const).includes(currencyRaw as CurrencyFilter)
    ? (currencyRaw as CurrencyFilter) : "all";

  const compareRaw = params.get("compare") ?? "none";
  const compare = (["none", "prev_period", "prev_year"] as const).includes(compareRaw as CompareMode)
    ? (compareRaw as CompareMode) : "none";

  return {
    preset, from, to,
    specialty: params.get("specialty") || null,
    doctorId, patientId, serviceId,
    currency, patientStatus, debtStatus, debtMode, compare,
    method: params.get("method") || null,
    receivedBy: params.get("receivedBy") || null,
    ...(params.get("report") === "expense-payees" ? {
      expenseRecipient: params.get("expenseRecipient"),
      expenseCategory: params.get("expenseCategory"),
    } : {}),
  };
}

// ─── (Slice 7) تقارير سير العمل الجديد: تفصيل العمولات، الإحالات الداخلية، جريان الكرسي ────────────

/**
 * تفصيل العمولات سطرًا سطرًا — من محرّك العمولات الواحد نفسه (`commissionDetailReport`) لا من صيغةٍ ثانية:
 * مجموع السطور = كشف العمولة. مرشّحات الطبيب والتخصص والعملة تسري.
 */
export async function commissionDetailCenterReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const detail = await commissionDetailReport(filters.from, filters.to, {
    doctorId: filters.doctorId,
    currency: filters.currency === "all" ? null : (filters.currency as Currency),
    category: filters.specialty,
  });
  const accrued = Object.fromEntries(CURRENCIES.map((code) => [code, 0])) as Record<Currency, number>;
  const earned = Object.fromEntries(CURRENCIES.map((code) => [code, 0])) as Record<Currency, number>;
  for (const line of detail.lines) {
    accrued[line.currency] += line.accruedMinor;
    earned[line.currency] += line.earnedMinor;
  }
  return {
    report: "commission-detail",
    title: "تفصيل العمولات",
    subtitle: "كل حصة طبيب من كل فاتورة — من محرّك العمولات المعتمد نفسه",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from,
    to: filters.to,
    baseCurrency: base,
    kpis: [
      countKpi("lines", "سطور العمولة", detail.lines.length),
      ...moneyKpis("accrued", "على الفواتير", accrued),
      ...moneyKpis("earned", "المستحق على المحصّل", earned, "good"),
      countKpi("unallocated", "مواد غير منسوبة", detail.unallocatedMaterials.length, detail.unallocatedMaterials.length > 0 ? "warn" : undefined),
      countKpi("findings", "قواعد خدمات تحتاج مراجعة", detail.serviceRateFindings.length, detail.serviceRateFindings.length > 0 ? "warn" : undefined),
    ],
    columns: [
      { key: "date", label: "التاريخ", type: "date" },
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "invoice", label: "الفاتورة" },
      { key: "doctorName", label: "الطبيب" },
      { key: "serviceName", label: "الخدمة" },
      { key: "context", label: "التخصص / الحالة" },
      { key: "amountMinor", label: "الحصة", type: "money", currencyKey: "currency" },
      { key: "labMinor", label: "مختبر مخصوم", type: "money", currencyKey: "currency" },
      { key: "materialMinor", label: "مواد مخصومة", type: "money", currencyKey: "currency" },
      { key: "percent", label: "النسبة", type: "percent" },
      { key: "source", label: "مصدر النسبة" },
      { key: "accruedMinor", label: "على الفاتورة", type: "money", currencyKey: "currency" },
      { key: "earnedMinor", label: "المستحق", type: "money", currencyKey: "currency" },
    ],
    rows: detail.lines.map((line) => ({
      date: line.clinicDate,
      patientId: line.patientId,
      patientName: line.patientName,
      invoice: line.invoiceNumber ?? `#${line.invoiceId}`,
      doctorName: line.doctorName,
      serviceName: line.serviceName ?? "—",
      context: [line.categoryLabel, line.caseTitle ?? line.planTitle].filter(Boolean).join(" · ") || "—",
      currency: line.currency,
      amountMinor: line.amountMinor,
      labMinor: line.labDeducted ? line.labCostMinor : 0,
      materialMinor: line.materialDeducted ? line.materialCostMinor : 0,
      percent: line.percent,
      source: line.ruleSourceLabel,
      accruedMinor: line.accruedMinor,
      earnedMinor: line.earnedMinor,
    })),
    sections: detail.unallocatedMaterials.length > 0 ? [{
      title: "مواد صُرفت ولم تُنسب إلى حصة طبيب",
      columns: [
        { key: "patientName", label: "المريض" },
        { key: "invoice", label: "الفاتورة" },
        { key: "itemName", label: "المادة" },
        { key: "costMinor", label: "التكلفة", type: "money" },
        { key: "reason", label: "السبب" },
      ],
      rows: detail.unallocatedMaterials.map((row) => ({
        patientName: row.patientName ?? "—", invoice: `#${row.invoiceId}`, itemName: row.itemName,
        costMinor: row.costMinor, reason: row.reasonLabel,
      })),
    }] : undefined,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "«على الفاتورة» بنسبة وقت الفاتورة؛ «المستحق» على المحصّل فعلًا بنسبة وقت كل دفعة — كما في كشف العمولة.",
      "النسبة الخاصة بحالة أو خطة (إلحاقية ومسبَّبة) تغلب على قواعد الخدمة والتخصص والنسبة العامة.",
    ],
    actions: filters.doctorId
      ? [{ label: "كشف عمولة الطبيب للطباعة", href: commissionStatementHref(filters) }]
      : undefined,
  };
}

/** رابط الكشف المطبوع بمرشّحات التقرير نفسها (الفترة، والعملة والتخصص إن اختيرا) — فيطابق ما على الشاشة. */
export function commissionStatementHref(filters: Pick<ReportFilters, "doctorId" | "from" | "to" | "currency" | "specialty">): string {
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.currency !== "all") params.set("currency", filters.currency);
  if (filters.specialty) params.set("specialty", filters.specialty);
  return `/print/commission-statement/${filters.doctorId}?${params.toString()}`;
}

/** الإحالات الداخلية: إحالات الفترة وكل مفتوحةٍ منها أيًّا كان تاريخها — التراكم ظاهرٌ دائمًا. */
export async function internalReferralsReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows, totals, historyCapped } = await loadInternalReferrals(filters);
  /* المجاميع من الاستعلام التجميعي بلا سقف — لا من صفوف التفصيل. */
  const count = (states: string[]) => states.reduce((sum, state) => sum + (totals.byState[state] ?? 0), 0);
  const averageDays = totals.averageDaysToComplete;
  const waitingBooking = count(["accepted"]);
  return {
    report: "internal-referrals",
    title: "الإحالات الداخلية",
    subtitle: "بين أطباء المركز — ما ينتظر القبول أو الحجز، وما قيد العلاج، وما عاد إلى المحيل",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)} (والمفتوحة كلها)`,
    from: filters.from,
    to: filters.to,
    baseCurrency: base,
    kpis: [
      countKpi("open", "مفتوحة الآن", totals.open),
      countKpi("requested", "بانتظار قبول الزميل", count(["requested"]), count(["requested"]) > 0 ? "warn" : undefined),
      countKpi("waiting_booking", "قُبلت وتنتظر الحجز", waitingBooking, waitingBooking > 0 ? "warn" : undefined),
      countKpi("scheduled", "محجوزة", count(["scheduled", "arrived"])),
      countKpi("in_progress", "قيد العلاج", count(["in_progress"])),
      countKpi("returned", "اكتملت وعادت", count(["completed", "returned_to_referrer"]), "good"),
      averageDays === null
        ? { key: "avg_days", label: "متوسط أيام الإكمال", text: "—" }
        : countKpi("avg_days", "متوسط أيام الإكمال", averageDays),
    ],
    columns: [
      { key: "date", label: "طُلبت", type: "date" },
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "from", label: "من" },
      { key: "to", label: "إلى" },
      { key: "specialty", label: "التخصص" },
      { key: "teeth", label: "الأسنان" },
      { key: "state", label: "الحالة" },
      { key: "days", label: "الأيام", type: "count", hint: "من الطلب إلى الإكمال، أو عمر المفتوحة حتى اليوم" },
      { key: "blocks", label: "توقف عليها" },
    ],
    rows: rows.map((row) => ({
      date: row.createdOn,
      patientId: row.patientId,
      patientName: row.patientName,
      from: row.fromName ?? "—",
      to: row.toName,
      specialty: REFERRAL_SPECIALTY_LABEL[row.toSpecialty as ReferralSpecialty] ?? row.toSpecialty,
      teeth: row.teeth ?? "—",
      state: WORKFLOW_STATE_LABEL[row.workflowState as WorkflowState] ?? row.workflowState,
      days: row.days,
      blocks: row.blocksCaseTitle ?? "—",
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "مرشّح الطبيب يشمل الإحالات منه وإليه.",
      "«قُبلت وتنتظر الحجز» تشمل ما سقط موعده (أُلغي أو لم يحضر) فعاد لانتظار الحجز.",
      ...(historyCapped ? [`التفصيل يعرض المفتوحة كلها وأحدث ${REFERRAL_HISTORY_ROW_CAP} من المغلقة؛ المجاميع أعلاه تشمل الكل.`] : []),
    ],
  };
}

/** جريان الكرسي: جاهزية زيارات الفترة، وتجاوزات البوابة الطارئة بأسبابها، وتأجيلات الدفع — من سجل التدقيق. */
export async function chairFlowReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const flow = await loadChairFlow(filters);
  const { bypasses, deferred } = flow;
  return {
    report: "chair-flow",
    title: "جريان الكرسي والخروج",
    subtitle: "إقرار الجاهزية قبل الكرسي، والتجاوز الطارئ، وتأجيل الدفع",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from,
    to: filters.to,
    baseCurrency: base,
    kpis: [
      countKpi("arrived", "زيارات الفترة", flow.arrived),
      countKpi("cleared", "أُقِرّت جاهزيتها", flow.cleared, "good"),
      { key: "cleared_rate", label: "نسبة الإقرار", text: flow.arrived === 0 ? "—" : `${Math.round((flow.cleared / flow.arrived) * 100)}٪` },
      countKpi("bypasses", "تجاوز طارئ للبوابة", bypasses, bypasses > 0 ? "warn" : undefined),
      countKpi("deferred", "دفعٌ مؤجَّل", deferred, deferred > 0 ? "info" : undefined),
    ],
    columns: [
      { key: "at", label: "الوقت (توقيت العيادة)" },
      { key: "kind", label: "الحدث" },
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "visit", label: "الزيارة" },
      { key: "detail", label: "التفصيل" },
      { key: "actor", label: "بواسطة" },
    ],
    rows: flow.events.map((event) => ({
      at: event.at,
      kind: event.kind === "bypass" ? "تجاوز طارئ للبوابة" : "تأجيل الدفع",
      patientId: event.patientId,
      patientName: event.patientName,
      visit: `#${event.visitId}`,
      detail: event.detail,
      actor: event.actor,
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "البوابة تحذيرٌ فقط ما لم يُفعَّل المنع من الإعدادات (ops.require_clearance_before_call)؛ التجاوز يُسجَّل بسببه دائمًا.",
      "تأجيل الدفع لا يكتب مالًا: الرصيد يبقى على المريض كما هو.",
      ...(flow.eventsCapped ? [`التفصيل يعرض أحدث ${CHAIR_EVENT_ROW_CAP} حدثًا؛ المجاميع أعلاه تشمل الكل.`] : []),
    ],
  };
}
