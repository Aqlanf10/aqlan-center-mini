import { readVisitFinancialContexts } from "./visit-financial-context-db";
import { invoiceSettlementLineage } from "./invoice-settlement-lineage";
import { withFinancialReadSnapshot } from "./financial-read-snapshot";
import { usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { readCurrencyReclassificationEvidence } from "./invoice-currency-evidence";
import { loadDisbursementReport } from "./report-disbursements";
/**
 * محرك التقارير — كل الحساب يجري هنا على الخادم.
 *
 * القاعدة المحاسبية التي يقوم عليها كله (وثيقة المتطلبات، البند ١٧):
 *
 *   رصيد المريض = الرصيد الافتتاحي + صافي الفواتير − الدفعات (والاسترداد يعكس)
 *
 * لا «قيمة الخطة ناقص المدفوع»: الخطة اتفاق قد يتغيّر، والفاتورة واقعة. وكل رقم
 * في هذه التقارير مشتق من حركات مسجّلة فعلًا — لا يُحذف منها شيء بصمت (الاسترداد
 * يُسجَّل حركة معاكسة لا محوًا).
 *
 * ولأعمار الديون وتصنيف التحصيل (جديد/سابق) نستخدم **FIFO**: الدفعة تُغطّي أقدم
 * دين أولًا — وهو العرف المحاسبي، وهو ما يفعله من يقبض المال على المكشوف.
 *
 * ملاحظة بنية: كل الحالة تُمرَّر داخل `ReportContext` — لا خزّانات على مستوى
 * الوحدة، لأن عملية Next واحدة تخدم طلبات متزامنة، وخزان مشترك يعني تقريرًا
 * يختلط ببيانات طلبٍ آخر بلا أثر في السجلات.
 */

import {
  getPool, ensureSchema, listParties, commissionReport, materialRateTimeline, CLINIC_TIME_ZONE,
} from "./db";
import { CATEGORY_LABEL } from "./services-catalog";
import {
  CURRENCIES, isCurrency, requireCurrency, settlementTargetCurrency, settlePaymentMinor,
  FinancialCurrencyIntegrityError, type Currency, type DocumentCurrencyRef, CLINIC_BASE_CURRENCY,
} from "./money";
import type {
  ReportFilters, ReportResult, PatientStatusFilter,
} from "./reports-types";
import { PATIENT_STATUS_LABEL } from "./reports-types";

import type {
  ExpenseEntry, MovementInvoice, PatientMovement, PlanIntelligenceRow, ReportContext, ReportVisit,
} from "./report-domains/types";
import {
  ReportInputError, allocateLineNet, balancesByCurrencyAt, clinicTodayISO,
  comparisonRange, emptyCurrencyRecord, num, splitByWeights, visitsInRange,
} from "./report-domains/shared";
import {
  chairFlowReport, commissionDetailCenterReport, internalReferralsReport,
  validateDisbursementDays, validateReportMonthRange,
} from "./report-domains/filters-and-workflow";
import {
  agingReport, annualReport, collectionsReport, dailyReport, debtReport,
  monthlyReport, servicesReport,
} from "./report-domains/financial";
import {
  doctorCommissionStatementReport, doctorReport, specialtyReport,
} from "./report-domains/specialty-and-doctors";
import {
  orthoDuplicateAdjustmentsReport, planDoubleBillingReport, preSystemReceiptsReport,
} from "./report-domains/audits";
import {
  appointmentsReport, inventoryReport, labReport, patientStatementReport,
  patientsReport, recallReport, suppliersReport, treatmentPlansReport, visitsReport,
} from "./report-domains/operations";
import {
  appointmentPerformanceReport, chairUtilizationReport, labIntelligenceReport,
  newPatientIntelligenceReport, planIntelligenceReport, practiceOverviewReport,
  practiceTrendsReport, providerUtilizationReport, recallIntelligenceReport,
  unscheduledTreatmentReport,
} from "./report-domains/intelligence";

// ─── إعادة تصدير الواجهة العامة كاملةً دون أي تغيير ───────────────────────────

export type {
  AppointmentOutcome,
  CurrencyAwareMovement,
  ReportVisit,
} from "./report-domains/types";
export {
  ReportInputError,
  appointmentOutcome,
  appointmentRates,
  balanceAt,
  balancesByCurrencyAt,
  classifyPayments,
  classifyPaymentsByCurrency,
  dbTodayISO,
  oldestUnpaid,
  oldestUnpaidByCurrency,
  resolvePeriod,
} from "./report-domains/shared";
export {
  commissionStatementHref,
  parseFilters,
  reportOptions,
  validateAnnualReportRange,
  validateCustomReportRange,
} from "./report-domains/filters-and-workflow";
export { collectionsReport } from "./report-domains/financial";
export { PRE_SYSTEM_NOTE_PATTERN } from "./report-domains/audits";
export { patientStatementReport } from "./report-domains/operations";

// ─── تحميل حركات المرضى (الأساس لكل تقارير المديونية) ────────────────────────

async function loadMovements(opts: {
  asOf?:string;
  patientId?: number | null;
  patientStatus?: PatientStatusFilter;
}): Promise<PatientMovement[]> {
  await ensureSchema();
  return withFinancialReadSnapshot(getPool(),runner=>loadMovementsInSnapshot(opts,runner),usesSharedLocalDatabaseConnection());
}
async function loadMovementsInSnapshot(opts:Parameters<typeof loadMovements>[0],pool:DbClient|DbPool):Promise<PatientMovement[]>{
  // حالة المريض مشتقّة: آخر خطة علاج، فإن لم توجد فحداثة آخر زيارة.
  const statusExpr = `
    COALESCE(
      (SELECT tp.status FROM treatment_plans tp
        WHERE tp.patient_id = p.id ORDER BY tp.start_date DESC, tp.id DESC LIMIT 1),
      CASE WHEN (SELECT MAX(v.arrived_at) FROM visits v WHERE v.patient_id = p.id) > NOW() - INTERVAL '180 days'
        THEN 'active' ELSE 'unknown' END
    )`;

  const patientsResult = await pool.query<{
    id: number; patient_number: string; full_name: string; phone: string | null;
    created_date: string | null; last_visit: string | null; status: string;
    referral_source: string | null; referred_by: string | null;
  }>(
    `SELECT p.id, p.patient_number, p.full_name, p.phone, p.referral_source, p.referred_by,
            (p.created_at AT TIME ZONE $1)::date::text AS created_date,
            (SELECT MAX((v.arrived_at AT TIME ZONE $1)::date)::text FROM visits v WHERE v.patient_id = p.id) AS last_visit,
            (${statusExpr}) AS status
       FROM patients p
      WHERE ($2::int IS NULL OR p.id = $2::int)
        AND ($3::text IS NULL OR (${statusExpr}) = $3::text)
      ORDER BY p.id`,
    [CLINIC_TIME_ZONE, opts.patientId ?? null, opts.patientStatus && opts.patientStatus !== "all" ? opts.patientStatus : null],
  );

  if (patientsResult.rows.length === 0) return [];
  const ids = patientsResult.rows.map((row) => row.id);

  const [
    invoicesRes, paymentsRes, openingRes, plansRes, invoiceCurrenciesRes, visitDoctorsRes, linesRes,
  ] = await Promise.all([
    // (P-01/D-1) عملة الفاتورة تُقرأ مع صفّها — أساس كل تجميع لاحق.
    pool.query<{
      id: number; patient_id: number; date: string; total: string; discount: string;
      base_currency: string; plan_id: number | null;
      categories: string[] | null; doctor_ids: number[] | null; items: string[] | null;
    }>(
      `SELECT i.id, i.patient_id, (i.created_at AT TIME ZONE $1)::date::text AS date,
              i.total_minor::text AS total, i.discount_minor::text AS discount, i.base_currency, i.plan_id,
              (SELECT COALESCE(json_agg(DISTINCT s.category) FILTER (WHERE s.category IS NOT NULL), '[]'::json)
                 FROM invoice_items it LEFT JOIN services s ON s.id = it.service_id
                WHERE it.invoice_id = i.id) AS categories,
              (SELECT COALESCE(json_agg(DISTINCT it.doctor_id) FILTER (WHERE it.doctor_id IS NOT NULL), '[]'::json)
                 FROM invoice_items it WHERE it.invoice_id = i.id) AS doctor_ids,
              (SELECT COALESCE(json_agg(DISTINCT it.description) FILTER (WHERE it.description IS NOT NULL), '[]'::json)
                 FROM invoice_items it WHERE it.invoice_id = i.id) AS items
         FROM invoices i
        WHERE (i.status <> 'cancelled' OR EXISTS(SELECT 1 FROM invoice_corrections c JOIN invoice_settlement_reclassifications d ON d.correction_id=c.id
          WHERE c.original_invoice_id=i.id AND (d.created_at AT TIME ZONE $1)::date>$3::date)) AND i.patient_id = ANY($2::int[])`,
      [CLINIC_TIME_ZONE, ids,opts.asOf??clinicTodayISO()],
    ),
    pool.query<{
      id: number; patient_id: number; date: string; kind: string; amount: string; currency: string;
      base: string; method: string; invoice_id: number | null; plan_id: number | null;
      opening_currency: string | null;
      created_by: string | null; note: string | null; created_at: Date;
    }>(
      `SELECT id, patient_id, (created_at AT TIME ZONE $1)::date::text AS date, kind, created_at,
              amount_minor::text AS amount, currency, base_amount_minor::text AS base,
              method, invoice_id, plan_id, opening_currency, created_by, note
         FROM payments WHERE patient_id = ANY($2::int[])`,
      [CLINIC_TIME_ZONE, ids],
    ),
    pool.query<{ patient_id: number; currency: string; as_of: string; amount: string }>(
      `SELECT patient_id, currency, as_of_date::text AS as_of, amount_minor::text AS amount
         FROM patient_opening_balances WHERE patient_id = ANY($1::int[])`,
      [ids],
    ),
    // (P-01/D-1) عملة اتفاق الخطة مع صفّها — قيمة الخطة بعملتها.
    pool.query<{
      id: number; patient_id: number; title: string; total: string; base_currency: string;
      status: string; start_date: string; categories: string[] | null;
      category_weights: { category: string | null; weight: string }[] | null;
    }>(
      `SELECT tp.id, tp.patient_id, tp.title, tp.total_minor::text AS total,
              tp.base_currency, tp.status,
              tp.start_date::text AS start_date,
              (SELECT COALESCE(json_agg(DISTINCT pi.category) FILTER (WHERE pi.category IS NOT NULL), '[]'::json)
                 FROM plan_items pi WHERE pi.plan_id = tp.id) AS categories,
              (SELECT COALESCE(json_agg(json_build_object('category', w.category, 'weight', w.weight::text)), '[]'::json)
                 FROM (SELECT pi.category, SUM(GREATEST(pi.quantity, 0) * GREATEST(pi.unit_price_minor, 0)) AS weight
                         FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.status <> 'cancelled'
                        GROUP BY pi.category) w) AS category_weights
         FROM treatment_plans tp WHERE tp.patient_id = ANY($1::int[])`,
      [ids],
    ),
    /* (المراجعة النهائية ٢) الخريطة المرجعية الشاملة لعملة كل فاتورة —
     * الملغاة معها ومع مالكها: الدفعة واقعة تاريخية، وهدف تسويتها عملة
     * فاتورتها وإن أُلغيت لاحقًا. والمرجع الذي لا تحلّه هذه الخريطة هو
     * فساد الربط الحقيقي. (المراجعة النهائية للمال ٢) المالك يُقرأ مع
     * العملة: مرجع مريضٍ آخر داخل النطاق ربطٌ عابر يُقال لا يُستعار. */
    pool.query<{ id: number; patient_id: number; base_currency: string }>(
      `SELECT id, patient_id, base_currency FROM invoices WHERE patient_id = ANY($1::int[])`,
      [ids],
    ),
    pool.query<{ patient_id: number; doctor_id: number }>(
      `SELECT DISTINCT patient_id, doctor_id FROM visits
        WHERE doctor_id IS NOT NULL AND patient_id = ANY($1::int[])`,
      [ids],
    ),
    // (تقارير R1) بنود الفواتير — الكمية والقيمة والطبيب والخدمة لكل بند.
    pool.query<{
      invoice_id: number; service_id: number | null; description: string; quantity: string;
      total_minor: string; doctor_id: number | null; category: string | null;
    }>(
      `SELECT it.invoice_id, it.service_id, it.description, it.quantity::text AS quantity,
              it.total_minor::text AS total_minor, it.doctor_id, s.category
         FROM invoice_items it
         JOIN invoices i ON i.id = it.invoice_id
         LEFT JOIN services s ON s.id = it.service_id
        WHERE (i.status <> 'cancelled' OR EXISTS(SELECT 1 FROM invoice_corrections c
          JOIN invoice_settlement_reclassifications d ON d.correction_id=c.id
          WHERE c.original_invoice_id=i.id AND (d.created_at AT TIME ZONE $3)::date>$2::date))
          AND i.patient_id = ANY($1::int[])
        ORDER BY it.invoice_id, it.id`,
      [ids,opts.asOf??clinicTodayISO(),CLINIC_TIME_ZONE],
    ),
  ]);

  const byId = new Map<number, PatientMovement>();
  for (const row of patientsResult.rows) {
    byId.set(row.id, {
      patientId: row.id,
      patientNumber: row.patient_number,
      name: row.full_name,
      phone: row.phone,
      createdDate: row.created_date,
      lastVisitDate: row.last_visit,
      referralSource: row.referral_source ?? null,
      referredBy: row.referred_by ?? null,
      status: (PATIENT_STATUS_LABEL[row.status] ? row.status : "unknown") as keyof typeof PATIENT_STATUS_LABEL,
      openings: {},
      invoices: [],
      payments: [],
      plans: [],
      visitDoctorIds: [],
    });
  }

  for (const row of invoicesRes.rows) {
    byId.get(row.patient_id)?.invoices.push({
      id: row.id,
      date: row.date,
      totalMinor: num(row.total),
      discountMinor: num(row.discount),
      netMinor: Math.max(0, num(row.total) - num(row.discount)),
      // (P-01 owner review — تصحيح ٣) عملة الفاتورة تُتحقَّق — fail-closed:
      // المجهولة ترفع التقرير ولا تُوسَم أساسًا فتمزج الأرصدة.
      currency: requireCurrency(row.base_currency, "فاتورة", row.id),
      planId: row.plan_id,
      categories: row.categories ?? [],
      doctorIds: row.doctor_ids ?? [],
      items: row.items ?? [],
      lines: [],
    });
  }
  {
    const invoiceById = new Map<number, MovementInvoice>();
    for (const patient of byId.values()) for (const invoice of patient.invoices) invoiceById.set(invoice.id, invoice);
    for (const row of linesRes.rows) {
      invoiceById.get(row.invoice_id)?.lines.push({
        serviceId: row.service_id,
        description: row.description,
        quantity: Math.max(0, Number(row.quantity) || 0),
        totalMinor: num(row.total_minor),
        netMinor: 0,
        doctorId: row.doctor_id,
        category: row.category,
      });
    }
    for (const invoice of invoiceById.values()) allocateLineNet(invoice);
  }
  for (const row of paymentsRes.rows) {
    byId.get(row.patient_id)?.payments.push({
      id: row.id,
      date: row.date,
      at: new Date(row.created_at).toISOString(),
      kind: row.kind,
      amountMinor: num(row.amount),
      // (P-01 owner review — تصحيح ٣) عملة الدفعة تُتحقَّق — fail-closed.
      currency: requireCurrency(row.currency, "دفعة", row.id),
      baseMinor: num(row.base),
      method: row.method,
      invoiceId: row.invoice_id,
      planId: row.plan_id,
      openingCurrency: row.opening_currency === null ? null : requireCurrency(row.opening_currency, "دفعة رصيد سابق", row.id),
      // (P-01/D-1) هدف التسوية يُحسب هنا مرة واحدة (عقد money.ts): عملة فاتورتها
      // أو خطتها أو الأساس، والقيمة بمبلغها إن وافقت الدلو وبمكافئها المسجَّل وإلا.
      settlementCurrency: "YER",
      settlementMinor: 0,
      createdBy: row.created_by,
      note: row.note,
    });
  }
  for (const row of openingRes.rows) {
    const patient = byId.get(row.patient_id);
    if (patient) {
      patient.openings[requireCurrency(row.currency, "رصيد افتتاحي", row.patient_id)] = { date: row.as_of, minor: num(row.amount) };
    }
  }
  for (const row of plansRes.rows) {
    byId.get(row.patient_id)?.plans.push({
      id: row.id,
      title: row.title,
      totalMinor: num(row.total),
      // (P-01 owner review — تصحيح ٣) عملة الخطة تُتحقَّق — fail-closed.
      currency: requireCurrency(row.base_currency, "خطة علاج", row.id),
      status: row.status,
      startDate: row.start_date,
      categories: row.categories ?? [],
      paidMinor: 0,
      categoryShares: splitByWeights(
        num(row.total),
        (row.category_weights ?? []).map((item) => ({ category: item.category, weight: num(item.weight) })),
      ),
    });
  }
  for (const row of visitDoctorsRes.rows) {
    byId.get(row.patient_id)?.visitDoctorIds.push(row.doctor_id);
  }

  // (P-01/D-1) أهداف التسوية: خرائط عملة الفواتير والخطط لكل مريض، ثم توقيع كل
  // دفعة بدلوها وقيمة تسويتها — قبل أي تجميع، لا داخله.
  // (P-01 owner review — تصحيح ٣) المرجع الضائع يُقال ولا يُفترض أساسًا: الدفعة
  // المرتبطة بفاتورةٍ أو خطةٍ لا تُوجد في حركات مريضها = فسادُ ربطٍ يرفع خطأ
  // سلامةٍ مالية، لا تسويةٌ صامتة بدلو الأساس.
  /* (المراجعة النهائية ٢) الخريطة المرجعية الشاملة — الملغاة معها — هي مرجع
   * حلّ عملة الفاتورة المربوطة: الدفعة واقعة تاريخية تسوّي دلو عملة فاتورتها
   * وإن أُلغيت لاحقًا (المحركات المالية كلها على هذا العقد). وما لا تحلّه
   * الخريطة هو فساد الربط الحقيقي فيُقال (fail-closed). (المراجعة النهائية
   * للمال ٢) والمرجع يحمل مالكه: الخريطة عبر مجموعة مرضى فالملكية شرط. */
  const authoritativeInvoiceRefById = new Map<number, DocumentCurrencyRef>();
  for (const row of invoiceCurrenciesRes.rows) {
    authoritativeInvoiceRefById.set(row.id, {
      patientId: row.patient_id,
      currency: requireCurrency(row.base_currency, "فاتورة", row.id),
    });
  }

  const currencyAllocations=new Map<number,import("./invoice-currency-evidence").SettlementReclassification>();
  for(const event of await readCurrencyReclassificationEvidence({query:pool.query.bind(pool)},ids)){
    if(clinicTodayISO(new Date(event.createdAt))<=(opts.asOf??clinicTodayISO()))currencyAllocations.set(event.paymentId,event);
  }
  for (const patient of byId.values()) {
    const planById = new Map(patient.plans.map((plan) => [plan.id, plan]));
    for (const payment of patient.payments) {
      let target: Currency;
      if (payment.invoiceId != null) {
        const invoiceRef = authoritativeInvoiceRefById.get(payment.invoiceId);
        if (invoiceRef === undefined) {
          throw new FinancialCurrencyIntegrityError(
            "دفعة مرتبطة بفاتورة لا تُحلّ عملتها",
            `#${payment.id} → فاتورة #${payment.invoiceId}`,
            "مرجع غير محلول",
          );
        }
        /* (المراجعة النهائية للمال ٢) ملكية المرجع شرطٌ لا مجرد وجوده في
         * نطاق التقرير: فاتورة مريضٍ آخر داخل النطاق تُقال ربطًا عابرًا، ولا
         * يُستعار هدفها لتسوية دفعة غيرها. */
        if (invoiceRef.patientId !== patient.patientId) {
          throw new FinancialCurrencyIntegrityError(
            "دفعة مرتبطة بفاتورة مريضٍ آخر",
            `#${payment.id} → فاتورة #${payment.invoiceId} (لمريض #${invoiceRef.patientId})`,
            "مرجع عابر للمرضى",
          );
        }
        target = invoiceRef.currency;
      } else if (payment.planId != null) {
        /* خريطة الخطط من حركات مريض الدفعة وحده (planById أعلاه) — فالمرجع
         * العابر للمرضى لا يُحلّ أصلًا وفساد الربط يُقال. */
        const plan = planById.get(payment.planId);
        if (!plan) {
          throw new FinancialCurrencyIntegrityError(
            "دفعة مقيدة على خطة ليست من حركات مريضها",
            `#${payment.id} → خطة #${payment.planId}`,
            "مرجع ضائع",
          );
        }
        target = plan.currency;
      } else if (payment.openingCurrency) {
        // (P1-5ب) سداد رصيدٍ سابق بعملته — يسوّي دلو تلك العملة.
        target = payment.openingCurrency;
      } else {
        target = settlementTargetCurrency(
          { kind: payment.kind, currency: payment.currency },
          null,
        );
      }
      const allocation=currencyAllocations.get(payment.id);
      if(allocation){target=allocation.targetCurrency;payment.allocation=allocation;}
      payment.settlementCurrency = target;
      /* (المراجعة النهائية للمال ٣) قاعدة التسوية الواحدة: بمبلغها بعملة
       * الهدف، وبمكافئها الأساسي المسجَّل إن كان الهدف الأساس — والعابر بين
       * أجنبيين لا سعر تاريخيًّا يحوّله فيُقال (fail-closed). */
      payment.settlementMinor = settlePaymentMinor(
        { amountMinor: payment.amountMinor, currency: payment.currency, baseAmountMinor: payment.baseMinor, id: payment.id },
        target,
      );
    }
  }

  const {rows:currencyCorrections}=await pool.query<{patient_id:number;invoice_id:number;invoice_number:string;issued_date:string;date:string;minor:string;currency:Currency}>(`
    SELECT d.patient_id,i.id AS invoice_id,i.invoice_number,(i.created_at AT TIME ZONE $1)::date::text AS issued_date,d.source_currency AS currency,
      (d.created_at AT TIME ZONE $1)::date::text AS date,(i.total_minor-i.discount_minor)::text AS minor
    FROM invoice_settlement_reclassifications d JOIN invoice_corrections c ON c.id=d.correction_id JOIN invoices i ON i.id=c.original_invoice_id
    WHERE d.patient_id=ANY($2::int[]) AND (d.created_at AT TIME ZONE $1)::date<=$3::date`,[CLINIC_TIME_ZONE,ids,opts.asOf??clinicTodayISO()]);
  for(const row of currencyCorrections){const patient=byId.get(row.patient_id);if(patient)(patient.currencyCorrections??=[]).push({invoiceId:row.invoice_id,invoiceNumber:row.invoice_number,issuedDate:row.issued_date,date:row.date,minor:num(row.minor),currency:row.currency});}

  // Explicit approved sources affect current reference progress only, never add
  // a second ledger principal. Opening history is already net of prior cash.
  const { rows: approvedSources } = await pool.query<{plan_id:number;patient_id:number;invoice_id:number|null;opening_currency:string|null;historical_paid_minor:string;currency:Currency}>(
    "SELECT plan_id,patient_id,invoice_id,opening_currency,historical_paid_minor::text,currency FROM approved_agreement_principals WHERE patient_id=ANY($1::int[])",[ids]);
  // مدفوعات الخطة: الدفعة المرتبطة بالخطة مباشرة أو بفاتورة من الخطة — بعملة
  // الخطة نفسها (P-01/D-1): تقدُّم الخطة يُقاس بعملة اتفاقها لا بمكافئ الدفاتر.
  for (const patient of byId.values()) {
    const planById = new Map(patient.plans.map((plan) => [plan.id, plan]));
    const approved = approvedSources.filter(source=>source.patient_id===patient.patientId);
    const approvedInvoicePlans=new Map<number,number>();
    for(const source of approved){
      const plan=planById.get(source.plan_id);if(plan)plan.paidMinor=num(source.historical_paid_minor);
      if(source.invoice_id!==null)for(const invoiceId of await invoiceSettlementLineage(pool,source.invoice_id,patient.patientId,source.currency)){
        if(approvedInvoicePlans.has(invoiceId))throw new Error("Overlapping approved invoice lineage");
        approvedInvoicePlans.set(invoiceId,source.plan_id);
      }
    }
    for (const payment of patient.payments) {
      const allocation=approved.find(source=>source.invoice_id!==null?source.invoice_id===payment.invoiceId:source.opening_currency===payment.openingCurrency);
      let targetPlanId = (payment.invoiceId!==null?approvedInvoicePlans.get(payment.invoiceId):undefined) ?? allocation?.plan_id ?? payment.planId;
      if (targetPlanId == null && payment.invoiceId != null) {
        targetPlanId = patient.invoices.find((inv) => inv.id === payment.invoiceId)?.planId ?? null;
      }
      if (targetPlanId != null) {
        const plan = planById.get(targetPlanId);
        if (plan) {
          const inPlanCurrency = payment.settlementCurrency === plan.currency
            ? payment.settlementMinor
            : 0;
          plan.paidMinor += payment.kind === "refund" ? -inPlanCurrency : inPlanCurrency;
        }
      }
    }
    // ترتيب زمني — FIFO يفترضه.
    patient.invoices.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
    patient.payments.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  }

  return [...byId.values()];
}

/* ─── (P-01 owner review — تصحيح ١) نماذج القراءة المالية للوحة التنفيذية ─────
 *
 * الدفاتر المشتقة (journalEntries) تقيد أرجل الفواتير بعملتها الخام وأرجل
 * الدفعات بمكافئها الأساسي، فرصيد الإيراد أو الذمم منها رقمٌ ممزوج لا معنى
 * مالي له (TD-REG-028 يبقى مفتوحًا لإعادة تمثيل الدفتر نفسه). حتى ذلك التصميم
 * العميق تقرأ غرفة القيادة الفواتير والذمم من **مراجعها القانونية لكل عملة** —
 * نفس حركات هذا المحرك ونفس عقود التسوية، لا استعلامًا موازيًا ولا إعادة اشتقاق:
 *
 *  - الفواتير لكل عملة: من حركات الفواتير بعملة كل فاتورة (خصمٌ محدود بصافيها
 *    كما في قيد الفاتورة نفسه).
 *  - الذمم لكل عملة: مجموع أرصدة المرضى بدلائل عملاتهم حتى نهاية الفترة —
 *    نفس دالة الرصيد التي تخدم تقارير المديونية.
 * والصندوق والدفعات والمصروفات تبقى بمحاسبة المكافئ الأساسي المسجَّل كما كانت:
 * قيودها أساسيةٌ خالصة فلا مزج فيها أصلًا.
 */
export interface ExecutiveBillingRow {
  currency: Currency;
  /** إجمالي الفواتير قبل الخصم — بعملة الفاتورة. */
  grossMinor: number;
  discountMinor: number;
  netMinor: number;
}

export interface ExecutiveReceivableRow {
  currency: Currency;
  /** صافي ما على المرضى بعملتهم حتى نهاية الفترة — من مرجع الأرصدة القانوني. */
  dueMinor: number;
}

export async function executiveFinancialReadModels(
  from: string,
  to: string,
): Promise<{
  billingByCurrency: ExecutiveBillingRow[];
  receivableByCurrency: ExecutiveReceivableRow[];
}> {
  const movements = await loadMovements({asOf:to});
  const gross = emptyCurrencyRecord();
  const discount = emptyCurrencyRecord();
  const net = emptyCurrencyRecord();
  const receivable = emptyCurrencyRecord();

  for (const patient of movements) {
    for (const invoice of patient.invoices) {
      if (invoice.date < from || invoice.date > to) continue;
      gross[invoice.currency] += invoice.totalMinor;
      const clamped = Math.min(Math.max(0, invoice.discountMinor), invoice.totalMinor);
      discount[invoice.currency] += clamped;
      net[invoice.currency] += invoice.totalMinor - clamped;
    }
    const balances = balancesByCurrencyAt(patient, to);
    for (const currency of CURRENCIES) {
      receivable[currency] += balances[currency];
    }
  }

  const billingByCurrency: ExecutiveBillingRow[] = [];
  const receivableByCurrency: ExecutiveReceivableRow[] = [];
  for (const currency of CURRENCIES) {
    if (gross[currency] !== 0 || discount[currency] !== 0) {
      billingByCurrency.push({
        currency,
        grossMinor: gross[currency],
        discountMinor: discount[currency],
        netMinor: net[currency],
      });
    }
    if (receivable[currency] !== 0) {
      receivableByCurrency.push({ currency, dueMinor: receivable[currency] });
    }
  }
  return { billingByCurrency, receivableByCurrency };
}

/**
 * (RPT-SPEC) إجراءات الزيارات **الموقّعة** وتكاليف المختبر **المُرسَل** في المدى، وخط نسب المواد الزمني.
 * مرشّح المريض يسري عليها كما يسري على المالية.
 */
async function loadSpecialtyExtras(filters: ReportFilters): Promise<NonNullable<ReportContext["specialty"]>> {
  const pool = getPool();
  const procedures = await pool.query<{
    date: string; visit_id: number; patient_id: number | null; doctor_id: number | null; category: string | null; quantity: number;
  }>(
    `SELECT (v.arrived_at AT TIME ZONE $1)::date::text AS date, vp.visit_id, v.patient_id,
            COALESCE(vp.doctor_id, v.doctor_id) AS doctor_id, s.category, GREATEST(vp.quantity, 1) AS quantity
       FROM visit_procedures vp
       JOIN visits v ON v.id = vp.visit_id
       LEFT JOIN services s ON s.id = vp.service_id
      WHERE (v.arrived_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
        -- الإجراء منجزٌ بتوقيع زيارته؛ بنود الزيارة المفتوحة مسودة قابلة للتعديل.
        AND v.signed_at IS NOT NULL
        AND ($4::int IS NULL OR v.patient_id = $4::int)`,
    [CLINIC_TIME_ZONE, filters.from, filters.to, filters.patientId ?? null],
  );
  const labs = await pool.query<{
    date: string; doctor_id: number | null; lab_category: string | null; work_type: string | null;
    visit_category: string | null; cost_minor: string; cost_currency: string;
  }>(
    /* بتاريخ الإرسال كتقارير المختبر كلها: أمر «مطلوب» آليٌّ يُنشأ مع الزيارة ويُرسل لاحقًا —
       تكلفته في فترة إرساله، وما لم يُرسل بعد لا تكلفة له. والطبيب من الأمر، وإلا من زيارته
       (الأوامر الآلية بلا طبيب) كما يفعل محرّك العمولات. */
    `SELECT lo.sent_date::text AS date, COALESCE(lo.doctor_id, v.doctor_id) AS doctor_id, ls.category AS lab_category,
            lo.work_type, lo.cost_minor::text AS cost_minor, lo.cost_currency,
            (SELECT CASE WHEN COUNT(DISTINCT s.category) = 1 THEN MIN(s.category) END
               FROM visit_procedures vp JOIN services s ON s.id = vp.service_id
              WHERE vp.visit_id = lo.visit_id AND s.category IS NOT NULL) AS visit_category
       FROM lab_orders lo
       LEFT JOIN lab_services ls ON ls.id = lo.lab_service_id
       LEFT JOIN visits v ON v.id = lo.visit_id
      WHERE lo.sent_date BETWEEN $1::date AND $2::date
        AND lo.status NOT IN ('cancelled', 'needed') AND COALESCE(lo.cost_minor, 0) > 0
        AND ($3::int IS NULL OR lo.patient_id = $3::int)`,
    [filters.from, filters.to, filters.patientId ?? null],
  );
  const materialTimeline = await materialRateTimeline();
  return {
    procedures: procedures.rows.map((row) => ({
      date: row.date, visitId: row.visit_id, patientId: row.patient_id, doctorId: row.doctor_id,
      category: row.category, quantity: Number(row.quantity),
    })),
    labCosts: labs.rows
      .filter((row) => isCurrency(row.cost_currency))
      .map((row) => ({
        date: row.date, doctorId: row.doctor_id, labCategory: row.lab_category, workType: row.work_type ?? "",
        visitCategory: row.visit_category, costMinor: num(row.cost_minor), currency: row.cost_currency as Currency,
      })),
    materialTimeline,
  };
}

async function loadContext(
  filters: ReportFilters,
  needMovements: boolean,
  expenseComparison: { from: string; to: string } | null = null,
): Promise<ReportContext> {
  const doctorParties = await listParties("doctor");
  // (TD-05) الأساس دستوري من الكود — التقارير كلها تعرض مكافئاتها به.
  const base = CLINIC_BASE_CURRENCY;
  const doctors = new Map(doctorParties.map((party) => [party.id, party.name]));
  const commissions = new Map(doctorParties.map((party) => [party.id, party.commissionPercent]));

  const pool = getPool();
  await ensureSchema();
  const expensesRes = await pool.query<{ date: string; base: string; category: string; payee: string | null }>(
    `SELECT (created_at AT TIME ZONE $1)::date::text AS date,
            base_amount_minor::text AS base, category, payee_text AS payee
       FROM expenses
      WHERE (created_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
         OR ($4::date IS NOT NULL AND (created_at AT TIME ZONE $1)::date BETWEEN $4::date AND $5::date)`,
    [CLINIC_TIME_ZONE, filters.from, filters.to, expenseComparison?.from ?? null, expenseComparison?.to ?? null],
  );
  const expenses: ExpenseEntry[] = expensesRes.rows.map((row) => ({
    date: row.date, minor: num(row.base), category: row.category, payee: row.payee,
  }));

  const movements = needMovements
    ? await loadMovements({ patientId: filters.patientId, patientStatus: filters.patientStatus,asOf:filters.to })
    : [];
  const visits = needMovements ? await loadVisits(filters) : [];

  return { filters, base, doctors, commissions, expenses, movements, visits };
}

/**
 * (تقارير R1) سجل الزيارات حتى نهاية المدى (والمقارنة قد ترجع قبله) — بتاريخ العيادة
 * المحلي، مع «أول زيارة للمريض» من السجل كله لا من المدى.
 */
async function loadVisits(filters: ReportFilters): Promise<ReportVisit[]> {
  const { rows } = await getPool().query<{
    id: number; patient_id: number | null; patient_name: string; patient_number: string | null;
    phone: string | null; date: string; arrived_at: Date; called_at: Date | null; seated_at: Date | null;
    finished_at: Date | null; status: string; doctor_id: number | null; invoice_id: number | null;
    appointment_id: number | null; chair: number | null; first_visit: boolean;
    procedures: NonNullable<ReportVisit["procedures"]>;
  }>(
    `SELECT v.id, v.patient_id, COALESCE(p.full_name, v.patient_name) AS patient_name,
            p.patient_number, COALESCE(p.phone, v.patient_phone) AS phone,
            (v.arrived_at AT TIME ZONE $1)::date::text AS date,
            v.arrived_at, v.called_at, v.seated_at, v.finished_at, v.status, v.doctor_id,
            direct_invoice.id AS invoice_id, v.appointment_id, v.chair,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'serviceId', vp.service_id, 'description', s.name, 'category', s.category) ORDER BY vp.id)
              FROM visit_procedures vp JOIN services s ON s.id = vp.service_id
              WHERE vp.visit_id = v.id), '[]'::jsonb) AS procedures,
            (v.patient_id IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM visits earlier
                WHERE earlier.patient_id = v.patient_id
                  AND (earlier.arrived_at < v.arrived_at OR (earlier.arrived_at = v.arrived_at AND earlier.id < v.id))
            )) AS first_visit
       FROM visits v
       LEFT JOIN patients p ON p.id = v.patient_id
       LEFT JOIN invoices direct_invoice ON direct_invoice.id = v.invoice_id
         AND direct_invoice.patient_id = v.patient_id AND direct_invoice.status <> 'cancelled'
      WHERE (v.arrived_at AT TIME ZONE $1)::date <= $2::date
        AND ($3::int IS NULL OR v.patient_id = $3::int)
      ORDER BY v.arrived_at, v.id`,
    [CLINIC_TIME_ZONE, filters.to, filters.patientId ?? null],
  );
  return rows.map((row) => ({
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    patientNumber: row.patient_number,
    phone: row.phone,
    date: row.date,
    arrivedAt: row.arrived_at.toISOString(),
    calledAt: row.called_at ? row.called_at.toISOString() : null,
    seatedAt: row.seated_at ? row.seated_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    status: row.status,
    doctorId: row.doctor_id,
    invoiceId: row.invoice_id,
    appointmentId: row.appointment_id,
    chair: row.chair,
    firstVisit: row.first_visit,
    procedures: row.procedures,
  }));
}

async function loadPlanIntelligence(ctx: ReportContext): Promise<PlanIntelligenceRow[]> {
  const { filters } = ctx;
  const { rows } = await getPool().query<{
    id: number; status: string; consent_at: Date | null; base_currency: string; total_minor: string;
    executed_minor: string; doctor_name: string | null; specialty: string | null;
  }>(
    `SELECT tp.id, tp.status, tp.consent_at, tp.base_currency, tp.total_minor::text,
            COALESCE((SELECT SUM(GREATEST(pi.quantity, 0) * GREATEST(pi.unit_price_minor, 0))
                        FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.status = 'done'), 0)::text AS executed_minor,
            d.name AS doctor_name, tp.specialty
       FROM treatment_plans tp
       LEFT JOIN parties d ON d.id = tp.primary_doctor_id
      WHERE tp.start_date BETWEEN $1::date AND $2::date
        AND ($3::int IS NULL OR tp.patient_id = $3::int)
        AND ($4::int IS NULL OR tp.primary_doctor_id = $4::int
             OR EXISTS (SELECT 1 FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.doctor_id = $4::int))
        AND ($5::text IS NULL OR tp.specialty = $5::text
             OR EXISTS (SELECT 1 FROM plan_items pi WHERE pi.plan_id = tp.id AND pi.category = $5::text))`,
    [filters.from, filters.to, filters.patientId, filters.doctorId, filters.specialty],
  );
  return rows.map((row) => {
    const totalMinor = num(row.total_minor);
    return {
      id: row.id,
      status: row.status,
      consented: row.consent_at !== null,
      currency: requireCurrency(row.base_currency, "خطة علاج", row.id),
      totalMinor,
      // المنفّذ = بنود «تمّت» بسعرها، ولا يتجاوز قيمة الخطة المتفق عليها.
      executedMinor: Math.min(totalMinor, num(row.executed_minor)),
      doctorName: row.doctor_name ?? "بلا طبيب رئيسي",
      specialty: row.specialty ? (CATEGORY_LABEL[row.specialty] ?? row.specialty) : "عام",
    };
  }).filter((row) => filters.currency === "all" || row.currency === filters.currency);
}

/** يبني التقرير كاملًا وفق نوعه وفلاتره. */
export async function buildReport(report: string, filters: ReportFilters): Promise<ReportResult> {
  // These reports use a dedicated snapshot, not the shared report context.
  switch (report) {
    case "daily-outflow":
    case "expense-payees":
      validateDisbursementDays(report, filters.from, filters.to);
      return withFinancialReadSnapshot(getPool(), runner =>
        loadDisbursementReport(report, filters, CLINIC_TIME_ZONE, runner), usesSharedLocalDatabaseConnection());
  }

  // نتحقق من المدى قبل تحميل السياق حتى عند استدعاء الباني مباشرةً.
  const range = validateReportMonthRange(report, filters.debtMode, filters.from, filters.to);
  if (range) {
    filters = { ...filters, from: range.from, to: range.to };
  }

  const needsMovements = [
    "daily", "monthly", "annual", "debt", "aging",
    "specialty", "doctor", "collections", "services", "patients", "patient-statement", "visits",
    // (Reports R4) ذكاء العيادة: يقرأ الحركات والزيارات نفسها التي تخدم التقارير التفصيلية.
    "practice-overview", "provider-utilization", "practice-trends",
  ].includes(report);

  // المقارنة المالية في الشهري فقط؛ اليومي يجمع مصروفات السياق كلها.
  // اتحاد المدَيَيْن يُبقي الفجوة خارجهما ولا يكرر الحركة إن تداخلا.
  const expenseComparison = report === "monthly"
    ? comparisonRange(filters.from, filters.to, filters.compare)
    : null;
  const ctx = await loadContext(filters, needsMovements, expenseComparison);
  /* (P0-1) «مستحق الطبيب» في تقرير الطبيب يأتي من محرّك العمولات الواحد (التحصيل
     الفعلي، خصم المختبر، النسبة السارية وقت التحصيل) — لا من صيغةٍ ثانية كانت تضرب
     قيمة الفاتورة كاملةً في نسبة اليوم فتناقض شاشة العمولات. */
  if (report === "doctor" || report === "doctor-commission") {
    ctx.commissionRows = await commissionReport(filters.from, filters.to);
  }
  if (report === "specialty") ctx.specialty = await loadSpecialtyExtras(filters);

  if (report === "visits") {
    // Only source evidence shares this snapshot; existing report context was loaded above.
    ctx.visitSources = await withFinancialReadSnapshot(getPool(), runner =>
      readVisitFinancialContexts(runner,visitsInRange(ctx,filters.from,filters.to).map(visit=>({visitId:visit.id,expectedPatientId:visit.patientId}))),
      usesSharedLocalDatabaseConnection());
  }
  switch (report) {
    case "daily": return dailyReport(ctx);
    case "monthly": return monthlyReport(ctx);
    case "annual": return annualReport(ctx);
    case "debt": return debtReport(ctx);
    case "aging": return agingReport(ctx);
    case "specialty": return specialtyReport(ctx);
    case "doctor": return doctorReport(ctx);
    case "doctor-commission": return doctorCommissionStatementReport(ctx);
    case "plan-double-billing": return planDoubleBillingReport(ctx);
    case "pre-system-receipts": return preSystemReceiptsReport(ctx);
    case "ortho-duplicate-adjustments": return orthoDuplicateAdjustmentsReport(ctx);
    case "commission-detail": return commissionDetailCenterReport(ctx);
    case "internal-referrals": return internalReferralsReport(ctx);
    case "chair-flow": return chairFlowReport(ctx);
    case "collections": return collectionsReport(ctx);
    case "services": return servicesReport(ctx);
    case "visits": return visitsReport(ctx);
    case "appointments": return appointmentsReport(ctx);
    case "treatment-plans": return treatmentPlansReport(ctx);
    case "lab": return labReport(ctx);
    case "inventory": return inventoryReport(ctx);
    case "suppliers": return suppliersReport(ctx);
    case "recall": return recallReport(ctx);
    case "patients": return patientsReport(ctx);
    case "patient-statement": return patientStatementReport(ctx);
    case "practice-overview": return practiceOverviewReport(ctx);
    case "provider-utilization": return providerUtilizationReport(ctx);
    case "chair-utilization": return chairUtilizationReport(ctx);
    case "appointment-performance": return appointmentPerformanceReport(ctx);
    case "plan-intelligence": return planIntelligenceReport(ctx, loadPlanIntelligence);
    case "unscheduled-treatment": return unscheduledTreatmentReport(ctx);
    case "lab-intelligence": return labIntelligenceReport(ctx);
    case "new-patient-intelligence": return newPatientIntelligenceReport(ctx);
    case "recall-intelligence": return recallIntelligenceReport(ctx);
    case "practice-trends": return practiceTrendsReport(ctx);
    default: throw new ReportInputError("نوع تقرير غير معروف.");
  }
}
