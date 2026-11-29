import type { SessionPayload } from "./auth";
import { findUserByUsername, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { readStaffActionOverride } from "./staff-access-store";
import { refuseStaffAccess } from "./staff-access-error";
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
    if (expectedFileNumber || !usualIntakeRole(session.role)) {
      const { rows } = await client.query("SELECT id FROM patients WHERE id=$1 AND ($2::text IS NULL OR patient_number=$2) FOR SHARE", [
        patientId,
        expectedFileNumber ?? null,
      ]);
      if (!rows.length) refuseStaffAccess("forbidden");
    }
    if (
      session.role === "doctor" &&
      (await findUserByUsername(session.username, client))?.partyId !== bookedClinicianId
    )
      refuseStaffAccess("forbidden");
    // Cashier/accountant hold no clinical file permission. An explicit booking grant on this one patient ID returns a narrow receipt.
    if (
      (session.role === "assistant" || session.role === "doctor") &&
      !(await canAccessPatient(session, patientId, undefined, client))
    ) {
      refuseStaffAccess("forbidden");
    }
  };
}

export function intakeVisible(session: SessionPayload, key: IntakeAction, inherited: boolean) {
  return staffActionVisible(session, key, inherited);
}
