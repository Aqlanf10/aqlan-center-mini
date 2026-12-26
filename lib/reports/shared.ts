import { CLINIC_TIME_ZONE, ensureSchema, getPool } from "../db";
import { CURRENCIES, CLINIC_BASE_CURRENCY, formatMoney, requireCurrency, type Currency } from "../money";
import { attributeByKey, type AttributionInput, type OpeningsByCurrency } from "../report-attribution";
import { PATIENT_STATUS_LABEL, PAYMENT_METHOD_LABEL } from "../reports-types";
import type {
  CompareMode, DebtStatusFilter, KpiItem, PeriodPreset, ReportFilters, ReportResult,
} from "../reports-types";
import { CATEGORY_LABEL } from "../services-catalog";
import type {
  AppointmentOutcome, CurrencyAwareMovement, DebtBucketRow, LineAttribution,
  MovementInvoice, MovementPlan, PatientMovement, ReportContext, ReportVisit,
} from "./types";

/**
 * (P1-2) خطأ مدخلات التقرير — رسالته عربية مكتوبة للمستخدم، فيعيدها المسار كما هي
 * (400). أي استثناءٍ آخر (قاعدة بيانات، برمجة) لا تُكشف تفاصيله: 500 برسالةٍ عامة.
 */
export class ReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportInputError";
  }
}

// ─── حساب التواريخ بتوقيت العيادة ───────────────────────────────────────────

export function clinicTodayISO(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TIME_ZONE }).format(now);
}

export function toUTC(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

export function fromUTC(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return fromUTC(toUTC(iso) + days * 86_400_000);
}

export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

export function addYears(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

export function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

export function endOfMonth(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${iso.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

/** الأسبوع في اليمن يبدأ السبت. */
export function startOfWeek(iso: string): string {
  const dow = new Date(Date.parse(`${iso}T12:00:00Z`)).getUTCDay(); // الأحد=0 … السبت=6
  const back = (dow + 1) % 7; // السبت → 0
  return addDays(iso, -back);
}

export function startOfQuarter(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  const q = Math.floor((m - 1) / 3) * 3 + 1;
  return `${y}-${String(q).padStart(2, "0")}-01`;
}

export function endOfQuarter(iso: string): string {
  return addDays(addMonths(startOfQuarter(iso), 3), -1);
}

/** يقرأ الفترة ويحلّها إلى مدى فعلي. مصدَّر للاختبارات. */
export function resolvePeriod(
  preset: PeriodPreset,
  from?: string | null,
  to?: string | null,
  today: string = clinicTodayISO(),
): { from: string; to: string } {
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case "this_week":
      return { from: startOfWeek(today), to: today };
    case "this_month":
      return { from: startOfMonth(today), to: endOfMonth(today) };
    case "prev_month": {
      const pm = addMonths(startOfMonth(today), -1);
      return { from: pm, to: endOfMonth(pm) };
    }
    case "this_quarter":
      return { from: startOfQuarter(today), to: endOfQuarter(today) };
    case "this_year":
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case "prev_year": {
      const y = String(Number(today.slice(0, 4)) - 1);
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    case "custom": {
      const f = /^\d{4}-\d{2}-\d{2}$/.test(from ?? "") ? (from as string) : startOfMonth(today);
      const t = /^\d{4}-\d{2}-\d{2}$/.test(to ?? "") ? (to as string) : today;
      return f <= t ? { from: f, to: t } : { from: t, to: f };
    }
  }
}

/** فترة المقارنة: السابقة بالطول نفسه، أو نفس الفترة قبل سنة. */
export function comparisonRange(from: string, to: string, mode: CompareMode): { from: string; to: string; label: string } | null {
  if (mode === "none") return null;
  if (mode === "prev_year") {
    return {
      from: addYears(from, -1),
      to: addYears(to, -1),
      label: `نفس الفترة قبل سنة (${addYears(from, -1)} → ${addYears(to, -1)})`,
    };
  }
  const lengthDays = Math.round((toUTC(to) - toUTC(from)) / 86_400_000);
  return {
    from: addDays(from, -(lengthDays + 1)),
    to: addDays(from, -1),
    label: `الفترة السابقة (${addDays(from, -(lengthDays + 1))} → ${addDays(from, -1)})`,
  };
}

export const num = (value: string | number | null | undefined): number => Number(value ?? 0);

/**
 * تاريخ اليوم **كما تراه القاعدة نفسها** — هو المعيار الذي حُسبت به تواريخ الحركات.
 *
 * لماذا من القاعدة لا من Intl؟ لأن PGlite المحلي يتجاهل `AT TIME ZONE` (المكيّف في
 * db.ts يحذفها فيُحسب كل شيء بتوقيت UTC)، بينما Postgres الحقيقي يحترم توقيت
 * العيادة. ومن يحسب «اليوم» بطريقة غير التي حُسبت بها تواريخ الفواتير والدفعات
 * يرى تقرير اليوم فارغًا مع بيانات موجودة — بلا خطأ ظاهر.
 */
export async function dbTodayISO(): Promise<string> {
  await ensureSchema();
  const { rows } = await getPool().query<{ today: string }>(
    `SELECT (NOW() AT TIME ZONE $1)::date::text AS today`,
    [CLINIC_TIME_ZONE],
  );
  return rows[0]?.today ?? clinicTodayISO();
}

export function monthName(month: number): string {
  return [
    "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
    "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
  ][month - 1] ?? "—";
}

export function formatArabicDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * (تقارير R1) صافي الفاتورة موزَّعًا على بنودها بنسبة قيمها (الباقي الأكبر) — فمجموع
 * أنصبة البنود = صافي الفاتورة حرفيًّا، ولا يُقسَم على عدد الأوصاف المختلفة كما كان.
 */
export function allocateLineNet(invoice: MovementInvoice): void {
  const gross = invoice.lines.reduce((sum, line) => sum + Math.max(0, line.totalMinor), 0);
  if (gross <= 0) {
    for (const line of invoice.lines) line.netMinor = 0;
    return;
  }
  let assigned = 0;
  const parts = invoice.lines.map((line, index) => {
    const exact = (Math.max(0, line.totalMinor) * invoice.netMinor) / gross;
    const floor = Math.floor(exact);
    assigned += floor;
    return { index, floor, remainder: exact - floor };
  });
  let left = invoice.netMinor - assigned;
  for (const part of [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (left <= 0) break;
    part.floor += 1;
    left -= 1;
  }
  for (const part of parts) invoice.lines[part.index].netMinor = part.floor;
}

/** (Reports R4) توزيع مبلغٍ على أوزانٍ بالباقي الأكبر — المجموع = المبلغ حرفيًّا. */
export function splitByWeights<T extends { weight: number }>(
  amount: number,
  items: T[],
): (Omit<T, "weight"> & { minor: number })[] {
  const gross = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  if (items.length === 0 || gross <= 0) {
    return [{ ...({ category: null } as unknown as Omit<T, "weight">), minor: amount }];
  }
  let assigned = 0;
  const parts = items.map((item, index) => {
    const exact = (Math.max(0, item.weight) * amount) / gross;
    const floor = Math.floor(exact);
    assigned += floor;
    return { index, floor, remainder: exact - floor };
  });
  let left = amount - assigned;
  for (const part of [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (left <= 0) break;
    part.floor += 1;
    left -= 1;
  }
  return parts.map((part) => {
    const { weight: _weight, ...rest } = items[part.index];
    return { ...(rest as Omit<T, "weight">), minor: part.floor };
  });
}

/** (Reports R4) حركة المريض بصيغة محرّك الإسناد — البند بطبيبه وتخصصه وخدمته. */
export function attributionInputOf(m: PatientMovement): AttributionInput {
  const payments: AttributionInput["payments"] = m.payments.map((payment) => ({
    id: payment.id,
    date: payment.date,
    ...(payment.at ? { at: payment.at } : {}),
    kind: payment.kind,
    settlementCurrency: payment.settlementCurrency,
    settlementMinor: payment.settlementMinor,
  }));
  // رصيدٌ افتتاحي دائن (سالب) يسوّي الفواتير اللاحقة كما في الرصيد، ولا يُعدّ تحصيلًا — بدلو عملته.
  const positiveOpenings: OpeningsByCurrency = {};
  for (const currency of CURRENCIES) {
    const opening = m.openings[currency];
    if (!opening) continue;
    if (opening.minor < 0) {
      payments.unshift({
        id: -1 - CURRENCIES.indexOf(currency), date: opening.date, kind: "payment",
        settlementCurrency: currency, settlementMinor: -opening.minor, synthetic: true,
      });
    } else if (opening.minor > 0) {
      positiveOpenings[currency] = opening;
    }
  }
  return {
    openings: positiveOpenings,
    invoices: m.invoices.map((invoice) => ({
      id: invoice.id,
      date: invoice.date,
      currency: invoice.currency,
      netMinor: invoice.netMinor,
      lines: invoice.lines.map((line) => ({
        doctorId: line.doctorId, category: line.category, serviceId: line.serviceId, netMinor: line.netMinor,
      })),
    })),
    payments,
  };
}

export function emptyCurrencyRecord(): Record<Currency, number> {
  return { YER: 0, SAR: 0, USD: 0 };
}

/** تسوية الدفعة بمبلغها الموقَّع داخل دلوها. */
export function signedSettlement(payment: CurrencyAwareMovement["payments"][number]): number {
  return payment.kind === "refund" ? -payment.settlementMinor : payment.settlementMinor;
}

/** الرصيد بتاريخٍ لكل عملة على حدة: الافتتاحي (أساس) + فواتير الدلو − تسوياته. */
export function balancesByCurrencyAt(m: CurrencyAwareMovement, date: string): Record<Currency, number> {
  const balances = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    const opening = m.openings[currency];
    if (opening && opening.date <= date) balances[currency] += opening.minor;
  }
  for (const invoice of m.invoices) {
    if (invoice.date <= date) balances[invoice.currency] += invoice.netMinor;
  }
  for (const payment of m.payments) {
    if (payment.date <= date) {
      const prior=payment.allocation&&clinicTodayISO(new Date(payment.allocation.createdAt))>date;
      balances[prior?payment.allocation!.sourceCurrency:payment.settlementCurrency]-=(payment.kind==="refund"?-1:1)*(prior?payment.allocation!.sourceMinor:payment.settlementMinor);
    }
  }
  // The original invoice stays owed in its own currency until the dated correction (0063/0069).
  for(const correction of m.currencyCorrections??[])if(correction.issuedDate<=date&&date<correction.date)balances[correction.currency]+=correction.minor;
  return balances;
}

/** أقدم دين غير مغطّى حتى تاريخه (FIFO داخل كل دلو) وعمره بالأيام. */
export function oldestUnpaidByCurrency(
  m: CurrencyAwareMovement,
  asOf: string,
): Record<Currency, { date: string | null; ageDays: number }> {
  const result = {} as Record<Currency, { date: string | null; ageDays: number }>;
  for (const currency of CURRENCIES) {
    const paidUpTo = m.payments.reduce((sum,p)=>{
      if(p.date>asOf)return sum;
      const prior=p.allocation&&clinicTodayISO(new Date(p.allocation.createdAt))>asOf;
      const target=prior?p.allocation!.sourceCurrency:p.settlementCurrency;
      const amount=prior?p.allocation!.sourceMinor:p.settlementMinor;
      return target===currency?sum+(p.kind==="refund"?-amount:amount):sum;
    },0);

    const debts: { date: string; amount: number }[] = [];
    const opening = m.openings[currency];
    if (opening && opening.date <= asOf && opening.minor > 0) {
      debts.push({ date: opening.date, amount: opening.minor });
    }
    for (const invoice of m.invoices) {
      if (invoice.currency === currency && invoice.date <= asOf && invoice.netMinor > 0) {
        debts.push({ date: invoice.date, amount: invoice.netMinor });
      }
    }
    for(const correction of m.currencyCorrections??[]){
      if(correction.currency===currency&&correction.issuedDate<=asOf&&asOf<correction.date&&correction.minor>0)debts.push({date:correction.issuedDate,amount:correction.minor});
    }
    debts.sort((a, b) => (a.date < b.date ? -1 : 1));

    let cumulative = 0;
    let oldest: string | null = null;
    for (const debt of debts) {
      cumulative += debt.amount;
      if (cumulative > paidUpTo) {
        oldest = debt.date;
        break;
      }
    }
    result[currency] = {
      date: oldest,
      ageDays: oldest ? Math.max(0, Math.round((toUTC(asOf) - toUTC(oldest)) / 86_400_000)) : 0,
    };
  }
  return result;
}

/**
 * تصنيف دفعات الفترة (FIFO داخل كل دلو): ما يغطّي رصيدًا سابقًا لبداية الفترة
 * = تحصيل مديونية سابقة، وما زيده = تحصيل جديد — لكل عملة على حدة.
 */
export function classifyPaymentsByCurrency(
  m: CurrencyAwareMovement,
  from: string,
  to: string,
): Record<Currency, { oldMinor: number; newMinor: number }> {
  const balancesAtStartByCurrency = balancesByCurrencyAt(m, addDays(from, -1));
  const result = {} as Record<Currency, { oldMinor: number; newMinor: number }>;
  for (const currency of CURRENCIES) {
    let remainingOld = Math.max(0, balancesAtStartByCurrency[currency]);
    let oldMinor = 0;
    let newMinor = 0;
    for (const payment of m.payments) {
      if (payment.date < from || payment.date > to) continue;
      if (payment.settlementCurrency !== currency) continue;
      const signed = signedSettlement(payment);
      if (signed >= 0) {
        const oldPart = Math.min(signed, Math.max(0, remainingOld));
        remainingOld -= oldPart;
        oldMinor += oldPart;
        newMinor += signed - oldPart;
      } else {
        // الاسترداد يُخصم من الأحدث أولًا.
        newMinor += signed;
        if (newMinor < 0) {
          oldMinor += newMinor;
          newMinor = 0;
        }
      }
    }
    result[currency] = { oldMinor, newMinor: Math.max(0, newMinor) };
  }
  return result;
}

// ─── العرض الأحادي القديم: دلو العملة الأساسية وحده ─────────────────────────
// (P-01/D-1) بقيت للتوافق — رصيد الأساس فقط، لا مزج. أي رقمٍ آخر يحتاج عملات
// المريض كلها يقرأ النسخ الموسومة أعلاه.

/** الرصيد بتاريخ: الافتتاحي (إن كان سابقًا) + فواتير الأساس حتى التاريخ − تسويات الأساس. */
export function balanceAt(m: {
  opening: { date: string; minor: number } | null;
  invoices: { date: string; netMinor: number; currency?: Currency }[];
  payments: { date: string; baseMinor: number; kind: string; settlementCurrency?: Currency; settlementMinor?: number }[];
}, date: string): number {
  let balance = 0;
  if (m.opening && m.opening.date <= date) balance += m.opening.minor;
  for (const invoice of m.invoices) {
    if (invoice.date <= date && (invoice.currency ?? CLINIC_BASE_CURRENCY) === CLINIC_BASE_CURRENCY) {
      balance += invoice.netMinor;
    }
  }
  for (const payment of m.payments) {
    if (payment.date <= date) {
      const settlesBase = payment.settlementCurrency
        ? payment.settlementCurrency === CLINIC_BASE_CURRENCY
        : true; // بلا هدفٍ محسوب: مكافئ الأساس المسجَّل — عقد الدفعات القائم.
      if (settlesBase) {
        const value = payment.settlementMinor ?? payment.baseMinor;
        balance -= payment.kind === "refund" ? -value : value;
      }
    }
  }
  return balance;
}

/** أقدم دين غير مغطّى (FIFO) بدلو العملة الأساسية وحده. */
export function oldestUnpaid(
  m: {
    opening: { date: string; minor: number } | null;
    invoices: { date: string; netMinor: number; currency?: Currency }[];
    payments: { date: string; baseMinor: number; kind: string; settlementCurrency?: Currency; settlementMinor?: number }[];
  },
  asOf: string,
): { date: string | null; ageDays: number } {
  return oldestUnpaidByCurrency(toCurrencyAware(m, asOf), asOf)[CLINIC_BASE_CURRENCY];
}

/** تصنيف دفعات الفترة (FIFO) بدلو العملة الأساسية وحده. */
export function classifyPayments(
  m: {
    opening: { date: string; minor: number } | null;
    invoices: { date: string; netMinor: number; currency?: Currency }[];
    payments: { date: string; baseMinor: number; kind: string; settlementCurrency?: Currency; settlementMinor?: number }[];
  },
  from: string,
  to: string,
): { oldMinor: number; newMinor: number } {
  const byCurrency = classifyPaymentsByCurrency(toCurrencyAware(m, to), from, to);
  return byCurrency[CLINIC_BASE_CURRENCY];
}

/** تحويل الشكل الأحادي القديم إلى حركةٍ موسومة بالعملة.
 *
 * (P-01 owner review — تصحيح ٣) الغائب legacy أساسٌ بالعقد القديم — أما الموجودُ
 * الفاسد فخطأ سلامةٍ يُقال: لا تمرّ عملةٌ نصيةٌ غير معروفة إلى الأرصدة بصمت.
 */
function toCurrencyAware(
  m: {
    opening: { date: string; minor: number } | null;
    invoices: { date: string; netMinor: number; currency?: Currency }[];
    payments: { date: string; baseMinor: number; kind: string; settlementCurrency?: Currency; settlementMinor?: number }[];
  },
  _asOf: string,
): CurrencyAwareMovement {
  return {
    // الشكل القديم: رصيدٌ واحد بالعملة الأساسية.
    openings: m.opening ? { [CLINIC_BASE_CURRENCY]: m.opening } : {},
    invoices: m.invoices.map((invoice) => ({
      date: invoice.date,
      netMinor: invoice.netMinor,
      currency: requireCurrency(invoice.currency ?? CLINIC_BASE_CURRENCY, "حركة فاتورة (شكل قديم)", invoice.date),
    })),
    payments: m.payments.map((payment) => ({
      date: payment.date,
      kind: payment.kind,
      settlementCurrency: requireCurrency(
        payment.settlementCurrency ?? CLINIC_BASE_CURRENCY,
        "حركة دفعة (شكل قديم)",
        payment.date,
      ),
      settlementMinor: payment.settlementMinor ?? payment.baseMinor,
    })),
  };
}

// ─── مساعدات النتائج ────────────────────────────────────────────────────────

export function moneyKpi(key: string, label: string, minor: number, base: Currency, tone?: KpiItem["tone"], hint?: string): KpiItem {
  return { key, label, minor, currency: base, tone, hint };
}

/**
 * (P-01/D-1) بطاقات مالية بكل عملة على حدة — الأساس أولًا بمفتاحه التاريخي
 * (`invoiced` مثلًا — توافقًا مع ما يقرأه verify-reports والشاشات)، ثم لكل عملة
 * اتفاقٍ نشطة بطاقة موسومة بمفتاحٍ يحمل العملة (`invoiced-SAR`) وبعملتها
 * نفسها في الرمز. لا تجميع ولا مقارنة عبر العملات.
 */
export function moneyKpis(
  key: string,
  label: string,
  byCurrency: Record<Currency, number>,
  tone?: KpiItem["tone"],
  hint?: string,
): KpiItem[] {
  const kpis: KpiItem[] = [];
  for (const currency of CURRENCIES) {
    const value = byCurrency[currency];
    if (currency !== CLINIC_BASE_CURRENCY && value === 0) continue;
    kpis.push({
      key: currency === CLINIC_BASE_CURRENCY ? key : `${key}-${currency}`,
      label: currency === CLINIC_BASE_CURRENCY ? label : `${label} (${currency})`,
      minor: value,
      currency,
      tone,
      hint,
    });
  }
  return kpis;
}

/** جمع سجلَّي عملات بالجمع داخل الدلو نفسه فقط. */
export function addCurrencyRecords(a: Record<Currency, number>, b: Record<Currency, number>): Record<Currency, number> {
  const result = emptyCurrencyRecord();
  for (const currency of CURRENCIES) result[currency] = a[currency] + b[currency];
  return result;
}

export function countKpi(key: string, label: string, count: number, tone?: KpiItem["tone"], hint?: string): KpiItem {
  return { key, label, count, tone, hint };
}

export function filtersLabelOf(filters: ReportFilters, doctors: Map<number, string>): string {
  const parts: string[] = ["الفرع: الرئيسي"];
  if (filters.specialty) parts.push(`التخصص: ${CATEGORY_LABEL[filters.specialty] ?? filters.specialty}`);
  if (filters.doctorId) parts.push(`الطبيب: ${doctors.get(filters.doctorId) ?? filters.doctorId}`);
  if (filters.patientId) parts.push("مريض محدد");
  if (filters.serviceId) parts.push("خدمة محددة");
  if (filters.currency !== "all") parts.push(`العملة: ${filters.currency}`);
  if (filters.patientStatus !== "all") parts.push(`حالة المريض: ${PATIENT_STATUS_LABEL[filters.patientStatus]}`);
  if (filters.debtStatus !== "all") {
    parts.push(`حالة المديونية: ${filters.debtStatus === "indebted" ? "عليه مديونية" : filters.debtStatus === "settled" ? "مسدّد" : "متأخر"}`);
  }
  if (filters.method) parts.push(`طريقة الدفع: ${PAYMENT_METHOD_LABEL[filters.method] ?? filters.method}`);
  if (filters.receivedBy) parts.push(`المستلِم: ${filters.receivedBy}`);
  return parts.join(" · ");
}

export function patientHasSpecialty(m: PatientMovement, specialty: string): boolean {
  return m.invoices.some((inv) => inv.categories.includes(specialty))
    || m.plans.some((plan) => plan.categories.includes(specialty));
}

export function patientHasDoctor(m: PatientMovement, doctorId: number): boolean {
  return m.invoices.some((inv) => inv.doctorIds.includes(doctorId))
    || m.visitDoctorIds.includes(doctorId);
}

/** One source precedence for visit display and filters; no patient-history inference. */
export function visitReportWork(visit: ReportVisit, invoice: MovementInvoice | undefined) {
  return visit.procedures?.length ? visit.procedures : invoice?.lines ?? [];
}

/**
 * (تقارير R1) زيارات السجل داخل مدى وفلاتر التقرير. الطبيب بطبيب الزيارة نفسها لا
 * بعلاقة المريض التاريخية؛ وحالة المريض بفلتر المريض كما في بقية التقارير؛
 * والتخصص والخدمة بإجراءات الزيارة المسجلة، أو بنود فاتورتها عند غيابها.
 */
export function visitsInRange(ctx: ReportContext, from: string, to: string): ReportVisit[] {
  const { filters } = ctx;
  const byPatient = movementIndex(ctx);
  const invoiceById = invoiceIndex(ctx);
  const statusFiltered = filters.patientStatus && filters.patientStatus !== "all";
  return ctx.visits.filter((visit) => {
    if (visit.date < from || visit.date > to) return false;
    if (filters.doctorId && visit.doctorId !== filters.doctorId) return false;
    const patient = visit.patientId !== null ? byPatient.get(visit.patientId) : undefined;
    if (statusFiltered && !patient) return false;
    const invoice = visit.invoiceId !== null ? invoiceById.get(visit.invoiceId) : undefined;
    const work = visitReportWork(visit, invoice);
    if (filters.specialty && !work.some((line) => line.category === filters.specialty)) return false;
    if (filters.serviceId && !work.some((line) => line.serviceId === filters.serviceId)) return false;
    return true;
  });
}

const movementIndexCache = new WeakMap<ReportContext, Map<number, PatientMovement>>();
export function movementIndex(ctx: ReportContext): Map<number, PatientMovement> {
  let index = movementIndexCache.get(ctx);
  if (!index) {
    index = new Map(ctx.movements.map((movement) => [movement.patientId, movement]));
    movementIndexCache.set(ctx, index);
  }
  return index;
}

const invoiceIndexCache = new WeakMap<ReportContext, Map<number, MovementInvoice>>();
export function invoiceIndex(ctx: ReportContext): Map<number, MovementInvoice> {
  let index = invoiceIndexCache.get(ctx);
  if (!index) {
    index = new Map();
    for (const movement of ctx.movements) for (const invoice of movement.invoices) index.set(invoice.id, invoice);
    invoiceIndexCache.set(ctx, index);
  }
  return index;
}

/** (تقارير R1) عدد الخدمات المنجزة = مجموع كميات بنود الفاتورة (لا عدد الأوصاف المختلفة). */
export function invoiceServiceUnits(invoice: MovementInvoice, serviceId: number | null): number {
  return invoice.lines
    .filter((line) => serviceId === null || line.serviceId === serviceId)
    .reduce((sum, line) => sum + line.quantity, 0);
}

export function debtStatusOfBucket(m: PatientMovement, currency: Currency, asOf: string): DebtStatusFilter {
  const balances = balancesByCurrencyAt(m, asOf);
  if (balances[currency] <= 0) return "settled";
  return oldestUnpaidByCurrency(m, asOf)[currency].ageDays >= 30 ? "overdue" : "indebted";
}

/** أرصدة المرضى بعد الفلاتر الجانبية — أساس المديونية والعمر والتجميعات، بكل دلو. */
export function filteredDebtRows(ctx: ReportContext, asOf: string): DebtBucketRow[] {
  const { filters } = ctx;
  const rows: DebtBucketRow[] = [];
  for (const patient of ctx.movements) {
    if (filters.patientId && patient.patientId !== filters.patientId) continue;
    if (filters.specialty && !patientHasSpecialty(patient, filters.specialty)) continue;
    if (filters.doctorId && !patientHasDoctor(patient, filters.doctorId)) continue;

    const balances = balancesByCurrencyAt(patient, asOf);
    const oldest = oldestUnpaidByCurrency(patient, asOf);
    const payments = patient.payments.filter((p) => p.date <= asOf && p.kind !== "refund");

    for (const currency of CURRENCIES) {
      const bucketBalance = balances[currency];
      if (bucketBalance === 0) continue;
      const status = debtStatusOfBucket(patient, currency, asOf);
      if (filters.debtStatus !== "all" && filters.debtStatus !== status) continue;

      const bucketPayments = payments.filter((p) => p.settlementCurrency === currency);
      const last = bucketPayments.length > 0 ? bucketPayments[bucketPayments.length - 1] : null;

      rows.push({
        movement: patient,
        currency,
        balanceMinor: bucketBalance,
        oldestDate: oldest[currency].date,
        ageDays: oldest[currency].ageDays,
        lastPayment: last ? { date: last.date, minor: last.settlementMinor } : null,
      });
    }
  }
  return rows;
}

export function pickPlan(patient: PatientMovement, specialty: string | null): MovementPlan | null {
  if (patient.plans.length === 0) return null;
  if (specialty) {
    const match = patient.plans.find((plan) => plan.categories.includes(specialty));
    if (match) return match;
  }
  return patient.plans[patient.plans.length - 1];
}

export function mainDoctorName(patient: PatientMovement, doctors: Map<number, string>): string {
  const counts = new Map<number, number>();
  for (const invoice of patient.invoices) {
    for (const doctorId of invoice.doctorIds) {
      counts.set(doctorId, (counts.get(doctorId) ?? 0) + 1);
    }
  }
  let bestId: number | null = null;
  let bestCount = 0;
  for (const [doctorId, count] of counts) {
    if (count > bestCount) { bestId = doctorId; bestCount = count; }
  }
  if (bestId == null && patient.visitDoctorIds.length > 0) bestId = patient.visitDoctorIds[0];
  return bestId != null ? (doctors.get(bestId) ?? "—") : "—";
}

export function patientSpecialtyLabel(patient: PatientMovement): string {
  const categories = new Set<string>();
  for (const invoice of patient.invoices) for (const category of invoice.categories) categories.add(category);
  for (const plan of patient.plans) for (const category of plan.categories) categories.add(category);
  return categories.size > 0 ? [...categories].map((c) => CATEGORY_LABEL[c] ?? c).join("، ") : "عام";
}

export function attributeContext<K>(ctx: ReportContext, keyOf: (line: AttributionInput["invoices"][number]["lines"][number]) => K | null): LineAttribution<K> {
  const { from, to } = ctx.filters;
  const collected = new Map<K | null, Record<Currency, number>>();
  const remaining = new Map<K | null, Record<Currency, number>>();
  const remainingByPatient = new Map<number, Map<K | null, Record<Currency, number>>>();
  const unattributedCollected = emptyCurrencyRecord();
  let openingRemaining = 0;
  const merge = (target: Map<K | null, Record<Currency, number>>, source: Map<K | null, Record<Currency, number>>) => {
    for (const [key, record] of source) {
      const into = target.get(key) ?? emptyCurrencyRecord();
      for (const currency of CURRENCIES) into[currency] += record[currency];
      target.set(key, into);
    }
  };
  for (const patient of ctx.movements) {
    const totals = attributeByKey(attributionInputOf(patient), from, to, keyOf);
    merge(collected, totals.collected);
    merge(remaining, totals.remaining);
    if (totals.remaining.size > 0) remainingByPatient.set(patient.patientId, totals.remaining);
    for (const currency of CURRENCIES) unattributedCollected[currency] += totals.unattributedCollected[currency];
    openingRemaining += Math.max(0, totals.openingRemaining);
  }
  return { collected, remaining, unattributedCollected, openingRemaining, remainingByPatient };
}

export function clinicTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: CLINIC_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(iso));
}

export function minutesBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  return minutes >= 0 ? minutes : null;
}

export function moneyRecordText(record: Record<Currency, number>): string {
  const parts = CURRENCIES.filter((currency) => record[currency] !== 0)
    .map((currency) => formatMoney(record[currency], currency));
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export const WEEKDAY_LABEL = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

export function appointmentOutcome(status: string): AppointmentOutcome {
  if (status === "done" || status === "arrived") return "attended";
  if (status === "no_show") return "no_show";
  if (status === "cancelled") return "cancelled";
  return "open";
}

export function percentOf(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

/**
 * نسب المواعيد:
 * - الحضور = حضر ÷ (حضر + لم يحضر) — الإلغاء والمواعيد المفتوحة خارج المقام.
 * - عدم الحضور = لم يحضر ÷ (حضر + لم يحضر).
 * - الإلغاء = ملغي ÷ كل المواعيد.
 */
export function appointmentRates(counts: { total: number; attended: number; noShow: number; cancelled: number }) {
  const decided = counts.attended + counts.noShow;
  return {
    attendanceRate: percentOf(counts.attended, decided),
    noShowRate: percentOf(counts.noShow, decided),
    cancellationRate: percentOf(counts.cancelled, counts.total),
  };
}

export function rateText(value: number | null): string {
  return value === null ? "—" : `${value}٪`;
}

/** رابط التقرير التفصيلي لنفس الفترة وفلاتر الطبيب/التخصص — Drill-down من بطاقة. */
export function drillHref(ctx: ReportContext, section: string, report: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ section, report, preset: "custom", from: ctx.filters.from, to: ctx.filters.to });
  if (ctx.filters.doctorId) params.set("doctorId", String(ctx.filters.doctorId));
  if (ctx.filters.specialty) params.set("specialty", ctx.filters.specialty);
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return `/reports?${params.toString()}`;
}

export function kpiOf(result: ReportResult, key: string): KpiItem | undefined {
  return result.kpis.find((kpi) => kpi.key === key);
}

export function withHref(kpis: KpiItem[], href: string): KpiItem[] {
  return kpis.map((kpi) => ({ ...kpi, href }));
}

/** عدد أعمال المختبر المفتوحة المتأخرة حتى يومٍ ما — لتقرير المختبر وملخّص العيادة معًا. */
export async function openLabOverdueCount(asOf: string, doctorId: number | null): Promise<number> {
  const { rows } = await getPool().query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM lab_orders l
      WHERE l.status NOT IN ('received', 'delivered', 'cancelled')
        AND l.due_date < $1::date
        AND ($2::int IS NULL OR l.doctor_id = $2::int)`,
    [asOf, doctorId],
  );
  return num(rows[0]?.n);
}
