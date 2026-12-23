"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Contrast,
  Crosshair,
  RotateCcw,
  Ruler,
  Save,
  Scan,
  Trash2,
  Upload,
} from "lucide-react";
import type { Language, PatientCase, RecordStage, UserRole } from "../types/ortho";
import { tr } from "../i18n/translations";

export const MAX_CBCT_VOXELS = 64_000_000;
export const SUPPORTED_DICOM_TRANSFER_SYNTAXES = new Set([
  "",
  "1.2.840.10008.1.2", // Implicit VR Little Endian
  "1.2.840.10008.1.2.1", // Explicit VR Little Endian
]);

export type PlaneKind = "axial" | "coronal" | "sagittal";

export interface CbctVolume {
  nx: number;
  ny: number;
  nz: number;
  spacingMm: [number, number, number];
  isCalibrated: boolean;
  calibrationWarning?: string;
  isReferencePhantom?: boolean;
  transferSyntaxUid: string;
  imageOrientationCosines: [number, number, number, number, number, number] | null;
  data: Int16Array;
  modality: string;
  fov: string;
  patientName: string;
  studyDate: string;
  sourceLabel: string;
}

export interface CbctMeasurement {
  id: string;
  plane: PlaneKind;
  kind: "distance" | "angle";
  label: string;
  value: number;
  unit: "mm" | "deg";
}

interface ParsedDicomSlice {
  rows: number;
  cols: number;
  frames: number;
  bitsAllocated: number;
  samplesPerPixel: number;
  photometricInterpretation: string;
  pixelRepresentation: number;
  seriesInstanceUid: string;
  pixelSpacingMm: [number, number] | null;
  sliceThicknessMm: number | null;
  spacingBetweenSlicesMm: number | null;
  imageOrientationCosines: [number, number, number, number, number, number] | null;
  imagePositionPatient: [number, number, number] | null;
  transferSyntaxUid: string;
  sliceLocation: number;
  instanceNumber: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  modality: string;
  studyDate: string;
  patientName: string;
  pixelData: Uint16Array | Int16Array | Uint8Array;
}

interface CbctStudioProps {
  patient?: PatientCase;
  stage?: RecordStage;
  lang: Language;
  role?: UserRole;
  actorName?: string;
  initialUrl?: string;
  onChange?: (next: PatientCase, timelineMsg?: { ar: string; en: string }) => void;
  onCalibrateFromDicom?: (pixelsPerMm: number, source: string) => void;
}

export function parseDicomSliceBuffer(buffer: ArrayBuffer): ParsedDicomSlice {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  let offset = 0;
  if (bytes.length > 132 && String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]) === "DICM") {
    offset = 132;
  }

  let rows = 0;
  let cols = 0;
  let frames = 1;
  let bitsAllocated = 16;
  let samplesPerPixel = 1;
  let photometricInterpretation = "";
  let pixelRepresentation = 0;
  let seriesInstanceUid = "";
  let pixelSpacingMm: [number, number] | null = null;
  let sliceThicknessMm: number | null = null;
  let spacingBetweenSlicesMm: number | null = null;
  let imageOrientationCosines: [number, number, number, number, number, number] | null = null;
  let imagePositionPatient: [number, number, number] | null = null;
  let transferSyntaxUid = "";
  let sliceLocation = 0;
  let instanceNumber = 0;
  let rescaleSlope = 1;
  let rescaleIntercept = -1000;
  let modality = "CBCT";
  let studyDate = "";
  let patientName = "";
  let pixelDataOffset = -1;
  let pixelDataLength = 0;

  const explicitVRs = new Set([
    "AE", "AS", "AT", "CS", "DA", "DS", "DT", "FL", "FD", "IS", "LO", "LT", "OB", "OD", "OF", "OW", "PN", "SH", "SL", "SQ", "SS", "ST", "TM", "UI", "UL", "UN", "US", "UT",
  ]);
  const longVRs = new Set(["OB", "OD", "OF", "OW", "SQ", "UN", "UT"]);

  const readString = (start: number, len: number) =>
    new TextDecoder("ascii").decode(bytes.slice(start, start + len)).replace(/\0/g, "").trim();

  while (offset + 8 < bytes.length) {
    const group = view.getUint16(offset, true);
    const elem = view.getUint16(offset + 2, true);
    const tag = `${group.toString(16).padStart(4, "0")},${elem.toString(16).padStart(4, "0")}`;
    offset += 4;

    const vrCandidate = String.fromCharCode(bytes[offset], bytes[offset + 1]);
    let length = 0;
    if (explicitVRs.has(vrCandidate)) {
      offset += 2;
      if (longVRs.has(vrCandidate)) {
        offset += 2;
        length = view.getUint32(offset, true);
        offset += 4;
      } else {
        length = view.getUint16(offset, true);
        offset += 2;
      }
    } else {
      length = view.getUint32(offset, true);
      offset += 4;
    }

    if (length === 0xffffffff || length < 0 || offset + length > bytes.length) {
      if (tag === "7fe0,0010") {
        throw new Error(
          "بيانات DICOM المضغوطة غير مدعومة. صدّر ملف DICOM غير مضغوط (Uncompressed Little-Endian 1.2.840.10008.1.2.1).",
        );
      }
      break;
    }

    if (tag === "0002,0010") {
      transferSyntaxUid = readString(offset, length);
      if (!SUPPORTED_DICOM_TRANSFER_SYNTAXES.has(transferSyntaxUid)) {
        throw new Error(
          `صيغة DICOM (${transferSyntaxUid}) غير مدعومة. المدعوم: Uncompressed Little-Endian (1.2.840.10008.1.2 / 1.2.840.10008.1.2.1).`,
        );
      }
    } else if (tag === "0008,0020") studyDate = readString(offset, length);
    else if (tag === "0008,0060") modality = readString(offset, length) || modality;
    else if (tag === "0010,0010") patientName = readString(offset, length);
    else if (tag === "0018,0050") {
      const val = Number(readString(offset, length));
      if (Number.isFinite(val) && val > 0) sliceThicknessMm = val;
    } else if (tag === "0018,0088") {
      const val = Number(readString(offset, length));
      if (Number.isFinite(val) && val > 0) spacingBetweenSlicesMm = val;
    } else if (tag === "0020,000e") {
      seriesInstanceUid = readString(offset, length);
    } else if (tag === "0020,0013") {
      const val = Number(readString(offset, length));
      if (!Number.isNaN(val)) instanceNumber = val;
    } else if (tag === "0020,0032") {
      const parts = readString(offset, length).split("\\").map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        imagePositionPatient = [parts[0], parts[1], parts[2]];
      }
    } else if (tag === "0020,0037") {
      const parts = readString(offset, length).split("\\").map(Number);
      if (parts.length === 6 && parts.every(Number.isFinite)) {
        imageOrientationCosines = [parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]];
      }
    } else if (tag === "0020,1041") {
      const val = Number(readString(offset, length));
      if (!Number.isNaN(val)) sliceLocation = val;
    } else if (tag === "0028,0002") {
      samplesPerPixel = view.getUint16(offset, true);
    } else if (tag === "0028,0004") {
      photometricInterpretation = readString(offset, length).toUpperCase();
    } else if (tag === "0028,0008") {
      const val = Number(readString(offset, length));
      if (val >= 1) frames = val;
    } else if (tag === "0028,0010") rows = view.getUint16(offset, true);
    else if (tag === "0028,0011") cols = view.getUint16(offset, true);
    else if (tag === "0028,0100") bitsAllocated = view.getUint16(offset, true);
    else if (tag === "0028,0103") pixelRepresentation = view.getUint16(offset, true);
    else if (tag === "0028,0030") {
      const parts = readString(offset, length).split("\\").map(Number);
      if (parts.length >= 2 && parts[0] > 0 && parts[1] > 0) {
        pixelSpacingMm = [parts[1], parts[0]];
      }
    } else if (tag === "0028,1052") {
      const val = Number(readString(offset, length));
      if (!Number.isNaN(val)) rescaleIntercept = val;
    } else if (tag === "0028,1053") {
      const val = Number(readString(offset, length));
      if (val > 0) rescaleSlope = val;
    } else if (tag === "7fe0,0010") {
      pixelDataOffset = offset;
      pixelDataLength = length;
      break;
    }

    offset += length;
  }

  if (pixelDataOffset < 0 || rows <= 0 || cols <= 0) {
    throw new Error("ملف DICOM غير صالح: بيانات البكسل (7FE0,0010) أو الأبعاد مفقودة.");
  }

  const totalPixels = rows * cols * frames;
  if (totalPixels > MAX_CBCT_VOXELS) {
    throw new Error(`حجم CBCT يتجاوز الحد الأقصى للمتصفح (${MAX_CBCT_VOXELS.toLocaleString()} فوكسل).`);
  }

  if (samplesPerPixel !== 1) {
    throw new Error(
      `صيغة بكسلات DICOM غير مدعومة (SamplesPerPixel=${samplesPerPixel}). العارض يدعم صور الأشعة الرمادية أحادية القناة فقط.`,
    );
  }
  if (
    photometricInterpretation &&
    photometricInterpretation !== "MONOCHROME1" &&
    photometricInterpretation !== "MONOCHROME2"
  ) {
    throw new Error(
      `صيغة التفسير الضوئي (${photometricInterpretation}) غير مدعومة. المدعوم: MONOCHROME1 / MONOCHROME2 غير مضغوط فقط.`,
    );
  }
  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new Error(
      `عمق البت (${bitsAllocated}-bit) غير مدعوم. المدعوم: 8-bit أو 16-bit غير مضغوط فقط.`,
    );
  }

  let pixelData: Uint16Array | Int16Array | Uint8Array;
  if (bitsAllocated === 16 && pixelDataLength >= totalPixels * 2) {
    const sliced = buffer.slice(pixelDataOffset, pixelDataOffset + totalPixels * 2);
    pixelData = pixelRepresentation === 1 ? new Int16Array(sliced) : new Uint16Array(sliced);
  } else if (bitsAllocated === 8 && pixelDataLength >= totalPixels) {
    pixelData = new Uint8Array(buffer.slice(pixelDataOffset, pixelDataOffset + totalPixels));
  } else {
    throw new Error("طول بيانات البكسل في DICOM لا يطابق الأبعاد المعلنة أو الصيغة غير مدعومة.");
  }

  return {
    rows,
    cols,
    frames,
    bitsAllocated,
    samplesPerPixel,
    photometricInterpretation: photometricInterpretation || "MONOCHROME2",
    pixelRepresentation,
    seriesInstanceUid,
    pixelSpacingMm,
    sliceThicknessMm,
    spacingBetweenSlicesMm,
    imageOrientationCosines,
    imagePositionPatient,
    transferSyntaxUid: transferSyntaxUid || "1.2.840.10008.1.2",
    sliceLocation: sliceLocation || (imagePositionPatient ? imagePositionPatient[2] : 0),
    instanceNumber,
    rescaleSlope,
    rescaleIntercept,
    modality,
    studyDate,
    patientName,
    pixelData,
  };
}

export function isValidOrientationCosines(
  cosines: [number, number, number, number, number, number] | null,
): cosines is [number, number, number, number, number, number] {
  if (!cosines || cosines.length !== 6 || !cosines.every(Number.isFinite)) return false;
  const rLen = Math.hypot(cosines[0], cosines[1], cosines[2]);
  const cLen = Math.hypot(cosines[3], cosines[4], cosines[5]);
  const dot = cosines[0] * cosines[3] + cosines[1] * cosines[4] + cosines[2] * cosines[5];
  return Math.abs(rLen - 1) <= 0.05 && Math.abs(cLen - 1) <= 0.05 && Math.abs(dot) <= 0.05;
}

export function slicesToCbctVolume(slices: ParsedDicomSlice[], sourceLabel: string): CbctVolume {
  if (slices.length === 1 && slices[0].frames > 1) {
    const s = slices[0];
    const nx = s.cols;
    const ny = s.rows;
    const nz = s.frames;
    if (nx * ny * nz > MAX_CBCT_VOXELS) {
      throw new Error(`حجم CBCT يتجاوز الحد الأقصى (${MAX_CBCT_VOXELS.toLocaleString()} فوكسل).`);
    }
    const dzVal = s.spacingBetweenSlicesMm ?? s.sliceThicknessMm;
    const orientationOk = isValidOrientationCosines(s.imageOrientationCosines);
    const missingReasons: string[] = [];
    if (!s.pixelSpacingMm) missingReasons.push("وسم PixelSpacing (0028,0030) مفقود");
    if (!(dzVal && dzVal > 0)) missingReasons.push("وسم المسافة بين الشرائح (SpacingBetweenSlices / SliceThickness) مفقود");
    if (!orientationOk) missingReasons.push("وسم اتجاه الشريحة ImageOrientationPatient (0020,0037) مفقود أو غير متعامد");
    const isCalibrated = missingReasons.length === 0;
    const calibrationWarning = !isCalibrated
      ? `تعذّر تفعيل القياسات بالمليمتر (العرض فقط): ${missingReasons.join(" · ")}.`
      : undefined;
    const dx = s.pixelSpacingMm ? s.pixelSpacingMm[0] : 1;
    const dy = s.pixelSpacingMm ? s.pixelSpacingMm[1] : 1;
    const dz = dzVal && dzVal > 0 ? dzVal : 1;

    const data = new Int16Array(nx * ny * nz);
    for (let i = 0; i < data.length && i < s.pixelData.length; i++) {
      data[i] = Math.round(s.pixelData[i] * s.rescaleSlope + s.rescaleIntercept);
    }
    return {
      nx,
      ny,
      nz,
      spacingMm: [dx, dy, dz],
      isCalibrated,
      calibrationWarning,
      isReferencePhantom: false,
      transferSyntaxUid: s.transferSyntaxUid,
      imageOrientationCosines: s.imageOrientationCosines,
      data,
      modality: s.modality,
      fov: isCalibrated
        ? `${(nx * dx).toFixed(0)}×${(ny * dy).toFixed(0)}×${(nz * dz).toFixed(0)} mm`
        : `${nx}×${ny}×${nz} px (Uncalibrated)`,
      patientName: s.patientName || "CBCT Study",
      studyDate: s.studyDate || "—",
      sourceLabel,
    };
  }

  // Strict fail-closed verification across ALL slices (never silently skip slices with missing UID/orientation/position/spacing!)
  const ref = slices[0];
  const metadataIssues: string[] = [];

  if (slices.length > 1) {
    let missingSeriesUid = false;
    let missingOrientation = false;
    let missingPosition = false;
    let missingOrMismatchSpacing = false;

    if (!ref.seriesInstanceUid) missingSeriesUid = true;
    if (!isValidOrientationCosines(ref.imageOrientationCosines)) missingOrientation = true;
    if (!ref.imagePositionPatient) missingPosition = true;
    if (!ref.pixelSpacingMm) missingOrMismatchSpacing = true;

    for (let i = 1; i < slices.length; i++) {
      const sl = slices[i];
      if (!sl.seriesInstanceUid) {
        missingSeriesUid = true;
      } else if (ref.seriesInstanceUid && sl.seriesInstanceUid !== ref.seriesInstanceUid) {
        throw new Error(
          "تضارب في سلسلة DICOM (SeriesInstanceUID مختلف بين الشرائح). يرجى تحميل شرائح من سلسلة واحدة متسقة فقط.",
        );
      }
      if (sl.rows !== ref.rows || sl.cols !== ref.cols) {
        throw new Error(
          `تضارب أبعاد الشرائح في السلسلة (${ref.cols}×${ref.rows} مقابل ${sl.cols}×${sl.rows}). لا يمكن بناء حجم 3D متسق.`,
        );
      }
      if (!isValidOrientationCosines(sl.imageOrientationCosines)) {
        missingOrientation = true;
      } else if (isValidOrientationCosines(ref.imageOrientationCosines)) {
        const mismatch = ref.imageOrientationCosines.some(
          (val, idx) => Math.abs(val - sl.imageOrientationCosines![idx]) > 1e-3,
        );
        if (mismatch) {
          throw new Error(
            "تضارب في اتجاه الشرائح (ImageOrientationPatient مختلف بين المقاطع). تم إيقاف القياس لمنع نتائج مضللة.",
          );
        }
      }
      if (!sl.imagePositionPatient) {
        missingPosition = true;
      }
      if (!sl.pixelSpacingMm) {
        missingOrMismatchSpacing = true;
      } else if (
        ref.pixelSpacingMm &&
        (Math.abs(sl.pixelSpacingMm[0] - ref.pixelSpacingMm[0]) > 1e-3 ||
          Math.abs(sl.pixelSpacingMm[1] - ref.pixelSpacingMm[1]) > 1e-3)
      ) {
        missingOrMismatchSpacing = true;
      }
    }

    if (missingSeriesUid) {
      metadataIssues.push("وسم هوية السلسلة SeriesInstanceUID (0020,000E) مفقود في إحدى الشرائح");
    }
    if (missingOrientation) {
      metadataIssues.push("وسم اتجاه الشرائح ImageOrientationPatient (0020,0037) مفقود أو غير متعامد في إحدى الشرائح");
    }
    if (missingPosition) {
      metadataIssues.push("وسم موضع الشرائح ImagePositionPatient (0020,0032) مفقود في إحدى الشرائح");
    }
    if (missingOrMismatchSpacing) {
      metadataIssues.push("وسم PixelSpacing (0028,0030) مفقود أو غير متطابق بين الشرائح");
    }
  } else {
    // Single-slice DICOM still requires verified PixelSpacing and valid ImageOrientationPatient before enabling clinical measurements
    if (!ref.pixelSpacingMm) {
      metadataIssues.push("وسم PixelSpacing (0028,0030) مفقود في ملف DICOM");
    }
    if (!isValidOrientationCosines(ref.imageOrientationCosines)) {
      metadataIssues.push("وسم اتجاه الشريحة ImageOrientationPatient (0020,0037) مفقود أو غير متعامد");
    }
  }

  const sliceNormal = (() => {
    const o = ref.imageOrientationCosines;
    if (!isValidOrientationCosines(o)) return null;
    const nxv = o[1] * o[5] - o[2] * o[4];
    const nyv = o[2] * o[3] - o[0] * o[5];
    const nzv = o[0] * o[4] - o[1] * o[3];
    const mag = Math.hypot(nxv, nyv, nzv);
    return mag > 1e-4 ? ([nxv / mag, nyv / mag, nzv / mag] as const) : null;
  })();

  const projectedPos = (s: ParsedDicomSlice): number | null => {
    if (sliceNormal && s.imagePositionPatient) {
      return (
        s.imagePositionPatient[0] * sliceNormal[0] +
        s.imagePositionPatient[1] * sliceNormal[1] +
        s.imagePositionPatient[2] * sliceNormal[2]
      );
    }
    return null;
  };

  // This viewer stacks equal pixel indices without resampling. A tilted stack
  // can have perfectly regular projected spacing but displaced in-plane origins.
  const origin = ref.imagePositionPatient;
  if (sliceNormal && origin && slices.some(({ imagePositionPatient: pos }) => {
    if (!pos) return false; // Missing positions are handled above.
    const delta = pos.map((v, axis) => v - origin[axis]);
    const axial = delta.reduce((sum, v, axis) => sum + v * sliceNormal[axis], 0);
    return Math.hypot(...delta.map((v, axis) => v - axial * sliceNormal[axis])) > 1e-3;
  })) {
    metadataIssues.push("إزاحة جانبية بين أصول الشرائح تستلزم إعادة أخذ العينات قبل القياس");
  }

  const sorted = [...slices].sort((a, b) => {
    const pa = projectedPos(a);
    const pb = projectedPos(b);
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    if (a.sliceLocation !== b.sliceLocation) return a.sliceLocation - b.sliceLocation;
    return a.instanceNumber - b.instanceNumber;
  });

  const first = sorted[0];
  const nx = first.cols;
  const ny = first.rows;
  const nz = sorted.length;
  if (nx * ny * nz > MAX_CBCT_VOXELS) {
    throw new Error(`سلسلة CBCT تتجاوز الحد الأقصى (${MAX_CBCT_VOXELS.toLocaleString()} فوكسل).`);
  }
  const data = new Int16Array(nx * ny * nz);

  for (let z = 0; z < nz; z++) {
    const sl = sorted[z];
    const sliceOffset = z * nx * ny;
    const count = Math.min(nx * ny, sl.pixelData.length);
    for (let i = 0; i < count; i++) {
      data[sliceOffset + i] = Math.round(sl.pixelData[i] * sl.rescaleSlope + sl.rescaleIntercept);
    }
  }

  let dzMeasured: number | null = first.spacingBetweenSlicesMm ?? first.sliceThicknessMm;

  if (sorted.length > 1) {
    const diffs: number[] = [];
    let allProjected = true;
    for (let i = 1; i < sorted.length; i++) {
      const p0 = projectedPos(sorted[i - 1]);
      const p1 = projectedPos(sorted[i]);
      if (p0 === null || p1 === null) {
        allProjected = false;
        break;
      }
      diffs.push(Math.abs(p1 - p0));
    }
    if (allProjected) {
      const positiveDiffs = diffs.filter((d) => d > 0.01);
      if (positiveDiffs.length !== sorted.length - 1) {
        metadataIssues.push("مواقع شرائح مكررة أو صفرية المسافة على طول المحور العمودي (ImagePositionPatient)");
      } else {
        const mean = positiveDiffs.reduce((a, b) => a + b, 0) / positiveDiffs.length;
        const irregular = positiveDiffs.some((d) => Math.abs(d - mean) / mean > 0.15);
        if (irregular) {
          metadataIssues.push("المسافة بين شرائح DICOM غير منتظمة (تباين > 15%)");
        } else {
          dzMeasured = Number(mean.toFixed(4));
        }
      }
    }
  }

  const calibrationWarning =
    metadataIssues.length > 0
      ? `تم تعطيل القياسات (العرض فقط) لعدم كفاية بيانات DICOM الهندسية: ${metadataIssues.join(" · ")}.`
      : undefined;

  const isCalibrated = Boolean(!calibrationWarning && first.pixelSpacingMm && (nz === 1 || (dzMeasured && dzMeasured > 0)));
  const dx = first.pixelSpacingMm ? first.pixelSpacingMm[0] : 1;
  const dy = first.pixelSpacingMm ? first.pixelSpacingMm[1] : 1;
  const dz = dzMeasured && dzMeasured > 0 ? dzMeasured : 1;

  return {
    nx,
    ny,
    nz,
    spacingMm: [dx, dy, dz],
    isCalibrated,
    calibrationWarning,
    isReferencePhantom: false,
    transferSyntaxUid: first.transferSyntaxUid,
    imageOrientationCosines: first.imageOrientationCosines,
    data,
    modality: first.modality,
    fov: isCalibrated
      ? `${(nx * dx).toFixed(0)}×${(ny * dy).toFixed(0)}×${(nz * dz).toFixed(0)} mm`
      : `${nx}×${ny}×${nz} px (Uncalibrated)`,
    patientName: first.patientName || "CBCT Series",
    studyDate: first.studyDate || "—",
    sourceLabel,
  };
}

function generateReferencePhantomVolume(): CbctVolume {
  const nx = 96;
  const ny = 96;
  const nz = 72;
  const data = new Int16Array(nx * ny * nz);
  const cx = nx / 2;

  for (let z = 0; z < nz; z++) {
    const zNorm = z / (nz - 1);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const dx = x - cx;
        let hu = -1000;
        const softDist = Math.hypot(dx * 0.92, (y - 48) * 0.85);
        if (softDist < 38) hu = 45;
        const airwayDist = Math.hypot(dx * 1.15, (y - 72) * 1.35);
        if (airwayDist < 7.8 + Math.sin(zNorm * Math.PI) * 1.6) {
          data[z * nx * ny + y * nx + x] = -940;
          continue;
        }
        const archY = 19 + dx * dx * 0.065;
        const distFromArch = Math.abs(y - archY);
        if (z >= 10 && z <= 31 && Math.abs(dx) < 30 && y >= 16 && y <= 62 && distFromArch < 5) {
          hu = distFromArch > 3.5 || z < 13 ? 1200 : 420;
        }
        if (z >= 38 && z <= 58 && Math.abs(dx) < 29 && y >= 15 && y <= 60 && distFromArch < 4.8) {
          hu = distFromArch > 3.4 ? 1120 : 390;
        }
        if (Math.abs(dx) < 26 && y >= 15 && y <= 58 && distFromArch < 3 && Math.cos(Math.abs(dx) * 0.72) > 0.25) {
          if (z >= 20 && z <= 36) hu = z >= 31 ? 2450 : 1750;
          if (z >= 34 && z <= 50) hu = z <= 39 ? 2500 : 1780;
        }
        data[z * nx * ny + y * nx + x] = hu;
      }
    }
  }

  return {
    nx,
    ny,
    nz,
    spacingMm: [0.4, 0.4, 0.5],
    isCalibrated: true,
    isReferencePhantom: true,
    transferSyntaxUid: "1.2.840.10008.1.2.1",
    imageOrientationCosines: [1, 0, 0, 0, 1, 0],
    data,
    modality: "CBCT 3D MPR (مرجع تدريبي)",
    fov: "38 × 38 × 36 mm",
    patientName: "نموذج مرجعي تدريبي (بدون بيانات مريض)",
    studyDate: "—",
    sourceLabel: "نموذج CBCT مرجعي — حمّل ملفات .dcm للمريض للقياس الفعلي",
  };
}

function classifyHU(hu: number, lang: Language): string {
  if (hu < -450) return tr(lang, "فراغ / مجرى هوائي", "Airway / Sinus");
  if (hu < 220) return tr(lang, "أنسجة رخوة / عصب", "Soft Tissue / Canal");
  if (hu < 750) return tr(lang, "عظم إسفنجي", "Trabecular Bone");
  if (hu < 1600) return tr(lang, "عظم قشري", "Cortical Bone");
  return tr(lang, "مينا / عاج سني", "Enamel / Dentin");
}

export const CbctStudio: React.FC<CbctStudioProps> = ({
  patient,
  stage,
  lang,
  initialUrl,
  onChange,
  onCalibrateFromDicom,
}) => {
  const [localSeries, setLocalSeries] = useState(false);
  const [volume, setVolume] = useState<CbctVolume>(() => generateReferencePhantomVolume());
  const [sliceX, setSliceX] = useState(48);
  const [sliceY, setSliceY] = useState(28);
  const [sliceZ, setSliceZ] = useState(42);
  const [wc, setWc] = useState(650);
  const [ww, setWw] = useState(2200);
  const [invert, setInvert] = useState(false);
  const [preset, setPreset] = useState<"bone" | "teeth" | "airway">("bone");
  const [tool, setTool] = useState<"crosshair" | "distance" | "angle">("crosshair");
  const [hoverProbe, setHoverProbe] = useState<{ hu: number; x: number; y: number; z: number } | null>(null);
  const [activeMeasurePlane, setActiveMeasurePlane] = useState<PlaneKind | null>(null);
  const [measurePts, setMeasurePts] = useState<Array<{ u: number; v: number }>>([]);
  const [measurements, setMeasurements] = useState<CbctMeasurement[]>([]);
  const [regionLabel, setRegionLabel] = useState("الناب المنطمر #13 والمجرى الهوائي");
  const [cbctNotes, setCbctNotes] = useState("");
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const axialRef = useRef<HTMLCanvasElement | null>(null);
  const coronalRef = useRef<HTMLCanvasElement | null>(null);
  const sagittalRef = useRef<HTMLCanvasElement | null>(null);
  const mipRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!initialUrl || localSeries) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(initialUrl, { cache: "no-store" });
        if (!res.ok) throw new Error("تعذّر تحميل ملف DICOM من الخادم.");
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const parsed = parseDicomSliceBuffer(buf);
        const vol = slicesToCbctVolume([parsed], initialUrl.split("/").pop() || "DICOM");
        setError("");
        setVolume(vol);
        setMeasurements([]);
        setMeasurePts([]);
        setCbctNotes("");
        setSliceX(Math.floor(vol.nx / 2));
        setSliceY(Math.floor(vol.ny / 2));
        setSliceZ(Math.floor(vol.nz / 2));
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "تعذّر قراءة ملف DICOM.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialUrl, localSeries]);

  const applyPreset = (p: "bone" | "teeth" | "airway") => {
    setPreset(p);
    if (p === "bone") {
      setWc(650);
      setWw(2200);
    } else if (p === "teeth") {
      setWc(1250);
      setWw(2800);
    } else {
      setWc(-350);
      setWw(1400);
    }
  };

  useEffect(() => {
    const { nx, ny, nz, data } = volume;
    const low = wc - ww / 2;
    const span = Math.max(1, ww);
    const mapHU = (val: number) => {
      const clamped = Math.max(0, Math.min(255, ((val - low) / span) * 255));
      return invert ? 255 - clamped : clamped;
    };

    if (axialRef.current) {
      const c = axialRef.current;
      c.width = nx;
      c.height = ny;
      const ctx = c.getContext("2d");
      if (ctx) {
        const img = ctx.createImageData(nx, ny);
        const zOff = Math.max(0, Math.min(nz - 1, sliceZ)) * nx * ny;
        for (let y = 0; y < ny; y++) {
          for (let x = 0; x < nx; x++) {
            const g = mapHU(data[zOff + y * nx + x]);
            const p = (y * nx + x) * 4;
            img.data[p] = g;
            img.data[p + 1] = g;
            img.data[p + 2] = g;
            img.data[p + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
    }

    if (coronalRef.current) {
      const c = coronalRef.current;
      c.width = nx;
      c.height = nz;
      const ctx = c.getContext("2d");
      if (ctx) {
        const img = ctx.createImageData(nx, nz);
        const yClamped = Math.max(0, Math.min(ny - 1, sliceY));
        for (let z = 0; z < nz; z++) {
          const zDisp = nz - 1 - z;
          const zOff = z * nx * ny + yClamped * nx;
          for (let x = 0; x < nx; x++) {
            const g = mapHU(data[zOff + x]);
            const p = (zDisp * nx + x) * 4;
            img.data[p] = g;
            img.data[p + 1] = g;
            img.data[p + 2] = g;
            img.data[p + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
    }

    if (sagittalRef.current) {
      const c = sagittalRef.current;
      c.width = ny;
      c.height = nz;
      const ctx = c.getContext("2d");
      if (ctx) {
        const img = ctx.createImageData(ny, nz);
        const xClamped = Math.max(0, Math.min(nx - 1, sliceX));
        for (let z = 0; z < nz; z++) {
          const zDisp = nz - 1 - z;
          const zOff = z * nx * ny;
          for (let y = 0; y < ny; y++) {
            const g = mapHU(data[zOff + y * nx + xClamped]);
            const p = (zDisp * ny + y) * 4;
            img.data[p] = g;
            img.data[p + 1] = g;
            img.data[p + 2] = g;
            img.data[p + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
    }

    if (mipRef.current) {
      const c = mipRef.current;
      c.width = nx;
      c.height = nz;
      const ctx = c.getContext("2d");
      if (ctx) {
        const img = ctx.createImageData(nx, nz);
        const yEnd = Math.min(ny, Math.round(ny * 0.72));
        for (let z = 0; z < nz; z++) {
          const zDisp = nz - 1 - z;
          const zOff = z * nx * ny;
          for (let x = 0; x < nx; x++) {
            let maxHu = -1000;
            for (let y = 0; y < yEnd; y++) {
              const v = data[zOff + y * nx + x];
              if (v > maxHu) maxHu = v;
            }
            const g = mapHU(maxHu);
            const p = (zDisp * nx + x) * 4;
            img.data[p] = g;
            img.data[p + 1] = g;
            img.data[p + 2] = g;
            img.data[p + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
    }
  }, [volume, sliceX, sliceY, sliceZ, wc, ww, invert]);

  const handleLoadDicomFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError("");
    setStatusMessage("");
    try {
      const parsed: ParsedDicomSlice[] = [];
      for (let i = 0; i < files.length; i++) {
        const buf = await files[i].arrayBuffer();
        parsed.push(parseDicomSliceBuffer(buf));
      }
      const vol = slicesToCbctVolume(parsed, files.length > 1 ? `${files.length} DICOM slices` : files[0].name);
      setLocalSeries(true);
      setVolume(vol);
      setSliceX(Math.floor(vol.nx / 2));
      setSliceY(Math.floor(vol.ny / 2));
      setSliceZ(Math.floor(vol.nz / 2));
      setMeasurements([]);
      setMeasurePts([]);
      setCbctNotes("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تحميل ملفات DICOM.");
    }
  };

  const getPlaneDimensions = (plane: PlaneKind) => {
    const [dx, dy, dz] = volume.spacingMm;
    if (plane === "axial") return { w: volume.nx, h: volume.ny, sx: dx, sy: dy };
    if (plane === "coronal") return { w: volume.nx, h: volume.nz, sx: dx, sy: dz };
    return { w: volume.ny, h: volume.nz, sx: dy, sy: dz };
  };

  const handlePlaneClick = (plane: PlaneKind, e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const { w, h, sx, sy } = getPlaneDimensions(plane);

    if (tool === "crosshair") {
      if (plane === "axial") {
        setSliceX(Math.round(u * (volume.nx - 1)));
        setSliceY(Math.round(v * (volume.ny - 1)));
      } else if (plane === "coronal") {
        setSliceX(Math.round(u * (volume.nx - 1)));
        setSliceZ(Math.round((1 - v) * (volume.nz - 1)));
      } else {
        setSliceY(Math.round(u * (volume.ny - 1)));
        setSliceZ(Math.round((1 - v) * (volume.nz - 1)));
      }
      return;
    }

    if (tool === "distance" || tool === "angle") {
      if (volume.isReferencePhantom) {
        setError(tr(lang, "النموذج المعروض تدريبي مرجعي فقط — حمّل ملفات DICOM للمريض قبل إجراء قياسات سريرية.", "Reference phantom only — load patient DICOM slices before taking clinical measurements."));
        setMeasurePts([]);
        return;
      }
      if (!volume.isCalibrated && (tool === "distance" || plane !== "axial")) {
        setError(
          volume.calibrationWarning ||
            tr(lang, "ملف DICOM غير معاير أو بياناته الهندسية متضاربة — تم حجب القياسات لمنع نتائج مضللة.", "Uncalibrated or inconsistent DICOM geometry — clinical measurements blocked."),
        );
        setMeasurePts([]);
        return;
      }
      if ((plane === "coronal" || plane === "sagittal") && volume.nz <= 1) {
        setError(tr(lang, "تم تحميل مقطع واحد فقط — القياس العمودي يتطلب سلسلة مقاطع متسقة.", "Single slice loaded — Coronal/Sagittal measurement requires a consistent multi-slice series."));
        setMeasurePts([]);
        return;
      }
    }

    const pt = { u, v };
    const next = activeMeasurePlane === plane ? [...measurePts, pt] : [pt];
    setActiveMeasurePlane(plane);

    if (tool === "distance" && next.length === 2) {
      const dxMm = (next[1].u - next[0].u) * w * sx;
      const dyMm = (next[1].v - next[0].v) * h * sy;
      const dist = Number(Math.hypot(dxMm, dyMm).toFixed(2));
      setMeasurements((prev) => [
        { id: `cbct-m-${Date.now()}`, plane, kind: "distance", label: `${plane.toUpperCase()} Linear`, value: dist, unit: "mm" },
        ...prev,
      ]);
      setMeasurePts([]);
    } else if (tool === "angle" && next.length === 3) {
      const p0 = { x: next[0].u * w * sx, y: next[0].v * h * sy };
      const p1 = { x: next[1].u * w * sx, y: next[1].v * h * sy };
      const p2 = { x: next[2].u * w * sx, y: next[2].v * h * sy };
      const v1x = p0.x - p1.x, v1y = p0.y - p1.y;
      const v2x = p2.x - p1.x, v2y = p2.y - p1.y;
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1)));
      const deg = Number(((Math.acos(cos) * 180) / Math.PI).toFixed(1));
      setMeasurements((prev) => [
        { id: `cbct-a-${Date.now()}`, plane, kind: "angle", label: `${plane.toUpperCase()} Angle`, value: deg, unit: "deg" },
        ...prev,
      ]);
      setMeasurePts([]);
    } else {
      setMeasurePts(next);
    }
  };

  const handlePlaneMove = (plane: PlaneKind, e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    let vx = sliceX, vy = sliceY, vz = sliceZ;
    if (plane === "axial") {
      vx = Math.round(u * (volume.nx - 1));
      vy = Math.round(v * (volume.ny - 1));
    } else if (plane === "coronal") {
      vx = Math.round(u * (volume.nx - 1));
      vz = Math.round((1 - v) * (volume.nz - 1));
    } else {
      vy = Math.round(u * (volume.ny - 1));
      vz = Math.round((1 - v) * (volume.nz - 1));
    }
    const idx = vz * volume.nx * volume.ny + vy * volume.nx + vx;
    setHoverProbe({ hu: volume.data[idx] ?? -1000, x: vx, y: vy, z: vz });
  };

  const handleSaveCbctNotes = () => {
    if (!patient || !onChange) return;
    if (volume.isReferencePhantom) {
      setError(tr(lang, "حمّل ملف DICOM خاصًا بالمريض قبل حفظ قياسات CBCT.", "Load a patient DICOM file before saving CBCT measurements."));
      return;
    }
    const source = localSeries || !initialUrl
      ? tr(lang, "ملفات محلية غير مرتبطة", "Unlinked local files")
      : `doc-${initialUrl.split("/").pop()} · ${stage ?? "—"}`;
    const summaryParts = [
      `[CBCT ${source} · ${regionLabel}]`,
      ...measurements.map((m) => `${m.label}: ${m.value}${m.unit}`),
      cbctNotes.trim(),
    ].filter(Boolean);
    const summaryLine = summaryParts.join(" — ");
    const prevSummary = patient.diagnosis.objectiveFindingsSummary?.trim() || "";
    const nextSummary = prevSummary ? `${prevSummary}\n${summaryLine}` : summaryLine;
    onChange(
      {
        ...patient,
        diagnosis: {
          ...patient.diagnosis,
          objectiveFindingsSummary: nextSummary,
        },
      },
      { ar: `تسجيل ملاحظات وقياسات CBCT (${source})`, en: `Recorded CBCT clinical findings (${source})` },
    );
    setStatusMessage(tr(lang, "تم حفظ ملاحظات وقياسات CBCT ضمن النتائج الموضوعية للحالة.", "Saved CBCT findings to the case objective summary."));
  };

  const xPct = (sliceX / Math.max(1, volume.nx - 1)) * 100;
  const yPct = (sliceY / Math.max(1, volume.ny - 1)) * 100;
  const zInvPct = (1 - sliceZ / Math.max(1, volume.nz - 1)) * 100;

  return (
    <div className="space-y-4" data-testid="cbct-studio">
      <div className="bg-navy-900 text-white rounded-xl border border-navy-800 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Scan className="w-4 h-4 text-brand-orange shrink-0" />
            <div>
              <p className="text-xs font-bold">{volume.sourceLabel}</p>
              <p className="text-[11px] font-mono tabular-nums text-navy-300">
                {volume.nx}×{volume.ny}×{volume.nz} · FOV {volume.fov} · {volume.spacingMm[0]}mm
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-navy-950/70 p-1 rounded-lg border border-navy-800 text-[11px]">
            {(
              [
                ["bone", "العظم", "Bone"],
                ["teeth", "الأسنان", "Teeth"],
                ["airway", "المجرى الهوائي", "Airway"],
              ] as const
            ).map(([p, ar, en]) => (
              <button
                key={p}
                type="button"
                onClick={() => applyPreset(p)}
                className={`px-2.5 py-1 rounded transition-colors ${
                  preset === p ? "bg-brand-orange text-navy-950 font-semibold" : "text-navy-200 hover:bg-navy-800"
                }`}
              >
                {lang === "ar" ? ar : en}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-navy-950/70 p-1 rounded-lg border border-navy-800 text-[11px]">
            <button
              type="button"
              onClick={() => { setTool("crosshair"); setMeasurePts([]); }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded ${
                tool === "crosshair" ? "bg-brand-blue text-white font-semibold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              <Crosshair className="w-3 h-3" />
              <span>{tr(lang, "تزامن المقاطع", "MPR Sync")}</span>
            </button>
            <button
              type="button"
              disabled={!volume.isCalibrated}
              onClick={() => { setTool("distance"); setMeasurePts([]); }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded disabled:opacity-40 ${
                tool === "distance" ? "bg-brand-orange text-navy-950 font-semibold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              <Ruler className="w-3 h-3" />
              <span>{tr(lang, "مسافة mm", "Dist (mm)")}</span>
            </button>
            <button
              type="button"
              onClick={() => { setTool("angle"); setMeasurePts([]); }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded ${
                tool === "angle" ? "bg-brand-orange text-navy-950 font-semibold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              <span>{tr(lang, "زاوية °", "Angle °")}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setInvert((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border ${
              invert ? "bg-brand-blue border-brand-blue text-white" : "bg-navy-800 border-navy-700 text-navy-200"
            }`}
          >
            <Contrast className="w-3.5 h-3.5" />
            <span>{tr(lang, "عكس", "Invert")}</span>
          </button>

          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-navy-800 hover:bg-navy-700 border border-navy-700 text-xs rounded-lg cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-brand-orange" />
            <span>{tr(lang, "استيراد .dcm", "Import .dcm")}</span>
            <input
              type="file"
              multiple
              accept=".dcm"
              className="hidden"
              onChange={(e) => void handleLoadDicomFiles(e.target.files)}
            />
          </label>

          <button
            type="button"
            onClick={() => {
              setSliceX(Math.floor(volume.nx / 2));
              setSliceY(Math.floor(volume.ny * 0.3));
              setSliceZ(Math.floor(volume.nz * 0.6));
              applyPreset("bone");
              setInvert(false);
            }}
            className="p-1.5 bg-navy-800 hover:bg-navy-700 border border-navy-700 rounded-lg text-navy-200"
            title={tr(lang, "إعادة ضبط", "Reset")}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!volume.isCalibrated && (
        <div className="p-3 bg-amber-50 border border-amber-300 text-amber-950 rounded-xl text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-brand-orange shrink-0" />
          <span>
            {volume.calibrationWarning ||
              tr(
                lang,
                "ملف DICOM غير معاير (وسم Pixel Spacing مفقود أو المسافات غير متسقة) — العرض متاح والقياسات بالمليمتر معطّلة.",
                "Loaded DICOM lacks verified spacing or geometry — viewing remains active while clinical mm measurements are blocked.",
              )}
          </span>
        </div>
      )}
      {volume.isReferencePhantom && (
        <div className="p-2.5 bg-slate-100 border border-slate-300 text-slate-800 rounded-xl text-xs">
          {tr(
            lang,
            "نموذج CBCT مرجعي للعرض فقط (ليس أشعة المريض). ارفع ملفات DICOM غير مضغوطة (Little-Endian) لإتاحة القياسات السريرية.",
            "Reference CBCT phantom for preview only (not patient data). Load uncompressed Little-Endian DICOM slices for clinical measurements.",
          )}
        </div>
      )}

      {error && <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs">{error}</div>}
      {statusMessage && <div role="status" className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs">{statusMessage}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-8 grid grid-cols-1 md:grid-cols-2 gap-3 bg-navy-950 p-3 rounded-xl border border-navy-800">
          <div className="bg-black border border-navy-800 rounded-lg p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] px-1">
              <span className="font-bold text-cyan-400">AXIAL · Z = {sliceZ + 1}/{volume.nz}</span>
              <span className="font-mono text-navy-400">{(sliceZ * volume.spacingMm[2]).toFixed(1)} mm</span>
            </div>
            <div onClick={(e) => handlePlaneClick("axial", e)} onMouseMove={(e) => handlePlaneMove("axial", e)}
              className="relative aspect-square bg-black cursor-crosshair overflow-hidden rounded">
              <canvas ref={axialRef} className="w-full h-full object-fill" />
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute top-0 bottom-0 w-px bg-brand-orange/70" style={{ left: `${xPct}%` }} />
                <div className="absolute left-0 right-0 h-px bg-cyan-400/70" style={{ top: `${yPct}%` }} />
              </div>
            </div>
            <input type="range" min={0} max={Math.max(0, volume.nz - 1)} value={sliceZ} onChange={(e) => setSliceZ(Number(e.target.value))} className="w-full accent-cyan-400" />
          </div>

          <div className="bg-black border border-navy-800 rounded-lg p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] px-1">
              <span className="font-bold text-emerald-400">CORONAL · Y = {sliceY + 1}/{volume.ny}</span>
              <span className="font-mono text-navy-400">{(sliceY * volume.spacingMm[1]).toFixed(1)} mm</span>
            </div>
            <div onClick={(e) => handlePlaneClick("coronal", e)} onMouseMove={(e) => handlePlaneMove("coronal", e)}
              className="relative aspect-square bg-black cursor-crosshair overflow-hidden rounded">
              <canvas ref={coronalRef} className="w-full h-full object-fill" />
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute top-0 bottom-0 w-px bg-brand-orange/70" style={{ left: `${xPct}%` }} />
                <div className="absolute left-0 right-0 h-px bg-emerald-400/70" style={{ top: `${zInvPct}%` }} />
              </div>
            </div>
            <input type="range" min={0} max={Math.max(0, volume.ny - 1)} value={sliceY} onChange={(e) => setSliceY(Number(e.target.value))} className="w-full accent-emerald-400" />
          </div>

          <div className="bg-black border border-navy-800 rounded-lg p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] px-1">
              <span className="font-bold text-brand-orange">SAGITTAL · X = {sliceX + 1}/{volume.nx}</span>
              <span className="font-mono text-navy-400">{(sliceX * volume.spacingMm[0]).toFixed(1)} mm</span>
            </div>
            <div onClick={(e) => handlePlaneClick("sagittal", e)} onMouseMove={(e) => handlePlaneMove("sagittal", e)}
              className="relative aspect-square bg-black cursor-crosshair overflow-hidden rounded">
              <canvas ref={sagittalRef} className="w-full h-full object-fill" />
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute top-0 bottom-0 w-px bg-cyan-400/70" style={{ left: `${yPct}%` }} />
                <div className="absolute left-0 right-0 h-px bg-emerald-400/70" style={{ top: `${zInvPct}%` }} />
              </div>
            </div>
            <input type="range" min={0} max={Math.max(0, volume.nx - 1)} value={sliceX} onChange={(e) => setSliceX(Number(e.target.value))} className="w-full accent-brand-orange" />
          </div>

          <div className="bg-black border border-navy-800 rounded-lg p-2 space-y-1.5 flex flex-col justify-between">
            <div className="text-[11px] px-1 font-bold text-navy-100">
              {tr(lang, "إسقاط كثافة عظمى 3D MIP", "3D MIP Reconstruction")}
            </div>
            <div className="relative aspect-square bg-black overflow-hidden rounded">
              <canvas ref={mipRef} className="w-full h-full object-fill" />
            </div>
            <div className="text-[11px] font-mono tabular-nums text-navy-300 flex items-center justify-between px-1">
              {hoverProbe ? (
                <>
                  <span>HU: <strong className="text-brand-orange">{hoverProbe.hu}</strong></span>
                  <span>{classifyHU(hoverProbe.hu, lang)}</span>
                </>
              ) : (
                <span className="text-navy-500">{tr(lang, "حرّك المؤشر لقراءة الكثافة HU", "Hover any plane for HU density")}</span>
              )}
            </div>
          </div>
        </div>

        <div className="xl:col-span-4 bg-white border border-navy-200 rounded-xl p-4 space-y-4">
          <div className="border-b border-navy-100 pb-3">
            <h4 className="text-sm font-bold text-navy-900">{tr(lang, "تحليل وقياسات CBCT / DICOM", "CBCT / DICOM Measurements")}</h4>
            <p className="text-[11px] text-navy-500 mt-0.5">{volume.patientName} · {volume.studyDate}</p>
          </div>

          <div className="space-y-2.5 text-xs">
            <label className="block space-y-1">
              <span className="flex justify-between font-mono text-navy-700"><span>Window Level (WL)</span><span>{wc} HU</span></span>
              <input type="range" min={-800} max={2400} value={wc} onChange={(e) => setWc(Number(e.target.value))} className="w-full accent-navy-800" />
            </label>
            <label className="block space-y-1">
              <span className="flex justify-between font-mono text-navy-700"><span>Window Width (WW)</span><span>{ww} HU</span></span>
              <input type="range" min={200} max={4000} value={ww} onChange={(e) => setWw(Number(e.target.value))} className="w-full accent-navy-800" />
            </label>
          </div>

          <div className="space-y-2 pt-2 border-t border-navy-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-navy-900">{tr(lang, "القياسات على المقاطع", "MPR Slice Measurements")}</span>
              {measurements.length > 0 && (
                <button type="button" onClick={() => setMeasurements([])} className="text-rose-700 text-[11px] inline-flex items-center gap-1">
                  <Trash2 className="w-3 h-3" /><span>{tr(lang, "مسح", "Clear")}</span>
                </button>
              )}
            </div>
            {measurements.length === 0 ? (
              <p className="text-[11px] text-navy-500 bg-navy-50 border border-navy-100 rounded-lg p-2.5">
                {tr(lang, "اختر «مسافة mm» أو «زاوية °» ثم انقر على أي مقطع للقياس.", "Select Dist (mm) or Angle (°) above, then click on any plane.")}
              </p>
            ) : (
              <div className="divide-y divide-navy-100 max-h-40 overflow-y-auto border border-navy-100 rounded-lg px-2.5">
                {measurements.map((m) => (
                  <div key={m.id} className="py-1.5 flex items-center justify-between text-xs">
                    <span className="text-navy-700 font-medium">{m.label}</span>
                    <span className="font-mono font-bold text-navy-900">{m.value} {m.unit === "deg" ? "°" : "mm"}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {patient && onChange && (
            <div className="space-y-2.5 pt-2 border-t border-navy-100">
              <label className="block text-xs">
                <span className="font-semibold text-navy-700 block mb-1">{tr(lang, "نطاق الفحص", "Diagnostic Region")}</span>
                <select value={regionLabel} onChange={(e) => setRegionLabel(e.target.value)} className="w-full px-2.5 py-1.5 border border-navy-200 rounded-lg bg-white text-xs">
                  <option value="الناب المنطمر #13 والمجرى الهوائي">{tr(lang, "الناب المنطمر وعلاقته بالجذور", "Impacted Canine Localization")}</option>
                  <option value="تقييم سماكة العظم للزرعات التقويمية (TADs / IZC)">{tr(lang, "تقييم العظم للزرعات التقويمية (TADs)", "TADs Cortical Bone Thickness")}</option>
                  <option value="تحليل المجرى الهوائي">{tr(lang, "تحليل المجرى الهوائي (Airway)", "Airway Volume")}</option>
                  <option value="تقييم المفصل الفكي الصدغي (TMJ)">{tr(lang, "المفصل الفكي الصدغي (TMJ)", "TMJ Condylar Assessment")}</option>
                </select>
              </label>
              <label className="block text-xs">
                <span className="font-semibold text-navy-700 block mb-1">{tr(lang, "ملاحظات CBCT", "CBCT Clinical Notes")}</span>
                <textarea rows={2} value={cbctNotes} onChange={(e) => setCbctNotes(e.target.value)} className="w-full px-2.5 py-1.5 border border-navy-200 rounded-lg text-xs" />
              </label>
              <button type="button" disabled={volume.isReferencePhantom || (!measurements.length && !cbctNotes.trim())} onClick={handleSaveCbctNotes}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-4 bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold rounded-lg">
                <Save className="w-4 h-4 text-brand-orange" />
                <span>{tr(lang, "حفظ ملاحظات CBCT بالحالة", "Save CBCT Findings to Case")}</span>
              </button>
            </div>
          )}

          {onCalibrateFromDicom && volume.isCalibrated && !volume.isReferencePhantom && (
            <button
              type="button"
              onClick={() => {
                const pxPerMm = Number((1 / volume.spacingMm[0]).toFixed(3));
                onCalibrateFromDicom(pxPerMm, `CBCT Voxel (${volume.spacingMm[0]} mm)`);
              }}
              className="w-full py-2 px-3 bg-navy-100 hover:bg-navy-200 text-navy-900 text-xs font-semibold rounded-lg"
            >
              {tr(lang, "اعتماد دقة Voxel لمعايرة السجل", "Apply Voxel Calibration")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
