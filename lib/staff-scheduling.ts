import type { SessionPayload } from "./auth";
import { getPool, type DbClient } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { StaffAccessError, refuseStaffAccess } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { clinicalFullActions } from "./staff-access-clinical-full";
import { withTransaction } from "./transactions";
import { DEFAULT_DOCTOR_PERMISSIONS } from "./doctor-permissions";

export function schedulingAllowed(session: SessionPayload, key: string): boolean {
  if (key === "appointments.create" || key === "appointments.cancel") return staffActionVisible(session, key, ["admin", "doctor", "reception"].includes(session.role));
  const action = clinicalFullActions.find(entry => entry.key === key);
  if (!action || !action.eligibleRoles?.includes(session.role)) return false;
  return staffActionVisible(session, key, action.legacy(session.role, DEFAULT_DOCTOR_PERMISSIONS))
    && (action.dependencies ?? []).every(required => schedulingAllowed(session, required));
}

export async function schedulingIdentity(client: DbClient, admitted: SessionPayload, key: string, read = false) {
  const current = await revalidateSessionInTransaction(admitted, client, read ? "snapshot" : undefined);
  if (!current) refuseStaffAccess("session-expired");
  if (!schedulingAllowed(current, key)) refuseStaffAccess("forbidden");
  if (current.role === "doctor" && !current.partyId) refuseStaffAccess("forbidden");
  return current;
}

export function schedulingRead<T>(session: SessionPayload, key: string,
  read: (client: DbClient, current: SessionPayload) => Promise<T>) {
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return read(client, await schedulingIdentity(client, session, key, true));
  });
}

export function schedulingError(error: unknown, fallback: string) {
  return Response.json({ message: error instanceof StaffAccessError ? error.message : fallback }, {
    status: error instanceof StaffAccessError ? error.status : 500, headers: { "Cache-Control": "private, no-store" },
  });
}
