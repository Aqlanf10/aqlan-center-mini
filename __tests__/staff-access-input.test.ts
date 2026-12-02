import { afterEach, expect, it, vi } from "vitest";
import { invalidLegacyAccessFields } from "../lib/staff-access-legacy-input";
import { legacyPermissionRevision } from "../lib/staff-access-legacy-revision";
import { readStaffOwnerScope } from "../lib/owner-proof-runtime";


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
it("uses the independent proof service even when obsolete local owner identifiers are present", async () => {
  for (const name of ["OWNER_PROOF_REDEEMER_URL", "OWNER_PROOF_CLINIC", "OWNER_PROOF_ENVIRONMENT"]) vi.stubEnv(name, "");
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", "41");
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", "a".repeat(64));
  expect(await readStaffOwnerScope()).toMatchObject({ configured: false, id: 0, generation: null });
});
it("invalidates a legacy form when grants, role, active status or clinician link change", () => {
  const row = { id: 41, role: "reception", is_active: true, party_id: null, staff_access: null, permissions: null };
  for (const change of [{ role: "admin" }, { is_active: false }, { party_id: 3 }, { permissions: "{}" },
    { staff_access: { revision: 1, overrides: {}, delegable: [] } }]) {
    expect(legacyPermissionRevision({ ...row, ...change })).not.toBe(legacyPermissionRevision(row));
  }
});
