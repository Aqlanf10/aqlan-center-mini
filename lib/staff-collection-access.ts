import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { staffActionAllowed } from "./staff-action-access";
import { staffFinancialPatientInScope } from "./staff-financial-patient";

export async function canCollectStaffPayment(session: SessionPayload & {canCollectPayments?: boolean}, patientId?: number, client?: DbClient) {
  const legacy = session.role === "admin" || (session.role === "reception" && session.canCollectPayments === true)
    || (session.role === "cashier" && session.financeAccess?.collectPayments === true);
  if (!await staffActionAllowed(session, "finance.payments.collect", legacy, client)) return false;
  return patientId === undefined || staffFinancialPatientInScope(session, patientId, client);
}
