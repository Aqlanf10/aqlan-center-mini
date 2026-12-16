"use client";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import React, { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Columns2,
  Edit3,
  FileBox,
  Scan,
  Upload,
} from 'lucide-react';
import { Language, MediaKind, MediaRecord, PatientCase, RecordStage, UserRole } from '../../types/ortho';
import type { PreviousCaseMediaGroup } from '../../utils/caseAdapter';
import { REQUIRED_T0_VIEWS, VIEW_TYPE_LABELS, tr } from '../../i18n/translations';
import { api } from '../../services/api';
import { PhotoEditorModal } from '../PhotoEditorModal';
import { SavedPhotoAppearance } from '../SavedPhotoAppearance';

interface MediaTabProps {
  patient: PatientCase;
  lang: Language;
  role: UserRole;
  patientId: number;
  activeCaseId: number | null;
  canEditPhotos: boolean;
  canUploadPhotos: boolean;
  previousCasesMedia?: PreviousCaseMediaGroup[];
  onChange: (next: PatientCase, timelineMsg?: { ar: string; en: string }) => void;
  onAppearanceSaved: () => void;
}

export const MediaTab: React.FC<MediaTabProps> = ({
  patient,
  lang,
  role,
  patientId,
  activeCaseId,
  canEditPhotos,
  canUploadPhotos,
  previousCasesMedia = [],
  onChange,
  onAppearanceSaved,
}) => {
  const [stageFilter, setStageFilter] = useState<'ALL' | RecordStage>('ALL');
  const [uploadStage, setUploadStage] = useState<RecordStage>('T0');
  const [uploadView, setUploadView] = useState<string>('intraoral_right');
  const [uploadKind, setUploadKind] = useState<MediaKind>('photo');
  const [captureDate, setCaptureDate] = useState(clinicDateString(new Date(), CLINIC_ZONE_FALLBACK));
  const [sourceNote, setSourceNote] = useState('كاميرا العيادة');
  const [uploading, setUploading] = useState(false);

  const [compareMode, setCompareMode] = useState(false);
  const [compareView, setCompareView] = useState<string>('extraoral_smile');

  const [editorMedia, setEditorMedia] = useState<MediaRecord | null>(null);

  const canUpload = canUploadPhotos && (role === 'doctor' || role === 'assistant' || role === 'admin');
  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !canUpload) return;
    setUploading(true);
    try {
      const added: MediaRecord[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const lower = f.name.toLowerCase();
        const detectedKind = lower.endsWith('.pdf') ? 'document' : uploadKind;
        const labelObj = VIEW_TYPE_LABELS[uploadView];
        const displayTitle = `${labelObj ? (lang === 'ar' ? labelObj.ar : labelObj.en) : f.name} (${uploadStage})`;
        const uploaded = await api.uploadFile({ patientId, orthoCaseId: activeCaseId }, f, {
          title: displayTitle,
          kind: detectedKind === 'radiograph' ? 'xray' : detectedKind === 'document' ? 'other' : 'photo',
          takenOn: captureDate,
          photoStage: uploadStage,
          photoView: uploadView,
          note: sourceNote,
        });
        if (uploaded.url) {
          added.push({
            id: uploaded.docId ? `doc-${uploaded.docId}` : `med-${Date.now()}-${i}`,
            orthoCaseId: activeCaseId ?? null,
            title: displayTitle,
            mediaKind: detectedKind,
            stage: uploadStage,
            viewType: uploadView,
            captureDate,
            uploadDate: clinicDateString(new Date(), CLINIC_ZONE_FALLBACK),
            source: sourceNote,
            notes: '',
            originalUrl: uploaded.url,
            mimeType: uploaded.mimeType,
            calibration: { isCalibrated: false, pixelsPerMm: null, source: tr(lang, 'غير معاير', 'Uncalibrated'), unit: 'mm' },
            editorState: {
              rotationDeg: 0,
              tiltDeg: 0,
              brightness: 100,
              contrast: 100,
              anonymizeBar: { enabled: false, yPct: 24, hPct: 10 },
              annotations: [],
            },
          });
        }
      }
      if (added.length > 0) {
        onChange(
          { ...patient, media: [...added, ...patient.media] },
          {
            ar: `رفع ${added.length} سجل/صور تشخيصية (${uploadStage})`,
            en: `Uploaded ${added.length} diagnostic record(s) (${uploadStage})`,
          },
        );
      }
    } finally {
      setUploading(false);
    }
  };

  const t0ViewsPresent = new Set(patient.media.filter((m) => m.stage === 'T0').map((m) => m.viewType));
  const filteredMedia = patient.media.filter((m) => stageFilter === 'ALL' || m.stage === stageFilter);

  const stageGroups: RecordStage[] = ['T0', 'T1', 'T2', 'T3'];

  return (
    <div className="space-y-6">
      {/* Required Records T0 Checklist */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {tr(lang, 'قائمة السجلات الأساسية المطلوبة (مرحلة قبل العلاج T0)', 'Required Diagnostic Records Checklist (T0)')}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {tr(
                lang,
                `مكتمل ${t0ViewsPresent.size} من ${REQUIRED_T0_VIEWS.length} سجلات أساسية`,
                `${t0ViewsPresent.size} of ${REQUIRED_T0_VIEWS.length} standard T0 views captured`,
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCompareMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border ${
                compareMode ? 'bg-teal-700 border-teal-700 text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>{tr(lang, 'مقارنة T0 / T1 / T2', 'Compare T0 / T1 / T2')}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
          {REQUIRED_T0_VIEWS.map((v) => {
            const exists = t0ViewsPresent.has(v.key);
            return (
              <button
                key={v.key}
                type="button"
                onClick={() => {
                  setUploadStage('T0');
                  setUploadView(v.key);
                }}
                className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-start text-xs transition-colors ${
                  exists ? 'bg-teal-50/70 border-teal-200 text-teal-900' : 'bg-amber-50/60 border-amber-200 text-amber-900'
                }`}
              >
                {exists ? <CheckCircle2 className="w-3.5 h-3.5 text-teal-700 shrink-0" /> : <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                <span className="truncate">{lang === 'ar' ? v.ar : v.en}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Synchronized Multi-Stage Comparison */}
      {compareMode && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-sm font-semibold text-slate-900">
              {tr(lang, 'مقارنة السجلات المتزامنة عبر مراحل العلاج', 'Synchronized Stage Comparison (T0 · T1 · T2 · T3)')}
            </h4>
            <select
              value={compareView}
              onChange={(e) => setCompareView(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
            >
              {Object.entries(VIEW_TYPE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lang === 'ar' ? lbl.ar : lbl.en}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {stageGroups.map((st) => {
              const match = patient.media.find((m) => m.stage === st && m.viewType === compareView);
              return (
                <div key={st} className="border border-slate-200 rounded-lg p-3 space-y-2 bg-slate-50">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                    <span>{st}</span>
                    {match && <span className="font-mono text-[11px] text-slate-500">{match.captureDate}</span>}
                  </div>
                  {match ? (
                    <img src={match.originalUrl} alt={match.title} className="w-full h-44 object-contain bg-slate-900 rounded" />
                  ) : (
                    <div className="w-full h-44 flex items-center justify-center border border-dashed border-slate-300 rounded text-xs text-slate-400">
                      {tr(lang, 'لا يوجد سجل لهذه المرحلة', 'No record')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Drag & Drop + Camera Upload */}
      {canUpload && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFiles(e.dataTransfer.files);
          }}
          className="bg-white border border-dashed border-slate-300 rounded-xl p-5 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">{tr(lang, 'المرحلة', 'Stage')}</label>
              <select
                value={uploadStage}
                onChange={(e) => setUploadStage(e.target.value as RecordStage)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="T0">T0 ({tr(lang, 'قبل العلاج', 'Pre-Tx')})</option>
                <option value="T1">T1 ({tr(lang, 'أثناء العلاج', 'Progress')})</option>
                <option value="T2">T2 ({tr(lang, 'إنهاء العلاج', 'Finishing')})</option>
                <option value="T3">T3 ({tr(lang, 'التثبيت', 'Retention')})</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">{tr(lang, 'نوع المنظر / السجل', 'View Type')}</label>
              <select
                value={uploadView}
                onChange={(e) => setUploadView(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                {Object.entries(VIEW_TYPE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lang === 'ar' ? lbl.ar : lbl.en}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">{tr(lang, 'نوع الملف', 'Media Kind')}</label>
              <select
                value={uploadKind}
                onChange={(e) => setUploadKind(e.target.value as MediaKind)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="photo">{tr(lang, 'صورة سريرية', 'Clinical Photo')}</option>
                <option value="radiograph">{tr(lang, 'أشعة (OPG/Ceph)', 'Radiograph')}</option>
                <option value="document">{tr(lang, 'مستند موافقة', 'Document')}</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">{tr(lang, 'تاريخ الالتقاط الفعلي', 'Capture Date')}</label>
              <input
                type="date"
                value={captureDate}
                onChange={(e) => setCaptureDate(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">{tr(lang, 'المصدر / الجهاز', 'Source')}</label>
              <input
                type="text"
                value={sourceNote}
                onChange={(e) => setSourceNote(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <p className="text-xs text-slate-500">
              {tr(
                lang,
                'اختر صورة سريرية أو أشعة أو مستند PDF.',
                'Choose a clinical photo, radiograph or PDF.',
              )}
            </p>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium rounded-lg cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploading ? tr(lang, 'جاري الرفع...', 'Uploading...') : tr(lang, 'اختيار ملفات', 'Upload Files')}</span>
                <input
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => handleFiles(e.target.files)}
                />
              </label>
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg cursor-pointer">
                <Camera className="w-3.5 h-3.5" />
                <span>{tr(lang, 'التقاط بالكاميرا', 'Camera Capture')}</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => handleFiles(e.target.files)}
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Gallery Filters & Cards */}
      <div className="space-y-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(['ALL', 'T0', 'T1', 'T2', 'T3'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStageFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                stageFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {st === 'ALL' ? tr(lang, 'الكل', 'All Stages') : st}
            </button>
          ))}
        </div>

        {filteredMedia.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
            {tr(lang, 'لا توجد صور أو أشعة مسجلة لهذه المرحلة.', 'No media records found for this stage.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredMedia.map((m) => (
              <div key={m.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="h-52 bg-slate-900 flex items-center justify-center relative">
                  {m.mediaKind === 'photo' || m.mediaKind === 'radiograph' ? (
                    m.appearanceRevision ? <SavedPhotoAppearance key={`appearance:${m.id}:${m.appearanceRevision}`} expectedRevision={m.appearanceRevision} originalUrl={m.originalUrl} title={m.title} language={lang} /> : <img
                      src={m.originalUrl}
                      alt={m.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain"
                    />
                  ) : m.mediaKind === 'dicom' ? (
                    <div className="text-center text-slate-300 space-y-2">
                      <Scan className="w-8 h-8 mx-auto text-teal-400" />
                      <p className="text-xs font-mono">DICOM Dataset</p>
                    </div>
                  ) : (
                    <div className="text-center text-slate-300 space-y-2">
                      <FileBox className="w-8 h-8 mx-auto text-teal-400" />
                      <p className="text-xs font-mono">{m.mediaKind.toUpperCase()}</p>
                    </div>
                  )}
                </div>

                <div className="p-4 space-y-2 flex-1 flex flex-col justify-between">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 truncate">{m.title}</h4>
                    <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                      {m.stage} · {tr(lang, 'الالتقاط:', 'Captured:')} {m.captureDate} · {tr(lang, 'الرفع:', 'Uploaded:')} {m.uploadDate}
                    </p>
                    <p className="text-xs text-slate-600 mt-1">{m.source}</p>
                    {m.isDerivedCopy && (
                      <p className="text-[11px] text-teal-700 mt-1 font-medium">
                        {tr(lang, 'نسخة مشتقة محفوظة (الأصل محفوظ)', 'Derived Copy (Original Preserved)')}
                      </p>
                    )}
                    {m.notes && <p className="text-xs text-slate-500 mt-1">{m.notes}</p>}
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                    {(m.mediaKind === 'photo' || m.mediaKind === 'radiograph') && (
                      <>
                        <button
                          type="button"
                          disabled={!canUpload || !canEditPhotos || m.isHiddenDocument}
                          onClick={() => setEditorMedia(m)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'تحرير وتعليق', 'Edit & Annotate')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Read-only Archived Previous Cases Media (Strictly Separated from Current Case) */}
      {role !== 'reception' && previousCasesMedia.length > 0 && (
        <details
          data-testid="ortho-previous-cases-media"
          className="bg-slate-50 border border-slate-200 rounded-xl p-4"
        >
          <summary className="cursor-pointer text-xs font-bold text-slate-800 select-none">
            {tr(
              lang,
              `أرشيف صور الحالات التقويمية السابقة (للاطلاع فقط — مفصولة عن الحالة الحالية) · ${previousCasesMedia.reduce((n, g) => n + g.media.length, 0)} صورة`,
              `Previous Orthodontic Cases Media Archive (Read-only — Isolated from Current Case) · ${previousCasesMedia.reduce((n, g) => n + g.media.length, 0)} item(s)`,
            )}
          </summary>
          <div className="mt-3 space-y-4">
            {previousCasesMedia.map((group) => (
              <div key={group.orthoCaseId} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800">
                    {tr(lang, `الحالة السابقة #${group.orthoCaseId}`, `Previous Case #${group.orthoCaseId}`)}
                    {group.startDate ? ` · ${group.startDate}` : ''}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                    {group.status === 'completed'
                      ? tr(lang, 'مكتملة', 'Completed')
                      : group.status === 'discontinued'
                        ? tr(lang, 'متوقفة', 'Discontinued')
                        : tr(lang, 'حالة أخرى', 'Other Case')}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {group.media.map((m) => (
                    <a
                      key={m.id}
                      href={m.originalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group block rounded-lg border border-slate-200 overflow-hidden bg-slate-100"
                    >
                      <img
                        src={m.originalUrl}
                        alt={m.title}
                        className="h-20 w-full object-cover"
                        loading="lazy"
                      />
                      <div className="p-1.5 text-[10px] text-slate-700 truncate font-medium">
                        {m.stage} · {m.captureDate}
                      </div>
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Specialized Modals */}
      {editorMedia && <PhotoEditorModal
        key={editorMedia.id}
        open
        allMedia={patient.media.filter(item => item.orthoCaseId === activeCaseId &&
          !item.isHiddenDocument && !item.isDerivedCopy && (item.mediaKind === 'photo' || item.mediaKind === 'radiograph'))}
        allowCollage={activeCaseId != null}
        scope={{ patientId, orthoCaseId: activeCaseId }}
        media={editorMedia}
        lang={lang}
        onClose={() => setEditorMedia(null)}
        onAppearanceSaved={!editorMedia.isDerivedCopy && activeCaseId != null ? onAppearanceSaved : undefined}
        onSaveDerived={(derived, updatedState) => {
          const nextMedia = patient.media.map((item) =>
            item.id === derived.parentMediaId && updatedState ? { ...item, editorState: updatedState } : item,
          );
          onChange(
            { ...patient, media: [derived, ...nextMedia] },
            { ar: `حفظ نسخة معدلة من ${derived.title}`, en: `Saved derived image copy: ${derived.title}` },
          );
        }}
      />}

    </div>
  );
};
