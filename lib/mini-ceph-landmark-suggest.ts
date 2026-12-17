import { suggestLandmarks, type LandmarkCode } from "./ceph";
import { CEPH_LANDMARKS_CATALOG, type Point2D } from "./orthocore/orthoMath";
import { detectProfile, type ProfileRaster } from "./mini-ceph-profile";

type Points = Record<string, Point2D>;
const names: Partial<Record<LandmarkCode, string>> = {
  U1: "U1Tip", U1A: "U1Apex", L1: "L1Tip", L1A: "L1Apex", Prn: "Pn",
};
const clamp = (n: number) => Math.max(0.01, Math.min(0.99, n));
const distance = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

export interface MiniCephLandmarkSuggestionResult {
  landmarks: Points;
  suggestedKeys: string[];
  usedAnchorFrame: boolean;
  registration: "SN" | "NMe" | "profile" | "template";
  clipped: string[];
}

// Two-point similarity transform in pixel space, including non-square radiographs.
function align(source: Points, a: string, b: string, first: Point2D, last: Point2D): Points {
  const dx = source[b].x - source[a].x, dy = source[b].y - source[a].y;
  const u = last.x - first.x, v = last.y - first.y;
  const scale = dx * dx + dy * dy;
  const c = (u * dx + v * dy) / scale, s = (v * dx - u * dy) / scale;
  return Object.fromEntries(Object.entries(source).map(([key, p]) => {
    const x = p.x - source[a].x, y = p.y - source[a].y;
    return [key, { x: first.x + c * x - s * y, y: first.y + s * x + c * y }];
  }));
}

function template(width: number, height: number, sn: boolean): Points {
  const raw = suggestLandmarks(width, height, sn ? { S: { x: 0, y: 0 }, N: { x: 1000, y: 0 } } : {});
  const points: Points = {};
  for (const [code, pt] of Object.entries(raw)) points[names[code as LandmarkCode] ?? code] = pt;
  const { Pn, Sn, OcclP, OcclA } = points;
  points.Col = { x: Sn.x + (Pn.x - Sn.x) * 0.45, y: Sn.y + (Pn.y - Sn.y) * 0.35 };
  // Two distinct review handles around the posterior contact along the plane normal.
  const dx = OcclA.x - OcclP.x, dy = OcclA.y - OcclP.y;
  points.U6 = { x: OcclP.x + dy * 0.035, y: OcclP.y - dx * 0.035 };
  points.L6 = { x: OcclP.x - dy * 0.035, y: OcclP.y + dx * 0.035 };
  return points;
}

/** Pass only clinician-reviewed points. No I/O, calibration, persistence or approvals. */
export function suggestMiniCephLandmarks(
  width: number, height: number, existingLandmarks: Points,
  options: { raster?: ProfileRaster; facingLeft?: boolean } = {},
): MiniCephLandmarkSuggestionResult {
  const landmarks = { ...existingLandmarks };
  const suggestedKeys: string[] = [], clipped: string[] = [];
  let registration: MiniCephLandmarkSuggestionResult["registration"] = "template";
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) {
    return { landmarks, suggestedKeys, clipped, usedAnchorFrame: false, registration };
  }
  const left = options.facingLeft ?? false;
  const flip = (x: number) => left ? 1 - x : x;
  const px = (p: Point2D) => ({ x: p.x * width, y: p.y * height });
  const fixed: Points = {};
  for (const { key } of CEPH_LANDMARKS_CATALOG) {
    const p = existingLandmarks[key];
    if (p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) fixed[key] = px({ x: flip(p.x), y: p.y });
  }
  const { S, N, Me } = fixed;
  const unit = Math.min(width, height);
  const sn = template(1000, 1000, true);
  let model: Points;
  if (S && N && N.x - S.x > 0.06 * unit) {
    registration = "SN";
    model = align(sn, "S", "N", S, N);
  } else if (N && Me && Me.y - N.y > 0.12 * unit) {
    registration = "NMe";
    model = align(sn, "N", "Me", N, Me);
  } else {
    const r = options.raster;
    const profile = r && Math.abs(r.width * height - r.height * width) <= Math.max(width, height)
      ? detectProfile(r, left) : undefined;
    if (profile) {
      registration = "profile";
      model = align(sn, "Pn", "PogS", px(profile.Pn), px(profile.PogS));
    } else {
      model = template(Math.max(100, width), Math.max(100, height), false);
      for (const p of Object.values(model)) {
        p.x *= width / Math.max(100, width);
        p.y *= height / Math.max(100, height);
      }
    }
  }

  // Local inverse-distance interpolation of residuals, regularized to zero far from edits.
  // Never feed previous unreviewed proposals back as control points.
  const radius = Math.min(unit * 0.25, distance(model.S, model.N) * 0.55);
  for (const { key } of CEPH_LANDMARKS_CATALOG) {
    if (Object.hasOwn(existingLandmarks, key)) continue;
    const base = model[key];
    if (!base) continue;
    let dx = 0, dy = 0, weight = 1;
    for (const [anchor, target] of Object.entries(fixed)) {
      const src = model[anchor];
      if (!src) continue;
      const w = 1 / (0.04 + (distance(base, src) / radius) ** 2);
      const limit = Math.min(1, radius / Math.max(1, distance(src, target)));
      dx += w * limit * (target.x - src.x);
      dy += w * limit * (target.y - src.y);
      weight += w;
    }
    const x = flip((base.x + dx / weight) / width), y = (base.y + dy / weight) / height;
    if (x !== clamp(x) || y !== clamp(y)) clipped.push(key);
    landmarks[key] = { x: clamp(x), y: clamp(y) };
    suggestedKeys.push(key);
  }
  return { landmarks, suggestedKeys, clipped, usedAnchorFrame: registration === "SN", registration };
}
