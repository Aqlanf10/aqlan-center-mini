import { revalidateSessionInTransaction } from "./session";
import { waitingRosterKeys, rosterVisible } from "./staff-waiting-roster-policy";
import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { getPool, type DbClient } from "./db";
import { clinicOperationsRole } from "./staff-access-ops";
import { staffActionAllowed } from "./staff-action-access";
import { inStaffPatientScope } from "./staff-clinic-authority";
import { withTransaction } from "./transactions";

export function waitingForbidden() {
  return NextResponse.json({ message: "لا تملك صلاحية هذه العملية في قائمة الانتظار." }, { status: 403 });
}

export function writePatientWaitingAction(
  session: SessionPayload, key: string, patientId: number, entryId: number | null,
  work: (client: DbClient, current:SessionPayload) => Promise<NextResponse>,
) {
  return withTransaction(getPool(), async client => {

    if (entryId !== null) {
      const entry = await client.query<{ patient_id: number }>(
        "SELECT patient_id FROM waiting_list WHERE id = $1 FOR UPDATE", [entryId],
      );
      if (entry.rows[0]?.patient_id !== patientId) return NextResponse.json({ message: "الانتظار غير موجود." }, { status: 404 });
    }
    const current = await revalidateSessionInTransaction(session,client);
    if (!current || !await staffActionAllowed(current,key,clinicOperationsRole(current.role),client)) return waitingForbidden();
    if (key === waitingRosterKeys.contact && !rosterVisible(current,key)) return waitingForbidden();
    const patient = await client.query("SELECT id FROM patients WHERE id = $1 FOR SHARE", [patientId]);
    if (!patient.rows.length) return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404 });
    if (!await inStaffPatientScope(current, patientId, client)) return waitingForbidden();
    return work(client,current);
  });
}

/** A named service/clinician must remain available when the entry is saved. */
export async function waitingAssignment(client:DbClient,current:SessionPayload,doctor:number|null|undefined,service:number|null|undefined) {
  const doctorId = current.role === "doctor" && doctor !== undefined ? doctor ?? current.partyId : doctor;
  if (current.role === "doctor" && (!current.partyId || (doctorId !== undefined && doctorId !== current.partyId))) return {response:waitingForbidden()};
  if (doctorId && !(await client.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active FOR SHARE NOWAIT",[doctorId])).rowCount)
    return {response:NextResponse.json({message:"الطبيب غير متاح."}, {status:400})};
  if (service && !(await client.query("SELECT id FROM appointment_services WHERE id=$1 FOR SHARE NOWAIT",[service])).rowCount)
    return {response:NextResponse.json({message:"الخدمة غير موجودة."}, {status:400})};
  return {doctorId};
}
