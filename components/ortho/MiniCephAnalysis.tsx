"use client";

import { useEffect, useRef, useState } from "react";
import { Crosshair, RotateCcw, Ruler, Save, ZoomIn } from "lucide-react";
import {
  CEPH_LANDMARKS_CATALOG, type CephSystemId, type Point2D,
} from "@/lib/orthocore/orthoMath";
import { editMiniCephLandmark, nudgeMiniCephLandmark, MINI_CEPH_EDIT_LIMIT } from "@/lib/mini-ceph-landmark-edit";
import { compileMiniCephTrace, type VerifiedMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";

const schools = {
  all: "التحليل الشامل", steiner: "شتاينر", tweed: "تويد", downs: "داونز",
  mcnamara: "ماكنمارا", ricketts: "ريكيتس", jarabak: "جاراباك", kim: "كيم",
};
const groups = { cranial: "قاعدة الجمجمة", skeletal: "الهيكل الفكي", dental: "الأسنان والإطباق", soft: "الأنسجة الرخوة" };

type Calibration = { first: Point2D; second: Point2D; mm: number };
export type MiniCephInput = {
  documentId: number; stage: VerifiedMiniCephRaster["stage"]; system: CephSystemId;
  landmarks: Record<string, Point2D>; calibration: Calibration | null;
};
export type MiniCephDocument = VerifiedMiniCephRaster & { title: string };
export type MiniCephSavedTrace = MiniCephInput & { id: string; version: number };
type Props = {
  documents: MiniCephDocument[];
  traces: MiniCephSavedTrace[];
  canDraw: boolean;
  onSave: (input: MiniCephInput) => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
};

const leaveWarning = "عندك تعديلات رسم غير محفوظة. تخرج بدون حفظ؟";
export function MiniCephAnalysis({ documents, traces, canDraw, onSave, registerGuard }: Props) {
  const [choice, setChoice] = useState<number | null>(null);
  const active = documents.find(document => document.documentId === choice) ?? documents[0];
  const guard = useRef<() => boolean>(() => true);
  useEffect(() => registerGuard(() => guard.current()), [registerGuard]);
  if (!active) return <div className="rounded-xl border p-4 text-sm">
    لا توجد أشعة سيفالومترية جانبية صالحة لهذه الحالة. اختر الصورة والمرحلة من «الصور والأشعة».
  </div>;

  const saved = traces.filter(trace => trace.documentId === active.documentId && trace.stage === active.stage);
  return <section className="min-w-0 space-y-3" dir="rtl" aria-label="مساحة رسم السيفالو">
    <label className="block text-sm font-medium">
      الأشعة الجانبية
      <select className="ms-2 max-w-full rounded border px-2 py-1" value={active.documentId}
        onChange={event => { if (guard.current()) setChoice(Number(event.target.value)); }}>
        {documents.map(item => <option key={item.documentId} value={item.documentId}>{item.title} · {item.stage}</option>)}
      </select>
    </label>
    <TracePanel key={`${active.caseId}:${active.documentId}:${active.stage}`} doc={active}
      saved={saved} canDraw={canDraw} onSave={onSave} guard={guard} />
  </section>;
}

function TracePanel({ doc, saved, canDraw, onSave, guard }: {
  doc: MiniCephDocument; saved: MiniCephSavedTrace[]; canDraw: boolean;
  onSave: Props["onSave"]; guard: React.MutableRefObject<() => boolean>;
}) {
  const initial = saved[0];
  const [landmarks, setLandmarks] = useState<Record<string, Point2D>>(initial?.landmarks ?? {});
  const [editHistory, setEditHistory] = useState<Array<{ points: Record<string, Point2D>; active: string }>>([]);
  const [system, setSystem] = useState<CephSystemId>(initial?.system ?? "all");
  const [calibration, setCalibration] = useState<Calibration | null>(initial?.calibration ?? null);
  const [activeLandmark, setActiveLandmark] = useState("S");
  const [calibrating, setCalibrating] = useState(false);
  const [first, setFirst] = useState<Point2D | null>(null);
  const [knownMm, setKnownMm] = useState("10");
  const [zoom, setZoom] = useState(1);
  const [contrast, setContrast] = useState(100);
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">("loading");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const sending = useRef(false);
  const trace = { documentId: doc.documentId, stage: doc.stage, system, landmarks, calibration };
  const computed = compileMiniCephTrace({ patientId: doc.patientId, caseId: doc.caseId }, doc, trace);

  useEffect(() => {
    const test = () => !sending.current && (!dirty && !calibrating || window.confirm(leaveWarning));
    guard.current = test;
    if (!dirty && !calibrating) return () => { if (guard.current === test) guard.current = () => true; };
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", unload);
    return () => {
      if (guard.current === test) guard.current = () => true;
      window.removeEventListener("beforeunload", unload);
    };
  }, [calibrating, dirty, guard]);

  const edit = (point: Point2D | null) => {
    const updated = editMiniCephLandmark(landmarks, activeLandmark, point);
    if (updated === landmarks) return false;
    setEditHistory(history => [...history.slice(1 - MINI_CEPH_EDIT_LIMIT), { points: landmarks, active: activeLandmark }]);
    setLandmarks(updated);
    setDirty(true);
    setStatus("");
    setError("");
    return true;
  };

  const undo = () => {
    if (!canDraw || sending.current || calibrating || imageState !== "ready") return;
    const previous = editHistory.at(-1);
    if (!previous) return;
    setEditHistory(history => history.slice(0, -1));
    setLandmarks(previous.points);
    setActiveLandmark(previous.active);
    setDirty(true);
    setStatus("");
    setError("");
  };

  const keyboardEdit = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canDraw || sending.current || calibrating || imageState !== "ready") return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const point = landmarks[activeLandmark];
    if (!point) return;
    if (event.key === "Delete") {
      event.preventDefault();
      edit(null);
      return;
    }
    const directions: Record<string, [number, number]> = {
      ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
    };
    const delta = directions[event.key];
    if (!delta) return;
    event.preventDefault();
    const pixels = event.shiftKey ? 5 : 1;
    edit(nudgeMiniCephLandmark(point, delta[0] * pixels, delta[1] * pixels, doc.width, doc.height));
  };

  const place = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!canDraw || sending.current || imageState !== "ready" || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const p = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
    setStatus("");
    setError("");
    if (calibrating) {
      if (!first) { setFirst(p); return; }
      const mm = Number(knownMm);
      if (!Number.isFinite(mm) || mm <= 0 || Math.hypot((p.x - first.x) * doc.width, (p.y - first.y) * doc.height) < 1) {
        setError("أدخل مسافة صحيحة واختر نقطتين مختلفتين."); return;
      }
      setCalibration({ first, second: p, mm });
      setFirst(null);
      setCalibrating(false);
    } else {
      if (!edit(p)) return;
      const idx = CEPH_LANDMARKS_CATALOG.findIndex(item => item.key === activeLandmark);
      const next = CEPH_LANDMARKS_CATALOG.slice(idx + 1).find(item => !landmarks[item.key]);
      if (!landmarks[activeLandmark] && next) setActiveLandmark(next.key);
    }
    setDirty(true);
  };

  function restore(value: MiniCephSavedTrace | undefined) {
    if (!guard.current()) return;
    setLandmarks(value?.landmarks ?? {});
    setEditHistory([]);
    setSystem(value?.system ?? "all");
    setCalibration(value?.calibration ?? null);
    setFirst(null);
    setCalibrating(false);
    setDirty(false);
    setStatus("");
    setError("");
  }

  async function saveDraft() {
    if (!canDraw || sending.current || !computed.ok || !dirty || calibrating || imageState !== "ready") return;
    sending.current = true;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      await onSave(trace);
      setEditHistory([]);
      setDirty(false);
      setStatus("حُفظت مسودة الرسم والقياسات في هذه الحالة.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذّر حفظ المسودة.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label>التحليل <select value={system} disabled={!canDraw || busy} onChange={event => {
        setSystem(event.target.value as CephSystemId); setDirty(true); setStatus("");
      }} className="rounded border px-2 py-1">{Object.entries(schools).map(([key, title]) =>
        <option key={key} value={key}>{title}</option>)}</select></label>
      <button className="inline-flex items-center gap-1 rounded border px-2 py-1" type="button"
        disabled={!canDraw || busy || imageState !== "ready"}
        onClick={() => { setFirst(null); setCalibrating(!calibrating); }}>
        <Ruler className="size-4" />{calibrating ? "إلغاء المعايرة" : "معايرة نقطتين"}
      </button>
      {calibrating && <label>المسافة بالملم <input className="w-20 rounded border px-2 py-1"
        value={knownMm} onChange={event => setKnownMm(event.target.value)} type="number" min="0.1" step="0.1" /></label>}
      <label className="inline-flex items-center gap-1"><ZoomIn className="size-4" /> التكبير
        <input type="range" min={1} max={2.5} step={0.1} value={zoom} onChange={event => setZoom(Number(event.target.value))} />
      </label>
      <label>التباين <input type="range" min={60} max={180} value={contrast} onChange={event => setContrast(Number(event.target.value))} /></label>
      <button type="button" disabled={!canDraw || busy || calibrating || imageState !== "ready" || !editHistory.length}
        onClick={undo} className="rounded border px-2 py-1">تراجع عن تعديل المعلم</button>
      <button type="button" disabled={!canDraw || busy || calibrating || imageState !== "ready" || !landmarks[activeLandmark]}
        onClick={() => edit(null)} className="rounded border px-2 py-1">إزالة المعلم المحدد</button>
      <button type="button" disabled={!canDraw || !dirty || calibrating || busy || imageState !== "ready" || !computed.ok}
        onClick={() => void saveDraft()} className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-white disabled:opacity-45">
        <Save className="size-4" />{busy ? "جارٍ الحفظ…" : "حفظ مسودة السيفالو"}
      </button>
    </div>
    {error && <p role="alert" className="rounded border border-rose-300 bg-rose-50 p-2 text-sm">{error}</p>}
    {status && <p role="status" className="rounded bg-emerald-50 p-2 text-sm">{status}</p>}
    {imageState === "error" && <p role="alert" className="text-sm text-rose-700">تعذّر تحميل الأشعة أو لا تطابق أبعاد الملف المعروض أبعاد السجل. لن يُحفظ الرسم.</p>}
    {canDraw && <p id="mini-ceph-keyboard-help" className="text-xs text-slate-600">اختر معلمًا ثم ركّز على الصورة: الأسهم للتحريك الدقيق، ومع Shift للتحريك ٥ بكسل.</p>}
    {calibrating && <p className="text-sm">{first ? "حدد نهاية مسافة المعايرة." : "حدد بداية مسافة المعايرة."}</p>}
    <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(9rem,1fr)_minmax(0,3fr)_minmax(12rem,1fr)]">
      <div className="max-h-[34rem] overflow-auto rounded border p-2">
        <p className="mb-2 font-medium"><Crosshair className="inline size-4" /> المعالم · {Object.keys(landmarks).length}</p>
        {Object.entries(groups).map(([key, label]) => <div key={key} className="mb-2">
          <h4 className="text-xs text-slate-600">{label}</h4>
          <div className="mt-1 flex flex-wrap gap-1">
            {CEPH_LANDMARKS_CATALOG.filter(item => item.group === key).map(item => <button
              type="button" key={item.key} aria-pressed={activeLandmark === item.key} aria-label={item.ar}
              onClick={() => setActiveLandmark(item.key)} disabled={!canDraw || busy || calibrating}
              className={`rounded border px-2 py-1 text-xs ${activeLandmark === item.key ? "bg-slate-900 text-white" : landmarks[item.key] ? "bg-emerald-50" : "bg-white"}`}>
              {item.key}{landmarks[item.key] ? " ✓" : ""}
            </button>)}
          </div>
        </div>)}
      </div>
      <div dir="ltr" className="max-h-[42rem] min-w-0 overflow-auto rounded bg-slate-950">
        <div data-testid="mini-ceph-raster" onPointerDown={place} onKeyDown={keyboardEdit}
          tabIndex={canDraw && imageState === "ready" ? 0 : undefined} aria-describedby={canDraw ? "mini-ceph-keyboard-help" : undefined}
          className="relative select-none"
          style={{ width: `${zoom * 100}%`, aspectRatio: `${doc.width} / ${doc.height}`, cursor: canDraw ? "crosshair" : "default" }}>
          <img src={`/api/documents/${doc.documentId}`} alt={doc.title} draggable={false}
            className="pointer-events-none absolute inset-0 size-full"
            style={{ filter: `contrast(${contrast}%)` }}
            onError={() => setImageState("error")}
            onLoad={event => {
              const image = event.currentTarget;
              setImageState(image.naturalWidth === doc.width && image.naturalHeight === doc.height ? "ready" : "error");
            }} />
          <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${doc.width} ${doc.height}`} aria-hidden="true">
            {[["S", "N"], ["N", "A"], ["N", "B"], ["Po", "Or"], ["Go", "Me"], ["ANS", "PNS"], ["OcclP", "OcclA"]].map(([start, end]) => {
              const a = landmarks[start], b = landmarks[end];
              return a && b ? <line key={`${start}-${end}`} x1={a.x * doc.width} y1={a.y * doc.height} x2={b.x * doc.width} y2={b.y * doc.height}
                stroke={start === "OcclP" ? "#f5d061" : "#38bdf8"} strokeWidth="2" vectorEffect="non-scaling-stroke" /> : null;
            })}
            {Object.entries(landmarks).map(([name, p]) => <g key={name}>
              <circle data-landmark={name} cx={p.x * doc.width} cy={p.y * doc.height} r={doc.width / 200} fill={name === activeLandmark ? "#67e8f9" : "#fb923c"} />
              <text x={p.x * doc.width + doc.width / 100} y={p.y * doc.height} fontSize={doc.width / 65} fill="white">{name}</text>
            </g>)}
            {calibration && <line x1={calibration.first.x * doc.width} y1={calibration.first.y * doc.height}
              x2={calibration.second.x * doc.width} y2={calibration.second.y * doc.height}
              stroke="#4ade80" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
          </svg>
        </div>
      </div>
      <div className="max-h-[34rem] overflow-auto rounded border p-2">
        <h4 className="font-medium">القياسات المحسوبة</h4>
        <p className="text-xs">{calibration ? "الصورة معايرة" : "بدون معايرة؛ القياسات الخطية غير متاحة."}</p>
        {computed.ok && !computed.metrics.some(metric => metric.value !== null) &&
          <p className="mt-2 text-xs text-slate-600">يمكن حفظ المسودة الآن. أكمل المعالم المطلوبة لإظهار القياسات.</p>}
        {computed.ok ? <dl className="mt-2 text-xs">{computed.metrics.filter(metric => metric.value !== null || metric.key === "WITS_MM").map(metric =>
          <div key={metric.key} className="flex justify-between gap-1 border-t py-1">
            <dt>{metric.labelAr}</dt>
            {metric.value === null ? <dd className="text-slate-700">غير متاح. {metric.interpretation}</dd> :
              <dd dir="ltr">{metric.value} {metric.unit}</dd>}
          </div>)}</dl> : <p className="mt-2 text-xs text-slate-600">حدد المعالم المطلوبة لإظهار القيم.</p>}
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="مسودات الصورة السابقة">
      <button type="button" disabled={!canDraw || busy} onClick={() => restore(undefined)}
        className="inline-flex items-center gap-1 rounded border px-2 py-1"><RotateCcw className="size-3" /> بدء رسم جديد</button>
      {saved.map(value => <button type="button" disabled={busy} key={value.id} onClick={() => restore(value)}
        className="rounded border px-2 py-1">فتح مسودة {value.version}</button>)}
    </div>
  </div>;
}
