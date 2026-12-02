import type { SessionPayload } from "./auth";
import { findUserByUsername, getPool, insertAuditRow, listLapsedPatientsWith, listMissedAppointmentsWith,
  listOpenPastAppointmentsWith, markAppointmentFollowedUpWith, markPatientRecalledWith } from "./db";
import { canAccessPatient } from "./patient-access";
import { schedulingKeys as key } from "./staff-access-clinical-full";
import { StaffAccessError } from "./staff-access-error";
import { schedulingAllowed, schedulingIdentity, schedulingRead } from "./staff-scheduling";
import { withTransaction } from "./transactions";

export function readStaffRecall(session: SessionPayload, weeks: number) {
  return schedulingRead(session, key.recalls, async (client, current) => {
    const user = current.role === "doctor" ? await findUserByUsername(current.username, client, "snapshot") : null;
    const doctor = current.role === "doctor" && !user?.permissions?.canViewAllPatients ? current.partyId! : null;
    const openPast = await listOpenPastAppointmentsWith(client, doctor);
    const missed = await listMissedAppointmentsWith(client, doctor);
    const lapsed = await listLapsedPatientsWith(client, weeks, doctor);
    return { openPast, missed, lapsed, weeks, canRecord: schedulingAllowed(current, key.contact), canClosePast: schedulingAllowed(current, key.closePast) };
  });
}

export function recordStaffRecall(session: SessionPayload, kind: "missed" | "lapsed", id: number) {
  return withTransaction(getPool(), async client => {
    const { rows: [row] } = kind === "missed"
      ? await client.query<{ patient_id: number }>("SELECT patient_id FROM appointments WHERE id=$1 FOR UPDATE", [id])
      : await client.query<{ patient_id: number }>("SELECT id AS patient_id FROM patients WHERE id=$1 FOR UPDATE", [id]);
    const current = await schedulingIdentity(client, session, key.contact);
    if (!row || !await canAccessPatient(current, row.patient_id, undefined, client, "nowait")) {
      throw new StaffAccessError(404, "recall-not-found", "السجل غير موجود ضمن مرضاك.");
    }
    const done = kind === "missed" ? await markAppointmentFollowedUpWith(client, id) : await markPatientRecalledWith(client, id);
    if (!done) throw new StaffAccessError(409, "recall-conflict", "السجل غير موجود أو تغيّرت حالته.");
    await insertAuditRow(client, { action: "recall.contact", entity: kind === "missed" ? "appointment" : "patient", entityId: id,
      actor: current.username, actorRole: current.role, details: { النوع: kind === "missed" ? "موعد فائت" : "انقطاع" } });
    return { ok: true };
  });
}
