import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { financeSummaryFixture } from "./fixtures/finance-summary";

const m = vi.hoisted(() => ({
  session: vi.fn(), user: vi.fn(), owner: vi.fn(), item: vi.fn(), update: vi.fn(),
  finance: vi.fn(), openShift: vi.fn(), shifts: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: m.owner }));
vi.mock("@/lib/inventory-domain/read", () => ({ inventoryDetailWithLinks: m.item }));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden", findUserByUsername: m.user, financeSummary: m.finance,
  getOpenShift: m.openShift, listShifts: m.shifts, updateInventoryItem: m.update,
}));

import { GET as inventoryDetail, PATCH as inventoryEdit } from "../app/api/inventory/[id]/route";
import { GET as financeReport } from "../app/api/finance/report/route";
import { GET as reconciliation } from "../app/api/finance/reconciliation/route";

function staff(role: string, grants: Record<string, boolean>) {
  m.session.mockResolvedValue({ role, username: "example", userId: 7 });
  m.user.mockResolvedValue({ id: 7, role, username: "example", isActive: true,
    [Symbol.for("aqlan.rawUserPermissions")]: grants });
}

const ctx = { params: Promise.resolve({ id: "1" }) };
const itemUrl = "https://synthetic.invalid/api/inventory/1";
const viewItem = () => inventoryDetail(new Request(itemUrl), ctx);
const editItem = () => inventoryEdit(new Request(itemUrl, {
  method: "PATCH", body: JSON.stringify({ name: "Synthetic item" }),
  headers: { "Content-Type": "application/json" },
}), ctx);
const viewReport = () => financeReport(new Request("https://synthetic.invalid/api/finance/report"));
const viewReconciliation = () => reconciliation(new NextRequest("https://synthetic.invalid/api/finance/reconciliation"));

beforeEach(() => {
  vi.resetAllMocks();
  m.owner.mockResolvedValue({ isVerifiedOwner: false });
  m.item.mockResolvedValue({ item: { id: 1 }, movements: [] });
  m.update.mockResolvedValue({ id: 1 });
  m.finance.mockResolvedValue(financeSummaryFixture);
  m.openShift.mockResolvedValue(null);
  m.shifts.mockResolvedValue([]);
});

it.each(["doctor", "admin"])("honors the live detail-view override for %s", async (role) => {
  staff(role, {});
  expect((await viewItem()).status).toBe(200);
  staff(role, { canViewInventory: false });
  expect((await viewItem()).status).toBe(403);
  staff(role, { canViewInventory: true });
  expect((await viewItem()).status).toBe(200);
  expect(m.item).toHaveBeenCalledTimes(2);
});
it("enforces the manager's item-edit override without widening existing roles", async () => {
  staff("admin", { canManageInventory: false });
  expect((await editItem()).status).toBe(403);
  staff("admin", { canManageInventory: true });
  expect((await editItem()).status).toBe(200);
  staff("doctor", { canManageInventory: true });
  expect((await editItem()).status).toBe(403);
  expect(m.update).toHaveBeenCalledExactlyOnceWith(1, { name: "Synthetic item" }, "example");
});
it("enforces the manager's finance override before both financial queries", async () => {
  staff("admin", { canViewClinicFinance: false });
  expect((await viewReport()).status).toBe(403);
  expect((await viewReconciliation()).status).toBe(403);
  expect(m.finance).not.toHaveBeenCalled();
  expect(m.openShift).not.toHaveBeenCalled();
  staff("admin", { canViewClinicFinance: true });
  expect((await viewReport()).status).toBe(200);
  expect((await viewReconciliation()).status).toBe(200);
  expect(m.finance).toHaveBeenCalledOnce();
  expect(m.shifts).toHaveBeenCalledExactlyOnceWith(30);
});
it("preserves verified owner access and the reception finance boundary", async () => {
  staff("admin", { canViewClinicFinance: false, canViewInventory: false });
  m.owner.mockResolvedValue({ isVerifiedOwner: true, boundOwnerUserId: 7 });
  expect((await viewItem()).status).toBe(200);
  expect((await viewReport()).status).toBe(200);
  staff("reception", { canViewClinicFinance: true });
  expect((await viewReport()).status).toBe(403);
  expect((await viewReconciliation()).status).toBe(403);
});
