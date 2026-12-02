import type { SessionPayload } from "./auth";
import { arriveAppointment, type DbClient } from "./db";
import { ClinicActionDenied, clinicActionForPatient } from "./staff-clinic-authority";

export const legacyClinicDesk = (role: string) => ["admin", "doctor", "reception"].includes(role);

/** The base operation creates or attaches the visit exactly once. The subject of
 * the action comes from the updated appointment, inside the same transaction. */
export async function admitBookedAppointment(session: SessionPayload, appointmentId: number, expectedPatient?: number) {
  return arriveAppointment(appointmentId, { actor: session.username, actorRole: session.role },
    async (client: DbClient, patientId: number) => {
      if ((expectedPatient !== undefined && expectedPatient !== patientId)
        || !await clinicActionForPatient(session, patientId, "appointments.arrive", legacyClinicDesk(session.role), client)) {
        throw new ClinicActionDenied();
      }
    }, expectedPatient);
}
