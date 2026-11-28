"use client";

import React from "react";
import { createPortal } from "react-dom";
import type { PresentationDeck } from "@/lib/ortho-case-presentation";
import { tr } from "../i18n/translations";
import type { Language } from "../types/ortho";

export interface ReportPhoto { id: string; title: string; url: string }

export function PrintView({ deck, photos, lang, onClose }: {
  deck: PresentationDeck;
  photos: ReportPhoto[];
  lang: Language;
  onClose: () => void;
}) {
  return createPortal(
    <div id="ortho-case-print" role="dialog" aria-modal="true" aria-label={tr(lang, "معاينة الطباعة", "Print preview")}
      dir={lang === "ar" ? "rtl" : "ltr"} className="fixed inset-0 z-50 overflow-auto bg-white p-6 text-slate-900">
      <style>{`@media print {
        body > :not(#ortho-case-print) { display: none !important; }
        #ortho-case-print { position: static !important; overflow: visible !important; padding: 0; }
        #ortho-case-print figure { break-inside: avoid; }
      }`}</style>
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex gap-3 print:hidden">
          <button type="button" className="rounded bg-slate-900 px-4 py-2 text-white" onClick={() => window.print()}>{tr(lang, "طباعة", "Print")}</button>
          <button type="button" className="rounded border px-4 py-2" onClick={onClose}>{tr(lang, "إغلاق", "Close")}</button>
        </div>
        <h1 className="text-xl font-bold">{deck.clinicName}</h1>
        <p>{deck.displayPatientLabel}</p>
        {deck.slides.map(slide => (
          <section key={slide.id} className="mt-5 border-t pt-3">
            <h2 className="font-bold">{slide.titleAr}</h2>
            {slide.subtitleAr && <p>{slide.subtitleAr}</p>}
            <ul className="list-inside list-disc">{slide.bulletsAr.map((line, i) => <li key={i}>{line}</li>)}</ul>
          </section>
        ))}
        {photos.map(photo => <figure key={photo.id} className="mt-5">
          <img src={photo.url} alt={photo.title} className="max-h-80 object-contain" />
          <figcaption>{photo.title}</figcaption>
        </figure>)}
      </div>
    </div>, document.body);
}
