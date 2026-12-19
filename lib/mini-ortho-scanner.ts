import type { ParsedMesh3D, Vec3 } from "./mini-ortho-mesh";
import type { ResolvedOrthoAccess } from "./ortho-privacy";

export type ScannerStage = "T0" | "T1" | "T2" | "T3";
export function scannerStage(stage?: string | null): ScannerStage | undefined {
  switch (stage) {
    case "initial": case "start": case "T0": return "T0";
    case "progress": case "T1": return "T1";
    case "debond": case "final": case "T2": return "T2";
    case "retention": case "T3": return "T3";
  }
}

export function canReadScanner(access: ResolvedOrthoAccess) {
  return access.moduleVisible && access.permissions["records.read"] && access.sections.media &&
    access.permissions["photos.view"] && access.fields.previousPhotos && access.permissions["measurements.perform"];
}

const kinds = ["caliper", "intercanine", "intermolar", "perimeter", "tooth_width"] as const;
export type ScannerKind = typeof kinds[number];
export type ScannerCalibration = { knownMm: number; rawLength: number; mmPerUnit: number };
export type ScannerValue = {
  kind: ScannerKind; label: string; fdi?: string; source: "mesh" | "manual";
  rawLength?: number; valueMm: number; calibration: ScannerCalibration;
};
export type ScannerDraft = {
  id: string; version: number; stage: ScannerStage; linkedMediaId: string;
  analysisType: "model3d_mesh"; scannerSchema: 1; examiner: string; createdAt: string;
  approvalStatus: "draft"; calibrationValid: true; scannerValues: ScannerValue[];
};
export function isScannerDraft(value: unknown): value is ScannerDraft {
  const d = value as Partial<ScannerDraft> | null;
  return d?.analysisType === "model3d_mesh" && d.scannerSchema === 1 && d.approvalStatus === "draft" &&
    d.calibrationValid === true && Array.isArray(d.scannerValues) && d.scannerValues.length > 0;
}

export type ScannerEntry = {
  kind: ScannerKind; label: string; fdi?: string;
  calibration: { knownMm: number; points: Vec3[] } | { draftId: string; index: number };
  points?: Vec3[]; manualMm?: number;
  previousId?: string; replaceIndex?: number;
};

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const pointKey = (p: Vec3) => [p.x, p.y, p.z].join(",");
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Recompute on the original sampled mesh. Coordinates are transient and never go into the record.
export function measureScannerEntry(mesh: ParsedMesh3D, entry: ScannerEntry, prior: ScannerDraft[]): ScannerValue | null {
  if (!kinds.includes(entry.kind) || typeof entry.label !== "string" || !entry.label.trim() ||
    entry.label.length > 120 || !entry.calibration || typeof entry.calibration !== "object") return null;
  const fdi = entry.kind === "tooth_width" ? entry.fdi : undefined;
  if (entry.kind === "tooth_width" && (typeof fdi !== "string" || !/^[1-4][1-6]$/.test(fdi))) return null;
  const vertices = new Set<string>();
  for (const tri of mesh.triangles) for (const p of tri) vertices.add(pointKey(p));
  function path(points: Vec3[], max: number) {
    if (!Array.isArray(points) || points.length < 2 || points.length > max ||
      !points.every(p => p && [p.x, p.y, p.z].every(Number.isFinite) && vertices.has(pointKey(p)))) return null;
    let length = 0;
    for (let i = 1; i < points.length; i++) length += distance(points[i - 1], points[i]);
    return positive(length) ? length : null;
  }
  const cal = entry.calibration;
  let calibration: ScannerCalibration;
  if ("draftId" in cal) {
    const old = prior.find(d => d.id === cal.draftId);
    if (!old || !Number.isSafeInteger(cal.index) || !old.scannerValues[cal.index]) return null;
    calibration = old.scannerValues[cal.index].calibration;
  } else {
    const rawLength = path(cal.points, 2);
    if (!rawLength || !positive(cal.knownMm)) return null;
    calibration = { knownMm: cal.knownMm, rawLength, mmPerUnit: cal.knownMm / rawLength };
  }
  if (!positive(calibration.mmPerUnit)) return null;
  const common = { kind: entry.kind, label: entry.label.trim(), ...(fdi ? { fdi } : {}), calibration };
  if (entry.points === undefined) {
    if (!positive(entry.manualMm)) return null;
    const valueMm = Number(entry.manualMm.toFixed(2));
    return positive(valueMm) ? { ...common, source: "manual", valueMm } : null;
  }
  if (entry.manualMm !== undefined) return null;
  const rawLength = path(entry.points, entry.kind === "perimeter" ? 128 : 2);
  if (!rawLength) return null;
  const valueMm = Number((rawLength * calibration.mmPerUnit).toFixed(2));
  return positive(valueMm) ? { ...common, source: "mesh", rawLength, valueMm } : null;
}

/** A newer manual reading supersedes, but never masquerades as, an earlier mesh width. */
export function scannerWidths(draft?: ScannerDraft) {
  const widths: Record<string, number> = {};
  for (const item of draft?.scannerValues ?? []) {
    if (item.kind !== "tooth_width" || !item.fdi) continue;
    if (item.source === "mesh") widths[item.fdi] = item.valueMm;
    else delete widths[item.fdi];
  }
  return widths;
}
