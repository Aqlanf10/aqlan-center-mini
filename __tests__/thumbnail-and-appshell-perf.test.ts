import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderImageThumbnail } from "../lib/image-decode";

const routeMocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getDocumentForDownload: vi.fn(),
  updateDocumentClassification: vi.fn(),
  removeDocument: vi.fn(),
  recordAudit: vi.fn(),
  readFileByKey: vi.fn(),
  canAccessPatient: vi.fn(),
  evaluateOrthoPermission: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: routeMocks.requireSession }));
vi.mock("@/lib/db", () => ({
  getDocumentForDownload: routeMocks.getDocumentForDownload,
  updateDocumentClassification: routeMocks.updateDocumentClassification,
  removeDocument: routeMocks.removeDocument,
  recordAudit: routeMocks.recordAudit,
}));
vi.mock("@/lib/files", () => ({ readFileByKey: routeMocks.readFileByKey }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: routeMocks.canAccessPatient }));
vi.mock("@/lib/ortho-privacy-server", () => ({ evaluateOrthoPermission: routeMocks.evaluateOrthoPermission }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: routeMocks.hasLiveStaffRolePermission,
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
}));

import { GET as getDocumentRoute } from "../app/api/documents/[id]/route";

function hasCommand(cmd: string): boolean {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Deterministic textured RGB image so lossless/high-res encodings are realistically sized. */
function makeTexturedRawRgb(width: number, height: number): Buffer {
  const buf = Buffer.alloc(width * height * 3);
  let seed = 0x12345678;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const i = (y * width + x) * 3;
      const wave = ((x * 7 + y * 5) ^ ((x >> 2) * (y >> 2))) & 0xff;
      buf[i] = (wave ^ (seed & 0x3f)) & 0xff;
      buf[i + 1] = (((x * 3 + y * 11) & 0xff) ^ ((seed >>> 8) & 0x3f)) & 0xff;
      buf[i + 2] = (((x * 13 - y * 7) & 0xff) ^ ((seed >>> 16) & 0x3f)) & 0xff;
    }
  }
  return buf;
}

function makeBmp24(width: number, height: number): Buffer {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const buf = Buffer.alloc(54 + pixelBytes);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = 54 + y * rowStride + x * 3;
      buf[off] = (x * 5 + y * 3) & 0xff;
      buf[off + 1] = (x * 7 + y * 11) & 0xff;
      buf[off + 2] = ((x ^ y) * 9) & 0xff;
    }
  }
  return buf;
}

const HEIC_FIXTURE_PATH = join(__dirname, "fixtures/media/sample-real.heic");

describe("renderImageThumbnail — compact WebP thumbnails without altering originals", () => {
  const SRC_W = 1200;
  const SRC_H = 900;

  let png1200: Buffer;
  let jpeg1200: Buffer;
  let webp1200: Buffer;
  let tiff1200: Buffer;
  let bmp1200: Buffer;
  let heicFixture: Buffer;

  beforeAll(async () => {
    const raw = makeTexturedRawRgb(SRC_W, SRC_H);
    const base = sharp(raw, { raw: { width: SRC_W, height: SRC_H, channels: 3 } });
    png1200 = await base.clone().png().toBuffer();
    jpeg1200 = await base.clone().jpeg({ quality: 92 }).toBuffer();
    webp1200 = await base.clone().webp({ quality: 92 }).toBuffer();
    tiff1200 = await base.clone().tiff().toBuffer();
    bmp1200 = makeBmp24(SRC_W, SRC_H);
    heicFixture = readFileSync(HEIC_FIXTURE_PATH);
  });

  it("generates compact WebP thumbnails significantly smaller than 1200x900 PNG, JPEG, WebP, BMP, and TIFF without mutating source bytes", async () => {
    const cases: Array<[string, Buffer, string]> = [
      ["PNG", png1200, "image/png"],
      ["JPEG", jpeg1200, "image/jpeg"],
      ["WebP", webp1200, "image/webp"],
      ["BMP", bmp1200, "image/bmp"],
      ["TIFF", tiff1200, "image/tiff"],
    ];

    for (const [label, source, mime] of cases) {
      const snapshot = Buffer.from(source);
      const thumb = await renderImageThumbnail(source, mime, 360);
      expect(thumb, `${label} thumbnail`).not.toBeNull();
      expect(thumb!.mimeType).toBe("image/webp");
      expect(thumb!.width).toBe(360);
      expect(thumb!.height).toBe(270);
      expect(thumb!.bytes.length, `${label} thumb much smaller than original`).toBeLessThan(
        Math.floor(source.length * 0.35),
      );
      const meta = await sharp(thumb!.bytes).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(360);
      expect(meta.height).toBe(270);
      expect(source.equals(snapshot), `${label} source bytes untouched`).toBe(true);
    }
  });

  it("clamps requested maxDim strictly to 120..640 and never enlarges smaller images", async () => {
    const tooSmall = await renderImageThumbnail(png1200, "image/png", 20);
    expect(tooSmall).not.toBeNull();
    expect(tooSmall!.width).toBe(120);
    expect(tooSmall!.height).toBe(90);

    const tooLarge = await renderImageThumbnail(png1200, "image/png", 4000);
    expect(tooLarge).not.toBeNull();
    expect(tooLarge!.width).toBe(640);
    expect(tooLarge!.height).toBe(480);

    const invalid = await renderImageThumbnail(png1200, "image/png", Number.NaN);
    expect(invalid).not.toBeNull();
    expect(invalid!.width).toBe(360);

    expect(await renderImageThumbnail(Buffer.from("%PDF-1.7\n%%EOF\n"), "application/pdf")).toBeNull();
  });

  it("supports real HEIC fixture without enlargement or mutating source bytes when decoder is available", async () => {
    if (!hasCommand("heif-convert") && !hasCommand("ffmpeg")) return;
    const snapshot = Buffer.from(heicFixture);
    const thumb = await renderImageThumbnail(heicFixture, "image/heic", 360);
    expect(thumb).not.toBeNull();
    expect(thumb!.mimeType).toBe("image/webp");
    // sample-real.heic is 16x12 — withoutEnlargement keeps exact 16x12 dimensions
    expect(thumb!.width).toBe(16);
    expect(thumb!.height).toBe(12);
    const meta = await sharp(thumb!.bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(heicFixture.equals(snapshot)).toBe(true);
  });
});

describe("GET /api/documents/[id]?variant=thumb — RBAC, headers & original immutability", () => {
  let originalPng: Buffer;

  beforeAll(async () => {
    const raw = makeTexturedRawRgb(1200, 900);
    originalPng = await sharp(raw, { raw: { width: 1200, height: 900, channels: 3 } }).png().toBuffer();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    routeMocks.requireSession.mockResolvedValue({ userId: 1, username: "dr_ortho", role: "doctor" });
    routeMocks.canAccessPatient.mockResolvedValue(true);
    routeMocks.readFileByKey.mockResolvedValue(originalPng);
    routeMocks.getDocumentForDownload.mockResolvedValue({
      document: {
        id: 101,
        patientId: 9,
        orthoCaseId: 4,
        title: "Lateral Ceph",
        mimeType: "image/png",
        removedAt: null,
        width: 1200,
        height: 900,
      },
      storageKey: "ab/cd/" + "f".repeat(64) + ".png",
    });
  });

  it("enforces authentication (401), reception block (403), and patient access check (403) on ?variant=thumb", async () => {
    routeMocks.requireSession.mockResolvedValueOnce(null);
    const unauth = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101?variant=thumb&w=360"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    routeMocks.requireSession.mockResolvedValueOnce({ userId: 2, username: "frontdesk", role: "reception" });
    const reception = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101?variant=thumb&w=360"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(reception.status).toBe(403);
    expect(reception.headers.get("cache-control")).toBe("private, no-store");

    routeMocks.canAccessPatient.mockResolvedValueOnce(false);
    const forbidden = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101?variant=thumb&w=360"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves compact WebP with X-Document-Variant: thumb and private no-store, while original stays byte-identical", async () => {
    const thumbRes = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101?variant=thumb&w=360"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/webp");
    expect(thumbRes.headers.get("x-document-variant")).toBe("thumb");
    expect(thumbRes.headers.get("cache-control")).toBe("private, no-store");
    expect(thumbRes.headers.get("x-content-type-options")).toBe("nosniff");
    const thumbBuf = Buffer.from(await thumbRes.arrayBuffer());
    expect(thumbBuf.length).toBeLessThan(Math.floor(originalPng.length * 0.35));
    const thumbMeta = await sharp(thumbBuf).metadata();
    expect(thumbMeta.format).toBe("webp");
    expect(thumbMeta.width).toBe(360);
    expect(thumbMeta.height).toBe(270);

    // Original route must return byte-identical source with X-Document-Variant: original
    const origRes = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(origRes.status).toBe(200);
    expect(origRes.headers.get("content-type")).toBe("image/png");
    expect(origRes.headers.get("x-document-variant")).toBe("original");
    expect(origRes.headers.get("cache-control")).toBe("private, no-store");
    const origBuf = Buffer.from(await origRes.arrayBuffer());
    expect(origBuf.equals(originalPng)).toBe(true);

    // Download flag must always serve the original file, never a thumbnail
    const dlRes = await getDocumentRoute(
      new Request("http://t.invalid/api/documents/101?download=1&variant=thumb"),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("x-document-variant")).toBe("original");
    expect(dlRes.headers.get("content-disposition")).toContain("attachment;");
    expect(Buffer.from(await dlRes.arrayBuffer()).equals(originalPng)).toBe(true);
  });
});

describe("AppShell & thumbnail wiring performance guardrails", () => {
  it("keeps AppShell decoupled from Chat.tsx, dynamically splits modals, uses zero-prefetch SPA nav, and avoids overlapping polls", () => {
    const appShell = readFileSync(resolve(process.cwd(), "components/AppShell.tsx"), "utf8");
    expect(appShell).toContain('from "@/lib/chime"');
    expect(appShell).not.toContain('from "./Chat"');
    expect(appShell).toContain('import dynamic from "next/dynamic"');
    expect(appShell).not.toContain('import Link from "next/link"');
    expect(appShell).toContain("onSpaClick");
    expect(appShell).toContain("syncInFlightRef");
    expect(appShell).toContain("20_000");
    expect(appShell).toContain("90_000");
    expect(appShell).toContain("/api/booking-requests?status=new");
    expect(appShell).toContain("X-Booking-Count-Only");
  });

  it("uses ?variant=thumb&w=360 for document & ortho gallery thumbnails while preserving originals for viewers", () => {
    const docsUi = readFileSync(resolve(process.cwd(), "components/PatientDocuments.tsx"), "utf8");
    const mediaTab = readFileSync(
      resolve(process.cwd(), "components/ortho/orthocore/components/tabs/MediaTab.tsx"),
      "utf8",
    );
    expect(docsUi).toContain("?variant=thumb&w=360");
    expect(docsUi).toContain('decoding="async"');
    expect(docsUi).toContain('import dynamic from "next/dynamic"');
    expect(mediaTab).toContain("?variant=thumb&w=360");
    expect(mediaTab).toContain('decoding="async"');
  });
});
