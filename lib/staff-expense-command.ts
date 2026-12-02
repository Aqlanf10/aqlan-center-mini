import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { refuseStaffAccess } from "./staff-access-error";
import { revalidateSessionInTransaction } from "./session";
import { expensePermitted } from "./staff-expense-policy";

export function expenseCommandGuard(
  session: SessionPayload, operation: "create" | "void" | "print", options: { supplierBalance?: boolean; attachment?: boolean } = {},
) {
  return async (client: DbClient) => {
    const current = await revalidateSessionInTransaction(session, client);
    if (!current) refuseStaffAccess("session-expired");
    if (!expensePermitted(current, operation)) refuseStaffAccess("forbidden");
    if (options.attachment && !expensePermitted(current,"view")) refuseStaffAccess("forbidden");
    if (options.supplierBalance && current.staffAccessOverrides?.["finance.expenses.create"] === true
      && current.role !== "admin" && current.staffAccessOverrides?.["finance.payables.view"] !== true) refuseStaffAccess("forbidden");
  };
}

export async function recordStaffVoucherPrint(session: SessionPayload, id: number) {
  const { getPool, insertAuditRow } = await import("./db");
  const { withTransaction } = await import("./transactions");
  return withTransaction(getPool(), async client => {
    await expenseCommandGuard(session, "print")(client);
    if (!(await client.query("SELECT id FROM expenses WHERE id=$1", [id])).rowCount) return null;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('voucher-print:' || $1::text))", [id]);
    const { rows:[prior] } = await client.query<{n:number}>(
      "SELECT count(*)::int AS n FROM document_prints WHERE doc_type='voucher' AND doc_id=$1::text", [id]);
    await client.query("INSERT INTO document_prints(doc_type,doc_id,printed_by) VALUES ('voucher',$1::text,$2)", [id,session.username]);
    if (prior.n) await insertAuditRow(client,{action:"document.reprint", entity:"voucher",entityId:id, actor:session.username,
      actorRole:session.role, details:{الطبعة_رقم:prior.n+1}});
    return prior.n;
  });
}
