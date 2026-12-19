"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { calculateMiniCastDraft } from "@/lib/mini-ortho-cast-input";
import {
  describeMiniCastDraftTitle,
  extractUnifiedMiniCastMetrics,
  formatCastValue,
  type UnifiedCastMetric,
} from "@/lib/mini-ortho-cast-results";
import { INTRAORAL_QUICK_OPTIONS } from "@/lib/orthocore/clinicalQuickOptions";
import {
  EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
  EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
  EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE,
  EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
} from "@/lib/orthocore/orthoMath";

type RecordedStage = "permanent" | "mixed" | "primary" | null;
type ViewMode = "permanent" | "mixed";

const upperArchTeeth = ["16", "15", "14", "13", "12", "11", "21", "22", "23", "24", "25", "26"] as const;
const lowerArchTeeth = ["46", "45", "44", "43", "42", "41", "31", "32", "33", "34", "35", "36"] as const;
const toothCodes = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6].map((t) => String(q * 10 + t)));
const incisors = ["12", "11", "21", "22", "42", "41", "31", "32"] as const;
const flCodes = ["42", "41", "31", "32"] as const;

const dimensions = [
  ["overjet", "البروز الأفقي (Overjet)"],
  ["overbite", "التراكب العمودي (Overbite)"],
  ["intercanineU", "المسافة بين النابين العلويين"],
  ["intercanineL", "المسافة بين النابين السفليين"],
  ["intermolarU", "المسافة بين الأرحاء العلوية"],
  ["intermolarL", "المسافة بين الأرحاء السفلية"],
] as const;

const permanentCaliperRows = [
  ["intercanineU", "عرض بين الأنياب العلوي (3-3 U)", "Cusp tips 13–23"],
  ["intercanineL", "عرض بين الأنياب السفلي (3-3 L)", "Cusp tips 43–33"],
  ["interpremolarU", "عرض الضواحك العلوي (4-4 Pont)", "Distal pit 14–24"],
  ["premolarDiameterPmdU", "قطر الضواحك العلوي (Ashley–Howe PMD)", "Buccal cusp tips 14–24"],
  ["intermolarU", "عرض الأضراس العلوي (6-6 Pont)", "Mesial pit 16–26"],
  ["intermolarL", "عرض الأضراس السفلي (6-6 L)", "Central fossa 46–36"],
  ["anteriorArchLenU", "طول القوس الأمامي العلوي Lu (Korkhaus)", "11/21 labial ⊥ 4-4 line"],
  ["premolarBasalWidthU", "العرض القاعدي عند الضواحك (PMBAW)", "Canine fossa above 14–24"],
  ["curveOfSpee", "عمق منحنى سبي (Carey / Spee)", "Max cusp-to-plane depth"],
  ["overjet", "البروز الأفقي (Overjet)", "Labial U1 – Labial L1"],
  ["overbite", "التراكب العمودي (Overbite)", "Vertical overlap U1/L1"],
] as const;

const permanentDimensions = [
  ["interpremolarU", "عرض القوس عند الضواحك العلوية"],
  ["premolarDiameterPmdU", "قطر الضواحك العلوية (PMD)"],
  ["premolarBasalWidthU", "العرض القاعدي عند الضواحك العلوية (PMBAW)"],
  ["anteriorArchLenU", "طول القوس الأمامي العلوي"],
  ["curveOfSpee", "عمق منحنى سبي"],
] as const;

const quads = [
  ["UR", "علوي أيمن"],
  ["UL", "علوي أيسر"],
  ["LR", "سفلي أيمن"],
  ["LL", "سفلي أيسر"],
] as const;

const quadrants = [
  ["space", "المسافة المتاحة"],
  ["primaryCde", "مجموع عرض الأسنان اللبنية CDE"],
  ["castRefTooth", "عرض السن المرجعي على القالب"],
  ["xrayRefTooth", "عرض السن المرجعي على الأشعة"],
  ["xrayCanine", "عرض الناب على الأشعة"],
  ["xrayPm", "مجموع عرض الضاحكين على الأشعة"],
] as const;

const mixedDetail = [
  "archPerimeterU",
  "archPerimeterL",
  "primaryUpperIncisorsSum",
  "primaryLowerIncisorsSum",
  "xrayMagFactor",
  ...incisors.map((t) => `w${t}`),
  ...quadrants.flatMap(([key]) => quads.map(([q]) => `${key}${q}`)),
];

const decimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 21 });
const permanentOptions = { sex: "", confidence: "", spaceMode: "", canineSource: "" };

function fmtNum(v: unknown, fallback = "—"): string {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : fallback;
}

function fmtSigned(v: unknown, fallback = "—"): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return v > 0 ? `+${v}` : String(v);
}

function discTone(v: unknown, warn = 0, danger = -2): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "text-slate-400";
  if (v < danger) return "text-rose-700";
  if (v < warn) return "text-amber-700";
  return "text-emerald-700";
}

function readNumber(text: string): number | null {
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

function formFromDraft(input: SavedMiniCastDraft["input"]) {
  const values: Record<string, string> = {};
  const copy = (key: string, value: unknown) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const text = String(value);
    values[key] = /e/i.test(text) ? decimal.format(value) : text;
  };
  const measurements = input.measurements as Record<string, unknown>;
  for (const [key] of dimensions) copy(key, measurements[key]);
  if (input.stage === "permanent") {
    const detail = input.measurements as {
      flWidths?: Partial<Record<(typeof flCodes)[number], number | null>>;
      littleContacts?: readonly (number | null)[];
    };
    for (const [key] of permanentDimensions) copy(key, measurements[key]);
    for (const key of toothCodes) copy(`tooth${key}`, input.toothWidths[key]);
    for (const key of flCodes) copy(`fl${key}`, detail.flWidths?.[key]);
    for (let index = 0; index < 5; index++) copy(`little${index}`, detail.littleContacts?.[index]);
    copy("spaceU", input.spaceAvailableUpper);
    copy("spaceL", input.spaceAvailableLower);
    return { values, ...permanentOptions };
  }
  for (const key of mixedDetail) copy(key, measurements[key]);
  return {
    values,
    sex: typeof measurements.sex === "string" ? measurements.sex : "",
    confidence: String(measurements.moyersConfidence),
    spaceMode: String(measurements.spaceMode),
    canineSource: String(measurements.canineSource),
  };
}

function buildEducationalExampleDraft(mode: ViewMode): SavedMiniCastDraft | null {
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

/** Structured Permanent 8-Analysis Live Report Table (Strictly objective values & references — clinician decides). */
function PermanentReportMatrix({ draft }: { draft: SavedMiniCastDraft }) {
  if (draft.input.stage !== "permanent") return null;
  const comp = draft.computed as Record<string, unknown>;
  const bolton = (comp.bolton && typeof comp.bolton === "object" ? comp.bolton : {}) as Record<string, unknown>;
  const meas = draft.input.measurements as unknown as Record<string, unknown>;

  return (
    <div className="bg-white border border-navy-200 rounded-xl overflow-hidden">
      <div className="px-4 py-2.5 bg-navy-50 border-b border-navy-200 flex items-center justify-between">
        <div>
          <span className="text-[10px] font-mono font-bold text-navy-500">DIAGNOSTIC OUTPUT</span>
          <h4 className="text-xs font-bold text-navy-900">التقرير التحليلي الفوري للأسنان الدائمة (8 مؤشرات سريرية)</h4>
        </div>
        <span className="text-[11px] font-mono text-navy-500">n = 8</span>
      </div>

      {/* Top 4 Telemetry KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-navy-200 border-b border-navy-200">
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">BOLTON ANT (6)</span>
          <div className="mt-1 flex items-baseline gap-1" dir="ltr">
            <span className="text-lg font-bold font-mono tabular-nums text-navy-900">{fmtNum(bolton.anteriorRatio)}</span>
            <span className="text-xs font-mono text-navy-400">%</span>
          </div>
          <span className="text-[11px] text-navy-600 block mt-0.5">
            {bolton.anteriorExcess !== null && bolton.anteriorExcess !== undefined
              ? `${bolton.anteriorExcessArch === "lower" ? "فائض سفلي" : "فائض علوي"} ${bolton.anteriorExcess} مم`
              : "—"}
          </span>
        </div>

        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">BOLTON ALL (12)</span>
          <div className="mt-1 flex items-baseline gap-1" dir="ltr">
            <span className="text-lg font-bold font-mono tabular-nums text-navy-900">{fmtNum(bolton.overallRatio)}</span>
            <span className="text-xs font-mono text-navy-400">%</span>
          </div>
          <span className="text-[11px] text-navy-600 block mt-0.5">
            {bolton.overallExcess !== null && bolton.overallExcess !== undefined
              ? `${bolton.overallExcessArch === "lower" ? "فائض سفلي" : "فائض علوي"} ${bolton.overallExcess} مم`
              : "—"}
          </span>
        </div>

        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">CAREY NET (L)</span>
          <div className="mt-1 flex items-baseline gap-1" dir="ltr">
            <span className={`text-lg font-bold font-mono tabular-nums ${discTone(comp.careyNetLower, 0, -1)}`}>
              {fmtSigned(comp.careyNetLower)}
            </span>
            <span className="text-xs font-mono text-navy-400">mm</span>
          </div>
          <span className="text-[11px] text-navy-500 block mt-0.5" dir="ltr">
            U(5–5): {fmtSigned(bolton.upperDiscrepancy)} mm
          </span>
        </div>

        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">LITTLE&apos;S INDEX</span>
          <div className="mt-1 flex items-baseline gap-1" dir="ltr">
            <span
              className={`text-lg font-bold font-mono tabular-nums ${
                typeof comp.littleSum !== "number"
                  ? "text-slate-400"
                  : comp.littleSum > 6
                    ? "text-rose-700"
                    : comp.littleSum > 3
                      ? "text-amber-700"
                      : "text-emerald-700"
              }`}
            >
              {fmtNum(comp.littleSum)}
            </span>
            <span className="text-xs font-mono text-navy-400">mm</span>
          </div>
          <span className="text-[11px] text-navy-500 block mt-0.5 truncate">{typeof comp.littleSeverity === "string" ? comp.littleSeverity : "—"}</span>
        </div>
      </div>

      {/* 8-Row Clinical Analysis Matrix */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-navy-50/70 border-b border-navy-200 text-navy-600">
            <tr>
              <th className="py-2 px-3 text-start font-semibold"># التحليل والمعادلة</th>
              <th className="py-2 px-3 text-end font-semibold">المقاس / القيمة</th>
              <th className="py-2 px-3 text-end font-semibold">المرجع / المثالي</th>
              <th className="py-2 px-3 text-start font-semibold">الملاحظة الموضوعية (القرار للطبيب)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-100">
            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">01. Bolton Anterior (6)</span>
                <span className="block text-[10px] font-mono text-navy-400" dir="ltr">
                  L6 ({fmtNum(bolton.l6)}) / U6 ({fmtNum(bolton.u6)}) × 100
                </span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {typeof bolton.anteriorRatio === "number" ? `${bolton.anteriorRatio}%` : "—"}
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">77.2 ± 1.65%</td>
              <td className="py-2 px-3">
                {typeof bolton.anteriorRatio !== "number" ? (
                  <span className="text-slate-400">القياسات الأمامية الـ12 مطلوبة</span>
                ) : Math.abs(bolton.anteriorRatio - 77.2) <= 1.65 ? (
                  <span className="text-emerald-700 font-medium">ضمن النطاق المرجعي</span>
                ) : (
                  <span className="text-amber-800 font-medium">
                    فائض {bolton.anteriorExcessArch === "lower" ? "سفلي" : "علوي"} ({fmtNum(bolton.anteriorExcess)} مم)
                  </span>
                )}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">02. Bolton Overall (12)</span>
                <span className="block text-[10px] font-mono text-navy-400" dir="ltr">
                  L12 ({fmtNum(bolton.l12)}) / U12 ({fmtNum(bolton.u12)}) × 100
                </span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {typeof bolton.overallRatio === "number" ? `${bolton.overallRatio}%` : "—"}
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">91.3 ± 1.91%</td>
              <td className="py-2 px-3">
                {typeof bolton.overallRatio !== "number" ? (
                  <span className="text-slate-400">مقاسات الأسنان الـ24 مطلوبة</span>
                ) : Math.abs(bolton.overallRatio - 91.3) <= 1.91 ? (
                  <span className="text-emerald-700 font-medium">ضمن النطاق المرجعي</span>
                ) : (
                  <span className="text-amber-800 font-medium">
                    فائض {bolton.overallExcessArch === "lower" ? "سفلي كلي" : "علوي كلي"} ({fmtNum(bolton.overallExcess)} مم)
                  </span>
                )}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">03. Arch Space &amp; Carey (5–5)</span>
                <span className="block text-[10px] font-mono text-navy-400" dir="ltr">
                  Req U10={fmtNum(bolton.u10)} · L10={fmtNum(bolton.l10)} · Spee={fmtNum(comp.speeSpaceNeeded)} mm
                </span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                U {fmtSigned(bolton.upperDiscrepancy)} / L {fmtSigned(comp.careyNetLower)} mm
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">0 ± 1.0 mm</td>
              <td className="py-2 px-3 text-slate-700">
                فارق علوي: <span className={`font-mono font-bold ${discTone(bolton.upperDiscrepancy)}`} dir="ltr">{fmtSigned(bolton.upperDiscrepancy)} mm</span>
                {" · "}
                صافي كاري سفلي: <span className={`font-mono font-bold ${discTone(comp.careyNetLower)}`} dir="ltr">{fmtSigned(comp.careyNetLower)} mm</span>
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">04. Pont&apos;s Index (4-4 / 6-6)</span>
                <span className="block text-[10px] font-mono text-navy-400">SI×100/80 · SI×100/64 (مرجع استرشادي)</span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {fmtNum(meas.interpremolarU)} / {fmtNum(meas.intermolarU)} mm
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                {fmtNum(comp.pontPremolarIdeal)} / {fmtNum(comp.pontMolarIdeal)} mm
              </td>
              <td className="py-2 px-3 font-mono" dir="ltr">
                Δ4-4: {fmtSigned(comp.pontPremolarDiff)} · Δ6-6: {fmtSigned(comp.pontMolarDiff)} mm
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">05. Linder–Harth Index</span>
                <span className="block text-[10px] font-mono text-navy-400">SI×100/85 · SI×100/65 (مرجع استرشادي)</span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {fmtNum(meas.interpremolarU)} / {fmtNum(meas.intermolarU)} mm
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                {fmtNum(comp.linderPremolarIdeal)} / {fmtNum(comp.linderMolarIdeal)} mm
              </td>
              <td className="py-2 px-3 font-mono" dir="ltr">
                Δ4-4: {fmtSigned(comp.linderPremolarDiff)} · Δ6-6: {fmtSigned(comp.linderMolarDiff)} mm
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">06. Korkhaus Ant. Length (Lu)</span>
                <span className="block text-[10px] font-mono text-navy-400">SI × 100 / 160</span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {fmtNum(meas.anteriorArchLenU)} mm
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                {fmtNum(comp.korkhausIdealLu)} mm
              </td>
              <td className="py-2 px-3 font-mono" dir="ltr">
                ΔLu: {fmtSigned(comp.korkhausDiff)} mm
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">07. Ashley–Howe Basal Index</span>
                <span className="block text-[10px] font-mono text-navy-400">PMBAW / TTM(16–26) · PMBAW − PMD</span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {typeof comp.ashleyHowePct === "number" ? `${comp.ashleyHowePct}%` : "—"}
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">≥44% | 37–44% | ≤37%</td>
              <td className="py-2 px-3 text-slate-700">
                PMBAW − PMD: <span className="font-mono font-bold" dir="ltr">{fmtSigned(comp.ashleyExpansionDiff)} mm</span>
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3">
                <span className="font-bold text-navy-900">08. Little &amp; Peck &amp; Peck</span>
                <span className="block text-[10px] font-mono text-navy-400">Little (5 contacts) · MD/FL (42–32)</span>
              </td>
              <td className="py-2 px-3 text-end font-mono font-bold text-navy-900" dir="ltr">
                {fmtNum(comp.littleSum)} mm
              </td>
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">C:88–92% | L:90–95%</td>
              <td className="py-2 px-3 font-mono text-[11px]" dir="ltr">
                #42:{fmtNum(comp.peck42)}% · #41:{fmtNum(comp.peck41)}% · #31:{fmtNum(comp.peck31)}% · #32:{fmtNum(comp.peck32)}%
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Structured Mixed Dentition Quadrant Discrepancy Matrix (Distinguishes Available vs Predicted vs Discrepancy). */
function MixedReportMatrix({ draft }: { draft: SavedMiniCastDraft }) {
  if (draft.input.stage !== "mixed") return null;
  const comp = draft.computed as Record<string, unknown>;
  const mInp = draft.input.measurements;
  const sexAr = mInp.sex === "male" ? "جدول الذكور" : "جدول الإناث";
  const canineAr = mInp.canineSource === "radiographic" ? "ناب أشعة هوكابا" : "ناب تقديري حسابي";

  const hixonLr = typeof comp.hixonDiscLR === "number" ? comp.hixonDiscLR : null;
  const hixonLl = typeof comp.hixonDiscLL === "number" ? comp.hixonDiscLL : null;
  const hixonTotalL = hixonLr !== null && hixonLl !== null ? Number((hixonLr + hixonLl).toFixed(1)) : null;

  const staleyLr = typeof comp.staleyDiscLR === "number" ? comp.staleyDiscLR : null;
  const staleyLl = typeof comp.staleyDiscLL === "number" ? comp.staleyDiscLL : null;
  const staleyTotalL = staleyLr !== null && staleyLl !== null ? Number((staleyLr + staleyLl).toFixed(1)) : null;

  return (
    <div className="bg-white border border-navy-200 rounded-xl overflow-hidden">
      <div className="px-4 py-2.5 bg-navy-50 border-b border-navy-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-[10px] font-mono font-bold text-navy-500">MIXED DENTITION DIAGNOSTICS</span>
          <h4 className="text-xs font-bold text-navy-900">مصفوفة الفوارق عبر الأرباع الأربعة (المتاح − المتوقع، بالمليمتر)</h4>
        </div>
        <span className="text-[11px] font-semibold text-navy-700">
          Moyers {mInp.moyersConfidence}% ({sexAr}) · {canineAr}
        </span>
      </div>

      {comp.incisorRangeValid === false && typeof comp.incisorRangeWarningAr === "string" && (
        <div role="status" data-testid="moyers-range-warning" className="mx-3 mt-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 font-medium">
          {comp.incisorRangeWarningAr}
        </div>
      )}

      {/* Top 4 Telemetry KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-navy-200 border-b border-navy-200">
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">SPACE AVAIL (POST)</span>
          <div className="mt-1 font-mono text-xs font-bold text-navy-900" dir="ltr">U: {fmtNum(comp.totalPostSpaceUpper)} mm</div>
          <div className="font-mono text-xs font-bold text-navy-700" dir="ltr">L: {fmtNum(comp.totalPostSpaceLower)} mm</div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">MOYERS ({mInp.moyersConfidence}%)</span>
          <div className={`mt-1 font-mono text-xs font-bold ${discTone(comp.moyersTotalUpperDisc)}`} dir="ltr">U: {fmtSigned(comp.moyersTotalUpperDisc)} mm</div>
          <div className={`font-mono text-xs font-bold ${discTone(comp.moyersTotalLowerDisc)}`} dir="ltr">L: {fmtSigned(comp.moyersTotalLowerDisc)} mm</div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">HUCKABA (1964)</span>
          <div className={`mt-1 font-mono text-xs font-bold ${discTone(comp.huckabaTotalUpperDisc)}`} dir="ltr">U: {fmtSigned(comp.huckabaTotalUpperDisc)} mm</div>
          <div className={`font-mono text-xs font-bold ${discTone(comp.huckabaTotalLowerDisc)}`} dir="ltr">L: {fmtSigned(comp.huckabaTotalLowerDisc)} mm</div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">NANCE LEEWAY</span>
          <div className="mt-1 font-mono text-xs font-bold text-sky-800" dir="ltr">U: {fmtSigned(comp.totalUpperLeeway)} mm</div>
          <div className="font-mono text-xs font-bold text-sky-900" dir="ltr">L: {fmtSigned(comp.totalLowerLeeway)} mm</div>
        </div>
      </div>

      {/* Quadrant Comparison Table */}
      <div className="overflow-x-auto border-b border-navy-200">
        <table className="w-full text-xs">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className="py-2 px-3 text-start">الطريقة والمتوقع (3+4+5)</th>
              <th className="py-2 px-2 text-center">UR</th>
              <th className="py-2 px-2 text-center">UL</th>
              <th className="py-2 px-2 text-center">LR</th>
              <th className="py-2 px-2 text-center">LL</th>
              <th className="py-2 px-3 text-end">الإجمالي U / L (مم)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-100 font-mono tabular-nums">
            <tr className="bg-slate-50/80">
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-slate-900 block">المساحة الخلفية المتاحة (المسجلة)</span>
                <span className="text-[10px] text-slate-500">
                  {mInp.spaceMode === "arch_perimeter" ? "مشتقة من محيط القوس 6–6" : "مسجلة مباشرة لكل ربع"}
                </span>
              </td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">{fmtNum(comp.effectiveSpaceUR)}</td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">{fmtNum(comp.effectiveSpaceUL)}</td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">{fmtNum(comp.effectiveSpaceLR)}</td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">{fmtNum(comp.effectiveSpaceLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-slate-900" dir="ltr">
                {fmtNum(comp.totalPostSpaceUpper)} / {fmtNum(comp.totalPostSpaceLower)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">01. Moyers ({mInp.moyersConfidence}% · {sexAr})</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  المتوقع: U {fmtNum(comp.moyersUpperQuad)} / L {fmtNum(comp.moyersLowerQuad)} mm
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscUR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.moyersDiscUR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscUL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.moyersDiscUL)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscLR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.moyersDiscLR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscLL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.moyersDiscLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.moyersTotalUpperDisc)} / {fmtSigned(comp.moyersTotalLowerDisc)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">02. Tanaka &amp; Johnston (1974)</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  المتوقع: U {fmtNum(comp.tjUpperQuad)} / L {fmtNum(comp.tjLowerQuad)} mm
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscUR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.tjDiscUR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscUL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.tjDiscUL)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscLR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.tjDiscLR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscLL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.tjDiscLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.tjTotalUpperDisc)} / {fmtSigned(comp.tjTotalLowerDisc)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">03. Nance Radiographic (1947 · {canineAr})</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  خام 3+4+5: {fmtNum(comp.nanceRadPredUR)}/{fmtNum(comp.nanceRadPredUL)} · {fmtNum(comp.nanceRadPredLR)}/{fmtNum(comp.nanceRadPredLL)}
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscUR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.nanceRadDiscUR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscUL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.nanceRadDiscUL)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscLR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.nanceRadDiscLR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscLL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.nanceRadDiscLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.nanceRadTotalUpperDisc)} / {fmtSigned(comp.nanceRadTotalLowerDisc)}
              </td>
            </tr>

            <tr className="bg-amber-50/40">
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">04. Huckaba (1964 · {canineAr})</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  حقيقي 3+4+5: {fmtNum(comp.huckabaPredUR)}/{fmtNum(comp.huckabaPredUL)} · {fmtNum(comp.huckabaPredLR)}/{fmtNum(comp.huckabaPredLL)}
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscUR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.huckabaDiscUR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscUL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.huckabaDiscUL)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscLR, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.huckabaDiscLR)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscLL, 0, -1.5)}`} dir="ltr">{fmtSigned(comp.huckabaDiscLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.huckabaTotalUpperDisc)} / {fmtSigned(comp.huckabaTotalLowerDisc)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">05. Hixon &amp; Oldfather (1958 — سفلي فقط)</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  المتوقع L: {fmtNum(comp.hixonPredLR)} / {fmtNum(comp.hixonPredLL)} mm
                </span>
              </td>
              <td className="py-2 px-2 text-center text-slate-300">—</td>
              <td className="py-2 px-2 text-center text-slate-300">—</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(hixonLr, 0, -1.5)}`} dir="ltr">{fmtSigned(hixonLr)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(hixonLl, 0, -1.5)}`} dir="ltr">{fmtSigned(hixonLl)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">L: {fmtSigned(hixonTotalL)}</td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">06. Staley &amp; Kerber (1980 — سفلي فقط)</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  المتوقع L: {fmtNum(comp.staleyPredLR)} / {fmtNum(comp.staleyPredLL)} mm
                </span>
              </td>
              <td className="py-2 px-2 text-center text-slate-300">—</td>
              <td className="py-2 px-2 text-center text-slate-300">—</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(staleyLr, 0, -1.5)}`} dir="ltr">{fmtSigned(staleyLr)}</td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(staleyLl, 0, -1.5)}`} dir="ltr">{fmtSigned(staleyLl)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">L: {fmtSigned(staleyTotalL)}</td>
            </tr>

            <tr className="bg-sky-50/50">
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">07. Nance Leeway Space</span>
                <span className="text-[10px] font-mono text-navy-500">Primary(c+d+e) − Huckaba(3+4+5)</span>
              </td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">{fmtSigned(comp.leewayUR)}</td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">{fmtSigned(comp.leewayUL)}</td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">{fmtSigned(comp.leewayLR)}</td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">{fmtSigned(comp.leewayLL)}</td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.totalUpperLeeway)} / {fmtSigned(comp.totalLowerLeeway)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Separated Canine Comparison (Radiographic Huckaba vs Mathematical Estimator) & Incisor Liability */}
      <div className="p-3 space-y-2.5 bg-slate-50/60 text-xs">
        <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-navy-900">تقييم الناب غير البازغ (3) — مفصولًا بين قياس الأشعة المصحّح والتقدير الحسابي</span>
            <span className="text-[11px] font-mono text-slate-500" dir="ltr">
              Mag(M/M&apos;): {fmtNum(comp.huckabaMagUR)} · {fmtNum(comp.huckabaMagUL)} · {fmtNum(comp.huckabaMagLR)} · {fmtNum(comp.huckabaMagLL)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]" dir="ltr">
            {(
              [
                ["UR #13", comp.huckabaTrueCanineUR, comp.predictedCanineU],
                ["UL #23", comp.huckabaTrueCanineUL, comp.predictedCanineU],
                ["LR #43", comp.huckabaTrueCanineLR, comp.predictedCanineL],
                ["LL #33", comp.huckabaTrueCanineLL, comp.predictedCanineL],
              ] as const
            ).map(([lbl, xrayVal, predVal]) => (
              <div key={lbl} className="rounded border border-slate-200 bg-slate-50 p-2">
                <span className="block text-slate-500">{lbl}</span>
                <strong className="block text-navy-900">أشعة: {fmtNum(xrayVal)} mm</strong>
                <span className="block text-[10px] text-slate-500">تقدير: {fmtNum(predVal)} mm</span>
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg border border-slate-200 bg-white p-2.5">
            <span className="block text-[11px] text-slate-500">فارق القواطع العلوية (Incisor Liability U)</span>
            <strong className="font-mono text-sm text-navy-900" dir="ltr">{fmtSigned(comp.upperIncisorLiability)} mm</strong>
            <span className="block text-[10px] text-slate-400">المرجع ~ +7.0 mm</span>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-2.5">
            <span className="block text-[11px] text-slate-500">فارق القواطع السفلية (Incisor Liability L)</span>
            <strong className="font-mono text-sm text-navy-900" dir="ltr">{fmtSigned(comp.lowerIncisorLiability)} mm</strong>
            <span className="block text-[10px] text-slate-400">المرجع ~ +5.0 mm</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Unified metrics table shared identically between Saved Draft History and PrintView. */
function UnifiedDraftMetricsTable({ draft }: { draft: SavedMiniCastDraft }) {
  const metrics = useMemo(() => extractUnifiedMiniCastMetrics(draft), [draft]);
  const grouped = useMemo(() => {
    const map = new Map<string, { title: string; items: UnifiedCastMetric[] }>();
    for (const m of metrics) {
      const existing = map.get(m.groupId);
      if (existing) existing.items.push(m);
      else map.set(m.groupId, { title: m.groupAr, items: [m] });
    }
    return [...map.entries()];
  }, [metrics]);

  if (metrics.length === 0) {
    return <p className="mt-2 text-xs text-slate-600">المدخلات الحالية لا تكفي لحساب مؤشر.</p>;
  }

  return (
    <div className="mt-3 space-y-3">
      {draft.input.stage === "mixed" &&
        (draft.computed as Record<string, unknown>).incisorRangeValid === false &&
        typeof (draft.computed as Record<string, unknown>).incisorRangeWarningAr === "string" && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {String((draft.computed as Record<string, unknown>).incisorRangeWarningAr)}
          </p>
        )}
      {grouped.map(([gId, group]) => (
        <div key={gId} className="rounded-lg border border-slate-200 overflow-hidden">
          <div className="bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-800">{group.title}</div>
          <dl className="grid grid-cols-1 gap-px bg-slate-200 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            {group.items.map((m) => (
              <div key={m.key} data-cast-metric={m.key} className="bg-white p-2.5 space-y-0.5">
                <dt className="font-medium text-slate-700">{m.labelAr}</dt>
                <dd className="font-mono font-bold text-slate-950" dir="ltr">
                  {formatCastValue(m.value, m.unit, m.signed)}
                </dd>
                {(m.normRange || m.interpretation) && (
                  <p className="text-[11px] text-slate-500">
                    {m.normRange ? <span dir="ltr" className="font-mono">{m.normRange}</span> : null}
                    {m.normRange && m.interpretation ? " · " : null}
                    {m.interpretation}
                  </p>
                )}
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

export function MiniCastAnalysis({
  stage,
  recordedStageLabel,
  drafts,
  canEdit,
  onSave,
  registerGuard,
  scannerToothWidths,
  scannerSource,
  onSelectStage,
}: {
  stage: RecordedStage;
  recordedStageLabel?: string;
  drafts: readonly SavedMiniCastDraft[];
  canEdit: boolean;
  onSave: (value: unknown) => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
  scannerSource?: string;
  scannerToothWidths?: Readonly<Record<string, number>>;
  onSelectStage?: (option: { valueAr: string; status: "normal" | "finding" }) => Promise<void>;
}) {
  // Separate View Mode (browsing Permanent vs Mixed UI) from Recorded Clinical Dentition Stage!
  const [viewMode, setViewMode] = useState<ViewMode>(() => (stage === "mixed" ? "mixed" : "permanent"));
  const [selectedStageOption, setSelectedStageOption] = useState<string>(() => recordedStageLabel || "");
  const [savingStage, setSavingStage] = useState(false);
  const [stageError, setStageError] = useState("");
  const [stageNotice, setStageNotice] = useState("");

  // Completely isolated read-only Educational Example Preview (NEVER touches patient form values!)
  const [examplePreviewMode, setExamplePreviewMode] = useState<ViewMode | null>(null);

  const [values, setValues] = useState<Record<string, string>>({});
  const [sex, setSex] = useState("");
  const [confidence, setConfidence] = useState("");
  const [spaceMode, setSpaceMode] = useState("");
  const [canineSource, setCanineSource] = useState("");
  const protocolReady = (sex === "male" || sex === "female") && !!confidence && !!spaceMode && !!canineSource;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resumed, setResumed] = useState(false);
  const startLock = useRef(false);

  useEffect(() => {
    if (recordedStageLabel) setSelectedStageOption(recordedStageLabel);
  }, [recordedStageLabel]);

  useEffect(() => {
    if (stage === "permanent" || stage === "mixed") {
      setViewMode(stage);
    }
  }, [stage]);

  useEffect(
    () =>
      registerGuard(
        () =>
          !startLock.current &&
          (!dirty || window.confirm("قياسات القالب لم تُحفظ. هل تريد مغادرة القياسات؟")),
      ),
    [dirty, registerGuard],
  );

  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);

  const get = (key: string) => readNumber(values[key]?.trim() ?? "");

  // Real-time live preview using Mini's single calculation engine (NEVER assumes male sex!)
  const livePreview = useMemo(() => {
    try {
      const safeNum = (k: string) => readNumber(values[k]?.trim() ?? "");
      const common = Object.fromEntries(dimensions.map(([key]) => [key, safeNum(key)]));
      if (viewMode === "permanent") {
        const raw = {
          stage: "permanent" as const,
          toothWidths: Object.fromEntries(toothCodes.map((key) => [key, safeNum(`tooth${key}`)])),
          measurements: {
            ...common,
            ...Object.fromEntries(permanentDimensions.map(([key]) => [key, safeNum(key)])),
            flWidths: Object.fromEntries(flCodes.map((key) => [key, safeNum(`fl${key}`)])),
            littleContacts: Array.from({ length: 5 }, (_, i) => safeNum(`little${i}`)),
          },
          spaceAvailableUpper: safeNum("spaceU"),
          spaceAvailableLower: safeNum("spaceL"),
        };
        const checked = calculateMiniCastDraft(raw, "permanent");
        if (!checked.ok) return null;
        return { ...checked, id: "live-preview-permanent", createdAt: "", status: "draft" as const } as SavedMiniCastDraft;
      }
      // Mixed Dentition: NEVER default sex to "male" in preview!
      if (!protocolReady) return null;
      const raw = {
        stage: "mixed" as const,
        measurements: {
          ...common,
          ...Object.fromEntries(mixedDetail.map((key) => [key, safeNum(key)])),
          sex,
          moyersConfidence: Number(confidence),
          spaceMode,
          canineSource,
        },
      };
      const checked = calculateMiniCastDraft(raw, "mixed");
      if (!checked.ok) return null;
      return { ...checked, id: "live-preview-mixed", createdAt: "", status: "draft" as const } as SavedMiniCastDraft;
    } catch {
      return null;
    }
  }, [viewMode, values, sex, confidence, spaceMode, canineSource, protocolReady]);

  const isolatedExampleDraft = useMemo(
    () => (examplePreviewMode ? buildEducationalExampleDraft(examplePreviewMode) : null),
    [examplePreviewMode],
  );

  const scannerWidthEntries = useMemo(() => {
    if (!scannerToothWidths) return [] as Array<[string, number]>;
    return Object.entries(scannerToothWidths).filter(
      ([fdi, mmVal]) => toothCodes.includes(fdi) && typeof mmVal === "number" && Number.isFinite(mmVal) && mmVal > 0,
    );
  }, [scannerToothWidths]);

  const applyScannerToothWidths = () => {
    if (!canEdit || viewMode !== "permanent" || scannerWidthEntries.length === 0) return;
    setValues((prev) => {
      const next = { ...prev };
      for (const [fdi, mmVal] of scannerWidthEntries) {
        next[`tooth${fdi}`] = decimal.format(Number(mmVal.toFixed(2)));
      }
      return next;
    });
    setDirty(true);
    setError("");
  };

  async function handleSaveClinicalStage() {
    if (!onSelectStage || savingStage || !selectedStageOption) return;
    const match = INTRAORAL_QUICK_OPTIONS.dentitionStage.find((opt) => opt.valueAr === selectedStageOption);
    if (!match) return;
    setSavingStage(true);
    setStageError("");
    setStageNotice("");
    try {
      await onSelectStage({ valueAr: match.valueAr, status: match.status === "normal" ? "normal" : "finding" });
      setStageNotice(`تم تسجيل مرحلة الأسنان في الفحص: ${match.valueAr}`);
      // Do NOT clear unsaved form values!
    } catch (e) {
      setStageError(e instanceof Error ? e.message : "تعذّر حفظ مرحلة الأسنان على الخادم؛ لم تُعدّل المرحلة وبقيت مدخلاتك كما هي.");
    } finally {
      setSavingStage(false);
    }
  }

  function resume(draftId: string) {
    const draft = drafts.find((entry) => entry.id === draftId);
    if (!canEdit || startLock.current || !draft || draft.input.stage !== stage) return;
    if (dirty && !window.confirm("عند متابعة مسودة محفوظة ستُستبدل القياسات غير المحفوظة هنا. هل تريد المتابعة؟")) return;
    const previous = formFromDraft(draft.input);
    setValues(previous.values);
    setSex(previous.sex);
    setConfidence(previous.confidence);
    setSpaceMode(previous.spaceMode);
    setCanineSource(previous.canineSource);
    setViewMode(draft.input.stage);
    setDirty(false);
    setError("");
    setResumed(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty || !canEdit || startLock.current || stage !== viewMode) return;
    if (stage === "mixed" && !protocolReady) {
      setError("أكمل خيارات تحليل الأسنان المختلطة قبل الحفظ.");
      return;
    }
    startLock.current = true;
    setBusy(true);
    setError("");
    try {
      const common = Object.fromEntries(dimensions.map(([key]) => [key, get(key)]));
      if (stage === "permanent") {
        const toothWidths = Object.fromEntries(toothCodes.map((key) => [key, get(`tooth${key}`)]));
        const measurements = {
          ...common,
          ...Object.fromEntries(permanentDimensions.map(([key]) => [key, get(key)])),
          flWidths: Object.fromEntries(flCodes.map((key) => [key, get(`fl${key}`)])),
          littleContacts: Array.from({ length: 5 }, (_, i) => get(`little${i}`)),
        };
        await onSave({ stage, toothWidths, measurements, spaceAvailableUpper: get("spaceU"), spaceAvailableLower: get("spaceL") });
      } else {
        const measurements = {
          ...common,
          ...Object.fromEntries(mixedDetail.map((key) => [key, get(key)])),
          sex,
          moyersConfidence: Number(confidence),
          spaceMode,
          canineSource,
        };
        await onSave({ stage, measurements });
      }
      setValues({});
      setDirty(false);
      setResumed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر حفظ مسودة القالب.");
    } finally {
      startLock.current = false;
      setBusy(false);
    }
  }

  const stageMatchesView = stage === viewMode;
  const livePermBolton =
    livePreview?.input.stage === "permanent"
      ? ((livePreview.computed as Record<string, unknown>).bolton as Record<string, unknown> | undefined)
      : undefined;
  const livePermComp =
    livePreview?.input.stage === "permanent" ? (livePreview.computed as Record<string, unknown>) : undefined;
  const liveMixedComp =
    livePreview?.input.stage === "mixed" ? (livePreview.computed as Record<string, unknown>) : undefined;

  return (
    <section
      aria-labelledby="mini-cast-title"
      data-testid="mini-cast-workstation"
      className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm"
    >
      {/* Classic Unified Biometrics Control Ribbon — View Switcher ONLY (never silently mutates clinical exam stage) */}
      <div className="bg-navy-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id="mini-cast-title" className="text-sm font-bold text-white">
            مختبر تحليل قياسات النماذج والقوالب اليدوية (الأسنان الدائمة والمختلطة)
          </h3>
          <p className="text-[11px] text-navy-200 mt-0.5">
            Bolton (6/12) · Carey · Pont · Linder–Harth · Korkhaus · Ashley–Howe · Little · Peck · Moyers · Tanaka–Johnston · Nance · Huckaba · Hixon · Staley · Leeway
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-navy-700 bg-navy-950/80 p-1 text-xs" role="group" aria-label="تبديل واجهة العرض (دائم / مختلط)">
            <button
              type="button"
              data-testid="cast-view-btn-permanent"
              aria-pressed={viewMode === "permanent"}
              onClick={() => setViewMode("permanent")}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                viewMode === "permanent" ? "bg-brand-orange text-navy-950 font-bold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              01 · عرض الأسنان الدائمة (8 تحاليل)
            </button>
            <button
              type="button"
              data-testid="cast-view-btn-mixed"
              aria-pressed={viewMode === "mixed"}
              onClick={() => setViewMode("mixed")}
              className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                viewMode === "mixed" ? "bg-brand-orange text-navy-950 font-bold" : "text-navy-200 hover:bg-navy-800"
              }`}
            >
              02 · عرض الأسنان المختلطة (7 تحاليل)
            </button>
          </div>

          <button
            type="button"
            data-testid="cast-toggle-example-btn"
            aria-pressed={examplePreviewMode === viewMode}
            onClick={() => setExamplePreviewMode((cur) => (cur === viewMode ? null : viewMode))}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
              examplePreviewMode === viewMode
                ? "border-amber-400 bg-amber-400 text-navy-950"
                : "border-sky-400/50 bg-sky-900/50 text-sky-100 hover:bg-sky-800"
            }`}
          >
            {examplePreviewMode === viewMode ? "إغلاق المثال التعليمي" : "معاينة مثال تعليمي معزول"}
          </button>
        </div>
      </div>

      {/* Explicit Clinical Dentition Stage Registration Bar (Strictly separated from viewMode!) */}
      <div
        data-testid="cast-clinical-stage-bar"
        className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-700">مرحلة الأسنان السريرية المسجلة في الفحص:</span>
          <span
            data-testid="cast-recorded-stage-badge"
            className={`rounded-md px-2 py-0.5 font-bold ${
              stage === "permanent"
                ? "bg-sky-100 text-sky-900"
                : stage === "mixed"
                  ? "bg-teal-100 text-teal-900"
                  : stage === "primary"
                    ? "bg-amber-100 text-amber-900"
                    : "bg-rose-100 text-rose-900"
            }`}
          >
            {recordedStageLabel || (stage === "permanent" ? "أسنان دائمة" : stage === "mixed" ? "أسنان مختلطة" : stage === "primary" ? "أسنان لبنية" : "غير مسجلة بعد")}
          </span>
        </div>

        {onSelectStage && canEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="تحديد مرحلة الأسنان السريرية في الفحص"
              data-testid="cast-stage-select"
              value={selectedStageOption}
              disabled={savingStage || busy}
              onChange={(e) => {
                setSelectedStageOption(e.target.value);
                setStageError("");
                setStageNotice("");
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
            >
              <option value="">— اختر مرحلة الأسنان الدقيقة —</option>
              {INTRAORAL_QUICK_OPTIONS.dentitionStage.map((opt) => (
                <option key={opt.valueEn} value={opt.valueAr}>
                  {opt.valueAr}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="cast-save-stage-btn"
              disabled={!selectedStageOption || savingStage || busy}
              onClick={() => void handleSaveClinicalStage()}
              className="rounded-lg bg-navy-900 px-3 py-1 font-semibold text-white hover:bg-navy-800 disabled:opacity-40"
            >
              {savingStage ? "جارٍ التسجيل…" : "تسجيل المرحلة في الفحص"}
            </button>
          </div>
        )}
      </div>

      <div className="p-4 space-y-4">
        {stageNotice && (
          <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
            {stageNotice}
          </p>
        )}
        {stageError && (
          <p role="alert" data-testid="cast-stage-error" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900">
            {stageError}
          </p>
        )}

        {/* Completely Isolated Read-Only Educational Example Preview (Never populates patient inputs!) */}
        {isolatedExampleDraft && (
          <div
            data-testid="cast-isolated-example-panel"
            className="rounded-xl border-2 border-amber-300 bg-amber-50/60 p-3.5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-amber-950">
                معاينة مثال تعليمي معزول بالكامل ({examplePreviewMode === "permanent" ? "الأسنان الدائمة" : "الأسنان المختلطة"}) — للعرض والتوضيح فقط ولا يُكتب في حقول المريض ولا يُحفظ في ملفه.
              </p>
              <button
                type="button"
                onClick={() => setExamplePreviewMode(null)}
                className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100"
              >
                إغلاق المعاينة
              </button>
            </div>
            {examplePreviewMode === "permanent" ? (
              <PermanentReportMatrix draft={isolatedExampleDraft} />
            ) : (
              <MixedReportMatrix draft={isolatedExampleDraft} />
            )}
          </div>
        )}

        {!stageMatchesView && (
          <div role="status" data-testid="cast-stage-mismatch-notice" className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            {stage === "primary"
              ? "الحالة مسجلة كأسنان لبنية (Primary)؛ مؤشرات الدائم والمختلط غير قابلة للحفظ على الإطباق اللبني."
              : stage === null
                ? "لم تُسجّل مرحلة الأسنان في الفحص بعد. يمكنك استعراض الحقول والمعاينة، ولحفظ مسودة في ملف المريض سجّل مرحلة الأسنان الدقيقة من الشريط أعلاه."
                : `واجهة العرض الحالية (${viewMode === "permanent" ? "الأسنان الدائمة" : "الأسنان المختلطة"}) تختلف عن المرحلة السريرية المسجلة في الفحص (${recordedStageLabel || stage}). لن يُسمح بالحفظ حتى تطابق المرحلة السريرية المسجلة.`}
          </div>
        )}

        <p className="text-xs text-slate-600">
          مسودات حسابية يراجعها الطبيب. تعرض الأرقام والوحدات والمراجع فقط ولا تُصدر قرار خلع أو توسعة تلقائيًا؛ القرار السريري للطبيب.
        </p>

        {resumed && (
          <p role="status" className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
            عُبّئت القياسات من المسودة المحفوظة. أي حفظ بعد التعديل ينشئ مسودة جديدة ويترك المسودة الأصلية كما هي.
          </p>
        )}

        {/* ==================== PATIENT REAL MEASUREMENT FORM ==================== */}
        <form onSubmit={save} className="space-y-4">
          {viewMode === "permanent" && scannerWidthEntries.length > 0 && canEdit && (
            <div
              data-testid="mini-cast-scanner-sync-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-950"
            >
              <span>
                {scannerSource && <strong className="block" dir="auto">{scannerSource}</strong>}
                تتوفر <strong>{scannerWidthEntries.length}</strong> قياسات معايرة لعرض الأسنان من الماسح ثلاثي الأبعاد (
                <span dir="ltr" className="font-mono">
                  {scannerWidthEntries.map(([fdi, mmVal]) => `#${fdi}: ${mmVal}mm`).join(" · ")}
                </span>
                ).
              </span>
              <button
                type="button"
                data-testid="mini-cast-import-scanner-btn"
                onClick={applyScannerToothWidths}
                className="rounded-md bg-teal-700 px-2.5 py-1 font-semibold text-white hover:bg-teal-800"
              >
                تعبئة عروض الأسنان من الماسح 3D
              </button>
            </div>
          )}

          <fieldset disabled={!canEdit || busy} className="space-y-4">
            {viewMode === "permanent" ? (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                {/* LEFT COLUMN: Classic Permanent Input Sheet */}
                <div className="xl:col-span-6 bg-white border border-navy-200 rounded-xl divide-y divide-navy-200 overflow-hidden">
                  {/* 01 / ODONTOGRAM 24-TOOTH MATRIX */}
                  <div className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-mono font-bold text-brand-blue">01 / ODONTOGRAM</span>
                        <h4 className="text-xs font-bold text-navy-900">مصفوفة العرض الأنسي الوحشي للأسنان الـ24 (FDI · مم)</h4>
                      </div>
                      <span className="text-[11px] font-mono text-navy-600" dir="ltr">
                        SI(12–22) = <strong className="text-navy-900">{fmtNum(livePermComp?.siUpper)}</strong> mm
                      </span>
                    </div>

                    {/* Upper Arch */}
                    <div className="border border-navy-200 rounded-lg overflow-hidden">
                      <div className="bg-navy-50 px-3 py-2 border-b border-navy-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-navy-900">القوس العلوي (16–26)</span>
                          <span className="text-[11px] font-mono text-navy-500" dir="ltr">
                            U6={fmtNum(livePermBolton?.u6)} · U10={fmtNum(livePermBolton?.u10)} · U12={fmtNum(livePermBolton?.u12)} mm
                          </span>
                        </div>
                        <label className="flex items-center gap-1.5 text-[11px] text-navy-700">
                          <span>المسافة العلوية المتاحة (مم)</span>
                          <input
                            value={values.spaceU ?? ""}
                            onChange={(e) => {
                              setDirty(true);
                              setValues((p) => ({ ...p, spaceU: e.target.value }));
                            }}
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="—"
                            className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white font-semibold"
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-6 sm:grid-cols-12 divide-x divide-navy-100 bg-white" dir="ltr">
                        {upperArchTeeth.map((fdi) => (
                          <label
                            key={fdi}
                            className={`p-1 text-center block ${["13", "12", "11", "21", "22", "23"].includes(fdi) ? "bg-sky-50/40" : ""}`}
                          >
                            <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{fdi}</span>
                            <input
                              aria-label={`عرض السن ${fdi} (مم)`}
                              value={values[`tooth${fdi}`] ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                setValues((p) => ({ ...p, [`tooth${fdi}`]: e.target.value }));
                              }}
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="—"
                              className="w-full py-1 text-[11px] text-center font-mono border border-navy-200 rounded bg-white text-navy-900"
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    {/* Lower Arch */}
                    <div className="border border-navy-200 rounded-lg overflow-hidden">
                      <div className="bg-navy-50 px-3 py-2 border-b border-navy-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-navy-900">القوس السفلي (46–36)</span>
                          <span className="text-[11px] font-mono text-navy-500" dir="ltr">
                            L6={fmtNum(livePermBolton?.l6)} · L10={fmtNum(livePermBolton?.l10)} · L12={fmtNum(livePermBolton?.l12)} mm
                          </span>
                        </div>
                        <label className="flex items-center gap-1.5 text-[11px] text-navy-700">
                          <span>المسافة السفلية المتاحة (مم)</span>
                          <input
                            value={values.spaceL ?? ""}
                            onChange={(e) => {
                              setDirty(true);
                              setValues((p) => ({ ...p, spaceL: e.target.value }));
                            }}
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="—"
                            className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white font-semibold"
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-6 sm:grid-cols-12 divide-x divide-navy-100 bg-white" dir="ltr">
                        {lowerArchTeeth.map((fdi) => (
                          <label
                            key={fdi}
                            className={`p-1 text-center block ${["43", "42", "41", "31", "32", "33"].includes(fdi) ? "bg-teal-50/40" : ""}`}
                          >
                            <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{fdi}</span>
                            <input
                              aria-label={`عرض السن ${fdi} (مم)`}
                              value={values[`tooth${fdi}`] ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                setValues((p) => ({ ...p, [`tooth${fdi}`]: e.target.value }));
                              }}
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="—"
                              className="w-full py-1 text-[11px] text-center font-mono border border-navy-200 rounded bg-white text-navy-900"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* 02 / ARCH & BASAL CALIPER TABLE */}
                  <div className="p-4 space-y-2.5">
                    <div>
                      <span className="text-[10px] font-mono font-bold text-brand-blue">02 / ARCH &amp; BASAL CALIPER</span>
                      <h4 className="text-xs font-bold text-navy-900">قياسات الفرجار المستعرضة والقاعدية والإطباقية (مم)</h4>
                    </div>
                    <div className="border border-navy-200 rounded-lg overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-navy-50 border-b border-navy-200 text-navy-600">
                          <tr>
                            <th className="py-1.5 px-3 text-start font-semibold">البعد التشريحي</th>
                            <th className="py-1.5 px-2 text-start font-semibold hidden sm:table-cell">المعالم</th>
                            <th className="py-1.5 px-3 text-end font-semibold">القيمة (مم)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-navy-100">
                          {permanentCaliperRows.map(([key, labelAr, landmark]) => (
                            <tr key={key}>
                              <td className="py-1.5 px-3 font-medium text-navy-900">{labelAr}</td>
                              <td className="py-1.5 px-2 text-[10px] font-mono text-slate-400 hidden sm:table-cell" dir="ltr">{landmark}</td>
                              <td className="py-1.5 px-3 text-end">
                                <input
                                  aria-label={`${labelAr} (مم)`}
                                  value={values[key] ?? ""}
                                  onChange={(e) => {
                                    setDirty(true);
                                    setValues((p) => ({ ...p, [key]: e.target.value }));
                                  }}
                                  inputMode="decimal"
                                  dir="ltr"
                                  placeholder="—"
                                  className="w-20 px-2 py-1 border border-navy-200 rounded font-mono text-xs text-center bg-white"
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* 03 / LITTLE'S 5 CONTACTS + PECK & PECK FL */}
                  <div className="p-4 space-y-3">
                    <div>
                      <span className="text-[10px] font-mono font-bold text-brand-blue">03 / LITTLE &amp; PECK &amp; PECK</span>
                      <h4 className="text-xs font-bold text-navy-900">إزاحة نقاط التماس (Little) والسماكة الشفوية-اللسانية (Peck &amp; Peck)</h4>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="border border-navy-200 rounded-lg p-2.5 space-y-2 bg-navy-50/30">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-navy-900">نقاط تماس ليتل (5)</span>
                          <span className="font-mono font-bold text-brand-orange" dir="ltr">{fmtNum(livePermComp?.littleSum)} mm</span>
                        </div>
                        <div className="grid grid-cols-5 gap-1" dir="ltr">
                          {["43–42", "42–41", "41–31", "31–32", "32–33"].map((pair, idx) => (
                            <label key={pair} className="text-center">
                              <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{pair}</span>
                              <input
                                aria-label={`انزياح نقطة التماس ${pair} (مم)`}
                                value={values[`little${idx}`] ?? ""}
                                onChange={(e) => {
                                  setDirty(true);
                                  setValues((p) => ({ ...p, [`little${idx}`]: e.target.value }));
                                }}
                                inputMode="decimal"
                                dir="ltr"
                                placeholder="—"
                                className="w-full py-1 border border-navy-200 rounded text-[11px] text-center font-mono bg-white"
                              />
                            </label>
                          ))}
                        </div>
                      </div>

                      <div className="border border-navy-200 rounded-lg p-2.5 space-y-2 bg-navy-50/30">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-navy-900">سماكة Peck FL (42–32)</span>
                          <span className="text-[10px] font-mono text-navy-500" dir="ltr">C:88–92% | L:90–95%</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1" dir="ltr">
                          {flCodes.map((fdi) => (
                            <label key={fdi} className="text-center">
                              <span className="block text-[10px] font-mono text-navy-500 mb-0.5">
                                #{fdi} · {fmtNum(livePermComp?.[`peck${fdi}`])}%
                              </span>
                              <input
                                aria-label={`العرض الشفوي اللساني للسن ${fdi} (مم)`}
                                value={values[`fl${fdi}`] ?? ""}
                                onChange={(e) => {
                                  setDirty(true);
                                  setValues((p) => ({ ...p, [`fl${fdi}`]: e.target.value }));
                                }}
                                inputMode="decimal"
                                dir="ltr"
                                placeholder="—"
                                className="w-full py-1 border border-navy-200 rounded text-[11px] text-center font-mono bg-white"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* RIGHT COLUMN: Live Permanent Diagnostic Output */}
                <div className="xl:col-span-6 space-y-3" aria-label="معاينة حسابية فورية لقياسات القوالب">
                  {livePreview && livePreview.input.stage === "permanent" ? (
                    <PermanentReportMatrix draft={livePreview} />
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500">
                      أدخل أي قياس صحيح لعرض مصفوفة التحاليل الـ8 الفورية.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* ==================== MIXED DENTITION SPLIT WORKSTATION ==================== */
              <div className="space-y-4">
                {/* Mixed Protocol Settings Strip */}
                <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <label className="font-semibold text-navy-900">
                    الجنس لجدول Moyers (إلزامي — لا يُفترض)
                    <select
                      data-testid="mixed-sex-select"
                      value={sex}
                      onChange={(e) => {
                        setDirty(true);
                        setSex(e.target.value);
                      }}
                      className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium"
                    >
                      <option value="">— اختر الجنس (ذكر / أنثى) —</option>
                      <option value="male">ذكر (جدول الذكور Moyers)</option>
                      <option value="female">أنثى (جدول الإناث Moyers)</option>
                    </select>
                  </label>
                  <label className="font-semibold text-navy-900">
                    المئين المستخدم في Moyers
                    <select
                      data-testid="mixed-confidence-select"
                      value={confidence}
                      onChange={(e) => {
                        setDirty(true);
                        setConfidence(e.target.value);
                      }}
                      className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    >
                      <option value="">— اختر المئين —</option>
                      {[50, 75, 85, 95].map((n) => (
                        <option key={n} value={n}>{n}%</option>
                      ))}
                    </select>
                  </label>
                  <label className="font-semibold text-navy-900">
                    طريقة قياس المساحة المتاحة
                    <select
                      data-testid="mixed-space-mode-select"
                      value={spaceMode}
                      onChange={(e) => {
                        setDirty(true);
                        setSpaceMode(e.target.value);
                      }}
                      className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    >
                      <option value="">— اختر طريقة قياس المساحة —</option>
                      <option value="quadrant">مباشر للأرباع (UR / UL / LR / LL)</option>
                      <option value="arch_perimeter">محيط القوس الكلي (6–6)</option>
                    </select>
                  </label>
                  <label className="font-semibold text-navy-900">
                    مصدر عرض الناب (3) لنانس وهوكابا
                    <select
                      data-testid="mixed-canine-source-select"
                      value={canineSource}
                      onChange={(e) => {
                        setDirty(true);
                        setCanineSource(e.target.value);
                      }}
                      className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    >
                      <option value="">— اختر مصدر عرض الناب —</option>
                      <option value="predicted">التقدير الحسابي للناب</option>
                      <option value="radiographic">قياس الأشعة المصحّح (هوكابا)</option>
                    </select>
                  </label>
                </div>

                {!protocolReady && (
                  <p role="status" data-testid="mixed-sex-required-notice" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
                    اختر الجنس والمئين وطريقة قياس المساحة ومصدر الناب لتفعيل المعاينة والحفظ.
                  </p>
                )}

                <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                  {/* LEFT COLUMN: Mixed Dentition Inputs */}
                  <div className="xl:col-span-6 bg-white border border-navy-200 rounded-xl divide-y divide-navy-200 overflow-hidden">
                    {/* 01 / INCISORS */}
                    <div className="p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-mono font-bold text-brand-blue">01 / INCISORS</span>
                          <h4 className="text-xs font-bold text-navy-900">عرض القواطع الدائمة واللبنية (مفتاح Moyers &amp; Tanaka)</h4>
                        </div>
                        <span className="text-[11px] font-mono text-navy-600" dir="ltr">
                          تقدير الناب: U {fmtNum(liveMixedComp?.predictedCanineU)} / L {fmtNum(liveMixedComp?.predictedCanineL)} mm
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="border border-navy-200 rounded-lg p-3 space-y-2 bg-navy-50/30">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-navy-900">السفلية الدائمة (42–32)</span>
                            <span className="font-mono font-bold text-brand-orange" dir="ltr">∑ = {fmtNum(liveMixedComp?.sumLowerIncisors)} mm</span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5" dir="ltr">
                            {(["42", "41", "31", "32"] as const).map((t) => (
                              <label key={t} className="text-center">
                                <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{t}</span>
                                <input
                                  aria-label={`عرض السن ${t} (مم)`}
                                  value={values[`w${t}`] ?? ""}
                                  onChange={(e) => {
                                    setDirty(true);
                                    setValues((p) => ({ ...p, [`w${t}`]: e.target.value }));
                                  }}
                                  inputMode="decimal"
                                  dir="ltr"
                                  placeholder="—"
                                  className="w-full py-1 border border-navy-200 rounded text-xs text-center font-mono bg-white"
                                />
                              </label>
                            ))}
                          </div>
                          <label className="flex items-center justify-between text-[11px] text-navy-700 pt-1 border-t border-navy-200/70">
                            <span>مجموع اللبنية السفلية (82–72)</span>
                            <input
                              aria-label="مجموع عرض القواطع اللبنية السفلية (مم)"
                              value={values.primaryLowerIncisorsSum ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                setValues((p) => ({ ...p, primaryLowerIncisorsSum: e.target.value }));
                              }}
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="—"
                              className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white"
                            />
                          </label>
                        </div>

                        <div className="border border-navy-200 rounded-lg p-3 space-y-2 bg-navy-50/30">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-navy-900">العلوية الدائمة (12–22)</span>
                            <span className="font-mono font-bold text-navy-900" dir="ltr">∑ = {fmtNum(liveMixedComp?.sumUpperIncisors)} mm</span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5" dir="ltr">
                            {(["12", "11", "21", "22"] as const).map((t) => (
                              <label key={t} className="text-center">
                                <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{t}</span>
                                <input
                                  aria-label={`عرض السن ${t} (مم)`}
                                  value={values[`w${t}`] ?? ""}
                                  onChange={(e) => {
                                    setDirty(true);
                                    setValues((p) => ({ ...p, [`w${t}`]: e.target.value }));
                                  }}
                                  inputMode="decimal"
                                  dir="ltr"
                                  placeholder="—"
                                  className="w-full py-1 border border-navy-200 rounded text-xs text-center font-mono bg-white"
                                />
                              </label>
                            ))}
                          </div>
                          <label className="flex items-center justify-between text-[11px] text-navy-700 pt-1 border-t border-navy-200/70">
                            <span>مجموع اللبنية العلوية (52–62)</span>
                            <input
                              aria-label="مجموع عرض القواطع اللبنية العلوية (مم)"
                              value={values.primaryUpperIncisorsSum ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                setValues((p) => ({ ...p, primaryUpperIncisorsSum: e.target.value }));
                              }}
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="—"
                              className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white"
                            />
                          </label>
                        </div>
                      </div>
                    </div>

                    {/* 02 / ARCH PERIMETER (when selected) */}
                    {spaceMode === "arch_perimeter" && (
                      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 bg-navy-50/40 text-xs">
                        <label className="space-y-1 font-semibold text-navy-900">
                          محيط القوس العلوي (16M–26M · مم)
                          <input
                            aria-label="محيط القوس العلوي (مم)"
                            value={values.archPerimeterU ?? ""}
                            onChange={(e) => {
                              setDirty(true);
                              setValues((p) => ({ ...p, archPerimeterU: e.target.value }));
                            }}
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="—"
                            className="block w-full px-2 py-1 border border-navy-300 rounded font-mono bg-white"
                          />
                        </label>
                        <label className="space-y-1 font-semibold text-navy-900">
                          محيط القوس السفلي (46M–36M · مم)
                          <input
                            aria-label="محيط القوس السفلي (مم)"
                            value={values.archPerimeterL ?? ""}
                            onChange={(e) => {
                              setDirty(true);
                              setValues((p) => ({ ...p, archPerimeterL: e.target.value }));
                            }}
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="—"
                            className="block w-full px-2 py-1 border border-navy-300 rounded font-mono bg-white"
                          />
                        </label>
                      </div>
                    )}

                    {/* 03 / 4-QUADRANT HUCKABA & RADIOLOGY TABLE */}
                    <div className="p-4 space-y-2.5">
                      <div>
                        <span className="text-[10px] font-mono font-bold text-brand-blue">02 / 4-QUADRANT &amp; HUCKABA MATRIX</span>
                        <h4 className="text-xs font-bold text-navy-900">جدول الأرباع الأربعة (UR / UL / LR / LL) — المساحة، اللبنية CDE، مرجع هوكابا، والأشعة</h4>
                      </div>
                      <div className="overflow-x-auto border border-navy-200 rounded-lg">
                        <table className="w-full text-[11px]">
                          <thead className="bg-navy-50 text-navy-700 border-b border-navy-200">
                            <tr>
                              <th className="py-1.5 px-2 text-start">الربع</th>
                              <th className="py-1.5 px-1 text-center">المتاح</th>
                              <th className="py-1.5 px-1 text-center">c+d+e</th>
                              <th className="py-1.5 px-1 text-center">مرجع القالب</th>
                              <th className="py-1.5 px-1 text-center">مرجع الأشعة</th>
                              <th className="py-1.5 px-1 text-center">ناب 3 أشعة</th>
                              <th className="py-1.5 px-1 text-center">ضواحك 4+5</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-navy-100 font-mono">
                            {quads.map(([q, nameAr]) => (
                              <tr key={q}>
                                <td className="py-1.5 px-2 font-bold text-navy-900">{q}</td>
                                <td className="py-1.5 px-1 text-center">
                                  {spaceMode === "arch_perimeter" ? (
                                    <span className="inline-block w-12 py-1 bg-slate-100 rounded text-slate-800 font-bold" dir="ltr">
                                      {fmtNum(liveMixedComp?.[`effectiveSpace${q}`])}
                                    </span>
                                  ) : (
                                    <input
                                      aria-label={`المسافة المتاحة · ${nameAr} (مم)`}
                                      value={values[`space${q}`] ?? ""}
                                      onChange={(e) => {
                                        setDirty(true);
                                        setValues((p) => ({ ...p, [`space${q}`]: e.target.value }));
                                      }}
                                      inputMode="decimal"
                                      dir="ltr"
                                      placeholder="—"
                                      className="w-14 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                    />
                                  )}
                                </td>
                                <td className="py-1.5 px-1 text-center">
                                  <input
                                    aria-label={`مجموع عرض الأسنان اللبنية CDE · ${nameAr} (مم)`}
                                    value={values[`primaryCde${q}`] ?? ""}
                                    onChange={(e) => {
                                      setDirty(true);
                                      setValues((p) => ({ ...p, [`primaryCde${q}`]: e.target.value }));
                                    }}
                                    inputMode="decimal"
                                    dir="ltr"
                                    placeholder="—"
                                    className="w-14 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                  />
                                </td>
                                <td className="py-1.5 px-1 text-center">
                                  <input
                                    aria-label={`عرض السن المرجعي على القالب · ${nameAr} (مم)`}
                                    value={values[`castRefTooth${q}`] ?? ""}
                                    onChange={(e) => {
                                      setDirty(true);
                                      setValues((p) => ({ ...p, [`castRefTooth${q}`]: e.target.value }));
                                    }}
                                    inputMode="decimal"
                                    dir="ltr"
                                    placeholder="—"
                                    className="w-12 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                  />
                                </td>
                                <td className="py-1.5 px-1 text-center">
                                  <input
                                    aria-label={`عرض السن المرجعي على الأشعة · ${nameAr} (مم)`}
                                    value={values[`xrayRefTooth${q}`] ?? ""}
                                    onChange={(e) => {
                                      setDirty(true);
                                      setValues((p) => ({ ...p, [`xrayRefTooth${q}`]: e.target.value }));
                                    }}
                                    inputMode="decimal"
                                    dir="ltr"
                                    placeholder="—"
                                    className="w-12 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                  />
                                </td>
                                <td className="py-1.5 px-1 text-center">
                                  <div className="inline-flex flex-col items-center">
                                    <input
                                      aria-label={`عرض الناب على الأشعة · ${nameAr} (مم)`}
                                      value={values[`xrayCanine${q}`] ?? ""}
                                      onChange={(e) => {
                                        setDirty(true);
                                        setValues((p) => ({ ...p, [`xrayCanine${q}`]: e.target.value }));
                                      }}
                                      inputMode="decimal"
                                      dir="ltr"
                                      placeholder="—"
                                      className="w-12 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                    />
                                    <span className="text-[9px] text-sky-700 mt-0.5" dir="ltr">
                                      {fmtNum(liveMixedComp?.[`huckabaTrueCanine${q}`])} mm
                                    </span>
                                  </div>
                                </td>
                                <td className="py-1.5 px-1 text-center">
                                  <div className="inline-flex flex-col items-center">
                                    <input
                                      aria-label={`مجموع عرض الضاحكين على الأشعة · ${nameAr} (مم)`}
                                      value={values[`xrayPm${q}`] ?? ""}
                                      onChange={(e) => {
                                        setDirty(true);
                                        setValues((p) => ({ ...p, [`xrayPm${q}`]: e.target.value }));
                                      }}
                                      inputMode="decimal"
                                      dir="ltr"
                                      placeholder="—"
                                      className="w-14 px-1 py-1 border border-navy-200 rounded text-center bg-white"
                                    />
                                    <span className="text-[9px] text-slate-500 mt-0.5" dir="ltr">
                                      {fmtNum(liveMixedComp?.[`corrPm${q}`])} mm
                                    </span>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                        <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                          <span>معامل التكبير الاحتياطي (إن لم تتوفر M/M&apos;):</span>
                          <input
                            aria-label="معامل التكبير (بلا وحدة)"
                            value={values.xrayMagFactor ?? ""}
                            onChange={(e) => {
                              setDirty(true);
                              setValues((p) => ({ ...p, xrayMagFactor: e.target.value }));
                            }}
                            inputMode="decimal"
                            dir="ltr"
                            placeholder="—"
                            className="w-20 px-2 py-1 border border-slate-300 rounded font-mono text-center bg-white"
                          />
                        </label>
                      </div>
                    </div>

                    {/* 04 / ARCH WIDTHS & OCCLUSION */}
                    <div className="p-4 space-y-2">
                      <span className="text-[10px] font-mono font-bold text-brand-blue">03 / ARCH WIDTHS &amp; OCCLUSION</span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                        {dimensions.map(([key, label]) => (
                          <label key={key} className="block text-slate-700">
                            <span className="block text-[11px] mb-0.5">{label} (مم)</span>
                            <input
                              value={values[key] ?? ""}
                              onChange={(e) => {
                                setDirty(true);
                                setValues((p) => ({ ...p, [key]: e.target.value }));
                              }}
                              inputMode="decimal"
                              dir="ltr"
                              placeholder="—"
                              className="w-full px-2 py-1 border border-navy-200 rounded font-mono text-center bg-white"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* RIGHT COLUMN: Live Mixed Dentition Diagnostic Output */}
                  <div className="xl:col-span-6 space-y-3" aria-label="معاينة حسابية فورية لقياسات القوالب">
                    {livePreview && livePreview.input.stage === "mixed" ? (
                      <MixedReportMatrix draft={livePreview} />
                    ) : (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500">
                        {sex !== "male" && sex !== "female"
                          ? "اختر الجنس (ذكر / أنثى) أولاً لعرض مصفوفة نتائج الأسنان المختلطة دون افتراض."
                          : "أدخل القواطع السفلية أو قياسات الأرباع لعرض مصفوفة الفوارق الفورية."}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Save Controls */}
            {canEdit && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <span className="text-xs text-slate-500">
                  الحفظ يتم عبر مسار الخادم المحمي (`append-cast-draft`) ولا يحذف أي مسودة سابقة.
                </span>
                <div className="flex items-center gap-2">
                  {dirty && (
                    <button
                      type="button"
                      onClick={() => {
                        setValues({});
                        setSex("");
                        setConfidence("");
                        setSpaceMode("");
                        setCanineSource("");
                        setDirty(false);
                        setResumed(false);
                        setError("");
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      مسح المدخلات
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={!dirty || !stageMatchesView || (viewMode === "mixed" && !protocolReady)}
                    className="rounded-lg bg-navy-900 hover:bg-navy-800 px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {busy ? "جارٍ التحقق من الحفظ…" : "حفظ مسودة القالب"}
                  </button>
                </div>
              </div>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
              {error}
            </p>
          )}
        </form>

        {/* ==================== SAVED DRAFTS ARCHIVE (UNIFIED WITH PRINTVIEW) ==================== */}
        <ul aria-label="مسودات القوالب المحفوظة" className="mt-4 space-y-3">
          {drafts.map((draft, i) => (
            <li key={draft.id} data-testid={`saved-cast-draft-${i}`} className="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
              <details open={i === 0}>
                <summary className="cursor-pointer font-semibold text-sm text-navy-900">
                  {describeMiniCastDraftTitle(draft, "ar")} ·{" "}
                  <time dateTime={draft.createdAt}>{draft.createdAt.slice(0, 10)}</time> · v{drafts.length - i}
                </summary>
                <UnifiedDraftMetricsTable draft={draft} />
                {canEdit && stage === draft.input.stage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => resume(draft.id)}
                    className="mt-3 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    متابعة من هذه المسودة
                  </button>
                )}
              </details>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
