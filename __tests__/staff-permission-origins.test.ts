import { describe, expect, it } from "vitest";
import { financeEditorView } from "../lib/finance-permissions-revision";
import { applyReceptionGrantPatch, receptionPermissionsView } from "../lib/reception-permissions-revision";
import { applyStaffRoleGrantPatch, staffRolePermissionsView } from "../lib/staff-role-permissions-revision";

const row = (role: string, permissions: string | null) => ({ id: 22, role, permissions, is_active: true });
describe("owner editor displays persisted origin without changing effective rights", () => {
  it("distinguishes inherited and explicit settings even when all match the doctor defaults", () => {
    const input = row("doctor", '{"canViewPlans":true,"canViewAllPatients":false}');
    const view = staffRolePermissionsView(input)!;
    expect(view.grants.canViewPlans).toBe(true);
    expect(view.grants.canViewAllPatients).toBe(false);
    expect(view.grants.canEditPlans).toBe(true);
    expect(view.origins).toMatchObject({
      canViewPlans: "explicit_grant", canViewAllPatients: "explicit_deny", canEditPlans: "inherited",
    });
    expect(applyStaffRoleGrantPatch(input, view.revision, { canViewPlans: true })).toMatchObject({
      kind: "unchanged", view: { revision: view.revision, origins: view.origins },
    });
  });
  it("reads reception flags from exact raw storage and reports origin after change", () => {
    const input = row("reception", '{"canViewAppointments":true,"canCollectPayments":false}');
    const view = receptionPermissionsView(input)!;
    expect(view.grants).toMatchObject({ canViewAppointments: true, canCreateAppointments: true, canCollectPayments: false });
    expect(view.origins).toMatchObject({
      canViewAppointments: "explicit_grant", canCreateAppointments: "inherited", canCollectPayments: "explicit_deny",
    });
    expect(applyReceptionGrantPatch(input, view.revision, { canUseAiChat: true })).toMatchObject({
      kind: "changed", view: { origins: { canUseAiChat: "explicit_grant", canCollectPayments: "explicit_deny" } },
    });
  });
  it("uses only nested editable finance flags, never unrelated top-level aliases", () => {
    const view = financeEditorView(row("accountant", '{"viewReports":false,"financeAccess":{"viewPatientLedger":true,"viewSuppliers":false}}'))!;
    expect(view.grants).toMatchObject({ viewReports: true, viewPatientLedger: true, viewSuppliers: false });
    expect(view.origins).toMatchObject({
      viewReports: "inherited", viewPatientLedger: "explicit_grant", viewSuppliers: "explicit_deny",
    });
    expect(view.origins).not.toHaveProperty("collectPayments");
  });
});
