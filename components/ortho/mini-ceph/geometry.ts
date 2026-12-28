import type { CephSystemId, Point2D } from "@/lib/orthocore/orthoMath";
import { renderCephalometricTracingImage } from "@/lib/orthocore/canvasTracingRenderer";
import { CEPH_SCHOOLS } from "./constants";
import type { Calibration, CephCompiledResult, MiniCephDocument } from "./types";

export function toothPolygonPoints(apex: Point2D, tip: Point2D, w: number, h: number): string {
  const ax = apex.x * w;
  const ay = apex.y * h;
  const tx = tip.x * w;
  const ty = tip.y * h;
  const dx = tx - ax;
  const dy = ty - ay;
  const len = Math.hypot(dx, dy);
  if (len < 6) return "";
  const nx = (-dy / len) * (w * 0.014);
  const ny = (dx / len) * (w * 0.014);
  const midX = ax + dx * 0.62;
  const midY = ay + dy * 0.62;
  const crownX = ax + dx * 0.85;
  const crownY = ay + dy * 0.85;
  return [
    `${ax},${ay}`,
    `${midX + nx * 0.6},${midY + ny * 0.6}`,
    `${crownX + nx},${crownY + ny}`,
    `${tx},${ty}`,
    `${crownX - nx},${crownY - ny}`,
    `${midX - nx * 0.6},${midY - ny * 0.6}`,
  ].join(" ");
}

/**
 * Registers reference landmarks onto the active radiograph in aspect-corrected pixel space
 * anchored on Sella (S) and oriented along the S-N cranial base vector.
 * Works accurately even across two non-square radiographs with different pixel dimensions.
 */
export function alignLandmarksOnSN(
  refLandmarks: Record<string, Point2D>,
  refW: number,
  refH: number,
  curLandmarks: Record<string, Point2D>,
  curW: number,
  curH: number,
): Record<string, Point2D> | null {
  const rS = refLandmarks.S;
  const rN = refLandmarks.N;
  const cS = curLandmarks.S;
  const cN = curLandmarks.N;
  if (!rS || !rN || !cS || !cN) return null;

  const rSx = rS.x * refW;
  const rSy = rS.y * refH;
  const rNx = rN.x * refW;
  const rNy = rN.y * refH;
  const cSx = cS.x * curW;
  const cSy = cS.y * curH;
  const cNx = cN.x * curW;
  const cNy = cN.y * curH;

  const rLen = Math.hypot(rNx - rSx, rNy - rSy);
  const cLen = Math.hypot(cNx - cSx, cNy - cSy);
  if (rLen < 4 || cLen < 4) return null;

  const scale = cLen / rLen;
  const rot = Math.atan2(cNy - cSy, cNx - cSx) - Math.atan2(rNy - rSy, rNx - rSx);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);

  const out: Record<string, Point2D> = {};
  for (const [key, pt] of Object.entries(refLandmarks)) {
    const px = (pt.x * refW - rSx) * scale;
    const py = (pt.y * refH - rSy) * scale;
    const tx = cSx + px * cos - py * sin;
    const ty = cSy + px * sin + py * cos;
    out[key] = { x: tx / curW, y: ty / curH };
  }
  return out;
}

export function computeNPerpendicularSegment(
  landmarks: Record<string, Point2D>,
  width: number,
  height: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  if (!landmarks.Po || !landmarks.Or || !landmarks.N) return null;
  const fhDx = (landmarks.Or.x - landmarks.Po.x) * width;
  const fhDy = (landmarks.Or.y - landmarks.Po.y) * height;
  const fhLen = Math.hypot(fhDx, fhDy);
  if (fhLen < 4) return null;
  // Downward unit perpendicular to Po-Or
  let px = -fhDy / fhLen;
  let py = fhDx / fhLen;
  if (py < 0) {
    px = -px;
    py = -py;
  }
  const nx = landmarks.N.x * width;
  const ny = landmarks.N.y * height;
  const span = Math.max(
    height * 0.42,
    landmarks.Me ? (landmarks.Me.y - landmarks.N.y) * height + 24 : height * 0.48,
  );
  return { x1: nx, y1: ny, x2: nx + px * span, y2: ny + py * span };
}

export async function exportMiniCephTracedImage({
  doc,
  system,
  schoolCitation,
  openedId,
  calibration,
  brightness,
  contrast,
  reviewedLandmarks,
  computed,
}: {
  doc: MiniCephDocument;
  system: CephSystemId;
  schoolCitation: string;
  openedId: string | null;
  calibration: Calibration | null;
  brightness: number;
  contrast: number;
  reviewedLandmarks: Record<string, Point2D>;
  computed: CephCompiledResult;
}): Promise<void> {
  const dataUrl = await renderCephalometricTracingImage(
    {
      id: `doc-${doc.documentId}`,
      stage: doc.stage,
      mediaKind: "radiograph",
      viewType: "lateral_ceph",
      title: doc.title,
      captureDate: "",
      uploadDate: "",
      source: "clinic",
      notes: "",
      originalUrl: `/api/documents/${doc.documentId}`,
      calibration: calibration
        ? {
            isCalibrated: true,
            unit: "mm",
            source: "ruler",
            knownMm: calibration.mm,
            p1: calibration.first,
            p2: calibration.second,
            pixelsPerMm: computed.ok ? computed.pixelsPerMm : null,
          }
        : { isCalibrated: false, pixelsPerMm: null, source: "none", unit: "mm" },
      editorState: {
        rotationDeg: 0,
        tiltDeg: 0,
        brightness,
        contrast,
        anonymizeBar: { enabled: false, yPct: 28, hPct: 11 },
        annotations: [],
      },
    },
    {
      id: openedId ?? "live",
      version: 1,
      stage: doc.stage,
      analysisType: "cephalometric",
      analysisSystem: system,
      templateName: CEPH_SCHOOLS[system],
      normSource: schoolCitation,
      calibrationValid: Boolean(calibration),
      calibrationSource: calibration ? "ruler" : "none",
      landmarks: reviewedLandmarks,
      metrics: computed.ok ? computed.metrics : [],
      examiner: "",
      createdAt: new Date().toISOString(),
    },
    new Map(),
    true,
  );
  if (dataUrl) {
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `AQLAN-Ceph-${doc.stage}-doc${doc.documentId}.jpg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
}
