import { describe, expect, it } from "vitest";
import { applyReceptionGrantPatch, parseReceptionGrantPatch, receptionPermissionsView } from "../lib/reception-permissions-revision";

const row = { id: 2, role: "reception", is_active: true, permissions: '{"canCollectPayments":true,"canPrintOwnReceipts":false,"canUseAiChat":false}' };

describe("reception grant revision contract", () => {
  it("allows checked changes independently and preserves unrelated settings exactly", () => {
    const view = receptionPermissionsView(row)!;
    const result = applyReceptionGrantPatch(row, view.revision, { canPrintOwnReceipts: true });
    expect(result.kind).toBe("changed");
    if (result.kind !== "changed") return;
    expect(JSON.parse(result.saved)).toEqual({ canCollectPayments: true, canPrintOwnReceipts: true, canUseAiChat: false });
    expect(result.modified).toEqual(["canPrintOwnReceipts"]);
    expect(result.view.grants.canCollectPayments).toBe(true);
    expect(result.view.revision).not.toBe(view.revision);
  });
  it("will not overwrite a more recent save or write a no-op", () => {
    const view = receptionPermissionsView(row)!;
    expect(applyReceptionGrantPatch(row, view.revision, { canCollectPayments: true }).kind).toBe("unchanged");
    expect(applyReceptionGrantPatch({ ...row, permissions: "{}" }, view.revision, { canPrintOwnReceipts: true }).kind).toBe("conflict");
  });
  it("allows only the currently backed permissions and an active reception account", () => {
    expect(parseReceptionGrantPatch({ canCollectPayments: "true" })).toBeNull();
    expect(parseReceptionGrantPatch({ canViewClinicFinance: true })).toBeNull();
    expect(receptionPermissionsView({ ...row, is_active: false })).toBeNull();
    expect(receptionPermissionsView({ ...row, role: "admin" })).toBeNull();
    expect(receptionPermissionsView({ ...row, permissions: "{broken" })).toBeNull();
  });

  it("exposes all 37 server-backed keys with operational vs administrative defaults and refuses missing prerequisites without auto-granting", () => {
    const viewNull = receptionPermissionsView({ id: 5, role: "reception", is_active: true, permissions: null })!;
    expect(Object.keys(viewNull.grants)).toHaveLength(37);
    // Operational front-desk defaults stay true; opt-in & administrative keys default to false
    expect(viewNull.grants.canViewPatients).toBe(true);
    expect(viewNull.grants.canCreateAppointments).toBe(true);
    expect(viewNull.grants.canViewLabOrders).toBe(true);
    expect(viewNull.grants.canOperateShift).toBe(true);
    expect(viewNull.grants.canViewOperationalReports).toBe(true);
    expect(viewNull.grants.canViewInventory).toBe(false);
    expect(viewNull.grants.canManageInventory).toBe(false);
    expect(viewNull.grants.canRecordInventoryMovements).toBe(false);
    expect(viewNull.grants.canViewHrDirectory).toBe(false);
    expect(viewNull.grants.canManageHrAttendance).toBe(false);
    expect(viewNull.grants.canViewSettings).toBe(false);
    expect(viewNull.grants.canEditPatient).toBe(false);
    expect(viewNull.grants.canEditPatientName).toBe(false);
    expect(viewNull.grants.canCollectPayments).toBe(false);
    expect(viewNull.grants.canPrintOwnReceipts).toBe(false);
    expect(viewNull.grants.canCancelMistakenInvoices).toBe(false);
    expect(viewNull.grants.canOverrideCapacity).toBe(false);
    expect(viewNull.grants.canUseAiChat).toBe(false);

    // Granting canManageInventory without its canViewInventory prerequisite is rejected explicitly
    const missingInvDep = applyReceptionGrantPatch(row, receptionPermissionsView(row)!.revision, {
      canManageInventory: true,
    });
    expect(missingInvDep.kind).toBe("missing_prerequisites");
    if (missingInvDep.kind === "missing_prerequisites") {
      expect(missingInvDep.missingPrerequisites.some((item) => item.key === "canManageInventory")).toBe(true);
    }

    // Granting both canViewInventory and canManageInventory succeeds cleanly
    const validInvGrant = applyReceptionGrantPatch(row, receptionPermissionsView(row)!.revision, {
      canViewInventory: true,
      canManageInventory: true,
    });
    expect(validInvGrant.kind).toBe("changed");
    if (validInvGrant.kind === "changed") {
      expect(validInvGrant.granted).toEqual(["canViewInventory", "canManageInventory"]);
      expect(validInvGrant.revoked).toEqual([]);
    }

    // Revoking canViewInvoices while canCreateInvoices remains true is rejected explicitly
    const depCheck = applyReceptionGrantPatch(row, receptionPermissionsView(row)!.revision, { canViewInvoices: false });
    expect(depCheck.kind).toBe("missing_prerequisites");
    if (depCheck.kind === "missing_prerequisites") {
      expect(depCheck.missingPrerequisites.some((item) => item.key === "canCreateInvoices")).toBe(true);
    }

    // Revoking both prerequisite and dependent succeeds with revoked array
    const validRevoke = applyReceptionGrantPatch(row, receptionPermissionsView(row)!.revision, {
      canViewInvoices: false,
      canCreateInvoices: false,
    });
    expect(validRevoke.kind).toBe("changed");
    if (validRevoke.kind === "changed") {
      expect(validRevoke.revoked).toEqual(["canViewInvoices", "canCreateInvoices"]);
      expect(validRevoke.granted).toEqual([]);
    }
  });
});
