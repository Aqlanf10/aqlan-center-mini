import { afterEach, expect, it, vi } from "vitest";
import { invalidLegacyAccessFields } from "../lib/staff-access-legacy-input";
import { staffOwnerBinding, verifiesStaffOwner } from "../lib/staff-access-owner";
import { createHash } from "node:crypto";

afterEach(() => vi.unstubAllEnvs());
it("keeps ordinary legacy fields while rejecting injected owner, grant, or canonical permission data", () => {
  for (const key of ["isOwner", "ownerUserId", "delegable", "staff_access", "overrides"]) {
    expect(invalidLegacyAccessFields({ [key]: true })).toBe(true);
    expect(invalidLegacyAccessFields({ permissions: { [key]: true } })).toBe(true);
  }
  expect(invalidLegacyAccessFields({ permissions: { grants: {} } })).toBe(true);
  expect(invalidLegacyAccessFields({ permissions: { canUseAiChat: true } })).toBe(false);
  expect(invalidLegacyAccessFields({ permissions: null })).toBe(false);
});
it("binds exact id, original username and creation microsecond, independent of role and display name", () => {
  const row = { id: 41, username: "existing-account", created_us: "1112223334445555", is_active: true };
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", "41");
  vi.stubEnv(
    "STAFF_VERIFIED_OWNER_ACCOUNT_KEY",
    createHash("sha256").update(`${row.id}:${row.username}:${row.created_us}`).digest("hex"),
  );
  const binding = staffOwnerBinding();
  expect(verifiesStaffOwner(row, binding)).toBe(true);
  for (const patch of [
    { id: 1 },
    { username: "EXISTING-ACCOUNT" },
    { is_active: false },
    { created_us: "1112223334445556" },
  ]) {
    expect(verifiesStaffOwner({ ...row, ...patch }, binding)).toBe(false);
  }
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", "41.0");
  expect(verifiesStaffOwner(row, staffOwnerBinding())).toBe(false);
});
