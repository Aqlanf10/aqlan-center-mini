import { NextResponse } from "next/server";
import {
  DocumentAssociationError, getSettings, listPatientDocuments, recordAudit, recordDocument,
  validateDocumentAssociations,
} from "@/lib/db";
import { putFile, storageStatus } from "@/lib/files";
import { imageSize } from "@/lib/imageSize";
import { isAdmin } from "@/lib/roles";
import { DEFAULT_MAX_BYTES, isDocumentKind } from "@/lib/storage";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { bodyErrorResponse, readBoundedFormData } from "@/lib/http-body";
import { UPLOAD_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { resolveVerifiedUpload } from "@/lib/magic-bytes";
import { verifyAndDecodeUploadedMedia } from "@/lib/image-decode";
import { isClinicalOrthoBinaryExtension, validateClinicalOrthoBinaryUpload } from "@/lib/ortho-clinical-media-upload";
import { CONSENT_RECORD_NOTE_LIMIT, DOCUMENT_NOTE_LIMIT, parseStoredConsent } from "@/lib/consent-record";

const CONSENT_NOTE_INVALID_MESSAGE = "بيانات الإقرار ناقصة أو أطول من الحد المسموح، فلم يُحفظ شيء. أعد فتح نموذج الإقرار وحاول مجددًا.";

export const dynamic = "force-dynamic";

/**
 * أشعة المريض ومستنداته.
 *
 * الملفّ يُكتب على القرص **قبل** أن يُسجَّل وصفه: ملفٌّ بلا صفٍّ في القاعدة نفايةٌ
 * صامتة تُنظَّف لاحقًا، وصفٌّ بلا ملفّ سجلٌّ يَعِد بأشعةٍ لا توجد — والثاني أسوأ،
 * لأن الطبيب يبني عليه.
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

// Clinical metadata is session-scoped; never allow shared or browser cache reuse.
const DOCUMENT_LIST_NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: DOCUMENT_LIST_NO_STORE });
  if (session.role === "reception") return NextResponse.json(
    { message: "يمكن للاستقبال رفع المستندات الخارجية فقط." },
    { status: 403, headers: DOCUMENT_LIST_NO_STORE },
  );

  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400, headers: DOCUMENT_LIST_NO_STORE });

  /* صلاحيات الوكيل المساعد + عزل V2: الطبيب بلا صلاحية الأشعة ممنوع، ومن يملكها
     لا يرى إلا أشعة مرضاه — الفحص في الخادم لا في الشاشة. */
  if (!(await canAccessPatient(session, patientId, "canViewXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول إلى مستندات هذا المريض." }, { status: 403, headers: DOCUMENT_LIST_NO_STORE });
  }

  try {
    const storage = await storageStatus();
    return NextResponse.json({
      documents: await listPatientDocuments(patientId, isAdmin(session.role)),
      // الشاشة تحتاج أن تعرف قبل أن يختار المستخدم ملفًّا — لا بعد أن يرفعه فيفشل.
      storageReady: storage.ready,
      storageMessage: storage.ready ? null : storage.message,
    }, { headers: DOCUMENT_LIST_NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المستندات." }, { status: 500, headers: DOCUMENT_LIST_NO_STORE });
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });

  /* صلاحيات الوكيل المساعد + عزل V2: رفع الأشعة بابٌ يغلقه المدير، والعزل قائم
     حتى على المسموح له — الكتابة أضيق من القراءة دائمًا. */
  if (!(await canAccessPatient(session, patientId, "canUploadXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول إلى مستندات هذا المريض." }, { status: 403 });
  }

  const storage = await storageStatus();
  if (!storage.ready) {
    // ٥٠٣ لا ٥٠٠: العطل في التهيئة لا في الطلب، والرسالة تقول ما يُضبط.
    return NextResponse.json({ message: storage.message }, { status: 503 });
  }

  let form: FormData;
  try {
    /* (P2/S8) multipart محدود القراءة: بلا حد، جسم غير معلن الحجم يستهلك
       الذاكرة قبل أن يصل الملف إلى أي فحص. */
    form = await readBoundedFormData(request, UPLOAD_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  if (session.role === "reception") {
    const allowed = new Set(["file", "kind", "title", "takenOn"]);
    if (Array.from(form.keys()).some(key => !allowed.has(key) || form.getAll(key).length !== 1)
      || !["xray", "report", "other"].includes(String(form.get("kind")))) {
      return NextResponse.json({ message: "اختر أشعة أو مستندًا خارجيًا." }, { status: 400 });
    }
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ message: "اختر ملفًّا." }, { status: 400 });
  }

  const settings = await getSettings();
  const configured = Number(settings["documents.max_megabytes"]);
  const maxBytes = Number.isFinite(configured) && configured > 0
    ? Math.round(configured * 1024 * 1024) : DEFAULT_MAX_BYTES;

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return NextResponse.json({ message: "الملف فارغ." }, { status: 400 });
  }
  if (file.size > maxBytes) {
    return NextResponse.json(
      { message: `الملف أكبر من الحدّ المسموح (${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} ميغابايت).` },
      { status: 400 },
    );
  }
  const isClinicalBinaryCandidate = session.role !== "reception" && isClinicalOrthoBinaryExtension(file.name);

  const rawKind = form.get("kind");
  let kind = isDocumentKind(rawKind) ? rawKind : "other";
  const rawTitle = typeof form.get("title") === "string" ? String(form.get("title")).trim() : "";
  const title = (rawTitle || file.name || "مستند").slice(0, 120);
  const rawNote = typeof form.get("note") === "string" ? String(form.get("note")).trim() : "";
  const rawTaken = typeof form.get("takenOn") === "string" ? String(form.get("takenOn")) : "";
  /* (Codex P1 on #291) A signed consent's structured note (JSON from the consent form) is its record: the reprint reads it
     strictly (`parseStoredConsent`). It is kept whole up to a bound, never cut at 300 characters into invalid JSON, and a
     structured record the reprint could not read is refused before anything is written. A free-text note (a scanned paper
     consent from the generic upload) and every other document keep their 300-character note unchanged. */
  const consentRecord = kind === "consent" && rawNote.startsWith("{");
  if (consentRecord && (rawNote.length > CONSENT_RECORD_NOTE_LIMIT || parseStoredConsent(rawNote) === null)) {
    return NextResponse.json({ message: CONSENT_NOTE_INVALID_MESSAGE }, { status: 400 });
  }
  const note = !rawNote ? null : consentRecord ? rawNote : rawNote.slice(0, DOCUMENT_NOTE_LIMIT);
  const takenOn = DATE_PATTERN.test(rawTaken) ? rawTaken : null;
  // ربط صور التقويم: الحالة والشدّة التي صُوّرت فيها ودورُها ووجهُها — وألبوم
  // الجلسة يُبنى من هذا الربط، فالصورة التي بلا ربطٍ تضيع في الشبكة كلها.
  // Empty optional fields remain absent; malformed explicit references fail closed.
  const optionalId = (value: FormDataEntryValue | null): number | null | undefined => {
    if (value === null || value === "") return null;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed <= 2147483647 ? parsed : undefined;
  };
  const visitId = optionalId(form.get("visitId"));
  const orthoCaseId = optionalId(form.get("orthoCaseId"));
  const adjustmentId = optionalId(form.get("adjustmentId"));
  const parentDocumentId = optionalId(form.get("parentDocumentId"));
  if (visitId === undefined || orthoCaseId === undefined || adjustmentId === undefined || parentDocumentId === undefined) {
    return NextResponse.json({ message: new DocumentAssociationError().message }, { status: 400 });
  }
  if (parentDocumentId != null && (session.role !== "admin" && session.role !== "doctor"
    || !(await canAccessPatient(session, patientId, "canViewXrays")))) {
    return NextResponse.json({ message: "لا تملك صلاحية تحرير هذه الصورة." }, { status: 403 });
  }
  const rawStage = form.get("photoStage");
  const photoStage = typeof rawStage === "string"
    && ["initial", "progress", "debond", "retention"].includes(rawStage) ? rawStage : null;
  const rawView = form.get("photoView");
  const photoView = typeof rawView === "string" && /^[a-z_]{3,30}$/.test(rawView)
    ? rawView.slice(0, 30) : null;

  try {
    await validateDocumentAssociations({ patientId, visitId, orthoCaseId, adjustmentId, parentDocumentId });
    const bytes = Buffer.from(await file.arrayBuffer());
    let effectiveExtension: string;
    let effectiveMimeType: string;
    let dimensions: { width: number; height: number } | null = null;
    if (isClinicalBinaryCandidate) {
      const binaryCheck = validateClinicalOrthoBinaryUpload({ fileName: file.name, bytes, maxBytes });
      if (!binaryCheck.ok) {
        await recordAudit({
          action: "document.upload.rejected_signature",
          entity: "patient_documents",
          entityId: String(patientId),
          details: { declared_mime: file.type, file_name: file.name.slice(0, 80), size: bytes.length },
          actor: session.username,
          actorRole: session.role,
        });
        return NextResponse.json({ message: binaryCheck.message }, { status: 400 });
      }
      effectiveExtension = binaryCheck.extension;
      effectiveMimeType = binaryCheck.canonicalMime;
      kind = binaryCheck.kind;
    } else {
      /* (P2/S9 + unified content sniffing) التحقق من بصمة المحتوى الفعلية (magic bytes) قبل أي حفظ:
         يقبل WebP/JPEG/PNG/BMP/TIFF/AVIF/HEIC/PDF الحقيقية حتى مع الامتداد المزدوج (.jpg.webp) أو
         MIME عام/فارغ أو صورة مُعلنة كـ JPEG، ويخزنها بنوعها الموثّق الحقيقي، ويرفض الملفات المزيفة فورًا. */
      const verified = resolveVerifiedUpload({ bytes, declaredMime: file.type, maxBytes });
      if (!verified.ok) {
        await recordAudit({
          action: "document.upload.rejected_signature",
          entity: "patient_documents",
          entityId: String(patientId),
          details: { declared_mime: file.type, file_name: file.name.slice(0, 80), size: bytes.length, reason: verified.reason },
          actor: session.username,
          actorRole: session.role,
        });
        return NextResponse.json({ message: verified.message }, { status: 400 });
      }
      const decoded = await verifyAndDecodeUploadedMedia(bytes, verified.mimeType);
      if (!decoded.ok) {
        await recordAudit({
          action: "document.upload.rejected_signature",
          entity: "patient_documents",
          entityId: String(patientId),
          details: {
            declared_mime: file.type,
            detected_mime: verified.mimeType,
            file_name: file.name.slice(0, 80),
            size: bytes.length,
            reason: "decode_failed",
          },
          actor: session.username,
          actorRole: session.role,
        });
        return NextResponse.json({ message: decoded.message }, { status: 400 });
      }
      dimensions =
        decoded.width !== null && decoded.height !== null
          ? { width: decoded.width, height: decoded.height }
          : imageSize(bytes);
      effectiveExtension = verified.extension;
      effectiveMimeType = verified.mimeType;
    }
    const stored = await putFile(bytes, effectiveExtension);
    const document = await recordDocument({
      patientId, visitId, kind, title,
      mimeType: effectiveMimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      storageKey: stored.key,
      fileBytes: bytes,
      note,
      takenOn,
      uploadedBy: session.username,
      orthoCaseId,
      adjustmentId,
      parentDocumentId,
      photoStage,
      photoView,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
    });
    void recordAudit({
      action: "document.upload",
      entity: "patient_documents",
      entityId: document.id,
      entityLabel: title,
      details: { المريض: patientId, النوع: kind, الحجم: document.sizeBytes },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(session.role === "reception" ? { uploaded: true } : document,
      { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof DocumentAssociationError) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: "تعذّر حفظ الملف. أعد المحاولة." }, { status: 500 });
  }
}
