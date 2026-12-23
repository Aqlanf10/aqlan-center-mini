import { describe, expect, it } from "vitest";
import { compileMiniFrontalTrace, MINI_FRONTAL_FORMULA, verifyMiniFrontalRaster, type VerifiedMiniFrontalRaster } from "../lib/mini-ortho-frontal-trace";
const scope = { patientId: 2, caseId: 9 };
const raster: VerifiedMiniFrontalRaster = { ...scope, documentId: 5, stage: "T0", width: 400, height: 200, view: "extraoral_frontal" };
const p = (x: number, y: number) => ({ x, y });
const landmarks = {
  Tr: p(.5, .1), G: p(.5, .3), Sn: p(.5, .5), MeS: p(.5, .7),
  PuR: p(.35, .35), PuL: p(.65, .35), ChR: p(.3, .6), ChL: p(.7, .6),
  AlR: p(.4, .45), AlL: p(.6, .45), MidDental: p(.55, .6),
};
const raw = { documentId: 5, stage: "T0", view: "extraoral_frontal", landmarks };
const calibration = { first: p(.1, .1), second: p(.2, .1), measuredMm: 10, reference: "Synthetic 10 mm bar" };
function read(input: unknown) {
  const result = compileMiniFrontalTrace(scope, raster, input);
  if (!result.ok) throw new Error(result.reason);
  return result;
}
describe("case-scoped frontal draft geometry", () => {
  it("requires an active registered frontal raster assigned to this case", () => {
    const row = { id: 5, patientId: 2, orthoCaseId: 9, kind: "photo", photoView: "extraoral_frontal",
      photoStage: "initial", mimeType: "image/jpeg", width: 400, height: 200, removedAt: null };
    expect(verifyMiniFrontalRaster(scope, row)).toEqual(raster);
    for (const change of [{ patientId: 3 }, { orthoCaseId: null }, { kind: "xray" }, { photoView:"extraoral_smile" },
      { photoStage: null }, { width: null }, { mimeType: "application/pdf" }, { removedAt: "synthetic" }]) {
      expect(verifyMiniFrontalRaster(scope, { ...row, ...change })).toBeNull();
    }
  });
  it("records observed ratios and a true zero without interpreting them", () => {
    const r = read({ ...raw, metrics: { FACIAL_UPPER_THIRD: 100 }, pixelsPerMm: 4 });
    expect(r.formulaVersion).toBe(MINI_FRONTAL_FORMULA);
    expect(r.metrics.slice(0,3).map(m => m.value)).toEqual([33.3, 33.3, 33.3]);
    expect(r.metrics.find(m => m.key === "COMMISSURE_CANT")?.value).toBe(0);
    expect(r.metrics.find(m => m.key === "NOSE_MOUTH_RATIO")?.value).toBe(200);
    expect(r.metrics.find(m => m.key === "MIDLINE_SHIFT_PHOTO")).toMatchObject({ value: null, unavailable: "calibration" });
    expect(r.metrics[0]).not.toHaveProperty("interpretation");
  });
  it("computes length only from a measured span on this raster", () => {
    expect(read({...raw, calibration}).metrics.find(m => m.key === "MIDLINE_SHIFT_PHOTO")?.value).toBe(5);
  });
  it.each([{...calibration, reference:" "}, {...calibration, second: calibration.first}, {...calibration, measuredMm:0}])(
    "rejects unlabelled, collapsed and zero-span calibrations", (invalid) => {
      expect(compileMiniFrontalTrace(scope, raster, {...raw, calibration:invalid})).toEqual({ok:false, reason:"calibration"});
    });
  it("rejects a different case, image, view, or stage", () => {
    expect(compileMiniFrontalTrace({...scope,caseId:8},raster,raw)).toMatchObject({ok:false,reason:"source"});
    for (const change of [{documentId:6}, {stage:"T1"}, {view:"extraoral_smile"}]) {
      expect(compileMiniFrontalTrace(scope, raster, {...raw,...change})).toMatchObject({ok:false,reason:"source"});
    }
  });
  it("withholds ratios and angles for collapsed or misordered geometry", () => {
    const r = read({...raw, landmarks:{...landmarks, G:p(.5,.55)}});
    expect(r.metrics.slice(0,3).map(m=>m.unavailable)).toEqual(["geometry","geometry","geometry"]);
    expect(r.metrics.find(m=>m.key==="COMMISSURE_CANT")?.value).toBe(0);
  });
  it("withholds degenerate lines while preserving other valid metrics", () => {
    const r = read({...raw, landmarks:{...landmarks, AlL:landmarks.AlR, PuL:landmarks.PuR}});
    for (const key of ["NOSE_MOUTH_RATIO","COMMISSURE_CANT"]) expect(r.metrics.find(m=>m.key===key))
      .toMatchObject({value:null,unavailable:"geometry"});
    expect(r.metrics[0].value).toBe(33.3);
  });
  it("rejects invalid points", () => {
    expect(compileMiniFrontalTrace(scope,raster,{...raw,landmarks:{Tr:p(-1,.5)}})).toMatchObject({ok:false,reason:"points"});

  });
  it("keeps an empty drawing without calibration unsavable", () => {
    expect(compileMiniFrontalTrace(scope, raster, { ...raw, landmarks: {}, calibration: null })).toMatchObject({ ok: false, reason: "no_metrics" });
  });
  it.each([
    { landmarks: { Tr: p(.5, .1) }, calibration: null },
    { landmarks: {}, calibration },
  ])("preserves incomplete progress as a draft without invented metrics: %j", partial => {
    const result = read({ ...raw, ...partial });
    expect(result.landmarks).toEqual(partial.landmarks);
    expect(result.calibration).toEqual(partial.calibration);
    expect(result.metrics.length).toBeGreaterThan(0);
    expect(result.metrics.every(metric => metric.value === null && metric.unavailable === "points")).toBe(true);
  });
});
