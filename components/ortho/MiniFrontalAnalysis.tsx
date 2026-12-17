"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Contrast, Download, Redo2, RotateCcw, Search, Sun, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { PHOTO_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
import { renderPhotoAnalysisImage, type FrontalOverlayVariant } from "@/lib/orthocore/canvasTracingRenderer";
import type { MeasurementAnalysis, MediaRecord } from "@/lib/orthocore/types";
import { compileMiniFrontalTrace, type VerifiedMiniFrontalRaster } from "@/lib/mini-ortho-frontal-trace";
import type { SavedMiniFrontalDraft } from "@/lib/mini-ortho-frontal-draft";

export type FrontalPhoto = VerifiedMiniFrontalRaster & { title: string };
type FrontalChoice = "reference-start" | "reference-end" | string;
export type FrontalInput = {
  documentId: number; stage: FrontalPhoto["stage"]; view: FrontalPhoto["view"];
  landmarks: Record<string, Point2D>; calibration: SavedMiniFrontalDraft["calibration"];
};
type GuardRegistrar = (guard: () => boolean) => () => void;
const points = PHOTO_LANDMARKS_CATALOG.frontal;
const reasons = { points: "معالم ناقصة", geometry: "راجع مواضع المعالم", calibration: "يلزم مرجع مقاس على الصورة" };
const labs = { T0: "قبل العلاج", T1: "أثناء العلاج", T2: "بعد إزالة الجهاز", T3: "التثبيت" };

export function MiniFrontalAnalysis({ photos, drafts, canEdit, onSave, registerGuard }: {
  photos: readonly FrontalPhoto[]; drafts: readonly SavedMiniFrontalDraft[];
  canEdit: boolean; onSave: (input: FrontalInput) => Promise<void>; registerGuard: GuardRegistrar;
}) {
  const [selected, select] = useState<number | null>(null);
  const guard = useRef<(() => boolean) | null>(null);
  useEffect(() => registerGuard(() => guard.current?.() ?? true), [registerGuard]);
  const photo = photos.find(row => row.documentId === selected) ?? photos[0];
  const register = useMemo<GuardRegistrar>(() => check => {
    guard.current = check;
    return () => { if (guard.current === check) guard.current = null; };
  }, []);
  return <section dir="rtl" aria-label="تحليل صورة الوجه الأمامية" className="min-w-0 space-y-3 rounded-2xl border bg-white p-3 sm:p-4">
    <h3 className="font-bold">تحليل صورة الوجه الأمامية</h3>
    <p className="text-sm text-slate-600">حدد المعالم يدويًا. النتائج مسودة قياسات وليست تشخيصًا أو اعتمادًا.</p>
    {photo ? <>
      <label className="block text-sm">الصورة الأمامية المسجلة
        <select className="mt-1 block max-w-full rounded border p-2" value={photo.documentId}
          onChange={e => { if (guard.current?.() !== false) select(Number(e.target.value)); }}>
          {photos.map(row => <option key={row.documentId} value={row.documentId}>{row.title} · {labs[row.stage]}</option>)}
        </select>
      </label>
      <FrontalCanvas key={`${photo.documentId}:${photo.stage}:${photo.width}x${photo.height}`}
        photo={photo} drafts={drafts.filter(d => d.documentId === photo.documentId && d.stage === photo.stage &&
          d.imageWidth === photo.width && d.imageHeight === photo.height)} canEdit={canEdit} onSave={onSave} register={register} />
    </> : <p className="text-sm text-slate-600">لا توجد صورة أمامية مسجلة لهذه الحالة. أضفها من ملفات التقويم واختر منظر الوجه الأمامي.</p>}
  </section>;
}

function FrontalCanvas({ photo, drafts, canEdit, onSave, register }: {
  photo: FrontalPhoto; drafts: readonly SavedMiniFrontalDraft[];
  canEdit: boolean; onSave: (input: FrontalInput) => Promise<void>; register: GuardRegistrar;
}) {
  const [landmarks, setLandmarks] = useState<Record<string, Point2D>>(() => drafts[0]?.landmarks ?? {});
  const [past, setPast] = useState<Record<string, Point2D>[]>([]);
  const [future, setFuture] = useState<Record<string, Point2D>[]>([]);
  const [first, setFirst] = useState<Point2D | null>(() => drafts[0]?.calibration?.first ?? null);
  const [second, setSecond] = useState<Point2D | null>(() => drafts[0]?.calibration?.second ?? null);
  const [mm, setMm] = useState(() => String(drafts[0]?.calibration?.measuredMm ?? ""));
  const [reference, setReference] = useState(() => drafts[0]?.calibration?.reference ?? "");
  const [active, setActive] = useState<FrontalChoice>("Tr");
  const [image, setImage] = useState<"loading" | "ready" | "invalid">("loading");
  const [overlayMode, setOverlayMode] = useState<"all" | "fifths" | "thirds" | "off">("all");
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [loupePower, setLoupePower] = useState<2 | 3 | 4>(3);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [cursorLoupe, setCursorLoupe] = useState<{
    nx: number; ny: number; vx: number; vy: number; stageW: number; stageH: number; pointerType: string;
  } | null>(null);
  const [exportingPng, setExportingPng] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<Record<string, Point2D> | null>(null);
  const canPlace = canEdit && !busy && image === "ready";
  useEffect(() => register(() => !locked.current && (!dirty ||
    window.confirm("لم تُحفظ التعديلات على هذه الصورة. هل تريد مغادرتها؟"))), [dirty, register]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [busy, dirty]);

  const commitLandmarks = useCallback((next: Record<string, Point2D>, snapshot: Record<string, Point2D>) => {
    setPast((s) => [...s.slice(-39), snapshot]);
    setFuture([]);
    setLandmarks(next);
    setDirty(true);
    setMessage("");
    setError("");
  }, []);

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((s) => s.slice(0, -1));
    setFuture((s) => [landmarks, ...s.slice(0, 39)]);
    setLandmarks(prev);
    setDirty(true);
    setMessage("");
  }, [past, landmarks]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((s) => s.slice(1));
    setPast((s) => [...s.slice(-39), landmarks]);
    setLandmarks(next);
    setDirty(true);
    setMessage("");
  }, [future, landmarks]);

  function mark(point: Point2D) {
    if (!canPlace) return;
    if (active === "reference-start") { setFirst(point); setActive("reference-end"); setDirty(true); setMessage(""); setError(""); }
    else if (active === "reference-end") { setSecond(point); setActive("Tr"); setDirty(true); setMessage(""); setError(""); }
    else commitLandmarks({ ...landmarks, [active]: point }, landmarks);
  }
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const updateLoupe = (clientX: number, clientY: number, pointerType: string) => {
    if (!loupeEnabled || !stageRef.current || !viewportRef.current) return;
    const sBox = stageRef.current.getBoundingClientRect();
    const vBox = viewportRef.current.getBoundingClientRect();
    if (sBox.width <= 0 || sBox.height <= 0) return;
    const nx = clamp((clientX - sBox.left) / sBox.width);
    const ny = clamp((clientY - sBox.top) / sBox.height);
    setCursorLoupe({ nx, ny, vx: clientX - vBox.left, vy: clientY - vBox.top, stageW: sBox.width, stageH: sBox.height, pointerType });
  };
  function place(event: PointerEvent<HTMLDivElement>) {
    if (!canPlace || event.button !== 0 || draggingKey) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    event.currentTarget.focus();
    updateLoupe(event.clientX, event.clientY, event.pointerType);
    mark({ x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) });
  }
  function onStageMove(event: PointerEvent<HTMLDivElement>) {
    if (image === "ready") updateLoupe(event.clientX, event.clientY, event.pointerType);
    if (!draggingKey || !canPlace) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const pt = { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
    setLandmarks((prev) => ({ ...prev, [draggingKey]: pt }));
    setDirty(true);
    setMessage("");
  }
  function onStageUp() {
    if (draggingKey) {
      if (dragOriginRef.current) {
        setPast((s) => [...s.slice(-39), dragOriginRef.current!]);
        setFuture([]);
        dragOriginRef.current = null;
      }
      setDraggingKey(null);
    }
  }
  function nudge(event: KeyboardEvent<HTMLDivElement>) {
    if (!canPlace || !["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Enter"].includes(event.key)) return;
    event.preventDefault();
    const p = active === "reference-start" ? first : active === "reference-end" ? second : landmarks[active];
    if (!p && event.key !== "Enter") return;
    if (!p) { mark({ x: .5, y: .5 }); return; }
    if (event.key === "Enter") return;
    const step = event.shiftKey ? 5 : 1;
    const next = {
      x: clamp(p.x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0) / photo.width),
      y: clamp(p.y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0) / photo.height),
    };
    if (active === "reference-start") { setFirst(next); setDirty(true); setMessage(""); }
    else if (active === "reference-end") { setSecond(next); setDirty(true); setMessage(""); }
    else mark(next);
  }
  const mmText = mm.trim().replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0)).replace("٫", ".");
  const hasReference = Boolean(first || second || mmText || reference.trim());
  const measuredMm = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(mmText) ? Number(mmText) : NaN;
  const calibration = first && second && measuredMm > 0 && Number.isFinite(measuredMm) && reference.trim()
    ? { first, second, measuredMm, reference: reference.trim() } : null;
  const input: FrontalInput = { documentId: photo.documentId, stage: photo.stage, view: photo.view, landmarks, calibration };
  const preview = hasReference && !calibration ? null : compileMiniFrontalTrace(photo, photo, input);
  const latest = drafts[0];
  const metrics = dirty ? preview?.ok ? preview.metrics : [] : latest?.metrics ?? [];

  function reopenDraft(draft: SavedMiniFrontalDraft | undefined) {
    if (dirty && !window.confirm("لم تُحفظ التعديلات على هذه الصورة. هل تريد استبدالها؟")) return;
    setLandmarks(draft?.landmarks ?? {});
    setFirst(draft?.calibration?.first ?? null);
    setSecond(draft?.calibration?.second ?? null);
    setMm(String(draft?.calibration?.measuredMm ?? ""));
    setReference(draft?.calibration?.reference ?? "");
    setDirty(false);
    setMessage("");
    setError("");
  }

  async function save() {
    if (!canPlace || locked.current || !dirty || !preview?.ok) return;
    locked.current = true; setBusy(true); setError(""); setMessage("");
    try { await onSave(input); setDirty(false); setMessage("حُفظت المسودة وتحقق فتحها على هذه الصورة."); }
    catch (err) { setError(err instanceof Error ? err.message : "تعذّر حفظ مسودة الصورة."); }
    finally { locked.current = false; setBusy(false); }
  }

  async function exportTracedPng() {
    if (exportingPng || Object.keys(landmarks).length === 0) return;
    setExportingPng(true);
    setError("");
    try {
      const pxPerMm =
        calibration
          ? Math.hypot((calibration.second.x - calibration.first.x) * photo.width, (calibration.second.y - calibration.first.y) * photo.height) /
            calibration.measuredMm
          : null;
      const mediaStub: MediaRecord = {
        id: `doc-${photo.documentId}`,
        stage: photo.stage,
        mediaKind: "photo",
        viewType: "extraoral_frontal",
        title: photo.title,
        captureDate: "",
        uploadDate: "",
        source: "clinic",
        notes: "",
        originalUrl: `/api/documents/${photo.documentId}`,
        calibration: calibration
          ? { isCalibrated: true, pixelsPerMm: pxPerMm, source: calibration.reference, unit: "mm", knownMm: calibration.measuredMm, p1: calibration.first, p2: calibration.second }
          : { isCalibrated: false, pixelsPerMm: null, source: "none", unit: "mm" },
        editorState: {
          rotationDeg: 0,
          tiltDeg: 0,
          brightness,
          contrast,
          anonymizeBar: { enabled: false, yPct: 28, hPct: 11 },
          annotations: [],
        },
      };
      const analysisStub: MeasurementAnalysis = {
        id: latest?.id ?? "live-frontal",
        version: drafts.length || 1,
        stage: photo.stage,
        analysisType: "photo_analysis",
        analysisSystem: "frontal",
        photoViewMode: "frontal",
        templateName: "تحليل الوجه الأمامي",
        normSource: "Arnett / Sarver Facial Proportions",
        linkedMediaId: mediaStub.id,
        calibrationValid: Boolean(calibration),
        calibrationSource: calibration?.reference ?? "none",
        landmarks,
        metrics: metrics.map((m) => ({
          key: m.key,
          labelAr: m.labelAr,
          labelEn: m.labelAr,
          value: m.value,
          unit: m.unit === "deg" || m.unit === "%" ? m.unit : "mm",
          normRange: "",
          interpretation: "",
          formulaDesc: "",
          requiresCalibration: m.unavailable === "calibration",
        })),
        examiner: "",
        createdAt: new Date().toISOString(),
      };
      const variant: FrontalOverlayVariant =
        overlayMode === "fifths" ? "fifths" : overlayMode === "thirds" ? "thirds" : "overview";
      const dataUrl = await renderPhotoAnalysisImage(mediaStub, "frontal", analysisStub, new Map(), { frontalVariant: variant });
      if (!dataUrl) throw new Error("تعذّر توليد صورة التحليل الأمامي.");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `frontal-analysis-doc-${photo.documentId}.jpg`;
      a.click();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تصدير صورة التحليل.");
    } finally {
      setExportingPng(false);
    }
  }
  return <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)_minmax(12rem,1fr)]">
    <fieldset disabled={!canPlace} className="space-y-3 text-sm">
      <legend className="font-semibold">المعالم</legend>
      <div className="flex flex-wrap gap-1">
        {points.map(item => <button key={item.key} type="button" className="rounded border px-2 py-1 aria-pressed:bg-slate-900 aria-pressed:text-white"
          aria-pressed={active === item.key} aria-label={item.ar} title={item.hintAr} onClick={() => setActive(item.key)}>
          {item.key}{landmarks[item.key] ? " ✓" : ""}
        </button>)}
      </div>
      <div className="space-y-2 rounded border p-2">
        <p>المعايرة اختيارية. المليمترات لا تظهر دون مسافة معلومة على الصورة نفسها.</p>
        <div className="flex flex-wrap gap-1">
          {(["reference-start","reference-end"] as const).map((step, i) => <button type="button" key={step}
            className="rounded border p-1 aria-pressed:bg-slate-900 aria-pressed:text-white" aria-pressed={active === step}
            onClick={() => setActive(step)}>{i === 0 ? "بداية المرجع" : "نهاية المرجع"}</button>)}
          {hasReference && <button type="button" className="rounded border p-1" onClick={() => {
            setFirst(null); setSecond(null); setMm(""); setReference(""); setActive("Tr"); setDirty(true); setMessage("");
          }}>إزالة المعايرة</button>}
        </div>
        <label className="block">المسافة المعلومة (مم)<input className="block w-full rounded border p-1" inputMode="decimal" dir="ltr"
          value={mm} onChange={e => { setMm(e.target.value); setDirty(true); setMessage(""); }} /></label>
        <label className="block">وصف المرجع على الصورة<input className="block w-full rounded border p-1" maxLength={120}
          value={reference} onChange={e => { setReference(e.target.value); setDirty(true); setMessage(""); }} /></label>
      </div>
    </fieldset>
    <div className="min-w-0 space-y-2">
      {/* Frontal Studio Toolbar: Loupe, Zoom, Brightness/Contrast, Undo/Redo, Overlays, Export */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl bg-slate-900 px-2.5 py-2 text-xs text-white">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center overflow-hidden rounded-lg border border-slate-700 bg-slate-800">
            <button
              type="button"
              onClick={() => setLoupeEnabled((v) => !v)}
              aria-pressed={loupeEnabled}
              className={`inline-flex items-center gap-1 px-2 py-1 font-semibold ${loupeEnabled ? "bg-amber-500 text-slate-950" : "text-slate-300 hover:bg-slate-700"}`}
              title="العدسة الموضعية لتكبير موضع المؤشر"
            >
              <Search className="size-3.5" />
              <span>العدسة</span>
            </button>
            {loupeEnabled &&
              ([2, 3, 4] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setLoupePower(p)}
                  className={`px-1.5 py-1 font-mono ${loupePower === p ? "bg-slate-700 text-amber-300 font-bold" : "text-slate-300 hover:bg-slate-700"}`}
                >
                  {p}×
                </button>
              ))}
          </div>

          <div className="flex items-center overflow-hidden rounded-lg border border-slate-700 bg-slate-800">
            <button type="button" onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))} className="px-1.5 py-1 hover:bg-slate-700" title="تصغير">
              <ZoomOut className="size-3.5" />
            </button>
            <span className="px-1.5 font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))} className="px-1.5 py-1 hover:bg-slate-700" title="تكبير">
              <ZoomIn className="size-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1">
            <Sun className="size-3 text-amber-300" />
            <input aria-label="سطوع الصورة الأمامية" type="range" min="60" max="160" value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} className="w-11 accent-amber-400" />
            <Contrast className="size-3 text-sky-300" />
            <input aria-label="تباين الصورة الأمامية" type="range" min="60" max="180" value={contrast} onChange={(e) => setContrast(Number(e.target.value))} className="w-11 accent-sky-400" />
            <button type="button" onClick={() => { setZoom(1); setBrightness(100); setContrast(100); }} className="rounded px-1 py-0.5 hover:bg-slate-700" title="إعادة ضبط العرض">
              <RotateCcw className="size-3" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {canEdit && (
            <>
              <button type="button" disabled={!canPlace || past.length === 0} onClick={handleUndo} className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 hover:bg-slate-700 disabled:opacity-40" title="تراجع">
                <Undo2 className="size-3.5" />
              </button>
              <button type="button" disabled={!canPlace || future.length === 0} onClick={handleRedo} className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 hover:bg-slate-700 disabled:opacity-40" title="إعادة">
                <Redo2 className="size-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            disabled={exportingPng || Object.keys(landmarks).length === 0}
            onClick={() => void exportTracedPng()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2 py-1 font-semibold text-white hover:bg-emerald-600 disabled:opacity-40"
          >
            <Download className="size-3.5" />
            <span>{exportingPng ? "تصدير…" : "تصدير PNG"}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
        {canEdit && <p className="text-slate-600">اختر معلمًا ثم اضغط أو اسحب النقطة مباشرة. بلوحة المفاتيح: Enter يضع نقطة أولية والأسهم تحرّكها.</p>}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="طبقات تخطيط الوجه الأمامي">
          {(
            [
              ["all", "الأخماس والأثلاث"],
              ["fifths", "الأخماس الأفقية"],
              ["thirds", "الأثلاث العمودية"],
              ["off", "إخفاء الخطوط"],
            ] as const
          ).map(([modeId, label]) => (
            <button
              key={modeId}
              type="button"
              aria-pressed={overlayMode === modeId}
              onClick={() => setOverlayMode(modeId)}
              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                overlayMode === modeId ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={viewportRef}
        onPointerLeave={() => { if (!draggingKey) setCursorLoupe(null); }}
        className="relative overflow-auto rounded-xl border border-slate-800 bg-slate-950"
      >
      <div ref={stageRef} dir="ltr" data-testid="mini-frontal-raster" aria-label="صورة تحديد معالم الوجه"
        tabIndex={canPlace ? 0 : undefined} onPointerDown={place} onPointerMove={onStageMove} onPointerUp={onStageUp} onPointerCancel={onStageUp} onKeyDown={nudge}
        className="relative select-none rounded bg-slate-900 focus-visible:outline origin-top-left"
        style={{ width: `${zoom * 100}%`, aspectRatio: `${photo.width} / ${photo.height}`, touchAction: "none", cursor: draggingKey ? "grabbing" : canPlace ? "crosshair" : "default" }}>
        {/* Exact natural raster is checked before input; optimizing could rescale it. */}
        <img src={`/api/documents/${photo.documentId}`} alt={photo.title} draggable={false} className="pointer-events-none absolute inset-0 size-full rounded"
          style={{ filter: `brightness(${brightness}%) contrast(${contrast}%)` }}
          onError={() => setImage("invalid")} onLoad={e => setImage(e.currentTarget.naturalWidth === photo.width &&
            e.currentTarget.naturalHeight === photo.height ? "ready" : "invalid")} />
        <svg className="absolute inset-0 size-full" viewBox={`0 0 ${photo.width} ${photo.height}`} aria-hidden="true">
          {/* Classic Rule of Fifths & Vertical Facial Thirds Overlays */}
          {(overlayMode === "all" || overlayMode === "thirds") && (() => {
            const leftX = photo.width * 0.08;
            const rightX = photo.width * 0.92;
            const pts = [landmarks.Tr, landmarks.G, landmarks.Sn, landmarks.MeS].filter((pt): pt is Point2D => Boolean(pt));
            return (
              <g>
                {pts.map((pt, idx) => (
                  <line key={`third-${idx}`} x1={leftX} y1={pt.y * photo.height} x2={rightX} y2={pt.y * photo.height}
                    stroke="#facc15" strokeWidth="1.8" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
                ))}
                {landmarks.Sn && landmarks.MeS && (
                  <line
                    x1={photo.width * 0.14}
                    y1={(landmarks.Sn.y + (landmarks.MeS.y - landmarks.Sn.y) * 0.333) * photo.height}
                    x2={photo.width * 0.86}
                    y2={(landmarks.Sn.y + (landmarks.MeS.y - landmarks.Sn.y) * 0.333) * photo.height}
                    stroke="#38bdf8" strokeWidth="1.4" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            );
          })()}
          {(overlayMode === "all" || overlayMode === "fifths") && (() => {
            const topY = photo.height * 0.08;
            const botY = photo.height * 0.92;
            const lines: React.ReactNode[] = [];
            if (landmarks.AlR && landmarks.AlL) {
              const minX = Math.min(landmarks.AlR.x, landmarks.AlL.x) * photo.width;
              const maxX = Math.max(landmarks.AlR.x, landmarks.AlL.x) * photo.width;
              const w = Math.max(4, maxX - minX);
              for (const [idx, vx] of [minX - w * 2, minX - w, minX, maxX, maxX + w, maxX + w * 2].entries()) {
                if (vx > 4 && vx < photo.width - 4) {
                  lines.push(<line key={`fifth-${idx}`} x1={vx} y1={topY} x2={vx} y2={botY}
                    stroke="#facc15" strokeWidth="1.6" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />);
                }
              }
            }
            if (landmarks.PuR && landmarks.PuL) {
              const midX = ((landmarks.PuR.x + landmarks.PuL.x) / 2) * photo.width;
              lines.push(
                <line key="pu-line" x1={landmarks.PuR.x * photo.width} y1={landmarks.PuR.y * photo.height}
                  x2={landmarks.PuL.x * photo.width} y2={landmarks.PuL.y * photo.height}
                  stroke="#22c55e" strokeWidth="2" vectorEffect="non-scaling-stroke" />,
                <line key="mid-line" x1={midX} y1={topY} x2={midX} y2={botY}
                  stroke="#f97316" strokeWidth="1.8" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />,
              );
            }
            if (landmarks.ChR && landmarks.ChL) {
              lines.push(
                <line key="ch-line" x1={landmarks.ChR.x * photo.width} y1={landmarks.ChR.y * photo.height}
                  x2={landmarks.ChL.x * photo.width} y2={landmarks.ChL.y * photo.height}
                  stroke="#f472b6" strokeWidth="2" vectorEffect="non-scaling-stroke" />,
              );
            }
            return <g>{lines}</g>;
          })()}
          {Object.entries(landmarks).map(([key, p]) => {
            const r = Math.max(3, photo.width / 155);
            const cx = p.x * photo.width;
            const cy = p.y * photo.height;
            return (
              <g key={key}>
                <circle
                  data-landmark={key}
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={active === key ? "#67e8f9" : "#fb923c"}
                  stroke="#111827"
                  strokeWidth={Math.max(1, r * 0.35)}
                  style={{ cursor: canPlace ? "grab" : "default" }}
                  onPointerDown={(ev) => {
                    if (!canPlace) return;
                    ev.stopPropagation();
                    setActive(key);
                    dragOriginRef.current = landmarks;
                    setDraggingKey(key);
                  }}
                />
                <text
                  x={cx + r * 1.4}
                  y={cy + r * 0.4}
                  fill="#f8fafc"
                  stroke="#020617"
                  strokeWidth={Math.max(0.8, r * 0.4)}
                  paintOrder="stroke"
                  fontSize={Math.max(10, photo.width / 55)}
                  fontWeight="bold"
                  className="pointer-events-none select-none"
                >
                  {key}
                </text>
              </g>
            );
          })}
          {first && second && <line x1={first.x * photo.width} y1={first.y * photo.height} x2={second.x * photo.width}
            y2={second.y * photo.height} stroke="#4ade80" strokeWidth="2" vectorEffect="non-scaling-stroke" className="pointer-events-none" />}
        </svg>
      </div>
      {loupeEnabled && cursorLoupe && image === "ready" && (() => {
        const loupeSize = 156;
        const half = loupeSize / 2;
        const lensW = cursorLoupe.stageW * loupePower;
        const lensH = cursorLoupe.stageH * loupePower;
        const isTouch = cursorLoupe.pointerType === "touch";
        const vpW = viewportRef.current?.clientWidth ?? 500;
        const vpH = viewportRef.current?.clientHeight ?? 400;
        const left = Math.max(4, Math.min(vpW - loupeSize - 4, cursorLoupe.vx - half));
        const top = Math.max(4, Math.min(vpH - loupeSize - 4, isTouch ? cursorLoupe.vy - half - 68 : cursorLoupe.vy - half));
        return (
          <div
            data-testid="mini-frontal-loupe"
            dir="ltr"
            className="pointer-events-none absolute z-30 rounded-full overflow-hidden border-2 border-amber-400 shadow-2xl bg-black"
            style={{ width: `${loupeSize}px`, height: `${loupeSize}px`, left: `${left}px`, top: `${top}px` }}
          >
            <div
              className="absolute"
              style={{
                width: `${lensW}px`,
                height: `${lensH}px`,
                left: `${half - cursorLoupe.nx * lensW}px`,
                top: `${half - cursorLoupe.ny * lensH}px`,
              }}
            >
              <img
                src={`/api/documents/${photo.documentId}`}
                alt=""
                draggable={false}
                className="size-full block"
                style={{ filter: `brightness(${brightness}%) contrast(${contrast}%)` }}
              />
            </div>
            <div className="absolute inset-0 flex items-center justify-center"><div className="w-full h-px bg-amber-400/75" /></div>
            <div className="absolute inset-0 flex items-center justify-center"><div className="h-full w-px bg-amber-400/75" /></div>
            <div className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
              {draggingKey ?? active} · {loupePower}×
            </div>
          </div>
        );
      })()}
      </div>
      {image === "invalid" && <p role="alert" className="mt-2 text-sm text-rose-800">تعذّر عرض الصورة بأبعادها المسجلة. القياس والحفظ متوقفان.</p>}
    </div>
    <div className="space-y-2 text-sm">
      <p className="font-semibold">{dirty ? "معاينة قبل الحفظ" : latest ? "آخر مسودة محفوظة لهذه الصورة" : "القياسات"}</p>
      {preview?.ok && !metrics.some(m => m.value !== null) &&
        <p className="text-xs text-slate-600">مسودة غير مكتملة. أكمل المعالم المطلوبة لإظهار القياسات.</p>}
      {metrics.length > 0 ? <dl className="space-y-1">{metrics.map(m => <div key={m.key} data-metric={m.key}>
        <dt>{m.labelAr}</dt><dd className="font-medium">{m.value === null ? reasons[m.unavailable ?? "geometry"] : <><bdi>{m.value}</bdi> {m.unit}</>}</dd>
      </div>)}</dl> : <p className="text-slate-600">{hasReference && !calibration ? "حدد نقطتي المرجع وأدخل المسافة والوصف، أو أزل المعايرة." : "حدد المعالم المطلوبة ليظهر القياس."}</p>}
      {canEdit && <button type="button" onClick={() => void save()} disabled={!canPlace || !dirty || !preview?.ok}
        className="rounded bg-slate-900 px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? "جارٍ التحقق من الحفظ…" : "حفظ مسودة صورة الوجه"}</button>}
      {message && <p role="status">{message}</p>}{error && <p role="alert" className="text-rose-800">{error}</p>}
      {drafts.length > 0 && <div className="flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs" aria-label="مسودات الصورة الأمامية السابقة">
        <button type="button" disabled={!canEdit || busy} onClick={() => reopenDraft(undefined)}
          className="rounded border px-2 py-1">بدء رسم جديد</button>
        {drafts.map((d, idx) => <button key={d.id} type="button" disabled={busy} onClick={() => reopenDraft(d)}
          className="rounded border px-2 py-1">فتح مسودة {drafts.length - idx}</button>)}
      </div>}
    </div>
  </div>;
}
