import { MEASUREMENTS, measure, round1, type LandmarkMap } from "./ceph";
import type { CephSystemId, Point2D } from "./orthocore/orthoMath";
import type { AnalysisMetric } from "./orthocore/types";

// Only definitions with unambiguous equivalents in the current landmark catalogue.
// Keep the legacy height *ratio* distinct from the existing linear LAFH.
const formulas = new Map([
  ["CONV", "A → N–Pog"], ["FH_AB", "∠(Po→Or, A→B)"],
  ["JARABAK", "100 × S–Go / N–Me"], ["AB_MAND", "∠(A→B, Go→Me)"],
  ["PP_FH", "∠(Po→Or, PNS→ANS)"], ["SN_OCCL", "∠(S→N, OcclP→OcclA)"],
  ["YAXIS", "∠(S→N, S→Gn)"], ["LAFH", "100 × ANS–Me / N–Me"],
  ["OVERJET", "(U1Tip − L1Tip) · unit(OcclP→OcclA)"],
  ["OVERBITE", "(U1Tip − L1Tip) · normal↓(OcclP→OcclA)"],
  ["POG_NB_D", "Pog → N–B"], ["U1_APOG", "U1Tip → A–Pog"],
]);
const definitions = MEASUREMENTS.filter(def => formulas.has(def.code));
const keyFor = (key: string) => key === "U1" ? "U1Tip" : key === "L1" ? "L1Tip" : key;

export function supplementalCephMetrics(system: CephSystemId, landmarks: Record<string, Point2D>,
  width: number, height: number, pixelsPerMm: number | null): AnalysisMetric[] {
  const points: LandmarkMap = {};
  const metrics: AnalysisMetric[] = [];
  for (const def of definitions) {
    if (system !== "all" && !def.schools.some(school => school === system)) continue;
    const missing: string[] = [];
    for (const key of def.needs) {
      const p = landmarks[keyFor(key)];
      if (p) points[key] = { x: p.x * width, y: p.y * height };
      else missing.push(keyFor(key));
    }
    const unit = def.unit === "°" ? "deg" : def.unit;
    if (!unit) continue;
    const requiresCalibration = unit === "mm";
    const mmPerPixel = pixelsPerMm ? 1 / pixelsPerMm : NaN;
    let raw = NaN;
    if (!missing.length && (!requiresCalibration || pixelsPerMm)) {
      if (def.code === "OVERBITE") {
        // The downward normal must keep the same sign in mirrored images.
        const { OcclP, OcclA, U1, L1 } = points;
        if (OcclP && OcclA && U1 && L1) {
          const dx = OcclA.x - OcclP.x, dy = OcclA.y - OcclP.y;
          if (dx !== 0) raw = ((U1.y - L1.y) * dx - (U1.x - L1.x) * dy) *
            Math.sign(dx) / Math.hypot(dx, dy) * mmPerPixel;
        }
      } else {
        // Both distances of a percentage are in the same raster units.
        raw = measure(def.code, points, unit === "%" ? 1 : mmPerPixel);
      }
    }
    const value = Number.isFinite(raw) ? round1(raw) : null;
    metrics.push({
      key: def.code === "LAFH" ? "LAFH_RATIO" : def.code, labelAr: def.ar, labelEn: def.en,
      value, unit, requiresCalibration, normRange: "", formulaDesc: formulas.get(def.code)!,
      source: "manual_ceph_geometry", referenceCitation: def.source,
      interpretation: value !== null ? "" : missing.length ? `حدّد النقاط: ${missing.join("، ")}.`
        : requiresCalibration && !pixelsPerMm ? "عاير الصورة أولاً." : "راجع اتجاه الخط وتباعد النقاط.",
    });
  }
  return metrics;
}
