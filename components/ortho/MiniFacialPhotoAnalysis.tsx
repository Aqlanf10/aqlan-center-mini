"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Contrast, Download, Eye, EyeOff, Redo2, RotateCcw, Search, Sun, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { PHOTO_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
import { renderPhotoAnalysisImage } from "@/lib/orthocore/canvasTracingRenderer";
import type { MeasurementAnalysis, MediaRecord } from "@/lib/orthocore/types";
import {
  compileMiniFacialTrace,
  facialViewToPhotoMode,
  MINI_FACIAL_VIEWS,
  type MiniFacialView,
  type VerifiedMiniFacialRaster,
} from "@/lib/mini-ortho-facial-trace";
import type { SavedMiniFacialDraft } from "@/lib/mini-ortho-facial-draft";

export type FacialPhoto = VerifiedMiniFacialRaster & { title: string };
type FacialChoice = "reference-start" | "reference-end" | string;
export type FacialInput = {
  documentId: number;
  stage: FacialPhoto["stage"];
  view: MiniFacialView;
  landmarks: Record<string, Point2D>;
  calibration: SavedMiniFacialDraft["calibration"];
};
type GuardRegistrar = (guard: () => boolean) => () => void;

const REASONS = {
  points: "معالم ناقصة",
  geometry: "راجع مواضع المعالم",
  calibration: "يلزم مرجع مقاس على الصورة",
} as const;

const STAGE_LABELS = {
  T0: "قبل العلاج",
  T1: "أثناء العلاج",
  T2: "بعد إزالة الجهاز",
  T3: "التثبيت",
} as const;

const VIEW_META: Record<MiniFacialView, { ar: string; group: "extraoral" | "intraoral"; shortAr: string }> = {
  extraoral_profile: { ar: "البروفايل الجانبي", shortAr: "البروفايل", group: "extraoral" },
  extraoral_smile: { ar: "تحليل الابتسامة", shortAr: "الابتسامة", group: "extraoral" },
  intraoral_frontal: { ar: "داخل فموي أمامي", shortAr: "أمامي فموي", group: "intraoral" },
  intraoral_right: { ar: "داخل فموي أيمن", shortAr: "يمين إطباقي", group: "intraoral" },
  intraoral_left: { ar: "داخل فموي أيسر", shortAr: "يسار إطباقي", group: "intraoral" },
  intraoral_upper: { ar: "إطباقي علوي", shortAr: "إطباقي علوي", group: "intraoral" },
  intraoral_lower: { ar: "إطباقي سفلي", shortAr: "إطباقي سفلي", group: "intraoral" },
};

const CALIBRATION_PRESETS = [
  { label: "القاطع #11 (~8.5 مم)", mm: "8.5", ref: "عرض القاطع المركزي العلوي #11" },
  { label: "الرحى #16 (~10 مم)", mm: "10", ref: "عرض الرحى الأولى العلوية #16" },
  { label: "القاطع #41 (~5.5 مم)", mm: "5.5", ref: "عرض القاطع المركزي السفلي #41" },
  { label: "مسطرة 10 مم", mm: "10", ref: "مرجع مسطرة 10 مم على الصورة" },
] as const;

function guideLinesForView(view: MiniFacialView): Array<{ a: string; b: string; color: string; dashed?: boolean }> {
  switch (view) {
    case "extraoral_profile":
      return [
        { a: "G", b: "Sn", color: "#38bdf8" },
        { a: "Sn", b: "PogS", color: "#38bdf8" },
        { a: "Col", b: "Sn", color: "#f59e0b" },
        { a: "Sn", b: "Ls", color: "#f59e0b" },
        { a: "Li", b: "BS", color: "#f472b6" },
        { a: "BS", b: "PogS", color: "#f472b6" },
        { a: "Pn", b: "PogS", color: "#22c55e", dashed: true },
      ];
    case "extraoral_smile":
      return [
        { a: "ChR", b: "ChL", color: "#38bdf8", dashed: true },
        { a: "DentR", b: "DentL", color: "#22c55e" },
        { a: "U1Edge", b: "CanineL", color: "#facc15" },
        { a: "U1Edge", b: "LipUpper", color: "#fb7185" },
        { a: "FaceMid", b: "DentMid", color: "#f59e0b" },
      ];
    case "intraoral_frontal":
      return [
        { a: "UCanR", b: "UCanL", color: "#38bdf8" },
        { a: "UMid", b: "LMid", color: "#f59e0b" },
        { a: "U1Edge", b: "L1Edge", color: "#fb7185" },
        { a: "Zen11", b: "Zen21", color: "#22c55e", dashed: true },
        { a: "W11R", b: "W11L", color: "#facc15" },
        { a: "W12R", b: "W12L", color: "#c084fc" },
      ];
    case "intraoral_right":
    case "intraoral_left":
      return [
        { a: "U6MB", b: "L6Groove", color: "#38bdf8" },
        { a: "U3Tip", b: "L34Embr", color: "#22c55e" },
        { a: "U1Axis", b: "U1Lab", color: "#f59e0b" },
        { a: "U1Lab", b: "L1Lab", color: "#fb7185" },
      ];
    case "intraoral_upper":
    case "intraoral_lower":
      return [
        { a: "IncMid", b: "PalMid", color: "#f59e0b", dashed: true },
        { a: "C3R", b: "C3L", color: "#38bdf8" },
        { a: "P4R", b: "P4L", color: "#c084fc" },
        { a: "M6R", b: "M6L", color: "#22c55e" },
      ];
  }
}

export function MiniFacialPhotoAnalysis({
  photos,
  drafts,
  canEdit,
  onSave,
  registerGuard,
}: {
  photos: readonly FacialPhoto[];
  drafts: readonly SavedMiniFacialDraft[];
  canEdit: boolean;
  onSave: (input: FacialInput) => Promise<void>;
  registerGuard: GuardRegistrar;
}) {
  const [activeView, setActiveView] = useState<MiniFacialView>(() => {
    const firstPreferred = photos.find((p) => p.view === "extraoral_profile" || p.view === "extraoral_smile");
    return firstPreferred?.view ?? photos[0]?.view ?? "extraoral_profile";
  });
  const [selectedByView, setSelectedByView] = useState<Partial<Record<MiniFacialView, number>>>({});
  const guard = useRef<(() => boolean) | null>(null);
  useEffect(() => registerGuard(() => guard.current?.() ?? true), [registerGuard]);

  const photo = useMemo(() => {
    const chosenId = selectedByView[activeView];
    if (chosenId !== undefined) {
      const found = photos.find((row) => row.documentId === chosenId);
      if (found) return found;
    }
    const matching = photos.find((row) => row.view === activeView);
    return matching ?? photos[0];
  }, [activeView, photos, selectedByView]);

  const register = useMemo<GuardRegistrar>(
    () => (check) => {
      guard.current = check;
      return () => {
        if (guard.current === check) guard.current = null;
      };
    },
    [],
  );

  const draftsByView = useMemo(() => {
    const counts = new Map<MiniFacialView, number>();
    for (const d of drafts) {
      counts.set(d.view, (counts.get(d.view) ?? 0) + 1);
    }
    return counts;
  }, [drafts]);

  const switchView = (nextView: MiniFacialView) => {
    if (nextView === activeView) return;
    if (guard.current?.() === false) return;
    setActiveView(nextView);
  };

  return (
    <section
      dir="rtl"
      aria-label="استوديو تحليل الصور خارج وداخل الفم"
      className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bold text-slate-900">استوديو تحليل الصور خارج وداخل الفم (7 مناظر)</h3>
          <p className="text-xs text-slate-600 mt-0.5">
            البروفايل والابتسامة وجميع المناظر داخل الفم (الأمامي، الأيمن، الأيسر، الإطباقي العلوي والسفلي) — مع سحب المعالم والمعايرة وتصدير صورة التحليل.
          </p>
        </div>
      </div>

      {/* Grouped Classic Mode Tabs */}
      <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold text-slate-500 px-1">خارج فموي:</span>
          {MINI_FACIAL_VIEWS.filter((v) => VIEW_META[v].group === "extraoral").map((v) => {
            const count = draftsByView.get(v) ?? 0;
            return (
              <button
                key={v}
                type="button"
                data-facial-view={v}
                aria-pressed={activeView === v}
                onClick={() => switchView(v)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  activeView === v
                    ? "bg-navy-900 text-white shadow-sm"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                {VIEW_META[v].shortAr}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
          <span className="text-[11px] font-bold text-slate-500 px-1 mr-2">داخل فموي:</span>
          {MINI_FACIAL_VIEWS.filter((v) => VIEW_META[v].group === "intraoral").map((v) => {
            const count = draftsByView.get(v) ?? 0;
            return (
              <button
                key={v}
                type="button"
                data-facial-view={v}
                aria-pressed={activeView === v}
                onClick={() => switchView(v)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  activeView === v
                    ? "bg-teal-700 text-white shadow-sm"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                {VIEW_META[v].shortAr}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>
      </div>

      {photo ? (
        <>
          <label className="block text-xs font-semibold text-slate-700">
            الصورة المسجلة لهذا التحليل ({VIEW_META[activeView].ar})
            <select
              className="mt-1 block w-full max-w-md rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
              value={photo.documentId}
              onChange={(e) => {
                if (guard.current?.() !== false) {
                  setSelectedByView((prev) => ({ ...prev, [activeView]: Number(e.target.value) }));
                }
              }}
            >
              {photos.map((row) => (
                <option key={row.documentId} value={row.documentId}>
                  {row.title} · {STAGE_LABELS[row.stage]} ({row.width}×{row.height})
                </option>
              ))}
            </select>
          </label>
          <FacialCanvas
            key={`${photo.documentId}:${photo.stage}:${activeView}:${photo.width}x${photo.height}`}
            photo={photo}
            activeView={activeView}
            drafts={drafts.filter(
              (d) =>
                d.documentId === photo.documentId &&
                d.stage === photo.stage &&
                d.view === activeView &&
                d.imageWidth === photo.width &&
                d.imageHeight === photo.height,
            )}
            canEdit={canEdit}
            onSave={onSave}
            register={register}
          />
        </>
      ) : (
        <p className="text-sm text-slate-600 rounded-lg border border-dashed border-slate-300 p-4">
          لا توجد صور فوتوغرافية مسجلة لهذه الحالة بعد. ارفع صور المريض (البروفايل، الابتسامة، الصور داخل الفم) من تبويب «الصور والأشعة» أولًا.
        </p>
      )}
    </section>
  );
}

function FacialCanvas({
  photo,
  activeView,
  drafts,
  canEdit,
  onSave,
  register,
}: {
  photo: FacialPhoto;
  activeView: MiniFacialView;
  drafts: readonly SavedMiniFacialDraft[];
  canEdit: boolean;
  onSave: (input: FacialInput) => Promise<void>;
  register: GuardRegistrar;
}) {
  const mode = facialViewToPhotoMode(activeView);
  const catalog = PHOTO_LANDMARKS_CATALOG[mode];
  const defaultPoint = catalog[0]?.key ?? "G";

  const [landmarks, setLandmarks] = useState<Record<string, Point2D>>(() => drafts[0]?.landmarks ?? {});
  const [past, setPast] = useState<Record<string, Point2D>[]>([]);
  const [future, setFuture] = useState<Record<string, Point2D>[]>([]);
  const [first, setFirst] = useState<Point2D | null>(() => drafts[0]?.calibration?.first ?? null);
  const [second, setSecond] = useState<Point2D | null>(() => drafts[0]?.calibration?.second ?? null);
  const [mm, setMm] = useState(() => String(drafts[0]?.calibration?.measuredMm ?? ""));
  const [reference, setReference] = useState(() => drafts[0]?.calibration?.reference ?? "");
  const [active, setActive] = useState<FacialChoice>(defaultPoint);
  const [image, setImage] = useState<"loading" | "ready" | "invalid">("loading");
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [loupePower, setLoupePower] = useState<2 | 3>(3);
  const [cursorLoupe, setCursorLoupe] = useState<{ vx: number; vy: number; nx: number; ny: number; stageW: number; stageH: number; pointerType: string } | null>(null);
  const [showGuides, setShowGuides] = useState(true);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [exportingPng, setExportingPng] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const locked = useRef(false);
  const canPlace = canEdit && !busy && image === "ready";

  useEffect(
    () =>
      register(() => !locked.current && (!dirty || window.confirm("لم تُحفظ التعديلات على هذه الصورة. هل تريد مغادرتها؟"))),
    [dirty, register],
  );
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [busy, dirty]);

  const clamp = (value: number) => Math.max(0, Math.min(1, value));

  function pointFromEvent(clientX: number, clientY: number): Point2D | null {
    const box = stageRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: clamp((clientX - box.left) / box.width),
      y: clamp((clientY - box.top) / box.height),
    };
  }

  function mark(point: Point2D) {
    if (!canPlace) return;
    if (active === "reference-start") {
      setFirst(point);
      setActive("reference-end");
    } else if (active === "reference-end") {
      setSecond(point);
      setActive(defaultPoint);
    } else {
      setPast((stack) => [...stack.slice(-39), landmarks]);
      setFuture([]);
      setLandmarks((prior) => ({ ...prior, [active]: point }));
      const idx = catalog.findIndex((item) => item.key === active);
      const next = catalog.slice(idx + 1).find((item) => !landmarks[item.key]);
      if (!landmarks[active] && next) setActive(next.key);
    }
    setDirty(true);
    setMessage("");
    setError("");
  }

  function updateLoupe(clientX: number, clientY: number, pointerType: string) {
    if (!loupeEnabled || !viewportRef.current || !stageRef.current) return;
    const vp = viewportRef.current.getBoundingClientRect();
    const st = stageRef.current.getBoundingClientRect();
    if (st.width <= 0 || st.height <= 0) return;
    setCursorLoupe({
      vx: clientX - vp.left,
      vy: clientY - vp.top,
      nx: clamp((clientX - st.left) / st.width),
      ny: clamp((clientY - st.top) / st.height),
      stageW: st.width,
      stageH: st.height,
      pointerType,
    });
  }

  function handleUndo() {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((s) => s.slice(0, -1));
    setFuture((s) => [landmarks, ...s.slice(0, 39)]);
    setLandmarks(prev);
    setDirty(true);
  }

  function handleRedo() {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((s) => s.slice(1));
    setPast((s) => [...s.slice(-39), landmarks]);
    setLandmarks(next);
    setDirty(true);
  }

  function place(event: PointerEvent<HTMLDivElement>) {
    if (!canPlace || event.button !== 0 || draggingKey) return;
    updateLoupe(event.clientX, event.clientY, event.pointerType);
    const pt = pointFromEvent(event.clientX, event.clientY);
    if (!pt) return;
    event.currentTarget.focus();
    mark(pt);
  }

  function onStagePointerMove(event: PointerEvent<HTMLDivElement>) {
    updateLoupe(event.clientX, event.clientY, event.pointerType);
    if (!draggingKey || !canPlace) return;
    const pt = pointFromEvent(event.clientX, event.clientY);
    if (!pt) return;
    if (draggingKey === "reference-start") setFirst(pt);
    else if (draggingKey === "reference-end") setSecond(pt);
    else setLandmarks((prior) => ({ ...prior, [draggingKey]: pt }));
    setDirty(true);
    setMessage("");
  }

  function onStagePointerUp() {
    if (draggingKey) setDraggingKey(null);
  }

  function nudge(event: KeyboardEvent<HTMLDivElement>) {
    if (!canPlace || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
    event.preventDefault();
    const p = active === "reference-start" ? first : active === "reference-end" ? second : landmarks[active];
    if (!p && event.key !== "Enter") return;
    if (!p) {
      mark({ x: 0.5, y: 0.5 });
      return;
    }
    if (event.key === "Enter") return;
    const step = event.shiftKey ? 5 : 1;
    const next = {
      x: clamp(p.x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0) / photo.width),
      y: clamp(p.y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0) / photo.height),
    };
    if (active === "reference-start") setFirst(next);
    else if (active === "reference-end") setSecond(next);
    else setLandmarks((prior) => ({ ...prior, [active]: next }));
    setDirty(true);
    setMessage("");
  }

  function reopenDraft(draft: SavedMiniFacialDraft | undefined) {
    if (dirty && !window.confirm("ستُستبدل التعديلات غير المحفوظة. هل تريد المتابعة؟")) return;
    setLandmarks(draft?.landmarks ?? {});
    setFirst(draft?.calibration?.first ?? null);
    setSecond(draft?.calibration?.second ?? null);
    setMm(String(draft?.calibration?.measuredMm ?? ""));
    setReference(draft?.calibration?.reference ?? "");
    setDirty(false);
    setMessage("");
    setError("");
  }

  const mmText = mm
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace("٫", ".");
  const hasReference = Boolean(first || second || mmText || reference.trim());
  const measuredMm = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(mmText) ? Number(mmText) : NaN;
  const calibration = useMemo(
    () =>
      first && second && measuredMm > 0 && Number.isFinite(measuredMm) && reference.trim()
        ? { first, second, measuredMm, reference: reference.trim() }
        : null,
    [first, second, measuredMm, reference],
  );

  const pxPerMm = useMemo(() => {
    if (!calibration) return null;
    const px = Math.hypot(
      (calibration.first.x - calibration.second.x) * photo.width,
      (calibration.first.y - calibration.second.y) * photo.height,
    );
    const ratio = px / calibration.measuredMm;
    return Number.isFinite(ratio) && ratio > 0 ? Math.round(ratio * 100) / 100 : null;
  }, [calibration, photo.height, photo.width]);

  const input: FacialInput = {
    documentId: photo.documentId,
    stage: photo.stage,
    view: activeView,
    landmarks,
    calibration,
  };
  const preview = hasReference && !calibration ? null : compileMiniFacialTrace(photo, photo, input);
  const latest = drafts[0];
  const metrics = dirty ? (preview?.ok ? preview.metrics : []) : latest?.metrics ?? (preview?.ok ? preview.metrics : []);

  async function save() {
    if (!canPlace || locked.current || !dirty || !preview?.ok) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await onSave(input);
      setDirty(false);
      setMessage(`حُفظت مسودة تحليل «${VIEW_META[activeView].ar}» وتحقق إعادة فتحها.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر حفظ مسودة الصورة.");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function exportAnalyzedPng() {
    if (exportingPng || Object.keys(landmarks).length === 0) return;
    setExportingPng(true);
    setError("");
    try {
      const mediaStub: MediaRecord = {
        id: `doc-${photo.documentId}`,
        stage: photo.stage,
        mediaKind: "photo",
        viewType: activeView,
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
        id: latest?.id ?? "live-photo",
        version: latest?.version ?? 1,
        stage: photo.stage,
        analysisType: "photo_analysis",
        analysisSystem: mode,
        photoViewMode: mode,
        templateName: VIEW_META[activeView].ar,
        normSource: "OrthoCore Photo Analysis",
        linkedMediaId: mediaStub.id,
        calibrationValid: Boolean(calibration),
        calibrationSource: calibration?.reference ?? "none",
        landmarks,
        metrics: metrics.map((m) => ({
          key: m.key,
          labelAr: m.labelAr,
          labelEn: m.labelEn,
          value: m.value,
          unit: m.unit === "deg" || m.unit === "%" ? m.unit : "mm",
          normRange: m.normRange ?? "",
          interpretation: m.interpretation ?? "",
          formulaDesc: "",
          requiresCalibration: m.unavailable === "calibration",
        })),
        examiner: "",
        createdAt: new Date().toISOString(),
      };
      const dataUrl = await renderPhotoAnalysisImage(mediaStub, mode, analysisStub, new Map());
      if (!dataUrl) throw new Error("تعذّر توليد صورة التحليل.");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `photo-analysis-${activeView}-doc-${photo.documentId}.jpg`;
      a.click();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تصدير صورة التحليل.");
    } finally {
      setExportingPng(false);
    }
  }

  const lines = guideLinesForView(activeView);
  const activeItem = catalog.find((item) => item.key === active);

  return (
    <div className="space-y-3">
      {/* Studio Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs text-slate-100">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-bold text-cyan-300">{VIEW_META[activeView].ar}</span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
            {Object.keys(landmarks).length}/{catalog.length} معلم
          </span>
          {pxPerMm && (
            <span className="rounded bg-emerald-900/80 border border-emerald-500/40 px-2 py-0.5 font-mono text-[11px] text-emerald-200" dir="ltr">
              {pxPerMm} px/mm
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLoupeEnabled((v) => !v)}
            aria-pressed={loupeEnabled}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-semibold ${loupeEnabled ? "bg-amber-500 text-slate-950" : "bg-slate-800 hover:bg-slate-700"}`}
            title="العدسة الموضعية للصورة"
          >
            <Search className="size-3.5" />
            <span>العدسة</span>
          </button>
          {loupeEnabled && (
            <button
              type="button"
              onClick={() => setLoupePower((p) => (p === 2 ? 3 : 2))}
              className="rounded bg-slate-800 px-1.5 py-1 font-mono text-amber-300 hover:bg-slate-700"
            >
              {loupePower}×
            </button>
          )}
          <div className="flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5">
            <Sun className="size-3 text-amber-300" />
            <input aria-label="سطوع الصورة" type="range" min="65" max="155" value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} className="w-10 accent-amber-400" />
            <Contrast className="size-3 text-sky-300" />
            <input aria-label="تباين الصورة" type="range" min="65" max="165" value={contrast} onChange={(e) => setContrast(Number(e.target.value))} className="w-10 accent-sky-400" />
          </div>
          {canPlace && (
            <>
              <button type="button" disabled={past.length === 0} onClick={handleUndo} className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-1 hover:bg-slate-700 disabled:opacity-40" title="تراجع">
                <Undo2 className="size-3.5" />
              </button>
              <button type="button" disabled={future.length === 0} onClick={handleRedo} className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-1 hover:bg-slate-700 disabled:opacity-40" title="إعادة">
                <Redo2 className="size-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.25) * 100) / 100))}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 hover:bg-slate-700"
            title="تصغير"
          >
            <ZoomOut className="size-3.5" />
          </button>
          <span className="font-mono text-[11px] w-10 text-center">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 hover:bg-slate-700"
            title="تكبير"
          >
            <ZoomIn className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowGuides((s) => !s)}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 hover:bg-slate-700"
          >
            {showGuides ? <Eye className="size-3.5 text-cyan-300" /> : <EyeOff className="size-3.5 text-slate-400" />}
            <span>الخطوط</span>
          </button>
          {canPlace && active !== "reference-start" && active !== "reference-end" && landmarks[active] && (
            <button
              type="button"
              onClick={() => {
                setLandmarks((prev) => {
                  const next = { ...prev };
                  delete next[active];
                  return next;
                });
                setDirty(true);
              }}
              className="inline-flex items-center gap-1 rounded bg-rose-900/70 px-2 py-1 text-rose-100 hover:bg-rose-800"
            >
              <Trash2 className="size-3.5" /> حذف النقطة
            </button>
          )}
          <button
            type="button"
            disabled={exportingPng || Object.keys(landmarks).length === 0}
            onClick={() => void exportAnalyzedPng()}
            className="inline-flex items-center gap-1 rounded bg-cyan-700 px-2.5 py-1 font-semibold text-white hover:bg-cyan-600 disabled:opacity-40"
          >
            <Download className="size-3.5" />
            <span>{exportingPng ? "جارٍ التصدير…" : "تصدير صورة التحليل"}</span>
          </button>
        </div>
      </div>

      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)_minmax(14rem,1fr)]">
        {/* Landmarks & Calibration Panel */}
        <fieldset disabled={!canPlace} className="space-y-3 text-sm">
          <legend className="font-semibold text-slate-900">
            معالم {VIEW_META[activeView].shortAr} ({Object.keys(landmarks).length}/{catalog.length})
          </legend>
          {activeItem && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 text-xs text-sky-950">
              <p className="font-bold">{activeItem.key} — {activeItem.ar}</p>
              <p className="text-[11px] text-sky-800 mt-0.5">{activeItem.hintAr}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-1">
            {catalog.map((item) => (
              <button
                key={item.key}
                type="button"
                className="rounded-md border px-2 py-1 text-xs font-medium aria-pressed:bg-slate-900 aria-pressed:text-white"
                aria-pressed={active === item.key}
                aria-label={item.ar}
                title={`${item.ar} — ${item.hintAr}`}
                onClick={() => setActive(item.key)}
              >
                {item.key}
                {landmarks[item.key] ? " ✓" : ""}
              </button>
            ))}
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs">
            <p className="font-semibold text-slate-800">المعايرة بالمليمتر (اختيارية للزوايا، لازمة للأطوال)</p>
            <div className="flex flex-wrap gap-1">
              {CALIBRATION_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setMm(preset.mm);
                    setReference(preset.ref);
                    setActive("reference-start");
                    setDirty(true);
                  }}
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {(["reference-start", "reference-end"] as const).map((step, i) => (
                <button
                  type="button"
                  key={step}
                  className="rounded border bg-white px-2 py-1 aria-pressed:bg-emerald-700 aria-pressed:text-white"
                  aria-pressed={active === step}
                  onClick={() => setActive(step)}
                >
                  {i === 0 ? "1. بداية المرجع" : "2. نهاية المرجع"}
                </button>
              ))}
              {hasReference && (
                <button
                  type="button"
                  className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-rose-800"
                  onClick={() => {
                    setFirst(null);
                    setSecond(null);
                    setMm("");
                    setReference("");
                    setActive(defaultPoint);
                    setDirty(true);
                    setMessage("");
                  }}
                >
                  إزالة
                </button>
              )}
            </div>
            <label className="block">
              المسافة المعلومة (مم)
              <input
                className="mt-0.5 block w-full rounded border border-slate-300 bg-white px-2 py-1"
                inputMode="decimal"
                dir="ltr"
                value={mm}
                onChange={(e) => {
                  setMm(e.target.value);
                  setDirty(true);
                  setMessage("");
                }}
              />
            </label>
            <label className="block">
              وصف المرجع على الصورة
              <input
                className="mt-0.5 block w-full rounded border border-slate-300 bg-white px-2 py-1"
                maxLength={120}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  setDirty(true);
                  setMessage("");
                }}
              />
            </label>
          </div>
        </fieldset>

        {/* Interactive Image Stage */}
        <div className="min-w-0">
          {canEdit && (
            <p className="mb-1 text-xs text-slate-600">
              انقر لوضع المعلم أو اسحب أي نقطة لتحريكها مباشرة. الأسهم تضبط الموقع بدقة (ومع Shift بمقدار 5 بكسل).
            </p>
          )}
          <div
            ref={viewportRef}
            onPointerLeave={() => { if (!draggingKey) setCursorLoupe(null); }}
            className="relative overflow-auto rounded-xl border border-slate-800 bg-slate-950"
          >
            <div
              ref={stageRef}
              dir="ltr"
              data-testid="mini-facial-raster"
              aria-label={`صورة تحليل ${VIEW_META[activeView].ar}`}
              tabIndex={canPlace ? 0 : undefined}
              onPointerDown={place}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerCancel={onStagePointerUp}
              onKeyDown={nudge}
              className="relative select-none focus-visible:outline origin-top-left"
              style={{
                width: `${zoom * 100}%`,
                aspectRatio: `${photo.width} / ${photo.height}`,
                touchAction: "none",
                cursor: draggingKey ? "grabbing" : canPlace ? "crosshair" : "default",
              }}
            >
              <img
                src={`/api/documents/${photo.documentId}`}
                alt={photo.title}
                draggable={false}
                className="pointer-events-none absolute inset-0 size-full"
                style={{ filter: `brightness(${brightness}%) contrast(${contrast}%)` }}
                onError={() => setImage("invalid")}
                onLoad={(e) =>
                  setImage(
                    e.currentTarget.naturalWidth === photo.width && e.currentTarget.naturalHeight === photo.height
                      ? "ready"
                      : "invalid",
                  )
                }
              />
              <svg className="absolute inset-0 size-full" viewBox={`0 0 ${photo.width} ${photo.height}`} aria-hidden="true">
                {showGuides &&
                  lines.map(({ a: aKey, b: bKey, color, dashed }) => {
                    const a = landmarks[aKey];
                    const b = landmarks[bKey];
                    return a && b ? (
                      <line
                        key={`${aKey}-${bKey}`}
                        x1={a.x * photo.width}
                        y1={a.y * photo.height}
                        x2={b.x * photo.width}
                        y2={b.y * photo.height}
                        stroke={color}
                        strokeWidth="2.2"
                        strokeDasharray={dashed ? "6 4" : undefined}
                        vectorEffect="non-scaling-stroke"
                        className="pointer-events-none"
                      />
                    ) : null;
                  })}
                {/* Classic Extended View Guides: Smile Arc & FaceMid */}
                {showGuides && activeView === "extraoral_smile" && (
                  <g className="pointer-events-none">
                    {landmarks.FaceMid && (
                      <line
                        x1={landmarks.FaceMid.x * photo.width}
                        y1={photo.height * 0.14}
                        x2={landmarks.FaceMid.x * photo.width}
                        y2={photo.height * 0.86}
                        stroke="#f59e0b"
                        strokeWidth="1.8"
                        strokeDasharray="5 4"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {landmarks.ChR && landmarks.U1Edge && landmarks.ChL && (
                      <path
                        d={`M ${landmarks.ChR.x * photo.width} ${landmarks.ChR.y * photo.height} Q ${landmarks.U1Edge.x * photo.width} ${landmarks.U1Edge.y * photo.height + photo.height * 0.03} ${landmarks.ChL.x * photo.width} ${landmarks.ChL.y * photo.height}`}
                        fill="none"
                        stroke="#facc15"
                        strokeWidth="2.2"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </g>
                )}
                {/* Classic Extended Midlines: Intraoral Frontal */}
                {showGuides && activeView === "intraoral_frontal" && (
                  <g className="pointer-events-none">
                    {landmarks.UMid && (
                      <line
                        x1={landmarks.UMid.x * photo.width}
                        y1={photo.height * 0.14}
                        x2={landmarks.UMid.x * photo.width}
                        y2={photo.height * 0.86}
                        stroke="#f59e0b"
                        strokeWidth="1.8"
                        strokeDasharray="5 4"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {landmarks.LMid && (
                      <line
                        x1={landmarks.LMid.x * photo.width}
                        y1={photo.height * 0.45}
                        x2={landmarks.LMid.x * photo.width}
                        y2={photo.height * 0.86}
                        stroke="#22c55e"
                        strokeWidth="1.8"
                        strokeDasharray="4 4"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </g>
                )}
                {/* Classic Occlusal Reference Line: Intraoral Buccal Right/Left */}
                {showGuides && (activeView === "intraoral_right" || activeView === "intraoral_left") && landmarks.U6MB && (landmarks.U3Tip || landmarks.U1Lab) && (
                  <line
                    x1={landmarks.U6MB.x * photo.width}
                    y1={landmarks.U6MB.y * photo.height}
                    x2={(landmarks.U3Tip ?? landmarks.U1Lab)!.x * photo.width}
                    y2={(landmarks.U3Tip ?? landmarks.U1Lab)!.y * photo.height}
                    stroke="#38bdf8"
                    strokeWidth="2"
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                    className="pointer-events-none"
                  />
                )}
                {/* Classic Full Dental Arch Form Polyline: Intraoral Upper/Lower Occlusal */}
                {showGuides && (activeView === "intraoral_upper" || activeView === "intraoral_lower") && (() => {
                  const archPts = [landmarks.M6R, landmarks.P4R, landmarks.C3R, landmarks.IncEdge, landmarks.C3L, landmarks.P4L, landmarks.M6L]
                    .filter((pt): pt is Point2D => Boolean(pt));
                  if (archPts.length < 4) return null;
                  return (
                    <polyline
                      points={archPts.map((pt) => `${pt.x * photo.width},${pt.y * photo.height}`).join(" ")}
                      fill="none"
                      stroke="#facc15"
                      strokeWidth="2.2"
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                      className="pointer-events-none"
                    />
                  );
                })()}
                {first && second && (
                  <line
                    x1={first.x * photo.width}
                    y1={first.y * photo.height}
                    x2={second.x * photo.width}
                    y2={second.y * photo.height}
                    stroke="#4ade80"
                    strokeWidth="2.4"
                    vectorEffect="non-scaling-stroke"
                    className="pointer-events-none"
                  />
                )}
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
                        fill={active === key ? "#38bdf8" : "#fb923c"}
                        stroke="#0f172a"
                        strokeWidth={Math.max(1, r * 0.35)}
                        style={{ cursor: canPlace ? "grab" : "default" }}
                        onPointerDown={(e) => {
                          if (!canPlace) return;
                          e.stopPropagation();
                          setActive(key);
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
                  data-testid="mini-facial-loupe"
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
          {image === "invalid" && (
            <p role="alert" className="mt-2 text-sm text-rose-800">
              تعذّر عرض الصورة بأبعادها المسجلة. القياس والحفظ متوقفان.
            </p>
          )}
        </div>

        {/* Metrics & Clinical Interpretation Panel */}
        <div className="space-y-2.5 text-sm">
          <p className="font-semibold text-slate-900">
            {dirty ? "معاينة القياسات قبل الحفظ" : latest ? `آخر مسودة محفوظة (v${latest.version})` : "القياسات والنتائج"}
          </p>
          {metrics.length > 0 ? (
            <dl className="space-y-1.5 text-xs">
              {metrics.map((m) => (
                <div key={m.key} data-metric={m.key} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <div className="flex items-start justify-between gap-2">
                    <dt className="font-semibold text-slate-800">{m.labelAr}</dt>
                    <dd className="font-bold text-slate-950 whitespace-nowrap" dir="ltr">
                      {m.value === null ? (
                        <span className="text-[11px] font-normal text-amber-800">{REASONS[m.unavailable ?? "points"]}</span>
                      ) : (
                        <>
                          <bdi>{m.value}</bdi> {m.unit === "deg" ? "°" : m.unit}
                        </>
                      )}
                    </dd>
                  </div>
                  {(m.normRange || m.interpretation) && (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                      {m.normRange && <span dir="ltr">Norm: {m.normRange}</span>}
                      {m.interpretation && m.value !== null && (
                        <span className="rounded bg-white px-1.5 py-0.5 font-medium text-teal-800 border border-teal-200">
                          {m.interpretation}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs text-slate-600 rounded-lg border border-dashed border-slate-200 p-3">
              {hasReference && !calibration
                ? "حدد نقطتي المرجع وأدخل المسافة والوصف، أو أزل المعايرة."
                : "حدد المعالم على الصورة لإظهار القياسات والتفسير السريري الفوري."}
            </p>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => void save()}
              disabled={!canPlace || !dirty || !preview?.ok}
              className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? "جارٍ التحقق من الحفظ…" : `حفظ مسودة ${VIEW_META[activeView].shortAr}`}
            </button>
          )}
          {message && <p role="status" className="text-xs font-medium text-emerald-800">{message}</p>}
          {error && <p role="alert" className="text-xs font-medium text-rose-800">{error}</p>}
        </div>
      </div>

      {drafts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs border-t border-slate-200 pt-2.5" aria-label="مسودات تحليل الصور السابقة">
          <button
            type="button"
            disabled={!canEdit || busy}
            onClick={() => reopenDraft(undefined)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-50"
          >
            <RotateCcw className="size-3" /> بدء رسم جديد
          </button>
          {drafts.map((d) => (
            <button
              key={d.id}
              type="button"
              disabled={busy}
              onClick={() => reopenDraft(d)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 hover:bg-slate-100"
            >
              فتح مسودة {d.version} ({d.createdAt.slice(0, 10)})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
