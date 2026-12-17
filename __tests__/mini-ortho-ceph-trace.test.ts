import { describe, expect, it } from "vitest";
import { compileMiniCephTrace, verifyMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";

const scope = { patientId: 7, caseId: 5 };
const raster = { ...scope, documentId: 3, stage: "T0" as const, width: 1200, height: 600 };
const trace = {
  documentId: 3, stage: "T0", system: "steiner",
  landmarks: { S: { x: 0.3, y: 0.3 }, N: { x: 0.5, y: 0.3 }, A: { x: 0.4, y: 0.5 }, B: { x: 0.4, y: 0.7 } },
  calibration: { first: { x: 0.1, y: 0.2 }, second: { x: 0.2, y: 0.4 }, mm: 20 },
};

describe("Mini unified ceph draft compiler", () => {
  it("uses both axes of the actual raster; does not accept client metrics, scale or approvals", () => {
    const result = compileMiniCephTrace(scope, raster, {
      ...trace, pixelsPerMm: 999, approvedBy: "Impersonated", metrics: [{ key: "SNA", value: 999 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.reason);
    expect(result.pixelsPerMm).toBeCloseTo(Math.hypot(120, 120) / 20);
    expect(result.metrics.find(metric => metric.key === "SNA")?.value).toBeCloseTo(45);
    expect(result).not.toHaveProperty("approvedBy");
    expect(result.readyForApproval).toBe(false);
  });

  it("keeps an empty drawing without calibration unsavable", () => {
    expect(compileMiniCephTrace(scope, raster, { ...trace, landmarks: {}, calibration: null })).toMatchObject({ ok: false, reason: "no_metrics" });
  });
  it.each([
    { landmarks: { S: { x: 0.3, y: 0.3 } }, calibration: null },
    { landmarks: {}, calibration: trace.calibration },
  ])("retains incomplete draft progress without inventing measurements: %j", partial => {
    const result = compileMiniCephTrace(scope, raster, { ...trace, ...partial });
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.reason);
    expect(result.landmarks).toEqual(partial.landmarks);
    expect(result.calibration).toEqual(partial.calibration);
    expect(result.metrics.every(metric => metric.value === null)).toBe(true);
    expect(result.readyForApproval).toBe(false);
  });

  it("rejects mismatches of case, patient, image, and stage", () => {
    for (const mismatch of [
      { caseId: 6 }, { patientId: 8 }, { documentId: 4 }, { stage: "T1" as const }, { width: 0 },
    ]) {
      expect(compileMiniCephTrace(scope, { ...raster, ...mismatch }, trace)).toEqual({ ok: false, reason: "source" });
    }
  });

  it("does not synthesize a calibration or accept zero-length landmarks of the scale", () => {
    expect(compileMiniCephTrace(scope, raster, { ...trace, calibration: null, calibrationValid: true })).toMatchObject({
      ok: true, pixelsPerMm: null, readyForApproval: false,
    });
    expect(compileMiniCephTrace(scope, raster, { ...trace, calibration: {
      ...trace.calibration, second: trace.calibration.first,
    } })).toEqual({ ok: false, reason: "calibration" });
  });

  it("rejects unknown labels or non-normalized positions instead of counting them toward approval", () => {
    expect(compileMiniCephTrace(scope, raster, { ...trace, landmarks: { ...trace.landmarks, Fake: { x: 0.3, y: 0.4 } } })).toEqual({
      ok: false, reason: "landmarks",
    });
    expect(compileMiniCephTrace(scope, raster, { ...trace, landmarks: { ...trace.landmarks, S: { x: 2, y: 0.3 } } })).toEqual({
      ok: false, reason: "landmarks",
    });
  });
});

describe("trace source from the case document store", () => {
  const original = { id: 3, patientId: 7, orthoCaseId: 5, kind: "xray", photoView: "lateral_ceph",
    photoStage: "initial", mimeType: "image/png", width: 1200, height: 600, removedAt: null };
  it("uses a labeled lateral radiograph and an explicit clinical stage", () => {
    expect(verifyMiniCephRaster(scope, original)).toEqual(raster);
  });
  it("does not infer provenance from a filename, placeholder dimensions, or an older unrelated image", () => {
    for (const change of [{ kind: "photo" }, { patientId: 8 }, { orthoCaseId: null }, { orthoCaseId: 6 },
      { photoView: "panoramic" }, { photoStage: null }, { mimeType: "image/svg+xml" },
      { width: null }, { removedAt: "2026-12-13T02:30:00Z" }]) {
      expect(verifyMiniCephRaster(scope, { ...original, ...change })).toBeNull();
    }
  });
});

describe("Wits on the documented line", () => {
  const image = { ...raster, width: 240, height: 160 };
  const pt = (x: number, y: number) => ({ x: x / image.width, y: y / image.height });
  const fixed = { S: pt(30, 10), N: pt(100, 10), A: pt(146, 80), B: pt(140, 120), OcclP: pt(70, 100), U1Tip: pt(170, 135) };
  const input = { ...trace, calibration: { first: pt(30, 145), second: pt(50, 145), mm: 10 } };
  it("uses the explicitly placed line, with method and version recorded", () => {
    const result = compileMiniCephTrace(scope, image, { ...input, landmarks: { ...fixed, OcclA: pt(170, 100) } });
    if (!result.ok) throw Error(result.reason);
    expect(result.formulaVersion).toContain("mini-explicit-wits-v1");
    expect(result.metrics.find(metric => metric.key === "WITS_MM")).toMatchObject({
      value: 3, source: "ceph_manually_traced_occlp_occla", normRange: "", interpretation: "",
    });
  });
  it("does not substitute the single incisal edge when OcclA is removed", () => {
    const result = compileMiniCephTrace(scope, image, { ...input, landmarks: fixed });
    if (!result.ok) throw Error(result.reason);
    expect(result.metrics.find(metric => metric.key === "WITS_MM")).toMatchObject({ value: null, interpretation: "حدّد النقاط: OcclA." });
    expect(result.metrics.find(metric => metric.key === "SNA")?.value).toBeGreaterThan(0);
  });
  it("keeps valid angles but requests calibration or distinct endpoints for Wits", () => {
    const unscaled = compileMiniCephTrace(scope, image, { ...input, calibration: null, landmarks: { ...fixed, OcclA: pt(170, 100) } });
    const collapsed = compileMiniCephTrace(scope, image, { ...input, landmarks: { ...fixed, OcclA: fixed.OcclP } });
    for (const [result, ask] of [[unscaled, "عاير"], [collapsed, "افصل"]] as const) {
      if (!result.ok) throw Error(result.reason);
      expect(result.metrics.find(metric => metric.key === "WITS_MM")).toMatchObject({ value: null, interpretation: expect.stringContaining(ask) });
      expect(result.metrics.find(metric => metric.key === "SNB")?.value).toBeGreaterThan(0);
    }
  });
});
