import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  requireSession: vi.fn(), hasLiveStaffRolePermission: vi.fn(), getOpenShift: vi.fn(),
  listShifts: vi.fn(), listShiftPayments: vi.fn(), listShiftExpenses: vi.fn(),
  financeSummary: vi.fn(), recordInsurancePayment: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: boundary.requireSession }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: boundary.hasLiveStaffRolePermission,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/db", () => ({ ...boundary, CLINIC_TIME_ZONE: "Asia/Aden", findUserByUsername: vi.fn() }));
vi.mock("@/lib/insurance-db", () => ({
  InsuranceError: class InsuranceError extends Error {},
  listInsurancePayments: vi.fn(), recordInsurancePayment: boundary.recordInsurancePayment,
}));
import { GET as reconcile } from "@/app/api/finance/reconciliation/route";
import { GET as report } from "@/app/api/finance/report/route";
import { POST as insurePayment } from "@/app/api/insurance/payments/route";

beforeEach(() => {
  vi.resetAllMocks();
  boundary.requireSession.mockResolvedValue({ username: "synthetic-restricted", userId: 901, role: "accountant", financeAccess: { viewReports: true, viewReconciliation: true } });
  boundary.hasLiveStaffRolePermission.mockResolvedValue(true);
});

describe("scope-independent financial governance", () => {
  it("rejects accountant with revoked clinic finance before report and reconciliation queries", async () => {
    boundary.hasLiveStaffRolePermission.mockImplementation(async (_session, key) => key !== "canViewClinicFinance");
    const url = "https://synthetic.invalid/api/finance/";
    expect((await reconcile(new NextRequest(url + "reconciliation"))).status).toBe(403);
    expect((await report(new Request(url + "report"))).status).toBe(403);
    expect(boundary.getOpenShift).not.toHaveBeenCalled();
    expect(boundary.financeSummary).not.toHaveBeenCalled();
  });
  it("refuses insurance refund when only collection is granted, without blocking a valid collection", async () => {
    boundary.requireSession.mockResolvedValue({ username: "synthetic-manager", role: "admin", userId: 901 });
    boundary.hasLiveStaffRolePermission.mockImplementation(async (_session, key) => key === "canCollectPayments");
    boundary.recordInsurancePayment.mockResolvedValue({ payment: { id: 901 }, approval: { id: 902 }, replayed: false });
    const request = (kind: string) => new Request("https://synthetic.invalid/api/insurance/payments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, currency: "YER", amountMinor: 100, approvalId: 902 }),
    });
    expect((await insurePayment(request("refund"))).status).toBe(403);
    expect(boundary.recordInsurancePayment).not.toHaveBeenCalled();
    expect((await insurePayment(request("payment"))).status).toBe(201);
    expect(boundary.recordInsurancePayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "payment", amountMinor: 100 }));
  });
});
