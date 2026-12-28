import { createHash } from "node:crypto";
import {
  CLINIC_TIME_ZONE,
  ensureSchema,
  getPool,
  type DbClient,
} from "../db";
import {
  INSURANCE_AR_ACCOUNT,
  INSURANCE_ASSET_ACCOUNT_CODES,
  INSURANCE_RECEIVABLE_ACCOUNT_CODES,
} from "../insurance-accounting";
import type {
  InsuranceApproval,
  InsuranceCompany,
  InsurancePayment,
  InsurancePaymentKind,
  InsurancePaymentMethod,
} from "../insurance";
import { requireCurrency } from "../money";
import { clinicDateString } from "../schedule";

export class InsuranceError extends Error {
  constructor(
    readonly code: "invalid" | "missing" | "conflict" | "forbidden",
    message: string,
  ) {
    super(message);
    this.name = "InsuranceError";
  }
}

export const VALID_IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

export function toMinor(value: string | number | null | undefined): number {
  const num = Number(value ?? 0);
  if (!Number.isSafeInteger(num)) {
    throw new InsuranceError("invalid", "قيمة مالية خارج النطاق الآمن.");
  }
  return num;
}

export function stableHash(payload: unknown): string {
  const canonical = JSON.stringify(payload, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = (v as Record<string, unknown>)[key];
          return acc;
        }, {});
    }
    return v;
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function clinicDayOf(value: Date | string): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  return clinicDateString(date, CLINIC_TIME_ZONE);
}

export function toIsoDate(value: Date | string): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

export function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "23505");
}

export async function runTx<T>(run: (client: DbClient) => Promise<T>, outer?: DbClient): Promise<T> {
  if (outer) return run(outer);
  await ensureSchema();
  const client = await getPool().connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    client.release(destroy);
  }
}

export interface CompanyRow {
  id: number;
  name: string;
  code: string | null;
  phone: string | null;
  email: string | null;
  contact_person: string | null;
  default_currency: string;
  default_coverage_percent: number;
  max_coverage_minor: string | null;
  receivable_account_code: string;
  settlement_asset_account_code: string;
  is_active: boolean;
  note: string | null;
  created_by: string;
  created_at: Date;
}

export const COMPANY_SELECT_COLS = `id, name, code, phone, email, contact_person, default_currency,
  default_coverage_percent, max_coverage_minor::text, receivable_account_code,
  settlement_asset_account_code, is_active, note, created_by, created_at`;

export function validateCoveragePercent(value: unknown, fallback = 80): number {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 100) {
    throw new InsuranceError("invalid", "نسبة التغطية يجب أن تكون رقمًا صحيحًا بين 0 و100.");
  }
  return num;
}

export function validateMaxCoverageMinor(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new InsuranceError("invalid", "سقف التغطية يجب أن يكون رقمًا صحيحًا غير سالب.");
  }
  return num;
}

export function validateReceivableAccount(value: unknown, fallback = INSURANCE_AR_ACCOUNT): string {
  if (value === undefined || value === null || value === "") return fallback;
  const code = String(value).trim();
  if (!(INSURANCE_RECEIVABLE_ACCOUNT_CODES as readonly string[]).includes(code)) {
    throw new InsuranceError("invalid", "حساب ذمم التأمين المختار غير معتمد في دليل الحسابات.");
  }
  return code;
}

export function validateSettlementAssetAccount(value: unknown, fallback = "1111"): string {
  if (value === undefined || value === null || value === "") return fallback;
  const code = String(value).trim();
  if (!(INSURANCE_ASSET_ACCOUNT_CODES as readonly string[]).includes(code)) {
    throw new InsuranceError("invalid", "حساب الأصل/النقدية المختار للتحصيل غير معتمد في دليل الحسابات.");
  }
  return code;
}

export function mapCompany(row: CompanyRow): InsuranceCompany {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    phone: row.phone,
    email: row.email,
    contactPerson: row.contact_person,
    defaultCurrency: requireCurrency(row.default_currency, "شركة تأمين", row.id),
    defaultCoveragePercent: Number(row.default_coverage_percent ?? 80),
    maxCoverageMinor: row.max_coverage_minor !== null && row.max_coverage_minor !== undefined ? toMinor(row.max_coverage_minor) : null,
    receivableAccountCode: row.receivable_account_code || INSURANCE_AR_ACCOUNT,
    settlementAssetAccountCode: row.settlement_asset_account_code || "1111",
    isActive: row.is_active,
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

export interface ApprovalRow {
  id: number;
  insurance_company_id: number;
  insurer_name_snapshot: string;
  patient_id: number;
  patient_name?: string;
  patient_number?: string;
  invoice_id: number;
  invoice_number?: string;
  invoice_net_minor?: string;
  plan_id: number | null;
  approval_number: string;
  approval_date: Date | string;
  approved_minor: string;
  currency: string;
  status: "active" | "voided";
  void_reason: string | null;
  voided_by: string | null;
  voided_at: Date | null;
  note: string | null;
  recorded_by: string;
  created_at: Date;
  insurer_collected_minor?: string;
}

export function mapApproval(row: ApprovalRow): InsuranceApproval {
  const approvedMinor = toMinor(row.approved_minor);
  const insurerCollectedMinor = Math.max(0, toMinor(row.insurer_collected_minor ?? 0));
  return {
    id: row.id,
    insuranceCompanyId: row.insurance_company_id,
    insurerName: row.insurer_name_snapshot,
    patientId: row.patient_id,
    patientName: row.patient_name,
    patientNumber: row.patient_number,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    invoiceNetMinor: row.invoice_net_minor !== undefined ? toMinor(row.invoice_net_minor) : undefined,
    planId: row.plan_id,
    approvalNumber: row.approval_number,
    approvalDate: toIsoDate(row.approval_date),
    approvedMinor,
    currency: requireCurrency(row.currency, "موافقة تأمين", row.id),
    status: row.status,
    voidReason: row.void_reason,
    voidedBy: row.voided_by,
    voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
    note: row.note,
    recordedBy: row.recorded_by,
    createdAt: row.created_at.toISOString(),
    insurerCollectedMinor,
    insurerRemainingMinor: row.status === "active" ? Math.max(0, approvedMinor - insurerCollectedMinor) : 0,
  };
}

export interface InsurerPaymentRow {
  id: number;
  receipt_number: string;
  insurance_company_id: number;
  insurer_name: string;
  approval_id: number;
  approval_number?: string;
  invoice_id: number;
  invoice_number?: string;
  patient_id: number;
  patient_name?: string;
  kind: InsurancePaymentKind;
  reversal_of_id: number | null;
  amount_minor: string;
  currency: string;
  method: InsurancePaymentMethod;
  payment_date: Date | string;
  reference_number: string | null;
  shift_id: number | null;
  note: string | null;
  recorded_by: string;
  created_at: Date;
}

export function mapPayment(row: InsurerPaymentRow): InsurancePayment {
  return {
    id: row.id,
    receiptNumber: row.receipt_number,
    insuranceCompanyId: row.insurance_company_id,
    insurerName: row.insurer_name,
    approvalId: row.approval_id,
    approvalNumber: row.approval_number,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    patientId: row.patient_id,
    patientName: row.patient_name,
    kind: row.kind,
    reversalOfId: row.reversal_of_id,
    amountMinor: toMinor(row.amount_minor),
    currency: requireCurrency(row.currency, "دفعة تأمين", row.id),
    method: row.method,
    paymentDate: toIsoDate(row.payment_date),
    referenceNumber: row.reference_number,
    shiftId: row.shift_id,
    note: row.note,
    recordedBy: row.recorded_by,
    createdAt: row.created_at.toISOString(),
  };
}

export async function hasInsuranceTables(db: Pick<DbClient, "query">): Promise<boolean> {
  try {
    const res = await db.query<{ present: boolean }>(
      "SELECT to_regclass('public.insurance_approvals') IS NOT NULL AS present",
    );
    return Boolean(res?.rows?.[0]?.present);
  } catch (err) {
    if (process.env.VITEST) return false;
    throw err;
  }
}

export async function readApprovalById(client: Pick<DbClient, "query">, id: number): Promise<InsuranceApproval | null> {
  const { rows } = await client.query<ApprovalRow>(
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
      WHERE a.id = $1`,
    [id],
  );
  return rows[0] ? mapApproval(rows[0]) : null;
}
