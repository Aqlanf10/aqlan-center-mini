import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { staffActionAllowed } from "./staff-action-access";

export function clinicDenied() {
  return NextResponse.json({ message: "لا تملك صلاحية هذه العملية." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
}

/** Resolve the subject separately from the action. Only the selected feature can
 * use the clinic scope of finance staff, and only after an explicit grant. */
export async function inStaffPatientScope(session: SessionPayload, id: number, client?: DbClient) {
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) return false;
  if (session.role === "cashier" || session.role === "accountant") return true;
  return client ? canAccessPatient(session, id, undefined, client) : canAccessPatient(session, id);
}

export async function clinicActionForPatient(
  session: SessionPayload, patientId: number, key: string, legacy: boolean, client?: DbClient,
) {
  return await staffActionAllowed(session, key, legacy, client) && await inStaffPatientScope(session, patientId, client);
}

export class ClinicActionDenied extends Error {}

export async function documentAllowed(
  session: SessionPayload, patientId: number, action: "view" | "upload", client?: DbClient,
) {
  const legacy = session.role === "admin" || (session.role === "reception" && action === "upload")
    || (session.role === "doctor" && await canAccessPatient(session, patientId,
      action === "view" ? "canViewXrays" : "canUploadXrays", client));
  return clinicActionForPatient(session, patientId, "clinical.documents." + action, legacy, client);
}

/** Existing clinical authors may attach consent, notes or case references. A new
 * upload grant supplies only the external intake fields and receipt. */
export async function canAuthorClinicalDocument(session: SessionPayload, patientId: number, client?: DbClient) {
  const priorAuthor = session.role === "admin" || (session.role === "doctor" && await canAccessPatient(session, patientId, "canUploadXrays", client));
  return priorAuthor && await documentAllowed(session, patientId, "view", client);
}
