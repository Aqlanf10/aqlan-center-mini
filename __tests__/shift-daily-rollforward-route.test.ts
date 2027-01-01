import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ShiftDailyRangeError } from "../lib/shift-daily-rollforward";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), grant: vi.fn(), daily: vi.fn(),
  openShift: vi.fn(), shiftPayments: vi.fn(), shiftExpenses: vi.fn(), drawer: vi.fn(), shifts: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.grant,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden", getOpenShift: mocks.openShift, listShiftPayments: mocks.shiftPayments,
  listShiftExpenses: mocks.shiftExpenses, shiftDrawerBreakdown: mocks.drawer, listShifts: mocks.shifts,
}));
vi.mock("@/lib/shift-daily-rollforward-db", () => ({ readOpenShiftDailyRollforward: mocks.daily }));

import { GET } from "../app/api/finance/reconciliation/route";
const request = (query = "shiftId=7") =>
  new NextRequest(`https://synthetic.invalid/api/finance/reconciliation?view=daily-shift&${query}`);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ username: "synthetic", role: "admin" });
  mocks.grant.mockResolvedValue(true);
  mocks.daily.mockResolvedValue({ shiftId: 7, rows: [] });
});

describe("daily rollforward reads under the existing live finance authorization", () => {
  it("only permits admin/accountant with live finance grant; never reads before authorization", async () => {
    for (const role of ["reception", "doctor", "assistant", "cashier"]) {
      mocks.session.mockResolvedValue({ username: "synthetic", role });
      expect((await GET(request())).status).toBe(403);
    }
    mocks.session.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    mocks.session.mockResolvedValue({ username: "synthetic", role: "accountant" });
    mocks.grant.mockResolvedValue(false);
    expect((await GET(request())).status).toBe(403);
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(mocks.openShift).not.toHaveBeenCalled();
    mocks.grant.mockResolvedValue(true);
    const response = await GET(request("shiftId=7&from=2026-12-29&to=2027-01-01"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.daily).toHaveBeenCalledWith(7, "Asia/Aden", { from: "2026-12-29", to: "2027-01-01" });
    expect(mocks.openShift).not.toHaveBeenCalled();
  });

  it("rejects invalid, stale and unavailable reports without supplying a false empty balance", async () => {
    for (const query of ["shiftId=abc", "shiftId=-1", "shiftId=2147483648", "shiftId=1.1", ""]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(mocks.daily).not.toHaveBeenCalled();
    mocks.daily.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(409);
    mocks.daily.mockRejectedValueOnce(new ShiftDailyRangeError("تاريخ غير صالح."));
    expect((await GET(request())).status).toBe(400);
    mocks.daily.mockRejectedValueOnce(new Error("synthetic secret diagnostic"));
    const failed = await GET(request());
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain("synthetic secret");
    expect(mocks.drawer).not.toHaveBeenCalled();
  });
});
