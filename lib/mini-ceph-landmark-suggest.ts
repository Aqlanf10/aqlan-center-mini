/**
 * Local deterministic cephalometric landmark suggestion for the unified Mini Ceph editor.
 * Reuses the offline anatomical S-N reference geometry in `lib/ceph.ts` (`suggestLandmarks`)
 * without introducing a second tracing path, external providers, or automatic approval.
 */

import { suggestLandmarks, type LandmarkCode, type Pt } from "./ceph";
import { CEPH_LANDMARKS_CATALOG, type Point2D } from "./orthocore/orthoMath";

const CATALOG_KEYS = new Set(CEPH_LANDMARKS_CATALOG.map((item) => item.key));

const LEGACY_TO_CATALOG_KEY: Partial<Record<LandmarkCode, string>> = {
  U1: "U1Tip",
  U1A: "U1Apex",
  L1: "L1Tip",
  L1A: "L1Apex",
  Prn: "Pn",
};

const CATALOG_TO_LEGACY_KEY: Record<string, LandmarkCode> = {
  U1Tip: "U1",
  U1Apex: "U1A",
  L1Tip: "L1",
  L1Apex: "L1A",
  Pn: "Prn",
};

function clampNorm(value: number): number {
  return Math.max(0.01, Math.min(0.99, value));
}

export interface MiniCephLandmarkSuggestionResult {
  /** Merged landmarks preserving every doctor-placed landmark and adding suggested missing landmarks. */
  landmarks: Record<string, Point2D>;
  /** Exact catalog keys that were newly suggested and require manual doctor review. */
  suggestedKeys: string[];
  /** Whether anchor landmarks (S and N) were already placed to personalize the anatomical frame. */
  usedAnchorFrame: boolean;
}

/**
 * Suggests missing cephalometric landmarks in normalized 0..1 coordinates for manual doctor review.
 * Never overwrites landmarks already placed by the clinician, never persists, and never approves.
 */
export function suggestMiniCephLandmarks(
  width: number,
  height: number,
  existingLandmarks: Record<string, Point2D>,
): MiniCephLandmarkSuggestionResult {
  const safeW = Math.max(100, Math.round(width));
  const safeH = Math.max(100, Math.round(height));

  const legacyExisting: Partial<Record<LandmarkCode, Pt>> = {};
  for (const [key, pt] of Object.entries(existingLandmarks)) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const legacyKey = (CATALOG_TO_LEGACY_KEY[key] ?? key) as LandmarkCode;
    legacyExisting[legacyKey] = { x: pt.x * safeW, y: pt.y * safeH };
  }

  const usedAnchorFrame = Boolean(legacyExisting.S && legacyExisting.N);
  const rawSuggested = suggestLandmarks(safeW, safeH, legacyExisting);

  const merged: Record<string, Point2D> = { ...existingLandmarks };
  const suggestedKeys: string[] = [];

  for (const [legacyCode, pixelPt] of Object.entries(rawSuggested) as Array<[LandmarkCode, Pt]>) {
    const targetKey = LEGACY_TO_CATALOG_KEY[legacyCode] ?? legacyCode;
    if (!CATALOG_KEYS.has(targetKey)) continue;
    if (Object.hasOwn(existingLandmarks, targetKey)) continue;
    if (!pixelPt || !Number.isFinite(pixelPt.x) || !Number.isFinite(pixelPt.y)) continue;
    merged[targetKey] = {
      x: Number(clampNorm(pixelPt.x / safeW).toFixed(4)),
      y: Number(clampNorm(pixelPt.y / safeH).toFixed(4)),
    };
    suggestedKeys.push(targetKey);
  }

  // Derive Col (columella) between Pn and Sn if both exist and Col is not yet placed
  if (!Object.hasOwn(existingLandmarks, "Col") && CATALOG_KEYS.has("Col") && merged.Pn && merged.Sn) {
    merged.Col = {
      x: Number(clampNorm(merged.Sn.x + (merged.Pn.x - merged.Sn.x) * 0.45).toFixed(4)),
      y: Number(clampNorm(merged.Sn.y + (merged.Pn.y - merged.Sn.y) * 0.35).toFixed(4)),
    };
    suggestedKeys.push("Col");
  }

  return { landmarks: merged, suggestedKeys, usedAnchorFrame };
}
