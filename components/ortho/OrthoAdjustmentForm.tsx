"use client";

import { useRef, useState } from "react";
import {
  ELASTIC_LABEL, nextAdjustmentDate, usesArchwires,
  type ElasticClass,
} from "@/lib/ortho";
import {
  PHOTO_STAGE_LABEL, PHOTO_VIEW_LABEL, fullPhotoSetCheck, savedFullPhotoSetHistory,
  suggestPhotoStage, type PhotoStage, type PhotoView,
} from "@/lib/ortho-photos";
import {
  suggestNextArchwire,
  TIGHTENING_AUX_CHIPS,
  TIGHTENING_COOPERATION_CHIPS,
  TIGHTENING_GUIDED_PHOTO_SLOTS,
  TIGHTENING_SESSION_TEMPLATES,
} from "@/lib/ortho-tightening-studio";
import { friendlyDateLong } from "@/lib/reminders";
import {
  ARCHWIRE_CATALOG,
  WIRE_ALLOY_LABELS,
  type WireAlloyGroup,
} from "./orthocore/data/orthoCatalog";
import { mayUpload, type OrthoCase, type QueuedPhoto } from "./patientOrthoHelpers";
import { UncertainWrite, useOrthoDraft } from "./patientOrthoLifecycle";

export function AdjustmentForm({ caseRow, today, wires, patientId, onSaved, onError }: {
  caseRow: OrthoCase; today: string; wires: { code: string }[]; patientId: number;
  onSaved: (result: {
    adjustmentId: number; caseId: number; doneOn: string;
    nextWeeks: number; photosUploaded: number; visitId: number | null;
  }) => void;
  onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft(`adjust:${caseRow.id}`, patientId, caseRow.id);
  const [doneOn, setDoneOn] = form.field("doneOn", today);
  // Recording a session must not advance either arch without an explicit selection.
  const [upperWire, setUpperWire] = form.field("upperWire", caseRow.upperWire ?? "");
  const [lowerWire, setLowerWire] = form.field("lowerWire", caseRow.lowerWire ?? "");
  const [manualUpperMode, setManualUpperMode] = useState(false);
  const [manualLowerMode, setManualLowerMode] = useState(false);
  const previousAdjustment = caseRow.adjustments[0] ?? null;
  // The baseline stores a description, not an elastic class. Never infer one from its text.
  const baselineElasticNote = previousAdjustment ? "" : caseRow.elastics?.trim() ?? "";
  const [elastics, setElastics] = form.field<ElasticClass | "">("elastics",
    previousAdjustment?.elastics ?? (baselineElasticNote ? "" : "none"),
  );
  const [elasticNote, setElasticNote] = form.field("elasticNote", previousAdjustment ? previousAdjustment.elasticNote ?? "" : baselineElasticNote);
  const [done, setDone] = form.field("done", "");
  // Keep the existing clinical note contract. Never copy these details from a previous visit.
  const detailLabels = ["نوع الزيارة", "مرحلة المصففات", "تفاصيل التفعيل", "الأجهزة المساعدة", "تعليمات المطاطات",
    "التعاون", "الأعراض أو الأعطال", "التغير منذ الجلسة السابقة", "خطة الزيارة القادمة", "تاريخ العودة المقترح", "ملاحظات التطور"];
  const [details, setDetails] = form.field<Record<string, string>>("visitDetails", {});
  const note = detailLabels.filter(label => details[label]?.trim())
    .map(label => label + " · " + details[label].trim()).join("\n");
  const [nextWeeks, setNextWeeks] = form.field("nextWeeks", String(previousAdjustment?.nextWeeks ?? 4));
  const saving = form.draft.busy;

  const [queue, setQueue] = form.field<QueuedPhoto[]>("queue", []);
  const [stage, setStage] = form.field<PhotoStage>("stage", () =>
    suggestPhotoStage({
      date: today, startDate: caseRow.startDate, phase: caseRow.phase,
      isFirstSession: caseRow.adjustments.length === 0,
    }),
  );
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const pendingPhotoViewRef = useRef<PhotoView | "">("");

  const addFiles = (files: FileList | null) => {
    if (!files || !form.editable() || !mayUpload(form.session)) return;
    const preselectedView = pendingPhotoViewRef.current;
    pendingPhotoViewRef.current = "";
    const added: QueuedPhoto[] = [];
    for (const file of Array.from(files)) {
      const mime = (file.type || "").toLowerCase();
      const name = (file.name || "").toLowerCase();
      const likelyImage =
        mime.startsWith("image/") ||
        ((mime === "" || mime === "application/octet-stream") &&
          /\.(?:jpe?g|png|webp|bmp|tiff?|avif|heic|heif)$/i.test(name));
      if (!likelyImage) continue;
      const preview = URL.createObjectURL(file); form.draft.urls.add(preview);
      added.push({ file, preview, view: preselectedView });
    }
    if (added.length > 0) setQueue((current) => [...current, ...added]);
  };

  const appendProcedureChip = (label: string) => {
    const trimmed = done.trim();
    if (trimmed.includes(label)) return;
    setDone(trimmed ? `${trimmed} · ${label}` : label);
  };

  const applySessionTemplate = (tplId: string) => {
    const tpl = TIGHTENING_SESSION_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    setDone(tpl.proceduresAr);
    if (tpl.upperWire) setUpperWire(tpl.upperWire);
    if (tpl.lowerWire) setLowerWire(tpl.lowerWire);
    if (tpl.elastics) setElastics(tpl.elastics);
    if (tpl.elasticNote !== undefined) setElasticNote(tpl.elasticNote);
    setNextWeeks(String(tpl.nextWeeks));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!elastics) {
      if (form.editable()) onError("اختر صنف المطاطات لهذه الجلسة؛ وصف خط الأساس لا يحدّد الصنف تلقائيًا.");
      return;
    }
    if (note.length > 300 || done.trim().length > 400) {
      if (form.editable()) onError("اختصر تفاصيل الجلسة إلى 300 حرف وما نُفّذ إلى 400 حرف لحفظ النص كاملاً.");
      return;
    }
    const operation = form.begin((caseRow.status === "active" || caseRow.status === "retention") &&
      form.session?.effectivePermissions?.canRecordOrthoAdjustment !== false &&
      (form.session?.role !== "doctor" || form.session.permissions?.blockOrthoDailyAdjustment !== true));
    if (!operation) return;
    const submittedPhotos = [...queue];
    onError(null);
    try {
      const response = await fetch(`/api/ortho/${caseRow.id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doneOn, phase: doneOn === today ? caseRow.phase : null, upperWire, lowerWire, elastics, elasticNote, done,
          ...(note ? { note } : {}), nextWeeks: Number(nextWeeks) || 4 }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) {
        if (response.status >= 500) form.uncertain();
        onError(payload?.message ?? "تعذّر التسجيل."); return;
      }
      const adjustmentId = payload?.id;
      if (!Number.isSafeInteger(adjustmentId) || adjustmentId <= 0) {
        form.uncertain(); onError("تم قبول الطلب دون مرجع شدّة يمكن التحقق منه. راجع السجل قبل أي محاولة جديدة."); return;
      }
      const visitId = Number.isInteger(payload?.visitId) && payload.visitId > 0 ? Number(payload.visitId) : null;
      let uploaded = 0; let failed = 0;
      for (const photo of submittedPhotos) {
        if (!form.current(operation)) return;
        // A refresh is not authority to start another command. Preserve the
        // queued files and the no-replay latch if the submitted chain is interrupted.
        if (!form.caseGranted() || !mayUpload(form.session)) {
          form.uncertain(); onError("سُجّلت الشدّة؛ توقف رفع الصور حتى مراجعة الصلاحية والسجل. لا تعِد تسجيل الشدّة."); return;
        }
        try {
          const uploadForm = new FormData();
          uploadForm.set("file", photo.file);
          uploadForm.set("kind", "photo");
          uploadForm.set("title", `صورة جلسة ${friendlyDateLong(doneOn)}`);
          uploadForm.set("takenOn", doneOn);
          uploadForm.set("orthoCaseId", String(caseRow.id));
          uploadForm.set("adjustmentId", String(adjustmentId));
          uploadForm.set("photoStage", stage);
          if (photo.view) uploadForm.set("photoView", photo.view);
          const upload = await fetch(`/api/patients/${patientId}/documents`, { method: "POST", body: uploadForm });
          if (!form.checkHeaders(upload, operation)) return;
          if (upload.ok) uploaded++; else failed++;
        } catch {
          if (!form.current(operation)) return;
          failed++;
        }
      }
      if (!form.current(operation)) return;
      if (failed > 0) onError(`رُفعت ${uploaded} صورة وفشل ${failed} — أعد المحاولة من المستندات.`);
      for (const photo of submittedPhotos) form.release(photo.preview);
      form.commit("queue", []);
      onSaved({ adjustmentId, caseId: caseRow.id, doneOn, nextWeeks: Number(nextWeeks) || 4, photosUploaded: uploaded, visitId });
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة تسجيل الشدّة. راجع السجل قبل تكرارها."); }
    } finally { form.finish(operation); }
  };

  const baseOptions = [...new Set([...wires.map((wire) => wire.code),
    upperWire, lowerWire, caseRow.upperWire, caseRow.lowerWire].filter(Boolean) as string[])];
  const baseOptionSet = new Set(baseOptions);
  const groupedCatalogWires = (Object.keys(WIRE_ALLOY_LABELS) as WireAlloyGroup[])
    .map((groupKey) => ({
      groupKey,
      label: WIRE_ALLOY_LABELS[groupKey].ar,
      items: ARCHWIRE_CATALOG.filter(
        (item) =>
          (caseRow.slot === "018" ? item.slots.includes("018") : item.slots.includes("022")) &&
          item.alloyGroup === groupKey &&
          !baseOptionSet.has(item.code),
      ),
    }))
    .filter((g) => g.items.length > 0);
  const options = [...baseOptions, ...groupedCatalogWires.flatMap((g) => g.items.map((i) => i.code))];
  const suggestedNextUpper = usesArchwires(caseRow.appliance) ? suggestNextArchwire(caseRow.slot, upperWire || caseRow.upperWire, options) : null;
  const suggestedNextLower = usesArchwires(caseRow.appliance) ? suggestNextArchwire(caseRow.slot, lowerWire || caseRow.lowerWire, options) : null;

  const savedPhotoHistory = savedFullPhotoSetHistory({
    patientId, orthoCaseId: caseRow.id, adjustments: caseRow.adjustments, today, asOfDate: doneOn,
    photosVisible: form.caseGranted() ? caseRow.photosVisible : undefined,
  });
  const fullSet = savedPhotoHistory.status === "ready" ? fullPhotoSetCheck({
    sessionDate: doneOn,
    startDate: caseRow.startDate,
    lastFullSetDate: savedPhotoHistory.latest?.takenOn ?? null,
    intervalMonths: 6,
    phase: caseRow.phase,
    // This is only the prospective queue; it never establishes saved history.
    capturedViews: queue.map((photo) => photo.view).filter((view): view is PhotoView => view !== ""),
  }) : null;

  return (
    <form onSubmit={submit} className="rounded-2xl border border-brand-orange bg-orange-50/50 p-4 shadow-xs space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-black text-slate-800">تسجيل شدّة وتعديل جديد</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="تطبيق قالب جلسة سريع"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) applySessionTemplate(e.target.value);
              e.target.value = "";
            }}
            className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-navy-900"
          >
            <option value="">⚡ تطبيق قالب جلسة سريع…</option>
            {TIGHTENING_SESSION_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>{tpl.nameAr}</option>
            ))}
          </select>
          {previousAdjustment ? (
            <button
              type="button"
              onClick={() => {
                if (previousAdjustment.done) setDone(previousAdjustment.done);
                if (previousAdjustment.elasticNote) setElasticNote(previousAdjustment.elasticNote);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              نسخ الجلسة السابقة
            </button>
          ) : null}
        </div>
      </div>
      <UncertainWrite draft={form.draft} />

      {usesArchwires(caseRow.appliance) ? (
        <div className="mb-2 flex flex-wrap gap-2">
          <div className="min-w-[11rem] flex-1 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="block text-[10px] font-bold text-slate-500">
                السلك العلوي {caseRow.upperWire ? `(الحالي ${caseRow.upperWire})` : ""}
              </span>
              <button
                type="button"
                onClick={() => setManualUpperMode((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold border transition-colors ${
                  manualUpperMode
                    ? "border-navy-800 bg-navy-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {manualUpperMode ? "📋 القائمة" : "✏️ يدوي"}
              </button>
            </div>
            {manualUpperMode ? (
              <input
                type="text"
                value={upperWire}
                maxLength={64}
                onChange={(event) => setUpperWire(event.target.value)}
                aria-label="إدخال السلك العلوي يدويًا"
                placeholder="اكتب السلك يدويًا (مثال: 0.016×0.022 BioForce)"
                dir="ltr"
                className="w-full rounded-lg border border-navy-400 bg-white px-2 py-1.5 text-xs font-mono"
              />
            ) : (
              <select
                value={upperWire}
                onChange={(event) => {
                  if (event.target.value === "__manual__") {
                    setManualUpperMode(true);
                    return;
                  }
                  setUpperWire(event.target.value);
                }}
                aria-label="السلك العلوي"
                dir="ltr"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"
              >
                <option value="">— بلا تغيير —</option>
                {baseOptions.map((code) => <option key={code} value={code}>{code}</option>)}
                {groupedCatalogWires.map((group) => (
                  <optgroup key={group.groupKey} label={group.label}>
                    {group.items.map((item) => (
                      <option key={item.code} value={item.code} title={item.indicationAr}>
                        {item.code}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__manual__">✏️ إدخال سلك مخصّص يدويًا…</option>
              </select>
            )}
            {suggestedNextUpper && suggestedNextUpper !== upperWire && (
              <button
                type="button"
                onClick={() => {
                  setUpperWire(suggestedNextUpper);
                  setManualUpperMode(false);
                }}
                className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
              >
                ترقية مقترحة: <span dir="ltr" className="font-mono">{suggestedNextUpper}</span>
              </button>
            )}
          </div>
          <div className="min-w-[11rem] flex-1 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="block text-[10px] font-bold text-slate-500">
                السلك السفلي {caseRow.lowerWire ? `(الحالي ${caseRow.lowerWire})` : ""}
              </span>
              <button
                type="button"
                onClick={() => setManualLowerMode((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold border transition-colors ${
                  manualLowerMode
                    ? "border-navy-800 bg-navy-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {manualLowerMode ? "📋 القائمة" : "✏️ يدوي"}
              </button>
            </div>
            {manualLowerMode ? (
              <input
                type="text"
                value={lowerWire}
                maxLength={64}
                onChange={(event) => setLowerWire(event.target.value)}
                aria-label="إدخال السلك السفلي يدويًا"
                placeholder="اكتب السلك يدويًا (مثال: 0.017×0.025 Gummetal)"
                dir="ltr"
                className="w-full rounded-lg border border-navy-400 bg-white px-2 py-1.5 text-xs font-mono"
              />
            ) : (
              <select
                value={lowerWire}
                onChange={(event) => {
                  if (event.target.value === "__manual__") {
                    setManualLowerMode(true);
                    return;
                  }
                  setLowerWire(event.target.value);
                }}
                aria-label="السلك السفلي"
                dir="ltr"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono"
              >
                <option value="">— بلا تغيير —</option>
                {baseOptions.map((code) => <option key={code} value={code}>{code}</option>)}
                {groupedCatalogWires.map((group) => (
                  <optgroup key={group.groupKey} label={group.label}>
                    {group.items.map((item) => (
                      <option key={item.code} value={item.code} title={item.indicationAr}>
                        {item.code}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__manual__">✏️ إدخال سلك مخصّص يدويًا…</option>
              </select>
            )}
            {suggestedNextLower && suggestedNextLower !== lowerWire && (
              <button
                type="button"
                onClick={() => {
                  setLowerWire(suggestedNextLower);
                  setManualLowerMode(false);
                }}
                className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
              >
                ترقية مقترحة: <span dir="ltr" className="font-mono">{suggestedNextLower}</span>
              </button>
            )}
          </div>
        </div>
      ) : null}

      {baselineElasticNote ? (
        <p role="status" data-testid="adjustment-baseline-elastics"
          className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
          وصف المطاطات المحفوظ في خط الأساس: {baselineElasticNote}.
          اختر الصنف لهذه الجلسة، أو «بلا مطاطات» إذا لم تعد تُستخدم. لا يُستنتج الصنف من الوصف.
        </p>
      ) : null}
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[8rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">المطاطات</span>
          <select value={elastics} onChange={(event) => {
            const value = event.target.value as ElasticClass | "";
            setElastics(value);
            if (value === "none") setElasticNote("");
          }}
            aria-label="صنف المطاطات" required
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {baselineElasticNote ? <option value="">— اختر الصنف دون تغيير الوصف المحفوظ —</option> : null}
            {(Object.keys(ELASTIC_LABEL) as ElasticClass[]).map((value) => (
              <option key={value} value={value}>{ELASTIC_LABEL[value]}</option>
            ))}
          </select>
        </label>
        {elastics !== "none" || elasticNote ? (
          <label className="min-w-[9rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">وصف المطاطات</span>
            <input value={elasticNote} onChange={(event) => setElasticNote(event.target.value)}
              aria-label="وصف المطاطات" placeholder="3/16 خفيفة — ليلًا"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
          </label>
        ) : null}
      </div>

      <label className="mb-1 block">
        <span className="mb-1 block text-[10px] font-bold text-slate-500">ما نُفّذ</span>
        <input value={done} onChange={(event) => setDone(event.target.value)}
          aria-label="ما نُفّذ في الشدّة" placeholder="تبديل السلك وربط الأربطة وتثبيت المطاطات"
          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs" />
      </label>

      <details className="mb-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
        <summary className="cursor-pointer text-xs font-bold text-navy-900">تفاصيل الجلسة والمتابعة</summary>
        <p className="my-2 text-xs text-slate-600">تُحفظ البنود المعبأة في ملاحظة الشدّة. تاريخ العودة المقترح لا يحجز موعدًا.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {detailLabels.map(label => <label key={label} className="text-xs text-slate-700">
            {label}
            <input type={label === "تاريخ العودة المقترح" ? "date" : "text"} aria-label={label}
              value={details[label] ?? ""} maxLength={300}
              onChange={event => setDetails({ ...details, [label]: event.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5" />
          </label>)}
        </div>
        <p aria-live="polite" className={note.length > 300 ? "text-xs text-red-700" : "text-xs text-slate-600"}>
          {note.length} من 300 حرف مع العناوين
        </p>
      </details>
      {/* Classic Chairside Quick-Procedure, Auxiliaries & Cooperation Chips (collapsible to preserve compact mobile viewport) */}
      <details className="mb-1.5 rounded-xl border border-slate-200 bg-white/90 px-2.5 py-1.5">
        <summary className="cursor-pointer text-[10px] font-bold text-slate-600">
          إجراءات ومساعدات وتعاون سريعة (انقر للفتح والإضافة إلى «ما نُفّذ»)
        </summary>
        <div className="mt-1.5 space-y-1.5">
          <div className="flex flex-wrap gap-1">
            {TIGHTENING_AUX_CHIPS.map((chip) => {
              const active = done.includes(chip.label);
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => appendProcedureChip(chip.label)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? "border-navy-800 bg-navy-900 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  + {chip.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
            {TIGHTENING_COOPERATION_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => appendProcedureChip(chip.label)}
                className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${chip.tone}`}
              >
                + {chip.label}
              </button>
            ))}
          </div>
        </div>
      </details>

      {/* صور الجلسة */}
      <div className="mb-2 rounded-xl border border-slate-200 bg-white p-3">
        <p className="mb-1.5 text-xs font-black text-slate-700">📷 صور الجلسة والكاميرا</p>
        {caseRow.photosVisible === false ? (
          <p role="status" className="mb-1.5 text-[10px] text-slate-600">
            صور الجلسات السابقة محجوبة حسب صلاحياتك؛ لا يمكن تقييم اكتمال التوثيق الصوري.
          </p>
        ) : null}
        {savedPhotoHistory.status === "unknown" && caseRow.photosVisible !== false ? (
          <p role="status" data-testid="ortho-photo-history-unknown" className="mb-1.5 text-[10px] text-slate-600">
            تعذّر تأكيد اكتمال مجموعات الصور المحفوظة من البيانات المتاحة؛ لا يعني ذلك عدم وجود صور.
          </p>
        ) : null}
        {queue.length > 0 ? (
          <p data-testid="ortho-photo-queue-preview" className="mb-1.5 text-[10px] text-slate-500">
            الصور المختارة معاينة فقط؛ لا تُعد مجموعة محفوظة حتى تظهر في السجل بعد نجاح الرفع.
          </p>
        ) : null}
        {fullSet?.required ? (
          <p className="mb-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800">
            {fullSet.reason}
            {fullSet.missingViews.length > 0 ? ` — ناقص: ${fullSet.missingViews.map((view) => PHOTO_VIEW_LABEL[view]).join("، ")}` : ""}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={saving || form.draft.uncertain || !mayUpload(form.session)} onClick={() => { if (form.editable() && mayUpload(form.session)) { pendingPhotoViewRef.current = ""; cameraInput.current?.click(); } }}
            className="min-w-[10rem] flex-1 rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white hover:bg-navy-900">
            📷 التقط بالكاميرا الآن
          </button>
          <button type="button" disabled={saving || form.draft.uncertain || !mayUpload(form.session)} onClick={() => { if (form.editable() && mayUpload(form.session)) { pendingPhotoViewRef.current = ""; galleryInput.current?.click(); } }}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50">
            اختيار من المعرض
          </button>
        </div>

        {/* Classic Chairside Guided Photo View Capture Slots (single-line scroll on mobile) */}
        <div className="mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[10px] font-bold text-slate-500">التقاط موجّه:</span>
          {TIGHTENING_GUIDED_PHOTO_SLOTS.map((slotItem) => {
            const captured = queue.some((q) => q.view === slotItem.view);
            return (
              <button
                key={slotItem.view}
                type="button"
                disabled={saving || form.draft.uncertain || !mayUpload(form.session)}
                onClick={() => {
                  if (form.editable() && mayUpload(form.session)) {
                    pendingPhotoViewRef.current = slotItem.view;
                    cameraInput.current?.click();
                  }
                }}
                className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                  captured
                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {captured ? "✓ " : "📷 "}
                {slotItem.label}
              </button>
            );
          })}
        </div>

        <input ref={cameraInput} type="file" accept="image/*" capture="environment"
          aria-label="كاميرا الجلسة" className="sr-only"
          onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
        <input ref={galleryInput} type="file" accept="image/*" multiple
          aria-label="اختيار صور" className="sr-only"
          onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />

        <label className="mt-2 block">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">دور الصور المرفوعة</span>
          <select value={stage} onChange={(event) => setStage(event.target.value as PhotoStage)}
            aria-label="دور صور الجلسة"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(PHOTO_STAGE_LABEL) as PhotoStage[]).map((value) => (
              <option key={value} value={value}>{PHOTO_STAGE_LABEL[value]}</option>
            ))}
          </select>
        </label>

        {queue.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {queue.map((photo, index) => (
              <li key={photo.preview} className="flex items-center gap-2 rounded-lg bg-slate-50 p-1.5">
                <img src={photo.preview} alt="صورة الجلسة" className="h-12 w-12 rounded-lg object-cover" />
                <select value={photo.view}
                  onChange={(event) => {
                    const view = event.target.value as PhotoView | "";
                    setQueue((current) => current.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, view } : row));
                  }}
                  aria-label="وجه الصورة"
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px]">
                  <option value="">— وجه الصورة (اختياري) —</option>
                  {(Object.keys(PHOTO_VIEW_LABEL) as PhotoView[]).map((view) => (
                    <option key={view} value={view}>{PHOTO_VIEW_LABEL[view]}</option>
                  ))}
                </select>
                <button type="button"
                  onClick={() => {
                    if (!form.editable()) return;
                    form.release(photo.preview);
                    setQueue((current) => current.filter((_, rowIndex) => rowIndex !== index));
                  }}
                  className="text-[11px] font-bold text-red-500">حذف</button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">تاريخ الشدّة</span>
          <input type="date" value={doneOn} onChange={(event) => setDoneOn(event.target.value)}
            aria-label="تاريخ الشدّة"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
        <label className="w-36">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">القادمة بعد (أسابيع)</span>
          <input value={nextWeeks} onChange={(event) => setNextWeeks(event.target.value)}
            aria-label="أسابيع حتى الشدّة القادمة" inputMode="numeric" dir="ltr"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono" />
        </label>
        <div className="flex flex-wrap items-end gap-1 pb-0.5">
          {([2, 3, 4, 6, 8] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setNextWeeks(String(w))}
              className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${
                nextWeeks === String(w)
                  ? "border-navy-800 bg-navy-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              {w} أ
            </button>
          ))}
        </div>
      </div>

      <p className="mb-2 text-[10px] text-slate-500">
        الموعد المقترح: {friendlyDateLong(nextAdjustmentDate(doneOn, Number(nextWeeks) || 4))}
      </p>

      <button type="submit" disabled={saving || form.draft.uncertain}
        className="w-full rounded-xl bg-brand-orange py-2.5 text-xs font-black text-white hover:bg-amber-600 disabled:opacity-50">
        {saving ? "جارٍ الحفظ والرفع…" : "احفظ الشدّة والصور"}
      </button>
    </form>
  );
}
