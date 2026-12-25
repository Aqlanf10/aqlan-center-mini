import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  session: vi.fn(), has: vi.fn(), list: vi.fn(), create: vi.fn(),
  update: vi.fn(), remove: vi.fn(), query: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: h.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: h.has,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/db", () => ({
  findUserByUsername: vi.fn(),
  createLabPricingRule: h.create, updateLabPricingRule: h.update, deleteLabPricingRule: h.remove,
  listLabPricingRules: h.list, recordAudit: h.audit, resolveLabOrderPrice: vi.fn(),
  getLaboratory: vi.fn().mockResolvedValue({ name: "Synthetic Lab" }),
  getLabService: vi.fn().mockResolvedValue({ name: "Synthetic Service" }),
  getPool: () => ({ query: h.query }), CLINIC_TIME_ZONE: "Asia/Aden",
}));

import { GET, POST } from "@/app/api/lab/pricing/route";
import { PUT, DELETE } from "@/app/api/lab/pricing/[id]/route";
const admin = { role: "admin", userId: 9, username: "synthetic-admin" };
const req = (method: string, body?: Record<string, unknown>) => new Request("http://localhost/api/lab/pricing", {
  method,
  headers: { "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const context = () => ({ params: Promise.resolve({ id: "41" }) });
const writes = [
  () => POST(req("POST", { partyId: 1, labServiceId: 2, costMinor: 50, costCurrency: "YER", effectiveFrom: "2026-12-20" })),
  () => PUT(req("PUT", { costMinor: 60 }), context()),
  () => DELETE(req("DELETE"), context()),
];
describe("existing laboratory pricing management permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.session.mockResolvedValue(admin);
    h.list.mockResolvedValue([]);
    h.create.mockResolvedValue({ id: 41 });
    h.update.mockResolvedValue({ id: 41 });
    h.query.mockResolvedValue({ rows: [{ party_name: "Lab", service_name: "Test" }] });
    h.remove.mockResolvedValue(true);
  });
  it("checks the current permission for all price-rule writes, without mutating or reading a rule on denial", async () => {
    h.has.mockResolvedValue(false);
    expect(await Promise.all(writes.map(async run => (await run()).status))).toEqual([403, 403, 403]);
    expect(h.has).toHaveBeenCalledTimes(3);
    expect(h.has).toHaveBeenCalledWith(admin, "canManageLabPricing");
    for (const effect of [h.create, h.update, h.remove, h.query, h.audit]) expect(effect).not.toHaveBeenCalled();
  });
  it("preserves authorized administrator update, create, delete and audit paths", async () => {
    h.has.mockResolvedValue(true);
    expect(await Promise.all(writes.map(async run => (await run()).status))).toEqual([201, 200, 200]);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.update).toHaveBeenCalledWith(41, { costMinor: 60 });
    expect(h.remove).toHaveBeenCalledWith(41);
    expect(h.audit).toHaveBeenCalledTimes(3);
  });
  it("never expands management to doctors or reception and enforces admin read permissions", async () => {
    h.has.mockResolvedValue(true);
    for (const role of ["doctor", "reception"]) {
      h.session.mockResolvedValue({ ...admin, role });
      expect(await Promise.all(writes.map(async run => (await run()).status))).toEqual([403, 403, 403]);
    }
    expect(h.has).not.toHaveBeenCalled();

    h.session.mockResolvedValue(admin);
    h.has.mockResolvedValue(false);
    expect((await GET(req("GET"))).status).toBe(403);
    expect(h.list).not.toHaveBeenCalled();
    expect(h.has).toHaveBeenCalledWith(admin, "canManageLabPricing");
    expect(h.has).toHaveBeenCalledWith(admin, "canViewLabOrders");

    h.has.mockImplementation(async (_session, perm) => perm === "canViewLabOrders");
    expect((await GET(req("GET"))).status).toBe(403);
    expect(h.list).not.toHaveBeenCalled();
    h.has.mockImplementation(async (_session, perm) => perm === "canViewLabOrders" || perm === "canViewCostPrices");
    expect((await GET(req("GET"))).status).toBe(200);
    expect(h.list).toHaveBeenCalledOnce();
  });
});
