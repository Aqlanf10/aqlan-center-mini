"use client";

import {
  Contrast,
  Download,
  Eye,
  EyeOff,
  Hand,
  Layers,
  Printer,
  RotateCcw,
  Ruler,
  Search,
  Sun,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { CephSystemId, Point2D } from "@/lib/orthocore/orthoMath";
import { CEPH_SCHOOLS } from "./constants";
import type { CephCompiledResult, SuperCandidate } from "./types";

type CephToolbarProps = {
  system: CephSystemId;
  onSystemChange: (system: CephSystemId) => void;
  mm: string;
  onMmChange: (mm: string) => void;
  canAct: boolean;
  tool: string;
  onSelectCalPoint: (pointTool: "cal1" | "cal2") => void;
  first: Point2D | null;
  second: Point2D | null;
  onClearCalibration: () => void;
  computed: CephCompiledResult;
  loupeEnabled: boolean;
  onToggleLoupe: () => void;
  loupePower: 2 | 3 | 4;
  onLoupePowerChange: (pwr: 2 | 3 | 4) => void;
  loupeSize: 140 | 184 | 240 | 300;
  onCycleLoupeSize: () => void;
  zoom: number;
  onZoomOut: () => void;
  onZoomIn: () => void;
  panMode: boolean;
  onTogglePanMode: () => void;
  brightness: number;
  onBrightnessChange: (val: number) => void;
  contrast: number;
  onContrastChange: (val: number) => void;
  invertGray: boolean;
  onToggleInvertGray: () => void;
  onResetView: () => void;
  showTracing: boolean;
  onToggleTracing: () => void;
  showTeethAndSoft: boolean;
  onToggleTeethAndSoft: () => void;
  showLabels: boolean;
  onToggleLabels: () => void;
  superCandidates: SuperCandidate[];
  showSuperimpose: boolean;
  onToggleSuperimpose: () => void;
  selectedSuper: SuperCandidate | null;
  onSuperRefIdChange: (id: string) => void;
  alignedSuper: Record<string, Point2D> | null;
  exportingPng: boolean;
  canExportTrace: boolean;
  onExportTracedPng: () => void;
  onOpenPrintModal: () => void;
};

export function CephToolbar({
  system,
  onSystemChange,
  mm,
  onMmChange,
  canAct,
  tool,
  onSelectCalPoint,
  first,
  second,
  onClearCalibration,
  computed,
  loupeEnabled,
  onToggleLoupe,
  loupePower,
  onLoupePowerChange,
  loupeSize,
  onCycleLoupeSize,
  zoom,
  onZoomOut,
  onZoomIn,
  panMode,
  onTogglePanMode,
  brightness,
  onBrightnessChange,
  contrast,
  onContrastChange,
  invertGray,
  onToggleInvertGray,
  onResetView,
  showTracing,
  onToggleTracing,
  showTeethAndSoft,
  onToggleTeethAndSoft,
  showLabels,
  onToggleLabels,
  superCandidates,
  showSuperimpose,
  onToggleSuperimpose,
  selectedSuper,
  onSuperRefIdChange,
  alignedSuper,
  exportingPng,
  canExportTrace,
  onExportTracedPng,
  onOpenPrintModal,
}: CephToolbarProps) {
  return (
    <>
      {/* Dark Radiology Toolbar */}
      <div className="rounded-xl bg-slate-900 text-white p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="مدرسة التحليل"
            value={system}
            onChange={(e) => onSystemChange(e.target.value as CephSystemId)}
            className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
          >
            {Object.entries(CEPH_SCHOOLS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>

          {/* Calibration Group */}
          <div className="flex items-center gap-1 rounded-lg bg-slate-800 border border-slate-700 px-2 py-1">
            <Ruler className="w-3.5 h-3.5 text-amber-400" />
            <input
              aria-label="طول المسطرة بالملم"
              type="number"
              min="1"
              step="1"
              value={mm}
              disabled={!canAct}
              onChange={(e) => onMmChange(e.target.value)}
              className="w-12 bg-transparent text-center font-mono text-white focus:outline-none"
            />
            <span className="text-slate-400">mm</span>
            <button
              type="button"
              aria-label="معايرة نقطتين"
              disabled={!canAct}
              onClick={() => onSelectCalPoint("cal1")}
              className={`rounded px-2 py-0.5 font-semibold ${tool === "cal1" ? "bg-amber-500 text-slate-950" : "bg-slate-700 hover:bg-slate-600"}`}
            >
              معايرة نقطتين
            </button>
            <button
              type="button"
              disabled={!canAct}
              onClick={() => onSelectCalPoint("cal2")}
              className={`rounded px-2 py-0.5 font-semibold ${tool === "cal2" ? "bg-amber-500 text-slate-950" : "bg-slate-700 hover:bg-slate-600"}`}
            >
              نقطة 2
            </button>
            {(first || second) && (
              <button
                type="button"
                disabled={!canAct}
                onClick={onClearCalibration}
                className="rounded px-1.5 py-0.5 text-rose-300 hover:bg-slate-700"
              >
                إلغاء
              </button>
            )}
          </div>

          {computed.ok && computed.pixelsPerMm && (
            <span className="rounded bg-emerald-900/70 border border-emerald-700 px-2 py-1 font-mono text-emerald-200" dir="ltr">
              {computed.pixelsPerMm.toFixed(2)} px/mm
            </span>
          )}
        </div>

        {/* Loupe, Zoom, Pan, Undo/Redo, Layers, Export & Print */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Local Magnifier Loupe Controls */}
          <div className="flex items-center rounded-lg bg-slate-800 border border-slate-700 overflow-hidden">
            <button
              type="button"
              onClick={onToggleLoupe}
              aria-pressed={loupeEnabled}
              className={`inline-flex items-center gap-1 px-2 py-1 font-semibold ${loupeEnabled ? "bg-amber-500 text-slate-950" : "text-slate-300 hover:bg-slate-700"}`}
              title="العدسة الموضعية لتكبير موضع المؤشر أو اللمس"
            >
              <Search className="w-3.5 h-3.5" />
              <span>العدسة</span>
            </button>
            {loupeEnabled && (
              <>
                {([2, 3, 4] as const).map((pwr) => (
                  <button
                    key={pwr}
                    type="button"
                    onClick={() => onLoupePowerChange(pwr)}
                    className={`px-1.5 py-1 font-mono ${loupePower === pwr ? "bg-slate-700 text-amber-300 font-bold" : "text-slate-300 hover:bg-slate-700"}`}
                  >
                    {pwr}×
                  </button>
                ))}
                <button
                  type="button"
                  onClick={onCycleLoupeSize}
                  className="px-1.5 py-1 text-[10px] text-slate-300 hover:bg-slate-700 border-r border-slate-700"
                  title="حجم العدسة"
                >
                  {loupeSize === 140 ? "ص" : loupeSize === 184 ? "م" : loupeSize === 240 ? "ك" : "ك+"}
                </button>
              </>
            )}
          </div>

          {/* Zoom & Pan Controls */}
          <div className="flex items-center rounded-lg bg-slate-800 border border-slate-700 overflow-hidden">
            <button
              type="button"
              onClick={onZoomOut}
              className="px-1.5 py-1 hover:bg-slate-700"
              title="تصغير الصورة"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={onZoomIn}
              className="px-1.5 py-1 hover:bg-slate-700"
              title="تكبير الصورة"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onTogglePanMode}
              aria-pressed={panMode}
              className={`inline-flex items-center gap-1 px-2 py-1 border-r border-slate-700 ${panMode ? "bg-sky-600 text-white" : "text-slate-200 hover:bg-slate-700"}`}
              title="وضع تحريك الصورة (Pan)"
            >
              <Hand className="w-3.5 h-3.5" />
              <span>تحريك</span>
            </button>
          </div>

          {/* Image Filters */}
          <div className="flex items-center gap-1.5 rounded-lg bg-slate-800 border border-slate-700 px-2 py-1">
            <Sun className="w-3.5 h-3.5 text-amber-300" />
            <input
              aria-label="السطوع"
              type="range"
              min="60"
              max="170"
              value={brightness}
              onChange={(e) => onBrightnessChange(Number(e.target.value))}
              className="w-12 accent-amber-400"
            />
            <Contrast className="w-3.5 h-3.5 text-sky-300" />
            <input
              aria-label="التباين"
              type="range"
              min="60"
              max="190"
              value={contrast}
              onChange={(e) => onContrastChange(Number(e.target.value))}
              className="w-12 accent-sky-400"
            />
            <button
              type="button"
              onClick={onToggleInvertGray}
              className={`rounded px-1.5 py-0.5 ${invertGray ? "bg-amber-500 text-slate-950 font-bold" : "bg-slate-700"}`}
            >
              عكس
            </button>
            <button
              type="button"
              onClick={onResetView}
              className="rounded px-1.5 py-0.5 bg-slate-700 hover:bg-slate-600"
              title="إعادة ضبط العرض"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>

          {/* Layer Toggles */}
          <button
            type="button"
            onClick={onToggleTracing}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 border border-slate-700 px-2 py-1 hover:bg-slate-700"
          >
            {showTracing ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
            <span>الخطوط</span>
          </button>
          <button
            type="button"
            onClick={onToggleTeethAndSoft}
            className={`rounded-lg border border-slate-700 px-2 py-1 ${showTeethAndSoft ? "bg-slate-700 text-amber-300" : "bg-slate-800 text-slate-400"}`}
          >
            الأسنان والرخوة
          </button>
          <button
            type="button"
            onClick={onToggleLabels}
            className={`rounded-lg border border-slate-700 px-2 py-1 ${showLabels ? "bg-slate-700 text-sky-300" : "bg-slate-800 text-slate-400"}`}
          >
            التسميات
          </button>

          {/* S-N Superimposition Toggle */}
          {superCandidates.length > 0 && (
            <button
              type="button"
              data-testid="mini-ceph-superimpose-btn"
              aria-pressed={showSuperimpose}
              onClick={onToggleSuperimpose}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-semibold ${
                showSuperimpose
                  ? "border-cyan-400 bg-cyan-900 text-cyan-100"
                  : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
              }`}
              title="طبقة تراكب S–N لمقارنة التغيرات الهيكلية والسنية مع دراسة سابقة"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>طبقة S–N</span>
            </button>
          )}

          {/* Export & Print */}
          <button
            type="button"
            disabled={exportingPng || !canExportTrace}
            onClick={onExportTracedPng}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-700 hover:bg-teal-600 px-2.5 py-1 font-semibold text-white disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportingPng ? "جارٍ التصدير…" : "تصدير صورة"}</span>
          </button>
          <button
            type="button"
            data-testid="mini-ceph-print-btn"
            disabled={!canExportTrace}
            onClick={onOpenPrintModal}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-700 hover:bg-slate-600 px-2.5 py-1 font-semibold text-white disabled:opacity-40"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>طباعة</span>
          </button>
        </div>
      </div>

      {/* S-N Superimposition Reference Selector Bar */}
      {showSuperimpose && superCandidates.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs text-cyan-950">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold">طبقة تراكب S–N المرجعية (الخط السماوي المتقطع):</span>
            <select
              value={selectedSuper?.trace.id ?? ""}
              onChange={(e) => onSuperRefIdChange(e.target.value)}
              className="rounded border border-cyan-300 bg-white px-2 py-1 text-xs"
            >
              {superCandidates.map((c) => (
                <option key={c.trace.id} value={c.trace.id}>
                  {c.doc.title} · {c.trace.stage} · v{c.trace.version}
                </option>
              ))}
            </select>
          </div>
          {!alignedSuper && (
            <span className="text-amber-800 font-semibold">
              ضع نقطتي S و N على الصورة الحالية لتفعيل المحاذاة الدقيقة على خط قاعدة الجمجمة S–N.
            </span>
          )}
        </div>
      )}
    </>
  );
}
