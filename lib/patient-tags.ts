import type { SessionPayload } from "./auth";
import { doctorOwnsPatient, findUserByUsername, type DbClient } from "./db";
import { inStaffPatientScope } from "./staff-clinic-authority";
import { patientTagAction } from "./staff-access-patient-tags";
import { staffActionAllowed } from "./staff-action-access";

/** A broad clinical read grant does not expand the clinician's editable caseload. */
export async function mayEditPatientTags(session: SessionPayload, id: number, client: DbClient) {
  const user = session.role === "doctor" ? await findUserByUsername(session.username, client) : null;
  const legacy = session.role === "admin" || session.role === "reception" || (!!user && user.permissions?.canEditPatient !== false);
  if (!await staffActionAllowed(session, patientTagAction, legacy, client)) return false;
  if (session.role === "doctor") {
    return !!user?.partyId && !!user.isActive && user.id === session.userId
      && doctorOwnsPatient(user.partyId, id, client, "nowait");
  }
  return inStaffPatientScope(session, id, client);
}
