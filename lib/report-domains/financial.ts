import { CLINIC_TIME_ZONE } from "../db";
import { CLINIC_BASE_CURRENCY, CURRENCIES, formatMoney, type Currency } from "../money";
import { PATIENT_STATUS_LABEL, PAYMENT_METHOD_LABEL } from "../reports-types";
import type { DebtMode, KpiItem, ReportResult, ReportRow } from "../reports-types";
import { CATEGORY_LABEL } from "../services-catalog";
import { validateAnnualReportRange } from "./filters-and-workflow";
import {
  addCurrencyRecords, addDays, balancesByCurrencyAt, classifyPaymentsByCurrency,
  comparisonRange, countKpi, emptyCurrencyRecord, endOfMonth, filteredDebtRows,
  filtersLabelOf, formatArabicDate, fromUTC, invoiceServiceUnits, mainDoctorName,
  moneyKpi, moneyKpis, monthName, movementIndex, patientHasDoctor, patientHasSpecialty,
  patientSpecialtyLabel, pickPlan, signedSettlement, startOfMonth, toUTC, visitsInRange,
} from "./shared";
import type { MovementInvoice, ReportContext } from "./types";

// ─── التقرير اليومي ──────────────────────────────────────────────────────────

export function dailyReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors, expenses } = ctx;
  const { from, to } = filters;

  let visits = 0;
  let newPatients = 0;
  let servicesCount = 0;
  let invoicesCount = 0;
  // (P-01/D-1) كل رقمٍ مالي بالعملات على حدة — لا يجوز جمعها في رقمٍ واحد.
  let invoicedByCurrency = emptyCurrencyRecord();
  let collectedByCurrency = emptyCurrencyRecord();
  let oldDebtByCurrency = emptyCurrencyRecord();
  const bySpecialty = new Map<string, number>();
  const rows: ReportRow[] = [];

  for (const patient of ctx.movements) {
    if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
    if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;

    if (patient.createdDate && patient.createdDate >= from && patient.createdDate <= to) newPatients++;

    const dayInvoices = patient.invoices.filter((inv) => inv.date >= from && inv.date <= to);
    const dayPayments = patient.payments.filter((p) => p.date >= from && p.date <= to);
    const classified = classifyPaymentsByCurrency(patient, from, to);
    const oldDebtToday = emptyCurrencyRecord();
    for (const currency of CURRENCIES) oldDebtToday[currency] = classified[currency].oldMinor;
    oldDebtByCurrency = addCurrencyRecords(oldDebtByCurrency, oldDebtToday);

    // تسويات اليوم بدلوها — لكل عملة ما سُدِّد من دلوها فقط.
    const dayPaidByCurrency = emptyCurrencyRecord();
    for (const payment of dayPayments) {
      dayPaidByCurrency[payment.settlementCurrency] += payment.kind === "refund"
        ? -payment.settlementMinor
        : payment.settlementMinor;
    }
    collectedByCurrency = addCurrencyRecords(collectedByCurrency, dayPaidByCurrency);

    const dayInvoicedByCurrency = emptyCurrencyRecord();
    for (const invoice of dayInvoices) {
      dayInvoicedByCurrency[invoice.currency] += invoice.netMinor;
      invoicesCount++;
      servicesCount += invoiceServiceUnits(invoice, filters.serviceId);
      for (const category of invoice.categories) {
        bySpecialty.set(category, (bySpecialty.get(category) ?? 0) + 1);
      }
    }
    invoicedByCurrency = addCurrencyRecords(invoicedByCurrency, dayInvoicedByCurrency);

    const balancesAtEnd = balancesByCurrencyAt(patient, to);
    const dayInvoicesByCurrency = new Map<Currency, MovementInvoice[]>();
    for (const invoice of dayInvoices) {
      const list = dayInvoicesByCurrency.get(invoice.currency) ?? [];
      list.push(invoice);
      dayInvoicesByCurrency.set(invoice.currency, list);
    }

    if (dayInvoices.length > 0) {
      for (const [currency, invoiceList] of dayInvoicesByCurrency) {
        let paidForBucket = dayPaidByCurrency[currency];
        for (const invoice of invoiceList) {
          const doctorId = invoice.doctorIds[0] ?? null;
          rows.push({
            patientId: patient.patientId,
            patientName: patient.name,
            patientNumber: patient.patientNumber,
            currency,
            doctorName: doctorId ? (doctors.get(doctorId) ?? "—") : "—",
            specialtyLabel: invoice.categories.length
              ? invoice.categories.map((c) => CATEGORY_LABEL[c] ?? c).join("، ")
              : "عام",
            serviceNames: invoice.items.join("، ") || "—",
            totalMinor: invoice.netMinor,
            discountMinor: invoice.discountMinor,
            paidMinor: paidForBucket,
            remainingMinor: Math.max(0, balancesAtEnd[currency]),
          });
          paidForBucket = 0; // تُنسب تسويات الدلو لأول فاتورة به — إجماليات اليوم تبقى صحيحة.
        }
      }
    } else {
      // لا فواتير اليوم: تسويات كل دلوٍ نشط سطر «تحصيل» بعملته.
      for (const currency of CURRENCIES) {
        if (dayPaidByCurrency[currency] === 0) continue;
        rows.push({
          patientId: patient.patientId,
          patientName: patient.name,
          patientNumber: patient.patientNumber,
          currency,
          doctorName: "—",
          specialtyLabel: "تحصيل",
          serviceNames: "تحصيل مديونية سابقة",
          totalMinor: 0,
          discountMinor: 0,
          paidMinor: dayPaidByCurrency[currency],
          remainingMinor: Math.max(0, balancesAtEnd[currency]),
        });
      }
    }
  }

  // (تقارير R1) الزيارات من سجل الزيارات نفسه — كل زيارةٍ في المدى، لا «آخر زيارة».
  const periodVisits = visitsInRange(ctx, from, to);
  visits = periodVisits.length;
  const visitedPatients = new Set(periodVisits.map((visit) => visit.patientId ?? -visit.id)).size;
  const expensesMinor = expenses.reduce((sum, e) => sum + e.minor, 0);
  // الآجل الجديد داخل كل دلو: ما فُوتر به اليوم ولم يسدَّد منه (سوى ما غطّى
  // رصيدًا سابقًا) — بلا اقتراضٍ بين الدلاء.
  const newDeferredByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    const newCollected = Math.max(0, collectedByCurrency[currency] - oldDebtByCurrency[currency]);
    newDeferredByCurrency[currency] = Math.max(0, invoicedByCurrency[currency] - newCollected);
  }

  const specialtyKpis: KpiItem[] = [...bySpecialty.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([code, count]) => countKpi(`sp-${code}`, `حالات ${CATEGORY_LABEL[code] ?? code}`, count, "calm"));

  const singleDay = from === to;
  return {
    report: "daily",
    title: singleDay ? "التقرير اليومي" : "التقرير التشغيلي للفترة",
    subtitle: singleDay ? `يوم ${formatArabicDate(from)}` : `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    periodLabel: singleDay ? formatArabicDate(from) : `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    from, to, baseCurrency: base,
    kpis: [
      countKpi("visits", "الزيارات", visits),
      countKpi("visitedPatients", "المرضى المراجعون", visitedPatients),
      countKpi("new", "مرضى جدد", newPatients, "good"),
      countKpi("services", "خدمات مسجلة", servicesCount),
      countKpi("invoices", "فواتير", invoicesCount),
      ...moneyKpis("invoiced", "قيمة الفواتير", invoicedByCurrency),
      ...moneyKpis("collected", "المحصّل", collectedByCurrency, "good"),
      ...moneyKpis("deferred", "آجل جديد (صافي)", newDeferredByCurrency, "warn"),
      ...moneyKpis("oldDebt", "تحصيل مديونيات سابقة", oldDebtByCurrency, "info"),
      moneyKpi("expenses", "المصروفات", expensesMinor, base, "bad"),
      moneyKpi("net", "صافي التدفق النقدي (الأساس)", collectedByCurrency[base] - expensesMinor, base, collectedByCurrency[base] - expensesMinor >= 0 ? "good" : "bad"),
      ...specialtyKpis,
    ],
    columns: [
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "doctorName", label: "الطبيب" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "serviceNames", label: "الخدمة" },
      { key: "currency", label: "العملة" },
      { key: "totalMinor", label: "قيمة الخدمة", type: "money", currencyKey: "currency" },
      { key: "discountMinor", label: "الخصم", type: "money", currencyKey: "currency" },
      { key: "paidMinor", label: "المدفوع", type: "money", currencyKey: "currency" },
      { key: "remainingMinor", label: "المتبقي", type: "money", currencyKey: "currency" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "«المتبقي» هو رصيد المريض بدلو عملة الصف بتاريخ التقرير — لا متبقي الفاتورة وحدها.",
      "دفعات اليوم تُصنَّف FIFO داخل كل عملة: ما يغطّي رصيدًا سابقًا يظهر في «تحصيل مديونيات سابقة».",
      "كل عملة ببطاقتها ودلوها — لا يُجمع بين عملاتٍ ولا يقترض دلوٌ من آخر.",
    ],
  };
}

// ─── ملخص فترة (يخدم الشهري والسنوي) ────────────────────────────────────────

/**
 * (P-01/D-1) ملخص الفترة بالعملات — كل رقمٍ مالي سجلٌّ بثلاثة دلاء، والخدمات
 * تُرتَّب وتُجمَع داخل عملتها. لا يوجد هنا رقمٌ ماليٌّ واحد عبر العملات.
 */
export function periodSummary(ctx: ReportContext, from: string, to: string) {
  const { filters, expenses } = ctx;
  let patients = 0;
  let newPatients = 0;
  let services = 0;
  const invoicedByCurrency = emptyCurrencyRecord();
  // (تقارير R1) الزيارات من سجلها — وكل مريضٍ زار في الفترة نشطٌ فيها.
  const periodVisits = visitsInRange(ctx, from, to);
  const visits = periodVisits.length;
  const visitedIds = new Set(periodVisits.map((visit) => visit.patientId).filter((id): id is number => id !== null));
  const collectedByCurrency = emptyCurrencyRecord();
  const oldDebtByCurrency = emptyCurrencyRecord();
  const topServices = new Map<string, { name: string; currency: Currency; count: number; totalMinor: number }>();

  for (const patient of ctx.movements) {
    if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
    if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;

    const periodInvoices = patient.invoices.filter((inv) => inv.date >= from && inv.date <= to);
    const periodPayments = patient.payments.filter((p) => p.date >= from && p.date <= to);

    let active = false;
    if (patient.createdDate && patient.createdDate >= from && patient.createdDate <= to) { newPatients++; active = true; }
    if (visitedIds.has(patient.patientId)) active = true;
    if (periodInvoices.length > 0 || periodPayments.length > 0) active = true;
    if (active) patients++;

    for (const invoice of periodInvoices) {
      invoicedByCurrency[invoice.currency] += invoice.netMinor;
      services += invoiceServiceUnits(invoice, filters.serviceId);
      // (Reports R4) من البنود نفسها: العدد = الكمية، والقيمة = نصيب البند من صافي الفاتورة
      // بعملتها — كانت الفاتورة تُقسم بالتساوي على أوصافها المختلفة.
      for (const line of invoice.lines) {
        const key = `${line.description}::${invoice.currency}`;
        const entry = topServices.get(key) ?? { name: line.description, currency: invoice.currency, count: 0, totalMinor: 0 };
        entry.count += line.quantity;
        entry.totalMinor += line.netMinor;
        topServices.set(key, entry);
      }
    }
    for (const payment of periodPayments) {
      collectedByCurrency[payment.settlementCurrency] += payment.kind === "refund"
        ? -payment.settlementMinor
        : payment.settlementMinor;
    }
    const classified = classifyPaymentsByCurrency(patient, from, to);
    for (const currency of CURRENCIES) oldDebtByCurrency[currency] += classified[currency].oldMinor;
  }

  // المديونية الجديدة داخل كل دلو على حدة.
  const newDebtByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    const newCollected = Math.max(0, collectedByCurrency[currency] - oldDebtByCurrency[currency]);
    newDebtByCurrency[currency] = Math.max(0, invoicedByCurrency[currency] - newCollected);
  }

  // المستحقات بنهاية الفترة: موجب كل دلوٍ على حدة.
  const outstandingEnd = emptyCurrencyRecord();
  for (const row of filteredDebtRows(ctx, to)) {
    outstandingEnd[row.currency] += Math.max(0, row.balanceMinor);
  }
  const expensesMinor = expenses.filter((e) => e.date >= from && e.date <= to).reduce((sum, e) => sum + e.minor, 0);

  // (P-01/D-1) أكثر الخدمات داخل كل عملة: ترتيبًا داخليًّا وعشرة لكل دلو.
  const topServicesList = [...topServices.values()].sort((a, b) => {
    if (a.currency !== b.currency) {
      return CURRENCIES.indexOf(a.currency) - CURRENCIES.indexOf(b.currency);
    }
    return b.totalMinor - a.totalMinor;
  });
  const topServicesByCurrency = new Map<Currency, typeof topServicesList>();
  for (const entry of topServicesList) {
    const list = topServicesByCurrency.get(entry.currency) ?? [];
    if (list.length < 10) list.push(entry);
    topServicesByCurrency.set(entry.currency, list);
  }
  const topServicesSliced: typeof topServicesList = [];
  for (const currency of CURRENCIES) {
    topServicesSliced.push(...(topServicesByCurrency.get(currency) ?? []));
  }

  // زائرٌ بلا ملفٍ مالي (تصفية الحالة أسقطته من الحركات) لا يُعدّ مريضًا نشطًا مرتين.
  const byPatient = movementIndex(ctx);
  for (const id of visitedIds) {
    if (!byPatient.has(id)) patients++;
  }
  return {
    patients, newPatients, visits, services, invoicedByCurrency, collectedByCurrency,
    oldDebtByCurrency, newDebtByCurrency, outstandingEnd, expensesMinor,
    topServices: topServicesSliced,
  };
}

// ─── التقرير الشهري (مع المقارنة) ────────────────────────────────────────────

export function monthlyReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const { from, to } = filters;
  const summary = periodSummary(ctx, from, to);

  const kpis: KpiItem[] = [
    countKpi("patients", "إجمالي المرضى", summary.patients),
    countKpi("new", "مرضى جدد", summary.newPatients, "good"),
    countKpi("visits", "الزيارات", summary.visits),
    ...moneyKpis("invoiced", "صافي الفواتير بعد الخصم", summary.invoicedByCurrency),
    ...moneyKpis("collected", "التحصيل بعملة التسوية", summary.collectedByCurrency, "good"),
    ...moneyKpis("newDebt", "مديونية جديدة (صافي)", summary.newDebtByCurrency, "warn"),
    ...moneyKpis("oldDebt", "تحصيل ديون قديمة", summary.oldDebtByCurrency, "info"),
    moneyKpi("expenses", "سندات الصرف (المكافئ الأساسي)", summary.expensesMinor, base, "bad",
      "صافي السندات وعكسها حسب تاريخ التسجيل، بالقيمة الأساسية المحفوظة"),
    ...moneyKpis("outstanding", "المستحقات بنهاية الفترة", summary.outstandingEnd, "warn"),
    // Historical key and arithmetic retained for consumers; this mixed-source
    // difference is neither accrual profit nor net cash flow.
    moneyKpi("net", "فرق الفواتير وسندات الصرف (الأساس)", summary.invoicedByCurrency[base] - summary.expensesMinor, base, "info",
      "صافي الفواتير بالعملة الأساسية ناقص مكافئ سندات الصرف؛ ليس صافي ربح أو تدفق نقدي"),
  ];

  let comparison: ReportResult["comparison"];
  const compare = comparisonRange(from, to, filters.compare);
  if (compare) {
    const prev = periodSummary(ctx, compare.from, compare.to);
    // (P-01/D-1) المقارنة داخل كل عملة — لا تُطرح عملةٌ من عملة.
    const entry = (label: string, currentByCurrency: Record<Currency, number>, previousByCurrency: Record<Currency, number>) => {
      const entries: NonNullable<ReportResult["comparison"]>["entries"] = [];
      for (const currency of CURRENCIES) {
        const current = currentByCurrency[currency];
        const previous = previousByCurrency[currency];
        if (currency !== CLINIC_BASE_CURRENCY && current === 0 && previous === 0) continue;
        entries.push({
          label: currency === CLINIC_BASE_CURRENCY ? label : `${label} (${currency})`,
          currentMinor: current,
          previousMinor: previous,
          currency,
          changePercent: previous === 0 ? null : Math.round(((current - previous) / previous) * 1000) / 10,
        });
      }
      return entries;
    };
    comparison = {
      title: compare.label,
      entries: [
        ...entry("التحصيل بعملة التسوية", summary.collectedByCurrency, prev.collectedByCurrency),
        ...entry("صافي الفواتير بعد الخصم", summary.invoicedByCurrency, prev.invoicedByCurrency),
        ...entry("سندات الصرف (المكافئ الأساسي)", { YER: summary.expensesMinor, SAR: 0, USD: 0 }, { YER: prev.expensesMinor, SAR: 0, USD: 0 }),
        ...entry("المستحقات", summary.outstandingEnd, prev.outstandingEnd),
      ],
    };
  }

  return {
    report: "monthly",
    title: "التقرير الشهري",
    subtitle: `${monthName(Number(from.slice(5, 7)))} ${from.slice(0, 4)}`,
    periodLabel: `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    from, to, baseCurrency: base,
    kpis,
    comparison,
    columns: [
      { key: "serviceName", label: "أكثر الخدمات" },
      { key: "count", label: "العدد", type: "count" },
      { key: "currency", label: "العملة" },
      { key: "totalMinor", label: "القيمة", type: "money", currencyKey: "currency" },
    ],
    rows: summary.topServices.map((service) => ({
      serviceName: service.name,
      count: service.count,
      currency: service.currency,
      totalMinor: service.totalMinor,
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "الفرق مؤشر مختلط المصادر، وليس صافي ربح على أساس الاستحقاق أو صافي تدفق نقدي؛ مستحقات الموردين غير المدفوعة لا تدخل فيه.",
      `تُحدّد الفترة بتواريخ التسجيل في منطقة العيادة الزمنية (${CLINIC_TIME_ZONE}): تاريخ الفاتورة للفواتير، وتاريخ الدفعة أو الاسترداد للتحصيل، وتاريخ سند الصرف للصرف؛ وليس تاريخ استحقاق المورد.`,
      "الفواتير بعد الخصم بعملة الفاتورة؛ التحصيل هو الدفعات ناقص الاستردادات بعملة التسوية وبالدليل المحفوظ، وليس بالضرورة عملة النقد المقبوض. الاسترداد يخفض التحصيل ولا يُطرح مرة أخرى من الفواتير أو يُضاف للصرف.",
      `الفرق يستخدم فواتير ${base} وحدها ومكافئ سندات الصرف المحفوظ بعملة ${base}؛ لا يضم فواتير العملات الأخرى ولا يعيد تحويلها بسعر اليوم.`,
      "أكثر الخدمات مرتَّب داخل كل عملة — الخدمة نفسها بعملتين سطران بعملتيهما.",
    ],
  };
}

// ─── التقرير السنوي ──────────────────────────────────────────────────────────

export function annualReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const { from, to, firstMonth, lastMonth } = validateAnnualReportRange(filters.from, filters.to);
  const year = Number(from.slice(0, 4));
  const endYear = Number(to.slice(0, 4));
  const spansYears = year !== endYear;

  const monthlyRows: ReportRow[] = [];
  // (P-01/D-1) الأشرطة بدلو العملة الأساسية وحده — معنونة بذلك؛ بقية الدلاء في الجدول.
  const bars: { label: string; minor: number }[] = [];
  let totalCollectedByCurrency = emptyCurrencyRecord();
  let totalInvoicedByCurrency = emptyCurrencyRecord();
  let totalExpenses = 0;
  let totalNewPatients = 0;
  const bestMonthByCurrency = new Map<Currency, { label: string; minor: number }>();
  const yearPatients = new Set<number>();

  // كل شهر يمسّ المدى، ولو عبر سنة؛ الطرفان داخل حدود الفترة المطلوبة.
  for (let monthIndex = firstMonth; monthIndex <= lastMonth; monthIndex++) {
    const month = monthIndex % 12 + 1;
    const monthStart = `${String(Math.floor(monthIndex / 12)).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
    const mFrom = monthStart < from ? from : monthStart;
    const monthEnd = endOfMonth(monthStart);
    const mTo = monthEnd > to ? to : monthEnd;
    const monthLabel = spansYears ? `${monthName(month)} ${monthStart.slice(0, 4)}` : monthName(month);
    // وجود الحركة هو المعيار، حتى إن تعادل المصروف مع عكسه فكان صافي الشهر صفرًا.
    const hasExpenses = ctx.expenses.some((expense) => expense.date >= mFrom && expense.date <= mTo);

    const summary = periodSummary(ctx, mFrom, mTo);
    totalCollectedByCurrency = addCurrencyRecords(totalCollectedByCurrency, summary.collectedByCurrency);
    totalInvoicedByCurrency = addCurrencyRecords(totalInvoicedByCurrency, summary.invoicedByCurrency);
    totalExpenses += summary.expensesMinor;
    totalNewPatients += summary.newPatients;
    for (const currency of CURRENCIES) {
      const best = bestMonthByCurrency.get(currency);
      if (summary.collectedByCurrency[currency] > (best?.minor ?? 0)) {
        bestMonthByCurrency.set(currency, { label: monthLabel, minor: summary.collectedByCurrency[currency] });
      }
    }

    for (const patient of ctx.movements) {
      const active = (patient.createdDate && patient.createdDate >= mFrom && patient.createdDate <= mTo)
        || patient.invoices.some((inv) => inv.date >= mFrom && inv.date <= mTo)
        || patient.payments.some((p) => p.date >= mFrom && p.date <= mTo);
      if (active) yearPatients.add(patient.patientId);
    }
    // (تقارير R1) من زار في الشهر نشطٌ فيه وإن لم تكن له حركة مالية.
    for (const visit of visitsInRange(ctx, mFrom, mTo)) {
      if (visit.patientId !== null) yearPatients.add(visit.patientId);
    }

    // (P-01/D-1) صفٌّ لكل (شهر × عملة نشطة) — لا عمود مالي واحد يمزج الدلاء.
    const monthActivity = new Map<Currency, {
      invoiced: number; collected: number; newDebt: number; outstanding: number;
    }>();
    for (const currency of CURRENCIES) {
      const invoiced = summary.invoicedByCurrency[currency];
      const collected = summary.collectedByCurrency[currency];
      if (invoiced === 0 && collected === 0 && summary.outstandingEnd[currency] === 0
          && !(currency === base && hasExpenses)) continue;
      monthActivity.set(currency, {
        invoiced, collected,
        newDebt: summary.newDebtByCurrency[currency],
        outstanding: summary.outstandingEnd[currency],
      });
    }
    // شهرٌ فيه زيارات أو مرضى بلا حركة مالية يبقى له صفّ (بعملة الأساس، أصفار مالية).
    if (monthActivity.size === 0 && (summary.visits > 0 || summary.patients > 0 || summary.services > 0)) {
      monthActivity.set(base, { invoiced: 0, collected: 0, newDebt: 0, outstanding: 0 });
    }
    for (const [currency, activity] of monthActivity) {
      monthlyRows.push({
        monthLabel,
        currency,
        patients: summary.patients,
        visits: summary.visits,
        // (تقارير R1) كان هذا العمود يعرض عدد الزيارات تحت عنوان «الخدمات».
        services: summary.services,
        servicesMinor: activity.invoiced,
        collectedMinor: activity.collected,
        debtMinor: activity.newDebt,
        expensesMinor: currency === base ? summary.expensesMinor : 0,
        outstandingMinor: activity.outstanding,
      });
    }
    bars.push({ label: monthLabel, minor: summary.collectedByCurrency[base] });
  }

  const outstandingEnd = emptyCurrencyRecord();
  for (const row of filteredDebtRows(ctx, to)) {
    outstandingEnd[row.currency] += Math.max(0, row.balanceMinor);
  }
  const topSpecialty = topSpecialtyOf(ctx, from, to);
  const bestMonthBase = bestMonthByCurrency.get(base);
  const avgMonthlyByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    const monthsWithCurrency = monthlyRows.filter((row) => row.currency === currency).length || 1;
    avgMonthlyByCurrency[currency] = Math.round(totalCollectedByCurrency[currency] / monthsWithCurrency);
  }

  return {
    report: "annual",
    title: "التقرير السنوي",
    subtitle: spansYears ? `السنوات ${year} → ${endYear}` : `سنة ${year}`,
    periodLabel: `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    from, to, baseCurrency: base,
    kpis: [
      ...moneyKpis("revenue", "إجمالي إيرادات السنة", totalInvoicedByCurrency),
      ...moneyKpis("collected", "إجمالي التحصيل", totalCollectedByCurrency, "good"),
      ...moneyKpis("debt", "إجمالي المديونية (نهاية السنة)", outstandingEnd, "warn"),
      moneyKpi("expenses", "إجمالي المصروفات", totalExpenses, base, "bad"),
      countKpi("patients", "مرضى السنة", yearPatients.size),
      countKpi("new", "مرضى جدد", totalNewPatients, "good"),
      ...moneyKpis("avgMonthly", "متوسط التحصيل الشهري", avgMonthlyByCurrency, "info"),
      { key: "best", label: "أعلى شهر تحصيل (الأساس)", text: bestMonthBase?.label ?? "—" },
      { key: "topSpecialty", label: "أعلى تخصص إيرادًا", text: topSpecialty },
    ],
    monthly: {
      columns: [
        { key: "monthLabel", label: "الشهر" },
        { key: "currency", label: "العملة" },
        { key: "patients", label: "المرضى", type: "count" },
        { key: "visits", label: "الزيارات", type: "count" },
        { key: "services", label: "الخدمات", type: "count" },
        { key: "servicesMinor", label: "قيمة الخدمات", type: "money", currencyKey: "currency" },
        { key: "collectedMinor", label: "المحصّل", type: "money", currencyKey: "currency" },
        { key: "debtMinor", label: "المديونية", type: "money", currencyKey: "currency" },
        { key: "expensesMinor", label: "المصروفات", type: "money", currencyKey: "currency" },
        { key: "outstandingMinor", label: "مديونية آخر الشهر", type: "money", currencyKey: "currency", aggregate: "none" },
      ],
      rows: monthlyRows,
      barKey: "collectedMinor",
    },
    bars,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "(P-01) كل شهرٍ بصفوفٍ لعملاته النشطة — لا يُجمع شهرٌ عملاته في رقمٍ واحد.",
      "الأشرطة البيانية بدلو العملة الأساسية وحده؛ تفصيل بقية العملات في الجدول.",
      "كل صف شهري محصور بالفترة المختارة؛ مديونية نهايته رصيد لحظي لا يُجمع عبر الأشهر.",
    ],
  };
}

function topSpecialtyOf(ctx: ReportContext, from: string, to: string): string {
  // (P-01/D-1) أعلى تخصص داخل كل عملة على حدة — والنص يعرض الأعلى بالأساس
  // أولًا ثم أعلى كل عملةٍ أخرى نشطة. لا مقارنة بين عملاتٍ بوحداتها الصغرى.
  const totalsByCurrency = new Map<Currency, Map<string, number>>();
  for (const patient of ctx.movements) {
    for (const invoice of patient.invoices) {
      if (invoice.date < from || invoice.date > to) continue;
      const totals = totalsByCurrency.get(invoice.currency) ?? new Map<string, number>();
      for (const category of invoice.categories) {
        totals.set(category, (totals.get(category) ?? 0) + invoice.netMinor);
      }
      totalsByCurrency.set(invoice.currency, totals);
    }
  }
  const topPerCurrency: { currency: Currency; label: string }[] = [];
  for (const currency of CURRENCIES) {
    const totals = totalsByCurrency.get(currency);
    if (!totals) continue;
    let best = "";
    let bestValue = 0;
    for (const [category, value] of totals) {
      if (value > bestValue) { best = CATEGORY_LABEL[category] ?? category; bestValue = value; }
    }
    if (best && bestValue > 0) {
      topPerCurrency.push({ currency, label: best });
    }
  }
  if (topPerCurrency.length === 0) return "—";
  return topPerCurrency
    .map((entry) => entry.currency === CLINIC_BASE_CURRENCY ? entry.label : `${entry.label} (${entry.currency})`)
    .join(" · ");
}

// ─── تقارير المديونية ────────────────────────────────────────────────────────

export function debtReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const mode: DebtMode = filters.debtMode;

  if (mode === "movement") return debtMovementReport(ctx);
  if (mode === "collected") return collectionsReport(ctx, "debt");

  if (mode === "accrued") {
    // الديون الناشئة: فواتير الفترة − دفعات الفترة، على مستوى (المريض × العملة).
    const rows: ReportRow[] = [];
    const totalAccruedByCurrency = emptyCurrencyRecord();
    const totalBilledByCurrency = emptyCurrencyRecord();
    const totalPaidByCurrency = emptyCurrencyRecord();
    for (const patient of ctx.movements) {
      if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
      if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;
      const periodInvoices = patient.invoices
        .filter((inv) => inv.date >= filters.from && inv.date <= filters.to);
      const periodPayments = patient.payments
        .filter((p) => p.date >= filters.from && p.date <= filters.to);
      if (periodInvoices.length === 0 && periodPayments.length === 0) continue;

      const balancesAtEnd = balancesByCurrencyAt(patient, filters.to);
      const activityByCurrency = new Map<Currency, { billed: number; paid: number }>();
      for (const invoice of periodInvoices) {
        const entry = activityByCurrency.get(invoice.currency) ?? { billed: 0, paid: 0 };
        entry.billed += invoice.netMinor;
        activityByCurrency.set(invoice.currency, entry);
      }
      for (const payment of periodPayments) {
        const entry = activityByCurrency.get(payment.settlementCurrency) ?? { billed: 0, paid: 0 };
        entry.paid += payment.kind === "refund" ? -payment.settlementMinor : payment.settlementMinor;
        activityByCurrency.set(payment.settlementCurrency, entry);
      }

      const plan = pickPlan(patient, filters.specialty);
      for (const [currency, activity] of activityByCurrency) {
        if (activity.billed === 0 && activity.paid === 0) continue;
        // (P-01/D-1) الناشئة داخل الدلو: فواتير العملة − تسوياتها — لا يُقترض من دلوٍ آخر.
        const accrued = activity.billed - activity.paid;
        if (filters.debtStatus === "indebted" && accrued <= 0) continue;
        if (filters.debtStatus === "settled" && accrued !== 0) continue;
        totalAccruedByCurrency[currency] += accrued;
        totalBilledByCurrency[currency] += activity.billed;
        totalPaidByCurrency[currency] += activity.paid;
        rows.push({
          patientId: patient.patientId,
          patientName: patient.name,
          patientNumber: patient.patientNumber,
          currency,
          doctorName: mainDoctorName(patient, doctors),
          specialtyLabel: patientSpecialtyLabel(patient),
          planStart: plan ? formatArabicDate(plan.startDate) : "—",
          planTitle: plan?.title ?? "—",
          planCurrency: plan ? plan.currency : currency,
          planTotalMinor: plan?.totalMinor ?? 0,
          billedMinor: activity.billed,
          paidMinor: activity.paid,
          accruedMinor: accrued,
          balanceMinor: Math.max(0, balancesAtEnd[currency]),
        });
      }
    }
    // (P-01/D-1) الترتيب داخل العملة ثم العملات بترتيب الدلاء — لا مزج.
    rows.sort((a, b) => {
      const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
      if (currencyOrder !== 0) return currencyOrder;
      return Number(b.accruedMinor) - Number(a.accruedMinor);
    });
    return {
      report: "debt",
      title: "المديونية الناشئة خلال الفترة",
      subtitle: "الديون الناتجة عن خدمات تمّت خلال الفترة — لكل عملة دلوها",
      periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
      from: filters.from, to: filters.to, baseCurrency: base,
      kpis: [
        ...moneyKpis("accrued", "صافي المديونية الناشئة", totalAccruedByCurrency, totalAccruedByCurrency[base] > 0 ? "warn" : "good"),
        ...moneyKpis("billed", "فواتير الفترة", totalBilledByCurrency),
        ...moneyKpis("paid", "دفعات الفترة", totalPaidByCurrency, "info"),
      ],
      columns: [
        { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
        { key: "patientNumber", label: "رقم الملف" },
        { key: "currency", label: "العملة" },
        { key: "doctorName", label: "الطبيب" },
        { key: "specialtyLabel", label: "التخصص" },
        { key: "planStart", label: "بداية العلاج" },
        { key: "planTitle", label: "الخطة" },
        { key: "planCurrency", label: "عملة الخطة" },
        { key: "planTotalMinor", label: "إجمالي الخطة", type: "money", currencyKey: "planCurrency" },
        { key: "billedMinor", label: "فواتير الفترة", type: "money", currencyKey: "currency" },
        { key: "paidMinor", label: "مدفوع الفترة", type: "money", currencyKey: "currency" },
        { key: "accruedMinor", label: "الناشئة", type: "money", currencyKey: "currency" },
        { key: "balanceMinor", label: "رصيده الكلي", type: "money", currencyKey: "currency" },
      ],
      rows,
      filtersLabel: filtersLabelOf(filters, doctors),
      notes: [
        "«الناشئة» = فواتير العملة − تسوياتها داخل دلوها. سالبها يعني أن المريض دفع أكثر مما فوّتره خلالها.",
        "المريض باتفاقين بعملتين يظهر سطرين — كلٌّ بعملته، ولا يُقترض دلوٌ من آخر.",
      ],
    };
  }

  // الوضع الافتراضي: الرصيد المستحق في نهاية الفترة — صفٌّ لكل (مريض × عملة).
  const asOf = filters.to;
  const rows: ReportRow[] = [];
  const totalDueByCurrency = emptyCurrencyRecord();
  for (const row of filteredDebtRows(ctx, asOf)) {
    if (row.balanceMinor <= 0) continue;
    const patient = row.movement;
    const currency = row.currency;
    const plan = pickPlan(patient, filters.specialty);
    totalDueByCurrency[currency] += row.balanceMinor;
    // (P-01/D-1) مفوتر الدلو = فواتير عملته (+ الافتتاحي بعملته — P1-5ب)؛
    // محصّله = تسويات دلوها — كلٌّ داخل عملته، لا يُقترض من دلوٍ آخر.
    const opening = patient.openings[currency];
    const billedMinor = patient.invoices
      .filter((inv) => inv.currency === currency && inv.date <= asOf)
      .reduce((sum, inv) => sum + inv.netMinor, 0)
      + (opening && opening.date <= asOf ? opening.minor : 0);
    const paidMinor = patient.payments
      .filter((p) => p.settlementCurrency === currency && p.date <= asOf)
      .reduce((sum, p) => sum + (p.kind === "refund" ? -p.settlementMinor : p.settlementMinor), 0);
    rows.push({
      patientId: patient.patientId,
      patientName: patient.name,
      patientNumber: patient.patientNumber,
      phone: patient.phone ?? "—",
      currency,
      doctorName: mainDoctorName(patient, doctors),
      specialtyLabel: patientSpecialtyLabel(patient),
      statusLabel: PATIENT_STATUS_LABEL[patient.status],
      planStart: plan ? formatArabicDate(plan.startDate) : "—",
      planTitle: plan?.title ?? "—",
      planCurrency: plan ? plan.currency : currency,
      planTotalMinor: plan?.totalMinor ?? 0,
      planPaidMinor: plan?.paidMinor ?? 0,
      billedMinor,
      paidMinor,
      balanceMinor: row.balanceMinor,
      lastPaymentDate: row.lastPayment ? formatArabicDate(row.lastPayment.date) : "—",
      ageDays: row.ageDays,
      oldestDate: row.oldestDate ? formatArabicDate(row.oldestDate) : "—",
    });
  }
  // (P-01/D-1) الترتيب داخل كل عملة (الأكبر رصيدًا بدلوها) — العملات بترتيب الدلاء.
  rows.sort((a, b) => {
    const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
    if (currencyOrder !== 0) return currencyOrder;
    return Number(b.balanceMinor) - Number(a.balanceMinor);
  });

  const debtRowCounts = emptyCurrencyRecord();
  for (const row of rows) {
    const currency = CURRENCIES.find((candidate) => candidate === row.currency) ?? base;
    debtRowCounts[currency] += 1;
  }
  const avgByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    const count = debtRowCounts[currency];
    avgByCurrency[currency] = count > 0 ? Math.round(totalDueByCurrency[currency] / count) : 0;
  }

  return {
    report: "debt",
    title: "المديونية المستحقة",
    subtitle: "أرصدة المرضى بتاريخ نهاية الفترة — من حركات الحساب المسجّلة، بكل عملة دلوها",
    periodLabel: `كما في ${formatArabicDate(asOf)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      ...moneyKpis("total", "إجمالي المديونية", totalDueByCurrency, "warn"),
      countKpi("count", "عدد صفوف المديونية", rows.length),
      ...moneyKpis("avg", "متوسط المديونية", avgByCurrency, "info"),
    ],
    columns: [
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "phone", label: "الهاتف" },
      { key: "currency", label: "العملة" },
      { key: "doctorName", label: "الطبيب" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "statusLabel", label: "حالة المريض" },
      { key: "planStart", label: "بداية العلاج" },
      { key: "planTitle", label: "الخطة" },
      { key: "planCurrency", label: "عملة الخطة" },
      { key: "planTotalMinor", label: "إجمالي الخطة الحالي (مرجعي)", type: "money", currencyKey: "planCurrency" },
      { key: "planPaidMinor", label: "مدفوع الخطة الحالي (مرجعي)", type: "money", currencyKey: "planCurrency" },
      { key: "billedMinor", label: "المفوتر والافتتاحي حتى نهاية الفترة", type: "money", currencyKey: "currency" },
      { key: "paidMinor", label: "صافي المدفوع حتى نهاية الفترة", type: "money", currencyKey: "currency" },
      { key: "balanceMinor", label: "المتبقي", type: "money", currencyKey: "currency" },
      { key: "lastPaymentDate", label: "آخر دفعة" },
      { key: "ageDays", label: "أيام التأخير", type: "count" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "الرصيد = الافتتاحي بعملته + صافي فواتير الدلو − تسوياته (+ الاستردادات)، وكلها حتى نهاية الفترة شاملًا بتوقيت العيادة؛ لا يحدّها تاريخ بداية الفترة.",
      "قيم الخطة ومدفوعها مراجع حالية من كامل السجل وليست لقطة تاريخية، ولا تُستخدم لاشتقاق المديونية.",
      "المريض باتفاقاتٍ بعملاتٍ متعددة يظهر صفًّا لكل عملة — لا يُجمع ولا يُطرح بين الدلاء.",
      "اضغط اسم المريض لفتح كشف حسابه.",
    ],
  };
}

/** حركة المديونية الشهرية ضمن حدود الفترة المختارة. */
function debtMovementReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const currency = filters.currency;
  const visibleCurrencies = currency === "all" ? CURRENCIES : [currency];
  // The report's chart uses the base currency; never show it for another bucket.
  const showBaseChart = currency === "all" || currency === base;
  const movementKpis = (key: string, label: string, amounts: Record<Currency, number>, tone?: KpiItem["tone"]) => {
    if (currency === "all") return moneyKpis(key, label, amounts, tone);
    const suffix = currency === base ? "" : `-${currency}`;
    return [moneyKpi(key + suffix, suffix ? `${label} (${currency})` : label, amounts[currency], currency, tone)];
  };
  const firstYear = filters.from.slice(0, 4);
  const lastYear = filters.to.slice(0, 4);
  const spansYears = firstYear !== lastYear;
  const yearLabel = spansYears ? `${firstYear} – ${lastYear}` : `سنة ${firstYear}`;
  const monthlyRows: ReportRow[] = [];
  // (P-01/D-1) الأشرطة بدلو العملة الأساسية وحده — التفصيل الكامل بكل عملة في الجدول.
  const bars: { label: string; minor: number }[] = [];

  const cursor = new Date(toUTC(startOfMonth(filters.from)));
  const end = toUTC(filters.to);
  for (; cursor.getTime() <= end; cursor.setUTCMonth(cursor.getUTCMonth() + 1)) {
    const monthStart = fromUTC(cursor.getTime());
    const monthEnd = endOfMonth(monthStart);
    const mFrom = monthStart < filters.from ? filters.from : monthStart;
    const mTo = monthEnd > filters.to ? filters.to : monthEnd;
    const name = monthName(cursor.getUTCMonth() + 1);
    const monthLabel = spansYears ? `${name} ${monthStart.slice(0, 4)}` : name;

    const newDebtByCurrency = emptyCurrencyRecord();
    const collectedByCurrency = emptyCurrencyRecord();
    const refundsByCurrency = emptyCurrencyRecord();
    for (const patient of ctx.movements) {
      if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
      if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;
      for (const invoice of patient.invoices) {
        if (invoice.date >= mFrom && invoice.date <= mTo) newDebtByCurrency[invoice.currency] += invoice.netMinor;
      }
      for (const payment of patient.payments) {
        if (payment.date < mFrom || payment.date > mTo) continue;
        if (payment.kind === "refund") refundsByCurrency[payment.settlementCurrency] += payment.settlementMinor;
        else collectedByCurrency[payment.settlementCurrency] += payment.settlementMinor;
      }
    }
    const openingByCurrency = balanceAsOf(ctx, addDays(mFrom, -1));
    const closingByCurrency = balanceAsOf(ctx, mTo);

    // (P-01/D-1) صفٌّ لكل (شهر × عملة نشطة) — لا عمود يمزج الدلاء.
    for (const currency of visibleCurrencies) {
      const active = newDebtByCurrency[currency] !== 0 || collectedByCurrency[currency] !== 0
        || refundsByCurrency[currency] !== 0 || openingByCurrency[currency] !== 0
        || closingByCurrency[currency] !== 0;
      if (!active) continue;
      monthlyRows.push({
        monthLabel,
        currency,
        openingMinor: openingByCurrency[currency],
        newDebtMinor: newDebtByCurrency[currency],
        collectedMinor: collectedByCurrency[currency],
        adjustmentsMinor: refundsByCurrency[currency],
        closingMinor: closingByCurrency[currency],
      });
    }
    if (showBaseChart) bars.push({ label: monthLabel, minor: closingByCurrency[base] });
  }

  const periodOpening = balanceAsOf(ctx, addDays(filters.from, -1));
  const periodClosing = balanceAsOf(ctx, filters.to);
  const sumByCurrency = (key: string): Record<Currency, number> => {
    // نجمع داخل الدلو فقط: كل صفٍّ يحمل عملته فتُضاف قيمته إلى دلوها.
    const result = emptyCurrencyRecord();
    for (const row of monthlyRows) {
      const currency = row.currency as Currency;
      result[currency] += Number(row[key] ?? 0);
    }
    return result;
  };

  return {
    report: "debt",
    title: "حركة المديونية الكاملة",
    subtitle: `${yearLabel} — رصيد أول المدة، ديون جديدة، تحصيل، تسويات، رصيد آخرها — لكل عملة دلوها`,
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      ...movementKpis("opening", "مديونية أول الفترة", periodOpening),
      ...movementKpis("new", "ديون جديدة", sumByCurrency("newDebtMinor"), "warn"),
      ...movementKpis("collected", "تحصيل ديون", sumByCurrency("collectedMinor"), "good"),
      ...movementKpis("adj", "تسويات (استردادات)", sumByCurrency("adjustmentsMinor"), "bad"),
      ...movementKpis("closing", "مديونية آخر الفترة", periodClosing, "warn"),
    ],
    monthly: {
      columns: [
        { key: "monthLabel", label: "الشهر" },
        { key: "currency", label: "العملة" },
        { key: "openingMinor", label: "مديونية أول المدة", type: "money", currencyKey: "currency", aggregate: "none" },
        { key: "newDebtMinor", label: "ديون جديدة", type: "money", currencyKey: "currency" },
        { key: "collectedMinor", label: "تحصيل ديون", type: "money", currencyKey: "currency" },
        { key: "adjustmentsMinor", label: "تسويات", type: "money", currencyKey: "currency" },
        { key: "closingMinor", label: "مديونية آخر المدة", type: "money", currencyKey: "currency", aggregate: "none" },
      ],
      rows: monthlyRows,
      barKey: "closingMinor",
    },
    bars,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "حركات كل شهر ضمن الأيام المختارة. الافتتاح رصيد نهاية اليوم السابق لأول يوم معروض، والإقفال رصيد نهاية آخر يوم معروض.",
      "«التسويات» هنا = الاستردادات؛ قيود التسوية اليدوية على ذمم المرضى تُقرأ من دفتر اليومية.",
      "فلتر العملة في حركة المديونية يختار عملة تسوية الحساب، وقد تختلف عن عملة السند.",
      showBaseChart
        ? "(P-01) الأشرطة بدلو العملة الأساسية وحده."
        : "أُخفي الرسم لأن العملة المختارة تختلف عن العملة الأساسية.",
    ],
  };
}

/** مجموع أرصدة المرضى (الموجبة فقط) بتاريخ معيّن — داخل كل دلو على حدة. */
function balanceAsOf(ctx: ReportContext, date: string): Record<Currency, number> {
  const result = emptyCurrencyRecord();
  for (const patient of ctx.movements) {
    const balances = balancesByCurrencyAt(patient, date);
    for (const currency of CURRENCIES) {
      result[currency] += Math.max(0, balances[currency]);
    }
  }
  return result;
}

// ─── تقرير أعمار الديون (Aging) ──────────────────────────────────────────────

const AGING_BUCKETS: { key: string; label: string; min: number; max: number }[] = [
  { key: "b0", label: "حالي (٠–٣٠)", min: 0, max: 30 },
  { key: "b31", label: "٣١–٦٠", min: 31, max: 60 },
  { key: "b61", label: "٦١–٩٠", min: 61, max: 90 },
  { key: "b91", label: "٩١–١٨٠", min: 91, max: 180 },
  { key: "b181", label: "أكثر من ١٨٠", min: 181, max: Number.MAX_SAFE_INTEGER },
];

export function agingReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const asOf = filters.to;
  const rows: ReportRow[] = [];
  // (P-01/D-1) فئات العمر بكل عملة على حدة — لا يُصنَّف دلوٌ بدلوٍ آخر.
  const bucketTotalsByCurrency = new Map<Currency, number[]>();
  for (const currency of CURRENCIES) bucketTotalsByCurrency.set(currency, AGING_BUCKETS.map(() => 0));
  const totalByCurrency = emptyCurrencyRecord();

  for (const row of filteredDebtRows(ctx, asOf)) {
    if (row.balanceMinor <= 0) continue;
    const currency = row.currency;
    totalByCurrency[currency] += row.balanceMinor;
    const bucketTotals = bucketTotalsByCurrency.get(currency) ?? AGING_BUCKETS.map(() => 0);
    const bucketIndex = AGING_BUCKETS.findIndex((b) => row.ageDays >= b.min && row.ageDays <= b.max);
    if (bucketIndex >= 0) bucketTotals[bucketIndex] += row.balanceMinor;
    const cells: Record<string, number> = {};
    for (const bucket of AGING_BUCKETS) cells[bucket.key] = 0;
    if (bucketIndex >= 0) cells[AGING_BUCKETS[bucketIndex].key] = row.balanceMinor;

    const patient = row.movement;
    rows.push({
      patientId: patient.patientId,
      patientName: patient.name,
      patientNumber: patient.patientNumber,
      phone: patient.phone ?? "—",
      currency,
      specialtyLabel: patientSpecialtyLabel(patient),
      statusLabel: PATIENT_STATUS_LABEL[patient.status],
      balanceMinor: row.balanceMinor,
      ...cells,
      ageDays: row.ageDays,
      oldestDate: row.oldestDate ? formatArabicDate(row.oldestDate) : "—",
    });
  }
  // (P-01/D-1) الترتيب داخل كل عملة (الأقدم دلوًّا) — العملات بترتيب الدلاء.
  rows.sort((a, b) => {
    const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
    if (currencyOrder !== 0) return currencyOrder;
    return Number(b.ageDays) - Number(a.ageDays);
  });

  const kpis: KpiItem[] = [...moneyKpis("total", "إجمالي المديونية", totalByCurrency, "warn")];
  for (let i = 0; i < AGING_BUCKETS.length; i++) {
    const byCurrency = emptyCurrencyRecord();
    for (const currency of CURRENCIES) {
      byCurrency[currency] = bucketTotalsByCurrency.get(currency)?.[i] ?? 0;
    }
    kpis.push(...moneyKpis(AGING_BUCKETS[i].key, AGING_BUCKETS[i].label, byCurrency, i >= 3 ? "bad" : i >= 2 ? "warn" : "calm"));
  }

  return {
    report: "aging",
    title: "أعمار الديون",
    subtitle: "توزيع المديونية على أعمارها — من عمر أقدم دين غير مغطّى (FIFO داخل كل عملة)",
    periodLabel: `كما في ${formatArabicDate(asOf)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis,
    columns: [
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "phone", label: "الهاتف" },
      { key: "currency", label: "العملة" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "statusLabel", label: "حالة المريض" },
      { key: "balanceMinor", label: "الرصيد", type: "money", currencyKey: "currency" },
      { key: "b0", label: "٠–٣٠", type: "money", currencyKey: "currency" },
      { key: "b31", label: "٣١–٦٠", type: "money", currencyKey: "currency" },
      { key: "b61", label: "٦١–٩٠", type: "money", currencyKey: "currency" },
      { key: "b91", label: "٩١–١٨٠", type: "money", currencyKey: "currency" },
      { key: "b181", label: "+١٨٠", type: "money", currencyKey: "currency" },
      { key: "ageDays", label: "أيام التأخير", type: "count" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "رصيد المريض كله في فترة عمر أقدم دين غير مغطّى بدلو عملته — العرف المحاسبي في أعمار الديون.",
      "(P-01) كل صفٍّ دلو عملة: المريض بعملتين يظهر صفين، لكلٍّ عمره ورصيده.",
    ],
  };
}

// ─── تقرير التحصيل ──────────────────────────────────────────────────────────

/** Pure report projection; exported so its real rows/KPIs can be tested without a database. */
export function collectionsReport(ctx: ReportContext, caller = "collections"): ReportResult {
  const { filters, base, doctors } = ctx;
  const { from, to } = filters;
  const nativeByCurrency = emptyCurrencyRecord();
  const refundsByCurrency = emptyCurrencyRecord();
  const nativeCurrencies = new Set<Currency>();
  const refundCurrencies = new Set<Currency>();
  const orderedReceipts: { row: ReportRow; sourceAt: string; id: number }[] = [];

  for (const patient of ctx.movements) {
    if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
    if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;

    for (const payment of patient.payments) {
      if (payment.date < from || payment.date > to) continue;
      if (filters.currency !== "all" && payment.currency !== filters.currency) continue;
      if (filters.method && payment.method !== filters.method) continue;
      if (filters.receivedBy && payment.createdBy !== filters.receivedBy) continue;

      const nativeMinor = payment.kind === "refund" ? -payment.amountMinor : payment.amountMinor;
      nativeByCurrency[payment.currency] += nativeMinor;
      nativeCurrencies.add(payment.currency);
      if (payment.kind === "refund") {
        refundsByCurrency[payment.currency] += payment.amountMinor;
        refundCurrencies.add(payment.currency);
      }

      // loadMovements already resolved and validated the linked target (including
      // cancelled invoices). A fallback account bucket is not evidence of an
      // agreement: never borrow a patient's current plan or invent an allocation.
      const targetLabel = payment.invoiceId != null ? `فاتورة #${payment.invoiceId}`
        : payment.planId != null ? `اتفاق #${payment.planId}`
          : payment.openingCurrency ? `رصيد افتتاحي (${payment.openingCurrency})`
            : "غير محدد في السند";
      const hasRecordedTarget = payment.invoiceId != null || payment.planId != null || payment.openingCurrency != null;
      const crossCurrency = hasRecordedTarget && payment.settlementCurrency !== payment.currency;

      const row: ReportRow = {
        receiptId: payment.id,
        date: formatArabicDate(payment.date),
        patientId: patient.patientId,
        patientName: patient.name,
        patientNumber: patient.patientNumber,
        // The stored refund kind also covers accounting reversals of wrong receipts.
        kindLabel: payment.kind === "refund" ? "استرداد / عكس" : "قبض",
        currency: payment.currency,
        nativeMinor,
        // Legacy payload compatibility only. Not an available report column:
        // every rendered/exported refund uses signed nativeMinor instead.
        amountText: formatMoney(payment.amountMinor, payment.currency),
        targetLabel,
        // This is the canonical recorded settlement, not a new FX calculation.
        // Unknown targets and same-currency receipts do not acquire YER figures.
        settlementText: crossCurrency ? formatMoney(signedSettlement(payment), payment.settlementCurrency) : "—",
        methodLabel: PAYMENT_METHOD_LABEL[payment.method] ?? payment.method,
        receiver: payment.createdBy ?? "—",
        note: payment.note ?? "",
      };
      orderedReceipts.push({ row, sourceAt: payment.at ?? payment.date, id: payment.id });
    }
  }
  // Source instants are normalized ISO UTC by the movement loader. Keep the
  // internal sort facts out of the public rows and use receipt ID for exact ties.
  const rows = orderedReceipts.sort((a, b) =>
    a.sourceAt === b.sourceAt ? b.id - a.id : a.sourceAt < b.sourceAt ? 1 : -1,
  ).map(({ row }) => row);

  const visibleCurrencies = CURRENCIES.filter((currency) => nativeCurrencies.has(currency)
    || filters.currency === currency || (rows.length === 0 && filters.currency === "all"));
  const kpis: KpiItem[] = [
    ...visibleCurrencies.map((currency) => moneyKpi(`cur-${currency}`, `صافي التحصيل (${currency})`,
      nativeByCurrency[currency], currency, "good",
      "مبالغ السندات المعروضة بعملتها الأصلية بعد الاستردادات والعكس؛ تشمل النقد والتحويل")),
    ...CURRENCIES.filter((currency) => refundCurrencies.has(currency)).map((currency) =>
      moneyKpi(`refunds-${currency}`, `استردادات (${currency})`, refundsByCurrency[currency], currency, "bad",
        "الاستردادات والعكس بعملة السند الأصلية؛ مخصومة بالفعل من صافي التحصيل")),
  ];

  return {
    report: caller === "debt" ? "debt" : "collections",
    title: caller === "debt" ? "تحصيل المديونيات خلال الفترة" : "تقرير التحصيل",
    subtitle: "التحصيل بعملة كل سند؛ وتظهر التسوية المسجّلة فقط عندما تختلف عملة الهدف المرتبط",
    periodLabel: `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    from, to, baseCurrency: base,
    kpis,
    columns: [
      { key: "date", label: "التاريخ" },
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "kindLabel", label: "النوع" },
      { key: "nativeMinor", label: "مبلغ السند", type: "money", currencyKey: "currency", stackCurrencyTotals: true },
      { key: "targetLabel", label: "مرجع السند" },
      { key: "settlementText", label: "التسوية بعملة أخرى" },
      { key: "methodLabel", label: "طريقة الدفع" },
      { key: "receiver", label: "المستلِم" },
      { key: "note", label: "ملاحظة" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "فلتر العملة يختار عملة السند الأصلية؛ جميع إجماليات التحصيل والاستردادات تخص السندات المعروضة وطريقة الدفع والمستلِم المختارين.",
      "فلتر الطبيب أو التخصص يختار مجموعة مرضى وفق ارتباطاتهم المسجّلة، ثم يعرض حركاتهم خلال الفترة؛ ولا ينسب كل سند إلى الطبيب أو التخصص المختار.",
      "التسوية بعملة مختلفة تظهر فقط لسند مرتبط بفاتورة أو اتفاق أو رصيد افتتاحي؛ وتستخدم قيمة التسوية المسجّلة، لا سعر صرف اليوم. لا تُجمع مع مبلغ السند أو بين العملات.",
      "«غير محدد في السند» تعني عدم وجود هدف صريح؛ لا تُستنتج عملة الاتفاق من خطة المريض الحالية، ولا تُخصّص الدفعة لدين بافتراض FIFO.",
      "الاسترداد والعكس يظهران بالسالب ويُخصمان من صافي العملة نفسها. السندات تعرض الحركات المسجّلة، ولا تُثبت وحدها أن نقدًا دخل الدرج أو خرج منه.",
    ],
  };
}


// ─── تقارير الخدمات والإجراءات ──────────────────────────────────────────────

export function servicesReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  /* (تقارير R1) من بنود الفاتورة نفسها: العدد = مجموع الكميات، والقيمة = نصيب البند
     من صافي الفاتورة. كانت تُقسم الفاتورة على «أوصافها المختلفة» فيضيع بندٌ متكرر
     وتُوزَّع القيمة بالتساوي. والطبيب والتخصص والخدمة بفلاتر البند نفسه. */
  const totals = new Map<string, {
    name: string; currency: Currency; count: number; totalMinor: number; patients: Set<number>;
  }>();

  for (const patient of ctx.movements) {
    for (const invoice of patient.invoices) {
      if (invoice.date < filters.from || invoice.date > filters.to) continue;
      for (const line of invoice.lines) {
        if (filters.doctorId && line.doctorId !== filters.doctorId) continue;
        if (filters.specialty && line.category !== filters.specialty) continue;
        if (filters.serviceId && line.serviceId !== filters.serviceId) continue;
        const key = `${line.serviceId ?? `d:${line.description}`}::${invoice.currency}`;
        const entry = totals.get(key) ?? {
          name: line.description, currency: invoice.currency, count: 0, totalMinor: 0, patients: new Set<number>(),
        };
        entry.count += line.quantity;
        entry.totalMinor += line.netMinor;
        entry.patients.add(patient.patientId);
        totals.set(key, entry);
      }
    }
  }

  const rows: ReportRow[] = [...totals.values()]
    .map((entry) => ({
      serviceName: entry.name,
      currency: entry.currency,
      count: entry.count,
      patients: entry.patients.size,
      totalMinor: entry.totalMinor,
    }))
    // (P-01/D-1) الترتيب داخل العملة — العملات بترتيب الدلاء، لا مقارنة بينها.
    .sort((a, b) => {
      const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
      if (currencyOrder !== 0) return currencyOrder;
      return Number(b.totalMinor) - Number(a.totalMinor);
    });

  const valueByCurrency = emptyCurrencyRecord();
  for (const row of rows) valueByCurrency[row.currency as Currency] += Number(row.totalMinor);

  return {
    report: "services",
    title: "تقارير الخدمات والإجراءات",
    subtitle: "ما أُنجز فعلًا من خدمات خلال الفترة وقيمته — لكل عملة دلوها",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("services", "خدمات منجزة", rows.reduce((s, r) => s + Number(r.count), 0)),
      ...moneyKpis("value", "قيمة الخدمات", valueByCurrency),
    ],
    columns: [
      { key: "serviceName", label: "الخدمة" },
      { key: "currency", label: "العملة" },
      { key: "count", label: "العدد", type: "count" },
      { key: "patients", label: "المرضى", type: "count" },
      { key: "totalMinor", label: "القيمة", type: "money", currencyKey: "currency" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "العدد مجموع كميات البنود، والقيمة نصيب البند من صافي فاتورته بعد الخصم.",
      "الخدمة نفسها بعملتين سطران بعملتيهما — لا يُجمع ولا يُرتَّب عبر العملات.",
    ],
  };
}
