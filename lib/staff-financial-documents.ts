import type { SessionPayload } from "./auth";
import {
  CLINIC_TIME_ZONE, findUserByUsername, getInvoice, getPool, insertAuditRow,
  listPatientInvoices, listScopedDayPayments, type DbClient, type Invoice,
} from "./db";
import { canViewMoney } from "./roles";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { staffFinancialPatientInScope } from "./staff-financial-patient";
import { clinicDateString } from "./schedule";
import { withTransaction } from "./transactions";

export async function shiftPaymentPatientScope(client: DbClient, current: SessionPayload, allPatients: boolean) {
  if (["admin", "reception", "cashier", "accountant"].includes(current.role)) return "all";
  if (current.role === "assistant") return "today";
  if (current.role !== "doctor" || !current.partyId) return "none";
  const linked = await client.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active", [current.partyId]);
  return linked.rows.length ? allPatients ? "all" : "own" : "none";
}

export function invoiceReadAllowed(session: SessionPayload, print = false) {
  const inherited = canViewMoney(session.role);
  return staffActionVisible(session, "finance.invoices.view", inherited)
    && (!print || staffActionVisible(session, "finance.invoices.print", inherited));
}

async function scopedInvoice(client: DbClient, current: SessionPayload, id: number, print: boolean, mode: "snapshot" | "nowait") {
  if (!invoiceReadAllowed(current, print)) refuseStaffAccess("forbidden");
  const {rows:[row]} = await client.query<{patient_id:number}>("SELECT patient_id FROM invoices WHERE id=$1", [id]);
  if (!row || !await staffFinancialPatientInScope(current, row.patient_id, client, mode)) return null;
  return getInvoice(id, client);
}

export function readEmployeeInvoice(session: SessionPayload, id: number, print = false) {
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await revalidateSessionInTransaction(session, client, "snapshot");
    if (!current) refuseStaffAccess("session-expired");
    return scopedInvoice(client, current, id, print, "snapshot");
  });
}

export function invoiceSummary({id, invoiceNumber, patientId, status, totalMinor, discountMinor, baseCurrency, createdAt}: Invoice) {
  return {id, invoiceNumber, patientId, status, totalMinor, discountMinor, baseCurrency, createdAt};
}

export function readEmployeeInvoiceList(session: SessionPayload, patientId: number) {
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await revalidateSessionInTransaction(session, client, "snapshot");
    if (!current) refuseStaffAccess("session-expired");
    if (!invoiceReadAllowed(current) || !await staffFinancialPatientInScope(current, patientId, client, "snapshot")) refuseStaffAccess("forbidden");
    return (await listPatientInvoices(patientId, client)).map(invoiceSummary);
  });
}

export function recordEmployeeInvoicePrint(session: SessionPayload, id: number) {
  return withTransaction(getPool(), async client => {
    const current = await revalidateSessionInTransaction(session, client);
    if (!current) refuseStaffAccess("session-expired");
    if (!await scopedInvoice(client, current, id, true, "nowait")) return null;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('invoice-print:' || $1::text))", [id]);
    const {rows:[prior]} = await client.query<{n:number}>("SELECT count(*)::int AS n FROM document_prints WHERE doc_type='invoice' AND doc_id=$1::text", [id]);
    await client.query("INSERT INTO document_prints(doc_type,doc_id,printed_by) VALUES ('invoice',$1::text,$2)",[id,current.username]);
    if (prior.n) await insertAuditRow(client, { action:"document.reprint", entity:"invoice", entityId:id, details:{الطبعة_رقم:prior.n+1},actor:current.username,actorRole:current.role });
    return prior.n;
  });
}

export function readEmployeeDayPayments(session: SessionPayload, requested: string | null) {
  const date = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : clinicDateString(new Date(),CLINIC_TIME_ZONE);
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await revalidateSessionInTransaction(session, client, "snapshot");
    if (!current) refuseStaffAccess("session-expired");
    const prior = current.role !== "reception" && canViewMoney(current.role);
    if (!staffActionVisible(current,"finance.payments.view",prior)) refuseStaffAccess("forbidden");
    const employee=await findUserByUsername(current.username,client,"snapshot");
    const scope=await shiftPaymentPatientScope(client,current,employee?.permissions?.canViewAllPatients===true);
    if (scope === "none") refuseStaffAccess("forbidden");
    const payments=await listScopedDayPayments(client,date, scope==="own" ? current.partyId! : null,scope==="today");
    return {date,payments};
  });
}
