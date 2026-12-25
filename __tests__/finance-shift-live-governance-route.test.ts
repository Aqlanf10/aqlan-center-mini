import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  requireSession: vi.fn(), hasLiveStaffRolePermission: vi.fn(), getOpenShift: vi.fn(),
  listShiftPayments: vi.fn(), listShiftExpenses: vi.fn(), shiftDrawerBreakdown: vi.fn(),
  openShift: vi.fn(), closeShift: vi.fn(), recordAudit: vi.fn(), readReceiptProvenance: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: boundary.requireSession }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: boundary.hasLiveStaffRolePermission,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: vi.fn().mockResolvedValue(true),
  receptionPermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/db", () => ({
  ...boundary, CLINIC_TIME_ZONE: "Asia/Aden", findUserByUsername: vi.fn(),
  listShifts: vi.fn().mockResolvedValue([]), asPaymentLikes: vi.fn().mockReturnValue([]),
}));
vi.mock("@/lib/receipt-provenance-db", () => ({ readReceiptProvenance: boundary.readReceiptProvenance }));
import { GET, PATCH } from "@/app/api/shifts/route";

const shift = { id: 9001, status: "open", opening: { YER: 1234, SAR: 1, USD: 2 } };
const close = () => PATCH(new Request("https://synthetic.invalid/api/shifts", {
  method: "PATCH", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ id: shift.id, counted: { YER: "1" } }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-manager", role: "admin" });
  boundary.hasLiveStaffRolePermission.mockResolvedValue(true);
  boundary.getOpenShift.mockResolvedValue(shift);
  boundary.listShiftPayments.mockResolvedValue([]);
  boundary.listShiftExpenses.mockResolvedValue([]);
  boundary.readReceiptProvenance.mockResolvedValue({});
  boundary.shiftDrawerBreakdown.mockResolvedValue({ expected: shift.opening });
  boundary.closeShift.mockResolvedValue({ reason: "difference_reason_required", difference: { YER: 1233, SAR: 1, USD: 2 }, breakdown: { expected: shift.opening } });
});
describe("live clinic-finance scope of shift reads and close previews", () => {
  it("keeps a grant-authorized operational shift available without exposing balances after same-session revocation", async () => {
    const before = await GET();
    expect(before.status).toBe(200);
    expect((await before.json()).open).toEqual(shift);
    boundary.listShiftPayments.mockClear();
    boundary.listShiftExpenses.mockClear();
    boundary.hasLiveStaffRolePermission.mockImplementation(async (_session, key) => key !== "canViewClinicFinance");
    const restricted = await GET();
    expect(restricted.status).toBe(200);
    expect(restricted.headers.get("cache-control")).toBe("private, no-store");
    expect(await restricted.json()).toEqual({ open: { id: shift.id } });
    expect(boundary.listShiftPayments).not.toHaveBeenCalled();
    expect(boundary.listShiftExpenses).not.toHaveBeenCalled();
    const preview = await close();
    expect(preview.status).toBe(409);
    expect(await preview.json()).toEqual({ code: "difference_reason_required", message: "راجع العدّ وأدخل سبب الفرق لإقفال الوردية." });
    expect(boundary.recordAudit).not.toHaveBeenCalled();
    boundary.hasLiveStaffRolePermission.mockResolvedValue(true);
    expect((await (await GET()).json()).open).toEqual(shift);
  });
  it("denies entirely without a read or operating grant", async () => {
    boundary.hasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await GET()).status).toBe(403);
    expect(boundary.getOpenShift).not.toHaveBeenCalled();
    expect((await close()).status).toBe(403);
    expect(boundary.closeShift).not.toHaveBeenCalled();
  });
});

describe("independent shift row authority", () => {
  const payment = { id: 8, patientName: "Synthetic patient private", amountMinor: 100, currency: "YER", baseAmountMinor: 100, kind: "payment" };
  const expense = { id: 9, note: "Synthetic private expense note", amountMinor: 5, currency: "YER", baseAmountMinor: 5, category: "lab" };
  it.each(["admin", "cashier", "accountant"] as const)("omits withdrawn expense rows but preserves granted receipt and drawer reads for %s", async role => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic", role, financeAccess: { operateShift: true, viewPatientLedger: true } });
    boundary.listShiftPayments.mockResolvedValue([payment]);
    boundary.listShiftExpenses.mockResolvedValue([expense]);
    expect((await (await GET()).json()).expenses).toEqual([expense]);
    boundary.hasLiveStaffRolePermission.mockImplementation(async (_session, key) => key !== "canViewExpenses");
    const payload = await (await GET()).json();
    expect(payload).not.toHaveProperty("expenses");
    expect(payload.payments).toEqual([payment]);
    expect(payload.expenseTotals).toBeDefined(); // authorized shift reconciliation aggregate, unchanged
    expect(payload.drawer).toEqual({ expected: shift.opening });
    expect(JSON.stringify(payload)).not.toContain("Synthetic private expense note");
  });
  it.each(["admin", "cashier", "accountant"] as const)("omits identified receipts/provenance when patient-payment scope is withdrawn for %s", async role => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic", role, financeAccess: { operateShift: true, viewPatientLedger: false } });
    boundary.hasLiveStaffRolePermission.mockImplementation(async (_session, key) => key !== "canViewPatientPayments");
    boundary.listShiftPayments.mockResolvedValue([payment]);
    boundary.listShiftExpenses.mockResolvedValue([expense]);
    const payload = await (await GET()).json();
    expect(payload).not.toHaveProperty("payments");
    expect(payload).not.toHaveProperty("receiptProvenance");
    expect(payload.expenses).toEqual([expense]);
    expect(payload.totals).toBeDefined();
    expect(boundary.readReceiptProvenance).not.toHaveBeenCalled();
    expect(JSON.stringify(payload)).not.toContain("Synthetic patient private");
  });
  it("retains cashier collection-only status without drawer or financial records, and denies no operational access", async () => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic", role: "cashier", financeAccess: { operateShift: false, collectPayments: true, createExpenses: false } });
    expect(await (await GET()).json()).toEqual({ open: { id: shift.id } });
    expect(boundary.listShiftPayments).not.toHaveBeenCalled();
    expect(boundary.listShiftExpenses).not.toHaveBeenCalled();
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic", role: "cashier", financeAccess: { operateShift: false, collectPayments: false, createExpenses: false } });
    expect((await GET()).status).toBe(403);
  });
});
