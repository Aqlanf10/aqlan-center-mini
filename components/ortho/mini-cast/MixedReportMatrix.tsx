"use client";

import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { discTone, fmtNum, fmtSigned } from "./helpers";

/** Structured Mixed Dentition Quadrant Discrepancy Matrix (Distinguishes Available vs Predicted vs Discrepancy). */
export function MixedReportMatrix({ draft }: { draft: SavedMiniCastDraft }) {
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
        <div
          role="status"
          data-testid="moyers-range-warning"
          className="mx-3 mt-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 font-medium"
        >
          {comp.incisorRangeWarningAr}
        </div>
      )}

      {/* Top 4 Telemetry KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-navy-200 border-b border-navy-200">
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">SPACE AVAIL (POST)</span>
          <div className="mt-1 font-mono text-xs font-bold text-navy-900" dir="ltr">
            U: {fmtNum(comp.totalPostSpaceUpper)} mm
          </div>
          <div className="font-mono text-xs font-bold text-navy-700" dir="ltr">
            L: {fmtNum(comp.totalPostSpaceLower)} mm
          </div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">MOYERS ({mInp.moyersConfidence}%)</span>
          <div className={`mt-1 font-mono text-xs font-bold ${discTone(comp.moyersTotalUpperDisc)}`} dir="ltr">
            U: {fmtSigned(comp.moyersTotalUpperDisc)} mm
          </div>
          <div className={`font-mono text-xs font-bold ${discTone(comp.moyersTotalLowerDisc)}`} dir="ltr">
            L: {fmtSigned(comp.moyersTotalLowerDisc)} mm
          </div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">HUCKABA (1964)</span>
          <div className={`mt-1 font-mono text-xs font-bold ${discTone(comp.huckabaTotalUpperDisc)}`} dir="ltr">
            U: {fmtSigned(comp.huckabaTotalUpperDisc)} mm
          </div>
          <div className={`font-mono text-xs font-bold ${discTone(comp.huckabaTotalLowerDisc)}`} dir="ltr">
            L: {fmtSigned(comp.huckabaTotalLowerDisc)} mm
          </div>
        </div>
        <div className="p-3">
          <span className="block text-[10px] font-mono text-navy-500">NANCE LEEWAY</span>
          <div className="mt-1 font-mono text-xs font-bold text-sky-800" dir="ltr">
            U: {fmtSigned(comp.totalUpperLeeway)} mm
          </div>
          <div className="font-mono text-xs font-bold text-sky-900" dir="ltr">
            L: {fmtSigned(comp.totalLowerLeeway)} mm
          </div>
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
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">
                {fmtNum(comp.effectiveSpaceUR)}
              </td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">
                {fmtNum(comp.effectiveSpaceUL)}
              </td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">
                {fmtNum(comp.effectiveSpaceLR)}
              </td>
              <td className="py-2 px-2 text-center text-slate-800" dir="ltr">
                {fmtNum(comp.effectiveSpaceLL)}
              </td>
              <td className="py-2 px-3 text-end font-bold text-slate-900" dir="ltr">
                {fmtNum(comp.totalPostSpaceUpper)} / {fmtNum(comp.totalPostSpaceLower)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">
                  01. Moyers ({mInp.moyersConfidence}% · {sexAr})
                </span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  المتوقع: U {fmtNum(comp.moyersUpperQuad)} / L {fmtNum(comp.moyersLowerQuad)} mm
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscUR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.moyersDiscUR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscUL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.moyersDiscUL)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscLR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.moyersDiscLR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.moyersDiscLL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.moyersDiscLL)}
              </td>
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
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscUR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.tjDiscUR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscUL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.tjDiscUL)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscLR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.tjDiscLR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.tjDiscLL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.tjDiscLL)}
              </td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.tjTotalUpperDisc)} / {fmtSigned(comp.tjTotalLowerDisc)}
              </td>
            </tr>

            <tr>
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">03. Nance Radiographic (1947 · {canineAr})</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  خام 3+4+5: {fmtNum(comp.nanceRadPredUR)}/{fmtNum(comp.nanceRadPredUL)} · {fmtNum(comp.nanceRadPredLR)}/
                  {fmtNum(comp.nanceRadPredLL)}
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscUR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.nanceRadDiscUR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscUL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.nanceRadDiscUL)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscLR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.nanceRadDiscLR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.nanceRadDiscLL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.nanceRadDiscLL)}
              </td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                {fmtSigned(comp.nanceRadTotalUpperDisc)} / {fmtSigned(comp.nanceRadTotalLowerDisc)}
              </td>
            </tr>

            <tr className="bg-amber-50/40">
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">04. Huckaba (1964 · {canineAr})</span>
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  حقيقي 3+4+5: {fmtNum(comp.huckabaPredUR)}/{fmtNum(comp.huckabaPredUL)} · {fmtNum(comp.huckabaPredLR)}/
                  {fmtNum(comp.huckabaPredLL)}
                </span>
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscUR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.huckabaDiscUR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscUL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.huckabaDiscUL)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscLR, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.huckabaDiscLR)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(comp.huckabaDiscLL, 0, -1.5)}`} dir="ltr">
                {fmtSigned(comp.huckabaDiscLL)}
              </td>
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
              <td className={`py-2 px-2 text-center font-bold ${discTone(hixonLr, 0, -1.5)}`} dir="ltr">
                {fmtSigned(hixonLr)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(hixonLl, 0, -1.5)}`} dir="ltr">
                {fmtSigned(hixonLl)}
              </td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                L: {fmtSigned(hixonTotalL)}
              </td>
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
              <td className={`py-2 px-2 text-center font-bold ${discTone(staleyLr, 0, -1.5)}`} dir="ltr">
                {fmtSigned(staleyLr)}
              </td>
              <td className={`py-2 px-2 text-center font-bold ${discTone(staleyLl, 0, -1.5)}`} dir="ltr">
                {fmtSigned(staleyLl)}
              </td>
              <td className="py-2 px-3 text-end font-bold text-navy-900" dir="ltr">
                L: {fmtSigned(staleyTotalL)}
              </td>
            </tr>

            <tr className="bg-sky-50/50">
              <td className="py-2 px-3 font-sans">
                <span className="font-bold text-navy-900 block">07. Nance Leeway Space</span>
                <span className="text-[10px] font-mono text-navy-500">Primary(c+d+e) − Huckaba(3+4+5)</span>
              </td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">
                {fmtSigned(comp.leewayUR)}
              </td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">
                {fmtSigned(comp.leewayUL)}
              </td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">
                {fmtSigned(comp.leewayLR)}
              </td>
              <td className="py-2 px-2 text-center font-bold text-sky-800" dir="ltr">
                {fmtSigned(comp.leewayLL)}
              </td>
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
              Mag(M/M&apos;): {fmtNum(comp.huckabaMagUR)} · {fmtNum(comp.huckabaMagUL)} · {fmtNum(comp.huckabaMagLR)} ·{" "}
              {fmtNum(comp.huckabaMagLL)}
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
            <strong className="font-mono text-sm text-navy-900" dir="ltr">
              {fmtSigned(comp.upperIncisorLiability)} mm
            </strong>
            <span className="block text-[10px] text-slate-400">المرجع ~ +7.0 mm</span>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-2.5">
            <span className="block text-[11px] text-slate-500">فارق القواطع السفلية (Incisor Liability L)</span>
            <strong className="font-mono text-sm text-navy-900" dir="ltr">
              {fmtSigned(comp.lowerIncisorLiability)} mm
            </strong>
            <span className="block text-[10px] text-slate-400">المرجع ~ +5.0 mm</span>
          </div>
        </div>
      </div>
    </div>
  );
}
