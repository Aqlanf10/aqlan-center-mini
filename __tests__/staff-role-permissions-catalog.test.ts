import { describe, expect, it } from "vitest";
import { RECEPTION_EDITOR_KEYS } from "../lib/reception-permissions-catalog";
import {
  ACTION_KIND_LABEL_AR,
  CLASSIC_TO_MINI_GAP_NOTES,
  OWNER_RESERVED_OPERATIONS,
  ROLE_PERMISSION_SPECS,
  STAFF_ROLE_MODULES,
  findMissingRolePrerequisites,
  permissionOriginState,
  rolePermissionDefaults,
  rolePermissionSpecMap,
  type ManagedStaffRole,
} from "../lib/staff-role-permissions-catalog";
import { STAFF_REVOCATION_KEYS_EXTENSION_SQL } from "../lib/staff-revocation-keys-extension-schema";
import { STAFF_REVOCATION_GOVERNANCE_KEYS_SQL, STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION } from "../lib/staff-revocation-governance-keys-schema";
import { readFileSync } from "node:fs";
import { checksumOf } from "../lib/migration-files";
import { CASHIER_FINANCE_ACCESS, ACCOUNTANT_FINANCE_ACCESS } from "../lib/finance-permissions";

const MANAGED_ROLES: ManagedStaffRole[] = ["doctor", "assistant", "cashier", "accountant", "admin"];

describe("unified 6-role Classic↔Mini permissions catalog", () => {
  it("maps every permission across all 6 roles to a valid module, actionKind, non-empty serverRoutes, and current revocation evidence allowlist", () => {
    const moduleIds = new Set(STAFF_ROLE_MODULES.map((m) => m.id));
    const allKeys = new Set<string>([
      ...RECEPTION_EDITOR_KEYS,
      ...Object.keys(CASHIER_FINANCE_ACCESS),
      ...Object.keys(ACCOUNTANT_FINANCE_ACCESS),
    ]);

    for (const role of MANAGED_ROLES) {
      const specs = ROLE_PERMISSION_SPECS[role];
      expect(specs.length).toBeGreaterThan(0);
      const map = rolePermissionSpecMap(role);
      const seen = new Set<string>();
      for (const spec of specs) {
        expect(seen.has(spec.key)).toBe(false);
        seen.add(spec.key);
        allKeys.add(spec.key);
        expect(moduleIds.has(spec.moduleId)).toBe(true);
        expect(ACTION_KIND_LABEL_AR[spec.actionKind]).toBeTruthy();
        expect(spec.serverRoutes.length).toBeGreaterThan(0);
        for (const req of spec.prerequisites ?? []) {
          expect(map[req]).toBeDefined();
        }
      }
    }

    // Every delegable key across all six roles MUST be present in the current 0174 CHECK.
    for (const key of allKeys) {
      expect(STAFF_REVOCATION_GOVERNANCE_KEYS_SQL, `Key ${key} missing from current 0174 revocation evidence CHECK`).toContain(`'${key}'`);
    }
  });

  it("keeps 0170 frozen and adds exactly the reviewed governance allowlist keys with identical SQL/runtime checksum", () => {
    const migration = readFileSync(new URL("../migrations/0174_staff_revocation_evidence_governance_keys.sql", import.meta.url), "utf8");
    expect(migration).toBe(STAFF_REVOCATION_GOVERNANCE_KEYS_SQL);
    expect(STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION.checksum).toBe(checksumOf(migration));
    const keys = (sql: string) => [...sql.matchAll(/'([A-Za-z]+)'/g)].map(match => match[1]);
    const previous = keys(STAFF_REVOCATION_KEYS_EXTENSION_SQL);
    const current = keys(migration);
    const expected = new Set<string>([
      ...previous, ...RECEPTION_EDITOR_KEYS,
      ...Object.keys(CASHIER_FINANCE_ACCESS), ...Object.keys(ACCOUNTANT_FINANCE_ACCESS),
      ...MANAGED_ROLES.flatMap(role => ROLE_PERMISSION_SPECS[role].map(spec => spec.key)),
    ]);
    expect(previous).toHaveLength(79);
    expect(current).toHaveLength(95);
    expect(new Set(current)).toEqual(expected);
    expect(migration).toContain("cardinality(revoked) BETWEEN 1 AND 120 AND array_position(revoked, NULL) IS NULL");
    expect(readFileSync(new URL("../migrations/0170_staff_revocation_evidence_keys.sql", import.meta.url), "utf8")).toBe(STAFF_REVOCATION_KEYS_EXTENSION_SQL);
  });

  it("computes explicit origin state badges (inherited / explicit_grant / explicit_deny) accurately", () => {
    expect(permissionOriginState(true, true)).toBe("inherited");
    expect(permissionOriginState(false, false)).toBe("inherited");
    expect(permissionOriginState(true, false)).toBe("explicit_grant");
    expect(permissionOriginState(false, true)).toBe("explicit_deny");
  });

  it("keeps zero-drift role defaults and catches missing prerequisites explicitly", () => {
    expect(rolePermissionDefaults("doctor").canViewAllPatients).toBe(false);
    expect(rolePermissionDefaults("doctor").canViewPlans).toBe(true);
    expect(rolePermissionDefaults("admin").canViewAudit).toBe(true);
    expect(rolePermissionDefaults("assistant").canViewClinicalRecord).toBe(true);
    expect(rolePermissionDefaults("cashier").canPrintOwnReceipts).toBe(true);
    expect(rolePermissionDefaults("accountant").canPrintAllReceipts).toBe(true);

    expect(
      findMissingRolePrerequisites("doctor", { ...rolePermissionDefaults("doctor"), canViewPlans: false }).map(
        (i) => i.key,
      ),
    ).toEqual(["canEditPlans"]);
    expect(
      findMissingRolePrerequisites("assistant", {
        ...rolePermissionDefaults("assistant"),
        canViewClinicalRecord: false,
      }).map((i) => i.key),
    ).toEqual(["canDocumentClinicalVisit"]);
    expect(
      findMissingRolePrerequisites("admin", { ...rolePermissionDefaults("admin"), canViewInventory: false }).map(
        (i) => i.key,
      ),
    ).toEqual(["canManageInventory", "canRecordInventoryMovements", "canViewInventoryValue", "canApproveProcurement"]);
  });

  it("exposes owner-reserved operations and Classic↔Mini gaps outside toggles", () => {
    expect(OWNER_RESERVED_OPERATIONS.length).toBeGreaterThanOrEqual(4);
    expect(CLASSIC_TO_MINI_GAP_NOTES.map((g) => g.classicKey)).toContain("patients.edit (phone)");
    expect(CLASSIC_TO_MINI_GAP_NOTES.map((g) => g.classicKey)).toContain("clinical.xrays.view");
    expect(CLASSIC_TO_MINI_GAP_NOTES.map((g) => g.classicKey)).toContain("finance.insurance.*");
  });
});
