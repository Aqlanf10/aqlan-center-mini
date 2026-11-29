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
  it("does not report a missing analysis when the clinical read rejects", async () => {
    mocks.analyses.mockRejectedValue(new Error("synthetic SQL detail"));
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(result.textSummary).not.toContain("synthetic SQL detail");
    expect(result.textSummary).not.toContain("لم يتم تسجيل");
    expect(result.actions).toBeUndefined();
    expect(result.data).toBeUndefined();
  });
  it("still reports verified empty history after a successful read", async () => {
    mocks.analyses.mockResolvedValue([]);
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(true);
    expect(result.textSummary).toContain("لم يتم تسجيل");
  });
  it("fails closed when the current patient guard rejects", async () => {
    mocks.access.mockRejectedValue(new Error("synthetic permission lookup failure"));
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(result.textSummary).not.toContain("synthetic permission lookup failure");
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it("never presents a disconnected database as a successful clinical read", async () => {
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, isDbConnected: false });
    expect(result.success).toBe(false);
    expect(mocks.analyses).not.toHaveBeenCalled();
    expect(result.data).toBeUndefined();
  });
  it.each([0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid patient ID %s before lookup", async (patientId) => {
    const result = await getCephalometricSummary({ patientId }, ctx);
    expect(result.success).toBe(false);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.analyses).not.toHaveBeenCalled();
  });
  it("returns only the requested summary, never the full clinical study", async () => {
    mocks.analyses.mockResolvedValue([{
      status: "completed", phase: "synthetic",
      findings: { anb: 4, fma: 25, wits: 2, privateMeasurement: 123 },
      imageUrl: "synthetic-private-image", landmarks: [{ x: 1, y: 2 }],
      notes: "synthetic-private-note", futurePrivateField: "synthetic-private-field",
    }]);
    const result = await getCephalometricSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ status: "completed", phase: "synthetic", findings: { anb: 4, fma: 25, wits: 2 } });
    expect(JSON.stringify(result)).not.toContain("synthetic-private");
  });
  it.each(["admin", "doctor"] as const)("permits scoped %s after the current guard passes", async (role) => {
    mocks.user.mockResolvedValue({ id: 11, role, isActive: true, partyId: 5 });
    const result = await getCephalometricSummary({ patientId: 123 }, { ...ctx, role });
    expect(result.success).toBe(true);
    expect(mocks.access).toHaveBeenCalledWith(expect.objectContaining({ role }), 123, "canViewXrays");
    expect(mocks.analyses).toHaveBeenCalledWith(123);
  });
});
