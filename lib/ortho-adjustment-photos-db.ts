import { CLINIC_ZONE_FALLBACK } from "./clinicZone";
import * as dbMod from "./db";
import {
  normalizeCapturePhase,
  type AdjustmentLockRecord,
  type AdjustmentPhotoRecord,
  type CapturePhase,
} from "./ortho-adjustment-photos";
import { clinicDateString } from "./schedule";

export interface SqlQueryable {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: T[]; rowCount?: number | null }>;
}

/**
 * Checks whether proposed migration (docs/proposals/parity-migrations/ortho_adjustment_photos.sql)
 * has been applied. No runtime DDL executes during HTTP requests.
 */
export async function orthoAdjustmentPhotosAvailable(client?: SqlQueryable): Promise<boolean> {
  if (!client) await dbMod.ensureSchema();
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const {
    rows: [r],
  } = await db.query<{ present: boolean }>(
    `SELECT to_regclass('public.ortho_adjustment_photos') IS NOT NULL
      AND to_regclass('public.ortho_adjustment_locks') IS NOT NULL AS present`,
  );
  return r?.present === true;
}

export async function resolveActiveVisitIdForPatient(
  patientId: number,
  targetDate?: string | null,
  client?: SqlQueryable,
): Promise<number | null> {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;
  const dateStr =
    targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)
      ? targetDate
      : clinicDateString(new Date(), clinicZone);

  const exactRes = await db.query<{ id: number }>(
    `SELECT id
     FROM visits
     WHERE patient_id = $1
       AND (arrived_at AT TIME ZONE $3)::date = $2::date
     ORDER BY (finished_at IS NULL) DESC, (signed_at IS NULL) DESC, arrived_at DESC, id DESC
     LIMIT 1`,
    [patientId, dateStr, clinicZone],
  );
  return exactRes.rows[0]?.id ? Number(exactRes.rows[0].id) : null;
}

export async function getAdjustmentContext(
  adjustmentId: number,
  client?: SqlQueryable,
  options?: { readOnly?: boolean },
) {
  if (!client) await dbMod.ensureSchema();
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    id: number;
    case_id: number;
    patient_id: number;
    done_on: string;
    visit_id: number | null;
    is_draft: boolean;
    performing_doctor: string | null;
    recorded_by: string;
    responsible_doctor_name: string | null;
  }>(
    `SELECT a.id, a.case_id, c.patient_id, a.done_on::text AS done_on, a.visit_id,
            FALSE AS is_draft, NULL::text AS performing_doctor, a.recorded_by,
            pr.name AS responsible_doctor_name
     FROM ortho_adjustments a
     JOIN ortho_cases c ON c.id = a.case_id
     LEFT JOIN parties pr ON pr.id = c.responsible_doctor_id
     WHERE a.id = $1`,
    [adjustmentId],
  );
  const row = rows[0];
  if (!row) return null;
  let visitId = row.visit_id !== null ? Number(row.visit_id) : null;
  if (visitId === null) {
    visitId = await resolveActiveVisitIdForPatient(Number(row.patient_id), row.done_on, db);
    if (visitId !== null && !options?.readOnly) {
      await db.query(`UPDATE ortho_adjustments SET visit_id = $2 WHERE id = $1 AND visit_id IS NULL`, [
        adjustmentId,
        visitId,
      ]);
    }
  }
  return { ...row, visit_id: visitId };
}

export async function listAdjustmentPhotos(
  adjustmentId: number,
  client?: SqlQueryable,
): Promise<AdjustmentPhotoRecord[]> {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    id: number;
    adjustment_id: number;
    case_id: number;
    patient_id: number;
    visit_id: number | null;
    document_id: number;
    parent_photo_id: number | null;
    photo_stage: string;
    capture_phase: string | null;
    photo_view: string;
    caption: string;
    is_derived: boolean;
    client_upload_key: string | null;
    performing_doctor: string | null;
    taken_at: string | Date;
    uploaded_by: string;
    mime_type: string;
    size_bytes: number;
    title: string;
  }>(
    `SELECT p.*, d.mime_type, d.size_bytes, d.title
     FROM ortho_adjustment_photos p
     JOIN patient_documents d ON d.id = p.document_id
     WHERE p.adjustment_id = $1 AND d.removed_at IS NULL
     ORDER BY p.taken_at DESC, p.id DESC`,
    [adjustmentId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    adjustmentId: Number(r.adjustment_id),
    caseId: Number(r.case_id),
    patientId: Number(r.patient_id),
    visitId: r.visit_id !== null ? Number(r.visit_id) : null,
    documentId: Number(r.document_id),
    url: `/api/documents/${r.document_id}`,
    parentPhotoId: r.parent_photo_id !== null ? Number(r.parent_photo_id) : null,
    photoStage: r.photo_stage,
    capturePhase: normalizeCapturePhase(r.capture_phase),
    photoView: r.photo_view,
    caption: r.caption,
    isDerived: Boolean(r.is_derived),
    clientUploadKey: r.client_upload_key,
    performingDoctor: r.performing_doctor ?? null,
    takenAt: new Date(r.taken_at).toISOString(),
    uploadedBy: r.uploaded_by,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    title: r.title,
  }));
}

export async function findIdempotentAdjustmentPhoto(
  adjustmentId: number,
  clientUploadKey: string,
  client?: SqlQueryable,
) {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    id: number;
    document_id: number;
    taken_at: string | Date;
    capture_phase: string | null;
  }>(
    `SELECT id, document_id, taken_at, capture_phase
     FROM ortho_adjustment_photos
     WHERE adjustment_id = $1 AND client_upload_key = $2`,
    [adjustmentId, clientUploadKey],
  );
  return rows[0] ?? null;
}

export async function verifyParentPhotoBelongsToAdjustment(
  parentPhotoId: number,
  adjustmentId: number,
  caseId: number,
  client?: SqlQueryable,
): Promise<{
  ok: boolean;
  parentDocumentId: number | null;
  photoView: string | null;
  capturePhase: CapturePhase;
}> {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    id: number;
    adjustment_id: number;
    case_id: number;
    document_id: number;
    photo_view: string;
    capture_phase: string | null;
  }>(
    `SELECT id, adjustment_id, case_id, document_id, photo_view, capture_phase
     FROM ortho_adjustment_photos
     WHERE id = $1`,
    [parentPhotoId],
  );
  const row = rows[0];
  if (!row || Number(row.adjustment_id) !== adjustmentId || Number(row.case_id) !== caseId) {
    return { ok: false, parentDocumentId: null, photoView: null, capturePhase: "general" };
  }
  return {
    ok: true,
    parentDocumentId: Number(row.document_id),
    photoView: row.photo_view,
    capturePhase: normalizeCapturePhase(row.capture_phase),
  };
}

export async function linkAdjustmentPhoto(
  input: {
    adjustmentId: number;
    caseId: number;
    patientId: number;
    visitId?: number | null;
    documentId: number;
    parentPhotoId?: number | null;
    photoStage: string;
    capturePhase?: CapturePhase | string | null;
    photoView: string;
    caption: string;
    isDerived: boolean;
    clientUploadKey?: string | null;
    performingDoctor?: string | null;
    takenAt?: string | null;
    uploadedBy: string;
  },
  client?: SqlQueryable,
) {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const phase = normalizeCapturePhase(input.capturePhase);
  const parsedTakenAt =
    input.takenAt && !Number.isNaN(Date.parse(input.takenAt))
      ? new Date(input.takenAt).toISOString()
      : new Date().toISOString();

  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO ortho_adjustment_photos
       (adjustment_id, case_id, patient_id, visit_id, document_id, parent_photo_id,
        photo_stage, capture_phase, photo_view, caption, is_derived, client_upload_key,
        performing_doctor, taken_at, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15)
     RETURNING id`,
    [
      input.adjustmentId,
      input.caseId,
      input.patientId,
      input.visitId ?? null,
      input.documentId,
      input.parentPhotoId ?? null,
      input.photoStage,
      phase,
      input.photoView,
      input.caption,
      input.isDerived,
      input.clientUploadKey ?? null,
      input.performingDoctor ?? null,
      parsedTakenAt,
      input.uploadedBy,
    ],
  );
  return Number(rows[0].id);
}

export async function getAdjustmentLock(
  adjustmentId: number,
  client?: SqlQueryable,
): Promise<AdjustmentLockRecord | null> {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    adjustment_id: number;
    locked: boolean;
    approved_by: string;
    approved_at: string | Date;
    reopened_by: string | null;
    reopened_at: string | Date | null;
    reopen_reason: string | null;
  }>(`SELECT * FROM ortho_adjustment_locks WHERE adjustment_id = $1`, [adjustmentId]);
  const r = rows[0];
  if (!r) return null;
  return {
    adjustmentId: Number(r.adjustment_id),
    locked: Boolean(r.locked),
    approvedBy: r.approved_by,
    approvedAt: new Date(r.approved_at).toISOString(),
    reopenedBy: r.reopened_by,
    reopenedAt: r.reopened_at ? new Date(r.reopened_at).toISOString() : null,
    reopenReason: r.reopen_reason,
  };
}

export async function setAdjustmentLock(
  input: {
    adjustmentId: number;
    locked: boolean;
    actor: string;
    reason?: string;
  },
  client?: SqlQueryable,
) {
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  if (input.locked) {
    await db.query(
      `INSERT INTO ortho_adjustment_locks (adjustment_id, locked, approved_by, approved_at, reopened_by, reopened_at, reopen_reason)
       VALUES ($1, TRUE, $2, NOW(), NULL, NULL, NULL)
       ON CONFLICT (adjustment_id) DO UPDATE
         SET locked = TRUE, approved_by = EXCLUDED.approved_by, approved_at = NOW()`,
      [input.adjustmentId, input.actor],
    );
  } else {
    await db.query(
      `UPDATE ortho_adjustment_locks
       SET locked = FALSE, reopened_by = $2, reopened_at = NOW(), reopen_reason = $3
       WHERE adjustment_id = $1`,
      [input.adjustmentId, input.actor, input.reason ?? ""],
    );
  }
}
