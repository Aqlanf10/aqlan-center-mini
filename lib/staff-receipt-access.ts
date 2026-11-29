import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { staffActionAllowed } from "./staff-action-access";
import { staffFinancialPatientInScope } from "./staff-financial-patient";

type ReceiptSession = SessionPayload & { canPrintOwnReceipts?: boolean };

export async function staffReceiptPermission(session: ReceiptSession, own: boolean, client?: DbClient) {
  const key = own ? "finance.receipts.print-own" : "finance.receipts.print-others";
  const legacy = ["admin", "cashier", "accountant"].includes(session.role)
    || (own && session.role === "reception" && session.canPrintOwnReceipts === true);
  return staffActionAllowed(session, key, legacy, client);
}

/** The receipt's immutable issuer and patient come from payments, never the caller. */
export async function canReadStaffReceipt(session: ReceiptSession, receipt: { createdBy: string | null; patientId: number }, client?: DbClient) {
  return await staffReceiptPermission(session, receipt.createdBy === session.username, client)
    && staffFinancialPatientInScope(session, receipt.patientId, client);
}
