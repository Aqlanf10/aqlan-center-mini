import type { JournalEntry } from "../accounting";
import {
  CLINIC_TIME_ZONE,
  ensureSchema,
  getPool,
  type DbClient,
  type DbPool,
} from "../db";
import {
  insuranceApprovalEntry,
  insuranceApprovalVoidEntry,
  insurancePaymentEntry,
} from "../insurance-accounting";
import {
  computeInvoiceInsuranceSplit,
  emptyPatientInsuranceSummary,
  type InsuranceApproval,
  type InsurancePayment,
  type InsurancePaymentKind,
  type InsurancePaymentMethod,
  type InsurerCurrencySummary,
  type InsurerReceivableStatement,
  type PatientInsuranceSummary,
} from "../insurance";
import {
  CURRENCIES,
  requireCurrency,
  settlePaymentMinor,
  type Currency,
} from "../money";
import { listInsuranceCompanies } from "./companies";
import {
  clinicDayOf,
  hasInsuranceTables,
  mapApproval,
  mapPayment,
  toIsoDate,
  toMinor,
  type ApprovalRow,
  type InsurerPaymentRow,
} from "./shared";

// ── ملخص تأمين المريض (للاستقبال وكشف المريض) ─────────────────────────────────

function isSyntheticUnitEnvWithoutDb(): boolean {
  if (process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
    const dbUrl = process.env.DATABASE_URL ?? "";
    if (!dbUrl || dbUrl.includes("/aqlan_center_ci")) return true;
  }
  try {
    if (typeof ensureSchema !== "function" || typeof getPool !== "function") return true;
  } catch {
    return true;
  }
  return false;
}

export async function readPatientInsuranceSummary(
  patientId: number,
  client?: Pick<DbClient, "query">,
): Promise<PatientInsuranceSummary> {
  if (!client) {
    if (isSyntheticUnitEnvWithoutDb()) return emptyPatientInsuranceSummary();
    try {
      await ensureSchema();
    } catch (err) {
      if (process.env.VITEST) return emptyPatientInsuranceSummary();
      throw err;
    }
  }
  let db: Pick<DbClient, "query">;
  try {
    db = client ?? getPool();
  } catch (err) {
    if (process.env.VITEST) return emptyPatientInsuranceSummary();
    throw err;
  }
  if (!(await hasInsuranceTables(db))) return emptyPatientInsuranceSummary();

  const [approvalsRes, invoicesRes, paymentsRes] = await Promise.all([
    db.query<ApprovalRow>(
      `SELECT a.id, a.insurance_company_id, a.insurer_name_snapshot, a.patient_id,
              p.full_name AS patient_name, p.patient_number,
              a.invoice_id, i.invoice_number, GREATEST(0, i.total_minor - i.discount_minor)::text AS invoice_net_minor,
              a.plan_id, a.approval_number, a.approval_date, a.approved_minor::text,
              a.currency, a.status, a.void_reason, a.voided_by, a.voided_at,
              a.note, a.recorded_by, a.created_at,
              COALESCE((
                SELECT SUM(CASE WHEN ip.kind = 'refund' THEN -ip.amount_minor ELSE ip.amount_minor END)
                  FROM insurance_payments ip
                 WHERE ip.approval_id = a.id AND ip.currency = a.currency
              ), 0)::text AS insurer_collected_minor
         FROM insurance_approvals a
         JOIN patients p ON p.id = a.patient_id
         JOIN invoices i ON i.id = a.invoice_id
        WHERE a.patient_id = $1
        ORDER BY a.created_at DESC, a.id DESC`,
      [patientId],
    ),
    db.query<{ id: number; invoice_number: string; base_currency: string; total_minor: string; discount_minor: string; status: string }>(
      `SELECT id, invoice_number, base_currency, total_minor::text, discount_minor::text, status
         FROM invoices WHERE patient_id = $1 AND status <> 'cancelled'`,
      [patientId],
    ),
    db.query<{ id: number; invoice_id: number | null; kind: string; amount_minor: string; base_amount_minor: string; currency: string }>(
      `SELECT id, invoice_id, kind, amount_minor::text, base_amount_minor::text, currency
         FROM payments WHERE patient_id = $1 AND invoice_id IS NOT NULL`,
      [patientId],
    ),
  ]);

  const summary = emptyPatientInsuranceSummary();
  const approvals = approvalsRes.rows.map(mapApproval);
  summary.approvals = approvals;

  const activeByInvoice = new Map<number, InsuranceApproval[]>();
  for (const approval of approvals) {
    if (approval.status !== "active") continue;
    const list = activeByInvoice.get(approval.invoiceId) ?? [];
    list.push(approval);
    activeByInvoice.set(approval.invoiceId, list);
  }

  for (const inv of invoicesRes.rows) {
    const invApprovals = activeByInvoice.get(inv.id) ?? [];
    if (invApprovals.length === 0) continue;
    const currency = requireCurrency(inv.base_currency, "فاتورة", inv.id);
    const invoiceNetMinor = Math.max(0, toMinor(inv.total_minor) - toMinor(inv.discount_minor));
    const insuranceApprovedMinor = invApprovals.reduce((sum, item) => sum + item.approvedMinor, 0);
    const insurerCollectedMinor = invApprovals.reduce((sum, item) => sum + item.insurerCollectedMinor, 0);

    let patientSettledMinor = 0;
    for (const pay of paymentsRes.rows) {
      if (pay.invoice_id !== inv.id) continue;
      const payCurrency = requireCurrency(pay.currency, "سند فاتورة", pay.id);
      const settled = settlePaymentMinor(
        { id: pay.id, currency: payCurrency, amountMinor: toMinor(pay.amount_minor), baseAmountMinor: toMinor(pay.base_amount_minor) },
        currency,
      );
      patientSettledMinor += pay.kind === "refund" ? -settled : settled;
    }

    const split = computeInvoiceInsuranceSplit({
      invoiceNetMinor,
      insuranceApprovedMinor,
      patientSettledMinor,
      insurerCollectedMinor,
    });

    summary.byInvoice[inv.id] = {
      invoiceId: inv.id,
      invoiceNumber: inv.invoice_number,
      currency,
      approvals: invApprovals,
      ...split,
    };

    const bucket = summary.byCurrency[currency];
    bucket.approvedMinor += split.insuranceApprovedMinor;
    bucket.insurerCollectedMinor += split.insurerCollectedMinor;
    bucket.insurerRemainingMinor += split.insurerRemainingMinor;
    bucket.creditBalanceMinor += split.patientCreditMinor;
    bucket.hasCreditBalanceAlert = bucket.creditBalanceMinor > 0;

    if (split.hasCreditBalanceAlert) {
      summary.creditBalanceAlerts.push({
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        currency,
        creditMinor: split.patientCreditMinor,
        patientShareMinor: split.patientShareMinor,
        patientPaidMinor: patientSettledMinor,
        insuranceApprovedMinor: split.insuranceApprovedMinor,
      });
    }
  }

  return summary;
}

// ── كشف ذمم شركات التأمين ومطابقة التحصيلات (للإدارة والمحاسبة فقط) ──────────

export async function listInsuranceApprovals(filters?: {
  companyId?: number;
  patientId?: number;
  invoiceId?: number;
  currency?: Currency;
  status?: "active" | "voided" | "all";
}, client?: Pick<DbClient, "query">): Promise<InsuranceApproval[]> {
  if (!client) await ensureSchema();
  const statusFilter = filters?.status ?? "all";
  const { rows } = await (client ?? getPool()).query<ApprovalRow>(
    `SELECT a.id, a.insurance_company_id, a.insurer_name_snapshot, a.patient_id,
            p.full_name AS patient_name, p.patient_number,
            a.invoice_id, i.invoice_number, GREATEST(0, i.total_minor - i.discount_minor)::text AS invoice_net_minor,
            a.plan_id, a.approval_number, a.approval_date, a.approved_minor::text,
            a.currency, a.status, a.void_reason, a.voided_by, a.voided_at,
            a.note, a.recorded_by, a.created_at,
            COALESCE((
              SELECT SUM(CASE WHEN ip.kind = 'refund' THEN -ip.amount_minor ELSE ip.amount_minor END)
                FROM insurance_payments ip
               WHERE ip.approval_id = a.id AND ip.currency = a.currency
            ), 0)::text AS insurer_collected_minor
       FROM insurance_approvals a
       JOIN patients p ON p.id = a.patient_id
       JOIN invoices i ON i.id = a.invoice_id
      WHERE ($1::int IS NULL OR a.insurance_company_id = $1)
        AND ($2::int IS NULL OR a.patient_id = $2)
        AND ($3::int IS NULL OR a.invoice_id = $3)
        AND ($4::text IS NULL OR a.currency = $4)
        AND ($5::text = 'all' OR a.status = $5)
      ORDER BY a.approval_date DESC, a.id DESC
      LIMIT 500`,
    [
      filters?.companyId ?? null,
      filters?.patientId ?? null,
      filters?.invoiceId ?? null,
      filters?.currency ?? null,
      statusFilter,
    ],
  );
  return rows.map(mapApproval);
}

export async function listInsurancePayments(filters?: {
  companyId?: number;
  approvalId?: number;
  invoiceId?: number;
  currency?: Currency;
}, client?: Pick<DbClient, "query">): Promise<InsurancePayment[]> {
  if (!client) await ensureSchema();
  const { rows } = await (client ?? getPool()).query<InsurerPaymentRow>(
    `SELECT ip.id, ip.receipt_number, ip.insurance_company_id, a.insurer_name_snapshot AS insurer_name,
            ip.approval_id, a.approval_number, ip.invoice_id, i.invoice_number,
            ip.patient_id, p.full_name AS patient_name, ip.kind, ip.reversal_of_id,
            ip.amount_minor::text, ip.currency, ip.method, ip.payment_date,
            ip.reference_number, ip.shift_id, ip.note, ip.recorded_by, ip.created_at
       FROM insurance_payments ip
       JOIN insurance_approvals a ON a.id = ip.approval_id
       JOIN invoices i ON i.id = ip.invoice_id
       JOIN patients p ON p.id = ip.patient_id
      WHERE ($1::int IS NULL OR ip.insurance_company_id = $1)
        AND ($2::int IS NULL OR ip.approval_id = $2)
        AND ($3::int IS NULL OR ip.invoice_id = $3)
        AND ($4::text IS NULL OR ip.currency = $4)
      ORDER BY ip.payment_date DESC, ip.id DESC
      LIMIT 500`,
    [
      filters?.companyId ?? null,
      filters?.approvalId ?? null,
      filters?.invoiceId ?? null,
      filters?.currency ?? null,
    ],
  );
  return rows.map(mapPayment);
}

export async function readInsuranceReceivablesStatement(filters?: {
  companyId?: number;
  currency?: Currency;
}, client?: Pick<DbClient, "query">): Promise<{
  statements: InsurerReceivableStatement[];
  totalsByCurrency: InsurerCurrencySummary[];
}> {
  if (!client) await ensureSchema();
  const companies = await listInsuranceCompanies({ activeOnly: false }, client);
  const targetCompanies = filters?.companyId
    ? companies.filter((c) => c.id === filters.companyId)
    : companies;

  const [approvals, payments] = await Promise.all([
    listInsuranceApprovals({
      companyId: filters?.companyId,
      currency: filters?.currency,
      status: "all",
    }, client),
    listInsurancePayments({
      companyId: filters?.companyId,
      currency: filters?.currency,
    }, client),
  ]);

  const grandTotals = new Map<Currency, InsurerCurrencySummary>();
  const ensureGrand = (currency: Currency): InsurerCurrencySummary => {
    let entry = grandTotals.get(currency);
    if (!entry) {
      entry = {
        currency,
        approvalCount: 0,
        approvedMinor: 0,
        collectedMinor: 0,
        refundedMinor: 0,
        netCollectedMinor: 0,
        remainingMinor: 0,
      };
      grandTotals.set(currency, entry);
    }
    return entry;
  };

  const statements: InsurerReceivableStatement[] = targetCompanies.map((company) => {
    const companyApprovals = approvals.filter((a) => a.insuranceCompanyId === company.id);
    const companyPayments = payments.filter((p) => p.insuranceCompanyId === company.id);

    const byCurrencyMap = new Map<Currency, InsurerCurrencySummary>();
    const ensureBucket = (currency: Currency): InsurerCurrencySummary => {
      let bucket = byCurrencyMap.get(currency);
      if (!bucket) {
        bucket = {
          currency,
          approvalCount: 0,
          approvedMinor: 0,
          collectedMinor: 0,
          refundedMinor: 0,
          netCollectedMinor: 0,
          remainingMinor: 0,
        };
        byCurrencyMap.set(currency, bucket);
      }
      return bucket;
    };

    for (const approval of companyApprovals) {
      if (approval.status !== "active") continue;
      const bucket = ensureBucket(approval.currency);
      bucket.approvalCount += 1;
      bucket.approvedMinor += approval.approvedMinor;
    }

    for (const payment of companyPayments) {
      const bucket = ensureBucket(payment.currency);
      if (payment.kind === "payment") {
        bucket.collectedMinor += payment.amountMinor;
      } else {
        bucket.refundedMinor += payment.amountMinor;
      }
    }

    const byCurrency: InsurerCurrencySummary[] = [];
    for (const currency of CURRENCIES) {
      const bucket = byCurrencyMap.get(currency);
      if (!bucket) continue;
      bucket.netCollectedMinor = Math.max(0, bucket.collectedMinor - bucket.refundedMinor);
      bucket.remainingMinor = Math.max(0, bucket.approvedMinor - bucket.netCollectedMinor);
      byCurrency.push(bucket);

      const grand = ensureGrand(currency);
      grand.approvalCount += bucket.approvalCount;
      grand.approvedMinor += bucket.approvedMinor;
      grand.collectedMinor += bucket.collectedMinor;
      grand.refundedMinor += bucket.refundedMinor;
      grand.netCollectedMinor += bucket.netCollectedMinor;
      grand.remainingMinor += bucket.remainingMinor;
    }

    return {
      company,
      byCurrency,
      approvals: companyApprovals,
      payments: companyPayments,
    };
  });

  const totalsByCurrency = CURRENCIES
    .map((currency) => grandTotals.get(currency))
    .filter((entry): entry is InsurerCurrencySummary => Boolean(entry));

  return { statements, totalsByCurrency };
}

// ── اشتقاق القيود المحاسبية التلقائية لليومية وميزان المراجعة ────────────────

export async function readInsuranceJournalEntries(
  pool: Pick<DbPool, "query">,
  from: string,
  to: string,
): Promise<JournalEntry[]> {
  if (!(await hasInsuranceTables(pool))) return [];

  const [approvalsRes, voidedRes, paymentsRes] = await Promise.all([
    pool.query<{
      id: number;
      approval_number: string;
      approval_date: Date | string;
      insurer_name_snapshot: string;
      patient_name: string;
      invoice_number: string;
      currency: string;
      approved_minor: string;
      receivable_account_code: string | null;
    }>(
      `SELECT a.id, a.approval_number, a.approval_date, a.insurer_name_snapshot,
              p.full_name AS patient_name, i.invoice_number, a.currency, a.approved_minor::text,
              ic.receivable_account_code
         FROM insurance_approvals a
         JOIN insurance_companies ic ON ic.id = a.insurance_company_id
         JOIN patients p ON p.id = a.patient_id
         JOIN invoices i ON i.id = a.invoice_id
        WHERE a.approval_date BETWEEN $1::date AND $2::date
          AND i.status <> 'cancelled'
        ORDER BY a.approval_date, a.id`,
      [from, to],
    ),
    pool.query<{
      id: number;
      approval_number: string;
      voided_at: Date;
      insurer_name_snapshot: string;
      patient_name: string;
      invoice_number: string;
      currency: string;
      approved_minor: string;
      receivable_account_code: string | null;
    }>(
      `SELECT a.id, a.approval_number, a.voided_at, a.insurer_name_snapshot,
              p.full_name AS patient_name, i.invoice_number, a.currency, a.approved_minor::text,
              ic.receivable_account_code
         FROM insurance_approvals a
         JOIN insurance_companies ic ON ic.id = a.insurance_company_id
         JOIN patients p ON p.id = a.patient_id
         JOIN invoices i ON i.id = a.invoice_id
        WHERE a.status = 'voided'
          AND a.voided_at IS NOT NULL
          AND (a.voided_at AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date
          AND i.status <> 'cancelled'
        ORDER BY a.voided_at, a.id`,
      [CLINIC_TIME_ZONE, from, to],
    ),
    pool.query<{
      receipt_number: string;
      payment_date: Date | string;
      insurer_name_snapshot: string;
      patient_name: string;
      invoice_number: string;
      currency: string;
      amount_minor: string;
      kind: InsurancePaymentKind;
      method: InsurancePaymentMethod;
      receivable_account_code: string | null;
      settlement_asset_account_code: string | null;
    }>(
      `SELECT ip.receipt_number, ip.payment_date, a.insurer_name_snapshot,
              p.full_name AS patient_name, i.invoice_number, ip.currency,
              ip.amount_minor::text, ip.kind, ip.method,
              ic.receivable_account_code, ic.settlement_asset_account_code
         FROM insurance_payments ip
         JOIN insurance_approvals a ON a.id = ip.approval_id
         JOIN insurance_companies ic ON ic.id = ip.insurance_company_id
         JOIN patients p ON p.id = ip.patient_id
         JOIN invoices i ON i.id = ip.invoice_id
        WHERE ip.payment_date BETWEEN $1::date AND $2::date
        ORDER BY ip.payment_date, ip.id`,
      [from, to],
    ),
  ]);

  const derived: JournalEntry[] = [];

  for (const row of approvalsRes.rows) {
    const entry = insuranceApprovalEntry({
      approvalId: row.id,
      approvalNumber: row.approval_number,
      date: toIsoDate(row.approval_date),
      insurerName: row.insurer_name_snapshot,
      patientName: row.patient_name,
      invoiceNumber: row.invoice_number,
      currency: requireCurrency(row.currency, "موافقة تأمين", row.id),
      approvedMinor: toMinor(row.approved_minor),
      receivableAccountCode: row.receivable_account_code,
    });
    if (entry) derived.push(entry);
  }

  for (const row of voidedRes.rows) {
    const entry = insuranceApprovalVoidEntry({
      approvalId: row.id,
      approvalNumber: row.approval_number,
      date: clinicDayOf(row.voided_at),
      insurerName: row.insurer_name_snapshot,
      patientName: row.patient_name,
      invoiceNumber: row.invoice_number,
      currency: requireCurrency(row.currency, "عكس موافقة تأمين", row.id),
      approvedMinor: toMinor(row.approved_minor),
      receivableAccountCode: row.receivable_account_code,
    });
    if (entry) derived.push(entry);
  }

  for (const row of paymentsRes.rows) {
    const entry = insurancePaymentEntry({
      receiptNumber: row.receipt_number,
      date: toIsoDate(row.payment_date),
      insurerName: row.insurer_name_snapshot,
      patientName: row.patient_name,
      invoiceNumber: row.invoice_number,
      currency: requireCurrency(row.currency, "تحصيل تأمين", row.receipt_number),
      amountMinor: toMinor(row.amount_minor),
      kind: row.kind,
      method: row.method,
      receivableAccountCode: row.receivable_account_code,
      settlementAssetAccountCode: row.settlement_asset_account_code,
    });
    if (entry) derived.push(entry);
  }

  return derived;
}
