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
  work: (client: DbClient) => Promise<NextResponse>,
) {
  return withTransaction(getPool(), async client => {
    if (!await staffActionAllowed(session, key, clinicOperationsRole(session.role), client)) return waitingForbidden();
    if (entryId !== null) {
      const entry = await client.query<{ patient_id: number }>(
        "SELECT patient_id FROM waiting_list WHERE id = $1 FOR UPDATE", [entryId],
      );
      if (entry.rows[0]?.patient_id !== patientId) return NextResponse.json({ message: "الانتظار غير موجود." }, { status: 404 });
    }
    const patient = await client.query("SELECT id FROM patients WHERE id = $1 FOR SHARE", [patientId]);
    if (!patient.rows.length) return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404 });
    if (!await inStaffPatientScope(session, patientId, client)) return waitingForbidden();
    return work(client);
  });
}
