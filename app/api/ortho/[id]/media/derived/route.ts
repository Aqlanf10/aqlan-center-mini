import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getOrthoCase, getPool, recordAudit } from "@/lib/db";
import { putFile } from "@/lib/files";
import { verifyAndDecodeUploadedMedia } from "@/lib/image-decode";
import { imageSize } from "@/lib/imageSize";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  getAdjustmentLock,
  linkAdjustmentPhoto,
  resolveActiveVisitIdForPatient,
  type SqlQueryable,
} from "@/lib/ortho-adjustment-photos-db";
import { verifyDerivedImageDataUrl } from "@/lib/ortho-media-verify";
import { logOrthoPrivacyAudit, resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { findAdjustmentPhotoByDocumentId } from "@/lib/ortho-workspace-db";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { MESSAGES_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { lockStorageKeyForReferenceWrite } from "@/lib/storage-key-lock";

export const dynamic = "force-dynamic";

// Preserve Mini's strict clinical-role restriction (reception cannot view/edit clinical photos)
const CLINICAL_WRITE_ROLES = new Set(["admin", "doctor"]);

function extractDocId(raw?: string | number | null): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const m = /(?:^doc-|^\/api\/documents\/|^)(\d+)$/.exec(raw.trim());
    if (m) return Number(m[1]);
  }
  return null;
}

function extractAdjId(raw?: string | number | null): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const m = /(?:^adj-|^)(\d+)$/.exec(raw.trim());
    if (m) return Number(m[1]);
  }
  return null;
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
  if (!CLINICAL_WRITE_ROLES.has(session.role)) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تحرير الصور السريرية." },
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
  if (
    !(await canAccessPatient(session, orthoCase.patientId, "canViewXrays")) ||
    !(await canAccessPatient(session, orthoCase.patientId, "canUploadXrays"))
  ) {
    return NextResponse.json(
      { message: "غير مصرّح لك بحفظ نسخة معدّلة لهذا المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(orthoCase.patientId),
    caseId: String(caseId),
    doctorName: orthoCase.responsibleDoctorName ?? undefined,
    section: "media",
    tab: "media",
    field: "media",
    operation: "edit_media",
  });
  if (!perms.permissions["ortho.module.access"] || (!perms.isOwner && !perms.permissions["ortho.photo.edit"])) {
    await logOrthoPrivacyAudit({
      actorId: String(session.userId),
      actorName: session.username,
      actorRole: session.role,
      action: "DENIED_ACCESS",
      permissionKey: "ortho.photo.edit",
      scopeType: "case",
      scopeValue: String(caseId),
      details: "Blocked derived media save",
    });
    return NextResponse.json(
      { message: "لا تملك صلاحية تحرير الصور السريرية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: {
    dataUrl?: string;
    baseName?: string;
    parentMediaId?: string;
    parentDocumentId?: number;
    adjustmentId?: string | number | null;
  };
  try {
    body = await readJsonBody(request, MESSAGES_BODY_LIMIT_BYTES);
  } catch (error) {
    return (
      bodyErrorResponse(error) ??
      NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS })
    );
  }

  const verified = verifyDerivedImageDataUrl(body.dataUrl || "");
  if (!verified.ok) {
    if (verified.status === 415) {
      await recordAudit({
        action: "document.upload.rejected_signature",
        entity: "ortho_case",
        entityId: caseId,
        details: { patientId: orthoCase.patientId, derived: true },
        actor: session.username,
        actorRole: session.role,
      });
    }
    return NextResponse.json({ message: verified.message }, { status: verified.status, headers: NO_STORE_HEADERS });
  }

  const decoded = await verifyAndDecodeUploadedMedia(verified.bytes, verified.mimeType);
  if (!decoded.ok) {
    await recordAudit({
      action: "document.upload.rejected_signature",
      entity: "ortho_case",
      entityId: caseId,
      details: { patientId: orthoCase.patientId, derived: true, reason: "decode_failed" },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ message: decoded.message }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const parentDocId = extractDocId(body.parentDocumentId ?? body.parentMediaId ?? null);
  const requestedAdjId = extractAdjId(body.adjustmentId ?? null);
  const pool = getPool();

  let verifiedParentAdjPhoto: Awaited<ReturnType<typeof findAdjustmentPhotoByDocumentId>> = null;
  let verifiedAdjustmentId: number | null = requestedAdjId;
  let inheritedPhotoStage = "progress";
  let inheritedPhotoView = "other";
  let inheritedVisitId: number | null = null;

  if (parentDocId !== null) {
    const parentDocRes = await pool.query<{
      id: number;
      patient_id: number;
      ortho_case_id: number | null;
      adjustment_id: number | null;
      visit_id: number | null;
      photo_stage: string | null;
      photo_view: string | null;
      removed_at: string | Date | null;
    }>(
      `SELECT id, patient_id, ortho_case_id, adjustment_id, visit_id, photo_stage, photo_view, removed_at
       FROM patient_documents
       WHERE id = $1`,
      [parentDocId],
    );
    const parentDoc = parentDocRes.rows[0];
    if (!parentDoc || parentDoc.removed_at !== null) {
      return NextResponse.json({ message: "الصورة الأصلية غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (
      Number(parentDoc.patient_id) !== orthoCase.patientId ||
      (parentDoc.ortho_case_id !== null && Number(parentDoc.ortho_case_id) !== caseId)
    ) {
      return NextResponse.json(
        { message: "الصورة المشتقة يجب أن تنتمي إلى نفس المريض وحالة التقويم الأصلية." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    verifiedParentAdjPhoto = await findAdjustmentPhotoByDocumentId(parentDocId);
    const parentAdjId =
      verifiedParentAdjPhoto?.adjustmentId ??
      (parentDoc.adjustment_id !== null ? Number(parentDoc.adjustment_id) : null);

    if (requestedAdjId !== null && parentAdjId !== null && requestedAdjId !== parentAdjId) {
      return NextResponse.json(
        { message: "الصورة المشتقة لا تنتمي إلى نفس جلسة الشدّة المرتبطة بالصورة الأصلية." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    verifiedAdjustmentId = parentAdjId ?? requestedAdjId;
    inheritedPhotoStage = verifiedParentAdjPhoto?.photoStage || parentDoc.photo_stage || "progress";
    inheritedPhotoView = verifiedParentAdjPhoto?.photoView || parentDoc.photo_view || "other";
    inheritedVisitId =
      verifiedParentAdjPhoto?.visitId ?? (parentDoc.visit_id !== null ? Number(parentDoc.visit_id) : null);
  } else if (requestedAdjId !== null) {
    return NextResponse.json(
      { message: "حفظ صورة مشتقة داخل جلسة شدّة يتطلب تحديد الصورة الأصلية (parentMediaId)." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (verifiedAdjustmentId !== null) {
    const adjCaseRes = await pool.query<{ case_id: number; visit_id: number | null }>(
      `SELECT case_id, visit_id FROM ortho_adjustments WHERE id = $1`,
      [verifiedAdjustmentId],
    );
    if (!adjCaseRes.rows[0] || Number(adjCaseRes.rows[0].case_id) !== caseId) {
      return NextResponse.json(
        { message: "جلسة الشدّة المحددة لا تنتمي إلى حالة التقويم الحالية." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const lock = await getAdjustmentLock(verifiedAdjustmentId);
    if (lock?.locked) {
      return NextResponse.json(
        { message: "جلسة الشدّة المرتبطة بهذه الصورة معتمدة ومقفلة؛ أعد فتحها بصلاحية رسمية قبل تحرير صورها." },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }
    if (inheritedVisitId === null && adjCaseRes.rows[0].visit_id !== null) {
      inheritedVisitId = Number(adjCaseRes.rows[0].visit_id);
    }
  }

  if (inheritedVisitId === null && verifiedAdjustmentId === null) {
    inheritedVisitId = await resolveActiveVisitIdForPatient(orthoCase.patientId, today);
  }

  const dimensions =
    decoded.width !== null && decoded.height !== null
      ? { width: decoded.width, height: decoded.height }
      : imageSize(verified.bytes);
  const stored = await putFile(verified.bytes, verified.ext);
  const title = `${(body.baseName || "ortho-photo").slice(0, 90)} (نسخة معدّلة)`;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const tx = client as unknown as SqlQueryable;

    await lockStorageKeyForReferenceWrite(client, stored.key, verified.bytes);

    const docRes = await client.query<{ id: number }>(
      `INSERT INTO patient_documents
         (patient_id, visit_id, kind, title, mime_type, size_bytes, sha256, storage_key,
          note, taken_on, uploaded_by, ortho_case_id, adjustment_id, photo_stage, photo_view, parent_document_id, width, height)
       VALUES ($1,$2,'photo',$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING id`,
      [
        orthoCase.patientId,
        inheritedVisitId,
        title,
        verified.mimeType,
        stored.sizeBytes,
        stored.sha256,
        stored.key,
        `نسخة معدّلة غير إتلافية (الأصل محفوظ) — حالة تقويم #${caseId}`,
        today,
        session.username,
        caseId,
        verifiedAdjustmentId,
        inheritedPhotoStage,
        inheritedPhotoView,
        parentDocId,
        dimensions?.width ?? null,
        dimensions?.height ?? null,
      ],
    );
    const documentId = Number(docRes.rows[0].id);

    let derivedAdjustmentPhotoId: number | null = null;
    if (verifiedAdjustmentId !== null) {
      derivedAdjustmentPhotoId = await linkAdjustmentPhoto(
        {
          adjustmentId: verifiedAdjustmentId,
          caseId,
          patientId: orthoCase.patientId,
          visitId: inheritedVisitId,
          documentId,
          parentPhotoId: verifiedParentAdjPhoto?.id ?? null,
          photoStage: inheritedPhotoStage,
          capturePhase: verifiedParentAdjPhoto?.capturePhase ?? "general",
          photoView: inheritedPhotoView,
          caption: title,
          isDerived: true,
          performingDoctor: verifiedParentAdjPhoto?.performingDoctor ?? session.username,
          uploadedBy: session.username,
        },
        tx,
      );
    }

    await client.query("COMMIT");

    await recordAudit({
      action: "document.upload",
      entity: "patient_document",
      entityId: documentId,
      details: {
        derived: true,
        patientId: orthoCase.patientId,
        caseId,
        adjustmentId: verifiedAdjustmentId,
        parentDocumentId: parentDocId,
        derivedAdjustmentPhotoId,
        title,
      },
      actor: session.username,
      actorRole: session.role,
    });

    return NextResponse.json(
      {
        documentId,
        parentDocumentId: parentDocId,
        adjustmentPhotoId: derivedAdjustmentPhotoId,
        adjustmentId: verifiedAdjustmentId,
        url: `/api/documents/${documentId}`,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch {
    await client.query("ROLLBACK").catch(() => {});
    // A failed transaction does not prove exclusive ownership of these
    // content-addressed bytes. Another upload (including expense/branding)
    // may share the key before its row commits. Do not unlink without a
    // coordinated reference/backup lifecycle; preserve potential orphans.
    return NextResponse.json(
      { message: "تعذّر حفظ النسخة المعدّلة للصورة." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  } finally {
    client.release();
  }
}
