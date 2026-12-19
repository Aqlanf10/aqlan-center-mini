import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(), evaluateOrthoPermission: vi.fn(), saveOrthoWorkspaceRecord: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/ortho-privacy-server", async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), evaluateOrthoPermission: mocks.evaluateOrthoPermission,
}));
vi.mock("@/lib/ortho-workspace-store", async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), saveOrthoWorkspaceRecord: mocks.saveOrthoWorkspaceRecord,
}));
import { POST } from "@/app/api/ortho/workspace/[patientId]/route";

const session = { role: "doctor", username: "synthetic-clinician" };
const access = { permissions: { "records.edit": true, "photos.view": true, "measurements.perform": true } };
const ctx = () => ({ params: Promise.resolve({ patientId: "7" }) });
const req = (json: unknown, url = "?orthoCaseId=5") => new NextRequest(
  `http://localhost/api/ortho/workspace/7${url}`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) },
);
const command = { expectedRevision: 0, operation: "append-ceph-draft", trace: { documentId: 3 } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireSession.mockResolvedValue(session);
  mocks.evaluateOrthoPermission.mockResolvedValue({ allowed: true, access });
  mocks.saveOrthoWorkspaceRecord.mockResolvedValue({ ok: true, draftId: "mini-ceph-synthetic", record: { revision: 1 } });
});

describe("Mini ceph draft command route", () => {
  it("requires clinician role and the scoped tracing grants before storage", async () => {
    mocks.requireSession.mockResolvedValueOnce({ ...session, role: "reception" });
    expect((await POST(req(command), ctx())).status).toBe(403);
    expect(mocks.evaluateOrthoPermission).not.toHaveBeenCalled();
    mocks.evaluateOrthoPermission.mockResolvedValueOnce({ allowed: false, access: null });
    expect((await POST(req(command), ctx())).status).toBe(403);
    expect(mocks.saveOrthoWorkspaceRecord).not.toHaveBeenCalled();
  });
  it("rejects an intake or missing case and requires a revision", async () => {
    expect((await POST(req(command, ""), ctx())).status).toBe(400);
    expect((await POST(req({ ...command, expectedRevision: undefined }), ctx())).status).toBe(422);
    expect(mocks.saveOrthoWorkspaceRecord).not.toHaveBeenCalled();
  });
  it("rechecks authority in the transaction and returns only the saved identifier and revision", async () => {
    const res = await POST(req(command), ctx());
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ ok: true, revision: 1, draftId: "mini-ceph-synthetic" });
    expect(mocks.evaluateOrthoPermission).toHaveBeenCalledWith(session,
      { permission: "measurements.perform", section: "ceph", field: "previousPhotos" }, { patientId: 7, orthoCaseId: 5 });
    const [patient, changes, actor, revision, options] = mocks.saveOrthoWorkspaceRecord.mock.calls[0];
    expect([patient, changes, actor, revision]).toEqual([7, {}, session.username, 0]);
    expect(options.cephDraft).toEqual({ input: command.trace });
    mocks.evaluateOrthoPermission.mockResolvedValueOnce({ allowed: false, access: null });
    await expect(options.authorize("tx")).resolves.toBe(false);
  });
});
