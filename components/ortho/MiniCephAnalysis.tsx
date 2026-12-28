"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CephSystemId, Point2D } from "@/lib/orthocore/orthoMath";
import { compileMiniCephTrace } from "@/lib/mini-ortho-ceph-trace";
import { CEPH_LEAVE_WARNING, CEPH_SCHOOL_CITATIONS, CEPH_STAGE_AR } from "./mini-ceph/constants";
import { alignLandmarksOnSN, exportMiniCephTracedImage } from "./mini-ceph/geometry";
import { CephActionBar } from "./mini-ceph/CephActionBar";
import { CephLandmarksCatalog } from "./mini-ceph/CephLandmarksCatalog";
import { CephMetricsPanel } from "./mini-ceph/CephMetricsPanel";
import { CephPrintModal } from "./mini-ceph/CephPrintModal";
import { CephSavedAndApprovalBar } from "./mini-ceph/CephSavedAndApprovalBar";
import { CephStageCompareTable } from "./mini-ceph/CephStageCompareTable";
import { CephToolbar } from "./mini-ceph/CephToolbar";
import { CephViewport } from "./mini-ceph/CephViewport";
import { useCephLandmarkHistory } from "./mini-ceph/useCephLandmarkHistory";
import type {
  LoupeState,
  MiniCephAnalysisProps,
  MiniCephDocument,
  MiniCephInput,
  MiniCephSavedTrace,
  SuperCandidate,
} from "./mini-ceph/types";

export type { MiniCephDocument, MiniCephInput, MiniCephSavedTrace };

export function MiniCephAnalysis({
  documents,
  traces,
  canDraw,
  onSave,
  onReview,
  registerGuard,
}: MiniCephAnalysisProps) {
  const [choice, setChoice] = useState<number | null>(null);
  // A verified archive link must never fall through to the first radiograph in the case.
  const [archiveTarget] = useState(() => {
    const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    if (!params.has("cephDoc") || params.get("orthoTab") !== "analysis") return null;
    return {
      caseId: Number(params.get("orthoCaseId")),
      id: Number(params.get("cephDoc")),
      stage: params.get("cephStage"),
    };
  });
  const target = archiveTarget && archiveTarget.caseId === documents[0]?.caseId ? archiveTarget : null;
  const active =
    choice !== null
      ? documents.find((d) => d.documentId === choice)
      : target
        ? documents.find((d) => d.documentId === target.id && d.stage === target.stage)
        : documents[0];
  const guard = useRef<() => boolean>(() => true);
  useEffect(() => registerGuard(() => guard.current()), [registerGuard]);

  const stageTraces = useMemo(() => {
    const byStage = new Map<string, SuperCandidate>();
    for (const trace of traces) {
      if (byStage.has(trace.stage)) continue;
      const doc = documents.find((d) => d.documentId === trace.documentId && d.stage === trace.stage);
      if (doc) byStage.set(trace.stage, { trace, doc });
    }
    return Array.from(byStage.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [traces, documents]);

  if (!active && target) {
    return (
      <p role="status">
        لم تعد أشعة هذه الدراسة متاحة في المرحلة المرتبطة بها. تبقى الدراسة في الأرشيف للقراءة والطباعة.
      </p>
    );
  }
  if (!active) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
        لا توجد أشعة سيفالومترية جانبية صالحة لهذه الحالة. ارفع صورة أشعة جانبية (Lateral Ceph) وحدد المرحلة من تبويب «الصور والأشعة».
      </div>
    );
  }

  const saved = traces.filter((trace) => trace.documentId === active.documentId && trace.stage === active.stage);
  return (
    <section
      className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs"
      dir="rtl"
      aria-label="مساحة رسم السيفالو"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h3 className="text-sm font-bold text-slate-900">استوديو التحليل السيفالومتري الرقمي الموحّد</h3>
          <p className="text-xs text-slate-600">
            عدسة تكبير موضعية (ماوس ولمس)، معايرة مسطرة، سحب وتعديل المعالم، تراجع وإعادة، طبقة تراكب S–N، حفظ وطباعة مرتبطة بالصورة والمرحلة.
          </p>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700 min-w-0 max-w-full">
          <span>صورة الأشعة والمرحلة:</span>
          <select
            aria-label="صورة السيفالو"
            value={active.documentId}
            onChange={(e) => {
              if (guard.current()) setChoice(Number(e.target.value));
            }}
            className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
          >
            {documents.map((d) => (
              <option key={d.documentId} value={d.documentId}>
                {d.title} ({CEPH_STAGE_AR[d.stage]} · {d.width}×{d.height})
              </option>
            ))}
          </select>
        </label>
      </div>

      <TracePanel
        key={`${active.documentId}:${active.stage}:${active.width}x${active.height}`}
        doc={active}
        allDocuments={documents}
        saved={saved}
        allTraces={traces}
        canDraw={canDraw}
        onSave={onSave}
        onReview={onReview}
        guard={guard}
      />

      <CephStageCompareTable stageTraces={stageTraces} />
    </section>
  );
}

function TracePanel({
  doc,
  allDocuments,
  saved,
  allTraces,
  canDraw,
  onSave,
  onReview,
  guard,
}: {
  doc: MiniCephDocument;
  allDocuments: MiniCephDocument[];
  saved: MiniCephSavedTrace[];
  allTraces: MiniCephSavedTrace[];
  canDraw: boolean;
  onSave: (input: MiniCephInput) => Promise<void>;
  onReview?: (trace: MiniCephSavedTrace, review: "first" | "second") => Promise<void>;
  guard: React.MutableRefObject<() => boolean>;
}) {
  const latest = saved[0];
  const [system, setSystem] = useState<CephSystemId>(latest?.system ?? "all");
  const [tool, setTool] = useState<string>("S");
  const [first, setFirst] = useState<Point2D | null>(latest?.calibration?.first ?? null);
  const [second, setSecond] = useState<Point2D | null>(latest?.calibration?.second ?? null);
  const [mm, setMm] = useState(latest?.calibration ? String(latest.calibration.mm) : "30");

  // Studio viewport controls (Zoom, Pan, Local Loupe, Filters, Layers)
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panMode, setPanMode] = useState(false);
  const [brightness, setBrightness] = useState(104);
  const [contrast, setContrast] = useState(110);
  const [invertGray, setInvertGray] = useState(false);
  const [showTracing, setShowTracing] = useState(true);
  const [showTeethAndSoft, setShowTeethAndSoft] = useState(true);
  const [showLabels, setShowLabels] = useState(true);

  // Floating Local Magnifier Loupe (tracks mouse & touch over radiograph)
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [loupePower, setLoupePower] = useState<2 | 3 | 4>(3);
  const [loupeSize, setLoupeSize] = useState<140 | 184 | 240 | 300>(184);

  const [cursorLoupe, setCursorLoupe] = useState<LoupeState | null>(null);

  // S-N Registered Superimposition Layer
  const [showSuperimpose, setShowSuperimpose] = useState(false);
  const [superRefId, setSuperRefId] = useState<string>("");

  const [loaded, setLoaded] = useState<"loading" | "ok" | "bad">("loading");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [openedId, setOpenedId] = useState<string | null>(latest?.id ?? null);
  const inFlight = useRef(false);

  const canAct = canDraw && loaded === "ok" && !saving;
  const markDirty = useCallback(() => setDirty(true), []);

  const {
    landmarks,
    reviewedLandmarks,
    suggestedKeys,
    pastLength,
    futureLength,
    handleUndo,
    handleRedo,
    placeAt,
    handleDragLandmark,
    handleDragCommit,
    handleKey,
    removePoint,
    handleSuggestGeometricLandmarks,
    confirmSuggestedLandmark,
    discardUnreviewedSuggestions,
    resetLandmarks,
  } = useCephLandmarkHistory({
    initialLandmarks: latest?.landmarks ?? {},
    docWidth: doc.width,
    docHeight: doc.height,
    canAct,
    tool,
    setTool,
    setFirst,
    setSecond,
    onDirty: markDirty,
    onNotice: setNotice,
    onError: setError,
  });

  const calibration = useMemo(() => {
    const distance = Number(mm);
    return first && second && Number.isFinite(distance) && distance > 0 ? { first, second, mm: distance } : null;
  }, [first, second, mm]);

  const computed = useMemo(
    () =>
      compileMiniCephTrace(
        { patientId: doc.patientId, caseId: doc.caseId },
        doc,
        { documentId: doc.documentId, stage: doc.stage, system, landmarks: reviewedLandmarks, calibration },
      ),
    [doc, system, reviewedLandmarks, calibration],
  );

  // Candidate reference studies for S-N superimposition (preferring another stage, then another version)
  const superCandidates = useMemo(() => {
    return allTraces
      .filter((t) => t.id !== openedId && t.landmarks.S && t.landmarks.N)
      .map((t) => {
        const refDoc = allDocuments.find((d) => d.documentId === t.documentId && d.stage === t.stage);
        return refDoc ? { trace: t, doc: refDoc } : null;
      })
      .filter((item): item is SuperCandidate => item !== null);
  }, [allTraces, allDocuments, openedId]);

  const selectedSuper = useMemo(() => {
    if (!showSuperimpose || superCandidates.length === 0) return null;
    if (superRefId) {
      const exact = superCandidates.find((c) => c.trace.id === superRefId);
      if (exact) return exact;
    }
    const diffStage = superCandidates.find((c) => c.trace.stage !== doc.stage);
    return diffStage ?? superCandidates[0];
  }, [showSuperimpose, superCandidates, superRefId, doc.stage]);

  const alignedSuper = useMemo(() => {
    if (!selectedSuper) return null;
    return alignLandmarksOnSN(
      selectedSuper.trace.landmarks,
      selectedSuper.doc.width,
      selectedSuper.doc.height,
      landmarks,
      doc.width,
      doc.height,
    );
  }, [selectedSuper, landmarks, doc.width, doc.height]);

  useEffect(() => {
    guard.current = () => !saving && (!dirty || window.confirm(CEPH_LEAVE_WARNING));
  }, [dirty, saving, guard]);

  useEffect(() => {
    if (!dirty && !saving) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, saving]);

  const openSaved = (trace: MiniCephSavedTrace) => {
    if (dirty && !window.confirm(CEPH_LEAVE_WARNING)) return;
    setSystem(trace.system);
    resetLandmarks(trace.landmarks);
    setFirst(trace.calibration?.first ?? null);
    setSecond(trace.calibration?.second ?? null);
    setMm(trace.calibration ? String(trace.calibration.mm) : "30");
    setOpenedId(trace.id);
    setDirty(false);
    setNotice(`فُتحت المسودة المحفوظة v${trace.version}.`);
    setError("");
  };

  const startFresh = () => {
    if (dirty && !window.confirm(CEPH_LEAVE_WARNING)) return;
    resetLandmarks({});
    setFirst(null);
    setSecond(null);
    setOpenedId(null);
    setDirty(false);
    setNotice("");
    setError("");
  };

  const save = async () => {
    if (suggestedKeys.size > 0) {
      setError("يمنع حفظ المسودة قبل مراجعة جميع النقاط المقترحة هندسيًا أو حذف غير المراجَع منها.");
      return;
    }
    if (!canAct || !dirty || !computed.ok || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await onSave({ documentId: doc.documentId, stage: doc.stage, system, landmarks: reviewedLandmarks, calibration });
      setOpenedId(null);
      setDirty(false);
      setNotice("حُفظت مسودة الرسم والقياسات في هذه الحالة.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر حفظ مسودة السيفالو.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const handleReviewTrace = onReview
    ? async (trace: MiniCephSavedTrace) => {
        if (
          inFlight.current ||
          !window.confirm(
            trace.approvedBy
              ? "تسجيل مراجعة ثانية اختيارية لهذا الرسم؟"
              : "أقر بأنني راجعت معايرة ومعالم هذه النسخة وأعتمدها سريريًا؟",
          )
        ) {
          return;
        }
        inFlight.current = true;
        setSaving(true);
        setError("");
        try {
          await onReview(trace, trace.approvedBy ? "second" : "first");
          setNotice("تم تسجيل الاعتماد.");
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "تعذّر الاعتماد.");
        } finally {
          inFlight.current = false;
          setSaving(false);
        }
      }
    : undefined;

  const canExportTrace = computed.ok && Object.keys(reviewedLandmarks).length > 0;
  const schoolRef = CEPH_SCHOOL_CITATIONS[system] ?? CEPH_SCHOOL_CITATIONS.all;

  const handleExportTracedPng = async () => {
    if (exportingPng || !canExportTrace) return;
    setExportingPng(true);
    try {
      await exportMiniCephTracedImage({
        doc,
        system,
        schoolCitation: schoolRef.citation,
        openedId,
        calibration,
        brightness,
        contrast,
        reviewedLandmarks,
        computed,
      });
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <div className="space-y-3">
      <CephToolbar
        system={system}
        onSystemChange={(next) => { setSystem(next); setDirty(true); }}
        mm={mm}
        onMmChange={(next) => { setMm(next); setDirty(true); }}
        canAct={canAct}
        tool={tool}
        onSelectCalPoint={(pointTool) => { setPanMode(false); setTool(pointTool); }}
        first={first}
        second={second}
        onClearCalibration={() => { setFirst(null); setSecond(null); setDirty(true); }}
        computed={computed}
        loupeEnabled={loupeEnabled}
        onToggleLoupe={() => {
          setCursorLoupe(null);
          setLoupeEnabled((v) => !v);
        }}
        loupePower={loupePower}
        onLoupePowerChange={setLoupePower}
        loupeSize={loupeSize}
        onCycleLoupeSize={() => setLoupeSize((s) => (s === 140 ? 184 : s === 184 ? 240 : s === 240 ? 300 : 140))}
        zoom={zoom}
        onZoomOut={() => setZoom((z) => Number(Math.max(0.5, z - 0.25).toFixed(2)))}
        onZoomIn={() => setZoom((z) => Number(Math.min(4, z + 0.25).toFixed(2)))}
        panMode={panMode}
        onTogglePanMode={() => setPanMode((v) => !v)}
        brightness={brightness}
        onBrightnessChange={setBrightness}
        contrast={contrast}
        onContrastChange={setContrast}
        invertGray={invertGray}
        onToggleInvertGray={() => setInvertGray((v) => !v)}
        onResetView={() => { setZoom(1); setPan({ x: 0, y: 0 }); setBrightness(104); setContrast(110); setInvertGray(false); }}
        showTracing={showTracing}
        onToggleTracing={() => setShowTracing((v) => !v)}
        showTeethAndSoft={showTeethAndSoft}
        onToggleTeethAndSoft={() => setShowTeethAndSoft((v) => !v)}
        showLabels={showLabels}
        onToggleLabels={() => setShowLabels((v) => !v)}
        superCandidates={superCandidates}
        showSuperimpose={showSuperimpose}
        onToggleSuperimpose={() => setShowSuperimpose((v) => !v)}
        selectedSuper={selectedSuper}
        onSuperRefIdChange={setSuperRefId}
        alignedSuper={alignedSuper}
        exportingPng={exportingPng}
        canExportTrace={canExportTrace}
        onExportTracedPng={() => void handleExportTracedPng()}
        onOpenPrintModal={() => setShowPrintModal(true)}
      />

      <CephActionBar
        doc={doc}
        canDraw={canDraw}
        canAct={canAct}
        saving={saving}
        dirty={dirty}
        loaded={loaded}
        tool={tool}
        landmarks={landmarks}
        suggestedKeys={suggestedKeys}
        pastLength={pastLength}
        futureLength={futureLength}
        computed={computed}
        notice={notice}
        error={error}
        onConfirmSuggested={confirmSuggestedLandmark}
        onDiscardSuggested={discardUnreviewedSuggestions}
        onSuggestGeometric={handleSuggestGeometricLandmarks}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onRemovePoint={removePoint}
        onSave={() => void save()}
      />

      {/* 3-Column Classic Radiology Layout */}
      <div className="grid min-w-0 gap-3 lg:grid-cols-[14rem_minmax(0,1fr)_18rem]">
        <CephLandmarksCatalog
          tool={tool}
          landmarks={landmarks}
          suggestedKeys={suggestedKeys}
          onSelectLandmark={(key) => { setPanMode(false); setTool(key); }}
        />

        <CephViewport
          doc={doc}
          landmarks={landmarks}
          suggestedKeys={suggestedKeys}
          tool={tool}
          first={first}
          second={second}
          canAct={canAct}
          loaded={loaded}
          zoom={zoom}
          pan={pan}
          panMode={panMode}
          brightness={brightness}
          contrast={contrast}
          invertGray={invertGray}
          showTracing={showTracing}
          showTeethAndSoft={showTeethAndSoft}
          showLabels={showLabels}
          showSuperimpose={showSuperimpose}
          alignedSuper={alignedSuper}
          loupeEnabled={loupeEnabled}
          loupePower={loupePower}
          loupeSize={loupeSize}
          cursorLoupe={cursorLoupe}
          onCursorLoupeChange={setCursorLoupe}
          onPanChange={setPan}
          onLoadedChange={setLoaded}
          onSelectTool={setTool}
          onPlaceAt={placeAt}
          onDragLandmark={handleDragLandmark}
          onDragCommit={handleDragCommit}
          onKeyDown={handleKey}
        />

        <CephMetricsPanel calibration={calibration} computed={computed} schoolRef={schoolRef} />
      </div>

      <CephSavedAndApprovalBar
        saved={saved}
        canDraw={canDraw}
        canAct={canAct}
        saving={saving}
        dirty={dirty}
        openedId={openedId}
        computed={computed}
        suggestedCount={suggestedKeys.size}
        onStartFresh={startFresh}
        onOpenSaved={openSaved}
        onReviewTrace={handleReviewTrace}
      />

      {showPrintModal && (
        <CephPrintModal
          doc={doc}
          system={system}
          calibration={calibration}
          computed={computed}
          brightness={brightness}
          contrast={contrast}
          invertGray={invertGray}
          reviewedLandmarks={reviewedLandmarks}
          showSuperimpose={showSuperimpose}
          alignedSuper={alignedSuper}
          showTracing={showTracing}
          showTeethAndSoft={showTeethAndSoft}
          showLabels={showLabels}
          first={first}
          second={second}
          tool={tool}
          suggestedKeys={suggestedKeys}
          canAct={canAct}
          panMode={panMode}
          onClose={() => setShowPrintModal(false)}
        />
      )}
    </div>
  );
}
