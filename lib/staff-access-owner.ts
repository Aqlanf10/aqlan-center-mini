import { createHash } from "node:crypto";

export interface StaffAccountBindingRow {
  id: number;
  username: string;
  is_active: boolean;
  created_us: string;
}

/** Provisioned outside the application using an independently verified, existing account. */
export function staffOwnerBinding() {
  const rawId = process.env.STAFF_VERIFIED_OWNER_USER_ID;
  const fingerprint = process.env.STAFF_VERIFIED_OWNER_ACCOUNT_KEY;
  const id = rawId && /^[1-9]\d{0,9}$/.test(rawId) ? Number(rawId) : 0;
  return {
    configured: rawId !== undefined || fingerprint !== undefined,
    id: id <= 2147483647 ? id : 0,
    fingerprint: fingerprint && /^[a-f0-9]{64}$/.test(fingerprint) ? fingerprint : null,
  };
}

export function verifiesStaffOwner(
  row: StaffAccountBindingRow | undefined,
  binding: ReturnType<typeof staffOwnerBinding>,
): boolean {
  if (!row || !row.is_active || row.id !== binding.id || !binding.fingerprint) return false;
  const value = `${row.id}:${row.username}:${row.created_us}`;
  return createHash("sha256").update(value).digest("hex") === binding.fingerprint;
}
