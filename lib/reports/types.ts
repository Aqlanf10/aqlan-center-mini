import type { CommissionRow, materialRateTimeline } from "../db";
import type { Currency } from "../money";
import type { PATIENT_STATUS_LABEL, ReportFilters } from "../reports-types";
import type { OpeningsByCurrency } from "../report-attribution";
import type { SpecialtyLabCost, SpecialtyProcedure } from "../specialty-activity";
import type { VisitFinancialContext } from "../visit-financial-context";

/** خط نسب المواد الزمني لكل تخصص — كما يقرؤه محرّك العمولات. */
export type MaterialRateTimeline = Awaited<ReturnType<typeof materialRateTimeline>>;

// ─── تحميل حركات المرضى (الأساس لكل تقارير المديونية) ────────────────────────

/**
 * (P-01/D-1) فاتورةٌ تعرف عملتها — `base_currency` تُقرأ من الصف نفسه وتسري معه
 * إلى كل مجمِّعٍ بعده. لا تُجمع فاتورتان بعملتين في رقمٍ واحد أبدًا.
 */
export interface MovementInvoice {
  id: number; date: string; totalMinor: number; discountMinor: number; netMinor: number;
  currency: Currency; planId: number | null; categories: string[]; doctorIds: number[]; items: string[];
  /** (تقارير R1) بنود الفاتورة كما هي — الكمية والقيمة والطبيب والخدمة لكل بند. `netMinor`
   * نصيب البند من صافي الفاتورة بعد الخصم (توزيعٌ تناسبي بالباقي الأكبر). */
  lines: MovementLine[];
}

export interface MovementLine {
  serviceId: number | null; description: string; quantity: number;
  totalMinor: number; netMinor: number; doctorId: number | null; category: string | null;
}

/**
 * (تقارير R1) زيارةٌ من سجل الزيارات نفسه — مصدر حقيقة «من زار المركز».
 * كانت الأعداد تُشتق من «تاريخ آخر زيارة» للمريض فتضيع كل زيارةٍ قبلها.
 */
export interface ReportVisit {
  id: number;
  patientId: number | null;
  patientName: string;
  patientNumber: string | null;
  phone: string | null;
  date: string;
  arrivedAt: string;
  calledAt: string | null;
  seatedAt: string | null;
  finishedAt: string | null;
  status: string;
  doctorId: number | null;
  invoiceId: number | null;
  appointmentId: number | null;
  chair: number | null;
  /** أول زيارة مسجّلة لهذا المريض (مراجعٌ جديد). */
  firstVisit: boolean;
  /** Recorded clinical work, independent of invoicing or payment. */
  procedures?: { serviceId: number; description: string; category: string | null }[];
}

/**
 * (P-01/D-1) دفعةٌ تحمل هدف تسويتها (عقد money.ts): عملة فاتورتها، أو عملة
 * خطتها للدفعة المقدَّمة قبل الفوترة، أو الأساس لمن لا فاتورة له ولا خطة.
 * `settlementMinor` قيمةُ تسويتها بدلوها: بمبلغها إن كانت بعملة الدلو، وبمكافئها
 * المسجَّل بسعر يومها إن كانت بعملة أخرى عن فاتورةٍ أساسية — العقد القائم نفسه.
 */
export interface MovementPayment {
  allocation?:import("../invoice-currency-evidence").SettlementReclassification;
  id: number; date: string; kind: string; amountMinor: number; currency: Currency;
  /** (RPT-SPEC) لحظة الدفعة (ISO) — لنسبة المواد السارية وقت الحدث. */
  at?: string;
  baseMinor: number; method: string; invoiceId: number | null; planId: number | null;
  /** (P1-5ب) دفعةٌ تسدّد الرصيد الافتتاحي بهذه العملة. */
  openingCurrency: Currency | null;
  settlementCurrency: Currency; settlementMinor: number;
  createdBy: string | null; note: string | null;
}

/** (P-01/D-1) خطةٌ تعرف عملة اتفاقها — قيمتها بعملتها لا بعملة الدفاتر. */
export interface MovementPlan {
  id: number; title: string; totalMinor: number; currency: Currency; status: string; startDate: string;
  categories: string[]; paidMinor: number;
  /** (Reports R4) قيمة الخطة موزّعةً على تخصصات بنودها (الباقي الأكبر) — فلا تتكرر في تخصصين. */
  categoryShares: { category: string | null; minor: number }[];
}

export interface PatientMovement {
  currencyCorrections?:{invoiceId:number;invoiceNumber:string;issuedDate:string;date:string;minor:number;currency:Currency}[];
  patientId: number; patientNumber: string; name: string; phone: string | null;
  createdDate: string | null; lastVisitDate: string | null;
  status: keyof typeof PATIENT_STATUS_LABEL;
  /** (P3-8ب) من أين جاء، ومن أحاله. */
  referralSource: string | null; referredBy: string | null;
  /** (P1-5ب) الرصيد الافتتاحي بعملته. */
  openings: OpeningsByCurrency;
  invoices: MovementInvoice[];
  payments: MovementPayment[];
  plans: MovementPlan[];
  visitDoctorIds: number[];
}

/**
 * (P-01/D-1) حركةٌ مالية موسومة بالعملة — كل حساب رصيدٍ بعدها بعملة على حدة.
 *
 * الفاتورة بعملتها (لا سعر صرف لها)، والدفعة بدلو تسويتها (بمبلغها إن وافقت
 * وبمكافئها المسجَّل بسعر يومها إن خالفت فاتورةً أساسية)، والافتتاحي بدلو
 * العملة الأساسية وحده. لا يجمع الرصيد بين الدلاء أبدًا.
 */
export interface CurrencyAwareMovement {
  currencyCorrections?:{invoiceId:number;issuedDate:string;date:string;minor:number;currency:Currency}[];
  /** (P1-5ب) الرصيد الافتتاحي بدلو عملته. */
  openings: OpeningsByCurrency;
  invoices: { date: string; netMinor: number; currency: Currency }[];
  payments: { date: string; settlementCurrency: Currency; settlementMinor: number; kind: string;allocation?:import("../invoice-currency-evidence").SettlementReclassification }[];
}

// ─── سياق التقرير: كل الحالة تمرّ هنا ────────────────────────────────────────

export interface ExpenseEntry { date: string; minor: number; category: string; payee: string | null }

export interface ReportContext {
  filters: ReportFilters;
  base: Currency;
  doctors: Map<number, string>;
  commissions: Map<number, number>;
  expenses: ExpenseEntry[];
  movements: PatientMovement[];
  /** (تقارير R1) سجل الزيارات حتى نهاية المدى — مصدر أعداد الزيارات وتقريرها. */
  visits: ReportVisit[];
  visitSources?: Map<number, VisitFinancialContext>;
  /** (P0-1) مخرجات محرّك العمولات نفسه للمدى — لتقرير الطبيب وحده. */
  commissionRows?: CommissionRow[];
  /** (RPT-SPEC) الإجراءات وتكاليف المختبر ونسب المواد — للتقرير حسب التخصص وحده. */
  specialty?: { procedures: SpecialtyProcedure[]; labCosts: SpecialtyLabCost[]; materialTimeline: MaterialRateTimeline };
}

/**
 * (P-01/D-1) صف مديونية = مريض × دلو عملة. المريض باتفاقين بعملتين صفّان،
 * كلٌّ برصيده وعمره، ولا يُجمَع بينها.
 */
export interface DebtBucketRow {
  movement: PatientMovement;
  currency: Currency;
  balanceMinor: number;
  oldestDate: string | null;
  ageDays: number;
  lastPayment: { date: string; minor: number } | null;
}

/**
 * (Reports R4 — RPT-08…11) إسناد المال لكل مفتاحٍ على مستوى البند، مرةً لكل سياق.
 * الطبيب والتخصص والخدمة كلها من البند نفسه — لا من «علاقة المريض التاريخية».
 */
export interface LineAttribution<K> {
  collected: Map<K | null, Record<Currency, number>>;
  remaining: Map<K | null, Record<Currency, number>>;
  unattributedCollected: Record<Currency, number>;
  openingRemaining: number;
  /** المتبقي لكل مريض × مفتاح — لصفوف المرضى في تقرير التخصص. */
  remainingByPatient: Map<number, Map<K | null, Record<Currency, number>>>;
}

/** نتيجة الموعد — قاعدةٌ واحدة لتقرير المواعيد وأداء المواعيد وملخّص العيادة. */
export type AppointmentOutcome = "attended" | "no_show" | "cancelled" | "open";

export interface PlanIntelligenceRow {
  id: number; status: string; consented: boolean; currency: Currency; totalMinor: number; executedMinor: number;
  doctorName: string; specialty: string;
}
