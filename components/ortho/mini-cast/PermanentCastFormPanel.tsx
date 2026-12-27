"use client";

import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import {
  FL_CODES,
  LITTLE_CONTACT_PAIRS,
  LOWER_ARCH_TEETH,
  PERMANENT_CALIPER_ROWS,
  UPPER_ARCH_TEETH,
} from "./constants";
import { fmtNum } from "./helpers";
import { PermanentReportMatrix } from "./PermanentReportMatrix";

type PermanentCastFormPanelProps = {
  values: Record<string, string>;
  onValueChange: (key: string, value: string) => void;
  livePreview: SavedMiniCastDraft | null;
};

export function PermanentCastFormPanel({
  values,
  onValueChange,
  livePreview,
}: PermanentCastFormPanelProps) {
  const livePermBolton =
    livePreview?.input.stage === "permanent"
      ? ((livePreview.computed as Record<string, unknown>).bolton as Record<string, unknown> | undefined)
      : undefined;
  const livePermComp =
    livePreview?.input.stage === "permanent" ? (livePreview.computed as Record<string, unknown>) : undefined;

  return (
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
                  onChange={(e) => onValueChange("spaceU", e.target.value)}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder="—"
                  className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white font-semibold"
                />
              </label>
            </div>
            <div className="grid grid-cols-6 sm:grid-cols-12 divide-x divide-navy-100 bg-white" dir="ltr">
              {UPPER_ARCH_TEETH.map((fdi) => (
                <label
                  key={fdi}
                  className={`p-1 text-center block ${["13", "12", "11", "21", "22", "23"].includes(fdi) ? "bg-sky-50/40" : ""}`}
                >
                  <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{fdi}</span>
                  <input
                    aria-label={`عرض السن ${fdi} (مم)`}
                    value={values[`tooth${fdi}`] ?? ""}
                    onChange={(e) => onValueChange(`tooth${fdi}`, e.target.value)}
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
                  onChange={(e) => onValueChange("spaceL", e.target.value)}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder="—"
                  className="w-16 px-1.5 py-0.5 border border-navy-300 rounded font-mono text-xs text-center bg-white font-semibold"
                />
              </label>
            </div>
            <div className="grid grid-cols-6 sm:grid-cols-12 divide-x divide-navy-100 bg-white" dir="ltr">
              {LOWER_ARCH_TEETH.map((fdi) => (
                <label
                  key={fdi}
                  className={`p-1 text-center block ${["43", "42", "41", "31", "32", "33"].includes(fdi) ? "bg-teal-50/40" : ""}`}
                >
                  <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{fdi}</span>
                  <input
                    aria-label={`عرض السن ${fdi} (مم)`}
                    value={values[`tooth${fdi}`] ?? ""}
                    onChange={(e) => onValueChange(`tooth${fdi}`, e.target.value)}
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
                {PERMANENT_CALIPER_ROWS.map(([key, labelAr, landmark]) => (
                  <tr key={key}>
                    <td className="py-1.5 px-3 font-medium text-navy-900">{labelAr}</td>
                    <td className="py-1.5 px-2 text-[10px] font-mono text-slate-400 hidden sm:table-cell" dir="ltr">
                      {landmark}
                    </td>
                    <td className="py-1.5 px-3 text-end">
                      <input
                        aria-label={`${labelAr} (مم)`}
                        value={values[key] ?? ""}
                        onChange={(e) => onValueChange(key, e.target.value)}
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
                <span className="font-mono font-bold text-brand-orange" dir="ltr">
                  {fmtNum(livePermComp?.littleSum)} mm
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1" dir="ltr">
                {LITTLE_CONTACT_PAIRS.map((pair, idx) => (
                  <label key={pair} className="text-center">
                    <span className="block text-[10px] font-mono text-navy-500 mb-0.5">{pair}</span>
                    <input
                      aria-label={`انزياح نقطة التماس ${pair} (مم)`}
                      value={values[`little${idx}`] ?? ""}
                      onChange={(e) => onValueChange(`little${idx}`, e.target.value)}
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
                <span className="text-[10px] font-mono text-navy-500" dir="ltr">
                  C:88–92% | L:90–95%
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1" dir="ltr">
                {FL_CODES.map((fdi) => (
                  <label key={fdi} className="text-center">
                    <span className="block text-[10px] font-mono text-navy-500 mb-0.5">
                      #{fdi} · {fmtNum(livePermComp?.[`peck${fdi}`])}%
                    </span>
                    <input
                      aria-label={`العرض الشفوي اللساني للسن ${fdi} (مم)`}
                      value={values[`fl${fdi}`] ?? ""}
                      onChange={(e) => onValueChange(`fl${fdi}`, e.target.value)}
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
  );
}
