import { createHash } from "node:crypto";

/** Generated from locked storage on PATCH and the same raw values in the account directory. */
export function legacyPermissionRevision(row: {
  id: number; role: string; is_active: boolean; party_id: number | null; permissions: string | null; staff_access: unknown;
}) {
  return createHash("sha256").update(JSON.stringify([
    1, row.id, row.role, row.is_active, row.party_id, row.permissions, row.staff_access,
  ])).digest("hex");
}
