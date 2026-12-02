import type { SessionPayload } from "./auth";
import { CLINIC_TIME_ZONE, getPool, type DbClient } from "./db";
import { DebtRepaymentError } from "./debt-installments-db";
import { staffFinancialPatientInScope } from "./staff-financial-patient";
import { readStaffActionOverride } from "./staff-access-store";
import { withTransaction } from "./transactions";

export const correctInvoiceAction = "finance.invoices.correct";
export const markInvoicePaidAction = "finance.invoices.mark-paid";

export async function assertInvoiceAction(client: DbClient, session: SessionPayload, key: typeof correctInvoiceAction | typeof markInvoicePaidAction, readMode?: "snapshot") {
  const override = await readStaffActionOverride(session, key, client, readMode);
  if (!(override ?? (session.role === "admin"))) {
    throw new DebtRepaymentError("unauthorized", "لا تملك صلاحية هذه العملية على الفاتورة.");
  }
}

export async function invoicePatientForStaff(client: DbClient, invoiceId: number, session: SessionPayload, readMode?: "snapshot") {
  const { rows: [row] } = await client.query<{patient_id:number}>("SELECT patient_id FROM invoices WHERE id=$1", [invoiceId]);
  if (!row || !await staffFinancialPatientInScope(session, row.patient_id, client, readMode ?? "nowait")) {
    throw new DebtRepaymentError("missing", "الفاتورة غير موجودة.");
  }
  return row.patient_id;
}

export async function readManualSettlement(invoiceId: number, session: SessionPayload) {
  return withTransaction(getPool(), async client => {
    await assertInvoiceAction(client, session, markInvoicePaidAction);
    const patientId = await invoicePatientForStaff(client, invoiceId, session);
    const { rows: [invoice] } = await client.query<{ id:number; invoiceNumber:string; patientName:string; status:string; netMinor:string; currency:string; locked:boolean }>(
      `SELECT i.id, i.invoice_number AS "invoiceNumber", p.full_name AS "patientName", i.status,
         (i.total_minor-i.discount_minor)::text AS "netMinor", i.base_currency AS currency,
         COALESCE((i.created_at AT TIME ZONE $3)::date::text < nullif(trim(s.value),''),false) AS locked
       FROM invoices i JOIN patients p ON p.id=i.patient_id LEFT JOIN settings s ON s.key='finance.locked_before'
       WHERE i.id=$1 AND i.patient_id=$2`, [invoiceId, patientId, CLINIC_TIME_ZONE]);
    if (!invoice) throw new DebtRepaymentError("missing", "الفاتورة غير موجودة.");
    return { ...invoice, netMinor: Number(invoice.netMinor) };
  });
}
