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
  Eye,
  FileBox,
  LayoutGrid,
  RefreshCw,
  Scan,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Language, MediaKind, MediaRecord, PatientCase, RecordStage, UserRole } from '../../types/ortho';
import { needsDocumentBrowserPreview, type LivePatientDocument, type PreviousCaseMediaGroup } from '../../utils/caseAdapter';
import { REQUIRED_T0_VIEWS, VIEW_TYPE_LABELS, tr } from '../../i18n/translations';
import { api } from '../../services/api';
import { PhotoEditorModal } from '../PhotoEditorModal';
import { SavedPhotoAppearance } from '../SavedPhotoAppearance';
import { DicomViewerModal } from '../DicomViewerModal';
import { Model3DViewer, type ScannerBinding } from '../Model3DViewer';
import { notifyPatientDocumentsChanged } from '@/lib/patient-documents-events';

interface MediaTabProps {
  patient: PatientCase;
  lang: Language;
  role: UserRole;
  patientId: number;
  activeCaseId: number | null;
  canEditPhotos: boolean;
  canUploadPhotos: boolean;
  previousCasesMedia?: PreviousCaseMediaGroup[];
  unlinkedPatientDocs?: LivePatientDocument[];
  onChange: (next: PatientCase, timelineMsg?: { ar: string; en: string }) => void;
  scannerFor?: (url?: string) => ScannerBinding | undefined;
  onAppearanceSaved: () => void;
  onDocumentLinked?: () => void;
}

function extractDocumentId(url?: string): number | null {
  if (!url) return null;
  const match = /^\/api\/documents\/([1-9]\d*)$/.exec(url);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function gridThumbSrc(originalUrl?: string, fallbackUrl?: string): string {
  const docId = extractDocumentId(originalUrl);
  if (docId !== null) {
    return `/api/documents/${docId}?variant=thumb&w=360`;
  }
  return fallbackUrl || originalUrl || '';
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
  unlinkedPatientDocs = [],
  onChange,
  scannerFor,
  onAppearanceSaved,
  onDocumentLinked,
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
  const [collageMode, setCollageMode] = useState(false);
  const [collageStage, setCollageStage] = useState<RecordStage>('T0');
  const [lightboxMedia, setLightboxMedia] = useState<MediaRecord | null>(null);

  const [editorMedia, setEditorMedia] = useState<MediaRecord | null>(null);
  const [dicomOpen, setDicomOpen] = useState<{ open: boolean; url?: string; title?: string; mediaId?: string }>({ open: false });
  const [model3DOpen, setModel3DOpen] = useState<{ open: boolean; url?: string; title?: string }>({ open: false });
  const [uploadError, setUploadError] = useState('');

  // Admin-only audited delete/hide & safe replace for /api/documents/{id} items
  const isAdminRole = role === 'admin';
  const [actionBusy, setActionBusy] = useState(false);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [actionWarning, setActionWarning] = useState<string | null>(null);

  const [deletingMedia, setDeletingMedia] = useState<MediaRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [replacingMedia, setReplacingMedia] = useState<MediaRecord | null>(null);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceTitle, setReplaceTitle] = useState('');
  const [replaceReason, setReplaceReason] = useState('');
  const [replaceError, setReplaceError] = useState<string | null>(null);

  // Explicit linking & classification for existing patient attachments (reuses same document.id without re-upload)
  const [linkingDoc, setLinkingDoc] = useState<LivePatientDocument | null>(null);
  const [linkKind, setLinkKind] = useState<'photo' | 'xray'>('photo');
  const [linkStage, setLinkStage] = useState<string>('');
  const [linkView, setLinkView] = useState<string>('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const openLinkModal = (doc: LivePatientDocument) => {
    setLinkingDoc(doc);
    setLinkKind(doc.kind === 'xray' || doc.kind === 'ceph' ? 'xray' : 'photo');
    // Never guess stage or view automatically — preserve only explicitly recorded values.
    setLinkStage(doc.photoStage && ['initial', 'progress', 'debond', 'retention'].includes(doc.photoStage) ? doc.photoStage : '');
    setLinkView(doc.photoView || '');
    setLinkError(null);
  };

  const closeLinkModal = () => {
    if (linkBusy) return;
    setLinkingDoc(null);
    setLinkError(null);
  };

  const confirmLinkDocument = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!linkingDoc || !activeCaseId || linkBusy) return;
    if (!linkStage) {
      setLinkError(tr(lang, 'اختر مرحلة العلاج صراحةً قبل الربط (لا يُخمّن تلقائيًا).', 'Select treatment stage explicitly before linking.'));
      return;
    }
    if (!linkView) {
      setLinkError(tr(lang, 'اختر نوع اللقطة أو الأشعة صراحةً قبل الربط (لا يُخمّن تلقائيًا).', 'Select photo/radiograph view explicitly before linking.'));
      return;
    }
    setLinkBusy(true);
    setLinkError(null);
    try {
      const response = await fetch(`/api/documents/${linkingDoc.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orthoCaseId: activeCaseId,
          kind: linkKind,
          photoStage: linkStage,
          photoView: linkView,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setLinkError(payload?.message || tr(lang, 'تعذّر ربط وتصنيف المرفق.', 'Failed to link and classify attachment.'));
        return;
      }
      setActionStatus(
        tr(
          lang,
          `تم ربط «${linkingDoc.title}» (#${linkingDoc.id}) بالحالة الحالية وتصنيفه دون إعادة رفع.`,
          `Linked "${linkingDoc.title}" (#${linkingDoc.id}) to active case without re-uploading.`,
        ),
      );
      setLinkingDoc(null);
      notifyPatientDocumentsChanged({ patientId, documentId: linkingDoc.id, reason: 'classify' });
      onDocumentLinked?.();
      onAppearanceSaved();
    } catch {
      setLinkError(tr(lang, 'تعذّر الاتصال بالخادم.', 'Network error.'));
    } finally {
      setLinkBusy(false);
    }
  };

  const openDeleteModal = (media: MediaRecord) => {
    setDeletingMedia(media);
    setDeleteReason('');
    setDeleteError(null);
  };

  const closeDeleteModal = () => {
    if (actionBusy) return;
    setDeletingMedia(null);
    setDeleteReason('');
    setDeleteError(null);
  };

  const confirmDeleteMedia = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!deletingMedia || actionBusy) return;
    const docId = extractDocumentId(deletingMedia.originalUrl);
    if (!docId) return;
    const reason = deleteReason.trim();
    if (reason.length < 3) {
      setDeleteError(tr(lang, 'يرجى كتابة سبب الحذف / الإخفاء (٣ أحرف على الأقل).', 'Please enter a reason (at least 3 characters).'));
      return;
    }
    const target = deletingMedia;
    setActionBusy(true);
    setDeleteError(null);
    setActionStatus(null);
    setActionWarning(null);
    try {
      const response = await fetch(`/api/documents/${docId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: reason }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      if (!response.ok) {
        setDeleteError(payload?.message ?? tr(lang, 'تعذّر إخفاء المستند.', 'Failed to hide document.'));
        return;
      }
      const nextMedia = patient.media.map((item) =>
        item.id === target.id ? { ...item, isHiddenDocument: true } : item,
      );
      onChange(
        { ...patient, media: nextMedia },
        {
          ar: `إخفاء سجل وسائط: ${target.title}`,
          en: `Hidden media record: ${target.title}`,
        },
      );
      onAppearanceSaved();
      setDeletingMedia(null);
      setDeleteReason('');
      setDeleteError(null);
      if (lightboxMedia?.id === target.id) setLightboxMedia(null);
      setActionStatus(
        tr(
          lang,
          `تم إخفاء «${target.title}» وتوثيق السبب في سجل التدقيق.`,
          `Hidden "${target.title}" and logged the reason in the audit trail.`,
        ),
      );
    } catch {
      setDeleteError(tr(lang, 'تعذّر الاتصال بالخادم.', 'Could not reach the server.'));
    } finally {
      setActionBusy(false);
    }
  };

  const openReplaceModal = (media: MediaRecord) => {
    setReplacingMedia(media);
    setReplaceFile(null);
    setReplaceTitle(media.title);
    setReplaceReason(tr(lang, 'استبدال بصورة/مستند أحدث', 'Replaced with an updated image/document'));
    setReplaceError(null);
  };

  const closeReplaceModal = () => {
    if (actionBusy) return;
    setReplacingMedia(null);
    setReplaceFile(null);
    setReplaceTitle('');
    setReplaceReason('');
    setReplaceError(null);
  };

  const confirmReplaceMedia = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!replacingMedia || actionBusy) return;
    const oldDocId = extractDocumentId(replacingMedia.originalUrl);
    if (!oldDocId) return;
    if (!replaceFile) {
      setReplaceError(tr(lang, 'يرجى اختيار الملف البديل أولًا.', 'Please choose a replacement file first.'));
      return;
    }
    const reason = replaceReason.trim();
    if (reason.length < 3) {
      setReplaceError(tr(lang, 'يرجى كتابة سبب الاستبدال (٣ أحرف على الأقل).', 'Please enter a replacement reason (at least 3 characters).'));
      return;
    }
    const oldMedia = replacingMedia;
    const nextTitle = replaceTitle.trim() || oldMedia.title || replaceFile.name;
    const uploadDocKind =
      oldMedia.mediaKind === 'radiograph' || oldMedia.mediaKind === 'dicom'
        ? 'xray'
        : oldMedia.mediaKind === 'document' || oldMedia.mediaKind === 'model3d'
          ? 'other'
          : 'photo';

    setActionBusy(true);
    setReplaceError(null);
    setActionStatus(null);
    setActionWarning(null);
    try {
      // 1) Upload replacement FIRST — if upload fails, old document remains untouched.
      const uploaded = await api.uploadFile(
        { patientId, orthoCaseId: oldMedia.orthoCaseId ?? activeCaseId },
        replaceFile,
        {
          title: nextTitle,
          kind: uploadDocKind,
          takenOn: oldMedia.captureDate,
          photoStage: oldMedia.stage,
          photoView: oldMedia.viewType,
          note: oldMedia.source,
        },
      );
      if (!uploaded.docId || !uploaded.url) {
        setReplaceError(tr(lang, 'تعذّر تأكيد رقم المستند البديل. لم يُخفَ المستند القديم.', 'Could not confirm the new document ID. Old record untouched.'));
        return;
      }

      const newRecord: MediaRecord = {
        id: `doc-${uploaded.docId}`,
        orthoCaseId: oldMedia.orthoCaseId ?? activeCaseId ?? null,
        title: nextTitle,
        mediaKind: oldMedia.mediaKind,
        stage: oldMedia.stage,
        viewType: oldMedia.viewType,
        captureDate: oldMedia.captureDate,
        uploadDate: clinicDateString(new Date(), CLINIC_ZONE_FALLBACK),
        source: oldMedia.source,
        notes: oldMedia.notes,
        originalUrl: uploaded.url,
        previewUrl: needsDocumentBrowserPreview(uploaded.mimeType) ? `${uploaded.url}?variant=preview` : undefined,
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
      };

      // 2) Hide old document with audited replacement note.
      const hideResponse = await fetch(`/api/documents/${oldDocId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: `استبدال بمستند أحدث (#${uploaded.docId}): ${reason}` }),
      });
      const hidePayload = (await hideResponse.json().catch(() => null)) as { message?: string } | null;

      const updatedExisting = hideResponse.ok
        ? patient.media.map((item) => (item.id === oldMedia.id ? { ...item, isHiddenDocument: true } : item))
        : patient.media;

      onChange(
        { ...patient, media: [newRecord, ...updatedExisting] },
        {
          ar: `استبدال سجل وسائط: ${oldMedia.title}`,
          en: `Replaced media record: ${oldMedia.title}`,
        },
      );
      onAppearanceSaved();

      setReplacingMedia(null);
      setReplaceFile(null);
      setReplaceTitle('');
      setReplaceReason('');
      setReplaceError(null);
      if (lightboxMedia?.id === oldMedia.id) setLightboxMedia(null);

      if (!hideResponse.ok) {
        const detail = hidePayload?.message ? ` (${hidePayload.message})` : '';
        setActionWarning(
          tr(
            lang,
            `تم رفع الملف البديل (#${uploaded.docId}) بنجاح، ولكن تعذّر إخفاء النسخة القديمة لأنها مقفلة${detail}.`,
            `Replacement (#${uploaded.docId}) uploaded, but the previous record could not be hidden because it is locked${detail}.`,
          ),
        );
        return;
      }

      setActionStatus(
        tr(
          lang,
          `تم استبدال «${oldMedia.title}» بالملف الجديد (#${uploaded.docId}) وإخفاء النسخة القديمة في سجل التدقيق.`,
          `Replaced "${oldMedia.title}" with #${uploaded.docId} and hid the previous copy in the audit log.`,
        ),
      );
    } catch (err) {
      setReplaceError(
        err instanceof Error
          ? err.message
          : tr(lang, 'تعذّر رفع الملف البديل. بقي المستند القديم كما هو.', 'Replacement upload failed. Old record untouched.'),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const canUpload = canUploadPhotos && (role === 'doctor' || role === 'assistant' || role === 'admin');
  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !canUpload) return;
    setUploading(true);
    setUploadError('');
    try {
      const added: MediaRecord[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const lower = f.name.toLowerCase();
        const detectedKind: MediaKind = lower.endsWith('.dcm')
          ? 'dicom'
          : lower.endsWith('.stl') || lower.endsWith('.obj')
            ? 'model3d'
            : lower.endsWith('.pdf')
              ? 'document'
              : uploadKind;
        const labelObj = VIEW_TYPE_LABELS[uploadView];
        const displayTitle =
          detectedKind === 'dicom' || detectedKind === 'model3d'
            ? `${f.name} (${uploadStage})`
            : `${labelObj ? (lang === 'ar' ? labelObj.ar : labelObj.en) : f.name} (${uploadStage})`;
        const uploaded = await api.uploadFile({ patientId, orthoCaseId: activeCaseId }, f, {
          title: displayTitle,
          kind:
            detectedKind === 'radiograph' || detectedKind === 'dicom'
              ? 'xray'
              : detectedKind === 'document' || detectedKind === 'model3d'
                ? 'other'
                : 'photo',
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
            previewUrl: needsDocumentBrowserPreview(uploaded.mimeType) ? `${uploaded.url}?variant=preview` : undefined,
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
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : tr(lang, 'تعذّر رفع الملف.', 'File upload failed.'));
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
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setModel3DOpen({ open: true })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              <FileBox className="w-3.5 h-3.5 text-teal-700" />
              <span>{tr(lang, 'عارض النماذج 3D (STL)', '3D STL Viewer')}</span>
            </button>
            <button
              type="button"
              onClick={() => setDicomOpen({ open: true })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              <Scan className="w-3.5 h-3.5 text-teal-700" />
              <span>{tr(lang, 'عارض CBCT / DICOM', 'CBCT / DICOM Viewer')}</span>
            </button>
            <button
              type="button"
              onClick={() => setCollageMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border ${
                collageMode ? 'bg-navy-900 border-navy-900 text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>{tr(lang, 'لوحة الصور القياسية (8 مناظر)', '8-View Clinical Board')}</span>
            </button>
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

      {/* 8-View Standard Orthodontic Clinical Photo Board */}
      {collageMode && (
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3 text-white">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold">
              {tr(lang, 'لوحة الصور التقويمية القياسية (3 خارج فموي + 5 داخل فموي)', 'Standard 8-View Orthodontic Photo Composite')}
            </h4>
            <div className="flex items-center gap-1 text-xs">
              {stageGroups.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setCollageStage(st)}
                  className={`px-2.5 py-1 rounded-md font-mono font-semibold ${
                    collageStage === st ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {(
              [
                'extraoral_frontal',
                'extraoral_smile',
                'extraoral_profile',
                'intraoral_frontal',
                'intraoral_right',
                'intraoral_left',
                'intraoral_upper',
                'intraoral_lower',
              ] as const
            ).map((viewKey) => {
              const found = patient.media.find((m) => m.stage === collageStage && m.viewType === viewKey && !m.isHiddenDocument);
              const lbl = VIEW_TYPE_LABELS[viewKey];
              return (
                <div key={viewKey} className="rounded-lg border border-slate-800 bg-slate-900 overflow-hidden flex flex-col">
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-300 bg-slate-900/90 border-b border-slate-800 truncate">
                    {lbl ? (lang === 'ar' ? lbl.ar : lbl.en) : viewKey}
                  </div>
                  {found ? (
                    <button
                      type="button"
                      onClick={() => setLightboxMedia(found)}
                      className="relative aspect-[4/3] w-full bg-black overflow-hidden group"
                    >
                      <img
                        src={gridThumbSrc(found.derivedUrl || found.originalUrl, found.previewUrl)}
                        alt={found.title}
                        loading="lazy"
                        decoding="async"
                        className="size-full object-cover group-hover:scale-105 transition-transform"
                      />
                    </button>
                  ) : (
                    <div className="aspect-[4/3] flex items-center justify-center text-[11px] text-slate-500 px-2 text-center">
                      {tr(lang, 'غير متوفرة لهذه المرحلة', 'Not captured')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Full-Screen Clinical Lightbox Preview */}
      {lightboxMedia && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxMedia.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={() => setLightboxMedia(null)}
        >
          <div className="relative max-w-5xl w-full space-y-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 text-white text-sm">
              <span className="font-bold truncate">{lightboxMedia.title} ({lightboxMedia.stage})</span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={lightboxMedia.originalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1.5 text-xs font-semibold text-white"
                >
                  {tr(lang, 'عرض الأصل', 'View Original')}
                </a>
                {isAdminRole && !lightboxMedia.isHiddenDocument && extractDocumentId(lightboxMedia.originalUrl) !== null && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => openReplaceModal(lightboxMedia)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600/90 hover:bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'استبدال', 'Replace')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => openDeleteModal(lightboxMedia)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600/90 hover:bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{tr(lang, 'حذف / إخفاء', 'Delete / Hide')}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxMedia(null)}
                  className="rounded-lg bg-white/10 hover:bg-red-600 p-1.5 text-white"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <img
              src={lightboxMedia.derivedUrl || lightboxMedia.previewUrl || lightboxMedia.originalUrl}
              alt={lightboxMedia.title}
              className="max-h-[82vh] w-full rounded-xl object-contain bg-slate-950"
            />
          </div>
        </div>
      )}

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
                    <img src={match.previewUrl || match.originalUrl} alt={match.title} className="w-full h-44 object-contain bg-slate-900 rounded" />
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
                <option value="dicom">DICOM (.dcm)</option>
                <option value="model3d">{tr(lang, 'نموذج ثلاثي الأبعاد (.stl / .obj)', '3D Model (.stl / .obj)')}</option>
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
                'اختر صورة سريرية أو أشعة أو ملف DICOM (.dcm) أو نموذج ثلاثي الأبعاد (.stl/.obj) أو PDF.',
                'Choose clinical photos, radiographs, DICOM (.dcm), 3D models (.stl/.obj), or PDF.',
              )}
            </p>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium rounded-lg cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploading ? tr(lang, 'جاري الرفع...', 'Uploading...') : tr(lang, 'اختيار ملفات', 'Upload Files')}</span>
                <input
                  type="file"
                  multiple
                  accept="image/*,.dcm,.stl,.obj,.pdf"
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
          {uploadError && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {uploadError}
            </p>
          )}
        </div>
      )}

      {/* Gallery Filters & Cards */}
      <div className="space-y-4">
        {actionWarning && (
          <div role="status" className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <span>{actionWarning}</span>
            <button type="button" onClick={() => setActionWarning(null)} aria-label="Close" className="font-bold text-amber-800 hover:underline">
              ×
            </button>
          </div>
        )}
        {actionStatus && (
          <div role="status" className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-800">
            <span>{actionStatus}</span>
            <button type="button" onClick={() => setActionStatus(null)} aria-label="Close" className="font-bold text-emerald-700 hover:underline">
              ×
            </button>
          </div>
        )}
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
                    m.appearanceRevision ? <SavedPhotoAppearance key={`appearance:${m.id}:${m.appearanceRevision}`} originalUrl={m.originalUrl} title={m.title} language={lang} /> : <img
                      src={gridThumbSrc(m.originalUrl, m.previewUrl)}
                      alt={m.title}
                      loading="lazy"
                      decoding="async"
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
                    {m.mediaKind === 'dicom' && (
                      <button
                        type="button"
                        disabled={m.isHiddenDocument}
                        onClick={() => setDicomOpen({ open: true, url: m.originalUrl, title: m.title, mediaId: m.id })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{tr(lang, 'فتح عارض DICOM', 'Open DICOM Viewer')}</span>
                      </button>
                    )}
                    {m.mediaKind === 'model3d' && (
                      <button
                        type="button"
                        disabled={m.isHiddenDocument}
                        onClick={() => setModel3DOpen({ open: true, url: m.originalUrl, title: m.title })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-teal-700 hover:bg-teal-800 text-white rounded-lg"
                      >
                        <FileBox className="w-3.5 h-3.5" />
                        <span>{tr(lang, 'فتح النموذج 3D', 'Open 3D Model')}</span>
                      </button>
                    )}
                    {m.isHiddenDocument ? (
                      <span className="inline-flex items-center px-2.5 py-1 text-[11px] font-medium rounded-md bg-slate-100 text-slate-500">
                        {tr(lang, 'مخفيّ في سجل التدقيق', 'Hidden (Audited)')}
                      </span>
                    ) : isAdminRole && extractDocumentId(m.originalUrl) !== null ? (
                      <>
                        <button
                          type="button"
                          disabled={actionBusy}
                          data-testid={`media-replace-btn-${extractDocumentId(m.originalUrl)}`}
                          onClick={() => openReplaceModal(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-lg disabled:opacity-40"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'استبدال', 'Replace')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          data-testid={`media-delete-btn-${extractDocumentId(m.originalUrl)}`}
                          onClick={() => openDeleteModal(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{tr(lang, 'حذف / إخفاء', 'Delete / Hide')}</span>
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Unified Patient File Library: Unlinked / Unclassified Patient Attachments (Old & New) */}
      {role !== 'reception' && unlinkedPatientDocs.length > 0 && (
        <section
          data-testid="ortho-unlinked-patient-library"
          className="bg-amber-50/60 border border-amber-200 rounded-xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-extrabold text-amber-950">
                {tr(
                  lang,
                  `مكتبة ملف المريض الموحّدة — مرفقات غير مرتبطة بحالة بعد (${unlinkedPatientDocs.length})`,
                  `Unified Patient File Library — Unlinked Attachments (${unlinkedPatientDocs.length})`,
                )}
              </h4>
              <p className="text-[11px] text-amber-900/80 mt-0.5">
                {tr(
                  lang,
                  'تظهر هنا الصور والأشعة القديمة والجديدة المرفوعة في ملف المريض دون إعادة رفع. اربطها وصنّفها يدويًا لتظهر في السيفالو وتحليل الوجه والمقارنات وعرض الحالة.',
                  'Old and new patient file attachments appear here automatically. Link and classify explicitly to enable Ceph, Facial Analysis, Comparisons, and Case Presentation without re-uploading.',
                )}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {unlinkedPatientDocs.map((doc) => {
              const isImg = (doc.mimeType || '').startsWith('image/');
              return (
                <div
                  key={doc.id}
                  data-testid={`unlinked-doc-card-${doc.id}`}
                  className="bg-white border border-amber-200 rounded-lg overflow-hidden flex flex-col"
                >
                  <div className="h-36 bg-slate-900 flex items-center justify-center relative">
                    {isImg ? (
                      <img
                        src={`/api/documents/${doc.id}?variant=thumb&w=360`}
                        alt={doc.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className="text-center text-slate-300 text-xs">
                        <FileBox className="w-6 h-6 mx-auto mb-1 text-amber-300" />
                        <span>{doc.mimeType}</span>
                      </div>
                    )}
                    <span className="absolute top-2 right-2 rounded bg-amber-100/95 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                      {doc.photoView || doc.photoStage
                        ? tr(lang, 'غير مرتبط بحالة', 'Unlinked')
                        : tr(lang, 'غير مصنّف', 'Unclassified')}
                    </span>
                  </div>
                  <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
                    <div>
                      <p className="text-xs font-bold text-slate-900 truncate">{doc.title}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                        #{doc.id} · {doc.takenOn || doc.uploadedAt?.slice(0, 10) || '—'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                      <a
                        href={`/api/documents/${doc.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-bold text-slate-700 hover:underline"
                      >
                        {tr(lang, 'عرض الأصل', 'View Original')}
                      </a>
                      {activeCaseId && (canUploadPhotos || canEditPhotos) && (
                        <button
                          type="button"
                          data-testid={`link-unlinked-doc-${doc.id}`}
                          onClick={() => openLinkModal(doc)}
                          className="mr-auto rounded-lg bg-teal-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-teal-800"
                        >
                          {tr(lang, 'ربط وتصنيف للحالة الحالية', 'Link & Classify to Case')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Link & Classify Existing Document Modal (reuses document.id, zero re-upload) */}
      {linkingDoc && activeCaseId && (
        <div
          role="dialog"
          aria-modal="true"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          data-testid="ortho-link-classify-modal"
          onClick={closeLinkModal}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
        >
          <form
            onSubmit={confirmLinkDocument}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  {tr(lang, 'ربط وتصنيف مرفق موجود للحالة الحالية', 'Link & Classify Existing Attachment')}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {linkingDoc.title} (#{linkingDoc.id}) → {tr(lang, `حالة #${activeCaseId}`, `Case #${activeCaseId}`)}
                </p>
              </div>
              <button type="button" onClick={closeLinkModal} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] rounded-lg bg-slate-50 border border-slate-200 p-2 text-slate-700">
              {tr(
                lang,
                'يُعاد استخدام الملف الأصلي ورقم المستند نفسهما دون إعادة رفع أو تكرار تخزين. اختر التصنيف والمرحلة واللقطة بدقة.',
                'Reuses the exact original file and document ID without re-uploading. Select type, stage, and view explicitly.',
              )}
            </p>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">
                {tr(lang, 'التصنيف السريري', 'Clinical Kind')}
              </span>
              <select
                value={linkKind}
                onChange={(e) => setLinkKind(e.target.value as 'photo' | 'xray')}
                data-testid="link-classify-kind"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="xray">{tr(lang, 'أشعة (سيفالو / بانوراما)', 'Radiograph (Ceph / OPG)')}</option>
                <option value="photo">{tr(lang, 'صورة سريرية (وجه / داخل الفم)', 'Clinical Photo (Facial / Intraoral)')}</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">
                {tr(lang, 'مرحلة العلاج (إلزامي)', 'Treatment Stage (Required)')}
              </span>
              <select
                value={linkStage}
                onChange={(e) => setLinkStage(e.target.value)}
                data-testid="link-classify-stage"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">{tr(lang, '— اختر المرحلة —', '— Select Stage —')}</option>
                <option value="initial">{tr(lang, 'T0 — قبل العلاج (ابتدائي)', 'T0 — Initial / Pre-treatment')}</option>
                <option value="progress">{tr(lang, 'T1 — أثناء العلاج (متابعة)', 'T1 — Progress')}</option>
                <option value="debond">{tr(lang, 'T2 — بعد الفك (نهائي)', 'T2 — Debond / Final')}</option>
                <option value="retention">{tr(lang, 'T3 — مرحلة التثبيت', 'T3 — Retention')}</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">
                {tr(lang, 'نوع الأشعة / اللقطة (إلزامي)', 'Radiograph / Photo View (Required)')}
              </span>
              <select
                value={linkView}
                onChange={(e) => setLinkView(e.target.value)}
                data-testid="link-classify-view"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">{tr(lang, '— اختر نوع الأشعة أو اللقطة —', '— Select View —')}</option>
                <option value="lateral_ceph">{tr(lang, 'أشعة سيفالومتري جانبي (Lateral Ceph)', 'Lateral Cephalogram')}</option>
                <option value="panoramic_opg">{tr(lang, 'أشعة بانورامية (OPG)', 'Panoramic OPG')}</option>
                <option value="extraoral_frontal">{tr(lang, 'وجه أمامي (Frontal)', 'Extraoral Frontal')}</option>
                <option value="extraoral_smile">{tr(lang, 'ابتسامة أمامية (Smile)', 'Extraoral Smile')}</option>
                <option value="extraoral_profile">{tr(lang, 'جانبي وجه (Profile)', 'Extraoral Profile')}</option>
                <option value="intraoral_frontal">{tr(lang, 'داخل الفم — أمامي', 'Intraoral Frontal')}</option>
                <option value="intraoral_right">{tr(lang, 'داخل الفم — يمين', 'Intraoral Right Buccal')}</option>
                <option value="intraoral_left">{tr(lang, 'داخل الفم — يسار', 'Intraoral Left Buccal')}</option>
                <option value="intraoral_upper">{tr(lang, 'داخل الفم — قوس علوي', 'Intraoral Upper Occlusal')}</option>
                <option value="intraoral_lower">{tr(lang, 'داخل الفم — قوس سفلي', 'Intraoral Lower Occlusal')}</option>
              </select>
            </label>
            {linkError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {linkError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={closeLinkModal}
                disabled={linkBusy}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700"
              >
                {tr(lang, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={linkBusy}
                data-testid="link-classify-submit"
                className="rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {linkBusy ? tr(lang, 'جارٍ الحفظ…', 'Saving…') : tr(lang, 'حفظ الربط والتصنيف', 'Save Link & Classification')}
              </button>
            </div>
          </form>
        </div>
      )}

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
                        src={gridThumbSrc(m.originalUrl, m.previewUrl)}
                        alt={m.title}
                        className="h-20 w-full object-cover"
                        loading="lazy"
                        decoding="async"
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

      {deletingMedia && (
        <div
          role="dialog"
          aria-modal="true"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          data-testid="media-delete-modal"
          aria-label={tr(lang, `حذف / إخفاء ${deletingMedia.title}`, `Delete / Hide ${deletingMedia.title}`)}
          onClick={closeDeleteModal}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
        >
          <form
            onSubmit={confirmDeleteMedia}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">
                  {tr(lang, 'حذف / إخفاء سجل الوسائط', 'Delete / Hide Media Record')}
                </h3>
                <p className="mt-0.5 truncate text-xs text-slate-600">{deletingMedia.title} ({deletingMedia.stage})</p>
              </div>
              <button type="button" onClick={closeDeleteModal} disabled={actionBusy} aria-label="Close" className="rounded-lg p-1 text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700">
              {tr(
                lang,
                'سيتم إخفاء الصورة/المستند من القائمة النشطة مع حفظ النسخة الأصلية وسبب الإخفاء في سجل التدقيق.',
                'This media file will be hidden from active views while preserving the original file and reason in the audit log.',
              )}
            </p>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-700">
                {tr(lang, 'سبب الحذف / الإخفاء (إلزامي)', 'Reason (Required)')}
              </span>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                required
                minLength={3}
                disabled={actionBusy}
                placeholder={tr(lang, 'مثال: صورة مكررة أو غير واضحة', 'e.g. Duplicate or blurry capture')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </label>
            {deleteError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {deleteError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" onClick={closeDeleteModal} disabled={actionBusy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">
                {tr(lang, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={actionBusy || deleteReason.trim().length < 3}
                className="rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                {actionBusy ? tr(lang, 'جارٍ الإخفاء...', 'Hiding...') : tr(lang, 'تأكيد الحذف / الإخفاء', 'Confirm Hide')}
              </button>
            </div>
          </form>
        </div>
      )}

      {replacingMedia && (
        <div
          role="dialog"
          aria-modal="true"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          data-testid="media-replace-modal"
          aria-label={tr(lang, `استبدال ${replacingMedia.title}`, `Replace ${replacingMedia.title}`)}
          onClick={closeReplaceModal}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
        >
          <form
            onSubmit={confirmReplaceMedia}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">
                  {tr(lang, 'استبدال سجل وسائط', 'Replace Media Record')}
                </h3>
                <p className="mt-0.5 truncate text-xs text-slate-600">{replacingMedia.title} ({replacingMedia.stage})</p>
              </div>
              <button type="button" onClick={closeReplaceModal} disabled={actionBusy} aria-label="Close" className="rounded-lg p-1 text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700">
              {tr(
                lang,
                'سيتم رفع الملف البديل أولًا مع الحفاظ على المرحلة والمنظر، ثم إخفاء النسخة القديمة في سجل التدقيق.',
                'The replacement file is uploaded first preserving stage and view metadata, then the old record is safely hidden.',
              )}
            </p>
            <div className="space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 cursor-pointer hover:bg-slate-100">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{tr(lang, 'اختيار ملف بديل', 'Choose File')}</span>
                  <input
                    type="file"
                    accept="image/*,.dcm,.stl,.obj,.pdf"
                    disabled={actionBusy}
                    className="hidden"
                    onChange={(e) => setReplaceFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  <span>{tr(lang, 'الكاميرا', 'Camera')}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={actionBusy}
                    className="hidden"
                    onChange={(e) => setReplaceFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
              <p className="truncate text-[11px] text-slate-600">
                {replaceFile ? replaceFile.name : tr(lang, 'لم يُختَر ملف بديل بعد', 'No replacement file selected yet')}
              </p>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-700">
                {tr(lang, 'عنوان الملف البديل', 'Replacement Title')}
              </span>
              <input
                type="text"
                value={replaceTitle}
                onChange={(e) => setReplaceTitle(e.target.value)}
                disabled={actionBusy}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-700">
                {tr(lang, 'سبب الاستبدال (إلزامي)', 'Replacement Reason (Required)')}
              </span>
              <input
                type="text"
                value={replaceReason}
                onChange={(e) => setReplaceReason(e.target.value)}
                required
                minLength={3}
                disabled={actionBusy}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </label>
            {replaceError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {replaceError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" onClick={closeReplaceModal} disabled={actionBusy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">
                {tr(lang, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={actionBusy || !replaceFile || replaceReason.trim().length < 3}
                className="rounded-lg bg-indigo-700 hover:bg-indigo-800 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                {actionBusy ? tr(lang, 'جارٍ الاستبدال...', 'Replacing...') : tr(lang, 'تأكيد الاستبدال', 'Confirm Replace')}
              </button>
            </div>
          </form>
        </div>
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

      <DicomViewerModal
        open={dicomOpen.open}
        lang={lang}
        initialUrl={dicomOpen.url}
        title={dicomOpen.title}
        patient={patient}
        role={role}
        onChange={onChange}
        onClose={() => setDicomOpen({ open: false })}
        onCalibrateFromDicom={(pxPerMm, source) => {
          if (!dicomOpen.mediaId) return;
          const nextMedia = patient.media.map((item) =>
            item.id === dicomOpen.mediaId
              ? { ...item, calibration: { isCalibrated: true, pixelsPerMm: pxPerMm, source, unit: 'mm' as const } }
              : item,
          );
          onChange(
            { ...patient, media: nextMedia },
            { ar: `معايرة ملف DICOM (${source})`, en: `Calibrated DICOM (${source})` },
          );
          setDicomOpen({ open: false });
        }}
      />

      <Model3DViewer
        key={model3DOpen.url ?? "local"}
        open={model3DOpen.open}
        lang={lang}
        initialUrl={model3DOpen.url}
        title={model3DOpen.title}
        onClose={() => setModel3DOpen({ open: false })}
        scanner={scannerFor?.(model3DOpen.url)}
      />

    </div>
  );
};
