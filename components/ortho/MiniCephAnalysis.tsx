"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Contrast,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Hand,
  Layers,
  Printer,
  Redo2,
  RotateCcw,
  Ruler,
  Save,
  Search,
  Sparkles,
  Sun,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  CEPH_LANDMARKS_CATALOG,
  CEPH_NORM_BANDS,
  type CephSystemId,
  type Point2D,
} from "@/lib/orthocore/orthoMath";
import { renderCephalometricTracingImage } from "@/lib/orthocore/canvasTracingRenderer";
import { editMiniCephLandmark, nudgeMiniCephLandmark, MINI_CEPH_EDIT_LIMIT } from "@/lib/mini-ceph-landmark-edit";
import { suggestMiniCephLandmarks } from "@/lib/mini-ceph-landmark-suggest";
import { compileMiniCephTrace, type VerifiedMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";

const schools: Record<CephSystemId, string> = {
  all: "التحليل الشامل",
  steiner: "شتاينر (Steiner)",
  tweed: "تويد (Tweed)",
  downs: "داونز (Downs)",
  mcnamara: "ماكنمارا (McNamara)",
  ricketts: "ريكيتس (Ricketts)",
  jarabak: "جاراباك (Jarabak)",
  kim: "كيم (Kim ODI/APDI)",
};

const schoolCitations: Record<CephSystemId, { titleAr: string; citation: string }> = {
  all: { titleAr: "التحليل السيفالومتري الشامل", citation: "Steiner (1953), Tweed (1954), Downs (1948), McNamara (1984), Ricketts (1961), Jarabak (1972), Kim (1974)." },
  steiner: { titleAr: "مرجع شتاينر", citation: "Steiner CC. Cephalometrics for you and me. Am J Orthod. 1953;39(10):729–755." },
  tweed: { titleAr: "مرجع تويد", citation: "Tweed CH. The Frankfort-Mandibular Incisor Angle (FMIA) in orthodontic diagnosis. Angle Orthod. 1954;24:121–169." },
  downs: { titleAr: "مرجع داونز", citation: "Downs WB. Variations in facial relationships: their significance in treatment and prognosis. Am J Orthod. 1948;34:812–840." },
  mcnamara: { titleAr: "مرجع ماكنمارا", citation: "McNamara JA Jr. A method of cephalometric evaluation. Am J Orthod. 1984;86(6):449–469." },
  ricketts: { titleAr: "مرجع ريكيتس", citation: "Ricketts RM. Cephalometric analysis and synthesis. Angle Orthod. 1961;31(3):141–156." },
  jarabak: { titleAr: "مرجع جاراباك", citation: "Jarabak JR, Fizzell JA. Technique and Treatment with Light-Wire Edgewise Appliances. Mosby; 1972." },
  kim: { titleAr: "مرجع كيم", citation: "Kim YH. Overbite depth indicator with particular reference to anterior open-bite. Am J Orthod. 1974;65(6):586–611." },
};
const groups = {
  cranial: "قاعدة الجمجمة",
  skeletal: "الهيكل الفكي",
  dental: "الأسنان والإطباق",
  soft: "الأنسجة الرخوة",
};

const STAGE_AR: Record<VerifiedMiniCephRaster["stage"], string> = {
  T0: "T0 · قبل العلاج",
  T1: "T1 · أثناء العلاج",
  T2: "T2 · بعد إزالة الجهاز",
  T3: "T3 · التثبيت",
};

type Calibration = { first: Point2D; second: Point2D; mm: number };
export type MiniCephInput = {
  documentId: number;
  stage: VerifiedMiniCephRaster["stage"];
  system: CephSystemId;
  landmarks: Record<string, Point2D>;
  calibration: Calibration | null;
};
export type MiniCephDocument = VerifiedMiniCephRaster & { title: string };
export type MiniCephSavedTrace = MiniCephInput & { id: string; version: number; approvedBy?: string; secondaryApprovedBy?: string };

type Props = {
  documents: MiniCephDocument[];
  traces: MiniCephSavedTrace[];
  canDraw: boolean;
  onSave: (input: MiniCephInput) => Promise<void>;
  onReview?: (trace: MiniCephSavedTrace, review: "first" | "second") => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
};

type LoupeState = {
  vx: number;
  vy: number;
  nx: number;
  ny: number;
  stageW: number;
  stageH: number;
  pointerType: string;
};

function toothPolygonPoints(apex: Point2D, tip: Point2D, w: number, h: number): string {
  const ax = apex.x * w;
  const ay = apex.y * h;
  const tx = tip.x * w;
  const ty = tip.y * h;
  const dx = tx - ax;
  const dy = ty - ay;
  const len = Math.hypot(dx, dy);
  if (len < 6) return "";
  const nx = (-dy / len) * (w * 0.014);
  const ny = (dx / len) * (w * 0.014);
  const midX = ax + dx * 0.62;
  const midY = ay + dy * 0.62;
  const crownX = ax + dx * 0.85;
  const crownY = ay + dy * 0.85;
  return [
    `${ax},${ay}`,
    `${midX + nx * 0.6},${midY + ny * 0.6}`,
    `${crownX + nx},${crownY + ny}`,
    `${tx},${ty}`,
    `${crownX - nx},${crownY - ny}`,
    `${midX - nx * 0.6},${midY - ny * 0.6}`,
  ].join(" ");
}

/**
 * Registers reference landmarks onto the active radiograph in aspect-corrected pixel space
 * anchored on Sella (S) and oriented along the S-N cranial base vector.
 * Works accurately even across two non-square radiographs with different pixel dimensions.
 */
function alignLandmarksOnSN(
  refLandmarks: Record<string, Point2D>,
  refW: number,
  refH: number,
  curLandmarks: Record<string, Point2D>,
  curW: number,
  curH: number,
): Record<string, Point2D> | null {
  const rS = refLandmarks.S;
  const rN = refLandmarks.N;
  const cS = curLandmarks.S;
  const cN = curLandmarks.N;
  if (!rS || !rN || !cS || !cN) return null;

  const rSx = rS.x * refW;
  const rSy = rS.y * refH;
  const rNx = rN.x * refW;
  const rNy = rN.y * refH;
  const cSx = cS.x * curW;
  const cSy = cS.y * curH;
  const cNx = cN.x * curW;
  const cNy = cN.y * curH;

  const rLen = Math.hypot(rNx - rSx, rNy - rSy);
  const cLen = Math.hypot(cNx - cSx, cNy - cSy);
  if (rLen < 4 || cLen < 4) return null;

  const scale = cLen / rLen;
  const rot = Math.atan2(cNy - cSy, cNx - cSx) - Math.atan2(rNy - rSy, rNx - rSx);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);

  const out: Record<string, Point2D> = {};
  for (const [key, pt] of Object.entries(refLandmarks)) {
    const px = (pt.x * refW - rSx) * scale;
    const py = (pt.y * refH - rSy) * scale;
    const tx = cSx + px * cos - py * sin;
    const ty = cSy + px * sin + py * cos;
    out[key] = { x: tx / curW, y: ty / curH };
  }
  return out;
}

const leaveWarning = "عندك تعديلات رسم غير محفوظة. تخرج بدون حفظ؟";

export function MiniCephAnalysis({ documents, traces, canDraw, onSave, onReview, registerGuard }: Props) {
  const [choice, setChoice] = useState<number | null>(null);
  // A verified archive link must never fall through to the first radiograph in the case.
  const [archiveTarget] = useState(() => {
    const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    if (!params.has("cephDoc") || params.get("orthoTab") !== "analysis") return null;
    return { caseId: Number(params.get("orthoCaseId")), id: Number(params.get("cephDoc")), stage: params.get("cephStage") };
  });
  const target = archiveTarget && archiveTarget.caseId === documents[0]?.caseId ? archiveTarget : null;
  const active = choice !== null ? documents.find(d => d.documentId === choice)
    : target ? documents.find(d => d.documentId === target.id && d.stage === target.stage) : documents[0];
  const guard = useRef<() => boolean>(() => true);
  useEffect(() => registerGuard(() => guard.current()), [registerGuard]);

  const stageTraces = useMemo(() => {
    const byStage = new Map<string, { trace: MiniCephSavedTrace; doc: MiniCephDocument }>();
    for (const trace of traces) {
      if (byStage.has(trace.stage)) continue;
      const doc = documents.find((d) => d.documentId === trace.documentId && d.stage === trace.stage);
      if (doc) byStage.set(trace.stage, { trace, doc });
    }
    return Array.from(byStage.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [traces, documents]);

  if (!active && target) {
    return <p role="status">لم تعد أشعة هذه الدراسة متاحة في المرحلة المرتبطة بها. تبقى الدراسة في الأرشيف للقراءة والطباعة.</p>;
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
                {d.title} ({STAGE_AR[d.stage]} · {d.width}×{d.height})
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

      {stageTraces.length >= 2 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <h4 className="text-xs font-bold text-slate-800 inline-flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-teal-700" />
            <span>مقارنة القياسات السيفالومترية عبر المراحل ({stageTraces.map(([st]) => st).join(" ↔ ")})</span>
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse bg-white rounded-lg overflow-hidden">
              <thead>
                <tr className="bg-slate-100 text-slate-700">
                  <th className="p-2 text-right font-semibold">المعيار</th>
                  <th className="p-2 text-center font-semibold">الطبيعي</th>
                  {stageTraces.map(([st]) => (
                    <th key={st} className="p-2 text-center font-semibold">{st}</th>
                  ))}
                  <th className="p-2 text-center font-semibold">التغيّر (Δ)</th>
                </tr>
              </thead>
              <tbody>
                {(["SNA", "SNB", "ANB", "FMA", "SN_GOGN", "U1_SN", "IMPA", "INTERINCISAL", "WITS_MM"] as const).map((key) => {
                  const rowVals = stageTraces.map(([, item]) => {
                    const comp = compileMiniCephTrace(
                      { patientId: item.doc.patientId, caseId: item.doc.caseId },
                      item.doc,
                      {
                        documentId: item.doc.documentId,
                        stage: item.doc.stage,
                        system: "all",
                        landmarks: item.trace.landmarks,
                        calibration: item.trace.calibration,
                      },
                    );
                    if (!comp.ok) return null;
                    return comp.metrics.find((m) => m.key === key)?.value ?? null;
                  });
                  if (!rowVals.some((v) => v !== null)) return null;
                  const firstVal = rowVals[0];
                  const lastVal = rowVals[rowVals.length - 1];
                  const delta =
                    firstVal !== null && lastVal !== null ? Math.round((lastVal - firstVal) * 10) / 10 : null;
                  const band = CEPH_NORM_BANDS[key];
                  return (
                    <tr key={key} className="border-t border-slate-100">
                      <td className="p-2 font-mono font-semibold text-slate-800">{key}</td>
                      <td className="p-2 text-center text-slate-500 font-mono" dir="ltr">
                        {band ? `${band.min}..${band.max}` : "—"}
                      </td>
                      {rowVals.map((val, idx) => (
                        <td key={idx} className="p-2 text-center font-mono font-semibold" dir="ltr">
                          {val ?? "—"}
                        </td>
                      ))}
                      <td className="p-2 text-center font-mono font-bold text-teal-700" dir="ltr">
                        {delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function NormMeter({ metricKey, value }: { metricKey: string; value: number }) {
  const band = CEPH_NORM_BANDS[metricKey];
  if (!band) return null;
  const span = Math.max(1, band.scaleMax - band.scaleMin);
  const normLeft = Math.max(0, Math.min(100, ((band.min - band.scaleMin) / span) * 100));
  const normWidth = Math.max(6, Math.min(100 - normLeft, ((band.max - band.min) / span) * 100));
  const pos = Math.max(2, Math.min(98, ((value - band.scaleMin) / span) * 100));
  const isNormal = value >= band.min && value <= band.max;
  return (
    <div className="relative mt-1 h-2 w-full rounded-full bg-slate-200 overflow-hidden" dir="ltr">
      <div
        className="absolute inset-y-0 bg-emerald-400/75"
        style={{ left: `${normLeft}%`, width: `${normWidth}%` }}
      />
      <div
        className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border border-white shadow ${
          isNormal ? "bg-emerald-600" : "bg-amber-600"
        }`}
        style={{ left: `${pos}%` }}
      />
    </div>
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
  const [landmarks, setLandmarks] = useState<Record<string, Point2D>>(latest?.landmarks ?? {});
  const [suggestedKeys, setSuggestedKeys] = useState<Set<string>>(() => new Set());
  const [past, setPast] = useState<Record<string, Point2D>[]>([]);
  const [future, setFuture] = useState<Record<string, Point2D>[]>([]);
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

  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const panStartRef = useRef<{ clientX: number; clientY: number; origX: number; origY: number } | null>(null);
  const dragOriginRef = useRef<Record<string, Point2D> | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [loaded, setLoaded] = useState<"loading" | "ok" | "bad">("loading");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [openedId, setOpenedId] = useState<string | null>(latest?.id ?? null);
  const inFlight = useRef(false);

  const calibration = useMemo(() => {
    const distance = Number(mm);
    return first && second && Number.isFinite(distance) && distance > 0 ? { first, second, mm: distance } : null;
  }, [first, second, mm]);

  // Exclude unreviewed geometric suggestions from all computed clinical metrics until explicitly reviewed/adjusted by the clinician.
  const reviewedLandmarks = useMemo(() => {
    if (suggestedKeys.size === 0) return landmarks;
    const filtered: Record<string, Point2D> = {};
    for (const [key, pt] of Object.entries(landmarks)) {
      if (!suggestedKeys.has(key)) filtered[key] = pt;
    }
    return filtered;
  }, [landmarks, suggestedKeys]);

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
      .filter((item): item is { trace: MiniCephSavedTrace; doc: MiniCephDocument } => item !== null);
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
    guard.current = () => !saving && (!dirty || window.confirm(leaveWarning));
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

  const commitLandmarks = useCallback((next: Record<string, Point2D>, prevSnapshot: Record<string, Point2D>) => {
    setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), prevSnapshot]);
    setFuture([]);
    setLandmarks(next);
    setDirty(true);
    setNotice("");
    setError("");
  }, []);

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((stack) => stack.slice(0, -1));
    setFuture((stack) => [landmarks, ...stack.slice(0, MINI_CEPH_EDIT_LIMIT - 1)]);
    setLandmarks(previous);
    setDirty(true);
    setNotice("");
  }, [past, landmarks]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((stack) => stack.slice(1));
    setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), landmarks]);
    setLandmarks(next);
    setDirty(true);
    setNotice("");
  }, [future, landmarks]);

  const toNormalized = (clientX: number, clientY: number): Point2D | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const updateLoupeFromPointer = (clientX: number, clientY: number, pointerType: string) => {
    if (!loupeEnabled || panMode || !viewportRef.current || !stageRef.current) return;
    const vpRect = viewportRef.current.getBoundingClientRect();
    const stRect = stageRef.current.getBoundingClientRect();
    if (stRect.width <= 0 || stRect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (clientX - stRect.left) / stRect.width));
    const ny = Math.max(0, Math.min(1, (clientY - stRect.top) / stRect.height));
    setCursorLoupe({
      vx: clientX - vpRect.left,
      vy: clientY - vpRect.top,
      nx,
      ny,
      stageW: stRect.width,
      stageH: stRect.height,
      pointerType,
    });
  };

  const canAct = canDraw && loaded === "ok" && !saving;

  const placeAt = (pt: Point2D) => {
    if (!canAct) return;
    if (tool === "cal1") {
      setFirst(pt);
      setTool("cal2");
      setDirty(true);
      return;
    }
    if (tool === "cal2") {
      setSecond(pt);
      setTool("S");
      setDirty(true);
      return;
    }
    const next = editMiniCephLandmark(landmarks, tool, pt);
    if (!next) return;
    commitLandmarks(next, landmarks);
    setSuggestedKeys((prev) => {
      if (!prev.has(tool)) return prev;
      const copy = new Set(prev);
      copy.delete(tool);
      return copy;
    });
    const currentIdx = CEPH_LANDMARKS_CATALOG.findIndex((item) => item.key === tool);
    const nextUnplaced = CEPH_LANDMARKS_CATALOG.slice(currentIdx + 1).find((item) => !next[item.key]);
    if (!landmarks[tool] && nextUnplaced) setTool(nextUnplaced.key);
  };

  const safeCapture = (el: HTMLElement | null, pointerId: number) => {
    try { el?.setPointerCapture?.(pointerId); } catch {}
  };
  const safeRelease = (el: HTMLElement | null, pointerId: number) => {
    try {
      if (el?.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
    } catch {}
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panMode || e.button === 1) {
      e.preventDefault();
      panStartRef.current = { clientX: e.clientX, clientY: e.clientY, origX: pan.x, origY: pan.y };
      setCursorLoupe(null);
      safeCapture(e.currentTarget, e.pointerId);
      return;
    }
    if (!canAct || e.button !== 0 || draggingKey) return;
    updateLoupeFromPointer(e.clientX, e.clientY, e.pointerType);
    const pt = toNormalized(e.clientX, e.clientY);
    if (!pt) return;
    e.currentTarget.focus();
    placeAt(pt);
    if (e.pointerType === "touch") {
      // Allow sliding finger immediately after touch placement to fine-tune the landmark with the loupe!
      const placedKey = tool !== "cal1" && tool !== "cal2" ? tool : null;
      if (placedKey) {
        dragOriginRef.current = landmarks;
        setDraggingKey(placedKey);
        safeCapture(e.currentTarget, e.pointerId);
      }
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStartRef.current) {
      setCursorLoupe(null);
      const dx = e.clientX - panStartRef.current.clientX;
      const dy = e.clientY - panStartRef.current.clientY;
      setPan({ x: panStartRef.current.origX + dx, y: panStartRef.current.origY + dy });
      return;
    }
    updateLoupeFromPointer(e.clientX, e.clientY, e.pointerType);
    if (!draggingKey || !canAct) return;
    const pt = toNormalized(e.clientX, e.clientY);
    if (!pt) return;
    setLandmarks((prev) => ({ ...prev, [draggingKey]: pt }));
    setSuggestedKeys((prev) => {
      if (!prev.has(draggingKey)) return prev;
      const copy = new Set(prev);
      copy.delete(draggingKey);
      return copy;
    });
    setDirty(true);
    setNotice("");
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    panStartRef.current = null;
    if (draggingKey) {
      if (dragOriginRef.current) {
        const origin = dragOriginRef.current;
        setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), origin]);
        setFuture([]);
        dragOriginRef.current = null;
      }
      setDraggingKey(null);
      if (e.pointerType === "touch") {
        setCursorLoupe(null);
      }
    }
    safeRelease(e.currentTarget, e.pointerId);
  };

  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canAct) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      handleRedo();
      return;
    }
    if (tool === "cal1" || tool === "cal2") return;
    const step = e.shiftKey ? 5 : 1;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = move[e.key];
    if (!delta || !landmarks[tool]) return;
    e.preventDefault();
    const nudged = nudgeMiniCephLandmark(landmarks[tool], delta[0], delta[1], doc.width, doc.height);
    const next = editMiniCephLandmark(landmarks, tool, nudged);
    if (next === landmarks) return;
    commitLandmarks(next, landmarks);
  };

  const removePoint = () => {
    if (!canAct || tool === "cal1" || tool === "cal2" || !landmarks[tool]) return;
    const next = editMiniCephLandmark(landmarks, tool, null);
    if (!next) return;
    commitLandmarks(next, landmarks);
    setSuggestedKeys((prev) => {
      const copy = new Set(prev);
      copy.delete(tool);
      return copy;
    });
  };

  const handleSuggestGeometricLandmarks = () => {
    if (!canAct) return;
    const result = suggestMiniCephLandmarks(doc.width, doc.height, landmarks);
    if (result.suggestedKeys.length === 0) {
      setNotice("جميع المعالم محددة بالفعل على هذه الأشعة.");
      return;
    }
    commitLandmarks(result.landmarks, landmarks);
    setSuggestedKeys((prev) => {
      const next = new Set(prev);
      for (const k of result.suggestedKeys) next.add(k);
      return next;
    });
    setNotice(
      result.usedAnchorFrame
        ? `تم وضع ${result.suggestedKeys.length} موضعًا هندسيًا أوليًا بالاعتماد على S و N. هذه مواضع استرشادية غير معتمدة — يرجى مراجعتها وتعديلها يدويًا قبل الحفظ.`
        : `تم وضع ${result.suggestedKeys.length} موضعًا هندسيًا أوليًا (يمكنك ضبط S و N أولًا لتحسين المحاذاة). يرجى مراجعة كل نقطة يدويًا قبل الحفظ.`,
    );
  };

  const openSaved = (trace: MiniCephSavedTrace) => {
    if (dirty && !window.confirm(leaveWarning)) return;
    setSystem(trace.system);
    setLandmarks(trace.landmarks);
    setSuggestedKeys(new Set());
    setPast([]);
    setFuture([]);
    setFirst(trace.calibration?.first ?? null);
    setSecond(trace.calibration?.second ?? null);
    setMm(trace.calibration ? String(trace.calibration.mm) : "30");
    setOpenedId(trace.id);
    setDirty(false);
    setNotice(`فُتحت المسودة المحفوظة v${trace.version}.`);
    setError("");
  };

  const startFresh = () => {
    if (dirty && !window.confirm(leaveWarning)) return;
    setLandmarks({});
    setSuggestedKeys(new Set());
    setPast([]);
    setFuture([]);
    setFirst(null);
    setSecond(null);
    setOpenedId(null);
    setDirty(false);
    setNotice("");
    setError("");
  };

  const confirmSuggestedLandmark = (key: string) => {
    if (!suggestedKeys.has(key)) return;
    setSuggestedKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setDirty(true);
    setNotice(`تم تأكيد مراجعة النقطة (${key}) وإدراجها في الحسابات.`);
    setError("");
  };

  const discardUnreviewedSuggestions = () => {
    if (suggestedKeys.size === 0) return;
    const cleaned: Record<string, Point2D> = {};
    for (const [key, pt] of Object.entries(landmarks)) {
      if (!suggestedKeys.has(key)) cleaned[key] = pt;
    }
    setSuggestedKeys(new Set());
    commitLandmarks(cleaned, landmarks);
    setNotice("تم حذف جميع النقاط المقترحة غير المراجَعة.");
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

  const handleExportTracedPng = async () => {
    if (exportingPng || !canExportTrace) return;
    setExportingPng(true);
    try {
      const dataUrl = await renderCephalometricTracingImage(
        {
          id: `doc-${doc.documentId}`,
          stage: doc.stage,
          mediaKind: "radiograph",
          viewType: "lateral_ceph",
          title: doc.title,
          captureDate: "",
          uploadDate: "",
          source: "clinic",
          notes: "",
          originalUrl: `/api/documents/${doc.documentId}`,
          calibration: calibration
            ? {
                isCalibrated: true,
                unit: "mm",
                source: "ruler",
                knownMm: calibration.mm,
                p1: calibration.first,
                p2: calibration.second,
                pixelsPerMm: computed.ok ? computed.pixelsPerMm : null,
              }
            : { isCalibrated: false, pixelsPerMm: null, source: "none", unit: "mm" },
          editorState: {
            rotationDeg: 0,
            tiltDeg: 0,
            brightness,
            contrast,
            anonymizeBar: { enabled: false, yPct: 28, hPct: 11 },
            annotations: [],
          },
        },
        {
          id: openedId ?? "live",
          version: 1,
          stage: doc.stage,
          analysisType: "cephalometric",
          analysisSystem: system,
          templateName: schools[system],
          normSource: schoolRef.citation,
          calibrationValid: Boolean(calibration),
          calibrationSource: calibration ? "ruler" : "none",
          landmarks: reviewedLandmarks,
          metrics: computed.ok ? computed.metrics : [],
          examiner: "",
          createdAt: new Date().toISOString(),
        },
        new Map(),
        true,
      );
      if (dataUrl) {
        const link = document.createElement("a");
        link.href = dataUrl;
        link.download = `AQLAN-Ceph-${doc.stage}-doc${doc.documentId}.jpg`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } finally {
      setExportingPng(false);
    }
  };

  const renderTracingSvg = (landmarks: Record<string, Point2D>, isLoupeCopy: boolean) => {
    const scaleStroke = isLoupeCopy ? 1.5 : 1.9;
    const baseR = Math.max(3, doc.width / 170);
    return (
      <svg
        viewBox={`0 0 ${doc.width} ${doc.height}`}
        className="absolute inset-0 size-full pointer-events-none"
        aria-hidden="true"
      >
        {/* S-N Registered Superimposition Layer (Reference Stage) */}
        {showSuperimpose && alignedSuper && landmarks.S && landmarks.N && (
          <g opacity="0.82" pointerEvents="none">
            {(
              [
                ["S", "N"],
                ["N", "A"],
                ["N", "B"],
                ["Go", "Me"],
                ["Go", "Ar"],
                ["U1Apex", "U1Tip"],
                ["L1Apex", "L1Tip"],
                ["Pn", "PogS"],
              ] as const
            ).map(([a, b]) =>
              alignedSuper[a] && alignedSuper[b] ? (
                <line
                  key={`sup-${a}-${b}`}
                  x1={alignedSuper[a].x * doc.width}
                  y1={alignedSuper[a].y * doc.height}
                  x2={alignedSuper[b].x * doc.width}
                  y2={alignedSuper[b].y * doc.height}
                  stroke="#22d3ee"
                  strokeWidth={scaleStroke}
                  strokeDasharray="7 4"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null,
            )}
          </g>
        )}

        {/* Active Anatomical Planes */}
        {showTracing &&
          (
            [
              ["S", "N", "#38bdf8", false],
              ["Ba", "S", "#38bdf8", true],
              ["Po", "Or", "#a78bfa", true],
              ["PNS", "ANS", "#2dd4bf", false],
              ["N", "A", "#34d399", false],
              ["N", "B", "#fb923c", false],
              ["N", "Pog", "#4ade80", true],
              ["A", "Pog", "#fb7185", true],
              ["S", "Gn", "#22d3ee", true],
              ["Go", "Me", "#f472b6", false],
              ["Go", "Gn", "#f472b6", true],
              ["Ar", "Go", "#f472b6", false],
              ["OcclP", "OcclA", "#facc15", true],
              ["U1Apex", "U1Tip", "#fb7185", false],
              ["L1Apex", "L1Tip", "#60a5fa", false],
              ["Pn", "PogS", "#22c55e", true],
            ] as const
          ).map(([a, b, stroke, dashed]) =>
            landmarks[a] && landmarks[b] ? (
              <line
                key={`${a}-${b}`}
                x1={landmarks[a].x * doc.width}
                y1={landmarks[a].y * doc.height}
                x2={landmarks[b].x * doc.width}
                y2={landmarks[b].y * doc.height}
                stroke={stroke}
                strokeWidth={scaleStroke}
                strokeDasharray={dashed ? "6 4" : undefined}
                vectorEffect="non-scaling-stroke"
              />
            ) : null,
          )}
        {/* Fallback Anatomical Occlusal Plane (U6–U1Tip) when OcclP–OcclA is not yet placed */}
        {showTracing && !(landmarks.OcclP && landmarks.OcclA) && landmarks.U6 && landmarks.U1Tip && (
          <line
            x1={landmarks.U6.x * doc.width}
            y1={landmarks.U6.y * doc.height}
            x2={landmarks.U1Tip.x * doc.width}
            y2={landmarks.U1Tip.y * doc.height}
            stroke="#facc15"
            strokeWidth={scaleStroke}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {/* McNamara N-Perpendicular dropped from N orthogonal to Frankfort (Po–Or) */}
        {showTracing && landmarks.Po && landmarks.Or && landmarks.N && (() => {
          const fhDx = (landmarks.Or.x - landmarks.Po.x) * doc.width;
          const fhDy = (landmarks.Or.y - landmarks.Po.y) * doc.height;
          const fhLen = Math.hypot(fhDx, fhDy);
          if (fhLen < 4) return null;
          // Downward unit perpendicular to Po-Or
          let px = -fhDy / fhLen;
          let py = fhDx / fhLen;
          if (py < 0) {
            px = -px;
            py = -py;
          }
          const nx = landmarks.N.x * doc.width;
          const ny = landmarks.N.y * doc.height;
          const span = Math.max(doc.height * 0.42, landmarks.Me ? (landmarks.Me.y - landmarks.N.y) * doc.height + 24 : doc.height * 0.48);
          return (
            <line
              x1={nx}
              y1={ny}
              x2={nx + px * span}
              y2={ny + py * span}
              stroke="#c084fc"
              strokeWidth={1.4}
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          );
        })()}

        {/* Tooth Silhouettes & Soft Tissue Contour */}
        {showTracing && showTeethAndSoft && landmarks.U1Apex && landmarks.U1Tip && (
          <polygon
            points={toothPolygonPoints(landmarks.U1Apex, landmarks.U1Tip, doc.width, doc.height)}
            fill="rgba(251,113,133,0.28)"
            stroke="#fb7185"
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {showTracing && showTeethAndSoft && landmarks.L1Apex && landmarks.L1Tip && (
          <polygon
            points={toothPolygonPoints(landmarks.L1Apex, landmarks.L1Tip, doc.width, doc.height)}
            fill="rgba(96,165,250,0.28)"
            stroke="#60a5fa"
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {showTracing &&
          showTeethAndSoft &&
          (() => {
            const softPts = (["Pn", "Col", "Sn", "Ls", "Li", "PogS"] as const)
              .map((k) => landmarks[k])
              .filter((p): p is Point2D => Boolean(p));
            if (softPts.length < 3) return null;
            return (
              <polyline
                points={softPts.map((p) => `${p.x * doc.width},${p.y * doc.height}`).join(" ")}
                fill="none"
                stroke="#fde68a"
                strokeWidth={2.2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          })()}

        {/* Calibration Ruler Line */}
        {first && second && (
          <line
            x1={first.x * doc.width}
            y1={first.y * doc.height}
            x2={second.x * doc.width}
            y2={second.y * doc.height}
            stroke="#f59e0b"
            strokeWidth={2.2}
            strokeDasharray="5 3"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {first && (
          <circle cx={first.x * doc.width} cy={first.y * doc.height} r={baseR} fill="#f59e0b" stroke="#fff" strokeWidth={1} />
        )}
        {second && (
          <circle cx={second.x * doc.width} cy={second.y * doc.height} r={baseR} fill="#f59e0b" stroke="#fff" strokeWidth={1} />
        )}

        {/* Placed Landmarks */}
        {Object.entries(landmarks).map(([key, p]) => {
          const isSelected = key === tool;
          const isSuggested = suggestedKeys.has(key);
          const cx = p.x * doc.width;
          const cy = p.y * doc.height;
          return (
            <g key={key}>
              <circle
                data-landmark={isLoupeCopy ? undefined : key}
                cx={cx}
                cy={cy}
                r={isSelected ? baseR * 1.45 : baseR}
                fill={isSelected ? "#f59e0b" : isSuggested ? "#facc15" : "#38bdf8"}
                stroke={isSuggested ? "#713f12" : "#ffffff"}
                strokeWidth={isSelected ? 2 : 1.3}
                vectorEffect="non-scaling-stroke"
                style={{ pointerEvents: !isLoupeCopy && canAct && !panMode ? "all" : "none", cursor: "grab" }}
                onPointerDown={
                  isLoupeCopy
                    ? undefined
                    : (ev) => {
                        if (!canAct || panMode) return;
                        ev.stopPropagation();
                        setTool(key);
                        dragOriginRef.current = landmarks;
                        setDraggingKey(key);
                        updateLoupeFromPointer(ev.clientX, ev.clientY, ev.pointerType);
                        safeCapture(stageRef.current, ev.pointerId);
                      }
                }
              />
              {showLabels && (
                <text
                  x={cx + baseR * 1.6}
                  y={cy - baseR * 0.6}
                  fill={isSelected ? "#fde047" : "#f8fafc"}
                  stroke="#020617"
                  strokeWidth={Math.max(1, baseR * 0.45)}
                  paintOrder="stroke"
                  fontSize={Math.max(11, doc.width / 62)}
                  fontWeight="bold"
                >
                  {key === "PogS" ? "Pog'" : key}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  const placedCount = Object.keys(landmarks).length;
  const canExportTrace = computed.ok && Object.keys(reviewedLandmarks).length > 0;
  const activeMeta = CEPH_LANDMARKS_CATALOG.find((item) => item.key === tool);
  const schoolRef = schoolCitations[system] ?? schoolCitations.all;

  return (
    <div className="space-y-3">
      {/* Dark Radiology Toolbar */}
      <div className="rounded-xl bg-slate-900 text-white p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="مدرسة التحليل"
            value={system}
            onChange={(e) => {
              setSystem(e.target.value as CephSystemId);
              setDirty(true);
            }}
            className="rounded-lg bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
          >
            {Object.entries(schools).map(([id, label]) => (
              <option key={id} value={id}>{label}</option>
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
              onChange={(e) => {
                setMm(e.target.value);
                setDirty(true);
              }}
              className="w-12 bg-transparent text-center font-mono text-white focus:outline-none"
            />
            <span className="text-slate-400">mm</span>
            <button
              type="button"
              aria-label="معايرة نقطتين"
              disabled={!canAct}
              onClick={() => {
                setPanMode(false);
                setTool("cal1");
              }}
              className={`rounded px-2 py-0.5 font-semibold ${tool === "cal1" ? "bg-amber-500 text-slate-950" : "bg-slate-700 hover:bg-slate-600"}`}
            >
              معايرة نقطتين
            </button>
            <button
              type="button"
              disabled={!canAct}
              onClick={() => {
                setPanMode(false);
                setTool("cal2");
              }}
              className={`rounded px-2 py-0.5 font-semibold ${tool === "cal2" ? "bg-amber-500 text-slate-950" : "bg-slate-700 hover:bg-slate-600"}`}
            >
              نقطة 2
            </button>
            {(first || second) && (
              <button
                type="button"
                disabled={!canAct}
                onClick={() => {
                  setFirst(null);
                  setSecond(null);
                  setDirty(true);
                }}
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
              onClick={() => {
                setCursorLoupe(null);
                setLoupeEnabled((v) => !v);
              }}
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
                    onClick={() => setLoupePower(pwr)}
                    className={`px-1.5 py-1 font-mono ${loupePower === pwr ? "bg-slate-700 text-amber-300 font-bold" : "text-slate-300 hover:bg-slate-700"}`}
                  >
                    {pwr}×
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setLoupeSize((s) => (s === 140 ? 184 : s === 184 ? 240 : s === 240 ? 300 : 140))}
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
              onClick={() => setZoom((z) => Number(Math.max(0.5, z - 0.25).toFixed(2)))}
              className="px-1.5 py-1 hover:bg-slate-700"
              title="تصغير الصورة"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Number(Math.min(4, z + 0.25).toFixed(2)))}
              className="px-1.5 py-1 hover:bg-slate-700"
              title="تكبير الصورة"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPanMode((v) => !v)}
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
              onChange={(e) => setBrightness(Number(e.target.value))}
              className="w-12 accent-amber-400"
            />
            <Contrast className="w-3.5 h-3.5 text-sky-300" />
            <input
              aria-label="التباين"
              type="range"
              min="60"
              max="190"
              value={contrast}
              onChange={(e) => setContrast(Number(e.target.value))}
              className="w-12 accent-sky-400"
            />
            <button
              type="button"
              onClick={() => setInvertGray((v) => !v)}
              className={`rounded px-1.5 py-0.5 ${invertGray ? "bg-amber-500 text-slate-950 font-bold" : "bg-slate-700"}`}
            >
              عكس
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
                setBrightness(104);
                setContrast(110);
                setInvertGray(false);
              }}
              className="rounded px-1.5 py-0.5 bg-slate-700 hover:bg-slate-600"
              title="إعادة ضبط العرض"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>

          {/* Layer Toggles */}
          <button
            type="button"
            onClick={() => setShowTracing((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 border border-slate-700 px-2 py-1 hover:bg-slate-700"
          >
            {showTracing ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
            <span>الخطوط</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTeethAndSoft((v) => !v)}
            className={`rounded-lg border border-slate-700 px-2 py-1 ${showTeethAndSoft ? "bg-slate-700 text-amber-300" : "bg-slate-800 text-slate-400"}`}
          >
            الأسنان والرخوة
          </button>
          <button
            type="button"
            onClick={() => setShowLabels((v) => !v)}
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
              onClick={() => setShowSuperimpose((v) => !v)}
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
            onClick={() => void handleExportTracedPng()}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-700 hover:bg-teal-600 px-2.5 py-1 font-semibold text-white disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportingPng ? "جارٍ التصدير…" : "تصدير صورة"}</span>
          </button>
          <button
            type="button"
            data-testid="mini-ceph-print-btn"
            disabled={!canExportTrace}
            onClick={() => setShowPrintModal(true)}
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
              onChange={(e) => setSuperRefId(e.target.value)}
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

      {/* Geometric Suggestion & Calibration Notices */}
      {suggestedKeys.size > 0 && (
        <div role="status" data-testid="mini-ceph-unreviewed-guard" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 space-y-2">
          <p>
            <strong>حاجز أمان سريري:</strong> توجد {suggestedKeys.size} نقطة مقترحة هندسيًا غير مراجَعة (باللون الأصفر) — هذه مواضع هندسية أولية وليست تحليلًا آليًا للصورة. <strong>تُستبعد تلقائيًا من جميع الحسابات ويُمنع الحفظ</strong> حتى تحرّك/تؤكد كل نقطة أو تحذف النقاط غير المراجَعة.
          </p>
          {canDraw && (
            <div className="flex flex-wrap items-center gap-2">
              {suggestedKeys.has(tool) && (
                <button
                  type="button"
                  data-testid="mini-ceph-confirm-suggested-point"
                  onClick={() => confirmSuggestedLandmark(tool)}
                  className="rounded-lg bg-emerald-700 px-2.5 py-1 font-semibold text-white hover:bg-emerald-800"
                >
                  تأكيد مراجعة النقطة المحددة ({tool})
                </button>
              )}
              <button
                type="button"
                data-testid="mini-ceph-discard-suggested-btn"
                onClick={discardUnreviewedSuggestions}
                className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 font-semibold text-rose-800 hover:bg-rose-50"
              >
                حذف جميع النقاط غير المراجَعة ({suggestedKeys.size})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Action Strip: Geometric Suggestion, Undo, Redo, Delete, Save */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canDraw && (
            <>
              <button
                type="button"
                data-testid="mini-ceph-suggest-btn"
                disabled={!canAct}
                onClick={handleSuggestGeometricLandmarks}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-700" />
                <span>اقتراح مواضع هندسية أولية</span>
              </button>
              <button
                type="button"
                aria-label="تراجع عن تعديل المعلم"
                disabled={!canAct || past.length === 0}
                onClick={handleUndo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
                title="تراجع (Ctrl+Z)"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>تراجع عن تعديل المعلم</span>
              </button>
              <button
                type="button"
                disabled={!canAct || future.length === 0}
                onClick={handleRedo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
                title="إعادة (Ctrl+Y)"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span>إعادة</span>
              </button>
              <button
                type="button"
                aria-label="إزالة المعلم المحدد"
                disabled={!canAct || tool === "cal1" || tool === "cal2" || !landmarks[tool]}
                onClick={removePoint}
                className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-40"
              >
                إزالة المعلم المحدد ({tool})
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-slate-100 px-2 py-1 font-mono text-slate-700">
            {placedCount}/{CEPH_LANDMARKS_CATALOG.length} معلم
          </span>
          {canDraw && (
            <button
              type="button"
              disabled={!canAct || !dirty || !computed.ok || suggestedKeys.size > 0}
              onClick={() => void save()}
              title={suggestedKeys.size > 0 ? "راجع أو احذف النقاط المقترحة هندسيًا قبل الحفظ" : undefined}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 px-3.5 py-1.5 font-semibold text-white disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "جارٍ الحفظ…" : "حفظ مسودة السيفالو"}</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900">
          {error}
        </p>
      )}
      {loaded === "bad" && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900">
          تعذّر التحقق من أبعاد الصورة المسجلة ({doc.width}×{doc.height}). الحفظ والرسم متوقفان لحماية الدقة.
        </p>
      )}

      {/* 3-Column Classic Radiology Layout */}
      <div className="grid min-w-0 gap-3 lg:grid-cols-[14rem_minmax(0,1fr)_18rem]">
        {/* Column 1: Anatomical Landmarks Catalog */}
        <div className="max-h-[38rem] overflow-auto rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs space-y-2.5">
          {activeMeta && (
            <div className="rounded-lg bg-navy-900 text-white p-2 space-y-0.5">
              <div className="font-bold flex items-center gap-1">
                <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                <span>{activeMeta.key} — {activeMeta.ar}</span>
              </div>
              <p className="text-[11px] text-slate-300">{activeMeta.hintAr}</p>
            </div>
          )}
          {(Object.keys(groups) as (keyof typeof groups)[]).map((group) => (
            <div key={group} className="space-y-1">
              <h4 className="font-bold text-slate-700">{groups[group]}</h4>
              <div className="flex flex-wrap gap-1">
                {CEPH_LANDMARKS_CATALOG.filter((item) => item.group === group).map((item) => {
                  const placed = Boolean(landmarks[item.key]);
                  const isSuggested = suggestedKeys.has(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={tool === item.key}
                      title={`${item.ar} — ${item.hintAr}`}
                      onClick={() => {
                        setPanMode(false);
                        setTool(item.key);
                      }}
                      className={`rounded-md border px-2 py-1 font-mono transition-colors ${
                        tool === item.key
                          ? "border-amber-500 bg-amber-500 text-slate-950 font-bold"
                          : isSuggested
                            ? "border-amber-300 bg-amber-50 text-amber-900 font-semibold"
                            : placed
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold"
                              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {item.key === "PogS" ? "Pog'" : item.key}
                      {placed ? (isSuggested ? " ?" : " ✓") : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Column 2: Interactive Dark Radiology Viewport + Local Magnifier Loupe */}
        <div className="min-w-0 rounded-xl bg-slate-950 p-2 border border-slate-800">
          <div
            ref={viewportRef}
            dir="ltr"
            onPointerLeave={() => {
              if (!draggingKey) setCursorLoupe(null);
            }}
            className="relative mx-auto w-full overflow-hidden rounded-lg bg-black select-none"
            style={{ aspectRatio: `${doc.width} / ${doc.height}`, maxWidth: 620 * doc.width / doc.height }}
          >
            <div
              ref={stageRef}
              data-testid="mini-ceph-raster"
              tabIndex={0}
              role="application"
              aria-label={`أشعة السيفالو ${doc.title}`}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
              onKeyDown={handleKey}
              className="relative size-full focus-visible:outline-none"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: "center center",
                touchAction: "none",
                cursor: panMode ? "grab" : draggingKey ? "grabbing" : canAct ? "crosshair" : "default",
              }}
            >
              <img
                src={`/api/documents/${doc.documentId}`}
                alt={doc.title}
                draggable={false}
                className="pointer-events-none size-full block"
                style={{
                  filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}`,
                }}
                onLoad={(e) =>
                  setLoaded(
                    e.currentTarget.naturalWidth === doc.width && e.currentTarget.naturalHeight === doc.height
                      ? "ok"
                      : "bad",
                  )
                }
                onError={() => setLoaded("bad")}
              />
              {renderTracingSvg(landmarks, false)}
            </div>

            {/* Floating Local Magnifier Loupe (tracks mouse & touch accurately even under zoom/pan & non-square aspect ratios) */}
            {loupeEnabled && cursorLoupe && !panMode && loaded === "ok" && (() => {
              const loupeHalf = loupeSize / 2;
              const lensW = cursorLoupe.stageW * loupePower;
              const lensH = cursorLoupe.stageH * loupePower;
              const isTouch = cursorLoupe.pointerType === "touch";
              const vpW = viewportRef.current?.clientWidth ?? 600;
              const vpH = viewportRef.current?.clientHeight ?? 500;
              const rawLeft = cursorLoupe.vx - loupeHalf;
              const rawTop = isTouch ? cursorLoupe.vy - loupeHalf - 76 : cursorLoupe.vy - loupeHalf;
              const clampedLeft = Math.max(4, Math.min(vpW - loupeSize - 4, rawLeft));
              const clampedTop = Math.max(4, Math.min(vpH - loupeSize - 4, rawTop));
              return (
                <div
                  data-testid="mini-ceph-loupe"
                  data-loupe-power={loupePower}
                  data-loupe-nx={cursorLoupe.nx.toFixed(4)}
                  data-loupe-ny={cursorLoupe.ny.toFixed(4)}
                  dir="ltr"
                  className="pointer-events-none absolute z-30 rounded-full overflow-hidden border-2 border-amber-400 shadow-2xl bg-black"
                  style={{
                    width: `${loupeSize}px`,
                    height: `${loupeSize}px`,
                    left: `${clampedLeft}px`,
                    top: `${clampedTop}px`,
                  }}
                >
                  <div
                    className="absolute"
                    style={{
                      width: `${lensW}px`,
                      height: `${lensH}px`,
                      left: `${loupeHalf - cursorLoupe.nx * lensW}px`,
                      top: `${loupeHalf - cursorLoupe.ny * lensH}px`,
                    }}
                  >
                    <img
                      src={`/api/documents/${doc.documentId}`}
                      alt=""
                      draggable={false}
                      className="size-full block"
                      style={{
                        filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}`,
                      }}
                    />
                    {renderTracingSvg(landmarks, true)}
                  </div>
                  {/* Precision Crosshair inside Loupe */}
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="w-full h-px bg-amber-400/75" />
                  </div>
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="h-full w-px bg-amber-400/75" />
                  </div>
                  <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 border border-amber-400/60 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                    {draggingKey ?? tool} · {loupePower}×
                  </div>
                </div>
              );
            })()}
          </div>
          <p className="mt-1.5 text-center text-[11px] text-slate-400">
            انقر لوضع المعلم أو اسحب أي نقطة لتحريكها (مع العدسة الموضعية). الأسهم تحرّك النقطة بدقة 1px (أو 5px مع Shift)، وCtrl+Z/Y للتراجع والإعادة.
          </p>
        </div>

        {/* Column 3: Norm-Band Gauge Metrics & Scientific Citation */}
        <div className="max-h-[38rem] overflow-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2.5 space-y-2">
          <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
            <h4 className="text-xs font-bold text-slate-900">القياسات والانحراف المعياري</h4>
            <span className="text-[10px] font-semibold text-slate-600">
              {calibration ? "معايرة فعّالة" : "بدون معايرة (الزوايا فقط)"}
            </span>
          </div>

          {!calibration && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
              القياسات الخطية (mm) مثل Wits وE-Line معطّلة حتى تتم معايرة مسطرة الصورة بنقطتين.
            </p>
          )}

          {computed.ok && (() => {
            const anb = computed.metrics.find((m) => m.key === "ANB")?.value ?? null;
            const snMp = computed.metrics.find((m) => m.key === "SN_MP")?.value ?? null;
            const fma = computed.metrics.find((m) => m.key === "FMA")?.value ?? null;
            if (anb === null && snMp === null && fma === null) return null;
            const skeletalClass =
              anb === null
                ? null
                : anb > 4
                  ? { label: "الصنف الهيكلي الثاني (Class II)", tone: "bg-amber-50 border-amber-200 text-amber-900" }
                  : anb < 0
                    ? { label: "الصنف الهيكلي الثالث (Class III)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
                    : { label: "الصنف الهيكلي الأول (Class I)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" };
            const growthPattern =
              snMp !== null
                ? snMp > 36
                  ? { label: "نمو عمودي زائد (Hyperdivergent)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
                  : snMp < 28
                    ? { label: "نمو أفقي / عضة عميقة (Hypodivergent)", tone: "bg-sky-50 border-sky-200 text-sky-900" }
                    : { label: "نمو عمودي متوازن (Normodivergent)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" }
                : fma !== null
                  ? fma > 30
                    ? { label: "نمو عمودي زائد (FMA مرتفع)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
                    : fma < 20
                      ? { label: "نمو أفقي (FMA منخفض)", tone: "bg-sky-50 border-sky-200 text-sky-900" }
                      : { label: "نمو عمودي متوازن (FMA طبيعي)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" }
                  : null;
            return (
              <div className="space-y-1" data-testid="mini-ceph-clinical-summary">
                {skeletalClass && (
                  <div className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${skeletalClass.tone}`}>
                    {skeletalClass.label} <span className="font-mono" dir="ltr">(ANB {anb}°)</span>
                  </div>
                )}
                {growthPattern && (
                  <div className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${growthPattern.tone}`}>
                    {growthPattern.label}
                    {snMp !== null ? <span className="font-mono" dir="ltr"> (SN-MP {snMp}°)</span> : fma !== null ? <span className="font-mono" dir="ltr"> (FMA {fma}°)</span> : null}
                  </div>
                )}
              </div>
            );
          })()}

          {computed.ok && !computed.metrics.some(m => m.value !== null) &&
            <p className="text-xs text-slate-600">مسودة غير مكتملة. أكمل المعالم المطلوبة لإظهار القياسات.</p>}
          {computed.ok ? (
            <dl className="space-y-1.5 text-xs">
              {computed.metrics
                .filter((metric) => metric.value !== null || metric.key === "WITS_MM")
                .map((metric) => (
                  <div key={metric.key} className="rounded-lg border border-slate-200 bg-white p-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-1">
                      <dt className="font-semibold text-slate-800">{metric.labelAr}</dt>
                      <dd className="font-mono font-bold text-slate-950" dir="ltr">
                        {metric.value === null
                          ? `غير متاح — ${metric.interpretation || "يلزم معايرة"}`
                          : `${metric.value} ${metric.unit}`}
                      </dd>
                    </div>
                    {metric.key === "NASOLABIAL_PN" && metric.value !== null && (
                      <p className="text-xs text-slate-600">{metric.interpretation}</p>
                    )}
                    {metric.normRange && (
                      <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                        <span dir="ltr">Norm: {metric.normRange}</span>
                        {metric.interpretation && (
                          <span className="font-medium text-teal-800 truncate">{metric.interpretation}</span>
                        )}
                      </div>
                    )}
                    {metric.value !== null && <NormMeter metricKey={metric.key} value={metric.value} />}
                  </div>
                ))}
            </dl>
          ) : (
            <p className="text-xs text-slate-600">
              ضع المعالم على الأشعة (أو استخدم «اقتراح مواضع هندسية أولية» ثم راجعها يدويًا) لإظهار القياسات السيفالومترية.
            </p>
          )}

          {schoolRef && (
            <div className="rounded-lg border border-slate-200 bg-white p-2 text-[10px] text-slate-500">
              <p className="font-semibold text-slate-700">{schoolRef.titleAr}</p>
              <p className="mt-0.5">{schoolRef.citation}</p>
            </div>
          )}
        </div>
      </div>

      {/* Saved Drafts Reopen Bar */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs">
        <span className="font-semibold text-slate-700">مسودات هذه الأشعة ({saved.length}):</span>
        {canDraw && (
          <button
            type="button"
            disabled={saving}
            onClick={startFresh}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-50"
          >
            رسم جديد
          </button>
        )}
        {saved.map((trace) => (
            <button
              key={trace.id}
              type="button"
              aria-label={`فتح مسودة ${trace.version}`}
              aria-pressed={openedId === trace.id && !dirty}
              disabled={saving}
              onClick={() => openSaved(trace)}
              className={`rounded-lg border px-2.5 py-1 transition-colors ${
                openedId === trace.id && !dirty
                  ? "border-navy-900 bg-navy-900 text-white font-semibold"
                  : "border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100"
              }`}
            >
              فتح {trace.approvedBy ? "رسم معتمد" : "مسودة"} {trace.version}
            </button>
        ))}
      </div>

      {onReview && !dirty && !saving && computed.ok && computed.readyForApproval && suggestedKeys.size === 0 &&
        saved.some(trace => trace.id === openedId) && (() => {
          const trace = saved.find(row => row.id === openedId)!;
          return <div className="rounded-lg border border-teal-200 p-3 text-xs space-y-2">
            <p>{trace.approvedBy ? `معتمد بواسطة ${trace.approvedBy}` : "الرسم المحفوظ جاهز لمراجعة الطبيب المسؤول."}</p>
            {trace.secondaryApprovedBy ? <p>مراجعة ثانية: {trace.secondaryApprovedBy}</p> :
              <button type="button" disabled={!canAct} className="rounded-md border px-3 py-1.5"
                onClick={async () => {
                  if (inFlight.current || !window.confirm(trace.approvedBy ? "تسجيل مراجعة ثانية اختيارية لهذا الرسم؟" : "أقر بأنني راجعت معايرة ومعالم هذه النسخة وأعتمدها سريريًا؟")) return;
                  inFlight.current = true; setSaving(true); setError("");
                  try { await onReview(trace, trace.approvedBy ? "second" : "first"); setNotice("تم تسجيل الاعتماد."); }
                  catch (failure) { setError(failure instanceof Error ? failure.message : "تعذّر الاعتماد."); }
                  finally { inFlight.current = false; setSaving(false); }
                }}>{trace.approvedBy ? "مراجعة ثانية اختيارية" : "اعتماد الطبيب المسؤول"}</button>}
          </div>;
        })()}

      {/* Print Cephalometric Sheet Portal */}
      {showPrintModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            id="ortho-ceph-print"
            role="dialog"
            aria-modal="true"
            aria-label="معاينة طباعة التحليل السيفالومتري"
            dir="rtl"
            className="fixed inset-0 z-50 overflow-auto bg-white p-6 text-slate-900"
          >
            <style>{`@media print {
              body > :not(#ortho-ceph-print) { display: none !important; }
              #ortho-ceph-print { position: static !important; overflow: visible !important; padding: 0; }
            }`}</style>
            <div className="mx-auto max-w-4xl space-y-4">
              <div className="flex items-center justify-between border-b pb-3 print:hidden">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
                  >
                    طباعة / حفظ PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPrintModal(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold"
                  >
                    إغلاق
                  </button>
                </div>
                <span className="text-xs text-slate-500">
                  {doc.title} · {STAGE_AR[doc.stage]} · {schools[system]}
                </span>
              </div>

              <header className="border-b-2 border-slate-900 pb-2">
                <h1 className="text-xl font-bold">تقرير التحليل السيفالومتري الرقمي (مسودة للمراجعة السريرية)</h1>
                <p className="text-xs text-slate-600 mt-0.5">
                  الصورة: {doc.title} ({doc.width}×{doc.height}) · المرحلة: {STAGE_AR[doc.stage]} · النظام: {schools[system]} ·{" "}
                  {calibration ? `المعايرة: ${calibration.mm} مم (${computed.ok && computed.pixelsPerMm ? computed.pixelsPerMm.toFixed(2) : "—"} px/mm)` : "بدون معايرة خطية (زوايا فقط)"}
                </p>
              </header>

              <div className="grid gap-4 md:grid-cols-2 items-start">
                <div
                  dir="ltr"
                  className="relative w-full overflow-hidden rounded-lg border border-slate-300 bg-black"
                  style={{ aspectRatio: `${doc.width} / ${doc.height}` }}
                >
                  <img
                    src={`/api/documents/${doc.documentId}`}
                    alt={doc.title}
                    className="size-full block"
                    style={{ filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}` }}
                  />
                  {renderTracingSvg(reviewedLandmarks, true)}
                </div>

                <div>
                  <table className="w-full text-xs border-collapse border border-slate-200">
                    <thead>
                      <tr className="bg-slate-100">
                        <th className="border border-slate-200 p-1.5 text-right">المعيار</th>
                        <th className="border border-slate-200 p-1.5 text-center">القيمة</th>
                        <th className="border border-slate-200 p-1.5 text-center">الطبيعي</th>
                        <th className="border border-slate-200 p-1.5 text-right">التفسير</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(computed.ok ? computed.metrics : []).map((m) => (
                        <tr key={m.key}>
                          <td className="border border-slate-200 p-1.5 font-semibold">{m.labelAr}</td>
                          <td className="border border-slate-200 p-1.5 text-center font-mono" dir="ltr">
                            {m.value === null ? "—" : `${m.value}${m.unit === "deg" ? "°" : ` ${m.unit}`}`}
                          </td>
                          <td className="border border-slate-200 p-1.5 text-center font-mono text-slate-600" dir="ltr">
                            {m.normRange || "—"}
                          </td>
                          <td className="border border-slate-200 p-1.5 text-slate-700">{m.interpretation ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
