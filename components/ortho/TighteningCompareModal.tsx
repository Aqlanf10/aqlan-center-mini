"use client";

import { useMemo, useState } from "react";
import { Columns2, X } from "lucide-react";
import { PHOTO_VIEW_LABEL, type PhotoView } from "@/lib/ortho-photos";

export interface ComparableSessionPhoto {
  id: number;
  title: string;
  photoView: string | null;
}

export interface ComparableAdjustmentSession {
  id: number;
  sessionNumber: number;
  doneOn: string;
  recordedBy: string;
  upperWire: string | null;
  lowerWire: string | null;
  photos: ComparableSessionPhoto[];
}

interface TighteningCompareModalProps {
  open: boolean;
  sessions: ComparableAdjustmentSession[];
  initialCurrentId: number | null;
  onClose: () => void;
}

export function TighteningCompareModal({
  open,
  sessions,
  initialCurrentId,
  onClose,
}: TighteningCompareModalProps) {
  const defaultCurrent = initialCurrentId ?? sessions[0]?.id ?? null;
  const defaultPrev = sessions.find((s) => s.id !== defaultCurrent)?.id ?? defaultCurrent;

  const [currentId, setCurrentId] = useState<number | null>(defaultCurrent);
  const [previousId, setPreviousId] = useState<number | null>(defaultPrev);
  const [viewFilter, setViewFilter] = useState<string>("all");

  const currentSession = useMemo(
    () => sessions.find((s) => s.id === (currentId ?? defaultCurrent)) ?? sessions[0] ?? null,
    [sessions, currentId, defaultCurrent],
  );
  const previousSession = useMemo(
    () => sessions.find((s) => s.id === (previousId ?? defaultPrev)) ?? sessions[1] ?? sessions[0] ?? null,
    [sessions, previousId, defaultPrev],
  );

  if (!open || !currentSession) return null;

  const filterPhotos = (photos: ComparableSessionPhoto[]) =>
    viewFilter === "all" ? photos : photos.filter((p) => (p.photoView ?? "extra") === viewFilter);

  const renderColumn = (heading: string, session: ComparableAdjustmentSession | null) => {
    if (!session) return null;
    const filtered = filterPhotos(session.photos);
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-900">
            {heading} · شدّة #{session.sessionNumber} ({session.doneOn})
          </span>
          <span className="font-mono text-[11px] text-slate-600" dir="ltr">
            U: {session.upperWire || "—"} / L: {session.lowerWire || "—"}
          </span>
        </div>
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            لا توجد صور مطابقة لهذا المنظر في هذه الجلسة.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {filtered.map((photo) => (
              <figure key={photo.id} className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <img
                  src={`/api/documents/${photo.id}`}
                  alt={photo.title}
                  className="h-44 w-full object-contain bg-slate-900"
                />
                <figcaption className="p-2 text-[11px] text-slate-700 truncate">
                  {photo.photoView && photo.photoView in PHOTO_VIEW_LABEL
                    ? PHOTO_VIEW_LABEL[photo.photoView as PhotoView]
                    : photo.title}
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="مقارنة صور جلستي شدّ"
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-3 md:p-6 overflow-y-auto"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between gap-3 px-4 py-3 bg-navy-900 text-white">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Columns2 className="h-4 w-4 text-brand-orange" />
            <span>مقارنة جلستي شدّ جنبًا إلى جنب</span>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-navy-800" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">الجلسة الأولى</span>
              <select
                value={currentSession.id}
                onChange={(e) => setCurrentId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    شدّة #{s.sessionNumber} · {s.doneOn} ({s.photos.length} صور)
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">الجلسة المقارَنة</span>
              <select
                value={previousSession?.id ?? ""}
                onChange={(e) => setPreviousId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    شدّة #{s.sessionNumber} · {s.doneOn} ({s.photos.length} صور)
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">تصفية المنظر</span>
              <select
                value={viewFilter}
                onChange={(e) => setViewFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              >
                <option value="all">كل المناظر</option>
                {(Object.entries(PHOTO_VIEW_LABEL) as Array<[PhotoView, string]>).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {renderColumn("الجلسة المختارة", currentSession)}
            {renderColumn("الجلسة المقارَنة", previousSession)}
          </div>
        </div>
      </div>
    </div>
  );
}
