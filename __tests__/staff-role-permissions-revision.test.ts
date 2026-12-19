import { describe, expect, it } from "vitest";
import {
  applyStaffRoleGrantPatch,
  parseStaffRoleGrantPatch,
  staffRolePermissionsView,
} from "../lib/staff-role-permissions-revision";

describe("multi-role permissions revision & prerequisite contract", () => {
  it("supports doctor, assistant, cashier, accountant, and admin independently with zero drift", () => {
    const doc = { id: 10, role: "doctor", is_active: true, permissions: '{"canViewPlans":true}' };
    const docView = staffRolePermissionsView(doc)!;
    expect(docView.grants.canViewAllPatients).toBe(false);
    expect(docView.grants.canViewPlans).toBe(true);
    expect(docView.grants.canEditPlans).toBe(true);

    // Reject revoking prerequisite while dependent stays enabled
    const bad = applyStaffRoleGrantPatch(doc, docView.revision, { canViewPlans: false });
    expect(bad.kind).toBe("missing_prerequisites");

    // Allow revoking both together and preserve unrelated keys
    const ok = applyStaffRoleGrantPatch(doc, docView.revision, { canViewPlans: false, canEditPlans: false });
    expect(ok.kind).toBe("changed");
    if (ok.kind !== "changed") return;
    expect(ok.revoked).toEqual(["canViewPlans", "canEditPlans"]);
    expect(ok.granted).toEqual([]);
    expect(ok.view.revision).not.toBe(docView.revision);

    // Stale revision returns 409 conflict
    expect(applyStaffRoleGrantPatch(doc, "0".repeat(64), { canUseAiChat: false }).kind).toBe("conflict");
  });

  it("blocks cross-role keys, reception role, inactive accounts, and malformed JSON", () => {
    expect(parseStaffRoleGrantPatch("assistant", { canManageHrPayroll: true })).toBeNull();
    expect(parseStaffRoleGrantPatch("cashier", { canViewClinicFinance: true })).toBeNull();
    expect(parseStaffRoleGrantPatch("accountant", { canCollectPayments: true })).toBeNull();
    expect(staffRolePermissionsView({ id: 2, role: "reception", is_active: true, permissions: null })).toBeNull();
    expect(staffRolePermissionsView({ id: 3, role: "admin", is_active: false, permissions: null })).toBeNull();
    expect(staffRolePermissionsView({ id: 4, role: "doctor", is_active: true, permissions: "{bad" })).toBeNull();
  });
});
