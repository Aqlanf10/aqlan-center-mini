import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), report: vi.fn(), filters: vi.fn(), today: vi.fn() }));
vi.mock("../lib/db", () => ({ findUserByUsername: mocks.user }));
vi.mock("../lib/reports", () => ({ buildReport: mocks.report, parseFilters: mocks.filters, dbTodayISO: mocks.today }));
import { generateInternalReport, getDoctorCommissionReport } from "../lib/ai-tools/finance-tools";
import { formatMoney } from "../lib/money";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "doctor", userId: 11, username: "synthetic-doctor", isDbConnected: true };
const own = { id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewOwnCommissions: true } };
const raw = {
  report: "doctor", title: "synthetic-private-title", periodLabel: "synthetic period",
  from: "2026-11-01", to: "2026-11-29", baseCurrency: "YER", filtersLabel: "synthetic-private-filter",
  kpis: [{ key: "unattributed", label: "synthetic-private-unattributed", minor: 99999, currency: "YER" }],
  rows: [
    { doctorId: 5, currency: "SAR", duesMinor: 24000, workMinor: 99999, extra: "synthetic-private-row" },
    { doctorId: 6, currency: "YER", duesMinor: 99999, doctorName: "synthetic-private-other" },
  ],
  notes: ["synthetic-private-note"],
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(own);
  mocks.report.mockResolvedValue(raw);
  mocks.today.mockResolvedValue("2026-11-29");
  mocks.filters.mockImplementation((p: URLSearchParams) => ({ doctorId: Number(p.get("doctorId")) || null }));
});
describe("AI report live authorization and own commission projection", () => {
  it("denies reception even with a stale finance grant before querying reports", async () => {
    const result = await generateInternalReport({ reportType: "daily" }, { ...ctx, role: "reception", canViewClinicFinance: true });
    expect(result.success).toBe(false);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("denies revoked clinic finance permission", async () => {
    expect((await generateInternalReport({ reportType: "daily" }, { ...ctx, canViewClinicFinance: true })).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("denies revoked commission permission", async () => {
    mocks.user.mockResolvedValue({ ...own, permissions: { canViewOwnCommissions: false } });
    expect((await getDoctorCommissionReport({}, { ...ctx, canViewOwnCommissions: true })).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("does not substitute user ID for a missing doctor party", async () => {
    mocks.user.mockResolvedValue({ ...own, partyId: null });
    expect((await getDoctorCommissionReport({}, ctx)).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("denies another doctor even with caller-provided scope", async () => {
    expect((await getDoctorCommissionReport({ doctorId: 6 }, { ...ctx, doctorPartyId: 6 })).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("projects only own dues, uses row currency, and removes administrative links", async () => {
    const result = await getDoctorCommissionReport({}, { ...ctx, doctorPartyId: 99 });
    expect(result.success).toBe(true);
    expect(mocks.report).toHaveBeenCalledWith("doctor", expect.objectContaining({ doctorId: 5 }));
    expect(result.data.rows).toEqual([{ currency: "SAR", duesMinor: 24000 }]);
    expect(result.table?.rows).toEqual([["SAR", formatMoney(24000, "SAR")]]);
    expect(result.actions).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("synthetic-private");
    expect(JSON.stringify(result)).not.toContain("99999");
  });
  it("denies stale identity and failed lookup", async () => {
    mocks.user.mockResolvedValueOnce({ ...own, id: 12 }).mockRejectedValueOnce(new Error("synthetic-private-sql"));
    expect((await getDoctorCommissionReport({}, ctx)).success).toBe(false);
    expect((await getDoctorCommissionReport({}, ctx)).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it("retains full report for authenticated admin", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "admin", isActive: true });
    const result = await generateInternalReport({ reportType: "doctor" }, { ...ctx, role: "admin" });
    expect(result.success).toBe(true);
    expect(result.data).toEqual(raw);
  });
  it("never labels disconnected reports as successful", async () => {
    expect((await getDoctorCommissionReport({}, { ...ctx, isDbConnected: false })).success).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
  });
});
