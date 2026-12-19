"use client";

import React, { useMemo, useState } from "react";
import { Columns2, X } from "lucide-react";
import { ADJUSTMENT_PHOTO_VIEWS, CAPTURE_PHASES } from "@/lib/ortho-adjustment-photos";
import { tr } from "../i18n/translations";
import type { Language, TreatmentSession } from "../types/ortho";
import type { AdjustmentMediaRecord } from "./AdjustmentPhotoCapturePanel";

export type ComparableSession = TreatmentSession & {
  performingDoctor?: string;
  visitId?: number | null;
};

interface AdjustmentCompareModalProps {
  open: boolean;
  sessions: ComparableSession[];
  media: AdjustmentMediaRecord[];
  initialLeftSessionId?: string;
  lang: Language;
  onClose: () => void;
}

export const AdjustmentCompareModal: React.FC<AdjustmentCompareModalProps> = ({
  open,
  sessions,
  media,
  initialLeftSessionId,
  lang,
  onClose,
}) => {
  const defaultLeftId = initialLeftSessionId || sessions[0]?.id || "";
  const defaultRightId =
    sessions.find((s) => s.id !== defaultLeftId)?.id || defaultLeftId;

  const [leftId, setLeftId] = useState<string | null>(null);
  const [rightId, setRightId] = useState<string | null>(null);
  const [viewFilter, setViewFilter] = useState<string>("all");

  const sessionMediaMap = useMemo(() => {
    const map = new Map<string, AdjustmentMediaRecord[]>();
    for (const s of sessions) {
      const idSet = new Set(s.photoIds || []);
      const list = media.filter((m) => idSet.has(m.id) || m.sessionId === s.id);
      map.set(s.id, list);
    }
    return map;
  }, [sessions, media]);

  if (!open) return null;

  const effectiveLeftId = leftId ?? defaultLeftId;
  const effectiveRightId = rightId ?? defaultRightId;
  const leftSession = sessions.find((s) => s.id === effectiveLeftId) || sessions[0];
  const rightSession = sessions.find((s) => s.id === effectiveRightId) || sessions[1] || sessions[0];

  const getFiltered = (ses: ComparableSession | undefined) => {
    if (!ses) return [];
    const list = sessionMediaMap.get(ses.id) || [];
    return viewFilter === "all" ? list : list.filter((m) => m.viewType === viewFilter);
  };

  const leftPhotos = getFiltered(leftSession);
  const rightPhotos = getFiltered(rightSession);

  const renderColumn = (
    ses: ComparableSession | undefined,
    photos: AdjustmentMediaRecord[],
    selectedId: string,
    onSelect: (id: string) => void,
    label: string,
  ) => (
    <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-3">
      <div className="space-y-1.5">
        <label className="text-[11px] font-bold text-slate-600">{label}</label>
        <select
          aria-label={label}
          value={selectedId}
          onChange={(e) => onSelect(e.target.value)}
          className="w-full px-2.5 py-2 text-xs font-semibold border border-slate-200 rounded-lg bg-white"
        >
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              #{s.visitNumber} · {s.date} · {s.clinician} ({(sessionMediaMap.get(s.id) || []).length}{" "}
              {tr(lang, "صور", "photos")})
            </option>
          ))}
        </select>
      </div>

      {ses ? (
        <div className="p-2.5 bg-white border border-slate-100 rounded-lg text-[11px] text-slate-700 flex flex-wrap items-center gap-3">
          <span className="font-mono font-bold text-slate-900">#{ses.visitNumber}</span>
          <span className="font-mono">{ses.date}</span>
          <span>{ses.performingDoctor || ses.clinician}</span>
          {ses.visitId ? <span className="font-mono text-slate-500">Visit #{ses.visitId}</span> : null}
          <span className="font-mono text-blue-700">
            U: {ses.archwireUpper || "—"} / L: {ses.archwireLower || "—"}
          </span>
        </div>
      ) : null}

      {photos.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400 bg-white border border-dashed border-slate-200 rounded-lg">
          {tr(
            lang,
            "لا توجد صور مرتبطة بهذه الجلسة ضمن هذا الفلتر.",
            "No photos attached to this session for the selected view.",
          )}
        </div>
      ) : (
        <div className="space-y-3 max-h-[56vh] overflow-y-auto pe-1">
          {photos.map((m) => {
            const viewLabel = ADJUSTMENT_PHOTO_VIEWS.find((v) => v.id === m.viewType);
            const phaseLabel = CAPTURE_PHASES.find((p) => p.id === m.capturePhase);
            return (
              <div key={m.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <img
                  src={m.derivedUrl || m.originalUrl}
                  alt={m.title}
                  className="w-full max-h-64 object-contain bg-slate-950"
                />
                <div className="p-2.5 text-[11px] space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold text-slate-900">
                      {viewLabel ? (lang === "ar" ? viewLabel.ar : viewLabel.en) : m.viewType}
                    </span>
                    {phaseLabel ? (
                      <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-900 font-semibold">
                        {lang === "ar" ? phaseLabel.ar : phaseLabel.en}
                      </span>
                    ) : null}
                  </div>
                  {m.notes ? <p className="text-slate-600">{m.notes}</p> : null}
                  <div className="text-[10px] font-mono text-slate-400">
                    {m.capturedAt ? m.capturedAt.slice(0, 19).replace("T", " ") : m.captureDate} ·{" "}
                    {m.capturedByName || m.source}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr(lang, "مقارنة صور الشدّات بين جلستين", "Side-by-Side Adjustment Session Comparison")}
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
    >
      <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Columns2 className="w-4 h-4 text-orange-400" />
            <span>{tr(lang, "مقارنة صور الشدّات بين جلستين", "Side-by-Side Adjustment Session Comparison")}</span>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label={tr(lang, "تصفية حسب الزاوية", "Filter by clinical view")}
              value={viewFilter}
              onChange={(e) => setViewFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 border border-slate-700 text-white"
            >
              <option value="all">{tr(lang, "كل الزوايا", "All Clinical Views")}</option>
              {ADJUSTMENT_PHOTO_VIEWS.map((v) => (
                <option key={v.id} value={v.id}>
                  {lang === "ar" ? v.ar : v.en}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr(lang, "إغلاق", "Close")}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4 overflow-y-auto">
          {renderColumn(
            leftSession,
            leftPhotos,
            leftSession?.id || "",
            setLeftId,
            tr(lang, "الجلسة الأولى (الأحدث / الحالية)", "Session A"),
          )}
          {renderColumn(
            rightSession,
            rightPhotos,
            rightSession?.id || "",
            setRightId,
            tr(lang, "الجلسة الثانية (للمقارنة)", "Session B (Comparison)"),
          )}
        </div>
      </div>
    </div>
  );
};
