"use client";

import { INTRAORAL_QUICK_OPTIONS } from "@/lib/orthocore/clinicalQuickOptions";
import type { RecordedStage, ViewMode } from "./types";

type CastHeaderAndStageBarProps = {
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  examplePreviewMode: ViewMode | null;
  onToggleExamplePreview: () => void;
  stage: RecordedStage;
  recordedStageLabel?: string;
  canEdit: boolean;
  hasOnSelectStage: boolean;
  selectedStageOption: string;
  onSelectedStageOptionChange: (val: string) => void;
  savingStage: boolean;
  busy: boolean;
  onSaveClinicalStage: () => void;
};

export function CastHeaderAndStageBar({
  viewMode,
  onViewModeChange,
  examplePreviewMode,
  onToggleExamplePreview,
  stage,
  recordedStageLabel,
  canEdit,
  hasOnSelectStage,
  selectedStageOption,
  onSelectedStageOptionChange,
  savingStage,
  busy,
  onSaveClinicalStage,
}: CastHeaderAndStageBarProps) {
  return (
    <>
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
          <div
            className="flex items-center gap-1 rounded-lg border border-navy-700 bg-navy-950/80 p-1 text-xs"
            role="group"
            aria-label="تبديل واجهة العرض (دائم / مختلط)"
          >
            <button
              type="button"
              data-testid="cast-view-btn-permanent"
              aria-pressed={viewMode === "permanent"}
              onClick={() => onViewModeChange("permanent")}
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
              onClick={() => onViewModeChange("mixed")}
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
            onClick={onToggleExamplePreview}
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
            {recordedStageLabel ||
              (stage === "permanent"
                ? "أسنان دائمة"
                : stage === "mixed"
                  ? "أسنان مختلطة"
                  : stage === "primary"
                    ? "أسنان لبنية"
                    : "غير مسجلة بعد")}
          </span>
        </div>

        {hasOnSelectStage && canEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="تحديد مرحلة الأسنان السريرية في الفحص"
              data-testid="cast-stage-select"
              value={selectedStageOption}
              disabled={savingStage || busy}
              onChange={(e) => onSelectedStageOptionChange(e.target.value)}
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
              onClick={onSaveClinicalStage}
              className="rounded-lg bg-navy-900 px-3 py-1 font-semibold text-white hover:bg-navy-800 disabled:opacity-40"
            >
              {savingStage ? "جارٍ التسجيل…" : "تسجيل المرحلة في الفحص"}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
