import { describe, expect, it } from "vitest";
import { financeEditorView } from "../lib/finance-permissions-revision";
import { changedFinanceGrants, readStaffFinanceView, StaffFinanceEditor } from "../components/settings/staff-finance-editor";

const example = (role: "cashier" | "accountant") => ({ staff: { id: 17, ...financeEditorView({
  id: 17, role, is_active: true, permissions: JSON.stringify({ financeAccess: { viewPatientLedger: false } }),
})! } });

describe("finance editor view contract with the actual account projection", () => {
  it.each([["cashier", 4], ["accountant", 5]] as const)("accepts only the complete %s view and submits actual changes", (role, length) => {
    const { staff } = example(role);
    const verified = readStaffFinanceView({ staff }, 17, role);
    expect(verified).toEqual(staff);
    expect(Object.keys(verified!.grants)).toHaveLength(length);
    expect(changedFinanceGrants(verified!, verified!.grants)).toEqual({});
    expect(changedFinanceGrants(verified!, { ...verified!.grants, viewPatientLedger: true })).toEqual({ viewPatientLedger: true });
  });
  it("never accepts a partial, wider, ambiguous or mistyped response", () => {
    const { staff } = example("cashier");
    for (const partial of [
      { id: 19 }, { role: "accountant" }, { revision: "invalid" }, { grants: null }, { grants: [] },
      { grants: { ...staff.grants, viewReports: true } }, { grants: { ...staff.grants, createExpenses: null } },
      { grants: { ...staff.grants, operateShift: undefined } }, { grants: { viewPatientLedger: true } },
    ]) expect(readStaffFinanceView({ staff: { ...staff, ...partial } }, 17, "cashier")).toBeNull();
  });
  it("reports proven origins and never guesses them from matching defaults", () => {
    const { staff } = example("cashier");
    const verified = readStaffFinanceView({ staff }, 17, "cashier");
    expect(verified?.origins).toMatchObject({ operateShift: "inherited", viewPatientLedger: "explicit_deny" });
    expect(readStaffFinanceView({ staff: { ...staff, origins: undefined } }, 17, "cashier")?.origins).toBeUndefined();
    for (const origins of [null, { ...staff.origins, viewPatientLedger: "explicit_grant" }, { ...staff.origins, viewReports: "inherited" }]) {
      expect(readStaffFinanceView({ staff: { ...staff, origins } }, 17, "cashier")).toBeNull();
    }
  });
  it("never includes an out-of-role key in a change object", () => {
    const cash = readStaffFinanceView(example("cashier"), 17, "cashier")!;
    expect(changedFinanceGrants(cash, { ...cash.grants, viewReports: true })).toEqual({});
    const accountant = readStaffFinanceView(example("accountant"), 17, "accountant")!;
    expect(changedFinanceGrants(accountant, { ...accountant.grants, collectPayments: true })).toEqual({});
  });
  it("does not open a financial editor for nonfinancial roles or invalid staff ids", () => {
    expect(StaffFinanceEditor({ role: "admin", staffId: 17, displayName: "Test" })).toBeNull();
    for (const id of [NaN, -1, 0, 2 ** 31]) {
      expect(StaffFinanceEditor({ role: "cashier", staffId: id, displayName: "Test" })).toBeNull();
    }
  });
});
