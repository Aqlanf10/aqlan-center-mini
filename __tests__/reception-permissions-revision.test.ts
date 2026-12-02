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
});
