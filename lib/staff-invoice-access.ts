import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { staffActionAllowed } from "./staff-action-access";
import { staffFinancialPatientInScope } from "./staff-financial-patient";

export function legacyInvoiceIssuer(role?: string) {
  return role === "admin" || role === "reception";
}

export async function canIssueStaffInvoice(session: SessionPayload, patientId?: number, client?: DbClient) {
  if (!await staffActionAllowed(session, "finance.invoices.create", legacyInvoiceIssuer(session.role), client)) return false;
  return patientId === undefined || staffFinancialPatientInScope(session, patientId, client);
}

/** A standalone invoice grant cannot authorize starting a treatment plan or
 * attributing a service to another clinician. The full workflow keeps its established role boundary. */
export function standaloneStaffInvoice(body: Record<string, unknown>) {
  if (Object.keys(body).some(key => !["patientId", "currency", "idempotencyKey", "items"].includes(key))) return false;
  return Array.isArray(body.items) && body.items.every(line => line && typeof line === "object" && !Array.isArray(line)
    && typeof line.priceReason === "string" && line.priceReason.trim().length >= 3
    && Object.keys(line).every(key => ["description", "price", "priceReason", "quantity"].includes(key)));
}
