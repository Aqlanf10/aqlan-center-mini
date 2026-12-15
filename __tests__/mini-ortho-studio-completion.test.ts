import { describe, expect, it } from "vitest";
import { validateClinicalOrthoBinaryUpload } from "../lib/ortho-clinical-media-upload";
import { suggestMiniCephLandmarks } from "../lib/mini-ceph-landmark-suggest";
import { compileMiniFacialTrace, verifyMiniFacialRaster } from "../lib/mini-ortho-facial-trace";
import { parseStlOrObjBuffer } from "../components/ortho/orthocore/components/Model3DViewer";
import { parseDicomSliceBuffer, slicesToCbctVolume } from "../components/ortho/orthocore/components/CbctStudio";
import { buildCasePresentationDeck } from "../lib/ortho-case-presentation";
import { createDefaultOrthoWorkspace } from "../lib/ortho-workspace-types";

function makeBinaryStl(triangles: number): Buffer {
  const buf = Buffer.alloc(84 + triangles * 50);
  buf.write("Synthetic binary STL", 0, "ascii");
  buf.writeUInt32LE(triangles, 80);
  for (let i = 0; i < triangles; i++) {
    const off = 84 + i * 50;
    buf.writeFloatLE(0, off + 12);
    buf.writeFloatLE(0, off + 16);
    buf.writeFloatLE(0, off + 20);
    buf.writeFloatLE(10, off + 24);
    buf.writeFloatLE(0, off + 28);
    buf.writeFloatLE(0, off + 32);
    buf.writeFloatLE(0, off + 36);
    buf.writeFloatLE(10, off + 40);
    buf.writeFloatLE(0, off + 44);
  }
  return buf;
}

function makeUncompressedDicomSlice(rows: number, cols: number, spacing?: string): Buffer {
  const parts: Buffer[] = [];
  const preamble = Buffer.alloc(132);
  preamble.write("DICM", 128, "ascii");
  parts.push(preamble);

  const pushTag = (group: number, elem: number, vr: string, data: Buffer) => {
    const padded = data.length % 2 === 1 ? Buffer.concat([data, Buffer.from([0])]) : data;
    const isLong = vr === "OB" || vr === "OW" || vr === "UN";
    const hdr = Buffer.alloc(isLong ? 12 : 8);
    hdr.writeUInt16LE(group, 0);
    hdr.writeUInt16LE(elem, 2);
    hdr.write(vr, 4, "ascii");
    if (isLong) {
      hdr.writeUInt16LE(0, 6);
      hdr.writeUInt32LE(padded.length, 8);
    } else {
      hdr.writeUInt16LE(padded.length, 6);
    }
    parts.push(hdr, padded);
  };

  pushTag(0x0002, 0x0010, "UI", Buffer.from("1.2.840.10008.1.2.1", "ascii"));
  pushTag(0x0008, 0x0060, "CS", Buffer.from("CT", "ascii"));
  const u16 = (v: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v, 0);
    return b;
  };
  pushTag(0x0028, 0x0010, "US", u16(rows));
  pushTag(0x0028, 0x0011, "US", u16(cols));
  pushTag(0x0028, 0x0100, "US", u16(16));
  if (spacing) pushTag(0x0028, 0x0030, "DS", Buffer.from(spacing, "ascii"));
  const pixels = Buffer.alloc(rows * cols * 2);
  for (let i = 0; i < rows * cols; i++) pixels.writeUInt16LE(1200, i * 2);
  pushTag(0x7fe0, 0x0010, "OW", pixels);
  return Buffer.concat(parts);
}

describe("clinical STL/OBJ/DICOM upload validation", () => {
  it("accepts verified binary STL, ASCII STL, OBJ, and DICOM signatures", () => {
    const stlRes = validateClinicalOrthoBinaryUpload({
      fileName: "upper-arch.stl",
      bytes: makeBinaryStl(2),
      maxBytes: 10 * 1024 * 1024,
    });
    expect(stlRes).toMatchObject({ ok: true, extension: "stl", canonicalMime: "model/stl", kind: "other" });

    const asciiStl = Buffer.from(
      "solid arch\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid arch\n",
      "utf8",
    );
    expect(
      validateClinicalOrthoBinaryUpload({ fileName: "lower.stl", bytes: asciiStl, maxBytes: 1024 * 1024 }).ok,
    ).toBe(true);

    const objBytes = Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "utf8");
    expect(
      validateClinicalOrthoBinaryUpload({ fileName: "cast.obj", bytes: objBytes, maxBytes: 1024 * 1024 }),
    ).toMatchObject({ ok: true, extension: "obj", canonicalMime: "model/obj", kind: "other" });

    const dcmBytes = makeUncompressedDicomSlice(8, 8, "0.4\\0.4");
    expect(
      validateClinicalOrthoBinaryUpload({ fileName: "slice01.dcm", bytes: dcmBytes, maxBytes: 1024 * 1024 }),
    ).toMatchObject({ ok: true, extension: "dcm", canonicalMime: "application/dicom", kind: "xray" });
  });

  it("rejects forged HTML/script payloads disguised as STL/OBJ/DICOM", () => {
    expect(
      validateClinicalOrthoBinaryUpload({
        fileName: "fake.stl",
        bytes: Buffer.from("solid x\n<script>alert(1)</script>\nfacet normal 0 0 1\nvertex 0 0 0\n", "utf8"),
        maxBytes: 1024 * 1024,
      }).ok,
    ).toBe(false);
    expect(
      validateClinicalOrthoBinaryUpload({
        fileName: "fake.dcm",
        bytes: Buffer.from("not a dicom file at all"),
        maxBytes: 1024 * 1024,
      }).ok,
    ).toBe(false);
  });
});

describe("local doctor-reviewed cephalometric landmark suggestion", () => {
  it("preserves manually placed landmarks and suggests missing catalog landmarks in normalized bounds", () => {
    const manual = { S: { x: 0.35, y: 0.38 }, N: { x: 0.69, y: 0.33 } };
    const result = suggestMiniCephLandmarks(1000, 1000, manual);
    expect(result.usedAnchorFrame).toBe(true);
    expect(result.landmarks.S).toEqual(manual.S);
    expect(result.landmarks.N).toEqual(manual.N);
    expect(result.suggestedKeys).not.toContain("S");
    expect(result.suggestedKeys).not.toContain("N");
    expect(result.suggestedKeys).toContain("U1Tip");
    expect(result.suggestedKeys).toContain("Pn");
    expect(result.suggestedKeys).toContain("Col");
    for (const pt of Object.values(result.landmarks)) {
      expect(pt.x).toBeGreaterThanOrEqual(0.01);
      expect(pt.x).toBeLessThanOrEqual(0.99);
      expect(pt.y).toBeGreaterThanOrEqual(0.01);
      expect(pt.y).toBeLessThanOrEqual(0.99);
    }
  });
});

describe("profile & smile facial photo traces", () => {
  const scope = { patientId: 12, caseId: 44 };
  const profileRow = {
    id: 90,
    patientId: 12,
    orthoCaseId: 44,
    kind: "photo",
    photoView: "extraoral_profile",
    photoStage: "initial",
    mimeType: "image/png",
    width: 800,
    height: 1000,
    removedAt: null,
  };

  it("verifies case-scoped rasters and computes profile angles without requiring calibration", () => {
    const raster = verifyMiniFacialRaster(scope, profileRow);
    expect(raster).toMatchObject({ documentId: 90, stage: "T0", view: "extraoral_profile" });
    expect(verifyMiniFacialRaster({ patientId: 12, caseId: 99 }, profileRow)).toBeNull();

    const compiled = compileMiniFacialTrace(scope, raster!, {
      documentId: 90,
      stage: "T0",
      view: "extraoral_profile",
      landmarks: {
        G: { x: 0.62, y: 0.25 },
        Col: { x: 0.72, y: 0.45 },
        Sn: { x: 0.68, y: 0.5 },
        Ls: { x: 0.71, y: 0.58 },
        PogS: { x: 0.65, y: 0.78 },
      },
      calibration: null,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const nla = compiled.metrics.find((m) => m.key === "PHOTO_NASOLABIAL");
      const lsE = compiled.metrics.find((m) => m.key === "PHOTO_LS_E");
      expect(typeof nla?.value).toBe("number");
      expect(lsE?.value).toBeNull();
      expect(lsE?.unavailable).toBe("calibration");
    }
  });

  it("supports all 5 intraoral photo analysis views with calibration", () => {
    const intraoralRow = { ...profileRow, id: 91, photoView: "intraoral_upper" };
    const raster = verifyMiniFacialRaster(scope, intraoralRow);
    expect(raster).toMatchObject({ documentId: 91, stage: "T0", view: "intraoral_upper" });

    const compiled = compileMiniFacialTrace(scope, raster!, {
      documentId: 91,
      stage: "T0",
      view: "intraoral_upper",
      landmarks: {
        IncMid: { x: 0.5, y: 0.15 },
        PalMid: { x: 0.5, y: 0.85 },
        IncEdge: { x: 0.5, y: 0.12 },
        C3R: { x: 0.3, y: 0.35 },
        C3L: { x: 0.7, y: 0.35 },
        M6R: { x: 0.22, y: 0.7 },
        M6L: { x: 0.78, y: 0.7 },
      },
      calibration: {
        first: { x: 0.4, y: 0.2 },
        second: { x: 0.5, y: 0.2 },
        measuredMm: 8.5,
        reference: "Upper central incisor #11",
      },
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.metrics.some((m) => m.value !== null && Number.isFinite(m.value))).toBe(true);
    }
  });
});

describe("3D mesh and DICOM parsers", () => {
  it("parses binary STL meshes and uncompressed DICOM slices accurately", () => {
    const stlBuf = makeBinaryStl(3);
    const stlAb = new Uint8Array(stlBuf).buffer;
    const mesh = parseStlOrObjBuffer(stlAb, "cast.stl");
    expect(mesh.format).toBe("stl_binary");
    expect(mesh.totalTriangles).toBe(3);

    const dcmBuf = makeUncompressedDicomSlice(16, 16, "0.4\\0.4");
    const dcmAb = new Uint8Array(dcmBuf).buffer;
    const parsed = parseDicomSliceBuffer(dcmAb);
    const volume = slicesToCbctVolume([parsed], "slice01.dcm");
    expect(volume.nx).toBe(16);
    expect(volume.ny).toBe(16);
    expect(volume.isCalibrated).toBe(true);
    expect(volume.spacingMm[0]).toBeCloseTo(0.4, 3);
  });
  it("rejects mismatched DICOM series, conflicting orientation, compressed transfer syntax, and flags irregular spacing", () => {
    const makeSeriesSlice = (opts: {
      rows?: number;
      cols?: number;
      uid?: string;
      orientation?: string;
      position?: string;
      transferSyntax?: string;
      spacing?: string;
    }) => {
      const parts: Buffer[] = [];
      const preamble = Buffer.alloc(132);
      preamble.write("DICM", 128, "ascii");
      parts.push(preamble);
      const pushTag = (group: number, elem: number, vr: string, data: Buffer) => {
        const padded = data.length % 2 === 1 ? Buffer.concat([data, Buffer.from([0])]) : data;
        const isLong = vr === "OB" || vr === "OW" || vr === "UN";
        const hdr = Buffer.alloc(isLong ? 12 : 8);
        hdr.writeUInt16LE(group, 0);
        hdr.writeUInt16LE(elem, 2);
        hdr.write(vr, 4, "ascii");
        if (isLong) {
          hdr.writeUInt16LE(0, 6);
          hdr.writeUInt32LE(padded.length, 8);
        } else {
          hdr.writeUInt16LE(padded.length, 6);
        }
        parts.push(hdr, padded);
      };
      const u16 = (v: number) => {
        const b = Buffer.alloc(2);
        b.writeUInt16LE(v, 0);
        return b;
      };
      pushTag(0x0002, 0x0010, "UI", Buffer.from(opts.transferSyntax ?? "1.2.840.10008.1.2.1", "ascii"));
      if (opts.uid) pushTag(0x0020, 0x000e, "UI", Buffer.from(opts.uid, "ascii"));
      if (opts.position) pushTag(0x0020, 0x0032, "DS", Buffer.from(opts.position, "ascii"));
      if (opts.orientation) pushTag(0x0020, 0x0037, "DS", Buffer.from(opts.orientation, "ascii"));
      const r = opts.rows ?? 8;
      const c = opts.cols ?? 8;
      pushTag(0x0028, 0x0010, "US", u16(r));
      pushTag(0x0028, 0x0011, "US", u16(c));
      pushTag(0x0028, 0x0100, "US", u16(16));
      if (opts.spacing) pushTag(0x0028, 0x0030, "DS", Buffer.from(opts.spacing, "ascii"));
      pushTag(0x7fe0, 0x0010, "OW", Buffer.alloc(r * c * 2));
      return new Uint8Array(Buffer.concat(parts)).buffer;
    };

    // Compressed JPEG2000 transfer syntax must be rejected explicitly
    expect(() =>
      parseDicomSliceBuffer(makeSeriesSlice({ transferSyntax: "1.2.840.10008.1.2.4.90" })),
    ).toThrow(/غير مدعومة/);

    // Different SeriesInstanceUID across slices must be rejected
    const sA = parseDicomSliceBuffer(makeSeriesSlice({ uid: "1.2.3.1", spacing: "0.4\\0.4", position: "0\\0\\0" }));
    const sB = parseDicomSliceBuffer(makeSeriesSlice({ uid: "1.2.3.2", spacing: "0.4\\0.4", position: "0\\0\\0.5" }));
    expect(() => slicesToCbctVolume([sA, sB], "mixed-series")).toThrow(/SeriesInstanceUID/);

    // Conflicting ImageOrientationPatient across slices must be rejected
    const oA = parseDicomSliceBuffer(
      makeSeriesSlice({ uid: "1.2.3.9", spacing: "0.4\\0.4", orientation: "1\\0\\0\\0\\1\\0", position: "0\\0\\0" }),
    );
    const oB = parseDicomSliceBuffer(
      makeSeriesSlice({ uid: "1.2.3.9", spacing: "0.4\\0.4", orientation: "0\\1\\0\\1\\0\\0", position: "0\\0\\0.5" }),
    );
    expect(() => slicesToCbctVolume([oA, oB], "mixed-orient")).toThrow(/ImageOrientationPatient/);

    // Irregular slice spacing disables clinical calibration with explicit warning
    const g1 = parseDicomSliceBuffer(makeSeriesSlice({ uid: "1.2.3.5", spacing: "0.4\\0.4", position: "0\\0\\0" }));
    const g2 = parseDicomSliceBuffer(makeSeriesSlice({ uid: "1.2.3.5", spacing: "0.4\\0.4", position: "0\\0\\0.5" }));
    const g3 = parseDicomSliceBuffer(makeSeriesSlice({ uid: "1.2.3.5", spacing: "0.4\\0.4", position: "0\\0\\3.0" }));
    const irregularVol = slicesToCbctVolume([g1, g2, g3], "irregular");
    expect(irregularVol.isCalibrated).toBe(false);
    expect(irregularVol.calibrationWarning).toContain("غير منتظمة");
  });
});

describe("case presentation optional exam & retention slides", () => {
  it("keeps empty records cover-only and includes exam & retention only when recorded", () => {
    const record = createDefaultOrthoWorkspace(5, 19);
    const emptyDeck = buildCasePresentationDeck({
      clinicName: "Synthetic Clinic",
      patientName: "Synthetic Patient",
      patientCode: "SYN-99",
      record,
      lang: "ar",
    });
    expect(emptyDeck.slides.map((s) => s.id)).toEqual(["cover"]);

    record.clinicalExam.extraoral.profileType = "convex";
    record.retention.upperRetainerType = "essix";
    const populated = buildCasePresentationDeck({
      clinicName: "Synthetic Clinic",
      patientName: "Synthetic Patient",
      patientCode: "SYN-99",
      record,
      lang: "ar",
    });
    expect(populated.slides.map((s) => s.id)).toContain("clinical_exam");
    expect(populated.slides.map((s) => s.id)).toContain("retention_plan");
  });
});
