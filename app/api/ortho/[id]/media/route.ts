import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getOrthoCase, getPool, recordAudit, recordDocument } from "@/lib/db";
import { putFile } from "@/lib/files";
import { verifyAndDecodeUploadedMedia } from "@/lib/image-decode";
import { imageSize } from "@/lib/imageSize";
import { bodyErrorResponse, readBoundedFormData } from "@/lib/http-body";
import { getAdjustmentLock, resolveActiveVisitIdForPatient } from "@/lib/ortho-adjustment-photos-db";
import { canonicalMimeForOrthoMediaExt, detectVerifiedOrthoMediaExtension } from "@/lib/ortho-media-verify";
import { logOrthoPrivacyAudit, resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { UPLOAD_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import type { DocumentKind } from "@/lib/storage";

export const dynamic = "force-dynamic";

// Preserve Mini's strict restriction: reception/assistant/cashier/accountant cannot upload/view clinical ortho media
const CLINICAL_UPLOAD_ROLES = new Set(["admin", "doctor"]);

function mapToMiniDocumentKind(kindRaw: string, ext: string): DocumentKind {
  if (kindRaw === "xray" || kindRaw === "opg" || kindRaw === "ceph" || kindRaw === "cbct" || ext === "dcm") {
    return "xray";
  }
  if (kindRaw === "report" || ext === "pdf") return "report";
  if (kindRaw === "consent") return "consent";
  if (ext === "stl" || ext === "obj" || ext === "ply" || kindRaw === "model_3d") return "other";
  return "photo";
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!CLINICAL_UPLOAD_ROLES.has(session.role)) {
    return NextResponse.json(
      { message: "لا تملك صلاحية رفع الصور أو الأشعة السريرية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const orthoCase = await getOrthoCase(caseId, today);
  if (!orthoCase) {
    return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, orthoCase.patientId, "canUploadXrays"))) {
    return NextResponse.json(
      { message: "غير مصرّح لك برفع ملفات سريرية لهذا المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(orthoCase.patientId),
    caseId: String(caseId),
    caseNumber: String(caseId),
    doctorName: orthoCase.responsibleDoctorName ?? undefined,
    section: "media",
    tab: "media",
    field: "media",
    operation: "edit",
  });
  if (
    !perms.isOwner &&
    (!perms.permissions["ortho.module.access"] ||
      (!perms.permissions["ortho.photo.upload"] && !perms.permissions["ortho.photo.capture"]))
  ) {
    await logOrthoPrivacyAudit({
      actorId: String(session.userId),
      actorName: session.username,
      actorRole: session.role,
      action: "DENIED_ACCESS",
      permissionKey: "ortho.photo.upload",
      scopeType: "case",
      scopeValue: String(caseId),
      details: "Blocked ortho media upload",
    });
    return NextResponse.json(
      { message: "لا تملك صلاحية رفع الصور أو الأشعة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let form: FormData;
  try {
    form = await readBoundedFormData(request, UPLOAD_BODY_LIMIT_BYTES);
  } catch (error) {
    return (
      bodyErrorResponse(error) ??
      NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS })
    );
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ message: "الملف مطلوب." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (file.size === 0 || file.size > 24 * 1024 * 1024) {
    return NextResponse.json(
      { message: "حجم الملف يتجاوز الحد المسموح (24MB)." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const ext = detectVerifiedOrthoMediaExtension(file.name, file.type, bytes);
  if (!ext) {
    await recordAudit({
      action: "document.upload.rejected_signature",
      entity: "ortho_case",
      entityId: caseId,
      details: { patientId: orthoCase.patientId, filename: file.name.slice(0, 120), declaredMime: file.type },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      { message: "نوع الملف غير مدعوم أو التوقيع الثنائي للملف غير صالح." },
      { status: 415, headers: NO_STORE_HEADERS },
    );
  }

  const isClinicalBinary = ext === "dcm" || ext === "stl" || ext === "obj" || ext === "ply";
  if (isClinicalBinary && !perms.isOwner && !perms.permissions["ortho.tab.models3d"]) {
    return NextResponse.json(
      { message: "لا تملك صلاحية رفع ملفات النماذج ثلاثية الأبعاد أو CBCT." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const canonicalMime = canonicalMimeForOrthoMediaExt(ext);
  let dimensions: { width: number; height: number } | null = null;
  if (!isClinicalBinary) {
    const decoded = await verifyAndDecodeUploadedMedia(bytes, canonicalMime);
    if (!decoded.ok) {
      await recordAudit({
        action: "document.upload.rejected_signature",
        entity: "ortho_case",
        entityId: caseId,
        details: {
          patientId: orthoCase.patientId,
          filename: file.name.slice(0, 120),
          declaredMime: file.type,
          detectedMime: canonicalMime,
          reason: "decode_failed",
        },
        actor: session.username,
        actorRole: session.role,
      });
      return NextResponse.json({ message: decoded.message }, { status: 400, headers: NO_STORE_HEADERS });
    }
    dimensions =
      decoded.width !== null && decoded.height !== null
        ? { width: decoded.width, height: decoded.height }
        : imageSize(bytes);
  }

  // Optional adjustment binding + lock check (409 if adjustment is locked)
  const rawAdjId = Number(form.get("adjustmentId") || 0);
  let adjustmentId: number | null = null;
  let adjustmentVisitId: number | null = null;
  if (Number.isInteger(rawAdjId) && rawAdjId > 0) {
    const adjCheck = await getPool().query<{ case_id: number; visit_id: number | null }>(
      `SELECT case_id, visit_id FROM ortho_adjustments WHERE id = $1`,
      [rawAdjId],
    );
    if (!adjCheck.rows[0] || Number(adjCheck.rows[0].case_id) !== caseId) {
      return NextResponse.json(
        { message: "جلسة الشدّة المحددة لا تنتمي إلى حالة التقويم الحالية." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const lock = await getAdjustmentLock(rawAdjId);
    if (lock?.locked) {
      return NextResponse.json(
        { message: "جلسة الشدّة معتمدة ومقفلة؛ لا يمكن إرفاق صور جديدة قبل إعادة فتحها." },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }
    adjustmentId = rawAdjId;
    adjustmentVisitId = adjCheck.rows[0].visit_id !== null ? Number(adjCheck.rows[0].visit_id) : null;
  }

  const stored = await putFile(bytes, ext);
  const title = String(form.get("title") || file.name || `ortho-${Date.now()}`).slice(0, 140);
  const photoStage = String(form.get("photoStage") || "progress").slice(0, 40);
  const photoView = String(form.get("photoView") || "other").slice(0, 40);
  const kindRaw = String(form.get("kind") || "");
  const kind = mapToMiniDocumentKind(kindRaw, ext);

  const explicitVisitIdRaw = Number(form.get("visitId") || 0);
  const resolvedVisitId =
    adjustmentId !== null
      ? adjustmentVisitId
      : Number.isInteger(explicitVisitIdRaw) && explicitVisitIdRaw > 0
        ? explicitVisitIdRaw
        : await resolveActiveVisitIdForPatient(orthoCase.patientId, today);

  const doc = await recordDocument({
    patientId: orthoCase.patientId,
    visitId: resolvedVisitId,
    kind,
    title,
    mimeType: canonicalMime,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    storageKey: stored.key,
    fileBytes: bytes,
    note: `مرفوع من مساحة التقويم المتقدمة — حالة #${caseId}`,
    takenOn: today,
    uploadedBy: session.username,
    orthoCaseId: caseId,
    adjustmentId,
    photoStage,
    photoView,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
  });

  await recordAudit({
    action: "document.upload",
    entity: "patient_document",
    entityId: doc.id,
    details: {
      patientId: orthoCase.patientId,
      caseId,
      adjustmentId,
      visitId: resolvedVisitId,
      title,
      ext,
      deduplicated: stored.deduplicated,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json(
    {
      documentId: doc.id,
      visitId: resolvedVisitId,
      adjustmentId,
      url: `/api/documents/${doc.id}`,
      originalName: file.name,
      mimeType: canonicalMime,
      ext,
      size: stored.sizeBytes,
      sizeBytes: stored.sizeBytes,
      deduplicated: stored.deduplicated,
    },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}
