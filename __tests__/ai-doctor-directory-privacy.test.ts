import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ parties: vi.fn() }));
vi.mock("../lib/db", () => ({
  listParties: mocks.parties,
  getPool: vi.fn(),
  findUserByUsername: vi.fn(),
  CLINIC_TIME_ZONE: "Asia/Aden",
}));
vi.mock("../lib/ai-tools/price-list", () => ({
  displayBasePrice: vi.fn(), loadAiPriceList: vi.fn(), STARTER_CATALOG_NOTE: "",
}));
import { getDoctors } from "../lib/ai-tools/management-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "reception", isDbConnected: true };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.parties.mockResolvedValue([{ id: 729, name: "Synthetic doctor", phone: "private-phone", notes: "private-note", balance: 54321 }]);
});
describe("AI doctor directory data minimization", () => {
  it("returns only names, preserving the operational directory for authorized roles", async () => {
    for (const role of ["admin", "doctor", "reception"] as const) {
      const result = await getDoctors({ ...ctx, role });
      expect(result.success).toBe(true);
      expect(result.data).toEqual([{ name: "Synthetic doctor" }]);
      expect(result.textSummary).toContain("Synthetic doctor");
      expect(JSON.stringify(result)).not.toMatch(/private-phone|private-note|54321|729/);
    }
    expect(mocks.parties).toHaveBeenCalledWith("doctor");
  });
  it("does not invent doctors or imply live success offline", async () => {
    const result = await getDoctors({ ...ctx, isDbConnected: false });
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.cards).toBeUndefined();
    expect(mocks.parties).not.toHaveBeenCalled();
  });
  it("does not turn a failed query into an empty successful directory", async () => {
    mocks.parties.mockRejectedValue(new Error("private-sql"));
    const result = await getDoctors(ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.cards).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private-sql");
  });
  it("distinguishes a genuinely empty directory from a failed query", async () => {
    mocks.parties.mockResolvedValue([]);
    const result = await getDoctors(ctx);
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
    expect(result.cards?.[0]?.value).toBe("0");
  });
});
