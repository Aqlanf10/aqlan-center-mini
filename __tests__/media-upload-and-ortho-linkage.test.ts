import { describe, expect, it, vi, beforeAll, beforeEach } from "vitest";
import {
  contentMatchesMimeType,
  detectUploadContentType,
  resolveVerifiedUpload,
} from "../lib/magic-bytes";
import { imageSize } from "../lib/imageSize";
import { convertBmpToLosslessPngPreview } from "../lib/bmp-to-png";
import {
  buildOrthoCorePatientCase,
  buildPreviousCasesMedia,
  buildUnlinkedPatientMedia,
  type LivePatientDocument,
} from "../components/ortho/orthocore/utils/caseAdapter";

function makeValidWebp(width = 16, height = 12, oddUnpadded = false): Buffer {
  // Minimal valid VP8X WebP header (30 bytes; optionally 29 bytes odd-length unpadded)
  const payloadLen = oddUnpadded ? 21 : 22;
  const buf = Buffer.alloc(8 + payloadLen);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(oddUnpadded ? payloadLen + 1 : payloadLen, 4);
  buf.write("WEBPVP8X", 8, "latin1");
  buf.writeUInt32LE(10, 16); // VP8X chunk size
  // 24-bit (width - 1) at offset 24, (height - 1) at offset 27 (if enough room)
  if (buf.length >= 30) {
    const w = width - 1;
    const h = height - 1;
    buf[24] = w & 0xff;
    buf[25] = (w >> 8) & 0xff;
    buf[26] = (w >> 16) & 0xff;
    buf[27] = h & 0xff;
    buf[28] = (h >> 8) & 0xff;
    buf[29] = (h >> 16) & 0xff;
  }
  return buf;
}

function makeValidBmp24(width = 4, height = 3): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const buf = Buffer.alloc(54 + pixelBytes);
  buf[0] = 0x42; // B
  buf[1] = 0x4d; // M
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10); // pixel data offset
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bpp
  buf.writeUInt32LE(0, 30); // BI_RGB
  buf.writeUInt32LE(pixelBytes, 34);
  // Fill deterministic synthetic BGR pixels
  for (let i = 54; i < buf.length; i++) buf[i] = (i * 37) & 0xff;
  return buf;
}

function makeIsoBmff(brand: string): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write("ftyp", 4, "ascii");
  buf.write(brand, 8, "ascii");
  buf.writeUInt32BE(0, 12);
  buf.write(brand, 16, "ascii");
  buf.write("mif1", 20, "ascii");
  return buf;
}

function makeValidTiff(width = 320, height = 240): Buffer {
  const buf = Buffer.alloc(64);
  buf[0] = 0x49;
  buf[1] = 0x49;
  buf[2] = 0x2a;
  buf[3] = 0x00;
  buf.writeUInt32LE(8, 4); // IFD at offset 8
  buf.writeUInt16LE(2, 8); // 2 entries
  // Entry 1: tag 256 (ImageWidth), type 4 (LONG), count 1, value width
  buf.writeUInt16LE(256, 10);
  buf.writeUInt16LE(4, 12);
  buf.writeUInt32LE(1, 14);
  buf.writeUInt32LE(width, 18);
  // Entry 2: tag 257 (ImageLength), type 4 (LONG), count 1, value height
  buf.writeUInt16LE(257, 22);
  buf.writeUInt16LE(4, 24);
  buf.writeUInt32LE(1, 26);
  buf.writeUInt32LE(height, 30);
  return buf;
}

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 100, 0, 0, 0, 80, 8, 2, 0, 0, 0]),
  Buffer.alloc(12, 0),
]);

const VALID_PDF_20 = Buffer.from("\xef\xbb\xbf%PDF-2.0\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");

describe("Unified magic-byte upload resolver (double extensions, generic/empty/mismatched MIME, formats, security)", () => {
  it("accepts real WebP (.jpg.webp) with image/webp, empty MIME, octet-stream, or declared image/jpeg and stores canonical image/webp", () => {
    const webp = makeValidWebp(640, 480);
    expect(imageSize(webp)).toEqual({ width: 640, height: 480 });

    for (const declaredMime of ["image/webp", "", "application/octet-stream", "image/jpeg", "IMAGE/JPEG; charset=binary"]) {
      const res = resolveVerifiedUpload({ bytes: webp, declaredMime, maxBytes: 1024 * 1024 });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.mimeType).toBe("image/webp");
        expect(res.extension).toBe("webp");
        expect(res.isImage).toBe(true);
      }
    }

    // Odd-length unpadded WebP is also accepted safely
    const oddWebp = makeValidWebp(16, 12, true);
    const oddRes = resolveVerifiedUpload({ bytes: oddWebp, declaredMime: "", maxBytes: 1024 * 1024 });
    expect(oddRes.ok).toBe(true);
    if (oddRes.ok) expect(oddRes.mimeType).toBe("image/webp");
  });

  it("supports clinical/mobile formats (BMP, TIFF, AVIF, HEIC, PDF 2.0) and separates lossless BMP preview from original diagnostic bytes", () => {
    const bmp = makeValidBmp24(12, 9);
    const bmpRes = resolveVerifiedUpload({ bytes: bmp, declaredMime: "application/octet-stream", maxBytes: 1024 * 1024 });
    expect(bmpRes).toMatchObject({ ok: true, mimeType: "image/bmp", extension: "bmp", isImage: true });
    expect(imageSize(bmp)).toEqual({ width: 12, height: 9 });

    // Lossless BMP -> PNG preview keeps exact pixel dimensions without mutating the original buffer
    const bmpBefore = Buffer.from(bmp);
    const previewPng = convertBmpToLosslessPngPreview(bmp);
    expect(previewPng).not.toBeNull();
    expect(contentMatchesMimeType(previewPng!, "image/png")).toBe(true);
    expect(imageSize(previewPng!)).toEqual({ width: 12, height: 9 });
    expect(bmp.equals(bmpBefore)).toBe(true);

    const tiff = makeValidTiff(1024, 768);
    expect(detectUploadContentType(tiff)).toMatchObject({ mimeType: "image/tiff", extension: "tif" });
    expect(imageSize(tiff)).toEqual({ width: 1024, height: 768 });

    expect(detectUploadContentType(makeIsoBmff("avif"))).toMatchObject({ mimeType: "image/avif", extension: "avif" });
    expect(detectUploadContentType(makeIsoBmff("heic"))).toMatchObject({ mimeType: "image/heic", extension: "heic" });
    expect(detectUploadContentType(VALID_PDF_20)).toMatchObject({ mimeType: "application/pdf", extension: "pdf" });
  });

  it("strictly rejects spoofed, executable, HTML/SVG, oversized, empty, and cross-category files", () => {
    expect(resolveVerifiedUpload({ bytes: Buffer.alloc(0), declaredMime: "image/png", maxBytes: 1024 }).ok).toBe(false);
    expect(resolveVerifiedUpload({ bytes: VALID_PNG, declaredMime: "image/png", maxBytes: 10 }).ok).toBe(false);
    expect(resolveVerifiedUpload({ bytes: Buffer.from("<html><script>alert(1)</script></html>"), declaredMime: "image/webp", maxBytes: 1024 }).ok).toBe(false);
    expect(resolveVerifiedUpload({ bytes: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), declaredMime: "image/svg+xml", maxBytes: 1024 }).ok).toBe(false);
    expect(resolveVerifiedUpload({ bytes: Buffer.from("#!/bin/sh\necho pwn"), declaredMime: "application/octet-stream", maxBytes: 1024 }).ok).toBe(false);
    // Cross-category spoofing: real PDF claiming image/png -> rejected!
    expect(resolveVerifiedUpload({ bytes: VALID_PDF_20, declaredMime: "image/png", maxBytes: 1024 }).ok).toBe(false);
    // Cross-category spoofing: real PNG claiming application/pdf -> rejected!
    expect(resolveVerifiedUpload({ bytes: VALID_PNG, declaredMime: "application/pdf", maxBytes: 1024 }).ok).toBe(false);
    // Dangerous declared MIME even if bytes look like PNG -> rejected!
    expect(resolveVerifiedUpload({ bytes: VALID_PNG, declaredMime: "text/html", maxBytes: 1024 }).ok).toBe(false);
  });
});

import { createDefaultOrthoWorkspace } from "../lib/ortho-workspace-types";

describe("Unified Patient File <-> Ortho Studio media adapter (no guessing, strict case isolation)", () => {
  const unlinkedOldXray: LivePatientDocument = {
    id: 101,
    kind: "xray",
    title: "أشعة سيفالو قديمة غير مصنفة",
    mimeType: "image/bmp",
    takenOn: "2025-05-01",
    uploadedAt: "2025-05-01T08:00:00Z",
    uploadedBy: "reception_a",
    orthoCaseId: null,
    adjustmentId: null,
    photoStage: null,
    photoView: null,
    width: 1200,
    height: 900,
  };
  const currentCaseCeph: LivePatientDocument = {
    id: 102,
    kind: "xray",
    title: "Lateral Ceph T0",
    mimeType: "image/webp",
    takenOn: "2026-12-20",
    uploadedAt: "2026-12-20T09:00:00Z",
    uploadedBy: "dr_ortho",
    orthoCaseId: 50,
    adjustmentId: null,
    photoStage: "initial",
    photoView: "lateral_ceph",
    width: 1600,
    height: 1200,
  };
  const currentCaseUnclassified: LivePatientDocument = {
    id: 103,
    kind: "xray",
    title: "سيفالو بدون تصنيف صريح",
    mimeType: "image/png",
    takenOn: "2026-12-21",
    uploadedAt: "2026-12-21T09:00:00Z",
    uploadedBy: "dr_ortho",
    orthoCaseId: 50,
    adjustmentId: null,
    photoStage: null,
    photoView: null,
    width: 1600,
    height: 1200,
  };
  const previousCasePhoto: LivePatientDocument = {
    id: 104,
    kind: "photo",
    title: "صورة من حالة سابقة",
    mimeType: "image/jpeg",
    takenOn: "2024-01-10",
    uploadedAt: "2024-01-10T09:00:00Z",
    uploadedBy: "dr_ortho",
    orthoCaseId: 49,
    adjustmentId: null,
    photoStage: "debond",
    photoView: "extraoral_smile",
    width: 800,
    height: 600,
  };

  it("exposes ONLY unlinked photo/xray image attachments (excluding consent, report, other, and PDFs) without mixing previous cases", () => {
    const unlinkedWebpPhoto: LivePatientDocument = {
      id: 105, kind: "photo", title: "صورة أمامية WebP", mimeType: "image/webp",
      takenOn: "2026-10-01", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedJpegPhoto: LivePatientDocument = {
      id: 106, kind: "photo", title: "صورة ابتسامة JPEG", mimeType: "image/jpeg",
      takenOn: "2026-10-02", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedTiffXray: LivePatientDocument = {
      id: 107, kind: "xray", title: "بانوراما TIFF", mimeType: "image/tiff",
      takenOn: "2026-10-03", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedHeicPhoto: LivePatientDocument = {
      id: 108, kind: "photo", title: "صورة جوال HEIC", mimeType: "image/heic",
      takenOn: "2026-10-04", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedAvifPhoto: LivePatientDocument = {
      id: 109, kind: "photo", title: "صورة AVIF", mimeType: "image/avif",
      takenOn: "2026-10-05", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedConsentImg: LivePatientDocument = {
      id: 110, kind: "consent", title: "إقرار موافقة", mimeType: "image/png",
      takenOn: "2026-10-06", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedReportPdf: LivePatientDocument = {
      id: 111, kind: "report", title: "تقرير مخبري", mimeType: "application/pdf",
      takenOn: "2026-10-07", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedOtherImg: LivePatientDocument = {
      id: 112, kind: "other", title: "مرفق عام", mimeType: "image/jpeg",
      takenOn: "2026-10-08", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };
    const unlinkedXrayPdf: LivePatientDocument = {
      id: 113, kind: "xray", title: "تقرير أشعة PDF", mimeType: "application/pdf",
      takenOn: "2026-10-09", orthoCaseId: null, adjustmentId: null, photoStage: null, photoView: null,
    };

    const unlinked = buildUnlinkedPatientMedia({
      liveDocs: [
        unlinkedOldXray, // image/bmp, xray -> INCLUDED
        unlinkedWebpPhoto, // image/webp, photo -> INCLUDED
        unlinkedJpegPhoto, // image/jpeg, photo -> INCLUDED
        unlinkedTiffXray, // image/tiff, xray -> INCLUDED
        unlinkedHeicPhoto, // image/heic, photo -> INCLUDED
        unlinkedAvifPhoto, // image/avif, photo -> INCLUDED
        unlinkedConsentImg, // consent -> EXCLUDED
        unlinkedReportPdf, // report + pdf -> EXCLUDED
        unlinkedOtherImg, // other -> EXCLUDED
        unlinkedXrayPdf, // xray + pdf -> EXCLUDED
        currentCaseCeph, // already linked -> EXCLUDED
        previousCasePhoto, // previous case -> EXCLUDED
      ],
      canViewPhotos: true,
    });
    expect(unlinked.map((d) => d.id)).toEqual([101, 105, 106, 107, 108, 109]);
    // Respects canViewPhotos permission
    expect(buildUnlinkedPatientMedia({ liveDocs: [unlinkedOldXray], canViewPhotos: false })).toEqual([]);
  });

  it("sets previewUrl for BMP/TIFF/HEIC/HEIF while keeping originalUrl immutable, and never guesses photoView", () => {
    const tiffDoc: LivePatientDocument = {
      id: 120, kind: "xray", title: "OPG TIFF", mimeType: "image/tiff",
      takenOn: "2026-12-22", uploadedAt: "2026-12-22T10:00:00Z", uploadedBy: "dr_ortho",
      orthoCaseId: 50, adjustmentId: null, photoStage: "initial", photoView: "panoramic_opg", width: 2000, height: 1000,
    };
    const heicDoc: LivePatientDocument = {
      id: 121, kind: "photo", title: "Smile HEIC", mimeType: "image/heic",
      takenOn: "2026-12-22", uploadedAt: "2026-12-22T10:00:00Z", uploadedBy: "dr_ortho",
      orthoCaseId: 50, adjustmentId: null, photoStage: "initial", photoView: "extraoral_smile", width: 1200, height: 900,
    };

    const merged = buildOrthoCorePatientCase({
      patientId: 7,
      patientName: "Synthetic Ortho Patient",
      patientCode: "SYN-7",
      record: createDefaultOrthoWorkspace(7),
      liveDocs: [unlinkedOldXray, currentCaseCeph, currentCaseUnclassified, previousCasePhoto, tiffDoc, heicDoc],
      liveCase: { id: 50, status: "active", startDate: "2026-12-01" },
      canViewPhotos: true,
    });

    // Only case #50 docs appear in current case media — NEVER case #49 or unlinked #101
    expect(merged.media.map((m) => m.id)).toEqual(["doc-102", "doc-103", "doc-120", "doc-121"]);
    expect(merged.media[0]).toMatchObject({ viewType: "lateral_ceph", stage: "T0", isUnclassified: false, originalUrl: "/api/documents/102", previewUrl: undefined });
    // Doc #103 has title mentioning "سيفالو" but photoView=null -> MUST NOT guess "lateral_ceph"!
    expect(merged.media[1]).toMatchObject({ viewType: "unclassified", isUnclassified: true });
    // TIFF and HEIC get previewUrl while originalUrl remains the immutable original endpoint
    expect(merged.media[2]).toMatchObject({ originalUrl: "/api/documents/120", previewUrl: "/api/documents/120?variant=preview" });
    expect(merged.media[3]).toMatchObject({ originalUrl: "/api/documents/121", previewUrl: "/api/documents/121?variant=preview" });

    const prevGroups = buildPreviousCasesMedia({
      liveDocs: [unlinkedOldXray, currentCaseCeph, previousCasePhoto],
      liveCases: [
        { id: 49, status: "completed", startDate: "2024-01-01" },
        { id: 50, status: "active", startDate: "2026-12-01" },
      ],
      activeCaseId: 50,
      canViewPhotos: true,
    });
    expect(prevGroups).toHaveLength(1);
    expect(prevGroups[0].orthoCaseId).toBe(49);
    expect(prevGroups[0].media.map((m) => m.id)).toEqual(["doc-104"]);
  });
});

// Route-level authorization & preview separation tests for /api/documents/[id]
const docRouteMocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDocumentForDownload: vi.fn(),
  updateDocumentClassification: vi.fn(),
  removeDocument: vi.fn(),
  recordAudit: vi.fn(),
  readFileByKey: vi.fn(),
  canAccessPatient: vi.fn(),
  evaluateOrthoPermission: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
  needsBrowserPreviewMime: vi.fn(),
  renderSafeImagePreview: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: docRouteMocks.requireSession }));
vi.mock("@/lib/db", () => ({
  getDocumentForDownload: docRouteMocks.getDocumentForDownload,
  updateDocumentClassification: docRouteMocks.updateDocumentClassification,
  removeDocument: docRouteMocks.removeDocument,
  recordAudit: docRouteMocks.recordAudit,
}));
vi.mock("@/lib/files", () => ({ readFileByKey: docRouteMocks.readFileByKey }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: docRouteMocks.canAccessPatient }));
vi.mock("@/lib/ortho-privacy-server", () => ({ evaluateOrthoPermission: docRouteMocks.evaluateOrthoPermission }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: docRouteMocks.hasLiveStaffRolePermission,
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
}));
vi.mock("@/lib/image-decode", () => ({
  needsBrowserPreviewMime: docRouteMocks.needsBrowserPreviewMime,
  renderSafeImagePreview: docRouteMocks.renderSafeImagePreview,
}));

import { GET as getDocumentRoute, PATCH as patchDocumentRoute } from "../app/api/documents/[id]/route";

describe("/api/documents/[id] preview separation and PATCH link/classify authorization", () => {
  const sampleBmp = makeValidBmp24(8, 6);

  beforeEach(() => {
    vi.resetAllMocks();
    docRouteMocks.requireSession.mockResolvedValue({ userId: 1, username: "dr_ortho", role: "doctor" });
    docRouteMocks.canAccessPatient.mockResolvedValue(true);
    docRouteMocks.evaluateOrthoPermission.mockResolvedValue({ allowed: true });
    docRouteMocks.hasLiveStaffRolePermission.mockResolvedValue(true);
    docRouteMocks.readFileByKey.mockResolvedValue(sampleBmp);
    docRouteMocks.needsBrowserPreviewMime.mockImplementation((mime: string | null | undefined) =>
      ["image/bmp", "image/x-ms-bmp", "image/tiff", "image/heic", "image/heif"].includes((mime || "").toLowerCase()),
    );
    docRouteMocks.renderSafeImagePreview.mockImplementation(async (bytes: Buffer, mimeType: string) => {
      if (mimeType === "image/bmp") {
        const png = convertBmpToLosslessPngPreview(bytes);
        return png ? { ok: true, bytes: png, mimeType: "image/png" } : { ok: false, message: "bad bmp" };
      }
      return { ok: true, bytes: VALID_PNG, mimeType: "image/png" };
    });
    docRouteMocks.getDocumentForDownload.mockResolvedValue({
      document: {
        id: 77,
        patientId: 7,
        orthoCaseId: null,
        title: "Ceph Original BMP",
        mimeType: "image/bmp",
        removedAt: null,
        width: null,
        height: null,
      },
      storageKey: "aa/bb/" + "a".repeat(64) + ".bmp",
    });
  });

  it("serves original immutable bytes by default and pixel-exact lossless PNG on ?variant=preview for BMP/TIFF/HEIC", async () => {
    const origRes = await getDocumentRoute(new Request("http://t.invalid/api/documents/77"), { params: Promise.resolve({ id: "77" }) });
    expect(origRes.status).toBe(200);
    expect(origRes.headers.get("content-type")).toBe("image/bmp");
    expect(origRes.headers.get("x-document-variant")).toBe("original");
    expect(Buffer.from(await origRes.arrayBuffer()).equals(sampleBmp)).toBe(true);

    const prevRes = await getDocumentRoute(new Request("http://t.invalid/api/documents/77?variant=preview"), { params: Promise.resolve({ id: "77" }) });
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers.get("content-type")).toBe("image/png");
    expect(prevRes.headers.get("x-document-variant")).toBe("preview");
    const pngBuf = Buffer.from(await prevRes.arrayBuffer());
    expect(contentMatchesMimeType(pngBuf, "image/png")).toBe(true);
    expect(imageSize(pngBuf)).toEqual({ width: 8, height: 6 });

    // Also verifies TIFF/HEIC route through renderSafeImagePreview
    docRouteMocks.getDocumentForDownload.mockResolvedValueOnce({
      document: {
        id: 78, patientId: 7, orthoCaseId: 50, title: "OPG TIFF", mimeType: "image/tiff",
        removedAt: null, width: 320, height: 240,
      },
      storageKey: "aa/bb/" + "b".repeat(64) + ".tif",
    });
    docRouteMocks.readFileByKey.mockResolvedValueOnce(makeValidTiff(320, 240));
    const tiffPrevRes = await getDocumentRoute(new Request("http://t.invalid/api/documents/78?variant=preview"), { params: Promise.resolve({ id: "78" }) });
    expect(tiffPrevRes.status).toBe(200);
    expect(tiffPrevRes.headers.get("content-type")).toBe("image/png");
    expect(tiffPrevRes.headers.get("x-document-variant")).toBe("preview");
    expect(docRouteMocks.renderSafeImagePreview).toHaveBeenCalledWith(expect.any(Buffer), "image/tiff");
  });

  it("denies PATCH classification for non-clinical roles and doctors lacking patient/ortho access without invoking writer", async () => {
    for (const role of ["reception", "assistant", "cashier", "accountant"]) {
      docRouteMocks.requireSession.mockResolvedValue({ userId: 2, username: `syn_${role}`, role });
      const res = await patchDocumentRoute(
        new Request("http://t.invalid/api/documents/77", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orthoCaseId: 50, kind: "xray", photoStage: "initial", photoView: "lateral_ceph" }),
        }),
        { params: Promise.resolve({ id: "77" }) },
      );
      expect(res.status).toBe(403);
      expect(docRouteMocks.updateDocumentClassification).not.toHaveBeenCalled();
    }

    // Doctor without canUploadXrays -> 403
    docRouteMocks.requireSession.mockResolvedValue({ userId: 3, username: "syn_doc", role: "doctor" });
    docRouteMocks.canAccessPatient.mockImplementation(async (_s: unknown, _p: number, perm?: string) => perm !== "canUploadXrays");
    const docDenied = await patchDocumentRoute(
      new Request("http://t.invalid/api/documents/77", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orthoCaseId: 50, kind: "xray", photoStage: "initial", photoView: "lateral_ceph" }),
      }),
      { params: Promise.resolve({ id: "77" }) },
    );
    expect(docDenied.status).toBe(403);
    expect(docRouteMocks.updateDocumentClassification).not.toHaveBeenCalled();
  });

  it("checks ortho permission on found.document.orthoCaseId EVEN WHEN orthoCaseId is omitted from PATCH body", async () => {
    docRouteMocks.getDocumentForDownload.mockResolvedValue({
      document: {
        id: 77,
        patientId: 7,
        orthoCaseId: 88,
        title: "Existing Case Ceph",
        mimeType: "image/png",
        removedAt: null,
        width: 800,
        height: 600,
      },
      storageKey: "aa/bb/" + "c".repeat(64) + ".png",
    });
    docRouteMocks.evaluateOrthoPermission.mockResolvedValue({ allowed: false });

    const res = await patchDocumentRoute(
      new Request("http://t.invalid/api/documents/77", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        // Deliberately omits orthoCaseId!
        body: JSON.stringify({ photoStage: "progress", photoView: "lateral_ceph" }),
      }),
      { params: Promise.resolve({ id: "77" }) },
    );

    expect(res.status).toBe(403);
    expect(docRouteMocks.evaluateOrthoPermission).toHaveBeenCalledWith(
      expect.objectContaining({ username: "dr_ortho" }),
      { anyOfPermissions: ["photos.upload", "photos.edit", "records.edit"] },
      { patientId: 7, orthoCaseId: 88 },
    );
    expect(docRouteMocks.updateDocumentClassification).not.toHaveBeenCalled();
  });

  it("checks ortho permission on BOTH source case and target case when PATCH supplies a different orthoCaseId", async () => {
    docRouteMocks.getDocumentForDownload.mockResolvedValue({
      document: {
        id: 77,
        patientId: 7,
        orthoCaseId: 49,
        title: "Old Case Photo",
        mimeType: "image/png",
        removedAt: null,
        width: 800,
        height: 600,
      },
      storageKey: "aa/bb/" + "d".repeat(64) + ".png",
    });
    docRouteMocks.evaluateOrthoPermission.mockImplementation(
      async (_s: unknown, _p: unknown, ctx: { orthoCaseId?: number }) => ({ allowed: ctx.orthoCaseId === 49 }),
    );

    const res = await patchDocumentRoute(
      new Request("http://t.invalid/api/documents/77", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orthoCaseId: 50, kind: "photo" }),
      }),
      { params: Promise.resolve({ id: "77" }) },
    );

    expect(res.status).toBe(403);
    expect(docRouteMocks.evaluateOrthoPermission).toHaveBeenCalledWith(
      expect.anything(),
      { anyOfPermissions: ["photos.upload", "photos.edit", "records.edit"] },
      { patientId: 7, orthoCaseId: 49 },
    );
    expect(docRouteMocks.evaluateOrthoPermission).toHaveBeenCalledWith(
      expect.anything(),
      { anyOfPermissions: ["photos.upload", "photos.edit", "records.edit"] },
      { patientId: 7, orthoCaseId: 50 },
    );
    expect(docRouteMocks.updateDocumentClassification).not.toHaveBeenCalled();
  });

  it("links & classifies an existing document atomically (passes audit into transaction, NEVER calls standalone recordAudit)", async () => {
    docRouteMocks.updateDocumentClassification.mockResolvedValue({
      ok: true,
      document: { id: 77, orthoCaseId: 50, kind: "xray", photoStage: "initial", photoView: "lateral_ceph", width: 8, height: 6 },
      before: { orthoCaseId: null, kind: "other", photoStage: null, photoView: null },
      after: { orthoCaseId: 50, kind: "xray", photoStage: "initial", photoView: "lateral_ceph" },
    });

    const res = await patchDocumentRoute(
      new Request("http://t.invalid/api/documents/77", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orthoCaseId: 50, kind: "xray", photoStage: "initial", photoView: "lateral_ceph" }),
      }),
      { params: Promise.resolve({ id: "77" }) },
    );
    expect(res.status).toBe(200);
    expect(docRouteMocks.updateDocumentClassification).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 77,
        orthoCaseId: 50,
        kind: "xray",
        photoStage: "initial",
        photoView: "lateral_ceph",
        backfillWidth: 8,
        backfillHeight: 6,
        audit: {
          actor: "dr_ortho",
          actorRole: "doctor",
        },
      }),
    );
    // Standalone post-transaction recordAudit MUST NOT be invoked on PATCH
    expect(docRouteMocks.recordAudit).not.toHaveBeenCalled();
  });
});

describe("Exact JSONB documentHasAnalysisReference and documentHasLockedAdjustment SQL invariants", () => {
  let actualDb: typeof import("../lib/db");

  beforeAll(async () => {
    actualDb = await vi.importActual<typeof import("../lib/db")>("../lib/db");
  }, 30_000);

  it("uses exact JSONB element queries with ZERO LIKE across ceph_analyses, ortho_clinical_workspaces, and ortho_case_workspaces", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return { rows: [] };
      }),
    };

    const result = await actualDb.documentHasAnalysisReference(42, fakeClient as never);
    expect(result).toBe(false);
    expect(calls).toHaveLength(3);

    // Zero approximate LIKE / ILIKE text matching in ANY query
    for (const call of calls) {
      expect(call.sql).not.toMatch(/\bI?LIKE\b/i);
    }

    // 1) ceph_analyses exact check
    expect(calls[0].sql).toContain("FROM ceph_analyses");
    expect(calls[0].sql).toContain("document_id = $1");
    expect(calls[0].sql).toContain("status <> 'discarded'");
    expect(calls[0].params).toEqual([42]);

    // 2) ortho_clinical_workspaces exact JSONB checks across all draft/analysis/photo structures
    const clinicalSql = calls[1].sql;
    expect(clinicalSql).toContain("FROM ortho_clinical_workspaces");
    expect(clinicalSql).toContain("jsonb_array_elements");
    expect(clinicalSql).toContain("jsonb_typeof");
    expect(clinicalSql).toContain("orthocore_case->'analyses'");
    expect(clinicalSql).toContain("orthocore_case->'frontalDrafts'");
    expect(clinicalSql).toContain("orthocore_case->'facialDrafts'");
    expect(clinicalSql).toContain("orthocore_case->'miniFrontalDrafts'");
    expect(clinicalSql).toContain("orthocore_case->'miniFacialDrafts'");
    expect(clinicalSql).toContain("approved_analyses");
    expect(clinicalSql).toContain("facial_photo");
    expect(clinicalSql).toContain("facial_photo->'frontal'->>'documentId'");
    expect(clinicalSql).toContain("facial_photo->'profile'->>'documentId'");
    expect(clinicalSql).toContain("facial_photo->'smile'->>'documentId'");
    expect(calls[1].params).toEqual(["doc-42", "42"]);

    // 3) ortho_case_workspaces exact JSONB + approved case checks
    const caseWsSql = calls[2].sql;
    expect(caseWsSql).toContain("FROM ortho_case_workspaces");
    expect(caseWsSql).toContain("jsonb_array_elements");
    expect(caseWsSql).toContain("workspace_json->'ceph'");
    expect(caseWsSql).toContain("workspace_json->'analyses'");
    expect(caseWsSql).toContain("workspace_json->'miniFrontalDrafts'");
    expect(caseWsSql).toContain("workspace_json->'miniFacialDrafts'");
    expect(caseWsSql).toContain("ceph_clinician_approved = TRUE");
    expect(caseWsSql).toContain("diagnosis_approved = TRUE");
    expect(caseWsSql).toContain("FROM ceph_analyses");
    expect(calls[2].params).toEqual([42, "doc-42", "42"]);

    // Returns true immediately when any table reports a match
    const matchClient = {
      query: vi.fn(async (_sql: string) => ({ rows: [{ exists: 1 }] })),
    };
    expect(await actualDb.documentHasAnalysisReference(42, matchClient as never)).toBe(true);
    expect(matchClient.query).toHaveBeenCalledTimes(1);
  });

  it("checks ortho_adjustment_locks directly via adjustmentId and via ortho_adjustment_photos join", async () => {
    // Direct adjustmentId lock check
    const directCalls: Array<{ sql: string; params: unknown[] }> = [];
    const directLockedClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        directCalls.push({ sql, params });
        return { rows: [{ exists: 1 }] };
      }),
    };
    expect(await actualDb.documentHasLockedAdjustment(42, 99, directLockedClient as never)).toBe(true);
    expect(directCalls).toHaveLength(1);
    expect(directCalls[0].sql).toContain("FROM ortho_adjustment_locks");
    expect(directCalls[0].sql).toContain("adjustment_id = $1");
    expect(directCalls[0].sql).toContain("locked = TRUE");
    expect(directCalls[0].params).toEqual([99]);

    // Join check via ortho_adjustment_photos when adjustmentId is null
    const photoCalls: Array<{ sql: string; params: unknown[] }> = [];
    const photoLockedClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        photoCalls.push({ sql, params });
        return { rows: [{ exists: 1 }] };
      }),
    };
    expect(await actualDb.documentHasLockedAdjustment(42, null, photoLockedClient as never)).toBe(true);
    expect(photoCalls).toHaveLength(1);
    expect(photoCalls[0].sql).toContain("FROM ortho_adjustment_photos");
    expect(photoCalls[0].sql).toContain("JOIN ortho_adjustment_locks");
    expect(photoCalls[0].sql).toContain("p.document_id = $1");
    expect(photoCalls[0].sql).toContain("l.locked = TRUE");
    expect(photoCalls[0].params).toEqual([42]);

    // When adjustmentId is omitted (e.g. removeDocument), checks both ortho_adjustment_photos and patient_documents.adjustment_id
    const omitCalls: Array<{ sql: string; params: unknown[] }> = [];
    const unlockedClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        omitCalls.push({ sql, params });
        return { rows: [] };
      }),
    };
    expect(await actualDb.documentHasLockedAdjustment(42, undefined, unlockedClient as never)).toBe(false);
    expect(omitCalls).toHaveLength(2);
    expect(omitCalls[0].sql).toContain("FROM ortho_adjustment_photos");
    expect(omitCalls[1].sql).toContain("FROM patient_documents");
    expect(omitCalls[1].sql).toContain("JOIN ortho_adjustment_locks");
  });
});
