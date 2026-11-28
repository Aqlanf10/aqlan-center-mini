import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/ceph/[id]/ai-analyze/route";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), access: vi.fn(), study: vi.fn(), patient: vi.fn(),
  settings: vi.fn(), landmarks: vi.fn(), diagnosis: vi.fn(),
  aiSettings: vi.fn(), external: vi.fn(), suggest: vi.fn(),
  compute: vi.fn(), expert: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.access }));
vi.mock("@/lib/db", () => ({
  getCephStudy: mocks.study, getPatient: mocks.patient, getSettingsSafe: mocks.settings,
  updateCephLandmarks: mocks.landmarks, updateCephDiagnosis: mocks.diagnosis,
}));
vi.mock("@/lib/ceph", () => ({
  suggestLandmarks: mocks.suggest, computeAll: mocks.compute,
  generateCephExpertDiagnosis: mocks.expert,
}));
vi.mock("@/lib/ai", () => ({ getAiSettings: mocks.aiSettings }));
vi.mock("@/lib/ai-providers/registry", () => ({ executeAiChatWithDefault: mocks.external }));

function invoke(body: Record<string, unknown>) {
  return POST(new Request("http://localhost/api/ceph/42/ai-analyze", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: "42" }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ role: "doctor", username: "synthetic-doctor" });
  mocks.study.mockResolvedValue({ analysis: { patientId: 73, status: "draft" }, landmarks: [] });
  mocks.access.mockResolvedValue(true);
  mocks.patient.mockResolvedValue(null);
  mocks.suggest.mockReturnValue({ S: { x: 1, y: 2 } });
  mocks.landmarks.mockResolvedValue({ ok: true });
});

describe("clinical AI patient authorization", () => {
  it.each(["reception", "assistant", "cashier", "accountant"])("denies %s before any clinical lookup or external call", async role => {
    mocks.session.mockResolvedValue({ role, username: "synthetic" });
    const response = await invoke({ action: "generate-diagnosis", saveToDiagnosis: true });
    expect(response.status).toBe(403);
    expect(mocks.study).not.toHaveBeenCalled();
    expect(mocks.external).not.toHaveBeenCalled();
    expect(mocks.diagnosis).not.toHaveBeenCalled();
  });

  it("requires patient-scoped xray view access", async () => {
    mocks.access.mockResolvedValue(false);
    expect((await invoke({ action: "suggest-landmarks" })).status).toBe(403);
    expect(mocks.access.mock.calls[0].slice(1)).toEqual([73, "canViewXrays"]);
    expect(mocks.patient).not.toHaveBeenCalled();
  });

  it.each([
    { action: "suggest-landmarks", save: true },
    { action: "generate-diagnosis", saveToDiagnosis: true },
  ])("rejects a requested write by a view-only doctor (%o)", async body => {
    mocks.access.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await invoke(body)).status).toBe(403);
    expect(mocks.access.mock.calls.map(call => call.slice(1))).toEqual([
      [73, "canViewXrays"], [73, "canUploadXrays"],
    ]);
    expect(mocks.patient).not.toHaveBeenCalled();
    expect(mocks.landmarks).not.toHaveBeenCalled();
    expect(mocks.diagnosis).not.toHaveBeenCalled();
    expect(mocks.external).not.toHaveBeenCalled();
  });

  it("allows a view-only doctor to request unsaved local suggestions", async () => {
    mocks.access.mockResolvedValueOnce(true);
    const response = await invoke({ action: "suggest-landmarks" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: false, landmarks: [{ code: "S", source: "suggested" }] });
    expect(mocks.access).toHaveBeenCalledTimes(1);
    expect(mocks.landmarks).not.toHaveBeenCalled();
  });

  it.each(["admin", "doctor"])("preserves authorized %s draft writes", async role => {
    mocks.session.mockResolvedValue({ role, username: "synthetic-clinician" });
    const response = await invoke({ action: "suggest-landmarks", save: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ saved: true });
    expect(mocks.landmarks).toHaveBeenCalledWith(42, [{ code: "S", x: 1, y: 2, source: "suggested" }], "synthetic-clinician");
  });
});
