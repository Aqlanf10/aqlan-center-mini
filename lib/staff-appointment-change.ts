import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { inStaffPatientScope } from "./staff-clinic-authority";
import { staffActionAllowed } from "./staff-action-access";
import { StaffAccessError, refuseStaffAccess } from "./staff-access-error";
import { usualIntakeRole } from "./staff-intake-authority";

export type AppointmentChange = "appointments.cancel" | "appointments.reschedule" | "appointments.reminders.record" | "appointments.past.close" | "appointments.delete";
export type AppointmentSlotEvidence = { patientNumber: string; fromDate: string; fromTime: string };

export function appointmentChangeGuard(session: SessionPayload, id: number, key: AppointmentChange, source?: AppointmentSlotEvidence) {
  return async (client: DbClient, expectedPatient?: number) => {
    // Pin the exact appointment on both retries and after the capacity day locks.
    await client.query("SELECT id FROM appointments WHERE id=$1 FOR UPDATE", [id]);
    const { rows: [row] } = await client.query<{
      patient_id: number; patient_number: string; booked_date: string; booked_time: string; status: string;
      paired: boolean;
    }>(`SELECT a.patient_id, p.patient_number, a.status, a.scheduled_date::text AS booked_date,
          to_char(a.scheduled_time, 'HH24:MI') AS booked_time,
          (a.planned_visit_id IS NOT NULL OR a.referral_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM planned_visits pv WHERE pv.appointment_id=a.id)
            OR EXISTS (SELECT 1 FROM visits v WHERE v.appointment_id=a.id)) AS paired
          FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE a.id=$1 FOR SHARE OF p NOWAIT`, [id]);
    const inherited = key === "appointments.delete" ? session.role === "admin" : usualIntakeRole(session.role);
    if (!await staffActionAllowed(session, key, inherited, client)
      || (key === "appointments.delete" && !await staffActionAllowed(session, "appointments.cancel", usualIntakeRole(session.role), client))) refuseStaffAccess("forbidden");
    if (!row || (expectedPatient !== undefined && row.patient_id !== expectedPatient)
      || (source && (row.paired || row.patient_number !== source.patientNumber))
      || !await inStaffPatientScope(session, row.patient_id, client)) {
      throw new StaffAccessError(404, "appointment-unavailable", "الموعد غير متاح.");
    }
    if (source && (row.status !== "booked" || row.booked_date !== source.fromDate || row.booked_time !== source.fromTime)) {
      throw new StaffAccessError(409, "stale-slot", "تغيّر الموعد. راجع وقته وحالته قبل إعادة المحاولة.");
    }
    if (session.expiresAt <= Date.now()) refuseStaffAccess("session-expired");
  };
}
