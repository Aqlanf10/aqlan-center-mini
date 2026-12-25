"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { KIND_LABEL, formatBytes, type DocumentKind } from "@/lib/storage";
import type { Patient } from "@/lib/patient";
import {
  PHOTO_STAGE_LABEL, PHOTO_VIEW_LABEL, type PhotoStage, type PhotoView,
} from "@/lib/ortho-photos";
import { friendlyDateLong } from "@/lib/reminders";
import { clinicDateString } from "@/lib/schedule";
import { useSession } from "./SessionProvider";
import { isAdmin } from "@/lib/roles";
import { ConsentModal } from "./ConsentModal";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { canEditDocumentRaster, DOCUMENT_PRESENTATION_COPY_VIEW, presentationCopyForm } from "@/lib/document-presentation-copy";
import { SavedPhotoAppearance } from "./ortho/orthocore/components/SavedPhotoAppearance";
import { PhotoEditorModal } from "./ortho/orthocore/components/PhotoEditorModal";
import {
  PATIENT_DOCUMENTS_CHANGED_EVENT,
  notifyPatientDocumentsChanged,
} from "@/lib/patient-documents-events";

/**
 * الأشعة والمستندات.
 *
 * أن تُفتح صورة الأشعة **في ملف المريض** لا في مجلّدٍ على جهازٍ في غرفة الأشعة هو
 * الفرق بين سجلٍّ يُقرأ وسجلٍّ يُبحث عنه. والأشعة القديمة أثمن ما في الملف: المقارنة
 * بين اليوم وقبل سنة هي التشخيص نفسه في كثيرٍ من الحالات.
 */

interface PatientDocument {
  id: number;
  visitId: number | null;
  kind: DocumentKind;
  title: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  note: string | null;
  takenOn: string | null;
  uploadedBy: string;
  uploadedAt: string;
  removedAt: string | null;
  removedBy: string | null;
  removedNote: string | null;
  orthoCaseId: number | null;
  parentDocumentId?: number | null;
  appearanceRevision?: number;
  adjustmentId: number | null;
  photoStage: string | null;
  photoView: string | null;
}

const KINDS = Object.keys(KIND_LABEL) as DocumentKind[];
const BROWSER_PREVIEW_MIMES = new Set([
  "image/bmp",
  "image/x-ms-bmp",
  "image/tiff",
  "image/heic",
  "image/heif",
]);

function previewSrcFor(doc: Pick<PatientDocument, "id" | "mimeType">): string {
  const mime = (doc.mimeType || "").toLowerCase().split(";")[0].trim();
  return BROWSER_PREVIEW_MIMES.has(mime)
    ? `/api/documents/${doc.id}?variant=preview`
    : `/api/documents/${doc.id}`;
}

interface PatientDocumentsProps {
  patientId: number;
  patientName?: string;
  patientPhone?: string | null;
  /** (PAT-3) صورة المريض الحالية، وما يُستدعى بعد تغييرها — يمرّره ملف المريض. */
  photoDocumentId?: number | null;
  onPhotoChange?: (patient: Patient) => void;
}

export function PatientDocuments(props: PatientDocumentsProps) {
  const session = useSession();
  const role = session?.role;
  const mayRead = session?.effectivePermissions?.canViewPatients !== false && (role === "admin"
    ? session?.effectivePermissions?.canViewXrays !== false
    : role === "doctor" && (session?.effectivePermissions?.canViewXrays ?? session?.permissions?.canViewXrays) === true);
  if (!mayRead) return <p role="status" className="rounded-xl border border-slate-200 p-4 text-sm">عرض المستندات غير مفعّل لحسابك.</p>;
  // Retire previous principal/grants and all displayed document data, not only patient navigation.
  const authority = JSON.stringify([props.patientId, session?.username, role, session?.permissions, session?.effectivePermissions]);
  return <PatientDocumentsForPatient key={authority} {...props} />;
}

function PatientDocumentsForPatient({
  patientId,
  patientName = "المريض",
  patientPhone,
  photoDocumentId = null,
  onPhotoChange,
}: PatientDocumentsProps) {
  const session = useSession();
  const admin = isAdmin(session?.role) && session?.effectivePermissions?.canEditPatient !== false;
  const mayUpload = session?.role === "admin" ? session.effectivePermissions?.canUploadXrays !== false
    : session?.role === "doctor" && (session.effectivePermissions?.canUploadXrays ?? session.permissions?.canUploadXrays) === true;
  const mayEditImage = mayUpload && (admin || session?.role === "doctor");
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

  const [documents, setDocuments] = useState<PatientDocument[]>([]);
  const [ready, setReady] = useState(true);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);

  // (PAT-3) صورة المريض من مستنداته — تمييز المتشابهة أسماؤهم في الترويسة.
  const setAsPhoto = async (documentId: number) => {
    setStatusMessage(null);
    setWarningMessage(null);
    const response = await fetch(`/api/patients/${patientId}/photo`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentId }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { setError(payload?.message ?? "تعذّر تعيين الصورة."); return; }
    setError(null);
    onPhotoChange?.(payload as Patient);
  };
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<PatientDocument | null>(null);
  const [showOriginalAppearance, setShowOriginalAppearance] = useState(false);
  const [editingImage, setEditingImage] = useState<PatientDocument | null>(null);

  // نافذة الحذف / الإخفاء الموثّق
  const [deletingDoc, setDeletingDoc] = useState<PatientDocument | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // نافذة الاستبدال الآمن (رفع البديل أولًا ثم إخفاء القديم)
  const [replacingDoc, setReplacingDoc] = useState<PatientDocument | null>(null);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceTitle, setReplaceTitle] = useState("");
  const [replaceReason, setReplaceReason] = useState("");
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const replaceFileInput = useRef<HTMLInputElement>(null);
  const replaceCameraInput = useRef<HTMLInputElement>(null);

  const [showConsentModal, setShowConsentModal] = useState(false);
  const [showSliderModal, setShowSliderModal] = useState(false);
  const [sliderBeforeUrl, setSliderBeforeUrl] = useState<string>("");
  const [sliderAfterUrl, setSliderAfterUrl] = useState<string>("");
  const [sliderTitle, setSliderTitle] = useState<string>("مقارنة تطور العلاج");

  const [kind, setKind] = useState<DocumentKind>("xray");
  const [title, setTitle] = useState("");
  const [takenOn, setTakenOn] = useState(today);
  const [picked, setPicked] = useState<File | null>(null);
  const [pickedQueue, setPickedQueue] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const [photoStage, setPhotoStage] = useState<PhotoStage | "">("progress");
  const [photoView, setPhotoView] = useState<PhotoView | "">("");
  const [orthoCases, setOrthoCases] = useState<Array<{ id: number; status?: string; startDate?: string | null }>>([]);
  const [selectedOrthoCaseId, setSelectedOrthoCaseId] = useState<string>("");

  // نافذة ربط وتصنيف مرفق موجود مسبقًا (نفس document ID دون إعادة رفع)
  const [classifyingDoc, setClassifyingDoc] = useState<PatientDocument | null>(null);
  const [classifyCaseId, setClassifyCaseId] = useState<string>("");
  const [classifyKind, setClassifyKind] = useState<DocumentKind>("xray");
  const [classifyStage, setClassifyStage] = useState<PhotoStage | "">("");
  const [classifyView, setClassifyView] = useState<PhotoView | "">("");
  const [classifyError, setClassifyError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/patients/${patientId}/documents`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      setDocuments(payload.documents as PatientDocument[]);
      setReady(Boolean(payload.storageReady));
      setStorageMessage(payload.storageMessage ?? null);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => { void load(); }, [load]);

  const [orthoCasesLoaded, setOrthoCasesLoaded] = useState(false);

  const loadOrthoCases = useCallback(async () => {
    if (orthoCasesLoaded || !session || session.role === "reception") return;
    setOrthoCasesLoaded(true);
    try {
      const res = await fetch(`/api/ortho?patientId=${patientId}`, { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json().catch(() => null);
      if (!payload) return;
      const rows = Array.isArray(payload.cases) ? payload.cases : Array.isArray(payload) ? payload : [];
      const mapped = rows
        .filter((c: { id?: unknown }) => Number.isInteger(Number(c?.id)) && Number(c.id) > 0)
        .map((c: { id: number; status?: string; startDate?: string | null }) => ({
          id: Number(c.id),
          status: c.status,
          startDate: c.startDate ?? null,
        }));
      setOrthoCases(mapped);
    } catch {
      // Optional selector — ignore transient failures
    }
  }, [orthoCasesLoaded, patientId, session]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onDocsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ patientId?: number }>).detail;
      if (!detail?.patientId || detail.patientId === patientId) {
        void load();
      }
    };
    window.addEventListener(PATIENT_DOCUMENTS_CHANGED_EVENT, onDocsChanged);
    return () => window.removeEventListener(PATIENT_DOCUMENTS_CHANGED_EVENT, onDocsChanged);
  }, [patientId, load]);

  const upload = async (event: React.FormEvent) => {
    event.preventDefault();
    // The displayed selection owns the bytes; never prefer a stale alternate picker.
    const queue = pickedQueue.length > 0 ? pickedQueue : picked ? [picked] : [];
    if (!mayUpload || queue.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    const failedFiles: File[] = [];
    let lastErrorMessage: string | null = null;
    let uploadedCount = 0;
    try {
      for (const file of queue) {
        const form = new FormData();
        form.set("file", file);
        form.set("kind", kind);
        form.set("title", queue.length === 1 && title.trim() ? title.trim() : file.name);
        form.set("takenOn", takenOn);
        if (selectedOrthoCaseId) form.set("orthoCaseId", selectedOrthoCaseId);
        if (kind === "photo" || kind === "xray") {
          if (photoStage) form.set("photoStage", photoStage);
          if (photoView) form.set("photoView", photoView);
        }
        try {
          const response = await fetch(`/api/patients/${patientId}/documents`, { method: "POST", body: form });
          const payload = await response.json().catch(() => null);
          if (!response.ok) {
            failedFiles.push(file);
            lastErrorMessage = payload?.message ?? "تعذّر الرفع.";
          } else {
            uploadedCount += 1;
          }
        } catch {
          failedFiles.push(file);
          lastErrorMessage = "تعذّر الاتصال بالخادم.";
        }
      }
      if (failedFiles.length > 0) {
        setPicked(failedFiles[0]);
        setPickedQueue(failedFiles);
        setError(
          uploadedCount > 0
            ? `تم رفع ${uploadedCount} ملف(ات) وتعذّر رفع ${failedFiles.length}: ${lastErrorMessage ?? ""} — اضغط «ارفع» لإعادة محاولة الملفات المتبقية.`
            : (lastErrorMessage ?? "تعذّر الرفع."),
        );
      } else {
        setTitle("");
        setPicked(null);
        setPickedQueue([]);
        setPhotoView("");
        if (fileInput.current) fileInput.current.value = "";
        if (cameraInput.current) cameraInput.current.value = "";
        if (uploadedCount > 1) {
          setStatusMessage(`تم رفع ${uploadedCount} ملفات بنجاح.`);
        }
      }
      if (uploadedCount > 0) {
        notifyPatientDocumentsChanged({ patientId, reason: "upload" });
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const openClassifyModal = (doc: PatientDocument) => {
    void loadOrthoCases();
    setClassifyingDoc(doc);
    setClassifyCaseId(doc.orthoCaseId ? String(doc.orthoCaseId) : (orthoCases[0]?.id ? String(orthoCases[0].id) : ""));
    setClassifyKind(doc.kind);
    // Never guess stage or view automatically — keep only explicitly saved values.
    setClassifyStage(
      doc.photoStage && ["initial", "progress", "debond", "retention"].includes(doc.photoStage)
        ? (doc.photoStage as PhotoStage)
        : "",
    );
    setClassifyView((doc.photoView as PhotoView | null) ?? "");
    setClassifyError(null);
  };

  const closeClassifyModal = () => {
    if (busy) return;
    setClassifyingDoc(null);
    setClassifyError(null);
  };

  const confirmClassify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!classifyingDoc || busy) return;
    setBusy(true);
    setClassifyError(null);
    try {
      const response = await fetch(`/api/documents/${classifyingDoc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orthoCaseId: classifyCaseId ? Number(classifyCaseId) : null,
          kind: classifyKind,
          photoStage: classifyStage || null,
          photoView: classifyView || null,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setClassifyError(payload?.message ?? "تعذّر حفظ الربط والتصنيف.");
        return;
      }
      setStatusMessage(`تم تحديث ربط وتصنيف «${classifyingDoc.title}» (#${classifyingDoc.id}) دون إعادة رفع.`);
      setClassifyingDoc(null);
      notifyPatientDocumentsChanged({ patientId, documentId: classifyingDoc.id, reason: "classify" });
      await load();
    } catch {
      setClassifyError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  };

  const openDeleteModal = (document: PatientDocument) => {
    setDeletingDoc(document);
    setDeleteReason("");
    setDeleteError(null);
  };

  const closeDeleteModal = () => {
    if (busy) return;
    setDeletingDoc(null);
    setDeleteReason("");
    setDeleteError(null);
  };

  const confirmDelete = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!deletingDoc || busy) return;
    const reason = deleteReason.trim();
    if (reason.length < 3) {
      setDeleteError("يرجى كتابة سبب الحذف / الإخفاء (٣ أحرف على الأقل).");
      return;
    }
    const targetDoc = deletingDoc;
    const wasProfilePhoto = photoDocumentId === targetDoc.id;
    setBusy(true);
    setDeleteError(null);
    setError(null);
    setStatusMessage(null);
    setWarningMessage(null);
    try {
      const response = await fetch(`/api/documents/${targetDoc.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: reason }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setDeleteError(payload?.message ?? "تعذّر إخفاء المستند.");
        return;
      }

      let photoWarning: string | null = null;
      if (wasProfilePhoto) {
        try {
          const photoResponse = await fetch(`/api/patients/${patientId}/photo`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ documentId: null }),
          });
          const photoPayload = await photoResponse.json().catch(() => null);
          if (photoResponse.ok && photoPayload) {
            onPhotoChange?.(photoPayload as Patient);
          } else {
            photoWarning = photoPayload?.message ?? "تم إخفاء الصورة، لكن تعذّر إزالتها تلقائيًا من الترويسة.";
          }
        } catch {
          photoWarning = "تم إخفاء الصورة، لكن تعذّر الاتصال لتحديث صورة الترويسة.";
        }
      }

      setDeletingDoc(null);
      setDeleteReason("");
      setDeleteError(null);
      if (viewing?.id === targetDoc.id) setViewing(null);
      if (photoWarning) {
        setWarningMessage(photoWarning);
      } else {
        setStatusMessage(`تم إخفاء «${targetDoc.title}» وتوثيق السبب في سجل التدقيق.`);
      }
      await load();
    } catch {
      setDeleteError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  };

  const openReplaceModal = (document: PatientDocument) => {
    setReplacingDoc(document);
    setReplaceFile(null);
    setReplaceTitle(document.title);
    setReplaceReason("استبدال بصورة/مستند أحدث");
    setReplaceError(null);
    if (replaceFileInput.current) replaceFileInput.current.value = "";
    if (replaceCameraInput.current) replaceCameraInput.current.value = "";
  };

  const closeReplaceModal = () => {
    if (busy) return;
    setReplacingDoc(null);
    setReplaceFile(null);
    setReplaceTitle("");
    setReplaceReason("");
    setReplaceError(null);
    if (replaceFileInput.current) replaceFileInput.current.value = "";
    if (replaceCameraInput.current) replaceCameraInput.current.value = "";
  };

  const confirmReplace = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!replacingDoc || busy) return;
    if (!replaceFile) {
      setReplaceError("يرجى اختيار الملف البديل أولًا.");
      return;
    }
    const reason = replaceReason.trim();
    if (reason.length < 3) {
      setReplaceError("يرجى كتابة سبب الاستبدال (٣ أحرف على الأقل).");
      return;
    }
    const oldDoc = replacingDoc;
    const wasProfilePhoto = photoDocumentId === oldDoc.id;
    const nextTitle = replaceTitle.trim() || oldDoc.title || replaceFile.name;

    setBusy(true);
    setReplaceError(null);
    setError(null);
    setStatusMessage(null);
    setWarningMessage(null);
    try {
      // ١) رفع الملف البديل أولًا — إن فشل الرفع يبقى المستند القديم سليمًا دون أي مساس.
      const form = new FormData();
      form.set("file", replaceFile);
      form.set("kind", oldDoc.kind);
      form.set("title", nextTitle);
      form.set("takenOn", oldDoc.takenOn || today);
      if (oldDoc.orthoCaseId !== null) {
        form.set("orthoCaseId", String(oldDoc.orthoCaseId));
      }
      if (oldDoc.kind === "photo") {
        if (oldDoc.photoStage && ["initial", "progress", "debond", "retention"].includes(oldDoc.photoStage)) {
          form.set("photoStage", oldDoc.photoStage);
        }
        if (oldDoc.photoView && oldDoc.photoView !== DOCUMENT_PRESENTATION_COPY_VIEW) {
          form.set("photoView", oldDoc.photoView);
        }
      }

      const uploadResponse = await fetch(`/api/patients/${patientId}/documents`, {
        method: "POST",
        body: form,
      });
      const uploadPayload = await uploadResponse.json().catch(() => null);
      if (!uploadResponse.ok) {
        setReplaceError(uploadPayload?.message ?? "تعذّر رفع الملف البديل. بقي المستند القديم كما هو دون تغيير.");
        return;
      }

      const newId = Number(uploadPayload?.id);
      const newIsImage = Boolean(uploadPayload?.isImage);
      if (!Number.isSafeInteger(newId) || newId <= 0) {
        setReplaceError("تم الرفع لكن تعذّر تأكيد رقم المستند الجديد. لم يُخفَ المستند القديم.");
        await load();
        return;
      }

      // ٢) إن كان المستند القديم هو صورة الملف الشخصي والبديل صورة صالحة، نحدّث صورة المريض تلقائيًا.
      let photoWarning: string | null = null;
      if (wasProfilePhoto && newIsImage) {
        try {
          const photoResponse = await fetch(`/api/patients/${patientId}/photo`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ documentId: newId }),
          });
          const photoPayload = await photoResponse.json().catch(() => null);
          if (photoResponse.ok && photoPayload) {
            onPhotoChange?.(photoPayload as Patient);
          } else {
            photoWarning = photoPayload?.message ?? "تم رفع الصورة البديلة، لكن تعذّر تعيينها تلقائيًا في الترويسة.";
          }
        } catch {
          photoWarning = "تم رفع الصورة البديلة، لكن تعذّر الاتصال لتحديث صورة الترويسة.";
        }
      }

      // ٣) إخفاء المستند القديم مع توثيق رقم البديل وسبب الاستبدال في سجل التدقيق.
      const hideResponse = await fetch(`/api/documents/${oldDoc.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: `استبدال بمستند أحدث (#${newId}): ${reason}` }),
      });
      const hidePayload = await hideResponse.json().catch(() => null);

      setReplacingDoc(null);
      setReplaceFile(null);
      setReplaceTitle("");
      setReplaceReason("");
      setReplaceError(null);
      if (replaceFileInput.current) replaceFileInput.current.value = "";
      if (replaceCameraInput.current) replaceCameraInput.current.value = "";
      if (viewing?.id === oldDoc.id) setViewing(null);

      if (!hideResponse.ok) {
        const lockDetail = hidePayload?.message ? ` (${hidePayload.message})` : "";
        setWarningMessage(
          `تم رفع الملف البديل (#${newId}) بنجاح، ولكن تعذّر إخفاء المستند القديم لأنه مقفل أو مرتبط بسجل موقّع${lockDetail}.`,
        );
        await load();
        return;
      }

      if (wasProfilePhoto && !newIsImage) {
        try {
          const clearPhotoRes = await fetch(`/api/patients/${patientId}/photo`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ documentId: null }),
          });
          const clearPhotoPayload = await clearPhotoRes.json().catch(() => null);
          if (clearPhotoRes.ok && clearPhotoPayload) {
            onPhotoChange?.(clearPhotoPayload as Patient);
          }
        } catch {
          // Non-fatal: old photo is already hidden.
        }
      }

      await load();
      if (photoWarning) {
        setWarningMessage(photoWarning);
      } else {
        setStatusMessage(`تم استبدال «${oldDoc.title}» بالملف الجديد (#${newId}) وإخفاء النسخة القديمة في سجل التدقيق.`);
      }
    } catch {
      setReplaceError("تعذّر الاتصال بالخادم أثناء الاستبدال.");
    } finally {
      setBusy(false);
    }
  };

  const imageDocs = documents.filter((d) => d.isImage && !d.removedAt);

  const openComparisonSlider = (beforeDoc?: PatientDocument, afterDoc?: PatientDocument) => {
    if (beforeDoc && afterDoc) {
      setSliderBeforeUrl(previewSrcFor(beforeDoc));
      setSliderAfterUrl(previewSrcFor(afterDoc));
      setSliderTitle(`مقارنة: ${beforeDoc.title} ⟷ ${afterDoc.title}`);
      setShowSliderModal(true);
      return;
    }

    if (imageDocs.length < 2) return;

    const initial = imageDocs.find((d) => d.photoStage === "initial") || imageDocs[imageDocs.length - 1];
    const after = imageDocs.find((d) => d.photoStage === "debond" || d.photoStage === "retention" || d.photoStage === "progress") || imageDocs[0];

    if (initial && after && initial.id !== after.id) {
      setSliderBeforeUrl(previewSrcFor(initial));
      setSliderAfterUrl(previewSrcFor(after));
      setSliderTitle("مقارنة مراحل العلاج (قبل وبعد)");
    } else {
      setSliderBeforeUrl(previewSrcFor(imageDocs[imageDocs.length - 1]));
      setSliderAfterUrl(previewSrcFor(imageDocs[0]));
      setSliderTitle("مقارنة الصور السريرية");
    }
    setShowSliderModal(true);
  };

  return (
    <div>
      {error ? (
        <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      ) : null}

      {warningMessage ? (
        <div role="status" data-testid="doc-warning-banner" className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span>{warningMessage}</span>
          <button type="button" onClick={() => setWarningMessage(null)} aria-label="إغلاق التنبيه"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-bold text-amber-800 hover:bg-amber-100">
            ×
          </button>
        </div>
      ) : null}

      {statusMessage ? (
        <div role="status" data-testid="doc-status-banner" className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)} aria-label="إغلاق الإشعار"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100">
            ×
          </button>
        </div>
      ) : null}

      {/*
        * تخزينٌ غير مهيَّأ يُقال قبل أن يختار أحدٌ ملفًّا — لا بعد أن يرفعه فيفشل.
        * وبلا هذا كان الرفع سينجح ظاهريًّا ثم تختفي الأشعة عند أول إعادة نشر.
        */}
      {!ready && storageMessage ? (
        <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
          {storageMessage.split("\n").map((line, index) => (
            <p key={index}
              className={index === 0
                ? "mb-1 text-sm font-bold text-amber-900"
                : "text-[11px] leading-6 text-amber-800"}>
              {line}
            </p>
          ))}
        </div>
      ) : null}

      {/* شريط الأدوات السريرية: الإقرارات الطبية ومقارنة الابتسامة */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-gradient-to-r from-slate-50 to-navy-50/40 p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!mayUpload}
            onClick={() => setShowConsentModal(true)}
            className="flex items-center gap-1.5 rounded-xl bg-navy-900 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-navy-800 active:scale-95 transition-all"
          >
            <span>✍️</span>
            <span>إقرار طبي رقمي جديد</span>
          </button>

          {imageDocs.length >= 2 && (
            <button
              type="button"
              onClick={() => openComparisonSlider()}
              className="flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 active:scale-95 transition-all"
            >
              <span>✨</span>
              <span>مقارنة قبل / بعد ({imageDocs.length} صور)</span>
            </button>
          )}
        </div>

        <div className="text-[11px] font-semibold text-slate-500">
          إجمالي المستندات: <span className="font-mono font-bold text-navy-900">{documents.length}</span>
        </div>
      </div>

      {mayUpload && <form onSubmit={upload} className="mb-3 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="mb-2 flex flex-wrap items-end gap-2">
          <label className="min-w-[7rem]">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">النوع</span>
            <select value={kind} onChange={(event) => setKind(event.target.value as DocumentKind)}
              aria-label="نوع المستند"
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
              {KINDS.map((value) => (
                <option key={value} value={value}>{KIND_LABEL[value]}</option>
              ))}
            </select>
          </label>
          <label className="min-w-[10rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">الوصف</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)}
              aria-label="وصف المستند" placeholder="بانورامي قبل العلاج"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
          </label>
          <label className="w-36">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">تاريخ التصوير</span>
            <input type="date" value={takenOn} onChange={(event) => setTakenOn(event.target.value)}
              aria-label="تاريخ التصوير"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
          </label>
        </div>
        {/*
          * زرّ اختيار الملف مكتوبٌ بالعربية.
          *
          * حقل `file` الأصلي يرسم زرًّا بلغة المتصفّح — «Choose File» و«No file
          * chosen» — فيبقى سطران إنجليزيّان وسط شاشةٍ عربية كاملة. وهو أوّل ما
          * تراه عين الاستقبال في هذه الشاشة. فيُخفى الحقل ويبقى عاملًا، ويُرسم
          * فوقه زرٌّ عربي يقول اسم الملف المختار.
          */}
        {kind === "photo" || kind === "xray" ? (
          <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {session && session.role !== "reception" ? (
              <label>
                <span className="mb-1 block text-[10px] font-bold text-slate-500">ربط بحالة تقويم (اختياري)</span>
                <select value={selectedOrthoCaseId}
                  onFocus={() => void loadOrthoCases()}
                  onClick={() => void loadOrthoCases()}
                  onChange={(event) => setSelectedOrthoCaseId(event.target.value)}
                  aria-label="حالة التقويم"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
                  <option value="">— مكتبة المريض العامة —</option>
                  {orthoCases.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      حالة تقويم #{c.id}{c.startDate ? ` (${c.startDate})` : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label>
              <span className="mb-1 block text-[10px] font-bold text-slate-500">مرحلة العلاج</span>
              <select value={photoStage} onChange={(event) => setPhotoStage(event.target.value as PhotoStage | "")}
                aria-label="دور الصورة"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
                <option value="">— غير محددة —</option>
                {(Object.keys(PHOTO_STAGE_LABEL) as PhotoStage[]).map((value) => (
                  <option key={value} value={value}>{PHOTO_STAGE_LABEL[value]}</option>
                ))}
              </select>
            </label>
            <label>
              <span className="mb-1 block text-[10px] font-bold text-slate-500">نوع اللقطة / الأشعة</span>
              <select value={photoView} onChange={(event) => setPhotoView(event.target.value as PhotoView | "")}
                aria-label="وجه الصورة"
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
                <option value="">— بلا تصنيف محدد —</option>
                {(Object.keys(PHOTO_VIEW_LABEL) as PhotoView[]).map((value) => (
                  <option key={value} value={value}>{PHOTO_VIEW_LABEL[value]}</option>
                ))}
              </select>
            </label>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInput} type="file" id="document-file" aria-label="ملف الأشعة"
            multiple
            accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.pdf,.dcm,.stl,.obj,image/*,application/pdf"
            disabled={busy}
            onChange={(event) => {
              const list = event.target.files ? Array.from(event.target.files) : [];
              setPicked(list[0] ?? null);
              setPickedQueue(list);
              if (cameraInput.current) cameraInput.current.value = "";
            }}
            className="sr-only" />
          <label htmlFor="document-file"
            className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-navy-800">
            اختر ملفًا أو عدة ملفات
          </label>
          {/* كاميرا الجوال من داخل الملف: العنصر المخفي بـ`capture` يفتح الكاميرا
              مباشرة، والصورة تدخل مسار الرفع نفسه — لا مجلّد جوالٍ يضيع. */}
          <input ref={cameraInput} type="file" id="document-camera" aria-label="كاميرا التصوير"
            accept="image/*" capture="environment" disabled={busy}
            onChange={(event) => {
              const cameraFile = event.target.files?.[0] ?? null;
              setPicked(cameraFile);
              setPickedQueue(cameraFile ? [cameraFile] : []);
              if (fileInput.current) fileInput.current.value = "";
              if (cameraFile) setKind("photo");
            }}
            className="sr-only" />
          <button type="button" disabled={busy} onClick={() => cameraInput.current?.click()}
            className="rounded-lg bg-navy-800 px-3 py-1.5 text-xs font-extrabold text-white">
            📷 التقاط صورة الآن
          </button>
          <span className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
            {pickedQueue.length > 1
              ? `${pickedQueue.length} ملفات مختارة (${picked?.name ?? ""})`
              : (picked?.name ?? "لم يُختَر ملف بعد — صورة أو أشعة أو PDF")}
          </span>
          <button type="submit" disabled={busy || !ready || !picked}
            className="rounded-lg bg-navy-800 px-4 py-1.5 text-xs font-extrabold text-white disabled:opacity-40">
            {busy ? "جارٍ الرفع…" : "ارفع"}
          </button>
        </div>
      </form>}

      {loading && documents.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">جارٍ التحميل…</p>
      ) : documents.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          لا أشعة ولا مستندات في هذا الملف.
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {documents.map((document) => (
            <li key={document.id}
              className={`overflow-hidden rounded-2xl border bg-white ${
                document.removedAt ? "border-slate-200 opacity-60" : "border-slate-200"
              }`}>
              <button type="button" onClick={() => { setViewing(document); setShowOriginalAppearance(false); }}
                className="block w-full text-right">
                {document.isImage ? (document.appearanceRevision ?
                  <div className="h-36 w-full bg-slate-900"><SavedPhotoAppearance key={document.appearanceRevision} originalUrl={`/api/documents/${document.id}`} title={document.title} language="ar" /></div> :
                  <img
                    src={previewSrcFor(document)}
                    alt={document.title}
                    loading="lazy"
                    className="h-36 w-full bg-slate-900 object-contain" />
                ) : (
                  <div className="flex h-36 w-full items-center justify-center bg-slate-100 text-3xl">📄</div>
                )}
                <div className="p-2.5">
                  <p className="truncate text-sm font-bold">{document.title}</p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {KIND_LABEL[document.kind]} · {formatBytes(document.sizeBytes)}
                    {document.takenOn ? ` · ${friendlyDateLong(document.takenOn)}` : ""}
                    {document.orthoCaseId ? ` · تقويم #${document.orthoCaseId}` : ""}
                  </p>
                </div>
              </button>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-2.5 py-1.5">
                <a href={`/api/documents/${document.id}?download=1`}
                  className="text-[11px] font-bold text-navy-800 underline decoration-slate-300 underline-offset-4">
                  نزّل
                </a>
                {document.photoView === DOCUMENT_PRESENTATION_COPY_VIEW && (
                  <span className="text-[11px] text-slate-600">نسخة عرض، ليست للقياس</span>
                )}
                {mayEditImage && !document.removedAt && !document.parentDocumentId && document.photoView !== DOCUMENT_PRESENTATION_COPY_VIEW && (
                  <button type="button" onClick={() => openClassifyModal(document)}
                    data-testid={`doc-classify-btn-${document.id}`}
                    className="text-[11px] font-bold text-teal-800 hover:underline">
                    {document.orthoCaseId ? "تصنيف التقويم" : "ربط وتصنيف للتقويم"}
                  </button>
                )}
                {mayEditImage && ready && canEditDocumentRaster(document) && (
                  <button type="button" onClick={() => setEditingImage(document)}
                    aria-label={`تحرير نسخة من ${document.title}`}
                    className="text-[11px] font-bold text-sky-800 hover:underline">
                    تحرير نسخة
                  </button>
                )}
                {onPhotoChange && document.isImage && !document.removedAt && document.photoView !== DOCUMENT_PRESENTATION_COPY_VIEW ? (
                  photoDocumentId === document.id ? (
                    <span className="text-[11px] font-bold text-emerald-700">✓ صورة المريض</span>
                  ) : (
                    <button type="button" onClick={() => void setAsPhoto(document.id)}
                      className="text-[11px] font-bold text-violet-700 hover:text-violet-900">
                      👤 اجعلها صورة المريض
                    </button>
                  )
                ) : null}
                {document.kind === "consent" && (
                  <a
                    href={`/print/consent/${patientId}?docId=${document.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] font-bold text-sky-700 hover:text-sky-900 flex items-center gap-1"
                  >
                    <span>🖨️</span>
                    <span>طباعة الإقرار (A4)</span>
                  </a>
                )}
                {document.isImage && imageDocs.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      const other = imageDocs.find((d) => d.id !== document.id) || document;
                      openComparisonSlider(other, document);
                    }}
                    className="text-[11px] font-bold text-amber-700 hover:text-amber-900 flex items-center gap-0.5"
                  >
                    <span>✨</span>
                    <span>مقارنة</span>
                  </button>
                )}
                {document.removedAt ? (
                  <span className="text-[11px] text-slate-500">
                    مخفيّ — {document.removedBy}
                    {document.removedNote ? `: ${document.removedNote}` : ""}
                  </span>
                ) : admin ? (
                  <div className="mr-auto flex items-center gap-2">
                    <button type="button" onClick={() => openReplaceModal(document)} disabled={busy || !ready || !mayUpload}
                      data-testid={`doc-replace-btn-${document.id}`}
                      className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900 hover:underline disabled:opacity-40">
                      استبدال
                    </button>
                    <button type="button" onClick={() => openDeleteModal(document)} disabled={busy}
                      data-testid={`doc-delete-btn-${document.id}`}
                      className="text-[11px] font-bold text-red-600 hover:text-red-800 hover:underline disabled:opacity-40">
                      حذف / إخفاء
                    </button>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {classifyingDoc ? (
        <div role="dialog" aria-modal="true" aria-label={`ربط وتصنيف ${classifyingDoc.title}`}
          data-testid="patient-doc-classify-modal"
          onClick={closeClassifyModal}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={confirmClassify} onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">ربط وتصنيف مرفق للتقويم</h3>
                <p className="text-[11px] text-slate-500">{classifyingDoc.title} (#{classifyingDoc.id})</p>
              </div>
              <button type="button" onClick={closeClassifyModal} className="text-slate-400 hover:text-slate-700">✕</button>
            </div>
            <p className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-700">
              يُعاد استخدام نفس رقم المستند والملف الأصلي دون إعادة رفع. لا يتم خلط صور الحالات السابقة ولا تخمين النوع أو المرحلة.
            </p>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">حالة التقويم</span>
              <select value={classifyCaseId} onChange={(e) => setClassifyCaseId(e.target.value)}
                disabled={classifyingDoc.orthoCaseId !== null}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs disabled:bg-slate-100">
                <option value="">— غير مرتبط بحالة —</option>
                {orthoCases.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    حالة تقويم #{c.id}{c.startDate ? ` (${c.startDate})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">النوع</span>
              <select value={classifyKind} onChange={(e) => setClassifyKind(e.target.value as DocumentKind)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                {KINDS.map((value) => (
                  <option key={value} value={value}>{KIND_LABEL[value]}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">مرحلة العلاج</span>
              <select value={classifyStage} onChange={(e) => setClassifyStage(e.target.value as PhotoStage | "")}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                <option value="">— غير محددة —</option>
                {(Object.keys(PHOTO_STAGE_LABEL) as PhotoStage[]).map((value) => (
                  <option key={value} value={value}>{PHOTO_STAGE_LABEL[value]}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">نوع الأشعة / اللقطة</span>
              <select value={classifyView} onChange={(e) => setClassifyView(e.target.value as PhotoView | "")}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                <option value="">— غير محدد —</option>
                {(Object.keys(PHOTO_VIEW_LABEL) as PhotoView[]).map((value) => (
                  <option key={value} value={value}>{PHOTO_VIEW_LABEL[value]}</option>
                ))}
              </select>
            </label>
            {classifyError ? (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{classifyError}</p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={closeClassifyModal} disabled={busy}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700">إلغاء</button>
              <button type="submit" disabled={busy}
                className="rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-teal-800 disabled:opacity-50">
                {busy ? "جارٍ الحفظ…" : "حفظ الربط والتصنيف"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {viewing ? (
        <div role="dialog" aria-label={viewing.title}
          onClick={() => setViewing(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="max-h-full w-full max-w-4xl overflow-auto rounded-2xl bg-white p-3"
            onClick={(event) => event.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-extrabold">{viewing.title}</p>
                <p className="text-[11px] text-slate-500">
                  {KIND_LABEL[viewing.kind]} · رفعه {viewing.uploadedBy}
                  {viewing.takenOn ? ` · صُوّر ${friendlyDateLong(viewing.takenOn)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <a
                  href={`/api/documents/${viewing.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  عرض الأصل
                </a>
                {admin && !viewing.removedAt ? (
                  <>
                    <button type="button" onClick={() => openReplaceModal(viewing)} disabled={busy || !ready || !mayUpload}
                      data-testid={`doc-viewer-replace-btn-${viewing.id}`}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100 disabled:opacity-40">
                      استبدال
                    </button>
                    <button type="button" onClick={() => openDeleteModal(viewing)} disabled={busy}
                      data-testid={`doc-viewer-delete-btn-${viewing.id}`}
                      className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-40">
                      حذف / إخفاء
                    </button>
                  </>
                ) : null}
                <button type="button" onClick={() => setViewing(null)}
                  className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600">
                  إغلاق
                </button>
              </div>
            </div>
            {viewing.isImage && viewing.appearanceRevision ? <div className="mb-2 flex items-center gap-3 text-xs">
              <button type="button" onClick={() => setShowOriginalAppearance(value => !value)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-navy-800">
                {showOriginalAppearance ? "اعرض المظهر المحفوظ" : "اعرض الصورة الأصلية"}
              </button>
              {!showOriginalAppearance && <span className="text-slate-600">مظهر للعرض فقط، وليس للقياس.</span>}
            </div> : null}
            {viewing.isImage ? (viewing.appearanceRevision && !showOriginalAppearance ?
              <div className="flex h-[68vh] items-center justify-center bg-slate-900">
                <SavedPhotoAppearance key={viewing.appearanceRevision} originalUrl={`/api/documents/${viewing.id}`}
                  title={viewing.title} language="ar" maxDimension={1100} />
              </div> :
              <img src={previewSrcFor(viewing)} alt={viewing.title}
                className="max-h-[70vh] w-full bg-slate-900 object-contain" />
            ) : (
              <iframe src={`/api/documents/${viewing.id}`} title={viewing.title}
                className="h-[70vh] w-full rounded-lg border border-slate-200" />
            )}
          </div>
        </div>
      ) : null}

      {deletingDoc ? (
        <div
          role="dialog"
          aria-modal="true"
          dir="rtl"
          data-testid="doc-delete-modal"
          aria-label={`حذف / إخفاء ${deletingDoc.title}`}
          onClick={closeDeleteModal}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
        >
          <form
            onSubmit={confirmDelete}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-right shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">حذف / إخفاء مستند</h3>
                <p className="mt-0.5 truncate text-xs text-slate-600">
                  <span className="font-bold text-slate-800">{deletingDoc.title}</span> · {KIND_LABEL[deletingDoc.kind]}
                </p>
              </div>
              <button
                type="button"
                onClick={closeDeleteModal}
                disabled={busy}
                aria-label="إغلاق"
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-40"
              >
                ×
              </button>
            </div>

            <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-6 text-slate-700">
              سيتم إخفاء الصورة/المستند من القائمة النشطة مع حفظ النسخة الأصلية وسبب الإخفاء في سجل التدقيق.
            </p>

            {photoDocumentId === deletingDoc.id ? (
              <p role="note" data-testid="doc-delete-profile-warning" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
                هذه هي صورة الملف الشخصي الحالية للمريض، وسيتم إزالتها من الترويسة تلقائيًا.
              </p>
            ) : null}

            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">سبب الحذف / الإخفاء (إلزامي)</span>
              <input
                type="text"
                value={deleteReason}
                onChange={(event) => setDeleteReason(event.target.value)}
                data-testid="doc-delete-reason"
                aria-label="سبب الحذف / الإخفاء"
                required
                minLength={3}
                disabled={busy}
                placeholder="مثال: صورة مكررة أو غير واضحة أو رُفعت بالخطأ"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-red-400 focus:outline-none"
              />
            </label>

            {deleteError ? (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {deleteError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeDeleteModal}
                disabled={busy}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                إلغاء
              </button>
              <button
                type="submit"
                data-testid="doc-delete-confirm"
                disabled={busy || deleteReason.trim().length < 3}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-red-700 disabled:opacity-40"
              >
                {busy ? "جارٍ الإخفاء…" : "تأكيد الحذف / الإخفاء"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {replacingDoc ? (
        <div
          role="dialog"
          aria-modal="true"
          dir="rtl"
          data-testid="doc-replace-modal"
          aria-label={`استبدال ${replacingDoc.title}`}
          onClick={closeReplaceModal}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
        >
          <form
            onSubmit={confirmReplace}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-right shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">استبدال مستند / صورة</h3>
                <p className="mt-0.5 truncate text-xs text-slate-600">
                  <span className="font-bold text-slate-800">{replacingDoc.title}</span> · {KIND_LABEL[replacingDoc.kind]}
                </p>
              </div>
              <button
                type="button"
                onClick={closeReplaceModal}
                disabled={busy}
                aria-label="إغلاق"
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-40"
              >
                ×
              </button>
            </div>

            <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-6 text-slate-700">
              سيتم رفع الملف البديل أولًا مع الحفاظ على التصنيف والتاريخ، ثم إخفاء النسخة القديمة مع حفظها في سجل التدقيق.
            </p>

            {photoDocumentId === replacingDoc.id ? (
              <p role="note" data-testid="doc-replace-profile-note" className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold leading-6 text-indigo-900">
                هذه هي صورة الملف الشخصي الحالية للمريض — سيتم تحديث صورة الترويسة تلقائيًا إلى الصورة الجديدة.
              </p>
            ) : null}

            <div className="space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={replaceFileInput}
                  type="file"
                  id="replace-document-file"
                  data-testid="doc-replace-file-input"
                  aria-label="اختيار الملف البديل"
                  accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.pdf,.dcm,.stl,.obj,image/*,application/pdf"
                  disabled={busy}
                  onChange={(event) => {
                    setReplaceFile(event.target.files?.[0] ?? null);
                    if (replaceCameraInput.current) replaceCameraInput.current.value = "";
                  }}
                  className="sr-only"
                />
                <label
                  htmlFor="replace-document-file"
                  className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-navy-800 hover:bg-slate-100"
                >
                  اختر ملفًا بديلًا
                </label>
                <input
                  ref={replaceCameraInput}
                  type="file"
                  id="replace-document-camera"
                  data-testid="doc-replace-camera-input"
                  aria-label="التقاط صورة بديلة بالكاميرا"
                  accept="image/*"
                  capture="environment"
                  disabled={busy}
                  onChange={(event) => {
                    setReplaceFile(event.target.files?.[0] ?? null);
                    if (replaceFileInput.current) replaceFileInput.current.value = "";
                  }}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => replaceCameraInput.current?.click()}
                  className="rounded-lg bg-navy-800 px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-40"
                >
                  📷 التقاط بالكاميرا
                </button>
              </div>
              <p className="truncate text-[11px] text-slate-600">
                {replaceFile ? `الملف المختار: ${replaceFile.name}` : "لم يُختَر ملف بديل بعد — صورة أو PDF"}
              </p>
            </div>

            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">وصف / عنوان الملف البديل</span>
              <input
                type="text"
                value={replaceTitle}
                onChange={(event) => setReplaceTitle(event.target.value)}
                data-testid="doc-replace-title"
                aria-label="عنوان الملف البديل"
                disabled={busy}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-400 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-bold text-slate-700">سبب الاستبدال (إلزامي)</span>
              <input
                type="text"
                value={replaceReason}
                onChange={(event) => setReplaceReason(event.target.value)}
                data-testid="doc-replace-reason"
                aria-label="سبب الاستبدال"
                required
                minLength={3}
                disabled={busy}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-400 focus:outline-none"
              />
            </label>

            {replaceError ? (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {replaceError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeReplaceModal}
                disabled={busy}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                إلغاء
              </button>
              <button
                type="submit"
                data-testid="doc-replace-confirm"
                disabled={busy || !ready || !replaceFile || replaceReason.trim().length < 3}
                className="rounded-xl bg-indigo-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-indigo-800 disabled:opacity-40"
              >
                {busy ? "جارٍ الاستبدال…" : "تأكيد الاستبدال"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <ConsentModal
        isOpen={showConsentModal}
        onClose={() => setShowConsentModal(false)}
        patientId={patientId}
        patientName={patientName}
        onSigned={() => void load()}
      />

      {mayEditImage && editingImage && (
        <PhotoEditorModal
          key={editingImage.id}
          open
          allMedia={[]}
          allowCollage={false}
          lang="ar"
          media={{
            id: `doc-${editingImage.id}`, title: editingImage.title, stage: "T0",
            mediaKind: editingImage.kind === "xray" ? "radiograph" : "photo",
            viewType: editingImage.photoView ?? "document", captureDate: editingImage.takenOn ?? "",
            uploadDate: editingImage.uploadedAt, originalUrl: `/api/documents/${editingImage.id}`,
            source: "patient-documents", notes: "",
            calibration: { isCalibrated: false, pixelsPerMm: null, source: "", unit: "mm" },
            editorState: { rotationDeg: 0, tiltDeg: 0, brightness: 100, contrast: 100,
              anonymizeBar: { enabled: false, yPct: 24, hPct: 10 }, annotations: [] },
          }}
          onClose={() => setEditingImage(null)}
          onSaveDerived={() => {}}
          onAppearanceSaved={() => void load()}
          onCustomSave={async ({ blob, eyeAreaMasked }) => {
            const form = presentationCopyForm(blob, editingImage, eyeAreaMasked);
            const response = await fetch(`/api/patients/${patientId}/documents`, { method: "POST", body: form });
            const payload = await response.json().catch(() => null);
            if (!response.ok) {
              throw new Error(payload?.message ?? "تعذّر حفظ نسخة العرض.");
            }
            if (!Number.isSafeInteger(payload?.id) || payload.id <= 0 ||
                payload.parentDocumentId !== editingImage.id || payload.photoView !== DOCUMENT_PRESENTATION_COPY_VIEW) {
              await load();
              throw new Error("تعذّر تأكيد حفظ النسخة. راجع قائمة الملفات قبل إعادة المحاولة.");
            }
            await load();
          }}
        />
      )}

      {sliderBeforeUrl && sliderAfterUrl && (
        <BeforeAfterSlider
          isOpen={showSliderModal}
          onClose={() => setShowSliderModal(false)}
          patientName={patientName}
          patientPhone={patientPhone}
          beforeImageUrl={sliderBeforeUrl}
          afterImageUrl={sliderAfterUrl}
          procedureName={sliderTitle}
        />
      )}
    </div>
  );
}
