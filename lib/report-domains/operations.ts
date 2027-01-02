import {
  CLINIC_TIME_ZONE, getPool, listLapsedPatients, listMissedAppointments,
  listOpenPastAppointments, payableAmountSql, payableSettledTotalSql,
} from "../db";
import { CURRENCIES, formatMoney, isCurrency, requireCurrency, type Currency } from "../money";
import { COMMON_COLUMNS, PATIENT_STATUS_LABEL } from "../reports-types";
import type { ReportResult, ReportRow } from "../reports-types";
import { CATEGORY_LABEL } from "../services-catalog";
import { VISIT_SOURCE_SUMMARY } from "../visit-financial-context";
import { UNVERIFIED_VISIT_INVOICE_LABEL } from "../visit-financial-presentation";
import {
  ReportInputError, appointmentOutcome, appointmentRates, balancesByCurrencyAt,
  clinicTime, clinicTodayISO, countKpi, emptyCurrencyRecord, filtersLabelOf,
  formatArabicDate, invoiceIndex, mainDoctorName, minutesBetween, moneyKpis,
  moneyRecordText, movementIndex, num, openLabOverdueCount, patientHasDoctor,
  patientHasSpecialty, patientSpecialtyLabel, rateText, toUTC, visitReportWork,
  visitsInRange,
} from "./shared";
import type { MovementPayment, ReportContext, ReportVisit } from "./types";

// ─── سجل الزيارات (تقارير R1) ──────────────────────────────────────────────

const VISIT_STATUS_LABEL: Record<string, string> = {
  waiting: "في الانتظار", called: "نودي", in_chair: "على الكرسي", done: "منتهية",
};

/**
 * (تقارير R1 — RPT-03) «من زار المركز»: كل زيارةٍ من سجل الزيارات نفسه، بفاتورةٍ أو
 * بدونها — بأوقات الوصول والنداء والجلوس والانتهاء، ومدة الانتظار والجلسة، والطبيب،
 * وهل فُوترت وحُصّلت. يعمل ليومٍ أو أسبوعٍ أو شهرٍ أو فترةٍ مخصّصة.
 */
export function visitsReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const visits = visitsInRange(ctx, filters.from, filters.to);
  const invoiceById = invoiceIndex(ctx);
  const byPatient = movementIndex(ctx);
  const rows: ReportRow[] = [];
  let waitTotal = 0; let waitCount = 0;
  let sessionTotal = 0; let sessionCount = 0;
  let invoiced = 0; let completed = 0; let firstVisits = 0;

  for (const visit of visits) {
    const invoice = visit.invoiceId !== null ? invoiceById.get(visit.invoiceId) : undefined;
    const patient = visit.patientId !== null ? byPatient.get(visit.patientId) : undefined;
    const waitMinutes = minutesBetween(visit.arrivedAt, visit.seatedAt);
    const sessionMinutes = minutesBetween(visit.seatedAt, visit.finishedAt);
    if (waitMinutes !== null) { waitTotal += waitMinutes; waitCount++; }
    if (sessionMinutes !== null) { sessionTotal += sessionMinutes; sessionCount++; }
    if (invoice) invoiced++;
    if (visit.status === "done") completed++;
    if (visit.firstVisit) firstVisits++;

    let collection = "—";
    if (invoice && patient) {
      const paid = patient.payments
        .filter((payment) => payment.invoiceId === invoice.id && payment.settlementCurrency === invoice.currency)
        .reduce((sum, payment) => sum + (payment.kind === "refund" ? -payment.settlementMinor : payment.settlementMinor), 0);
      collection = invoice.netMinor === 0 ? "بلا قيمة"
        : paid >= invoice.netMinor ? "مسدَّدة"
          : paid > 0 ? `جزئي (${formatMoney(paid, invoice.currency)})` : "غير محصّلة";
    }
    const work = visitReportWork(visit, invoice);
    const categories = [...new Set(work.map((line) => line.category).filter(Boolean))] as string[];

    rows.push({
      patientId: visit.patientId,
      visitDate: formatArabicDate(visit.date),
      arrivedTime: clinicTime(visit.arrivedAt),
      patientNumber: visit.patientNumber ?? "—",
      patientName: visit.patientName,
      phone: visit.phone ?? "—",
      kind: visit.firstVisit ? "مراجع جديد" : visit.patientId === null ? "بلا ملف" : "مراجع سابق",
      doctorName: visit.doctorId ? (doctors.get(visit.doctorId) ?? "—") : "—",
      specialtyLabel: categories.length ? categories.map((c) => CATEGORY_LABEL[c] ?? c).join("، ") : "—",
      appointment: visit.appointmentId ? "بموعد" : "بدون موعد",
      calledTime: clinicTime(visit.calledAt),
      seatedTime: clinicTime(visit.seatedAt),
      finishedTime: clinicTime(visit.finishedAt),
      waitMinutes: waitMinutes ?? "—",
      sessionMinutes: sessionMinutes ?? "—",
      statusLabel: VISIT_STATUS_LABEL[visit.status] ?? visit.status,
      services: work.length ? work.map((line) => line.description).join("، ") : "—",
      invoiceText: invoice ? formatMoney(invoice.netMinor, invoice.currency) : UNVERIFIED_VISIT_INVOICE_LABEL,
      workSource: VISIT_SOURCE_SUMMARY[ctx.visitSources?.get(visit.id)?.summary ?? "unresolved"],
      collection,
    });
  }

  return {
    report: "visits",
    title: "سجل الزيارات",
    subtitle: "كل زيارةٍ للمركز من سجل الزيارات نفسه — بفاتورةٍ أو بدونها",
    periodLabel: filters.from === filters.to
      ? formatArabicDate(filters.from)
      : `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("visits", "الزيارات", visits.length),
      countKpi("visitedPatients", "المرضى المراجعون", new Set(visits.map((visit) => visit.patientId ?? -visit.id)).size),
      countKpi("firstVisits", "مراجعون جدد", firstVisits, "good"),
      countKpi("completed", "زيارات منتهية", completed),
      countKpi("invoiced", "زيارات بفاتورة مباشرة", invoiced),
      countKpi("notInvoiced", "زيارات دون فاتورة مباشرة مثبتة", visits.length - invoiced, visits.length - invoiced > 0 ? "warn" : "calm"),
      { key: "avgWait", label: "متوسط الانتظار (دقيقة)", text: waitCount ? String(Math.round(waitTotal / waitCount)) : "—" },
      { key: "avgSession", label: "متوسط الجلسة (دقيقة)", text: sessionCount ? String(Math.round(sessionTotal / sessionCount)) : "—" },
    ],
    columns: [
      { key: "visitDate", label: "التاريخ" },
      { key: "arrivedTime", label: "الوصول" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "phone", label: "الهاتف" },
      { key: "kind", label: "جديد/سابق" },
      { key: "doctorName", label: "الطبيب" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "appointment", label: "الموعد" },
      { key: "calledTime", label: "النداء" },
      { key: "seatedTime", label: "الجلوس" },
      { key: "finishedTime", label: "الانتهاء" },
      { key: "waitMinutes", label: "الانتظار (د)" },
      { key: "sessionMinutes", label: "الجلسة (د)" },
      { key: "statusLabel", label: "الحالة" },
      { key: "services", label: "الخدمات" },
      { key: "workSource", label: "مصادر العمل — تحقق حالي" },
      { key: "invoiceText", label: "الفاتورة" },
      { key: "collection", label: "التحصيل" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "الطبيب طبيب الزيارة نفسها؛ و«مراجع جديد» أول زيارةٍ مسجّلة للمريض في السجل كله.",
      "الخدمات من إجراءات الزيارة المسجلة؛ عند غيابها تُعرض بنود الفاتورة المباشرة إن وجدت.",
      "مصادر العمل تحقق حالي للروابط المسجلة، لا حالة السداد ولا رصيدًا موزعًا على الزيارة. التفاصيل في صفحة الزيارة؛ المصادر غير المحسومة تبقى للمراجعة.",
      "غياب فاتورة مباشرة لا يثبت دينًا أو مجانية أو تغطية باتفاق سابق؛ يلزم التحقق من المصدر المالي للعمل.",
      "التحصيل: ما سُدّد من فاتورة الزيارة المباشرة بعملتها، وليس حالة سداد تغطية سابقة.",
    ],
  };
}

// ─── تقارير المرضى ──────────────────────────────────────────────────────────

/**
 * (تقارير R1 — RPT-01) المرضى الجدد: **كل** مريضٍ سُجّل في الفترة (patients.created_at)
 * — دفع أو لم يدفع، فُوتر أو لم يُفوتر. كان المريض بلا فاتورةٍ ولا دفعة يُسقَط.
 * والأعمدة المالية معلومةٌ إضافية بعملاتها، لا شرطٌ للظهور.
 */

// ─── تقرير المرضى الجدد ─────────────────────────────────────────────────────

export function patientsReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const rows: ReportRow[] = [];
  const billedByCurrency = emptyCurrencyRecord();
  const balanceByCurrency = emptyCurrencyRecord();
  let withoutFinance = 0;
  let withVisit = 0;
  const bySource = new Map<string, number>();
  const visitsByPatient = new Map<number, ReportVisit[]>();
  for (const visit of visitsInRange(ctx, filters.from, filters.to)) {
    if (visit.patientId === null) continue;
    const list = visitsByPatient.get(visit.patientId) ?? [];
    list.push(visit);
    visitsByPatient.set(visit.patientId, list);
  }

  for (const patient of ctx.movements) {
    if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
    if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;
    if (!patient.createdDate || patient.createdDate < filters.from || patient.createdDate > filters.to) continue;
    if (filters.serviceId && !patient.invoices.some((invoice) =>
      invoice.date >= filters.from && invoice.date <= filters.to
      && invoice.lines.some((line) => line.serviceId === filters.serviceId))) continue;

    const billed = emptyCurrencyRecord();
    const paid = emptyCurrencyRecord();
    for (const invoice of patient.invoices) billed[invoice.currency] += invoice.netMinor;
    for (const payment of patient.payments) {
      paid[payment.settlementCurrency] += payment.kind === "refund" ? -payment.settlementMinor : payment.settlementMinor;
    }
    const balances = balancesByCurrencyAt(patient, filters.to);
    const balance = emptyCurrencyRecord();
    for (const currency of CURRENCIES) {
      balance[currency] = Math.max(0, balances[currency]);
      billedByCurrency[currency] += billed[currency];
      balanceByCurrency[currency] += balance[currency];
    }
    const hasFinance = patient.invoices.length > 0 || patient.payments.length > 0;
    if (!hasFinance) withoutFinance++;
    const periodVisits = visitsByPatient.get(patient.patientId) ?? [];
    if (periodVisits.length > 0) withVisit++;
    const firstVisit = periodVisits[0];

    rows.push({
      patientId: patient.patientId,
      patientName: patient.name,
      patientNumber: patient.patientNumber,
      phone: patient.phone ?? "—",
      createdDate: formatArabicDate(patient.createdDate),
      createdSort: patient.createdDate,
      statusLabel: PATIENT_STATUS_LABEL[patient.status],
      visits: periodVisits.length,
      firstVisit: firstVisit ? formatArabicDate(firstVisit.date) : "—",
      doctorName: firstVisit?.doctorId ? (doctors.get(firstVisit.doctorId) ?? "—") : mainDoctorName(patient, doctors),
      specialtyLabel: patientSpecialtyLabel(patient),
      billedText: moneyRecordText(billed),
      paidText: moneyRecordText(paid),
      balanceText: moneyRecordText(balance),
      financeLabel: hasFinance ? "نعم" : "لا حركة مالية بعد",
      sourceLabel: patient.referralSource
        ? `${patient.referralSource}${patient.referredBy ? ` (${patient.referredBy})` : ""}`
        : "غير محدد",
    });
    const sourceKey = patient.referralSource ?? "غير محدد";
    bySource.set(sourceKey, (bySource.get(sourceKey) ?? 0) + 1);
  }
  rows.sort((a, b) => String(b.createdSort).localeCompare(String(a.createdSort)));
  /* (P3-8ب) من أين جاء المرضى الجدد — الأكثر أولًا، و«غير محدد» يُعدّ ولا يُخفى. */
  const sourceSummary = [...bySource.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ar"))
    .map(([source, count]) => `${source}: ${count}`)
    .join(" · ");

  return {
    report: "patients",
    title: "تقارير المرضى — المرضى الجدد",
    subtitle: "كل مريضٍ سُجّل خلال الفترة — دفع أو لم يدفع",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("new", "مرضى جدد", rows.length, "good"),
      countKpi("newWithVisit", "زاروا المركز في الفترة", withVisit),
      countKpi("newWithoutFinance", "بلا حركة مالية بعد", withoutFinance, withoutFinance > 0 ? "info" : "calm"),
      ...moneyKpis("billed", "قيمة تعاملهم", billedByCurrency),
      ...moneyKpis("balance", "أرصدتهم الآن", balanceByCurrency, "warn"),
    ],
    columns: [
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "phone", label: "الهاتف" },
      { key: "createdDate", label: "تاريخ التسجيل" },
      { key: "statusLabel", label: "الحالة" },
      { key: "visits", label: "زيارات الفترة", type: "count" },
      { key: "firstVisit", label: "أول زيارة" },
      { key: "doctorName", label: "الطبيب" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "billedText", label: "قيمة التعامل" },
      { key: "paidText", label: "المدفوع" },
      { key: "balanceText", label: "الرصيد" },
      { key: "financeLabel", label: "حركة مالية" },
      { key: "sourceLabel", label: "المصدر" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "الأعمدة المالية بعملاتها — لا يُجمع بين عملات. والمريض يظهر وإن لم تكن له حركة مالية.",
      ...(sourceSummary ? [`من أين جاؤوا: ${sourceSummary}`] : []),
    ],
  };
}

// ─── كشف حساب مريض (داخل المركز) ─────────────────────────────────────────────

/** Pure projection of the canonical patient movements; exported for cutoff regression tests. */
export function patientStatementReport(ctx: ReportContext): ReportResult {
  const { filters, base } = ctx;
  const patient = ctx.movements.find((p) => p.patientId === filters.patientId);
  if (!patient) throw new ReportInputError("المريض غير موجود.");

  // A statement runs from file opening through the selected clinic-date cutoff.
  // Keep rows and every activity KPI on that same boundary as balancesByCurrencyAt.
  const invoices = patient.invoices.filter((invoice) => invoice.date <= filters.to);
  const payments = patient.payments.filter((payment) => payment.date <= filters.to);
  const lastVisit = ctx.visits
    .filter((visit) => visit.patientId === patient.patientId && visit.date <= filters.to)
    .reduce<string | null>((latest, visit) => !latest || visit.date > latest ? visit.date : latest, null);

  // (P-01/D-1) كشف الحساب دفاترُ فرعية بكل عملة: مدين/دائن/رصيد جارٍ داخل
  // الدلو — لا يُطرح دفعُ دلوٍ من فواتير دلوٍ آخر.
  const grossByCurrency = emptyCurrencyRecord();
  const billedByCurrency = emptyCurrencyRecord();
  const paidByCurrency = emptyCurrencyRecord();
  const refundsByCurrency = emptyCurrencyRecord();
  const balanceByCurrency = emptyCurrencyRecord();
  for (const invoice of invoices) {
    grossByCurrency[invoice.currency] += invoice.totalMinor;
    billedByCurrency[invoice.currency] += invoice.netMinor;
  }
  for (const payment of payments) {
    if (payment.kind === "refund") refundsByCurrency[payment.settlementCurrency] += payment.settlementMinor;
    else paidByCurrency[payment.settlementCurrency] += payment.settlementMinor;
  }
  const discountsByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    discountsByCurrency[currency] = grossByCurrency[currency] - billedByCurrency[currency];
    balanceByCurrency[currency] = balancesByCurrencyAt(patient, filters.to)[currency];
  }
  const lastPayment = payments.filter((p) => p.kind !== "refund").reduce<MovementPayment | null>((latest, payment) =>
    !latest || payment.date > latest.date || (payment.date === latest.date && payment.id > latest.id) ? payment : latest, null);

  // أحداث الكشف موسومة بدلو عملتها — رصيدٌ جارٍ لكل دلوٍ على حدة.
  const events: { date: string; description: string; currency: Currency; debit: number; credit: number }[] = [];
  for (const currency of CURRENCIES) {
    const opening = patient.openings[currency];
    if (!opening || opening.date > filters.to) continue;
    events.push({
      date: opening.date, description: "رصيد افتتاحي (قبل تشغيل النظام)",
      currency, debit: opening.minor, credit: 0,
    });
  }
  for (const invoice of invoices) {
    events.push({
      date: invoice.date,
      description: invoice.items.length > 0 ? invoice.items.join("، ") : `فاتورة #${invoice.id}`,
      currency: invoice.currency,
      debit: invoice.netMinor,
      credit: 0,
    });
  }
  for(const correction of patient.currencyCorrections??[]){
    events.push({date:correction.issuedDate,description:`الفاتورة الأصلية ${correction.invoiceNumber}`,currency:correction.currency,debit:correction.minor,credit:0});
    events.push({date:correction.date,description:`إبطال عملة الفاتورة ${correction.invoiceNumber}`,currency:correction.currency,debit:0,credit:correction.minor});
  }
  for (const payment of payments) {
    if(payment.allocation){
      const a=payment.allocation,refund=payment.kind==="refund",date=clinicTodayISO(new Date(a.createdAt));
      events.push({date:payment.date,description:`${refund?"استرداد":"سند"} #${payment.id}: ${formatMoney(payment.amountMinor,payment.currency)} — تسوية الأصل`,currency:"YER",debit:refund?a.sourceMinor:0,credit:refund?0:a.sourceMinor});
      events.push({date,description:`إعادة تصنيف تسوية السند #${payment.id} — عكس الأثر اليمني دون نقد`,currency:"YER",debit:refund?0:a.sourceMinor,credit:refund?a.sourceMinor:0});
      events.push({date,description:`إعادة تصنيف تسوية السند #${payment.id} — الأثر السعودي دون نقد`,currency:"SAR",debit:refund?a.targetMinor:0,credit:refund?0:a.targetMinor});
      continue;
    }
    if (payment.kind === "refund") {
      events.push({
        date: payment.date, description: `استرداد ${formatMoney(payment.amountMinor, payment.currency)}`,
        currency: payment.settlementCurrency, debit: payment.settlementMinor, credit: 0,
      });
    } else {
      events.push({
        date: payment.date,
        description: `دفعة ${formatMoney(payment.amountMinor, payment.currency)}${payment.method === "transfer" ? " (حوالة)" : ""}`,
        currency: payment.settlementCurrency,
        debit: 0,
        credit: payment.settlementMinor,
      });
    }
  }
  // ترتيب: العملة أولًا (الأساس ثم البقية) ثم التاريخ داخل الدلو — دفترٌ لكل عملة.
  events.sort((a, b) => {
    const currencyOrder = CURRENCIES.indexOf(a.currency) - CURRENCIES.indexOf(b.currency);
    if (currencyOrder !== 0) return currencyOrder;
    if (a.date < b.date) return -1;
    if (a.date > b.date) return 1;
    return a.description.localeCompare(b.description);
  });

  const runningByCurrency = emptyCurrencyRecord();
  const ledgerRows: ReportRow[] = events.map((event) => {
    runningByCurrency[event.currency] += event.debit - event.credit;
    return {
      currency: event.currency,
      date: formatArabicDate(event.date),
      description: event.description,
      debitMinor: event.debit,
      creditMinor: event.credit,
      balanceMinor: runningByCurrency[event.currency],
    };
  });

  return {
    report: "patient-statement",
    title: "كشف حساب المريض",
    subtitle: `${patient.name} — ملف ${patient.patientNumber}${patient.phone ? ` — ${patient.phone}` : ""}`,
    periodLabel: `من فتح الملف حتى ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      ...moneyKpis("treatment", "إجمالي قيمة العلاج", grossByCurrency),
      ...moneyKpis("discounts", "إجمالي الخصومات", discountsByCurrency, "info"),
      ...moneyKpis("paid", "إجمالي ما دُفع", paidByCurrency, "good"),
      ...moneyKpis("refunds", "المرتجعات", refundsByCurrency, "bad"),
      ...moneyKpis("balance", "الرصيد المتبقي", balanceByCurrency, balanceByCurrency[base] > 0 ? "warn" : "good"),
      { key: "lastPayment", label: "آخر دفعة", text: lastPayment ? formatArabicDate(lastPayment.date) : "—" },
      { key: "lastVisit", label: "آخر زيارة", text: formatArabicDate(lastVisit) },
    ],
    columns: [
      { key: "currency", label: "العملة" },
      { key: "date", label: "التاريخ" },
      { key: "description", label: "البيان" },
      { key: "debitMinor", label: "مدين", type: "money", currencyKey: "currency" },
      { key: "creditMinor", label: "دائن", type: "money", currencyKey: "currency" },
      { key: "balanceMinor", label: "الرصيد", type: "money", currencyKey: "currency", aggregate: "none" },
    ],
    rows: ledgerRows,
    actions: [
      { label: "نسخة الطباعة الرسمية", href: `/print/statement/${patient.patientId}?${new URLSearchParams({ from: filters.from, to: filters.to })}` },
      { label: "ملف المريض الكامل", href: `/patients/${patient.patientId}` },
    ],
    filtersLabel: "حساب المريض كاملًا حتى التاريخ المحدد · جميع العملات، كل عملة على حدة",
    notes: [
      "الرصيد = الافتتاحي بعملة الدلو + صافي فواتيره − تسوياته حتى التاريخ المحدد. الخصم داخل صافي الفاتورة.",
      "الكشف من فتح الملف؛ بداية الفترة ومرشّحات الطبيب والتخصص والخدمة وطريقة الدفع لا تستبعد حركات من حساب المريض.",
      "(P-01) الكشف دفاتر فرعية بكل عملة — رصيدٌ جارٍ لكل دلو، لا يمتد لدلوٍ آخر.",
    ],
  };
}



// ─── المواعيد ────────────────────────────────────────────────────────────────

const APPOINTMENT_STATUS_LABEL: Record<string, string> = {
  booked: "محجوز",
  arrived: "وصل",
  done: "تمّت",
  cancelled: "ملغي",
  no_show: "لم يحضر",
};

export async function appointmentsReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows } = await getPool().query<{
    id: number; patient_id: number; patient_name: string; patient_number: string;
    date: string; time: string; duration_minutes: number; status: string;
    doctor_name: string | null; service_name: string | null; specialty: string | null;
    patient_confirmed: boolean;
  }>(
    `SELECT a.id, a.patient_id, p.full_name AS patient_name, p.patient_number,
            a.scheduled_date::text AS date, LEFT(a.scheduled_time::text, 5) AS time,
            a.duration_minutes, a.status, d.name AS doctor_name,
            COALESCE(s.name_ar, a.appointment_type) AS service_name,
            s.specialty,
            (a.patient_confirmed_at IS NOT NULL) AS patient_confirmed
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id
       LEFT JOIN parties d ON d.id = a.doctor_id
       LEFT JOIN appointment_services s ON s.id = a.service_id
      WHERE a.scheduled_date BETWEEN $1::date AND $2::date
        AND ($3::int IS NULL OR a.doctor_id = $3::int)
        AND ($4::int IS NULL OR a.patient_id = $4::int)
        AND ($5::text IS NULL OR s.specialty = $5::text)
      ORDER BY a.scheduled_date, a.scheduled_time, a.id`,
    [filters.from, filters.to, filters.doctorId, filters.patientId, filters.specialty],
  );

  const done = rows.filter((row) => row.status === "done").length;
  // (Reports R4) قاعدةٌ واحدة لنتيجة الموعد ونسبه — تقرير المواعيد وأداء المواعيد والملخّص.
  const attended = rows.filter((row) => appointmentOutcome(row.status) === "attended").length;
  const noShow = rows.filter((row) => row.status === "no_show").length;
  const cancelled = rows.filter((row) => row.status === "cancelled").length;
  const confirmed = rows.filter((row) => row.patient_confirmed).length;
  const attendanceRate = appointmentRates({ total: rows.length, attended, noShow, cancelled }).attendanceRate;

  return {
    report: "appointments",
    title: "تقرير المواعيد",
    subtitle: "الحجوزات وحالات الحضور وعدم الحضور خلال الفترة",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("appointments", "إجمالي المواعيد", rows.length),
      countKpi("done", "تمّت", done, "good"),
      countKpi("attended", "حضروا (وصل أو تمّت)", attended, "good"),
      countKpi("no-show", "لم يحضر", noShow, noShow > 0 ? "warn" : "calm"),
      countKpi("cancelled", "ملغاة", cancelled),
      countKpi("confirmed", "أكدها المريض", confirmed, "calm"),
      { key: "attendance-rate", label: "نسبة الحضور", text: rateText(attendanceRate), tone: attendanceRate === null || attendanceRate >= 80 ? "good" : "warn" },
    ],
    columns: [
      COMMON_COLUMNS.patient,
      { key: "date", label: "التاريخ", type: "date" },
      { key: "time", label: "الوقت" },
      { key: "doctorName", label: "الطبيب" },
      { key: "serviceName", label: "نوع الموعد" },
      { key: "durationMinutes", label: "المدة (دقيقة)", type: "count" },
      { key: "statusLabel", label: "الحالة" },
      { key: "confirmedLabel", label: "تأكيد المريض" },
    ],
    rows: rows.map((row) => ({
      patientId: row.patient_id,
      patientName: row.patient_name,
      patientNumber: row.patient_number,
      date: row.date,
      time: row.time,
      doctorName: row.doctor_name ?? "—",
      serviceName: row.service_name ?? "—",
      durationMinutes: row.duration_minutes,
      statusLabel: APPOINTMENT_STATUS_LABEL[row.status] ?? row.status,
      confirmedLabel: row.patient_confirmed ? "نعم" : "لا",
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "نسبة الحضور = حضر («وصل» أو «تمّت») ÷ (حضر + لم يحضر). الإلغاء والمواعيد المفتوحة خارج المقام.",
      filters.serviceId ? "فلتر «الخدمة» السريري لا يطبّق على خدمات الحجز لأنها دليل مستقل؛ استخدم التخصص والطبيب هنا." : "",
    ].filter(Boolean),
  };
}

// ─── خطط العلاج ───────────────────────────────────────────────────────────────

export async function treatmentPlansReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows } = await getPool().query<{
    id: number; patient_id: number; patient_name: string; patient_number: string;
    title: string; status: string; start_date: string; specialty: string | null;
    doctor_name: string | null; base_currency: string; total_minor: string;
    consent_at: Date | null; items_count: string; done_items: string;
  }>(
    `SELECT tp.id, tp.patient_id, p.full_name AS patient_name, p.patient_number,
            tp.title, tp.status, tp.start_date::text AS start_date, tp.specialty,
            d.name AS doctor_name, tp.base_currency, tp.total_minor::text,
            tp.consent_at,
            (SELECT COUNT(*)::text FROM plan_items pi WHERE pi.plan_id = tp.id) AS items_count,
            (SELECT COUNT(*)::text FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.status = 'done') AS done_items
       FROM treatment_plans tp
       JOIN patients p ON p.id = tp.patient_id
       LEFT JOIN parties d ON d.id = tp.primary_doctor_id
      WHERE tp.start_date BETWEEN $1::date AND $2::date
        AND ($3::int IS NULL OR tp.patient_id = $3::int)
        AND ($4::int IS NULL OR tp.primary_doctor_id = $4::int
             OR EXISTS (SELECT 1 FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.doctor_id = $4::int))
        AND ($5::text IS NULL OR tp.specialty = $5::text
             OR EXISTS (SELECT 1 FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.category = $5::text))
        AND ($6::int IS NULL OR EXISTS (SELECT 1 FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.service_id = $6::int))
      ORDER BY tp.start_date DESC, tp.id DESC`,
    [filters.from, filters.to, filters.patientId, filters.doctorId, filters.specialty, filters.serviceId],
  );

  const normalized = rows
    .map((row) => {
      const currency = requireCurrency(row.base_currency, "خطة علاج", row.id);
      const totalMinor = num(row.total_minor);
      const itemsCount = num(row.items_count);
      const doneItems = num(row.done_items);
      return { ...row, currency, totalMinor, itemsCount, doneItems };
    })
    .filter((row) => filters.currency === "all" || row.currency === filters.currency);
  const valueByCurrency = emptyCurrencyRecord();
  for (const row of normalized) valueByCurrency[row.currency] += row.totalMinor;

  return {
    report: "treatment-plans",
    title: "تقرير خطط العلاج",
    subtitle: "الخطط التي بدأت خلال الفترة وتقدمها وموافقة المريض",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("plans", "خطط بدأت", normalized.length),
      countKpi("active", "جارية", normalized.filter((row) => row.status === "active").length, "calm"),
      countKpi("completed", "مكتملة", normalized.filter((row) => row.status === "completed").length, "good"),
      countKpi("consented", "بموافقة موثقة", normalized.filter((row) => row.consent_at !== null).length, "good"),
      ...moneyKpis("plans-value", "قيمة الاتفاقات", valueByCurrency, "calm"),
    ],
    columns: [
      COMMON_COLUMNS.patient,
      { key: "title", label: "الخطة" },
      { key: "startDate", label: "تاريخ البدء", type: "date" },
      { key: "doctorName", label: "الطبيب" },
      { key: "specialtyLabel", label: "التخصص" },
      { key: "statusLabel", label: "الحالة" },
      { key: "progress", label: "التقدم" },
      { key: "currency", label: "العملة" },
      { key: "totalMinor", label: "قيمة الخطة", type: "money", currencyKey: "currency" },
      { key: "consentLabel", label: "الموافقة" },
    ],
    rows: normalized.map((row) => ({
      patientId: row.patient_id,
      patientName: row.patient_name,
      patientNumber: row.patient_number,
      title: row.title,
      startDate: row.start_date,
      doctorName: row.doctor_name ?? "—",
      specialtyLabel: row.specialty ? (CATEGORY_LABEL[row.specialty] ?? row.specialty) : "عام",
      statusLabel: row.status === "active" ? "جارية" : row.status === "completed" ? "مكتملة" : row.status === "cancelled" ? "ملغاة" : row.status,
      progress: `${row.doneItems}/${row.itemsCount}`,
      currency: row.currency,
      totalMinor: row.totalMinor,
      consentLabel: row.consent_at ? "موثقة" : "غير موثقة",
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: ["الفترة هنا هي تاريخ بدء الخطة؛ قيمة الخطة اتفاق وليست مديونية مستحقة."],
  };
}

// ─── المختبر ─────────────────────────────────────────────────────────────────

export async function labReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows } = await getPool().query<{
    id: number; patient_id: number; patient_name: string; patient_number: string;
    work_type: string; status: string; sent_date: string; due_date: string;
    lab_name: string; doctor_name: string | null; cost_minor: string | null;
    cost_currency: string | null; remake_original_id: number | null;
  }>(
    `SELECT l.id, l.patient_id, p.full_name AS patient_name, p.patient_number,
            COALESCE(ls.name, l.work_type) AS work_type, l.status,
            l.sent_date::text AS sent_date, l.due_date::text AS due_date,
            l.lab_name, d.name AS doctor_name,
            l.cost_minor::text, l.cost_currency, l.remake_original_id
       FROM lab_orders l
       JOIN patients p ON p.id = l.patient_id
       LEFT JOIN parties d ON d.id = l.doctor_id
       LEFT JOIN lab_services ls ON ls.id = l.lab_service_id
      WHERE l.sent_date BETWEEN $1::date AND $2::date
        AND ($3::int IS NULL OR l.patient_id = $3::int)
        AND ($4::int IS NULL OR l.doctor_id = $4::int)
      ORDER BY l.due_date, l.id`,
    [filters.from, filters.to, filters.patientId, filters.doctorId],
  );

  const normalized = rows.map((row) => {
    const currency = row.cost_currency && isCurrency(row.cost_currency) ? row.cost_currency : base;
    const costMinor = row.cost_minor === null ? 0 : num(row.cost_minor);
    const open = !["received", "delivered", "cancelled"].includes(row.status);
    const daysLate = open && row.due_date < filters.to
      ? Math.max(0, Math.round((toUTC(filters.to) - toUTC(row.due_date)) / 86_400_000))
      : 0;
    return { ...row, currency, costMinor, daysLate };
  }).filter((row) => filters.currency === "all" || row.currency === filters.currency);
  const costByCurrency = emptyCurrencyRecord();
  for (const row of normalized) costByCurrency[row.currency] += row.costMinor;

  const statusLabel: Record<string, string> = {
    needed: "لم يُرسل بعد", sent: "عند المختبر", in_progress: "قيد التصنيع",
    received: "وصل العيادة", delivered: "رُكّب للمريض", remake: "إعادة تصنيع", cancelled: "ملغى",
  };

  return {
    report: "lab",
    title: "تقرير أعمال المختبر",
    subtitle: "الأعمال المرسلة خلال الفترة ومواعيدها وإعادات التصنيع وتكاليفها",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("lab-orders", "أعمال المختبر", normalized.length),
      countKpi("lab-late", "متأخرة حتى نهاية الفترة", normalized.filter((row) => row.daysLate > 0).length, "warn"),
      countKpi("lab-open-overdue", "كل المتأخر المفتوح (أيًّا كان الإرسال)", await openLabOverdueCount(filters.to, filters.doctorId), "bad"),
      countKpi("lab-remakes", "إعادة تصنيع", normalized.filter((row) => row.status === "remake" || row.remake_original_id !== null).length, "warn"),
      countKpi("lab-delivered", "رُكبت للمريض", normalized.filter((row) => row.status === "delivered").length, "good"),
      ...moneyKpis("lab-cost", "تكلفة المختبر", costByCurrency, "calm"),
    ],
    columns: [
      COMMON_COLUMNS.patient,
      { key: "workType", label: "العمل" },
      { key: "labName", label: "المختبر" },
      { key: "doctorName", label: "الطبيب" },
      { key: "sentDate", label: "أُرسل", type: "date" },
      { key: "dueDate", label: "الاستحقاق", type: "date" },
      { key: "statusLabel", label: "الحالة" },
      { key: "daysLate", label: "أيام التأخير", type: "count" },
      { key: "currency", label: "العملة" },
      { key: "costMinor", label: "التكلفة", type: "money", currencyKey: "currency" },
    ],
    rows: normalized.map((row) => ({
      patientId: row.patient_id,
      patientName: row.patient_name,
      patientNumber: row.patient_number,
      workType: row.work_type,
      labName: row.lab_name,
      doctorName: row.doctor_name ?? "—",
      sentDate: row.sent_date,
      dueDate: row.due_date,
      statusLabel: statusLabel[row.status] ?? row.status,
      daysLate: row.daysLate,
      currency: row.currency,
      costMinor: row.costMinor,
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "التأخير يُقاس حتى نهاية الفترة المختارة للأعمال التي لم تصل/تُركب/تُلغَ.",
      "لا تُطرح تكلفة المختبر من إيراد بعملة أخرى؛ كل تكلفة تبقى في دلو عملتها.",
    ],
  };
}

// ─── المخزون ─────────────────────────────────────────────────────────────────

export async function inventoryReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows } = await getPool().query<{
    id: number; name: string; unit: string; category: string; min_level: string;
    balance: string; period_in: string; period_out: string; period_adjust: string;
    movements_count: string; nearest_expiry: string | null;
  }>(
    `SELECT i.id, i.name, i.unit, i.category, i.min_level::text,
            COALESCE(SUM(CASE
              WHEN m.kind = 'out' THEN -ABS(m.qty)
              WHEN m.kind = 'adjust' THEN m.qty
              ELSE ABS(m.qty) END), 0)::text AS balance,
            COALESCE(SUM(CASE WHEN (m.created_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date AND m.kind = 'in'
              THEN ABS(m.qty) ELSE 0 END), 0)::text AS period_in,
            COALESCE(SUM(CASE WHEN (m.created_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date AND m.kind = 'out'
              THEN ABS(m.qty) ELSE 0 END), 0)::text AS period_out,
            COALESCE(SUM(CASE WHEN (m.created_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date AND m.kind = 'adjust'
              THEN m.qty ELSE 0 END), 0)::text AS period_adjust,
            COUNT(m.id) FILTER (WHERE (m.created_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date)::text AS movements_count,
            MIN(CASE WHEN m.expiry_date IS NOT NULL AND m.expiry_date >= $3::date THEN m.expiry_date::text END) AS nearest_expiry
       FROM inventory_items i
       LEFT JOIN inventory_movements m ON m.item_id = i.id
      WHERE i.is_active
      GROUP BY i.id, i.name, i.unit, i.category, i.min_level
      ORDER BY i.name`,
    [CLINIC_TIME_ZONE, filters.from, filters.to],
  );

  const normalized = rows.map((row) => {
    const balance = Number(row.balance);
    const minLevel = Number(row.min_level);
    const status = balance <= 0 ? "out" : minLevel > 0 && balance < minLevel ? "low" : "ok";
    return { ...row, balance, minLevel, status };
  });

  return {
    report: "inventory",
    title: "تقرير المخزون",
    subtitle: "الأرصدة الدفترية الإجمالية المشتقة من الحركات وحركة الفترة (لا تمثل الصالح للصرف)",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("items", "الأصناف النشطة", normalized.length),
      countKpi("out", "رصيد دفتري نافد", normalized.filter((row) => row.status === "out").length, "bad"),
      countKpi("low", "الرصيد الدفتري تحت الحد", normalized.filter((row) => row.status === "low").length, "warn"),
      countKpi("moved", "أصناف تحركت بالفترة", normalized.filter((row) => num(row.movements_count) > 0).length, "calm"),
    ],
    columns: [
      { key: "name", label: "الصنف" },
      { key: "category", label: "الفئة" },
      { key: "unit", label: "الوحدة" },
      { key: "balance", label: "الرصيد الدفتري الإجمالي", type: "count" },
      { key: "minLevel", label: "حد الطلب", type: "count" },
      { key: "statusLabel", label: "حالة الرصيد الدفتري" },
      { key: "periodIn", label: "إدخال الفترة", type: "count" },
      { key: "periodOut", label: "صرف الفترة", type: "count" },
      { key: "periodAdjust", label: "تسوية الفترة", type: "count" },
      { key: "nearestExpiry", label: "أقرب صلاحية", type: "date" },
    ],
    rows: normalized.map((row) => ({
      name: row.name,
      category: row.category,
      unit: row.unit,
      balance: row.balance,
      minLevel: row.minLevel,
      statusLabel: row.status === "out" ? "رصيد دفتري نافد" : row.status === "low" ? "رصيد دفتري تحت الحد" : "رصيد دفتري موجود",
      periodIn: Number(row.period_in),
      periodOut: Number(row.period_out),
      periodAdjust: Number(row.period_adjust),
      nearestExpiry: row.nearest_expiry ?? "",
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "الرصيد ليس حقلًا مخزنًا؛ هو مجموع حركات الإدخال − الصرف + التسويات.",
      "الرصيد الدفتري يشمل الدفعات غير الصالحة للصرف؛ استخدم شاشة المخزون أو العهدة لمعرفة المتاح الحالي بعد التحقق من الصلاحية.",
      "لا نجمع كميات أصناف بوحدات مختلفة في KPI واحد حتى لا نخلط علبةً بملليلتر.",
    ],
  };
}

// ─── الموردون والمختبرات الدائنة ─────────────────────────────────────────────

export async function suppliersReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const { rows } = await getPool().query<{
    id: number; party_id: number; party_name: string; party_kind: string;
    description: string; due_date: string | null; currency: string; amount_minor: string;
    settled_minor: string; created_date: string;
  }>(
    `SELECT b.id, b.party_id, p.name AS party_name, p.kind AS party_kind,
            b.description, b.due_date::text, b.currency,
            ${payableAmountSql("b", { timeZoneParam: "$1", dateParam: "$2" })}::text AS amount_minor,
            ${payableSettledTotalSql("b", { timeZoneParam: "$1", dateParam: "$2" })}::text AS settled_minor,
            (b.created_at AT TIME ZONE $1)::date::text AS created_date
       FROM payables b
       JOIN parties p ON p.id = b.party_id
      WHERE p.kind IN ('supplier', 'lab')
        AND (b.created_at AT TIME ZONE $1)::date <= $2::date
      ORDER BY COALESCE(b.due_date, DATE '9999-12-31'), b.id`,
    [CLINIC_TIME_ZONE, filters.to],
  );

  const normalized = rows.map((row) => {
    const currency = requireCurrency(row.currency, "التزام مورد", row.id);
    const amountMinor = num(row.amount_minor);
    const settledMinor = num(row.settled_minor);
    const remainingMinor = Math.max(0, amountMinor - settledMinor);
    const overdue = remainingMinor > 0 && row.due_date !== null && row.due_date < filters.to;
    return { ...row, currency, amountMinor, settledMinor, remainingMinor, overdue };
  }).filter((row) => (filters.currency === "all" || row.currency === filters.currency) && row.remainingMinor > 0);
  const outstandingByCurrency = emptyCurrencyRecord();
  for (const row of normalized) outstandingByCurrency[row.currency] += row.remainingMinor;

  return {
    report: "suppliers",
    title: "تقرير الموردين والذمم الدائنة",
    subtitle: "الالتزامات القائمة حتى نهاية الفترة للموردين والمختبرات",
    periodLabel: `حتى ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("payables", "التزامات مفتوحة", normalized.length),
      countKpi("overdue", "متأخرة", normalized.filter((row) => row.overdue).length, "warn"),
      countKpi("suppliers", "جهات دائنة", new Set(normalized.map((row) => row.party_id)).size),
      ...moneyKpis("outstanding", "المتبقي المستحق", outstandingByCurrency, "bad"),
    ],
    columns: [
      { key: "partyName", label: "الجهة" },
      { key: "partyKind", label: "النوع" },
      { key: "description", label: "البيان" },
      { key: "createdDate", label: "تاريخ القيد", type: "date" },
      { key: "dueDate", label: "الاستحقاق", type: "date" },
      { key: "currency", label: "العملة" },
      { key: "amountMinor", label: "الأصل", type: "money", currencyKey: "currency" },
      { key: "settledMinor", label: "المسدّد", type: "money", currencyKey: "currency" },
      { key: "remainingMinor", label: "المتبقي", type: "money", currencyKey: "currency" },
      { key: "statusLabel", label: "الحالة" },
    ],
    rows: normalized.map((row) => ({
      partyName: row.party_name,
      partyKind: row.party_kind === "lab" ? "مختبر" : "مورّد",
      description: row.description,
      createdDate: row.created_date,
      dueDate: row.due_date ?? "",
      currency: row.currency,
      amountMinor: row.amountMinor,
      settledMinor: row.settledMinor,
      remainingMinor: row.remainingMinor,
      statusLabel: row.overdue ? "متأخر" : "مستحق",
    })),
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "المتبقي = أصل الالتزام وتصحيحاته المسجّلة − تسوياته حتى نهاية الفترة، بما فيها القيود العكسية.",
      "هذا تقرير الالتزامات المفتوحة، وليس صافي كشف الجهة: لا يطرح الدفعات غير الموزّعة أو الأرصدة المقدّمة.",
      "الموردون والمختبرات يظهرون هنا؛ مستحقات الأطباء لها محرك العمولات المستقل.",
    ],
  };
}

// ─── المتابعة والاستدعاء ─────────────────────────────────────────────────────

export async function recallReport(ctx: ReportContext): Promise<ReportResult> {
  const { filters, base, doctors } = ctx;
  const [openPast, missed, lapsed] = await Promise.all([
    listOpenPastAppointments(),
    listMissedAppointments(),
    listLapsedPatients(6),
  ]);

  const patientAllowed = (patientId: number) => !filters.patientId || filters.patientId === patientId;
  const rows: ReportRow[] = [
    ...openPast.filter((row) => patientAllowed(row.patientId)).map((row) => ({
      patientId: row.patientId,
      patientName: row.patientName,
      kind: "موعد مضى ولم يُغلق",
      referenceDate: row.scheduledDate,
      phone: row.patientPhone ?? "—",
      doctorName: row.doctorName ?? "—",
      statusLabel: `متأخر ${row.daysLate} يوم`,
    })),
    ...missed.filter((row) => patientAllowed(row.patientId)).map((row) => ({
      patientId: row.patientId,
      patientName: row.patientName,
      kind: "لم يحضر",
      referenceDate: row.referenceDate,
      phone: row.patientPhone ?? "—",
      doctorName: "—",
      statusLabel: "ينتظر متابعة",
    })),
    ...lapsed.filter((row) => patientAllowed(row.patientId)).map((row) => ({
      patientId: row.patientId,
      patientName: row.patientName,
      kind: "منقطع عن العلاج",
      referenceDate: row.referenceDate,
      phone: row.patientPhone ?? "—",
      doctorName: "—",
      statusLabel: "أكثر من ٦ أسابيع",
    })),
  ];

  return {
    report: "recall",
    title: "تقرير المتابعة والاستدعاء",
    subtitle: "قائمة العمل الحالية للمرضى الذين يحتاجون تواصلًا",
    periodLabel: "لقطة تشغيلية حالية",
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("open-past", "مواعيد معلقة", openPast.filter((row) => patientAllowed(row.patientId)).length, "warn"),
      countKpi("missed", "لم يحضروا", missed.filter((row) => patientAllowed(row.patientId)).length, "warn"),
      countKpi("lapsed", "منقطعون +٦ أسابيع", lapsed.filter((row) => patientAllowed(row.patientId)).length, "calm"),
      countKpi("recall-total", "إجمالي يحتاج متابعة", rows.length),
    ],
    columns: [
      COMMON_COLUMNS.patient,
      { key: "kind", label: "السبب" },
      { key: "referenceDate", label: "التاريخ المرجعي", type: "date" },
      { key: "phone", label: "الهاتف" },
      { key: "doctorName", label: "الطبيب" },
      { key: "statusLabel", label: "الحالة" },
    ],
    rows,
    actions: [{ label: "فتح شاشة المتابعة", href: "/recall" }],
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "هذا التقرير لقطة تشغيلية حالية ويستخدم نفس مصدر شاشة المتابعة؛ فلاتر الفترة لا تعيد كتابة تاريخ المتابعة.",
      "المنقطع = مضى على آخر نشاطه أكثر من ٦ أسابيع ولا يملك موعدًا قادمًا، مع مهلة عدم الإزعاج بعد الاستدعاء.",
    ],
  };
}
