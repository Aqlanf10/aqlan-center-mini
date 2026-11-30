import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH, DELETE } from "../app/api/ceph/[id]/route";
import { POST as complete } from "../app/api/ceph/[id]/complete/route";
import { POST as duplicate } from "../app/api/ceph/[id]/duplicate/route";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), access: vi.fn(), study: vi.fn(), discard: vi.fn(),
  calibration: vi.fn(), diagnosis: vi.fn(), landmarks: vi.fn(),
  complete: vi.fn(), duplicate: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.access }));
vi.mock("@/lib/db", () => ({
  getCephStudy: mocks.study, discardCephAnalysis: mocks.discard,
  updateCephCalibration: mocks.calibration, updateCephDiagnosis: mocks.diagnosis,
  updateCephLandmarks: mocks.landmarks, completeCephAnalysis: mocks.complete,
  duplicateCephAnalysis: mocks.duplicate,
}));

const operations = [
  ["GET", GET], ["PATCH", PATCH], ["DELETE", DELETE],
  ["POST", complete], ["POST", duplicate],
] as const;
type CephRouteHandler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

function invoke(method: string, handler: CephRouteHandler) {
  return handler(new Request("http://localhost/api/ceph/42", {
    method, ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: "{}" }),
  }), { params: Promise.resolve({ id: "42" }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ role: "doctor", username: "synthetic" });
  mocks.study.mockResolvedValue({ analysis: { patientId: 73 }, landmarks: [] });
  mocks.access.mockResolvedValue(true);
});
describe("ceph study role boundary", () => {
  it.each(["reception", "assistant", "cashier", "accountant"])("rejects %s before lookup for every operation", async role => {
    mocks.session.mockResolvedValue({ role, username: "synthetic" });
    for (const [method, handler] of operations) {
      expect((await invoke(method, handler)).status).toBe(403);
    }
    for (const spy of [mocks.study, mocks.access, mocks.discard, mocks.calibration, mocks.diagnosis, mocks.landmarks, mocks.complete, mocks.duplicate]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
  it("rejects unauthenticated requests before lookup", async () => {
    mocks.session.mockResolvedValue(null);
    for (const [method, handler] of operations) {
      expect((await invoke(method, handler)).status).toBe(401);
    }
    expect(mocks.study).not.toHaveBeenCalled();
  });
  it("preserves scoped access checks for every clinical operation", async () => {
    mocks.access.mockResolvedValue(false);
    for (const [method, handler] of operations) {
      expect((await invoke(method, handler)).status).toBe(403);
      expect(mocks.access).toHaveBeenLastCalledWith(expect.anything(), 73,
        method === "GET" ? "canViewXrays" : "canUploadXrays");
    }
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.duplicate).not.toHaveBeenCalled();
    expect(mocks.discard).not.toHaveBeenCalled();
  });
  it.each(["doctor", "admin"])("preserves authorized %s read", async role => {
    mocks.session.mockResolvedValue({ role, username: "synthetic" });
    expect((await invoke("GET", GET)).status).toBe(200);
  });
});
