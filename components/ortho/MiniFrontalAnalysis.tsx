"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PHOTO_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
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
  const [first, setFirst] = useState<Point2D | null>(() => drafts[0]?.calibration?.first ?? null);
  const [second, setSecond] = useState<Point2D | null>(() => drafts[0]?.calibration?.second ?? null);
  const [mm, setMm] = useState(() => String(drafts[0]?.calibration?.measuredMm ?? ""));
  const [reference, setReference] = useState(() => drafts[0]?.calibration?.reference ?? "");
  const [active, setActive] = useState<FrontalChoice>("Tr");
  const [image, setImage] = useState<"loading" | "ready" | "invalid">("loading");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const canPlace = canEdit && !busy && image === "ready";
  useEffect(() => register(() => !locked.current && (!dirty ||
    window.confirm("لم تُحفظ التعديلات على هذه الصورة. هل تريد مغادرتها؟"))), [dirty, register]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [busy, dirty]);

  function mark(point: Point2D) {
    if (!canPlace) return;
    if (active === "reference-start") { setFirst(point); setActive("reference-end"); }
    else if (active === "reference-end") { setSecond(point); setActive("Tr"); }
    else setLandmarks(prior => ({ ...prior, [active]: point }));
    setDirty(true); setMessage(""); setError("");
  }
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  function place(event: PointerEvent<HTMLDivElement>) {
    if (!canPlace || event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    event.currentTarget.focus();
    mark({ x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) });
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

  async function save() {
    if (!canPlace || locked.current || !dirty || !preview?.ok) return;
    locked.current = true; setBusy(true); setError(""); setMessage("");
    try { await onSave(input); setDirty(false); setMessage("حُفظت المسودة وتحقق فتحها على هذه الصورة."); }
    catch (err) { setError(err instanceof Error ? err.message : "تعذّر حفظ مسودة الصورة."); }
    finally { locked.current = false; setBusy(false); }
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
    <div className="min-w-0">
      {canEdit && <p className="mb-1 text-xs text-slate-600">اختر معلمًا ثم اضغط الصورة. بلوحة المفاتيح: Enter يضع نقطة أولية والأسهم تحرّكها.</p>}
      <div dir="ltr" data-testid="mini-frontal-raster" aria-label="صورة تحديد معالم الوجه"
        tabIndex={canPlace ? 0 : undefined} onPointerDown={place} onKeyDown={nudge}
        className="relative w-full select-none rounded bg-slate-900 focus-visible:outline" style={{ aspectRatio: `${photo.width} / ${photo.height}`, cursor: canPlace ? "crosshair" : "default" }}>
        {/* Exact natural raster is checked before input; optimizing could rescale it. */}
        <img src={`/api/documents/${photo.documentId}`} alt={photo.title} draggable={false} className="pointer-events-none absolute inset-0 size-full rounded"
          onError={() => setImage("invalid")} onLoad={e => setImage(e.currentTarget.naturalWidth === photo.width &&
            e.currentTarget.naturalHeight === photo.height ? "ready" : "invalid")} />
        <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${photo.width} ${photo.height}`} aria-hidden="true">
          {Object.entries(landmarks).map(([key,p]) => <circle key={key} data-landmark={key} cx={p.x * photo.width} cy={p.y * photo.height}
            r={Math.max(2, photo.width / 170)} fill={active === key ? "#67e8f9" : "#fb923c"} stroke="#111827" />)}
          {first && second && <line x1={first.x * photo.width} y1={first.y * photo.height} x2={second.x * photo.width}
            y2={second.y * photo.height} stroke="#4ade80" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      {image === "invalid" && <p role="alert" className="mt-2 text-sm text-rose-800">تعذّر عرض الصورة بأبعادها المسجلة. القياس والحفظ متوقفان.</p>}
    </div>
    <div className="space-y-2 text-sm">
      <p className="font-semibold">{dirty ? "معاينة قبل الحفظ" : latest ? "آخر مسودة محفوظة لهذه الصورة" : "القياسات"}</p>
      {metrics.length > 0 ? <dl className="space-y-1">{metrics.map(m => <div key={m.key} data-metric={m.key}>
        <dt>{m.labelAr}</dt><dd className="font-medium">{m.value === null ? reasons[m.unavailable ?? "geometry"] : <><bdi>{m.value}</bdi> {m.unit}</>}</dd>
      </div>)}</dl> : <p className="text-slate-600">{hasReference && !calibration ? "حدد نقطتي المرجع وأدخل المسافة والوصف، أو أزل المعايرة." : "حدد المعالم المطلوبة ليظهر القياس."}</p>}
      {canEdit && <button type="button" onClick={() => void save()} disabled={!canPlace || !dirty || !preview?.ok}
        className="rounded bg-slate-900 px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? "جارٍ التحقق من الحفظ…" : "حفظ مسودة صورة الوجه"}</button>}
      {message && <p role="status">{message}</p>}{error && <p role="alert" className="text-rose-800">{error}</p>}
    </div>
  </div>;
}
