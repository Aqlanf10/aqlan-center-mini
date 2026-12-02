import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { CollectionScopeDenied } from "./reception-collection-scope";
import { staffActionAllowed } from "./staff-action-access";
import { staffFinancialPatientInScope } from "./staff-financial-patient";

export async function canCollectStaffPayment(session: SessionPayload & {canCollectPayments?: boolean}, patientId?: number, client?: DbClient) {
  const legacy = session.role === "admin" || (session.role === "reception" && session.canCollectPayments === true)
    || (session.role === "cashier" && session.financeAccess?.collectPayments === true);
  if (!await staffActionAllowed(session, "finance.payments.collect", legacy, client)) return false;
  return patientId === undefined || staffFinancialPatientInScope(session, patientId, client);
}

/** Authenticated HTTP receipts serialize permission edits, sign-out/role changes
 * and patient-scope decisions with their commit. Trusted internal writers keep
 * their original transaction and purpose checks. */
export async function assertStaffCollection(client: DbClient, session: SessionPayload,
  actor: { createdBy: string; actorRole?: string | null; patientId: number }) {
  const current = await revalidateSessionInTransaction(session, client);
  if (!current || current.username !== actor.createdBy || current.role !== actor.actorRole
    || !await canCollectStaffPayment(current, actor.patientId, client)) throw new CollectionScopeDenied();
}
