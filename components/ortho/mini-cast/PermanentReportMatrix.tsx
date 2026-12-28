"use client";

import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { discTone, fmtNum, fmtSigned } from "./helpers";

/** Structured Permanent 8-Analysis Live Report Table (Strictly objective values & references — clinician decides). */
export function PermanentReportMatrix({ draft }: { draft: SavedMiniCastDraft }) {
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
          <span className="text-[11px] text-navy-500 block mt-0.5 truncate">
            {typeof comp.littleSeverity === "string" ? comp.littleSeverity : "—"}
          </span>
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
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                77.2 ± 1.65%
              </td>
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
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                91.3 ± 1.91%
              </td>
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
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                0 ± 1.0 mm
              </td>
              <td className="py-2 px-3 text-slate-700">
                فارق علوي:{" "}
                <span className={`font-mono font-bold ${discTone(bolton.upperDiscrepancy)}`} dir="ltr">
                  {fmtSigned(bolton.upperDiscrepancy)} mm
                </span>
                {" · "}
                صافي كاري سفلي:{" "}
                <span className={`font-mono font-bold ${discTone(comp.careyNetLower)}`} dir="ltr">
                  {fmtSigned(comp.careyNetLower)} mm
                </span>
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
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                ≥44% | 37–44% | ≤37%
              </td>
              <td className="py-2 px-3 text-slate-700">
                PMBAW − PMD:{" "}
                <span className="font-mono font-bold" dir="ltr">
                  {fmtSigned(comp.ashleyExpansionDiff)} mm
                </span>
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
              <td className="py-2 px-3 text-end font-mono text-navy-500" dir="ltr">
                C:88–92% | L:90–95%
              </td>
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
