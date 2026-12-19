import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  findUser: vi.fn(),
  owner: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ findUserByUsername: s.findUser }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: s.owner }));

import { hasLiveStaffRolePermission } from "../lib/staff-role-permissions-server";

describe("hasLiveStaffRolePermission across all roles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.owner.mockResolvedValue({ isVerifiedOwner: false, boundOwnerUserId: 1 });
  });

  it("always allows Verified Owner even if a stale permissions JSON contains false", async () => {
    s.owner.mockResolvedValue({ isVerifiedOwner: true, boundOwnerUserId: 1 });
    s.findUser.mockResolvedValue({
      id: 1,
      username: "owner",
      role: "admin",
      isActive: true,
      permissions: { canViewAudit: false, canManageUsers: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 1, username: "owner", role: "admin" }, "canViewAudit")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: 1, username: "owner", role: "admin" }, "canManageUsers")).toBe(true);
  });

  it("denies non-owner admin immediately when a delegable permission is explicitly revoked", async () => {
    s.findUser.mockResolvedValue({
      id: 2,
      username: "mgr",
      role: "admin",
      isActive: true,
      permissions: { canViewAudit: false, canExportData: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 2, username: "mgr", role: "admin" }, "canViewAudit")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: 2, username: "mgr", role: "admin" }, "canExportData")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: 2, username: "mgr", role: "admin" }, "canViewPatients")).toBe(true);
  });

  it("enforces live revocation for doctor, assistant, cashier, and accountant and fails closed on errors", async () => {
    s.findUser.mockResolvedValue({
      id: 3, username: "doc", role: "doctor", isActive: true, permissions: { canWritePrescriptions: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 3, username: "doc", role: "doctor" }, "canWritePrescriptions")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: 3, username: "doc", role: "doctor" }, "canViewLabOrders")).toBe(true);

    s.findUser.mockResolvedValue({
      id: 4, username: "asst", role: "assistant", isActive: true, permissions: { canDocumentClinicalVisit: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 4, username: "asst", role: "assistant" }, "canDocumentClinicalVisit")).toBe(false);

    s.findUser.mockResolvedValue({
      id: 5, username: "cash", role: "cashier", isActive: true, permissions: { canViewExpenses: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 5, username: "cash", role: "cashier" }, "canViewExpenses")).toBe(false);

    s.findUser.mockResolvedValue({
      id: 6, username: "acc", role: "accountant", isActive: true, permissions: { canViewClinicFinance: false },
    });
    expect(await hasLiveStaffRolePermission({ userId: 6, username: "acc", role: "accountant" }, "canViewClinicFinance")).toBe(false);

    s.findUser.mockRejectedValueOnce(new Error("db offline"));
    expect(await hasLiveStaffRolePermission({ userId: 6, username: "acc", role: "accountant" }, "canViewClinicFinance")).toBe(false);
  });

  it("prefers raw DB permissions symbol over synthesized parseDoctorPermissions defaults", async () => {
    const rawSymbol = Symbol.for("aqlan.rawUserPermissions");

    const accountantUser = {
      id: 7, username: "acc_raw", role: "accountant", isActive: true,
      permissions: { canViewClinicFinance: false, canViewExpenses: false },
    };
    Object.defineProperty(accountantUser, rawSymbol, { value: {}, enumerable: false });
    s.findUser.mockResolvedValue(accountantUser);
    expect(await hasLiveStaffRolePermission({ userId: 7, username: "acc_raw", role: "accountant" }, "canViewClinicFinance")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: 7, username: "acc_raw", role: "accountant" }, "canViewExpenses")).toBe(true);

    const adminUser = {
      id: 8, username: "mgr_raw", role: "admin", isActive: true,
      permissions: { canCancelMistakenInvoices: false },
    };
    Object.defineProperty(adminUser, rawSymbol, { value: { canViewAudit: false, canExportData: false }, enumerable: false });
    s.findUser.mockResolvedValue(adminUser);
    expect(await hasLiveStaffRolePermission({ userId: 8, username: "mgr_raw", role: "admin" }, "canViewAudit")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: 8, username: "mgr_raw", role: "admin" }, "canExportData")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: 8, username: "mgr_raw", role: "admin" }, "canViewPatients")).toBe(true);
  });
});
