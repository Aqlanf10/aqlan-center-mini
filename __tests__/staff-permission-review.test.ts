import { describe, expect, it } from "vitest";
import { parseDoctorPermissions } from "../lib/doctor-permissions";
import { ACCOUNTANT_FINANCE_ACCESS } from "../lib/finance-permissions";
import { reviewStaffPermissionChanges } from "../lib/staff-permission-review";

describe("review of explicit existing staff permissions", () => {
  it("distinguishes collection, own receipt printing and owner-only invoice cancellation", () => {
    const original = { ...parseDoctorPermissions(null, "reception"), canCollectPayments: true };
    const draft = { ...original, canCollectPayments: false, canPrintOwnReceipts: true, canCancelMistakenInvoices: true };
    expect(reviewStaffPermissionChanges("reception", original, draft, true).map(({ key, next }) => [key, next])).toEqual([
      ["canCollectPayments", false], ["canPrintOwnReceipts", true], ["canCancelMistakenInvoices", true],
    ]);
    expect(reviewStaffPermissionChanges("reception", original, draft, false).map(({ key }) => key)).toEqual([
      "canCollectPayments", "canPrintOwnReceipts",
    ]);
  });

  it("does not preview a cashier or accountant capability the server masks", () => {
    const original = parseDoctorPermissions(null, "accountant");
    const draft = { ...original, financeAccess: { ...ACCOUNTANT_FINANCE_ACCESS, collectPayments: true, viewReports: false } };
    expect(reviewStaffPermissionChanges("accountant", original, draft, true).map(({ key, next }) => [key, next])).toEqual([
      ["viewReports", false],
    ]);
  });

  it("keeps unchanged permissions and unlisted fields out of the summary", () => {
    const original = parseDoctorPermissions(null, "doctor");
    const draft = { ...original, canManageUsers: true, canViewAllPatients: true };
    expect(reviewStaffPermissionChanges("doctor", original, original, false)).toEqual([]);
    expect(reviewStaffPermissionChanges("doctor", original, draft, true).map(({ key }) => key)).toEqual(["canViewAllPatients"]);
  });
});
