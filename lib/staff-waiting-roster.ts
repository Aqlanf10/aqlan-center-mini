import type { SessionPayload } from "./auth";
import { findUserByUsername, getPool, getSettingsInTransaction, listWaitingContactEventsFor, listWaitingEntries } from "./db";
import { capacityFromSettings } from "./capacity-context";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess, StaffAccessError } from "./staff-access-error";
import { withTransaction } from "./transactions";
import { OPEN_STATUSES, type ContactEvent } from "./waiting-list";
import { clinicToday, markStale, rankFreedSlot, resolveFreedSlotFrom, type FreedSlotRequest, type SlotAppointment } from "./waiting-list-match";
import { rosterVisible, waitingRosterKeys } from "./staff-waiting-roster-policy";

export async function readWaitingRoster(session:SessionPayload, input:{entryId?:number; includeResolved?:boolean; withHistory?:boolean; slot?:FreedSlotRequest}) {
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await revalidateSessionInTransaction(session,client,"snapshot");
    if (!current) refuseStaffAccess("session-expired");
    if (!rosterVisible(current,waitingRosterKeys.view)) refuseStaffAccess("forbidden");
    const clinician = current.role === "doctor" ? await findUserByUsername(current.username,client,"snapshot") : null;
    if (current.role === "doctor" && !clinician?.partyId) refuseStaffAccess("forbidden");
    const clinicianId = clinician?.permissions?.canViewAllPatients ? null : clinician?.partyId ?? null;
    const records = await listWaitingEntries({includeResolved:input.includeResolved || !!input.entryId, clinicianId, entryId:input.entryId},client);
    if (input.entryId && !records.length) throw new StaffAccessError(404,"missing-waiting-entry","الانتظار غير موجود.");
    const settings = await getSettingsInTransaction(client);
    const today = clinicToday();
    const entries = markStale(records,today,Number(settings["scheduling.waiting_list_hold_days"]));
    const events = input.withHistory || input.slot ? await listWaitingContactEventsFor(entries.map(row=>row.id),client) : new Map<number,ContactEvent[]>();
    const history:Record<number,ContactEvent[]> = input.withHistory ? Object.fromEntries(events) : {};
    if (!input.slot) return {entries,history,match:null};

    const slotClinician = clinician?.permissions?.canViewAllAppointments ? null : clinician?.partyId ?? null;
    const slotFields = `SELECT scheduled_date::text AS "scheduledDate", scheduled_time::text AS "scheduledTime",
      service_id AS "serviceId", doctor_id AS "doctorId", duration_minutes AS "durationMinutes" FROM appointments`;
    const slot = await resolveFreedSlotFrom(input.slot,{
      appointment: async id=>(await client.query<SlotAppointment>(slotFields+" WHERE id=$1 AND ($2::int IS NULL OR doctor_id=$2)",[id,slotClinician])).rows[0] ?? null,
      day:async date=>(await client.query<SlotAppointment>(slotFields+" WHERE scheduled_date=$1 AND ($2::int IS NULL OR doctor_id=$2) ORDER BY scheduled_time,id",[date,slotClinician])).rows,
    });
    const open=entries.filter(row=>OPEN_STATUSES.includes(row.status));
    return {entries,history,match:slot ? rankFreedSlot(slot,open,capacityFromSettings(settings).shifts,today,row=>events.get(row.id) ?? []) : null};
  });
}
