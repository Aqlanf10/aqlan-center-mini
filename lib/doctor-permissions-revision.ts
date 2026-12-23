import { createHash } from "node:crypto";
import { classifyStaffPermissionEnvelope } from "./staff-permission-envelope";

export interface DoctorPermissionsAuthorityRow {
  readonly id: number;
  readonly role: string;
  readonly is_active: boolean;
  readonly party_id: number | null;
  readonly permissions: string | null;
}

export type DoctorPermissionsPrecondition = Pick<DoctorPermissionsAuthorityRow, "permissions" | "is_active" | "party_id">;

/** Same raw snapshot for the legacy form and any future narrow doctor editor. */
export function doctorPermissionRevision(row: DoctorPermissionsAuthorityRow): string | null {
  if (row.role !== "doctor" || !Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.is_active !== "boolean" ||
      (row.party_id !== null && (!Number.isSafeInteger(row.party_id) || row.party_id <= 0)) ||
      (row.permissions !== null && typeof row.permissions !== "string") ||
      classifyStaffPermissionEnvelope(row.permissions).kind !== "legacy") return null;
  return createHash("sha256").update(JSON.stringify([
    "doctor-permissions:v1", row.id, row.role, row.is_active, row.party_id, row.permissions,
  ])).digest("hex");
}

export const isDoctorPermissionRevision = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
