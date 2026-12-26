import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  failInsert: true,
  filePresent: false,
  concurrentReferencePending: false,
  query: vi.fn(),
  txQuery: vi.fn(),
  release: vi.fn(),
  putFile: vi.fn(),
  removeFileByKey: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: 7, username: "synthetic", role: "doctor", expiresAt: Date.now() + 60_000 }),
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  getOrthoCase: async () => ({ patientId: 8, responsibleDoctorName: "Synthetic" }),
  getPool: () => ({ query: state.query, connect: async () => ({ query: state.txQuery, release: state.release }) }),
  recordAudit: vi.fn(),
}));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: async () => true }));
vi.mock("@/lib/ortho-privacy-db", () => ({
  resolveSessionOrthoPermissions: async () => ({ isOwner: false, permissions: { "ortho.module.access": true, "ortho.photo.edit": true } }),
  logOrthoPrivacyAudit: vi.fn(),
}));
vi.mock("@/lib/ortho-privacy-server", () => ({ NO_STORE_HEADERS: { "Cache-Control": "private, no-store" } }));
vi.mock("@/lib/ortho-adjustment-photos-db", () => ({
  getAdjustmentLock: async () => null,
  linkAdjustmentPhoto: vi.fn(),
  resolveActiveVisitIdForPatient: async () => null,
}));
vi.mock("@/lib/ortho-workspace-db", () => ({ findAdjustmentPhotoByDocumentId: async () => null }));
vi.mock("@/lib/ortho-media-verify", () => ({
  verifyDerivedImageDataUrl: () => ({ ok: true, bytes: Buffer.from("synthetic image bytes"), ext: "png", mimeType: "image/png" }),
}));
vi.mock("@/lib/image-decode", () => ({ verifyAndDecodeUploadedMedia: async () => ({ ok: true, width: 1, height: 1 }) }));
vi.mock("@/lib/files", () => ({ putFile: state.putFile, removeFileByKey: state.removeFileByKey }));

import { POST } from "@/app/api/ortho/[id]/media/derived/route";

beforeEach(() => {
  vi.clearAllMocks();
  state.failInsert = true; state.filePresent = false; state.concurrentReferencePending = false;
  state.putFile.mockImplementation(async () => {
    state.filePresent = true;
    // Same-key upload deduplicated these bytes but has not committed its
    // reference (possibly from another module) when the failing request rolls back.
    state.concurrentReferencePending = true;
    return { key: "shared-key", sha256: "shared-hash", sizeBytes: 21, deduplicated: false };
  });
  state.query.mockResolvedValue({ rows: [{ c: 0 }] });
  state.txQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("INSERT INTO patient_documents")) {
      if (state.failInsert) throw new Error("synthetic insert refusal");
      return { rows: [{ id: 31 }] };
    }
    return { rows: [] };
  });
  state.removeFileByKey.mockImplementation(async () => { state.filePresent = false; return true; });
});
const submit = () => POST(new Request("http://localhost/api/ortho/4/media/derived", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dataUrl: "synthetic", baseName: "synthetic" }),
}), { params: Promise.resolve({ id: "4" }) });

it("does not unlink content-addressed bytes after a failed derived-media transaction", async () => {
  const response = await submit();
  expect(response.status).toBe(500);
  expect(state.txQuery).toHaveBeenCalledWith("ROLLBACK");
  expect(state.concurrentReferencePending).toBe(true);
  expect(state.removeFileByKey).not.toHaveBeenCalled();
  expect(state.filePresent).toBe(true);
});

it("keeps successful derived upload response and bytes", async () => {
  state.failInsert = false;
  const response = await submit();
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ documentId: 31, url: "/api/documents/31" });
  expect(state.txQuery).toHaveBeenCalledWith("COMMIT");
  expect(state.removeFileByKey).not.toHaveBeenCalled();
  expect(state.filePresent).toBe(true);
});
