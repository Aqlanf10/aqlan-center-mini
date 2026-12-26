import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const write = vi.fn();
  return {
    requireSession: vi.fn(),
    hasLiveStaffRolePermission: vi.fn(),
    aiChat: vi.fn(),
    canAccessPatient: vi.fn(),
    getCephStudy: vi.fn(),
    listPatientCephAnalyses: vi.fn(),
    write,
  };
});
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/staff-role-permissions-server", () => ({ hasLiveStaffRolePermission: mocks.hasLiveStaffRolePermission }));
vi.mock("@/lib/ai", () => ({ aiChat: mocks.aiChat }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.canAccessPatient }));
vi.mock("@/lib/db", () => ({
  getCephStudy: mocks.getCephStudy,
  listPatientCephAnalyses: mocks.listPatientCephAnalyses,
  createCephAnalysis: mocks.write,
  updateCephCalibration: mocks.write,
  updateCephLandmarks: mocks.write,
  updateCephDiagnosis: mocks.write,
  discardCephAnalysis: mocks.write,
  completeCephAnalysis: mocks.write,
  duplicateCephAnalysis: mocks.write,
}));

import { POST as create, GET as list } from "../app/api/patients/[id]/ceph/route";
import { PATCH as edit, DELETE as discard, GET as read } from "../app/api/ceph/[id]/route";
import { POST as approve } from "../app/api/ceph/[id]/complete/route";
import { POST as duplicate } from "../app/api/ceph/[id]/duplicate/route";
import { POST as ai } from "../app/api/ceph/[id]/ai-analyze/route";

const session = { userId: 11, username: "syn-doctor", role: "doctor" };
const study = { analysis: { id: 8, patientId: 25, status: "completed" }, measurements: [{ code: "SNA", value: 82 }] };
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const mutations = [
  ["create", "POST", create, "25"],
  ["edit", "PATCH", edit, "8"],
  ["discard", "DELETE", discard, "8"],
  ["approve", "POST", approve, "8"],
  ["duplicate", "POST", duplicate, "8"],
  ["legacy AI", "POST", ai, "8"],
] as const;
function req(method: string) {
  return new Request("http://localhost/api/synthetic", { method, ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentId: 3, action: "suggest-landmarks", save: true }) }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue(session);
  mocks.hasLiveStaffRolePermission.mockResolvedValue(true);
  mocks.canAccessPatient.mockResolvedValue(true);
  mocks.getCephStudy.mockResolvedValue(study);
  mocks.listPatientCephAnalyses.mockResolvedValue([study.analysis]);
});

describe("legacy Ceph archive is immutable at every former mutation route", () => {
  it.each(mutations)("%s rejects all authorized writes as retired", async (_name, method, route, id) => {
    const res = await route(req(method), params(id));
    expect(res.status).toBe(410);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(await res.json()).toMatchObject({ code: "legacy_ceph_retired" });
    expect(mocks.canAccessPatient).toHaveBeenCalledWith(session, 25, "canUploadXrays", undefined, undefined, "write");
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each(mutations)("%s retains session denial", async (_name, method, route, id) => {
    mocks.requireSession.mockResolvedValue(null);
    expect((await route(req(method), params(id))).status).toBe(401);
    expect(mocks.getCephStudy).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each(mutations)("%s retains patient-scope denial", async (_name, method, route, id) => {
    mocks.canAccessPatient.mockResolvedValue(false);
    expect((await route(req(method), params(id))).status).toBe(403);
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each([false, true])("explicit AI grant=%s never calls provider or writes", async allowed => {
    mocks.hasLiveStaffRolePermission.mockResolvedValue(allowed);
    const request = new Request("http://localhost/api/synthetic", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "generate-diagnosis", useAiChat: true, save: true }) });
    const res = await ai(request, params("8"));
    expect(res.status).toBe(allowed ? 410 : 403);
    expect(mocks.hasLiveStaffRolePermission).toHaveBeenCalledWith(session, "canUseAiChat");
    expect(mocks.aiChat).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("fails closed if the explicit AI permission lookup fails", async () => {
    mocks.hasLiveStaffRolePermission.mockRejectedValue(new Error("permission unavailable"));
    const request = new Request("http://localhost/api/synthetic", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ useAiChat: true }) });
    expect((await ai(request, params("8"))).status).toBe(403);
    expect(mocks.aiChat).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("retains the archived detail and list with original stamped measurements and access guard", async () => {
    const a = await read(req("GET"), params("8"));
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual(study);
    const b = await list(req("GET"), params("25"));
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual({ analyses: [study.analysis] });
    mocks.canAccessPatient.mockResolvedValue(false);
    expect((await read(req("GET"), params("8"))).status).toBe(403);
    expect((await list(req("GET"), params("25"))).status).toBe(403);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
