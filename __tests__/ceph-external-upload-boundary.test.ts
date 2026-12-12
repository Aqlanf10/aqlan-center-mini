import { beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_PERMISSIONS } from "@/lib/http-permissions";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  canAccessPatient: vi.fn(),
  listPatientCephAnalyses: vi.fn(),
  createCephAnalysis: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.canAccessPatient }));
vi.mock("@/lib/db", () => ({
  listPatientCephAnalyses: mocks.listPatientCephAnalyses,
  createCephAnalysis: mocks.createCephAnalysis,
}));

import { GET, POST } from "@/app/api/patients/[id]/ceph/route";

const context = () => ({ params: Promise.resolve({ id: "7000" }) });
const request = () => new Request("http://localhost/api/patients/7000/ceph", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ documentId: 17 }),
});

describe("external document intake does not grant cephalometry access", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Simulate the broad legacy patient guard granting upload access.
    mocks.canAccessPatient.mockResolvedValue(true);
  });

  it("restricts both HTTP verbs without removing reception document intake", () => {
    expect(HTTP_PERMISSIONS["/api/patients/[id]/ceph"]).toEqual({
      GET: ["admin", "doctor"], POST: ["admin", "doctor"],
    });
    expect(HTTP_PERMISSIONS["/api/patients/[id]/documents"]?.POST).toContain("reception");
  });

  it.each(["reception", "assistant", "cashier", "accountant"])("denies %s before any clinical lookup", async (role) => {
    mocks.requireSession.mockResolvedValue({ role, username: "synthetic" });
    const read = await GET(new Request("http://localhost/api/patients/7000/ceph"), context());
    const write = await POST(request(), context());
    for (const response of [read, write]) {
      expect(response.status).toBe(403);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(Object.keys(await response.json())).toEqual(["message"]);
    }
    expect(mocks.canAccessPatient).not.toHaveBeenCalled();
    expect(mocks.listPatientCephAnalyses).not.toHaveBeenCalled();
    expect(mocks.createCephAnalysis).not.toHaveBeenCalled();
  });

  it("preserves the scoped clinician permission and successful synthetic creation", async () => {
    mocks.requireSession.mockResolvedValue({ role: "doctor", username: "synthetic" });
    mocks.listPatientCephAnalyses.mockResolvedValue([]);
    mocks.createCephAnalysis.mockResolvedValue({ ok: true, id: 42 });
    expect((await POST(request(), context())).status).toBe(201);
    expect(mocks.canAccessPatient).toHaveBeenCalledWith(expect.objectContaining({role: "doctor"}), 7000, "canUploadXrays");
    expect(mocks.createCephAnalysis).toHaveBeenCalledOnce();
    mocks.canAccessPatient.mockResolvedValue(false);
    expect((await POST(request(), context())).status).toBe(403);
    expect(mocks.createCephAnalysis).toHaveBeenCalledOnce();
  });
});
