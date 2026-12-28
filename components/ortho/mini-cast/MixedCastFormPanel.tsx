"use client";

import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import { CAST_DIMENSIONS, CAST_QUADS } from "./constants";
import { fmtNum } from "./helpers";
import { MixedReportMatrix } from "./MixedReportMatrix";
import type { MixedProtocolState } from "./types";

type MixedCastFormPanelProps = {
  values: Record<string, string>;
  onValueChange: (key: string, value: string) => void;
  protocol: MixedProtocolState;
  protocolReady: boolean;
  onProtocolChange: (field: keyof MixedProtocolState, value: string) => void;
  livePreview: SavedMiniCastDraft | null;
};

export function MixedCastFormPanel({
  values,
  onValueChange,
  protocol,
  protocolReady,
  onProtocolChange,
  livePreview,
}: MixedCastFormPanelProps) {
  const { sex, confidence, spaceMode, canineSource } = protocol;
  const liveMixedComp =
    livePreview?.input.stage === "mixed" ? (livePreview.computed as Record<string, unknown>) : undefined;

  return (
    /* ==================== MIXED DENTITION SPLIT WORKSTATION ==================== */
    <div className="space-y-4">
      {/* Mixed Protocol Settings Strip */}
      <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <label className="font-semibold text-navy-900">
          الجنس لجدول Moyers (إلزامي — لا يُفترض)
          <select
            data-testid="mixed-sex-select"
            value={sex}
            onChange={(e) => onProtocolChange("sex", e.target.value)}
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
            onChange={(e) => onProtocolChange("confidence", e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
          >
            <option value="">— اختر المئين —</option>
            {[50, 75, 85, 95].map((n) => (
              <option key={n} value={n}>
                {n}%
              </option>
            ))}
          </select>
        </label>
        <label className="font-semibold text-navy-900">
          طريقة قياس المساحة المتاحة
          <select
            data-testid="mixed-space-mode-select"
            value={spaceMode}
            onChange={(e) => onProtocolChange("spaceMode", e.target.value)}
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
            onChange={(e) => onProtocolChange("canineSource", e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
          >
            <option value="">— اختر مصدر عرض الناب —</option>
            <option value="predicted">التقدير الحسابي للناب</option>
            <option value="radiographic">قياس الأشعة المصحّح (هوكابا)</option>
          </select>
        </label>
      </div>

      {!protocolReady && (
        <p
          role="status"
          data-testid="mixed-sex-required-notice"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950"
        >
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
                  <span className="font-mono font-bold text-brand-orange" dir="ltr">
                    ∑ = {fmtNum(liveMixedComp?.sumLowerIncisors)} mm
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5" dir="ltr">
                  {(["42", "41", "31", "32"] as const).map((t) => (
                    <label key={t} className="text-center">
                      <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{t}</span>
                      <input
                        aria-label={`عرض السن ${t} (مم)`}
                        value={values[`w${t}`] ?? ""}
                        onChange={(e) => onValueChange(`w${t}`, e.target.value)}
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
                    onChange={(e) => onValueChange("primaryLowerIncisorsSum", e.target.value)}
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
                  <span className="font-mono font-bold text-navy-900" dir="ltr">
                    ∑ = {fmtNum(liveMixedComp?.sumUpperIncisors)} mm
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5" dir="ltr">
                  {(["12", "11", "21", "22"] as const).map((t) => (
                    <label key={t} className="text-center">
                      <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{t}</span>
                      <input
                        aria-label={`عرض السن ${t} (مم)`}
                        value={values[`w${t}`] ?? ""}
                        onChange={(e) => onValueChange(`w${t}`, e.target.value)}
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
                    onChange={(e) => onValueChange("primaryUpperIncisorsSum", e.target.value)}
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
                  onChange={(e) => onValueChange("archPerimeterU", e.target.value)}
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
                  onChange={(e) => onValueChange("archPerimeterL", e.target.value)}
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
                  {CAST_QUADS.map(([q, nameAr]) => (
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
                            onChange={(e) => onValueChange(`space${q}`, e.target.value)}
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
                          onChange={(e) => onValueChange(`primaryCde${q}`, e.target.value)}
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
                          onChange={(e) => onValueChange(`castRefTooth${q}`, e.target.value)}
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
                          onChange={(e) => onValueChange(`xrayRefTooth${q}`, e.target.value)}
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
                            onChange={(e) => onValueChange(`xrayCanine${q}`, e.target.value)}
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
                            onChange={(e) => onValueChange(`xrayPm${q}`, e.target.value)}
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
                  onChange={(e) => onValueChange("xrayMagFactor", e.target.value)}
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
              {CAST_DIMENSIONS.map(([key, label]) => (
                <label key={key} className="block text-slate-700">
                  <span className="block text-[11px] mb-0.5">{label} (مم)</span>
                  <input
                    value={values[key] ?? ""}
                    onChange={(e) => onValueChange(key, e.target.value)}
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
  );
}
