import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  connect: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("../lib/db", () => ({
  getPool: () => ({ connect: mocks.connect }),
  insertAuditRow: mocks.audit,
  recordAudit: vi.fn(),
}));

import { reorderAiProviders } from "../lib/ai-providers/registry";

const ids = ["synthetic-b", "synthetic-a"];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
  mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes("FOR UPDATE")) return { rows: ids.map(id => ({ id })) };
    if (sql.includes("UPDATE ai_providers")) return { rows: [{ id: values?.[1] }] };
    return { rows: [] };
  });
  mocks.audit.mockResolvedValue(undefined);
});

describe("atomic provider order changes", () => {
  it("locks all requested IDs, updates in requested order and audits before commit", async () => {
    await reorderAiProviders(ids, "synthetic-admin");
    expect(mocks.query.mock.calls.map(call => call[0])).toEqual([
      "BEGIN",
      expect.stringContaining("ORDER BY id FOR UPDATE"),
      expect.stringContaining("UPDATE ai_providers"),
      expect.stringContaining("UPDATE ai_providers"),
      "COMMIT",
    ]);
    expect(mocks.query.mock.calls[1][1]).toEqual([ids]);
    expect(mocks.query.mock.calls[2][1]).toEqual([1, ids[0]]);
    expect(mocks.query.mock.calls[3][1]).toEqual([2, ids[1]]);
    expect(mocks.audit).toHaveBeenCalledWith(
      { query: mocks.query, release: mocks.release },
      expect.objectContaining({ action: "ai.providers.reorder", details: { orderedIds: ids } }),
    );
    expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(mocks.query.mock.invocationCallOrder[4]);
    expect(mocks.release).toHaveBeenCalledWith(false);
  });

  it.each([[], ["synthetic-a", "synthetic-a"], [" synthetic-a"]].map(ids => [ids]))(
    "rejects invalid direct registry calls without opening a connection (%j)",
    async (invalidIds) => {
      await expect(reorderAiProviders(invalidIds, "synthetic-admin")).rejects.toThrow();
      expect(mocks.connect).not.toHaveBeenCalled();
    },
  );

  it("rolls back missing IDs before any update or audit", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: ids[0] }] });
    await expect(reorderAiProviders(ids, "synthetic-admin")).rejects.toThrow("Unknown provider");
    expect(mocks.query.mock.calls.map(call => call[0])).toEqual([
      "BEGIN", expect.stringContaining("FOR UPDATE"), "ROLLBACK",
    ]);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith(false);
  });

  it("rolls back earlier updates if a later update fails", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: ids.map(id => ({ id })) })
      .mockResolvedValueOnce({ rows: [{ id: ids[0] }] })
      .mockRejectedValueOnce(new Error("synthetic update failure"));
    await expect(reorderAiProviders(ids, "synthetic-admin")).rejects.toThrow("synthetic update failure");
    expect(mocks.query.mock.lastCall?.[0]).toBe("ROLLBACK");
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith(false);
  });

  it("rolls back if durable audit fails", async () => {
    mocks.audit.mockRejectedValueOnce(new Error("synthetic audit failure"));
    await expect(reorderAiProviders(ids, "synthetic-admin")).rejects.toThrow("synthetic audit failure");
    expect(mocks.query.mock.lastCall?.[0]).toBe("ROLLBACK");
    expect(mocks.release).toHaveBeenCalledWith(false);
  });

  it("discards a connection if rollback itself fails", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("synthetic original failure"))
      .mockRejectedValueOnce(new Error("synthetic rollback failure"));
    await expect(reorderAiProviders(ids, "synthetic-admin")).rejects.toThrow("synthetic original failure");
    expect(mocks.release).toHaveBeenCalledWith(true);
  });
});
