import { describe, it, expect } from "vitest";
import { CEPH_LANDMARKS_CATALOG } from "../lib/orthocore/orthoMath";
import { suggestMiniCephLandmarks as suggest } from "../lib/mini-ceph-landmark-suggest";
import { sampleCephImage } from "../lib/mini-ceph-profile";

// Synthetic contrast border only. These fixtures test registration, not clinical accuracy.
function profile(left = false, inverted = false, shift = 0) {
  const width = 320, height = 360;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const edge = y > 325 ? 105 : 230 + shift + Math.max(0, 48 - Math.abs(150 - y) * 1.5);
    for (let x = 0; x < width; x++) {
      const value = x < edge ? 166 : 27;
      data[4 * (y * width + (left ? width - 1 - x : x))] = inverted ? 255 - value : value;
    }
  }
  return { data, width, height };
}

describe("Mini ceph local proposal", () => {
  it("covers exactly the full catalog with separate editable molars and no calibration", () => {
    const result = suggest(1000, 1200, {});
    expect(result.suggestedKeys).toEqual(CEPH_LANDMARKS_CATALOG.map(l => l.key));
    expect(Object.keys(result.landmarks)).toHaveLength(30);
    expect(result.landmarks.U6).not.toEqual(result.landmarks.L6);
    expect(result.landmarks.U6).not.toEqual(result.landmarks.OcclP);
    expect(result.registration).toBe("template");
    expect(suggest(1000, 1200, result.landmarks).suggestedKeys).toEqual([]);
  });

  it("uses raster features, responds to translation and respects inversion and reflection", () => {
    const get = (left: boolean, inverted: boolean, shift = 0) =>
      suggest(640, 720, {}, { raster: profile(left, inverted, shift), facingLeft: left });
    const a = get(false, false), b = get(true, true), c = get(false, false, 10);
    for (const r of [a, b, c]) {
      expect(r.registration).toBe("profile");
      expect(r.suggestedKeys).toHaveLength(30);
    }
    for (const key of a.suggestedKeys) {
      expect(a.landmarks[key].x + b.landmarks[key].x).toBeCloseTo(1);
      expect(a.landmarks[key].y).toBeCloseTo(b.landmarks[key].y);
    }
    expect(c.landmarks.Pn.x - a.landmarks.Pn.x).toBeCloseTo(10 / 320);
  });

  it("falls back for inaccessible, flat, mismatched, incomplete or tiny rasters", () => {
    expect(sampleCephImage(null)).toBeUndefined();
    const r = profile();
    for (const raster of [profile(), { ...r, width: 0 }, { ...r, data: new Uint8ClampedArray() }]) {
      expect(suggest(900, 400, {}, { raster }).registration).toBe("template");
    }
    r.data.fill(148);
    expect(suggest(320, 360, {}, { raster: r }).registration).toBe("template");
    expect(suggest(NaN, 720, {}).suggestedKeys).toEqual([]);
  });

  it("prefers manual anchors, propagates local corrections and never overwrites edits", () => {
    const fixed = Object.freeze({ S: { x: 0.32, y: 0.23 }, N: { x: 0.67, y: 0.2 } });
    const a = suggest(640, 720, fixed, { raster: profile() });
    expect(a.registration).toBe("SN");
    const OcclP = { ...a.landmarks.OcclP, x: a.landmarks.OcclP.x + 0.04 };
    const b = suggest(640, 720, { ...fixed, OcclP });
    expect(b.landmarks).toMatchObject({ ...fixed, OcclP });
    expect(b.suggestedKeys).toHaveLength(27);
    expect(b.suggestedKeys).not.toContain("OcclP");
    expect(b.landmarks.L6.x).toBeGreaterThan(a.landmarks.L6.x);
    expect(b.landmarks.U6.x).toBeGreaterThan(a.landmarks.U6.x);
    expect(suggest(640, 720, { N: fixed.N, Me: { x: 0.58, y: 0.84 } }).registration).toBe("NMe");
  });

  it("keeps degenerate anchors from collapsing the template and flags edge clipping", () => {
    const S = { x: 0.2, y: 0.3 };
    expect(suggest(900, 550, { S, N: S }).usedAnchorFrame).toBe(false);
    const r = suggest(900, 550, { S, N: { x: 0.95, y: 0.29 } });
    expect(r.clipped.length).toBeGreaterThan(0);
    for (const k of r.suggestedKeys) {
      for (const v of [r.landmarks[k].x, r.landmarks[k].y]) {
        expect(v).toBeGreaterThanOrEqual(0.01);
        expect(v).toBeLessThanOrEqual(0.99);
      }
    }
  });
});
