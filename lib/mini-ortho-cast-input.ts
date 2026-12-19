import { INTRAORAL_QUICK_OPTIONS } from "./orthocore/clinicalQuickOptions";
import {
  computeMixedDentitionSuite,
  computePermanentModelSuite,
  createEmptyMixedDentitionInputs,
  createEmptyPermanentCastInputs,
} from "./orthocore/orthoMath";

type Stage = "permanent" | "mixed";
type Dictionary = Record<string, unknown>;
const object = (v: unknown): v is Dictionary =>
  v !== null && typeof v === "object" && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const toothCode = /^[1-4][1-6]$/;
const hasOnly = (v: Dictionary, keys: readonly string[]) => Object.keys(v).every(key => keys.includes(key));
const isMeasurement = (v: unknown, signed = false): v is number =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 300 && (signed || v >= 0);
const optionalMeasurement = (v: unknown, signed = false): v is number | null => v === null || isMeasurement(v, signed);

function fillMeasurements<T extends object>(blank: T, input: Dictionary, fields: string[]): boolean {
  const output = blank as Dictionary;
  for (const field of fields) {
    if (!Object.hasOwn(input, field)) continue;
    if (!optionalMeasurement(input[field], field === "overjet" || field === "overbite")) return false;
    output[field] = input[field];
  }
  return true;
}

const documentedStageByLabel = new Map<string, Stage | "primary">();
const documentedOptionKeys: Readonly<Record<string, Stage | "primary">> = {
  "Complete Permanent Dentition": "permanent",
  "Early Mixed Dentition": "mixed",
  "Late Mixed Dentition": "mixed",
  "Primary Dentition": "primary",
  "Permanent Dentition (3rd molars unerupted)": "permanent",
};
for (const option of INTRAORAL_QUICK_OPTIONS.dentitionStage) {
  const stage = documentedOptionKeys[option.valueEn];
  if (!stage) continue;
  for (const label of [option.valueAr, option.valueEn]) documentedStageByLabel.set(label.toLowerCase(), stage);
}
for (const [label, stage] of [
  ["permanent", "permanent"], ["mixed", "mixed"], ["primary", "primary"], ["deciduous", "primary"],
  ["إطباق دائم مكتمل (باستثناء الأرحاء الثالثة)", "permanent"],
] as const) documentedStageByLabel.set(label, stage);

/** The normalized workspace also holds a default permanent value; it is not clinical evidence. */
export function recordedMiniCastStage(caseRecord: unknown): Stage | "primary" | null {
  if (!object(caseRecord) || !object(caseRecord.clinicalExam) ||
      !object(caseRecord.clinicalExam.intraoral) || !object(caseRecord.clinicalExam.intraoral.dentitionStage)) return null;
  const exam = caseRecord.clinicalExam.intraoral.dentitionStage;
  if ((exam.status !== "normal" && exam.status !== "finding" && exam.status !== "recorded") ||
      typeof exam.value !== "string") return null;
  return documentedStageByLabel.get(exam.value.trim().toLowerCase()) ?? null;
}

/** Pure calculator boundary. Documented stage must come from the authenticated case, not the submitted draft. */
export function calculateMiniCastDraft(payload: unknown, documentedStage: unknown) {
  if (!object(payload) || (payload.stage !== "permanent" && payload.stage !== "mixed")) {
    return { ok: false, code: "INVALID_CAST_INPUT" } as const;
  }
  const stage: Stage = payload.stage;
  if (stage !== documentedStage) return { ok: false, code: "CAST_STAGE_MISMATCH" } as const;
  const invalid = { ok: false, code: "INVALID_CAST_INPUT" } as const;

  if (stage === "permanent") {
    if (!hasOnly(payload, ["stage", "toothWidths", "spaceAvailableUpper", "spaceAvailableLower", "measurements"]) ||
        !object(payload.toothWidths) || !object(payload.measurements)) return invalid;
    const measurements = createEmptyPermanentCastInputs();
    const scalarFields = Object.keys(measurements).filter(key => key !== "flWidths" && key !== "littleContacts");
    const submitted = payload.measurements;
    if (!hasOnly(submitted, Object.keys(measurements)) ||
        !fillMeasurements(measurements, submitted, scalarFields)) return invalid;
    if (Object.hasOwn(submitted, "littleContacts")) {
      const contacts = submitted.littleContacts;
      if (!Array.isArray(contacts) || contacts.length !== 5) return invalid;
      const [a, b, c, d, e] = contacts;
      if (!(optionalMeasurement(a) && optionalMeasurement(b) && optionalMeasurement(c) &&
        optionalMeasurement(d) && optionalMeasurement(e))) return invalid;
      measurements.littleContacts = [a, b, c, d, e];
    }
    if (Object.hasOwn(submitted, "flWidths")) {
      if (!object(submitted.flWidths) || !hasOnly(submitted.flWidths, Object.keys(measurements.flWidths)) ||
          !fillMeasurements(measurements.flWidths, submitted.flWidths, Object.keys(measurements.flWidths))) return invalid;
    }
    const toothWidths: Record<string, number> = {};
    for (const [key, width] of Object.entries(payload.toothWidths)) {
      if (!toothCode.test(key) || !optionalMeasurement(width)) return invalid;
      if (width !== null) toothWidths[key] = width;
    }
    const spaceAvailableUpper = payload.spaceAvailableUpper ?? null;
    const spaceAvailableLower = payload.spaceAvailableLower ?? null;
    if (!optionalMeasurement(spaceAvailableUpper) || !optionalMeasurement(spaceAvailableLower)) return invalid;
    const input = { stage, toothWidths, spaceAvailableUpper, spaceAvailableLower, measurements };
    // A draft records measurements and numerical indices, not treatment decisions.
    const { upperArchPlan, careyPlan, ashleyExpansionPossible, ashleyInferenceI, ashleyHoweCategory, ...computed } =
      computePermanentModelSuite(toothWidths, spaceAvailableUpper, spaceAvailableLower, measurements, stage);
    void [upperArchPlan, careyPlan, ashleyExpansionPossible, ashleyInferenceI, ashleyHoweCategory];
    return { ok: true, input, computed } as const;
  }

  const submitted = payload.measurements;
  const measurements = createEmptyMixedDentitionInputs(stage);
  const options = ["sex", "spaceMode", "canineSource", "moyersConfidence"];
  const fields = Object.keys(measurements).filter(key => key !== "dentitionType" && !options.includes(key));
  if (!hasOnly(payload, ["stage", "measurements"]) || !object(submitted) ||
      !hasOnly(submitted, [...fields, ...options]) ||
      !fillMeasurements(measurements, submitted, fields)) return invalid;
  const { sex, moyersConfidence, spaceMode, canineSource } = submitted;
  if ((sex !== "male" && sex !== "female") ||
      (moyersConfidence !== 50 && moyersConfidence !== 75 && moyersConfidence !== 85 && moyersConfidence !== 95) ||
      (spaceMode !== "quadrant" && spaceMode !== "arch_perimeter") ||
      (canineSource !== "radiographic" && canineSource !== "predicted")) return invalid;
  Object.assign(measurements, { sex, moyersConfidence, spaceMode, canineSource });
  const { dentitionType: _stage, ...normalized } = measurements;
  void _stage;
  return { ok: true, input: { stage, measurements: normalized }, computed: computeMixedDentitionSuite(measurements) } as const;
}
