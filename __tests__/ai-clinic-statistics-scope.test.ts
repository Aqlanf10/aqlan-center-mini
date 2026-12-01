import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn(), pool: vi.fn() }));
vi.mock("../lib/db", () => ({
  findUserByUsername: mocks.user,
  getPool: mocks.pool,
  CLINIC_TIME_ZONE: "Asia/Aden",
  listParties: vi.fn(),
}));
vi.mock("../lib/ai-tools/price-list", () => ({
  displayBasePrice: vi.fn(), loadAiPriceList: vi.fn(), STARTER_CATALOG_NOTE: "",
}));
import { getClinicStatistics } from "../lib/ai-tools/management-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = {
  role: "doctor", username: "synthetic-doctor", userId: 7, doctorPartyId: 999,
  canViewAllPatients: true, isDbConnected: true,
};
const user = { id: 7, role: "doctor", isActive: true, partyId: 42, permissions: { canViewAllPatients: false } };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(user);
  mocks.pool.mockReturnValue({ query: mocks.query });
  mocks.query.mockResolvedValue({ rows: [{ count: 2 }] });
});
describe("AI clinic statistics persisted identity and scope", () => {
  it("ignores stale grants and stale doctor ID for every query", async () => {
    const result = await getClinicStatistics(ctx);
    expect(result.success).toBe(true);
    expect(mocks.query).toHaveBeenCalledTimes(3);
    for (const [sql, params] of mocks.query.mock.calls) {
      expect(sql).toContain("EXISTS");
      expect(params).toEqual([42]);
    }
    expect(result.data).toEqual({ totalPatients: 2, totalAppointments: 2, totalVisits: 2 });
  });
  it("rejects an unlinked restricted doctor before querying", async () => {
    mocks.user.mockResolvedValue({ ...user, partyId: null });
    expect((await getClinicStatistics(ctx)).success).toBe(false);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it("rejects inactive, missing or mismatched identities", async () => {
    for (const invalid of [null, { ...user, isActive: false }, { ...user, id: 8 }, { ...user, role: "admin" }]) {
      mocks.user.mockResolvedValue(invalid);
      expect((await getClinicStatistics(ctx)).success).toBe(false);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("allows the explicitly persisted all-patients grant", async () => {
    mocks.user.mockResolvedValue({ ...user, permissions: { canViewAllPatients: true } });
    expect((await getClinicStatistics(ctx)).success).toBe(true);
    expect(mocks.query).toHaveBeenCalledTimes(3);
    for (const [sql, params] of mocks.query.mock.calls) {
      expect(sql).not.toContain("EXISTS");
      expect(params).toEqual([]);
    }
  });
  it("preserves clinic-wide operational statistics for verified reception", async () => {
    mocks.user.mockResolvedValue({ ...user, role: "reception" });
    expect((await getClinicStatistics({ ...ctx, role: "reception" })).success).toBe(true);
    expect(mocks.query).toHaveBeenCalledTimes(3);
  });
  it("fails without exposing internal query errors", async () => {
    mocks.query.mockRejectedValue(new Error("private-sql"));
    const result = await getClinicStatistics(ctx);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-sql");
    expect(result.data).toBeUndefined();
  });
});
