import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createDefaultOrthoWorkspace } from "../lib/ortho-workspace-types";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";

const stub = vi.hoisted(() => ({
  session: vi.fn(), refresh: vi.fn(), staff: vi.fn(), owned: vi.fn(), load: vi.fn(), save: vi.fn(),
  getPatient: vi.fn(), cases: vi.fn(), documents: vi.fn(), download: vi.fn(), bytes: vi.fn(), audit: vi.fn(),
}));
vi.mock("../lib/session", () => ({ requireSession: stub.session, revalidateSessionInTransaction: stub.refresh }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: stub.owned }));
vi.mock("../lib/db", () => ({
  findUserByUsername: stub.staff, getPatient: stub.getPatient, getSettingsSafe: async () => ({}), listPatientOrthoCases: stub.cases,
  listPatientDocuments: stub.documents, getDocumentForDownload: stub.download, insertAuditRow: stub.audit,
  getPool: () => ({ connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) }),
  CLINIC_TIME_ZONE: "Asia/Aden", recordAudit: async () => {},
}));
vi.mock("../lib/files", () => ({ readFileByKey: stub.bytes }));
vi.mock("../lib/ortho-workspace-store", async original => ({
  ...await original<typeof import("../lib/ortho-workspace-store")>(), loadOrthoWorkspaceRecord: stub.load,
  saveOrthoWorkspaceRecord: stub.save, orthoWorkspaceCaseBelongsToPatient: async () => true,
}));
import { GET, PUT } from "../app/api/ortho/workspace/[patientId]/route";
import { POST } from "../app/api/ortho/presentation/[patientId]/route";

const path = "https://clinic.test/api/ortho/workspace/44?orthoCaseId=5";
const context = { params: Promise.resolve({ patientId: "44" }) };
function doctor(staffAccessOverrides: Record<string, boolean> = {}): SessionPayload {
  return { userId: 21, username: "synthetic", role: "doctor", expiresAt: Date.now() + 60000, staffAccessOverrides };
}
function record() {
  const current = createDefaultOrthoWorkspace(44, 5);
  current.clinicalExam.teeth = { "11": { fdi: 11, dentition: "permanent", status: "present", widthMm: null, note: "protected-fdi" } };
  current.orthoCoreCase = {
    clinicalExam: { fdiChart: { "11": "protected-fdi" }, examiner: "synthetic" },
    media: [{ id: "photo-97", originalUrl: "/api/documents/97", derivedUrl: "/api/documents/98" }],
    problems: [{ id: "p1", evidenceLinks: [{ type: "exam", label: "ordinary exam" }, { type: "media", label: "photo-97" }] }],
    sessions: [{ id: "v1", photoIds: ["photo-97"], proceduresDone: "ordinary procedure" }],
    timeline: [{ id: "m1", category: "media", summaryEn: "photo-97" }],
  };
  return current;
}
function present(format: "pdf" | "pptx", selectedMediaIds: string[]) {
  return POST(new NextRequest("https://clinic.test/api/ortho/presentation/44", { method: "POST",
    body: JSON.stringify({ format, orthoCaseId: 5, selectedMediaIds }) }), context);
}
beforeEach(() => {
  vi.resetAllMocks();
  stub.session.mockResolvedValue(doctor());
  stub.refresh.mockImplementation(async session => session);
  stub.staff.mockResolvedValue({ id: 21, role: "doctor", isActive: true, permissions: {
    canViewXrays: true, canUploadXrays: true, canEditPatient: true, canEditPlans: true, canViewPlans: true,
  } });
  stub.owned.mockResolvedValue(true);
  stub.load.mockResolvedValue(record());
  stub.save.mockImplementation(async (_id, incoming, _actor, _rev, options) => await options.authorize({} as DbClient)
    ? { ok: true, record: { ...record(), ...incoming } } : { ok: false, status: 403 });
  stub.getPatient.mockResolvedValue({ id: 44, patientNumber: "SYN-44", fullName: "Synthetic Patient" });
  stub.cases.mockResolvedValue([{ id: 5, adjustments: [] }]);
});

it("hides denied photos, their authored references and both FDI charts while retaining an ordinary exam", async () => {
  const original = await (await GET(new NextRequest(path), context)).json();
  expect(original.workspace.orthoCoreCase.media[0].derivedUrl).toBe("/api/documents/98");
  expect(original.workspace.clinicalExam.teeth["11"]).toBeDefined();
  stub.session.mockResolvedValue(doctor({ "clinical.documents.view": false, "clinical.chart.view": false }));
  const result = await (await GET(new NextRequest(path), context)).json();
  expect(JSON.stringify(result)).not.toMatch(/photo-97|documents\/9[78]|protected-fdi/);
  expect(result.workspace.orthoCoreCase.clinicalExam.examiner).toBe("synthetic");
  expect(result.workspace.orthoCoreCase.problems[0].evidenceLinks).toEqual([{ type: "exam", label: "ordinary exam" }]);
  const write = await PUT(new NextRequest(path, { method: "PUT", body: JSON.stringify({
    expectedRevision: result.workspace.revision, workspace: result.workspace,
  }) }), context);
  expect(write.status).toBe(200);
  expect(JSON.stringify(await write.json())).not.toMatch(/photo-97|documents\/9[78]|protected-fdi/);
  const stored = stub.save.mock.calls[0][1];
  expect(stored.clinicalExam.teeth).toEqual(record().clinicalExam.teeth);
  expect(stored.orthoCoreCase).toMatchObject(record().orthoCoreCase!);
});

it.each(["pdf", "pptx"] as const)("blocks selected %s photos before resolving document identities on preview revocation", async format => {
  stub.session.mockResolvedValue(doctor({ "clinical.documents.view": false, "clinical.documents.upload": true }));
  expect((await present(format, ["doc-97"])).status).toBe(403);
  expect(stub.documents).not.toHaveBeenCalled();
  expect(stub.download).not.toHaveBeenCalled();
  expect(stub.bytes).not.toHaveBeenCalled();
  expect(stub.audit).not.toHaveBeenCalled();
  expect((await present(format, [])).status).toBe(200);
});

it("rechecks current preview and upload in the transaction before export and workspace save", async () => {
  const doc = { id: 97, patientId: 44, isImage: true, removedAt: null, orthoCaseId: 5 };
  stub.documents.mockResolvedValue([doc]);
  stub.download.mockResolvedValue({ document: doc, storageKey: "synthetic" });
  stub.refresh.mockResolvedValue(doctor({ "clinical.documents.view": false }));
  expect((await present("pdf", ["doc-97"])).status).toBe(403);
  expect(stub.audit).not.toHaveBeenCalled();
  stub.refresh.mockResolvedValue(doctor({ "clinical.documents.upload": false }));
  expect((await PUT(new NextRequest(path, { method: "PUT", body: JSON.stringify({
    expectedRevision: 0, workspace: { orthoCaseId: 5, orthoCoreCase: { media: [{ id: "photo-authored" }] } },
  }) }), context)).status).toBe(403);
});
