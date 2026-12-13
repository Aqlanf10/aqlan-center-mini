import { describe, expect, it } from "vitest";
import { calculateMiniCastDraft as calculate, recordedMiniCastStage } from "@/lib/mini-ortho-cast-input";

const permanent = { stage: "permanent", toothWidths: {}, measurements: {} };
const mixed = {
  stage: "mixed",
  measurements: { sex: "female", spaceMode: "quadrant", canineSource: "predicted", moyersConfidence: 75 },
};

describe("Mini cast input", () => {
  it.each([undefined, null, "primary", "deciduous", "mixed"])("does not infer a permanent diagnosis from stage %s", stage => {
    expect(calculate(permanent, stage)).toEqual({ ok: false, code: "CAST_STAGE_MISMATCH" });
  });
  it("keeps missing data distinct from zero and preserves signed entry", () => {
    expect(calculate({ ...permanent, measurements: { overjet: -1, overbite: 0 } }, "permanent"))
      .toMatchObject({ ok: true, input: { measurements: { overjet: -1, overbite: 0, curveOfSpee: null } } });
  });
  it.each(["0", -1, Infinity, NaN])("rejects invalid tooth widths %s", value => {
    expect(calculate({ ...permanent, toothWidths: { 11: value } }, "permanent").ok).toBe(false);
  });
  it("returns indices without embedding treatment recommendations", () => {
    const result = calculate({ ...permanent, measurements: { premolarBasalWidthU: 40, premolarDiameterPmdU: 36 } }, "permanent");
    expect(result.ok).toBe(true);
    if (!result.ok || !("ashleyExpansionDiff" in result.computed)) throw new Error("missing permanent analysis");
    expect(result.computed.ashleyExpansionDiff).toBe(4);
    for (const key of ["upperArchPlan", "careyPlan", "ashleyExpansionPossible", "ashleyInferenceI", "ashleyHoweCategory"]) {
      expect(result.computed).not.toHaveProperty(key);
    }
  });
  it("does not accept client-supplied outputs or unknown tooth identifiers", () => {
    expect(calculate({ ...permanent, computed: {} }, "permanent").ok).toBe(false);
    expect(calculate({ ...permanent, toothWidths: { 51: 5 } }, "permanent").ok).toBe(false);
  });
  it("requires explicit mixed settings, and does not silently override them", () => {
    const measurements = { ...mixed.measurements, overjet: 0, w42: 5 };
    expect(calculate({ ...mixed, measurements }, "mixed")).toMatchObject({ ok: true, input: { measurements } });
    expect(calculate({ ...mixed, measurements: { ...measurements, moyersConfidence: 90 } }, "mixed").ok).toBe(false);
    expect(calculate({ ...mixed, measurements: { ...measurements, dentitionType: "permanent" } }, "mixed").ok).toBe(false);
  });
});

describe("documented dentition", () => {
  const savedExam = (status: string, value: string) => ({
    clinicalExam: { intraoral: { dentitionStage: { status, value } } },
  });
  it("accepts the actual saved Arabic exam label", () => {
    expect(recordedMiniCastStage(savedExam("finding", "أسنان مختلطة مبكرة (Early Mixed Dentition)"))).toBe("mixed");
  });
  it("does not infer from blank, unchecked, misleading or workspace-default values", () => {
    expect(recordedMiniCastStage({ clinicalExam: { dentitionStage: "permanent" } })).toBeNull();
    expect(recordedMiniCastStage(savedExam("not_examined", "permanent"))).toBeNull();
    expect(recordedMiniCastStage(savedExam("finding", "not permanent"))).toBeNull();
    expect(recordedMiniCastStage(savedExam("normal", ""))).toBeNull();
  });
});
