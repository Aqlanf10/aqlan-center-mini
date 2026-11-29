import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ access: vi.fn(), analyses: vi.fn(), user: vi.fn() }));
vi.mock("../lib/db", () => ({
  orthoFollowupBoard: vi.fn(), doctorOwnedPatientIds: vi.fn(),
  listPatientCephAnalyses: mocks.analyses, findUserByUsername: mocks.user,
}));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: mocks.access }));
import { getCephalometricSummary } from "../lib/ai-tools/ortho-tools";
import type { AiToolContext } from "../lib/ai-tools/types";
const ctx: AiToolContext = { role: "doctor", userId: 11, username: "synthetic-doctor", isDbConnected: true, doctorPartyId: 5 };
describe("Ceph AI tool direct invocation privacy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue(true);
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true, partyId: 5 });
    mocks.analyses.mockResolvedValue([{ status: "completed", phase: "synthetic", findings: { anb: 4, fma: 25, wits: 2 } }]);
  });
  it.each(["reception", "assistant", "cashier", "accountant", undefined] as const)("denies %s before any patient lookup", async (role) => {
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, role, permissions: { canViewXrays: true } });
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it.each([{ userId: undefined }, { userId: 0 }, { username: undefined }, { username: " " }, { userRole: "admin" as const }])("denies incomplete or conflicting identity %j", async (override) => {
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, ...override });
    expect(result.success).toBe(false);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it.each([null, { id: 12, role: "admin", isActive: true }, { id: 11, role: "admin", isActive: false }, { id: 11, role: "doctor", isActive: true }])("denies missing or stale admin identity %j", async (user) => {
    mocks.user.mockResolvedValue(user);
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, role: "admin" });
    expect(result.success).toBe(false);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it("fails closed when live identity lookup rejects", async () => {
    mocks.user.mockRejectedValue(new Error("synthetic unavailable"));
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it("rechecks the current patient X-ray permission before reading", async () => {
    mocks.access.mockResolvedValue(false);
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(mocks.access).toHaveBeenCalledWith(expect.objectContaining({ role: "doctor", username: ctx.username }), 123, "canViewXrays");
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it.each(["admin", "doctor"] as const)("permits scoped %s after the current guard passes", async (role) => {
    mocks.user.mockResolvedValue({ id: 11, role, isActive: true, partyId: 5 });
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, role });
    expect(result.success).toBe(true);
    expect(mocks.access).toHaveBeenCalledWith(expect.objectContaining({ role }), 123, "canViewXrays");
    expect(mocks.analyses).toHaveBeenCalledWith(123);
  });
});
