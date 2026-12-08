import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiToolContext } from "../lib/ai-tools/types";

const mocks = vi.hoisted(() => ({ query: vi.fn(), user: vi.fn() }));
vi.mock("../lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/db")>()),
  getPool: () => ({ query: mocks.query }),
  findUserByUsername: mocks.user,
}));

import { getClinicStatistics } from "../lib/ai-tools/management-tools";

const context: AiToolContext = {
  role: "admin", userRole: "admin", username: "synthetic-admin",
  userId: 1, isDbConnected: true,
};

describe("live clinic statistics result integrity", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.user.mockResolvedValue({ id: 1, role: "admin", isActive: true });
    mocks.query.mockResolvedValue({ rows: [{ count: 0 }] });
  });

  it("accepts genuine zero counts, including PostgreSQL string counts", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ count: "0" }] });
    const result = await getClinicStatistics(context);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ totalPatients: 0, totalAppointments: 0, totalVisits: 0 });
  });

  it.each([
    { rows: [] },
    { rows: [{}] },
    { rows: [{ count: null }] },
    { rows: [{ count: "" }] },
    { rows: [{ count: "not-a-number" }] },
    { rows: [{ count: -1 }] },
    { rows: [{ count: 1.5 }] },
    { rows: [{ count: 0 }, { count: 1 }] },
  ])("does not present invalid count results as clinic totals: %j", async (invalidResult) => {
    mocks.query.mockResolvedValueOnce(invalidResult);
    const result = await getClinicStatistics(context);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.cards).toBeUndefined();
    expect(result.textSummary).toContain("تعذر");
  });
});
