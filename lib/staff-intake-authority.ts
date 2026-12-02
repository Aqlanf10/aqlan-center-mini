import type { SessionPayload } from "./auth";
import { findUserByUsername, patientHasVisitToday, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { readStaffActionOverride } from "./staff-access-store";
import { refuseStaffAccess, StaffAccessError } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";

export type IntakeAction = "patients.create" | "appointments.create";
export type IntakeGuard = (client: DbClient) => Promise<void>;
export const usualIntakeRole = (role: string) => ["admin", "reception", "doctor"].includes(role);

/** Secondary workflows keep their own admission rules. A personal denial also blocks a resulting insert there. */
export async function requireIntakeWrite(
  session: SessionPayload,
  action: IntakeAction,
  client: DbClient,
  inherited: boolean,
) {
  const override = await readStaffActionOverride(session, action, client);
  if (!(override ?? inherited)) refuseStaffAccess("forbidden");
}

export function intakeGuard(session: SessionPayload, action: IntakeAction, implicit = false): IntakeGuard {
  return async (client) => {
    let inherited = implicit || usualIntakeRole(session.role);
    if (!implicit && action === "patients.create" && session.role === "doctor") {
      const user = await findUserByUsername(session.username, client);
      inherited = !!user && user.permissions?.canAddPatient !== false;
    }
    await requireIntakeWrite(session, action, client, inherited);
  };
}

export function primaryBookingGuard(
  session: SessionPayload,
  patientId: number,
  bookedClinicianId: number | null,
  expectedFileNumber?: string,
): IntakeGuard {
  return async (client) => {
    await requireIntakeWrite(session, "appointments.create", client, usualIntakeRole(session.role));
    try {
      // Composed clinical writers can start from the visit, plan or patient. These new scope witnesses never wait in reverse lock order.
      if (expectedFileNumber || !usualIntakeRole(session.role)) {
        const { rows } = await client.query(
          "SELECT id FROM patients WHERE id=$1 AND ($2::text IS NULL OR patient_number=$2) FOR SHARE NOWAIT",
          [patientId, expectedFileNumber ?? null],
        );
        if (!rows.length) refuseStaffAccess("forbidden");
      }
      if (session.role === "assistant" && !(await patientHasVisitToday(patientId, client, "nowait")))
        refuseStaffAccess("forbidden");
      if (session.role === "doctor") {
        if ((await findUserByUsername(session.username, client))?.partyId !== bookedClinicianId)
          refuseStaffAccess("forbidden");
        // The released doctor form may book a known patient ID for the first time, assigning the doctor's own party.
        if (expectedFileNumber && !(await canAccessPatient(session, patientId, undefined, client, "nowait")))
          refuseStaffAccess("forbidden");
      }
    } catch (error) {
      if ((error as { code?: string }).code === "55P03")
        throw new StaffAccessError(409, "intake-busy", "ملف المريض قيد التعديل. أعد المحاولة.");
      throw error;
    }
    if (session.expiresAt <= Date.now()) refuseStaffAccess("session-expired");
  };
}

export function intakeVisible(session: SessionPayload, key: IntakeAction, inherited: boolean) {
  return staffActionVisible(session, key, inherited);
}
