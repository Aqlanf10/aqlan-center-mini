import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { calculateMiniCastDraft } from "@/lib/mini-ortho-cast-input";
import {
  EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
  EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
  EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE,
  EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
} from "@/lib/orthocore/orthoMath";
import {
  CAST_DIMENSIONS,
  FL_CODES,
  MIXED_DETAIL_KEYS,
  PERMANENT_DIMENSIONS,
  PERMANENT_OPTIONS_EMPTY,
  TOOTH_CODES,
} from "./constants";
import type { CastFormDraftState, MixedProtocolState, ViewMode } from "./types";

export const castDecimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 21 });

export function fmtNum(v: unknown, fallback = "—"): string {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : fallback;
}

export function fmtSigned(v: unknown, fallback = "—"): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return v > 0 ? `+${v}` : String(v);
}

export function discTone(v: unknown, warn = 0, danger = -2): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "text-slate-400";
  if (v < danger) return "text-rose-700";
  if (v < warn) return "text-amber-700";
  return "text-emerald-700";
}

export function readNumber(text: string): number | null {
  if (!text) return null;
  const raw = text
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace("٫", ".");
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw new Error("أدخل قياسًا رقميًا، مثل 4.5 أو ٤٫٥.");
  }
  return Number(raw);
}

export function formFromDraft(input: SavedMiniCastDraft["input"]): CastFormDraftState {
  const values: Record<string, string> = {};
  const copy = (key: string, value: unknown) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const text = String(value);
    values[key] = /e/i.test(text) ? castDecimal.format(value) : text;
  };
  const measurements = input.measurements as Record<string, unknown>;
  for (const [key] of CAST_DIMENSIONS) copy(key, measurements[key]);
  if (input.stage === "permanent") {
    const detail = input.measurements as {
      flWidths?: Partial<Record<(typeof FL_CODES)[number], number | null>>;
      littleContacts?: readonly (number | null)[];
    };
    for (const [key] of PERMANENT_DIMENSIONS) copy(key, measurements[key]);
    for (const key of TOOTH_CODES) copy(`tooth${key}`, input.toothWidths[key]);
    for (const key of FL_CODES) copy(`fl${key}`, detail.flWidths?.[key]);
    for (let index = 0; index < 5; index++) copy(`little${index}`, detail.littleContacts?.[index]);
    copy("spaceU", input.spaceAvailableUpper);
    copy("spaceL", input.spaceAvailableLower);
    return { values, ...PERMANENT_OPTIONS_EMPTY };
  }
  for (const key of MIXED_DETAIL_KEYS) copy(key, measurements[key]);
  return {
    values,
    sex: typeof measurements.sex === "string" ? measurements.sex : "",
    confidence: String(measurements.moyersConfidence),
    spaceMode: String(measurements.spaceMode),
    canineSource: String(measurements.canineSource),
  };
}

export function buildEducationalExampleDraft(mode: ViewMode): SavedMiniCastDraft | null {
  if (mode === "permanent") {
    const res = calculateMiniCastDraft(
      {
        stage: "permanent",
        toothWidths: EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
        spaceAvailableUpper: EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE.upper,
        spaceAvailableLower: EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE.lower,
        measurements: EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
      },
      "permanent",
    );
    return res.ok ? ({ ...res, id: "example-permanent", createdAt: "", status: "draft" } as SavedMiniCastDraft) : null;
  }
  const { dentitionType: _ignored, ...mixedMeas } = EDUCATIONAL_EXAMPLE_MIXED_INPUTS;
  void _ignored;
  const res = calculateMiniCastDraft({ stage: "mixed", measurements: mixedMeas }, "mixed");
  return res.ok ? ({ ...res, id: "example-mixed", createdAt: "", status: "draft" } as SavedMiniCastDraft) : null;
}

export function buildPermanentCastPayload(values: Record<string, string>) {
  const get = (key: string) => readNumber(values[key]?.trim() ?? "");
  const common = Object.fromEntries(CAST_DIMENSIONS.map(([key]) => [key, get(key)]));
  const toothWidths = Object.fromEntries(TOOTH_CODES.map((key) => [key, get(`tooth${key}`)]));
  const measurements = {
    ...common,
    ...Object.fromEntries(PERMANENT_DIMENSIONS.map(([key]) => [key, get(key)])),
    flWidths: Object.fromEntries(FL_CODES.map((key) => [key, get(`fl${key}`)])),
    littleContacts: Array.from({ length: 5 }, (_, i) => get(`little${i}`)),
  };
  return {
    stage: "permanent" as const,
    toothWidths,
    measurements,
    spaceAvailableUpper: get("spaceU"),
    spaceAvailableLower: get("spaceL"),
  };
}

export function buildMixedCastPayload(values: Record<string, string>, protocol: MixedProtocolState) {
  const get = (key: string) => readNumber(values[key]?.trim() ?? "");
  const common = Object.fromEntries(CAST_DIMENSIONS.map(([key]) => [key, get(key)]));
  const measurements = {
    ...common,
    ...Object.fromEntries(MIXED_DETAIL_KEYS.map((key) => [key, get(key)])),
    sex: protocol.sex,
    moyersConfidence: Number(protocol.confidence),
    spaceMode: protocol.spaceMode,
    canineSource: protocol.canineSource,
  };
  return {
    stage: "mixed" as const,
    measurements,
  };
}

export function computeLiveCastPreview(
  viewMode: ViewMode,
  values: Record<string, string>,
  protocol: MixedProtocolState,
  protocolReady: boolean,
): SavedMiniCastDraft | null {
  try {
    if (viewMode === "permanent") {
      const checked = calculateMiniCastDraft(buildPermanentCastPayload(values), "permanent");
      if (!checked.ok) return null;
      return { ...checked, id: "live-preview-permanent", createdAt: "", status: "draft" as const } as SavedMiniCastDraft;
    }
    // Mixed Dentition: NEVER default sex to "male" in preview!
    if (!protocolReady) return null;
    const checked = calculateMiniCastDraft(buildMixedCastPayload(values, protocol), "mixed");
    if (!checked.ok) return null;
    return { ...checked, id: "live-preview-mixed", createdAt: "", status: "draft" as const } as SavedMiniCastDraft;
  } catch {
    return null;
  }
}
