import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeCapturePhase, sniffAdjustmentImageType } from "@/lib/ortho-adjustment-photos";

const mocks = vi.hoisted(() => ({
  session: null as null | { userId: number; username: string; role: string; expiresAt: number },
  available: true,
  adj: {
    id: 12,
    case_id: 4,
    patient_id: 9,
    done_on: "2026-12-20",
    visit_id: 77,
    is_draft: false,
    performing_doctor: "dr_syn",
    recorded_by: "dr_syn",
    responsible_doctor_name: "د. تجريبي",
  } as Record<string, unknown> | null,
  lock: null as null | { locked: boolean; approvedBy: string; approvedAt: string; reopenedBy: string | null; reopenedAt: string | null; reopenReason: string | null; adjustmentId: number },
  canAccess: true,
  permAllowed: true,
  permEdit: true,
  staff: { isActive: true, role: "doctor", isOwner: false } as Record<string, unknown> | null,
  recordAudit: vi.fn(),
  putFile: vi.fn(),
  removeFileByKey: vi.fn(),
  listPhotos: vi.fn(),
  setLock: vi.fn(),
  findDup: vi.fn(),
  verifyParent: vi.fn(),
  linkPhoto: vi.fn(),
  poolQuery: vi.fn(),
  clientQuery: vi.fn(),
  clientRelease: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => mocks.session) }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: vi.fn(async () => ({
    isVerifiedOwner: Boolean(mocks.staff?.isOwner),
    boundOwnerUserId: mocks.staff?.isOwner ? (mocks.session?.userId ?? null) : null,
  })),
}));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: vi.fn(async () => mocks.canAccess) }));
vi.mock("@/lib/ortho-privacy-server", async (orig) => {
  const actual = await orig<typeof import("@/lib/ortho-privacy-server")>();
  return {
    ...actual,
    evaluateOrthoPermission: vi.fn(async () => ({
      allowed: mocks.permAllowed,
      access: mocks.permAllowed ? { permissions: { "photos.edit": mocks.permEdit } } : null,
      reason: mocks.permAllowed ? "ok" : "clinical_permission_denied",
    })),
  };
});
vi.mock("@/lib/db", () => ({
  recordAudit: mocks.recordAudit,
  findUserByUsername: vi.fn(async () => mocks.staff),
  getPool: () => ({
    query: mocks.poolQuery,
    connect: async () => ({ query: mocks.clientQuery, release: mocks.clientRelease }),
  }),
}));
vi.mock("@/lib/files", () => ({
  putFile: mocks.putFile,
  removeFileByKey: mocks.removeFileByKey,
}));
vi.mock("@/lib/ortho-adjustment-photos-db", () => ({
  orthoAdjustmentPhotosAvailable: vi.fn(async () => mocks.available),
  getAdjustmentContext: vi.fn(async () => mocks.adj),
  getAdjustmentLock: vi.fn(async () => mocks.lock),
  listAdjustmentPhotos: mocks.listPhotos,
  setAdjustmentLock: mocks.setLock,
  findIdempotentAdjustmentPhoto: mocks.findDup,
  verifyParentPhotoBelongsToAdjustment: mocks.verifyParent,
  linkAdjustmentPhoto: mocks.linkPhoto,
}));

import { GET, PATCH, POST as POST_PHOTO } from "@/app/api/ortho/adjustments/[id]/photos/route";
import { POST as POST_APPROVAL } from "@/app/api/ortho/adjustments/[id]/approval/route";

const JPEG_BYTES = Buffer.from(
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKIBMPP/2Q==",
  "base64",
);
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNImXYCAAMkAcN1SEkVAAAAAElFTkSuQmCC",
  "base64",
);
const ctx = (id = "12") => ({ params: Promise.resolve({ id }) });

describe("ortho-adjustment-photos pure helpers", () => {
  it("normalizes capture phases and sniffs JPEG/PNG/WebP magic bytes", () => {
    expect(normalizeCapturePhase("before_procedure")).toBe("before_procedure");
    expect(normalizeCapturePhase("during_procedure")).toBe("during_procedure");
    expect(normalizeCapturePhase("unknown_value")).toBe("general");
    expect(sniffAdjustmentImageType(JPEG_BYTES)).toEqual({ ext: "jpg", mimeType: "image/jpeg" });
    expect(sniffAdjustmentImageType(PNG_BYTES)).toEqual({ ext: "png", mimeType: "image/png" });
    expect(sniffAdjustmentImageType(Buffer.from("RIFF1234WEBP"))).toEqual({ ext: "webp", mimeType: "image/webp" });
    expect(sniffAdjustmentImageType(Buffer.from("NOT_AN_IMAGE"))).toBeNull();
  });
});

describe("/api/ortho/adjustments/[id]/photos & /approval", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session = { userId: 3, username: "dr_syn", role: "doctor", expiresAt: Date.now() + 60_000 };
    mocks.available = true;
    mocks.canAccess = true;
    mocks.permAllowed = true;
    mocks.permEdit = true;
    mocks.lock = null;
    mocks.staff = { isActive: true, role: "doctor", isOwner: false };
    mocks.listPhotos.mockResolvedValue([]);
    mocks.findDup.mockResolvedValue(null);
    mocks.putFile.mockResolvedValue({ key: "k1", sha256: "h1", sizeBytes: 6, deduplicated: false });
    mocks.linkPhoto.mockResolvedValue(99);
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("INSERT INTO patient_documents")) return { rows: [{ id: 501 }] };
      return { rows: [] };
    });
    mocks.poolQuery.mockResolvedValue({ rows: [{ id: 99, document_id: 501 }] });
  });

  it("returns 401 unauthenticated and 403 for non-clinical roles", async () => {
    mocks.session = null;
    expect((await GET(new Request("http://localhost/api/ortho/adjustments/12/photos"), ctx())).status).toBe(401);
    expect((await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) }), ctx())).status).toBe(401);

    mocks.session = { userId: 5, username: "rec_syn", role: "reception", expiresAt: Date.now() + 60_000 };
    expect((await GET(new Request("http://localhost/api/ortho/adjustments/12/photos"), ctx())).status).toBe(403);
    expect((await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) }), ctx())).status).toBe(403);
  });

  it("returns 503 when staged adjustment photos migration is not yet applied", async () => {
    mocks.available = false;
    const res = await GET(new Request("http://localhost/api/ortho/adjustments/12/photos"), ctx());
    expect(res.status).toBe(503);
    expect((await res.json()).enabled).toBe(false);
    expect((await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) }), ctx())).status).toBe(503);
  });

  it("returns 403 when evaluateOrthoPermission denies photos.view / photos.capture / photos.upload / photos.edit", async () => {
    mocks.permAllowed = false;
    expect((await GET(new Request("http://localhost/api/ortho/adjustments/12/photos"), ctx())).status).toBe(403);

    const fd = new FormData();
    fd.set("file", new File([JPEG_BYTES], "test.jpg", { type: "image/jpeg" }));
    expect((await POST_PHOTO(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "POST", body: fd }), ctx())).status).toBe(403);
    expect((await PATCH(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ photoId: 99, caption: "x" }) }), ctx())).status).toBe(403);
  });

  it("rejects non-image uploads with 415 and locked adjustments with 409", async () => {
    const badFd = new FormData();
    badFd.set("file", new File([Buffer.from("not image")], "evil.txt", { type: "image/jpeg" }));
    expect((await POST_PHOTO(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "POST", body: badFd }), ctx())).status).toBe(415);

    mocks.lock = {
      adjustmentId: 12,
      locked: true,
      approvedBy: "admin_syn",
      approvedAt: "2026-12-20T08:00:00.000Z",
      reopenedBy: null,
      reopenedAt: null,
      reopenReason: null,
    };
    const okFd = new FormData();
    okFd.set("file", new File([JPEG_BYTES], "ok.jpg", { type: "image/jpeg" }));
    expect((await POST_PHOTO(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "POST", body: okFd }), ctx())).status).toBe(409);
  });

  it.each(["locked after upload", "insert failed"] as const)(
    "preserves content-addressed bytes for a concurrent reference when %s",
    async (outcome) => {
      let filePresent = false;
      let concurrentReferencePending = false;
      mocks.putFile.mockImplementationOnce(async () => {
        filePresent = true;
        // A different upload already deduplicates to the same physical file,
        // but its expense/document row has not committed yet.
        concurrentReferencePending = true;
        if (outcome === "locked after upload") mocks.lock = {
          adjustmentId: 12, locked: true, approvedBy: "admin_syn",
          approvedAt: "2026-12-20T08:00:00.000Z", reopenedBy: null,
          reopenedAt: null, reopenReason: null,
        };
        return { key: "shared-key", sha256: "shared-hash", sizeBytes: JPEG_BYTES.length, deduplicated: false };
      });
      mocks.poolQuery.mockResolvedValue({ rows: [{ c: 0 }] });
      mocks.removeFileByKey.mockImplementationOnce(async () => { filePresent = false; return true; });
      if (outcome === "insert failed") mocks.clientQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("INSERT INTO patient_documents")) throw new Error("synthetic insert refusal");
        return { rows: [] };
      });
      const fd = new FormData();
      fd.set("file", new File([JPEG_BYTES], "shared.jpg", { type: "image/jpeg" }));
      const response = await POST_PHOTO(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "POST", body: fd }), ctx());
      expect(response.status).toBe(outcome === "locked after upload" ? 409 : 500);
      expect(mocks.clientQuery).toHaveBeenCalledWith("ROLLBACK");
      expect(concurrentReferencePending).toBe(true);
      expect(mocks.removeFileByKey).not.toHaveBeenCalled();
      expect(filePresent).toBe(true);
    },
  );

  it("uploads a valid JPEG photo (201), updates metadata via PATCH (200), and audits both", async () => {
    const fd = new FormData();
    fd.set("file", new File([JPEG_BYTES], "ok.jpg", { type: "image/jpeg" }));
    fd.set("photoView", "intraoral_frontal");
    fd.set("capturePhase", "after_procedure");
    fd.set("caption", "لقطة تجريبية");
    fd.set("clientUploadKey", "syn-key-1");

    const postRes = await POST_PHOTO(new Request("http://localhost/api/ortho/adjustments/12/photos", { method: "POST", body: fd }), ctx());
    expect(postRes.status).toBe(201);
    const body = await postRes.json();
    expect(body.documentId).toBe(501);
    expect(body.capturePhase).toBe("after_procedure");
    expect(mocks.recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: "ortho.adjustment",
      details: expect.objectContaining({ subAction: "ortho.adjustment.photo_upload" }),
    }));

    const patchRes = await PATCH(new Request("http://localhost/api/ortho/adjustments/12/photos", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ photoId: 99, capturePhase: "before_procedure", caption: "تحديث" }),
    }), ctx());
    expect(patchRes.status).toBe(200);
  });

  it("enforces sessions.approve and owner-only records.reopen on /approval", async () => {
    mocks.permAllowed = false;
    const deniedApprove = await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    }), ctx());
    expect(deniedApprove.status).toBe(403);
    expect(mocks.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "ortho.access_denied" }));

    const deniedReopen = await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reopen", reason: "مراجعة مطلوبة" }),
    }), ctx());
    expect(deniedReopen.status).toBe(403);

    mocks.permAllowed = true;
    const okApprove = await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    }), ctx());
    expect(okApprove.status).toBe(200);
    expect(mocks.setLock).toHaveBeenCalledWith(expect.objectContaining({ adjustmentId: 12, locked: true }));

    mocks.staff = { isActive: true, role: "admin", isOwner: true };
    const badReason = await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reopen", reason: "no" }),
    }), ctx());
    expect(badReason.status).toBe(400);

    const okReopen = await POST_APPROVAL(new Request("http://localhost/api/ortho/adjustments/12/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reopen", reason: "تصحيح زاوية الصورة" }),
    }), ctx());
    expect(okReopen.status).toBe(200);
    expect(mocks.setLock).toHaveBeenCalledWith(expect.objectContaining({ adjustmentId: 12, locked: false }));
  });
});
