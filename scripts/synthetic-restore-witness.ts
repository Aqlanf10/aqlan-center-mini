/** Witness for the disposable synthetic full-archive rehearsal only.
 * Compare values in PostgreSQL's exact integer/decimal representation; never
 * convert money to JS Number or combine native currencies into a total.
 */
import { parseLoginPhotoAsset } from "../lib/login-photo";

type Row = Record<string, unknown>;
type Query = (sql: string) => Promise<{ rows: Row[] }>;

const tables = [
  "patients", "appointments", "invoices", "invoice_items", "payments", "expenses",
  "payables", "parties", "lab_orders", "cashier_shifts", "prescriptions",
  "patient_documents", "expense_attachments", "audit_log",
] as const;

export interface SyntheticRestoreWitness {
  counts: Record<string, string>;
  finance: {
    payments: Row[];
    expenses: Row[];
    invoices: Row[];
    payables: Row[];
  };
  media: {
    patientDocuments: Row[];
    expenseAttachments: Row[];
    loginPhoto: ReturnType<typeof parseLoginPhotoAsset>;
  };
  numbering: {
    patientNumbers: Row[];
    lastValue: string;
    isCalled: boolean;
  };
}

export async function captureSyntheticRestoreWitness(query: Query): Promise<SyntheticRestoreWitness> {
  // Callers own these quiescent, disposable fixture databases. The fixed table
  // names below are not user input. Exclude migration registry metadata: the
  // restored schema is constructed by the current migration files.
  const counts: Record<string, string> = {};
  for (const table of tables) {
    const { rows } = await query("SELECT count(*)::text AS count FROM " + table);
    counts[table] = String(rows[0].count);
  }

  // Payments store positive magnitudes for payments AND refunds; expenses
  // already store negative values for reversals. Preserve sign accordingly.
  // Group by both currencies and historical FX rate; never sum dissimilar
  // native values. Counts make cancellation of equal opposite entries visible.
  const payments = (await query(
    `SELECT currency, base_currency, exchange_rate::text AS rate, kind,
       count(*)::text AS count,
       SUM(CASE WHEN kind = 'refund' THEN -amount_minor ELSE amount_minor END)::text AS native_minor,
       SUM(CASE WHEN kind = 'refund' THEN -base_amount_minor ELSE base_amount_minor END)::text AS base_minor
     FROM payments GROUP BY currency, base_currency, exchange_rate, kind
     ORDER BY currency, base_currency, exchange_rate, kind`,
  )).rows;
  const expenses = (await query(
    `SELECT currency, base_currency, exchange_rate::text AS rate,
       (reversal_of_id IS NOT NULL) AS is_reversal, count(*)::text AS count,
       SUM(amount_minor)::text AS native_minor, SUM(base_amount_minor)::text AS base_minor
     FROM expenses GROUP BY currency, base_currency, exchange_rate, (reversal_of_id IS NOT NULL)
     ORDER BY currency, base_currency, exchange_rate, (reversal_of_id IS NOT NULL)`,
  )).rows;
  const invoices = (await query(
    `SELECT base_currency, status, count(*)::text AS count,
       SUM(total_minor)::text AS total_minor, SUM(discount_minor)::text AS discount_minor
     FROM invoices GROUP BY base_currency, status ORDER BY base_currency, status`,
  )).rows;
  const payables = (await query(
    `SELECT currency, base_currency, exchange_rate::text AS rate, is_posted,
       count(*)::text AS count, SUM(amount_minor)::text AS native_minor, SUM(base_amount_minor)::text AS base_minor
     FROM payables GROUP BY currency, base_currency, exchange_rate, is_posted
     ORDER BY currency, base_currency, exchange_rate, is_posted`,
  )).rows;

  const patientDocuments = (await query(
    "SELECT id::text, patient_id::text, storage_key, sha256, size_bytes::text " +
    "FROM patient_documents ORDER BY id",
  )).rows;
  const expenseAttachments = (await query(
    "SELECT id::text, expense_id::text, storage_key, sha256, size_bytes::text " +
    "FROM expense_attachments ORDER BY id",
  )).rows;
  const photo = (await query("SELECT value FROM settings WHERE key = 'clinic.login_photo_asset'")).rows[0];
  const loginPhoto = parseLoginPhotoAsset(String(photo?.value ?? ""));
  if (!loginPhoto) throw new Error("Synthetic fixture login-photo metadata missing or invalid.");

  const patientNumbers = (await query("SELECT id::text, patient_number FROM patients ORDER BY id")).rows;
  const sequence = (await query("SELECT last_value::text AS last_value, is_called FROM patient_number_seq")).rows[0];
  if (typeof sequence?.last_value !== "string" || !/^\d+$/.test(sequence.last_value)
    || typeof sequence.is_called !== "boolean") {
    throw new Error("Synthetic fixture patient number sequence unreadable.");
  }
  return {
    counts,
    finance: { payments, expenses, invoices, payables },
    media: { patientDocuments, expenseAttachments, loginPhoto },
    numbering: { patientNumbers, lastValue: sequence.last_value, isCalled: sequence.is_called },
  };
}

/** Deterministic SQL ordering is part of the witness contract. Separate
 * comparison flags pinpoint a defect instead of treating one green count as
 * successful reconciliation.
 */
export function compareSyntheticRestoreWitness(source: SyntheticRestoreWitness, target: SyntheticRestoreWitness) {
  return {
    exactRowCountsMatched: JSON.stringify(source.counts) === JSON.stringify(target.counts),
    financialTotalsMatched: JSON.stringify(source.finance) === JSON.stringify(target.finance),
    mediaMapMatched: JSON.stringify(source.media) === JSON.stringify(target.media),
    fileNumberStateMatched: JSON.stringify(source.numbering) === JSON.stringify(target.numbering),
  };
}
