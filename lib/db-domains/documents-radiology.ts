import { readStoredDocumentPhotoAppearance, type DocumentPhotoAppearance } from "../document-photo-appearance";
import { lockStorageKeyForReferenceWrite } from "../storage-key-lock";
import { withTransaction } from "../transactions";
import type { DocumentKind } from "../storage";
import { toMinor, dateText, ensureSchema, getPool, insertAuditRow, type DbClient } from "../db";

// ─── الأشعة والمستندات ───────────────────────────────────────────────────────


/**
 * وصفُ ملفٍّ في سجل المريض — والملفّ نفسه على القرص لا هنا.
 */
export interface PatientDocument {
  id: number;
  patientId: number;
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
  /** ربط صور التقويم: الحالة والشدّة التي صُوِّرت فيها — وألبوم الجلسة صورُها. */
  orthoCaseId: number | null;
  parentDocumentId?: number | null;
  adjustmentId: number | null;
  photoStage: string | null;
  photoView: string | null;
  /** أبعاد الصورة بالبكسل من ترويسة الملف — أو `null` لما لا يُقرأ (PDF وغيره). */
  width: number | null;
  height: number | null;
  appearanceRevision?: number;
}

export interface DocumentRow {
  id: number; patient_id: number; visit_id: number | null; kind: string; title: string;
  mime_type: string; size_bytes: string; note: string | null; taken_on: Date | null;
  uploaded_by: string; uploaded_at: Date; removed_at: Date | null;
  removed_by: string | null; removed_note: string | null;
  parent_document_id: number | null;
  ortho_case_id: number | null; adjustment_id: number | null;
  photo_stage: string | null; photo_view: string | null;
  width: number | null; height: number | null;
  appearance_revision?: string | null;
}

export const toDocument = (row: DocumentRow): PatientDocument => ({
  id: row.id,
  patientId: row.patient_id,
  visitId: row.visit_id,
  kind: row.kind as DocumentKind,
  title: row.title,
  mimeType: row.mime_type,
  sizeBytes: toMinor(row.size_bytes),
  isImage: row.mime_type.startsWith("image/"),
  note: row.note,
  takenOn: row.taken_on ? dateText(row.taken_on) : null,
  uploadedBy: row.uploaded_by,
  uploadedAt: row.uploaded_at.toISOString(),
  removedAt: row.removed_at ? row.removed_at.toISOString() : null,
  removedBy: row.removed_by,
  removedNote: row.removed_note,
  orthoCaseId: row.ortho_case_id,
  parentDocumentId: row.parent_document_id ?? null,
  adjustmentId: row.adjustment_id,
  photoStage: row.photo_stage,
  photoView: row.photo_view,
  width: row.width ?? null,
  height: row.height ?? null,
  appearanceRevision: Number(row.appearance_revision) || undefined,
});

export const DOCUMENT_COLUMNS = `id, patient_id, visit_id, kind, title, mime_type, size_bytes,
       note, taken_on, uploaded_by, uploaded_at, removed_at, removed_by, removed_note,
       ortho_case_id, adjustment_id, photo_stage, photo_view, width, height, parent_document_id, CASE WHEN presentation_state->'state' <> 'null'::jsonb THEN presentation_state->>'revision' END AS appearance_revision`;

/**
 * ملفّات المريض.
 *
 * المخفيّة تُعرض للمدير وحده ومعلَّمةً بذلك: إخفاءُ صورةٍ قرارٌ يُراجَع، وإخفاؤها
 * عن المراجِع نفسه يجعل الإخفاء محوًا.
 */
export async function listPatientDocuments(
  patientId: number,
  includeRemoved = false,
): Promise<PatientDocument[]> {
  await ensureSchema();
  const { rows } = await getPool().query<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM patient_documents
      WHERE patient_id = $1 ${includeRemoved ? "" : "AND removed_at IS NULL"}
      ORDER BY COALESCE(taken_on, uploaded_at::date) DESC, id DESC`,
    [patientId],
  );
  return rows.map(toDocument);
}

/** الوصف مع مفتاح التخزين — للتنزيل وحده، ولا يخرج المفتاح إلى المتصفّح أبدًا. */
export async function getDocumentForDownload(id: number): Promise<
  { document: PatientDocument; storageKey: string } | null
> {
  await ensureSchema();
  const { rows } = await getPool().query<DocumentRow & { storage_key: string }>(
    `SELECT ${DOCUMENT_COLUMNS}, storage_key FROM patient_documents WHERE id = $1`,
    [id],
  );
  if (!rows[0]) return null;
  return { document: toDocument(rows[0]), storageKey: rows[0].storage_key };
}

export async function getDocumentAppearance(documentId: number, patientId: number): Promise<DocumentPhotoAppearance | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{presentation_state: unknown}>(
    `SELECT presentation_state FROM patient_documents WHERE id=$1 AND patient_id=$2
      AND removed_at IS NULL AND parent_document_id IS NULL AND mime_type IN ('image/png','image/jpeg','image/webp')`,
    [documentId, patientId]);
  return rows[0] ? readStoredDocumentPhotoAppearance(rows[0].presentation_state) : null;
}

export async function saveDocumentAppearance(input: {
  documentId: number; patientId: number; expectedRevision: number;
  state: DocumentPhotoAppearance["state"]; session: import("../auth").SessionPayload;
}): Promise<{status:"saved";result:DocumentPhotoAppearance}|{status:"denied"|"conflict"}> {
  await ensureSchema();
  return withTransaction(getPool(), async client => {
    const session=input.session;
    const access=(await import("../patient-access")).canAccessPatient;
    if (!["admin","doctor"].includes(session.role) ||
        !await access(session,input.patientId,"canViewXrays",client,"nowait") ||
        !await access(session,input.patientId,"canUploadXrays",client,"nowait")) return {status:"denied"};
    const {rows:[doc]} = await client.query<{presentation_state:unknown}>(
      `SELECT presentation_state FROM patient_documents WHERE id=$1 AND patient_id=$2
        AND removed_at IS NULL AND parent_document_id IS NULL AND mime_type IN ('image/png','image/jpeg','image/webp')
        AND photo_view IS DISTINCT FROM 'edited_copy' FOR UPDATE`,
      [input.documentId,input.patientId]);
    if (!doc || session.expiresAt < Date.now()) return {status:"denied"};
    const previous=readStoredDocumentPhotoAppearance(doc.presentation_state);
    if (previous.revision !== input.expectedRevision) return {status:"conflict"};
    const result={revision:previous.revision+1,state:input.state};
    await client.query("UPDATE patient_documents SET presentation_state=$2::jsonb WHERE id=$1",
      [input.documentId,JSON.stringify(result)]);
    await insertAuditRow(client, {action:"document.appearance.save",entity:"patient_documents",entityId:input.documentId,
      actor:session.username,actorRole:session.role,details:{revision:result.revision,reset:input.state===null}});
    return {status:"saved",result};
  });
}

/** One opaque refusal for nonexistent, unlinked, foreign, or inconsistent references. */
export class DocumentAssociationError extends Error {
  constructor() {
    super("تعذّر ربط المستند بالسجل المحدد.");
    this.name = "DocumentAssociationError";
  }
}

interface DocumentAssociations {
  patientId: number;
  visitId?: number | null;
  orthoCaseId?: number | null;
  parentDocumentId?: number | null;
  adjustmentId?: number | null;
}

/**
 * Read-only upload preflight; the canonical writer repeats it on its transaction
 * client. Optional associations stay optional: never infer/persist a historical
 * visit or case link merely because an adjustment happens to reference one.
 *
 * Match patient merge/delete first (KEY SHARE), then follow the existing
 * recordAdjustment/signVisit order: visit → case → adjustment.
 * SHARE, not KEY SHARE, protects non-key patient_id/case_id/visit_id changes.
 * Read the adjustment identity first without locking, then recheck after every
 * referenced parent has been locked. A concurrent move fails closed rather than
 * acquiring a different parent out of order with a stale ownership check.
 */
export async function validateDocumentAssociations(
  input: DocumentAssociations,
  client?: DbClient,
): Promise<void> {
  await ensureSchema();
  const db = client ?? getPool();
  const lock = client ? " FOR SHARE" : "";
  const validId = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
  if (!validId(input.patientId) || [input.visitId, input.orthoCaseId, input.adjustmentId, input.parentDocumentId]
    .some(id => id != null && !validId(id))) throw new DocumentAssociationError();
  // Acquire the eventual INSERT FK lock before child locks: merge/delete take
  // patient FOR UPDATE first. Ordinary non-key patient edits remain compatible.
  const { rows: patients } = await db.query(
    `SELECT id FROM patients WHERE id = $1${client ? " FOR KEY SHARE" : ""}`, [input.patientId]);
  if (!patients[0]) throw new DocumentAssociationError();

  type AdjustmentLink = { case_id: number; visit_id: number | null };
  let adjustment: AdjustmentLink | undefined;
  if (input.adjustmentId != null) {
    const { rows } = await db.query<AdjustmentLink>(
      `SELECT case_id, visit_id FROM ortho_adjustments WHERE id = $1`, [input.adjustmentId]);
    adjustment = rows[0];
    if (!adjustment
      || (input.orthoCaseId != null && input.orthoCaseId !== adjustment.case_id)
      || (input.visitId != null && input.visitId !== adjustment.visit_id)) {
      throw new DocumentAssociationError();
    }
  }

  const visitId = input.visitId ?? adjustment?.visit_id;
  if (visitId != null) {
    const { rows } = await db.query<{ patient_id: number | null }>(
      `SELECT patient_id FROM visits WHERE id = $1${lock}`, [visitId]);
    if (!rows[0] || rows[0].patient_id !== input.patientId) throw new DocumentAssociationError();
  }
  const caseId = input.orthoCaseId ?? adjustment?.case_id;
  if (caseId != null) {
    const { rows } = await db.query<{ patient_id: number }>(
      `SELECT patient_id FROM ortho_cases WHERE id = $1${lock}`, [caseId]);
    if (!rows[0] || rows[0].patient_id !== input.patientId) throw new DocumentAssociationError();
  }
  if (adjustment) {
    const { rows } = await db.query<AdjustmentLink>(
      `SELECT case_id, visit_id FROM ortho_adjustments WHERE id = $1${lock}`, [input.adjustmentId]);
    if (!rows[0] || rows[0].case_id !== adjustment.case_id || rows[0].visit_id !== adjustment.visit_id) {
      throw new DocumentAssociationError();
    }
  }
  if (input.parentDocumentId != null) {
    const { rowCount } = await db.query(
      `SELECT id FROM patient_documents
       WHERE id = $1 AND patient_id = $2 AND ortho_case_id IS NOT DISTINCT FROM $3::int
         AND removed_at IS NULL AND mime_type LIKE 'image/%'${lock}`,
      [input.parentDocumentId, input.patientId, input.orthoCaseId ?? null],
    );
    if (!rowCount) throw new DocumentAssociationError();
  }
}

export async function recordDocument(input: {
  patientId: number;
  visitId: number | null;
  kind: DocumentKind;
  title: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  fileBytes?: Buffer | null;
  note: string | null;
  takenOn: string | null;
  uploadedBy: string;
  orthoCaseId?: number | null;
  adjustmentId?: number | null;
  parentDocumentId?: number | null;
  photoStage?: string | null;
  photoView?: string | null;
  width?: number | null;
  height?: number | null;
}): Promise<PatientDocument> {
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    await validateDocumentAssociations(input, client);
    await lockStorageKeyForReferenceWrite(client, input.storageKey, input.fileBytes);
    const { rows } = await client.query<DocumentRow>(
      `INSERT INTO patient_documents
         (patient_id, visit_id, kind, title, mime_type, size_bytes, sha256, storage_key,
          note, taken_on, uploaded_by, ortho_case_id, adjustment_id, photo_stage, photo_view,
          width, height, parent_document_id)
       VALUES ($1, $2::int, $3, $4, $5, $6, $7, $8, $9::text, $10::date, $11,
               $12::int, $13::int, $14::text, $15::text, $16::int, $17::int, $18::int)
       RETURNING ${DOCUMENT_COLUMNS}`,
      [
        input.patientId, input.visitId, input.kind, input.title.trim(), input.mimeType,
        input.sizeBytes, input.sha256, input.storageKey,
        input.note?.trim() || null, input.takenOn, input.uploadedBy,
        input.orthoCaseId ?? null, input.adjustmentId ?? null,
        input.photoStage ?? null, input.photoView ?? null,
        input.width ?? null, input.height ?? null, input.parentDocumentId ?? null,
      ],
    );
    return toDocument(rows[0]);
  });
}

/**
 * فحص ما إذا كان المستند مرجعًا لتحليل سيفالو أو تحليل وجه سابق (أصلي أو في مساحة التقويم).
 * يُستخدم لمنع استبدال أو إخفاء أو تغيير تصنيف أصل مرتبط بتحليل سابق حفاظًا على الإحداثيات والمعايرة.
 */
export async function documentHasAnalysisReference(
  documentId: number,
  client?: DbClient,
): Promise<boolean> {
  const runner = client ?? getPool();
  const cephRef = await runner.query(
    `SELECT 1 FROM ceph_analyses WHERE document_id = $1 AND status <> 'discarded' LIMIT 1`,
    [documentId],
  );
  if (cephRef.rows.length > 0) return true;

  const docToken = `doc-${documentId}`;
  const docIdText = String(documentId);

  const clinicalWsRef = await runner.query(
    `SELECT 1
       FROM ortho_clinical_workspaces
      WHERE (
        orthocore_case IS NOT NULL
        AND jsonb_typeof(orthocore_case) = 'object'
        AND (
          EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(orthocore_case->'analyses') = 'array'
                     THEN orthocore_case->'analyses'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'linkedMediaId' = $1 OR elem->>'mediaId' = $1 OR elem->>'documentId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(orthocore_case->'frontalDrafts') = 'array'
                     THEN orthocore_case->'frontalDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'linkedMediaId' = $1 OR elem->>'documentId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(orthocore_case->'facialDrafts') = 'array'
                     THEN orthocore_case->'facialDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'linkedMediaId' = $1 OR elem->>'documentId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(orthocore_case->'miniFrontalDrafts') = 'array'
                     THEN orthocore_case->'miniFrontalDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $2 OR elem->>'linkedMediaId' = $1)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(orthocore_case->'miniFacialDrafts') = 'array'
                     THEN orthocore_case->'miniFacialDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $2 OR elem->>'linkedMediaId' = $1)
          )
        )
      )
      OR (
        approved_analyses IS NOT NULL
        AND jsonb_typeof(approved_analyses) = 'array'
        AND EXISTS (
          SELECT 1
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(approved_analyses) = 'array'
                   THEN approved_analyses
                   ELSE '[]'::jsonb END
            ) AS elem
           WHERE jsonb_typeof(elem) = 'object'
             AND (elem->>'documentId' = $2 OR elem->>'linkedMediaId' = $1 OR elem->>'mediaId' = $1)
        )
      )
      OR (
        facial_photo IS NOT NULL
        AND jsonb_typeof(facial_photo) = 'object'
        AND (
          facial_photo->>'documentId' = $2
          OR (jsonb_typeof(facial_photo->'frontal') = 'object' AND facial_photo->'frontal'->>'documentId' = $2)
          OR (jsonb_typeof(facial_photo->'profile') = 'object' AND facial_photo->'profile'->>'documentId' = $2)
          OR (jsonb_typeof(facial_photo->'smile') = 'object' AND facial_photo->'smile'->>'documentId' = $2)
        )
      )
      LIMIT 1`,
    [docToken, docIdText],
  );
  if (clinicalWsRef.rows.length > 0) return true;

  const caseWsRef = await runner.query(
    `SELECT 1
       FROM ortho_case_workspaces w
      WHERE (
        w.workspace_json IS NOT NULL
        AND jsonb_typeof(w.workspace_json) = 'object'
        AND (
          (jsonb_typeof(w.workspace_json->'ceph') = 'object'
            AND (w.workspace_json->'ceph'->>'documentId' = $3 OR w.workspace_json->'ceph'->>'linkedMediaId' = $2))
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(w.workspace_json->'analyses') = 'array'
                     THEN w.workspace_json->'analyses'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'linkedMediaId' = $2 OR elem->>'mediaId' = $2 OR elem->>'documentId' = $3)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(w.workspace_json->'miniFrontalDrafts') = 'array'
                     THEN w.workspace_json->'miniFrontalDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $3 OR elem->>'linkedMediaId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(w.workspace_json->'miniFacialDrafts') = 'array'
                     THEN w.workspace_json->'miniFacialDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $3 OR elem->>'linkedMediaId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(w.workspace_json->'frontalDrafts') = 'array'
                     THEN w.workspace_json->'frontalDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $3 OR elem->>'linkedMediaId' = $2)
          )
          OR EXISTS (
            SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(w.workspace_json->'facialDrafts') = 'array'
                     THEN w.workspace_json->'facialDrafts'
                     ELSE '[]'::jsonb END
              ) AS elem
             WHERE jsonb_typeof(elem) = 'object'
               AND (elem->>'documentId' = $3 OR elem->>'linkedMediaId' = $2)
          )
        )
      )
      OR (
        (w.ceph_clinician_approved = TRUE OR w.diagnosis_approved = TRUE)
        AND (
          EXISTS (
            SELECT 1
              FROM ceph_analyses ca
             WHERE ca.document_id = $1
               AND (ca.id = w.ceph_study_id OR ca.patient_id = w.patient_id)
          )
          OR (
            w.workspace_json IS NOT NULL
            AND jsonb_typeof(w.workspace_json) = 'object'
            AND EXISTS (
              SELECT 1
                FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(w.workspace_json->'media') = 'array'
                       THEN w.workspace_json->'media'
                       ELSE '[]'::jsonb END
                ) AS elem
               WHERE jsonb_typeof(elem) = 'object'
                 AND (elem->>'id' = $2 OR elem->>'documentId' = $3)
            )
          )
        )
      )
      LIMIT 1`,
    [documentId, docToken, docIdText],
  );
  return caseWsRef.rows.length > 0;
}

/**
 * فحص ما إذا كان المستند مرتبطًا بجلسة شدّ تقويم مقفلة/معتمدة في ortho_adjustment_locks
 * سواء عبر patient_documents.adjustment_id أو عبر ألبوم صور الجلسة ortho_adjustment_photos.
 */
export async function documentHasLockedAdjustment(
  documentId: number,
  adjustmentId?: number | null,
  client?: DbClient,
): Promise<boolean> {
  const runner = client ?? getPool();

  if (typeof adjustmentId === "number" && Number.isSafeInteger(adjustmentId) && adjustmentId > 0) {
    const directLock = await runner.query(
      `SELECT 1
         FROM ortho_adjustment_locks
        WHERE adjustment_id = $1
          AND locked = TRUE
        LIMIT 1`,
      [adjustmentId],
    );
    if (directLock.rows.length > 0) return true;
  }

  const photoLock = await runner.query(
    `SELECT 1
       FROM ortho_adjustment_photos p
       JOIN ortho_adjustment_locks l ON l.adjustment_id = p.adjustment_id
      WHERE p.document_id = $1
        AND l.locked = TRUE
      LIMIT 1`,
    [documentId],
  );
  if (photoLock.rows.length > 0) return true;

  if (adjustmentId === undefined) {
    const docAdjLock = await runner.query(
      `SELECT 1
         FROM patient_documents d
         JOIN ortho_adjustment_locks l ON l.adjustment_id = d.adjustment_id
        WHERE d.id = $1
          AND d.adjustment_id IS NOT NULL
          AND l.locked = TRUE
        LIMIT 1`,
      [documentId],
    );
    if (docAdjLock.rows.length > 0) return true;
  }

  return false;
}

export async function updateDocumentClassification(input: {
  id: number;
  orthoCaseId?: number | null;
  kind?: DocumentKind;
  photoStage?: string | null;
  photoView?: string | null;
  title?: string;
  takenOn?: string | null;
  note?: string | null;
  backfillWidth?: number | null;
  backfillHeight?: number | null;
  audit?: {
    actor: string;
    actorRole: string;
    sourceIp?: string | null;
    userAgent?: string | null;
  };
}): Promise<
  | { ok: true; document: PatientDocument; before: Record<string, unknown>; after: Record<string, unknown> }
  | { ok: false; status: 400 | 404 | 409; message: string }
> {
  await ensureSchema();
  try {
    return await withTransaction(getPool(), async (client) => {
      const { rows } = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_COLUMNS} FROM patient_documents WHERE id = $1 FOR UPDATE`,
        [input.id],
      );
      const current = rows[0];
      if (!current) {
        return { ok: false as const, status: 404 as const, message: "المستند غير موجود." };
      }
      if (current.removed_at) {
        return { ok: false as const, status: 409 as const, message: "المستند مخفيّ ولا يمكن تعديل تصنيفه." };
      }

      if (await documentHasLockedAdjustment(input.id, current.adjustment_id, client)) {
        return {
          ok: false as const,
          status: 409 as const,
          message: "هذا المرفق مرتبط بجلسة تقويم مقفلة/معتمدة ولا يمكن تعديل تصنيفه أو ربطه.",
        };
      }

      const nextOrthoCaseId = input.orthoCaseId !== undefined ? input.orthoCaseId : current.ortho_case_id;
      const nextKind = input.kind !== undefined ? input.kind : current.kind;
      const nextPhotoStage = input.photoStage !== undefined ? input.photoStage : current.photo_stage;
      const nextPhotoView = input.photoView !== undefined ? input.photoView : current.photo_view;
      const nextTitle = input.title !== undefined && input.title.trim() ? input.title.trim().slice(0, 120) : current.title;
      const nextTakenOn = input.takenOn !== undefined ? input.takenOn : (current.taken_on ? dateText(current.taken_on) : null);
      const nextNote = input.note !== undefined ? (input.note?.trim() || null) : current.note;

      // Never mix previous cases' images into another case silently.
      if (
        current.ortho_case_id !== null &&
        nextOrthoCaseId !== current.ortho_case_id
      ) {
        return {
          ok: false as const,
          status: 409 as const,
          message: "هذا المرفق مرتبط بحالة تقويم سابقة ولا يُنقل تلقائيًا إلى حالة أخرى منعًا لخلط صور الحالات.",
        };
      }

      const structuralChange =
        nextOrthoCaseId !== current.ortho_case_id ||
        nextKind !== current.kind ||
        nextPhotoStage !== current.photo_stage ||
        nextPhotoView !== current.photo_view;

      if (structuralChange && (await documentHasAnalysisReference(input.id, client))) {
        return {
          ok: false as const,
          status: 409 as const,
          message: "هذا المرفق مرتبط بتحليل سيفالو أو تحليل وجه سابق ولا يمكن تغيير ارتباطه أو تصنيفه حفاظًا على الإحداثيات والمعايرة.",
        };
      }

      await validateDocumentAssociations(
        {
          patientId: current.patient_id,
          visitId: current.visit_id,
          orthoCaseId: nextOrthoCaseId,
          adjustmentId: current.adjustment_id,
          parentDocumentId: current.parent_document_id,
        },
        client,
      );

      // Non-destructive dimension backfill only when width/height were previously NULL.
      const nextWidth =
        current.width === null && typeof input.backfillWidth === "number" && input.backfillWidth > 0
          ? input.backfillWidth
          : current.width;
      const nextHeight =
        current.height === null && typeof input.backfillHeight === "number" && input.backfillHeight > 0
          ? input.backfillHeight
          : current.height;

      const updated = await client.query<DocumentRow>(
        `UPDATE patient_documents
            SET ortho_case_id = $2,
                kind = $3,
                photo_stage = $4,
                photo_view = $5,
                title = $6,
                taken_on = $7,
                note = $8,
                width = $9,
                height = $10
          WHERE id = $1
          RETURNING ${DOCUMENT_COLUMNS}`,
        [
          input.id,
          nextOrthoCaseId,
          nextKind,
          nextPhotoStage,
          nextPhotoView,
          nextTitle,
          nextTakenOn,
          nextNote,
          nextWidth,
          nextHeight,
        ],
      );

      const updatedDoc = toDocument(updated.rows[0]);
      const before = {
        orthoCaseId: current.ortho_case_id,
        kind: current.kind,
        photoStage: current.photo_stage,
        photoView: current.photo_view,
        title: current.title,
      };
      const after = {
        orthoCaseId: nextOrthoCaseId,
        kind: nextKind,
        photoStage: nextPhotoStage,
        photoView: nextPhotoView,
        title: nextTitle,
      };

      if (input.audit) {
        await insertAuditRow(client, {
          action: "document.classify",
          entity: "patient_documents",
          entityId: input.id,
          entityLabel: updatedDoc.title,
          details: {
            المريض: current.patient_id,
            قبل: before,
            بعد: after,
          },
          actor: input.audit.actor,
          actorRole: input.audit.actorRole,
        });
      }

      return {
        ok: true as const,
        document: updatedDoc,
        before,
        after,
      };
    });
  } catch (error) {
    if (error instanceof DocumentAssociationError) {
      return { ok: false, status: 400, message: error.message };
    }
    throw error;
  }
}

/**
 * إخفاء مستند — لا محوه.
 *
 * السجل الطبي شهادة، ومن يمحو بصمت يمكن أن يمحو بعد شكوى. فيبقى الصف ويبقى
 * الملف، ويُسجَّل من أخفاه ومتى **ولماذا** — والسبب إلزامي: «أُخفي بلا سبب» ليس
 * تفسيرًا يُقرأ بعد سنة.
 */
export async function removeDocument(input: {
  id: number; actor: string; note: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  await ensureSchema();
  const reason = input.note.trim();
  if (reason.length < 3) return { ok: false, message: "اكتب سبب الإخفاء." };
  if (await documentHasAnalysisReference(input.id)) {
    return {
      ok: false,
      message: "هذا المرفق مرتبط بتحليل سيفالو أو تحليل وجه سابق ولا يمكن إخفاؤه أو استبداله حفاظًا على الإحداثيات والمعايرة.",
    };
  }
  if (await documentHasLockedAdjustment(input.id)) {
    return {
      ok: false,
      message: "هذا المرفق مرتبط بجلسة تقويم مقفلة/معتمدة ولا يمكن إخفاؤه أو استبداله.",
    };
  }
  const { rowCount } = await getPool().query(
    `UPDATE patient_documents SET removed_at = NOW(), removed_by = $2, removed_note = $3
      WHERE id = $1 AND removed_at IS NULL`,
    [input.id, input.actor, reason],
  );
  if ((rowCount ?? 0) === 0) return { ok: false, message: "المستند غير موجود أو مخفيٌّ سلفًا." };
  // (PAT-3) صورةٌ أُخفيت لا تبقى صورة المريض.
  await getPool().query(`UPDATE patients SET photo_document_id = NULL WHERE photo_document_id = $1`, [input.id]);
  return { ok: true };
}

/** كل المستندات القائمة مع ما يكفي لتسميتها في الأرشيف بلا البرنامج. */
export async function documentsForArchive(): Promise<{
  id: number; patientNumber: string; patientName: string; kind: string;
  title: string; takenOn: string | null; uploadedAt: Date; storageKey: string;
}[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; patient_number: string; full_name: string; kind: string;
    title: string; taken_on: Date | null; uploaded_at: Date; storage_key: string;
  }>(
    `SELECT d.id, p.patient_number, p.full_name, d.kind, d.title, d.taken_on,
            d.uploaded_at, d.storage_key
       FROM patient_documents d JOIN patients p ON p.id = d.patient_id
      WHERE d.removed_at IS NULL
      ORDER BY p.patient_number, d.id`,
  );
  return rows.map((row) => ({
    id: row.id,
    patientNumber: row.patient_number,
    patientName: row.full_name,
    kind: row.kind,
    title: row.title,
    takenOn: row.taken_on ? dateText(row.taken_on) : null,
    uploadedAt: row.uploaded_at,
    storageKey: row.storage_key,
  }));
}

