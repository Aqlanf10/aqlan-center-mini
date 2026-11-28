"use client";

import React, { useEffect, useRef, useState } from "react";
import type { PresentationDeck } from "@/lib/ortho-case-presentation";
import { tr } from "../../i18n/translations";
import { caseReportSections, downloadCaseReport, requestCaseReport } from "../../services/pptxExport";
import type { Language, MediaRecord } from "../../types/ortho";
import { PrintView, type ReportPhoto } from "../PrintView";

export function ReportsTab({ patientId, orthoCaseId, media, lang, canPrint, canExport }: {
  patientId: number;
  orthoCaseId: number | null;
  media: MediaRecord[];
  lang: Language;
  canPrint: boolean;
  canExport: boolean;
}) {
  const [selection, setSelection] = useState<string[]>([]);
  const [sections, setSections] = useState<string[]>(() => caseReportSections.map(section => section.id));
  const [reportLanguage, setReportLanguage] = useState<Language>(lang);
  const [preview, setPreview] = useState<{ deck: PresentationDeck; photos: ReportPhoto[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const photos: ReportPhoto[] = media.flatMap(item => {
    const match = /^\/api\/documents\/([1-9]\d*)$/.exec(item.originalUrl);
    return match && item.orthoCaseId === orthoCaseId && (item.mediaKind === "photo" || item.mediaKind === "radiograph")
      ? [{ id: `doc-${match[1]}`, title: item.title, url: item.originalUrl }] : [];
  });
  const selected = photos.filter(photo => selection.includes(photo.id));

  async function generate(format: "pptx" | "pdf") {
    if (orthoCaseId === null || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await requestCaseReport({
        patientId, orthoCaseId, lang: reportLanguage,
        selectedMediaIds: selected.map(photo => photo.id),
        selectedSlideIds: [...sections, ...(selected.length ? ["selected_photos"] : [])],
      }, format, controller.signal);
      if (format === "pptx") {
        const blob = await response.blob();
        if (!controller.signal.aborted) downloadCaseReport(blob, orthoCaseId);
      } else {
        const data = await response.json() as {
          deck: PresentationDeck;
          selectedPhotoDocumentIds?: number[];
          selectedPhotos?: { documentId: number; displayDocumentId: number }[];
        };
        if (!data.deck || !Array.isArray(data.deck.slides)) throw new Error(tr(lang, "تعذّر التحقق من العرض.", "The presentation could not be verified."));
        const verified = new Set(data.selectedPhotoDocumentIds ?? []);
        const mappings = new Map((data.selectedPhotos ?? []).filter(row => verified.has(row.documentId)
          && Number.isSafeInteger(row.displayDocumentId) && row.displayDocumentId > 0)
          .map(row => [`doc-${row.documentId}`, row.displayDocumentId]));
        const printable = selected.flatMap(photo => {
          const displayDocumentId = mappings.get(photo.id);
          return displayDocumentId ? [{ ...photo, url: `/api/documents/${displayDocumentId}` }] : [];
        });
        if (!controller.signal.aborted) setPreview({ deck: data.deck, photos: printable });
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : tr(lang, "تعذّر إعداد عرض الحالة.", "Could not prepare the case presentation."));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }

  if (orthoCaseId === null) return <p>{tr(lang, "اختر حالة تقويم لإعداد العرض.", "Select an orthodontic case to prepare a presentation.")}</p>;
  return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
    <h3 className="font-bold">{tr(lang, "عرض حالة التقويم", "Orthodontic case presentation")} #{orthoCaseId}</h3>
    <fieldset disabled={busy} className="space-y-4">
      <label className="flex items-center gap-2 text-sm">{tr(lang, "لغة العرض", "Presentation language")}
        <select value={reportLanguage} onChange={e => setReportLanguage(e.target.value as Language)} className="rounded border px-2 py-1">
          <option value="ar">العربية</option><option value="en">English</option>
        </select>
      </label>
      <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="mb-2 font-semibold">{tr(lang, "أقسام العرض", "Presentation sections")}</legend>
        {caseReportSections.map(section => <label key={section.id} className="flex items-center gap-1">
          <input type="checkbox" checked={sections.includes(section.id)} onChange={e => setSections(e.target.checked
            ? [...sections, section.id] : sections.filter(id => id !== section.id))} />{section[lang]}
        </label>)}
      </fieldset>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold">{tr(lang, "صور الحالة المضمّنة في العرض", "Case photos included in the presentation")}</h4>
          <button type="button" disabled={!photos.length} className="text-xs underline" onClick={() => setSelection(
            selected.length === photos.length ? [] : photos.map(photo => photo.id))}>
            {selected.length ? tr(lang, "تحديد/إلغاء الكل", "Toggle all") : tr(lang, "تحديد الكل", "Select all")}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {photos.map(photo => <button key={photo.id} type="button" aria-pressed={selection.includes(photo.id)}
            onClick={() => setSelection(selection.includes(photo.id) ? selection.filter(id => id !== photo.id) : [...selection, photo.id])}
            className="rounded-lg border p-2 text-xs aria-pressed:border-teal-700 aria-pressed:bg-teal-50">
            <img src={photo.url} alt={photo.title} className="h-16 w-full object-cover" />{photo.title}
          </button>)}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {canPrint && <button type="button" disabled={!sections.length && !selected.length} className="rounded border px-3 py-2 text-sm" onClick={() => void generate("pdf")}>
          {tr(lang, "معاينة الطباعة / PDF", "Print preview / PDF")}</button>}
        {canExport && <button type="button" disabled={!sections.length && !selected.length} className="rounded bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => void generate("pptx")}>
          {tr(lang, "تصدير عرض حالة (.pptx)", "Export PowerPoint (.pptx)")}</button>}
      </div>
    </fieldset>
    {busy && <p role="status">{tr(lang, "جارٍ إعداد العرض…", "Preparing presentation…")}</p>}
    {error && <p role="alert" className="text-red-800">{error}</p>}
    {preview && canPrint && <PrintView deck={preview.deck} photos={preview.photos} lang={reportLanguage} onClose={() => setPreview(null)} />}
  </section>;
}
