import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { canAccessPatient } from "./patient-access";

/** Access to a financial record never substitutes for clinical ownership. */
export async function staffFinancialPatientInScope(session: SessionPayload, id: number, client?: DbClient, lock?: "nowait" | "snapshot") {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (session.role === "cashier" || session.role === "accountant") return true;
  return canAccessPatient(session, id, undefined, client, lock);
}
