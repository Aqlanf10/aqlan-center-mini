import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ items: vi.fn() }));
vi.mock("../lib/db", () => ({ listInventoryItems: mocks.items }));
import { getInventorySummary } from "../lib/ai-tools/inventory-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "reception", username: "synthetic-desk", userId: 1, isDbConnected: true };
const low = { id: 123, name: "Synthetic material", balance: 2, minLevel: 5, unit: "box", isActive: true, note: "private-note", createdBy: "private-actor", supplierName: "private-supplier", unitCost: 12999 };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.items.mockResolvedValue([low, { ...low, name: "Inactive", isActive: false }]);
});

describe("AI inventory summary operational projection", () => {
  it("returns only approved stock fields, including when future rows carry cost or supplier metadata", async () => {
    const result = await getInventorySummary({}, ctx);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ activeCount: 1, lowStock: [{ name: low.name, balance: 2, minLevel: 5, unit: "box" }] });
    expect(JSON.stringify(result)).not.toMatch(/private-note|private-actor|private-supplier|unitCost|12999|Inactive/);
  });

  it("preserves the explicit low-stock filter and equal reorder boundary", async () => {
    mocks.items.mockResolvedValue([{ ...low, balance: 5 }]);
    const result = await getInventorySummary({ onlyLowStock: true }, ctx);
    expect(result.success).toBe(true);
    expect(result.data.lowStock).toEqual([{ name: low.name, balance: 5, minLevel: 5, unit: "box" }]);
  });

  it("preserves the explicit offline notice without inventing stock counts", async () => {
    const result = await getInventorySummary({}, { ...ctx, isDbConnected: false });
    expect(result.warnings).toContain("inventory_unavailable");
    expect(result.data).toBeUndefined();
    expect(mocks.items).not.toHaveBeenCalled();
  });

  it("does not expose private query failures or report healthy inventory", async () => {
    mocks.items.mockRejectedValue(new Error("private-sql"));
    const result = await getInventorySummary({}, ctx);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-sql");
    expect(result.data).toBeUndefined();
  });
});
