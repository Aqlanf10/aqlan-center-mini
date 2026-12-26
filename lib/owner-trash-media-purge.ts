import { createHash, randomUUID } from "node:crypto";
import type { SessionPayload } from "./auth";
import { parseStoredConsent } from "./consent-record";
import { insertAuditRow, type DbClient } from "./db";
import {
  commitStagedRemoval,
  rollbackStagedRemoval,
  stageRemoveFileByKey,
  statFileByKey,
  type FileKeyStat,
  type StageRemoveFileResult,
  type StagedFileRemoval,
} from "./files";
import { parseLoginPhotoAsset } from "./login-photo";
import { isSafeKey } from "./storage";

/**
 * الحذف النهائي الآمن للصور والأشعة والمستندات الموجودة في سلة المالك.
 *
 * مبادئ التصميم الحاكمة:
 * 1. للمالك الموثّق حصرًا (بإثبات ملكية حيّ)، ومنفصل تمامًا عن `canDownloadFullBackup`.
 * 2. لا حذف نهائي إلا لملف موجود أصلًا في السلة (`removed_at IS NOT NULL`) وبلا أي ارتباط سريري/تقويمي/مالي/مشترك.
 * 3. الإخفاق الآمن (Fail-Closed): أي ملف مرتبط بتقرير معتمد، سجل علاجي مقفل، تحليل سيفالو،
 *    جلسة تقويم مقفلة، مساحة عمل أو مراجعة تقويم، موافقة/إقرار، وصفة، ملف ثلاثي الأبعاد/DICOM،
 *    أو محتوى مشترك على القرص يُحظر حذفه نهائيًا.
 * 4. حذف فيزيائي على مرحلتين (2-Phase): ترحيل ذرّي (`rename`) قبل اعتماد معاملة قاعدة البيانات،
 *    والتراجع الذرّي (`rollback`) إن فشل الحفظ أو تغيّر إثبات الملكية، والإزالة النهائية فقط بعد `COMMIT`.
 * 5. سجل تدقيق غير قابل للمحو (`audit_log`) + دفتر إعادة طلب آمن (Idempotent) في `hr_settings` بلا هجرات جديدة.
 */

export const OWNER_MEDIA_PURGE_LEDGER_KEY = "owner_media_purge_ledger_v1";
export const OWNER_MEDIA_TRASH_RETENTION_DAYS = 30;
export const OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR = "حذف نهائي";
export const OWNER_MEDIA_PURGE_CONFIRM_PHRASES = [
  OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
  "PERMANENT DELETE",
] as const;

const MS_PER_DAY = 86_400_000;
const PROTECTED_RETENTION_KINDS: ReadonlySet<string> = new Set(["consent", "report"]);
const PROTECTED_RETENTION_MIMES: ReadonlySet<string> = new Set([
  "application/dicom",
  "model/stl",
  "model/obj",
]);
const PRESCRIPTION_KEYWORDS_RE = /(وصف[ةه]\s*طبي|روشت[ةه]|وصف[ةه]\s*دوائ|prescription|\brx\b)/i;

const DOCUMENT_REF_KEYS: ReadonlySet<string> = new Set([
  "documentId",
  "document_id",
  "imageDocumentId",
  "linkedMediaId",
  "mediaId",
  "sourceDocumentId",
  "parentDocumentId",
  "originalDocumentId",
  "photoDocumentId",
  "xrayDocumentId",
  "fileDocumentId",
  "docId",
]);

export class OwnerMediaPurgeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "OwnerMediaPurgeError";
    this.code = code;
    this.status = status;
  }
}

export interface MediaPurgeStorageAdapter {
  statFileByKey(key: string): Promise<FileKeyStat>;
  stageRemoveFileByKey(key: string): Promise<StageRemoveFileResult>;
  rollbackStagedRemoval(staged: StagedFileRemoval): Promise<void>;
  commitStagedRemoval(staged: StagedFileRemoval): Promise<void>;
}

export const DEFAULT_MEDIA_PURGE_STORAGE: MediaPurgeStorageAdapter = {
  statFileByKey,
  stageRemoveFileByKey,
  rollbackStagedRemoval,
  commitStagedRemoval,
};

export interface MediaPurgeBlocker {
  readonly code: string;
  readonly message: string;
}

export interface MediaPurgeCheckItem {
  readonly code: string;
  readonly labelAr: string;
  readonly passed: boolean;
  readonly detailAr: string;
}

export interface SharedStorageReferenceSummary {
  readonly totalOtherReferences: number;
  readonly otherDocumentsCount: number;
  readonly expenseAttachmentsCount: number;
  readonly loginPhotoMatch: boolean;
}

export interface OwnerTrashedMediaItem {
  readonly id: number;
  readonly patientId: number;
  readonly patientNumber: string | null;
  readonly patientName: string;
  readonly kind: string;
  readonly title: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly isImage: boolean;
  readonly previewUrl: string;
  readonly uploadedBy: string;
  readonly uploadedAt: string;
  readonly removedAt: string;
  readonly removedBy: string | null;
  readonly removedNote: string | null;
  readonly restoreExpiresAt: string;
  readonly restoreDaysRemaining: number;
  readonly restoreWindowStatus: "active" | "expired";
}

export interface OwnerSoftTrashCandidateMedia {
  readonly id: number;
  readonly patientId: number;
  readonly patientNumber: string | null;
  readonly patientName: string;
  readonly kind: string;
  readonly title: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly uploadedAt: string;
}

export interface PermanentMediaPurgeReceipt {
  readonly purgeId: string;
  readonly documentId: number;
  readonly patientId: number;
  readonly patientNumber: string | null;
  readonly patientName: string;
  readonly title: string;
  readonly kind: string;
  readonly mimeType: string;
  readonly bytesFreed: number;
  readonly dbSizeBytes: number;
  readonly storageKeyPrefix: string;
  readonly sha256Prefix: string;
  readonly reason: string;
  readonly purgedAt: string;
  readonly purgedBy: string;
  readonly idempotencyKey: string | null;
}

export interface OwnerTrashedMediaBinView {
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly trashedItems: readonly OwnerTrashedMediaItem[];
  readonly activeCandidates: readonly OwnerSoftTrashCandidateMedia[];
  readonly purgedHistory: readonly PermanentMediaPurgeReceipt[];
  readonly totals: {
    readonly trashedCount: number;
    readonly trashedTotalBytes: number;
    readonly purgedCount: number;
    readonly totalBytesFreed: number;
  };
}

export interface OwnerMediaPurgePreview {
  readonly documentId: number;
  readonly patientId: number;
  readonly patientNumber: string | null;
  readonly patientName: string;
  readonly title: string;
  readonly kind: string;
  readonly mimeType: string;
  readonly isImage: boolean;
  readonly previewUrl: string;
  readonly uploadedBy: string;
  readonly uploadedAt: string;
  readonly inTrash: boolean;
  readonly removedAt: string | null;
  readonly removedBy: string | null;
  readonly removedNote: string | null;
  readonly restoreDaysRemaining: number;
  readonly restoreWindowStatus: "active" | "expired" | "not_in_trash";
  readonly dbSizeBytes: number;
  readonly actualDiskBytes: number;
  readonly diskFileExists: boolean;
  readonly expectedReclaimableBytes: number;
  readonly sharedReferences: SharedStorageReferenceSummary;
  readonly checks: readonly MediaPurgeCheckItem[];
  readonly blockers: readonly MediaPurgeBlocker[];
  readonly eligible: boolean;
  readonly purgeToken: string;
  readonly requiredConfirmPhrase: string;
  readonly backupsUntouchedGuaranteeAr: string;
}

export interface ExecuteMediaPurgeResult {
  readonly ok: true;
  readonly idempotentReplay: boolean;
  readonly alreadyPurged: boolean;
  readonly bytesFreed: number;
  readonly originalBytesFreed: number;
  readonly receipt: PermanentMediaPurgeReceipt;
  readonly summaryAr: string;
}

interface DocumentRow {
  id: number;
  patient_id: number;
  patient_number: string | null;
  patient_name: string | null;
  visit_id: number | null;
  ortho_case_id: number | null;
  adjustment_id: number | null;
  kind: string;
  title: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  storage_key: string;
  note: string | null;
  uploaded_by: string;
  uploaded_at: string | Date;
  removed_at: string | Date | null;
  removed_by: string | null;
  removed_note: string | null;
  row_revision: string;
}

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

function isImageMime(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith("image/");
}

export function isValidPurgeConfirmPhrase(phrase: unknown): boolean {
  if (typeof phrase !== "string") return false;
  const normalized = phrase.trim().replace(/\s+/g, " ");
  if (!normalized) return false;
  return OWNER_MEDIA_PURGE_CONFIRM_PHRASES.some(
    (allowed) => allowed.toLowerCase() === normalized.toLowerCase(),
  );
}

/**
 * فحص JSONB دقيق ومنظّم (بلا مطابقة نصية تقريبية) لتحديد ما إذا كان الكائن يشير إلى `documentId`.
 * يطابق المفاتيح البنيوية المعتمدة لرقم المستند أو الرمز `doc-<id>` أو `{ kind: "document", id }`.
 */
export function jsonValueReferencesDocument(value: unknown, documentId: number): boolean {
  if (value === null || value === undefined || typeof value !== "object") return false;
  const docIdText = String(documentId);
  const docToken = `doc-${documentId}`;

  const visited = new Set<unknown>();
  const stack: unknown[] = [value];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        if (item === docToken) return true;
        if (item && typeof item === "object") stack.push(item);
      }
      continue;
    }

    const record = current as Record<string, unknown>;
    if (
      record.kind === "document" &&
      (record.id === documentId || record.id === docIdText || record.id === docToken)
    ) {
      return true;
    }

    for (const [key, fieldVal] of Object.entries(record)) {
      if (fieldVal === docToken) return true;
      if (DOCUMENT_REF_KEYS.has(key)) {
        if (
          fieldVal === documentId ||
          fieldVal === docIdText ||
          fieldVal === docToken
        ) {
          return true;
        }
      }
      if (key === "id" && fieldVal === docToken) {
        return true;
      }
      if (fieldVal && typeof fieldVal === "object") {
        stack.push(fieldVal);
      }
    }
  }

  return false;
}

async function tableExists(client: DbClient, tableName: string): Promise<boolean> {
  const { rows: [reg] } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS ok",
    [`public.${tableName}`],
  );
  return Boolean(reg?.ok);
}

async function getTableColumns(client: DbClient, tableName: string): Promise<Set<string>> {
  const { rows } = await client.query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [tableName],
  );
  return new Set(rows.map((r) => r.column_name));
}

async function readPurgeLedger(
  client: DbClient,
  lock: boolean,
  updatedBy = "system",
): Promise<PermanentMediaPurgeReceipt[]> {
  if (!(await tableExists(client, "hr_settings"))) return [];
  if (lock) {
    await client.query(
      `INSERT INTO hr_settings(key, value, description, updated_by)
       VALUES ($1, '{"version":1,"items":[]}'::jsonb, $2, $3)
       ON CONFLICT (key) DO NOTHING`,
      [OWNER_MEDIA_PURGE_LEDGER_KEY, "Immutable verified-owner media permanent purge receipts", updatedBy],
    );
  }
  const { rows } = await client.query<{
    value: { version: number; items: PermanentMediaPurgeReceipt[] };
  }>(
    `SELECT value FROM hr_settings WHERE key = $1 ${lock ? "FOR UPDATE" : ""}`,
    [OWNER_MEDIA_PURGE_LEDGER_KEY],
  );
  if (!rows.length) return [];
  const ledger = rows[0].value;
  if (ledger?.version !== 1 || !Array.isArray(ledger.items)) {
    throw new OwnerMediaPurgeError(
      "corrupt_purge_ledger",
      500,
      "تعذّرت قراءة سجل الحذف النهائي الآمن للوسائط.",
    );
  }
  return ledger.items;
}

async function writePurgeLedger(
  client: DbClient,
  items: PermanentMediaPurgeReceipt[],
  session: SessionPayload,
): Promise<void> {
  const result = await client.query(
    `UPDATE hr_settings
        SET value = $2::jsonb, updated_at = clock_timestamp(), updated_by = $3
      WHERE key = $1
      RETURNING key`,
    [OWNER_MEDIA_PURGE_LEDGER_KEY, JSON.stringify({ version: 1, items }), session.username],
  );
  if (result.rows.length !== 1) {
    throw new OwnerMediaPurgeError(
      "purge_ledger_not_persisted",
      500,
      "تعذّر حفظ إيصال الحذف النهائي الآمن.",
    );
  }
}

async function fetchDocumentRow(
  client: DbClient,
  documentId: number,
  lock: boolean,
): Promise<DocumentRow | null> {
  if (!(await tableExists(client, "patient_documents"))) return null;
  const cols = await getTableColumns(client, "patient_documents");
  const hasPatients = await tableExists(client, "patients");
  const orthoCol = cols.has("ortho_case_id") ? "d.ortho_case_id" : "NULL::int AS ortho_case_id";
  const adjCol = cols.has("adjustment_id") ? "d.adjustment_id" : "NULL::int AS adjustment_id";
  const visitCol = cols.has("visit_id") ? "d.visit_id" : "NULL::int AS visit_id";
  const noteCol = cols.has("note") ? "d.note" : "NULL::text AS note";
  const lockSql = lock ? "FOR UPDATE OF d" : "";

  const sql = hasPatients
    ? `SELECT d.id, d.patient_id, p.patient_number, p.full_name AS patient_name,
              ${visitCol}, ${orthoCol}, ${adjCol},
              d.kind, d.title, d.mime_type, d.size_bytes, d.sha256, d.storage_key,
              ${noteCol}, d.uploaded_by, d.uploaded_at,
              d.removed_at, d.removed_by, d.removed_note,
              d.xmin::text AS row_revision
         FROM patient_documents d
         LEFT JOIN patients p ON p.id = d.patient_id
        WHERE d.id = $1
        ${lockSql}`
    : `SELECT d.id, d.patient_id, NULL::text AS patient_number, NULL::text AS patient_name,
              ${visitCol}, ${orthoCol}, ${adjCol},
              d.kind, d.title, d.mime_type, d.size_bytes, d.sha256, d.storage_key,
              ${noteCol}, d.uploaded_by, d.uploaded_at,
              d.removed_at, d.removed_by, d.removed_note,
              d.xmin::text AS row_revision
         FROM patient_documents d
        WHERE d.id = $1
        ${lockSql}`;

  const { rows } = await client.query<DocumentRow>(sql, [documentId]);
  return rows[0] ?? null;
}

export async function inspectSharedStorageReferences(
  client: DbClient,
  documentId: number,
  storageKey: string,
  sha256: string,
): Promise<SharedStorageReferenceSummary> {
  const { rows: [otherDocs] } = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM patient_documents
      WHERE id <> $1
        AND (storage_key = $2 OR sha256 = $3)`,
    [documentId, storageKey, sha256],
  );
  const otherDocumentsCount = Number(otherDocs?.cnt ?? 0);

  let expenseAttachmentsCount = 0;
  if (await tableExists(client, "expense_attachments")) {
    const { rows: [expRow] } = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
         FROM expense_attachments
        WHERE storage_key = $1 OR sha256 = $2`,
      [storageKey, sha256],
    );
    expenseAttachmentsCount = Number(expRow?.cnt ?? 0);
  }

  let loginPhotoMatch = false;
  if (await tableExists(client, "settings")) {
    const { rows: [settingRow] } = await client.query<{ value: string }>(
      "SELECT value FROM settings WHERE key = $1",
      ["clinic.login_photo_asset"],
    );
    const raw = settingRow?.value ?? "";
    if (raw.trim()) {
      const parsed = parseLoginPhotoAsset(raw);
      if (parsed) {
        loginPhotoMatch = parsed.key === storageKey || parsed.sha256 === sha256;
      } else {
        // Fail closed if setting is unparseable yet mentions the key/hash
        loginPhotoMatch = raw.includes(storageKey) || raw.includes(sha256);
      }
    }
  }

  const totalOtherReferences =
    otherDocumentsCount + expenseAttachmentsCount + (loginPhotoMatch ? 1 : 0);

  return {
    totalOtherReferences,
    otherDocumentsCount,
    expenseAttachmentsCount,
    loginPhotoMatch,
  };
}

async function checkOrthoAndClinicalWorkspaceRefs(
  client: DbClient,
  doc: DocumentRow,
): Promise<{
  clinicalWorkspace: boolean;
  clinicalWorkspaceRevision: boolean;
  caseWorkspace: boolean;
  assessmentRevision: boolean;
}> {
  let clinicalWorkspace = false;
  if (await tableExists(client, "ortho_clinical_workspaces")) {
    const cols = await getTableColumns(client, "ortho_clinical_workspaces");
    const jsonCols = [
      "orthocore_case",
      "approved_analyses",
      "facial_photo",
      "model_3d",
      "cbct",
      "presentation",
      "diagnosis_summary",
      "treatment_plan",
      "clinical_exam",
      "cast_inputs",
      "retention",
    ].filter((c) => cols.has(c));

    if (jsonCols.length > 0) {
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT ${jsonCols.join(", ")}
           FROM ortho_clinical_workspaces
          WHERE patient_id = $1
             OR ($2::int IS NOT NULL AND ortho_case_id = $2::int)`,
        [doc.patient_id, doc.ortho_case_id],
      );
      for (const row of rows) {
        if (jsonCols.some((c) => jsonValueReferencesDocument(row[c], doc.id))) {
          clinicalWorkspace = true;
          break;
        }
      }
    }
  }

  let clinicalWorkspaceRevision = false;
  if (await tableExists(client, "ortho_clinical_workspace_revisions")) {
    const { rows } = await client.query<{ snapshot: unknown }>(
      `SELECT snapshot
         FROM ortho_clinical_workspace_revisions
        WHERE patient_id = $1
           OR ($2::int IS NOT NULL AND ortho_case_id = $2::int)`,
      [doc.patient_id, doc.ortho_case_id],
    );
    for (const row of rows) {
      if (jsonValueReferencesDocument(row.snapshot, doc.id)) {
        clinicalWorkspaceRevision = true;
        break;
      }
    }
  }

  let caseWorkspace = false;
  if (await tableExists(client, "ortho_case_workspaces")) {
    const { rows } = await client.query<{ workspace_json: unknown }>(
      `SELECT workspace_json
         FROM ortho_case_workspaces
        WHERE patient_id = $1`,
      [doc.patient_id],
    );
    for (const row of rows) {
      if (jsonValueReferencesDocument(row.workspace_json, doc.id)) {
        caseWorkspace = true;
        break;
      }
    }
  }

  let assessmentRevision = false;
  if (await tableExists(client, "ortho_assessment_revisions")) {
    const cols = await getTableColumns(client, "ortho_assessment_revisions");
    const whereClause = cols.has("recorded_patient_id")
      ? "WHERE patient_id = $1 OR recorded_patient_id = $1 OR ($2::int IS NOT NULL AND ortho_case_id = $2::int)"
      : "WHERE patient_id = $1 OR ($2::int IS NOT NULL AND ortho_case_id = $2::int)";
    const { rows } = await client.query<{ content: unknown }>(
      `SELECT content FROM ortho_assessment_revisions ${whereClause}`,
      [doc.patient_id, doc.ortho_case_id],
    );
    for (const row of rows) {
      if (jsonValueReferencesDocument(row.content, doc.id)) {
        assessmentRevision = true;
        break;
      }
    }
  }

  return {
    clinicalWorkspace,
    clinicalWorkspaceRevision,
    caseWorkspace,
    assessmentRevision,
  };
}

async function checkAdditionalForeignKeyReferences(
  client: DbClient,
  documentId: number,
): Promise<string[]> {
  const alreadyHandled = new Set([
    "ceph_analyses:document_id",
    "ortho_adjustment_photos:document_id",
    "patient_documents:parent_document_id",
    "patients:photo_document_id",
  ]);
  const { rows: fks } = await client.query<{ table_name: string; column_name: string }>(`
    SELECT DISTINCT c.relname AS table_name, a.attname AS column_name
      FROM pg_catalog.pg_constraint fk
      JOIN pg_catalog.pg_class c ON c.oid = fk.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = fk.conkey[1]
     WHERE fk.contype = 'f'
       AND n.nspname = 'public'
       AND fk.confrelid = 'public.patient_documents'::regclass
       AND cardinality(fk.conkey) = 1
       AND cardinality(fk.confkey) = 1
       AND fk.confkey[1] = (
         SELECT attnum FROM pg_catalog.pg_attribute
          WHERE attrelid = 'public.patient_documents'::regclass AND attname = 'id'
       )
     ORDER BY c.relname, a.attname
  `);

  const matchedTables: string[] = [];
  for (const fk of fks) {
    const sig = `${fk.table_name}:${fk.column_name}`;
    if (alreadyHandled.has(sig)) continue;
    if (
      !/^[a-z_][a-z0-9_]*$/.test(fk.table_name) ||
      !/^[a-z_][a-z0-9_]*$/.test(fk.column_name)
    ) {
      throw new Error("Unexpected patient_documents foreign key identifier");
    }
    const { rows: [found] } = await client.query<{ linked: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM public."${fk.table_name}" WHERE "${fk.column_name}" = $1) AS linked`,
      [documentId],
    );
    if (found?.linked) {
      matchedTables.push(fk.table_name);
    }
  }
  return matchedTables;
}

export async function inspectDocumentPurgeEligibility(
  client: DbClient,
  documentId: number,
  now = new Date(),
  storage: MediaPurgeStorageAdapter = DEFAULT_MEDIA_PURGE_STORAGE,
  lockDocumentRow = false,
): Promise<OwnerMediaPurgePreview> {
  const doc = await fetchDocumentRow(client, documentId, lockDocumentRow);
  if (!doc) {
    throw new OwnerMediaPurgeError("document_not_found", 404, "المستند أو الصورة المطلوبة غير موجودة.");
  }

  const blockers: MediaPurgeBlocker[] = [];
  const checks: MediaPurgeCheckItem[] = [];
  const nowMs = now.getTime();
  const removedIso = toIso(doc.removed_at);
  const inTrash = removedIso !== null;

  let restoreDaysRemaining = 0;
  let restoreWindowStatus: "active" | "expired" | "not_in_trash" = "not_in_trash";
  if (inTrash && removedIso) {
    const expiresMs = Date.parse(removedIso) + OWNER_MEDIA_TRASH_RETENTION_DAYS * MS_PER_DAY;
    if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
      restoreWindowStatus = "active";
      restoreDaysRemaining = Math.max(0, Math.ceil((expiresMs - nowMs) / MS_PER_DAY));
    } else {
      restoreWindowStatus = "expired";
    }
  }

  // 1. Must already reside in Owner Trash (removed_at IS NOT NULL)
  if (!inTrash) {
    blockers.push({
      code: "document_not_in_trash",
      message: "الملف نشط ولم يُنقل إلى سلة المحذوفات بعد؛ يجب نقله للسلة أولًا قبل أي حذف نهائي.",
    });
  }
  checks.push({
    code: "in_trash",
    labelAr: "الوجود داخل سلة المحذوفات",
    passed: inTrash,
    detailAr: inTrash
      ? `الملف موجود في السلة منذ ${removedIso}.`
      : "الملف ما زال نشطًا خارج سلة المحذوفات.",
  });

  // 2. Retention policy checks (consent, report, DICOM, 3D model, prescription)
  const retentionReasons: string[] = [];
  if (PROTECTED_RETENTION_KINDS.has(doc.kind)) {
    if (doc.kind === "consent") {
      blockers.push({
        code: "retention_consent_protected",
        message: "إقرارات وموافقات المرضى محمية بسياسة حفظ السجلات الطبية ويُمنع حذفها نهائيًا.",
      });
      retentionReasons.push("إقرار موافقة");
    } else if (doc.kind === "report") {
      blockers.push({
        code: "retention_report_protected",
        message: "التقارير الطبية المعتمدة محمية بسياسة السجلات ويُمنع حذفها نهائيًا.",
      });
      retentionReasons.push("تقرير طبي");
    }
  }
  if (parseStoredConsent(doc.note) !== null) {
    if (!blockers.some((b) => b.code === "retention_consent_protected")) {
      blockers.push({
        code: "retention_consent_protected",
        message: "يحمل هذا المرفق سجل إقرار موافقة موقّع ويُمنع حذفه نهائيًا.",
      });
      retentionReasons.push("إقرار موقّع");
    }
  }
  const normalizedMime = doc.mime_type.toLowerCase();
  if (PROTECTED_RETENTION_MIMES.has(normalizedMime)) {
    if (normalizedMime === "application/dicom") {
      blockers.push({
        code: "retention_dicom_protected",
        message: "ملفات الأشعة التشخيصية DICOM محمية بسياسة حفظ السجلات ويُمنع حذفها نهائيًا.",
      });
      retentionReasons.push("DICOM تشخيصي");
    } else {
      blockers.push({
        code: "retention_3d_model_protected",
        message: "النماذج الثلاثية الأبعاد (STL/OBJ) محمية بسياسة حفظ السجلات ويُمنع حذفها نهائيًا.",
      });
      retentionReasons.push("نموذج 3D");
    }
  }
  if (
    PRESCRIPTION_KEYWORDS_RE.test(doc.title) ||
    (doc.note !== null && PRESCRIPTION_KEYWORDS_RE.test(doc.note))
  ) {
    blockers.push({
      code: "retention_prescription_protected",
      message: "المستند المصنّف كوصفة طبية محمي بسياسة حفظ السجلات ويُمنع حذفه نهائيًا.",
    });
    retentionReasons.push("وصفة طبية");
  }
  checks.push({
    code: "retention_policy",
    labelAr: "سياسة حفظ السجلات والتقارير والموافقات والوصفات",
    passed: retentionReasons.length === 0,
    detailAr:
      retentionReasons.length === 0
        ? "ليس تقريرًا أو موافقة أو وصفة أو ملفًا تشخيصيًا ملزمًا بالحفظ الدائم."
        : `محمي بسياسة الحفظ: ${retentionReasons.join("، ")}.`,
  });

  // 3. Locked / signed clinical visit & prescription records
  let visitBlocked = false;
  if (doc.visit_id !== null && (await tableExists(client, "visits"))) {
    const vCols = await getTableColumns(client, "visits");
    const signedCol = vCols.has("signed_at") ? "signed_at" : "NULL::timestamptz AS signed_at";
    const invCol = vCols.has("invoice_id") ? "invoice_id" : "NULL::int AS invoice_id";
    const { rows: [visit] } = await client.query<{
      id: number;
      status: string;
      signed_at: unknown;
      invoice_id: number | null;
    }>(
      `SELECT id, status, ${signedCol}, ${invCol} FROM visits WHERE id = $1`,
      [doc.visit_id],
    );
    if (visit) {
      const lockedByStatus =
        visit.signed_at !== null ||
        visit.invoice_id !== null ||
        !["waiting", "arrived"].includes(visit.status);
      if (lockedByStatus) {
        visitBlocked = true;
        blockers.push({
          code: "linked_locked_visit",
          message: "الملف مرتبط بزيارة علاجية مقفلة أو موقّعة أو مفوترة ويُمنع حذفه نهائيًا.",
        });
      } else {
        // Even on an unsigned visit, block if clinical procedures, diagnoses, or prescriptions exist.
        const clinicalTables = ["prescriptions", "patient_diagnoses", "visit_procedures"];
        for (const tbl of clinicalTables) {
          if (await tableExists(client, tbl)) {
            const tCols = await getTableColumns(client, tbl);
            if (tCols.has("visit_id")) {
              const { rows: [c] } = await client.query<{ linked: boolean }>(
                `SELECT EXISTS(SELECT 1 FROM ${tbl} WHERE visit_id = $1) AS linked`,
                [doc.visit_id],
              );
              if (c?.linked) {
                visitBlocked = true;
                blockers.push({
                  code: "linked_clinical_visit_records",
                  message: "الملف مرتبط بزيارة تحتوي على تشخيص أو وصفة أو إجراءات سريرية ويُمنع حذفه نهائيًا.",
                });
                break;
              }
            }
          }
        }
      }
    }
  }
  checks.push({
    code: "clinical_visit_lock",
    labelAr: "الارتباط بزيارة علاجية مقفلة أو وصفة أو تشخيص",
    passed: !visitBlocked,
    detailAr: visitBlocked
      ? "مرتبط بسجل علاجي مقفل أو زيارة موقّعة/مفوترة."
      : "غير مرتبط بزيارة علاجية مقفلة أو وصفة.",
  });

  // 4. Cephalometric analyses & Orthodontic workspaces/revisions/adjustments
  let cephLinked = false;
  if (await tableExists(client, "ceph_analyses")) {
    const { rows: [c] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM ceph_analyses WHERE document_id = $1) AS linked",
      [doc.id],
    );
    if (c?.linked) {
      cephLinked = true;
      blockers.push({
        code: "linked_ceph_analysis",
        message: "الملف مرتبط بتحليل سيفالومتري (حفاظًا على الإحداثيات والمعايرة) ويُمنع حذفه نهائيًا.",
      });
    }
  }

  let orthoAdjustmentLinked = false;
  if (await tableExists(client, "ortho_adjustment_photos")) {
    const { rows: [p] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM ortho_adjustment_photos WHERE document_id = $1) AS linked",
      [doc.id],
    );
    if (p?.linked) {
      orthoAdjustmentLinked = true;
      blockers.push({
        code: "linked_ortho_adjustment_photo",
        message: "الملف مرتبط بألبوم جلسة شدّ تقويم ويُمنع حذفه نهائيًا.",
      });
    }
  }
  if (doc.adjustment_id !== null && (await tableExists(client, "ortho_adjustment_locks"))) {
    const { rows: [l] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM ortho_adjustment_locks WHERE adjustment_id = $1 AND locked = TRUE) AS linked",
      [doc.adjustment_id],
    );
    if (l?.linked) {
      orthoAdjustmentLinked = true;
      blockers.push({
        code: "linked_locked_ortho_adjustment",
        message: "الملف مرتبط بجلسة تقويم مقفلة ومعتمدة ويُمنع حذفه نهائيًا.",
      });
    }
  }

  const wsRefs = await checkOrthoAndClinicalWorkspaceRefs(client, doc);
  if (wsRefs.clinicalWorkspace) {
    blockers.push({
      code: "linked_ortho_clinical_workspace",
      message: "الملف مستخدم في مساحة التقويم السريرية أو التحليلات المعتمدة أو العروض ويُمنع حذفه نهائيًا.",
    });
  }
  if (wsRefs.clinicalWorkspaceRevision) {
    blockers.push({
      code: "linked_ortho_workspace_revision",
      message: "الملف محفوظ في مراجعة تاريخية غير قابلة للتعديل لمساحة التقويم ويُمنع حذفه نهائيًا.",
    });
  }
  if (wsRefs.caseWorkspace) {
    blockers.push({
      code: "linked_ortho_case_workspace",
      message: "الملف مرتبط بمساحة حالة التقويم أو مسودات التحليل ويُمنع حذفه نهائيًا.",
    });
  }
  if (wsRefs.assessmentRevision) {
    blockers.push({
      code: "linked_ortho_assessment_revision",
      message: "الملف مرجع معتمد في سجل تقييمات التقويم غير القابل للحذف ويُمنع حذفه نهائيًا.",
    });
  }

  const orthoClean =
    !cephLinked &&
    !orthoAdjustmentLinked &&
    !wsRefs.clinicalWorkspace &&
    !wsRefs.clinicalWorkspaceRevision &&
    !wsRefs.caseWorkspace &&
    !wsRefs.assessmentRevision;
  checks.push({
    code: "ortho_and_ceph",
    labelAr: "الارتباط بالسيفالو ومساحات ومراجعات وجلسات التقويم",
    passed: orthoClean,
    detailAr: orthoClean
      ? "لا يوجد أي ارتباط بسيفالو أو جلسة تقويم أو مراجعة سريرية."
      : "الملف مرتبط بتحليل سيفالو أو مساحة/مراجعة/جلسة تقويم.",
  });

  // 5. Patient avatar, derived children, and any dynamic FK referencing patient_documents
  let structuralBlocked = false;
  if (await tableExists(client, "patients")) {
    const pCols = await getTableColumns(client, "patients");
    if (pCols.has("photo_document_id")) {
      const { rows: [avatar] } = await client.query<{ linked: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM patients WHERE photo_document_id = $1) AS linked",
        [doc.id],
      );
      if (avatar?.linked) {
        structuralBlocked = true;
        blockers.push({
          code: "linked_patient_avatar",
          message: "الملف مضبوط حاليًا كصورة شخصية لملف مريض ويُمنع حذفه نهائيًا.",
        });
      }
    }
  }
  const docCols = await getTableColumns(client, "patient_documents");
  if (docCols.has("parent_document_id")) {
    const { rows: [child] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM patient_documents WHERE parent_document_id = $1) AS linked",
      [doc.id],
    );
    if (child?.linked) {
      structuralBlocked = true;
      blockers.push({
        code: "linked_derived_child_documents",
        message: "توجد نسخ مشتقة/معالجة تعتمد على هذا الأصل (`parent_document_id`) ويُمنع حذفه نهائيًا.",
      });
    }
  }
  const extraFkTables = await checkAdditionalForeignKeyReferences(client, doc.id);
  if (extraFkTables.length > 0) {
    structuralBlocked = true;
    blockers.push({
      code: "linked_foreign_key_record",
      message: `توجد سجلات مرتبطة بهذا المستند في النظام (${extraFkTables.join(", ")}) ويُمنع حذفه نهائيًا.`,
    });
  }
  checks.push({
    code: "structural_references",
    labelAr: "الصورة الشخصية والنسخ المشتقة والروابط المرجعية",
    passed: !structuralBlocked,
    detailAr: structuralBlocked
      ? "توجد مراجع نشطة أو نسخ مشتقة تعتمد على هذا الملف."
      : "لا توجد نسخ مشتقة أو روابط مرجعية أخرى.",
  });

  // 6. Shared physical storage content check across patient_documents, expense_attachments, login_photo_asset
  const sharedReferences = await inspectSharedStorageReferences(
    client,
    doc.id,
    doc.storage_key,
    doc.sha256,
  );
  if (sharedReferences.totalOtherReferences > 0) {
    blockers.push({
      code: "shared_storage_content",
      message: `المحتوى الفعلي لهذا الملف مشترك مع ${sharedReferences.totalOtherReferences} سجل/مرفق آخر؛ يُمنع حذفه نهائيًا حمايةً للمراجع المشتركة.`,
    });
  }
  checks.push({
    code: "shared_content",
    labelAr: "تفرد المحتوى الفعلي على القرص (عدم المشاركة)",
    passed: sharedReferences.totalOtherReferences === 0,
    detailAr:
      sharedReferences.totalOtherReferences === 0
        ? "الملف الفعلي غير مشترك مع أي مستند أو مرفق صرف أو صورة شاشة دخول."
        : `مشترك مع ${sharedReferences.totalOtherReferences} مرجع آخر (مستندات: ${sharedReferences.otherDocumentsCount}، مصروفات: ${sharedReferences.expenseAttachmentsCount}${sharedReferences.loginPhotoMatch ? "، صورة الدخول" : ""}).`,
  });

  // 7. Storage key validation & physical disk presence
  const safeKey = isSafeKey(doc.storage_key);
  let diskStat: FileKeyStat = { exists: false, sizeBytes: 0 };
  if (!safeKey) {
    blockers.push({
      code: "invalid_storage_key",
      message: "مفتاح التخزين غير صالح ولا ينتمي لنطاق مجلد المستندات الآمن.",
    });
  } else {
    diskStat = await storage.statFileByKey(doc.storage_key);
    if (!diskStat.exists) {
      blockers.push({
        code: "storage_file_missing",
        message: "الملف الفعلي غير موجود حاليًا في مجلد التخزين؛ لا يمكن تنفيذ الحذف النهائي قبل مراجعة القرص.",
      });
    }
  }
  checks.push({
    code: "disk_integrity",
    labelAr: "سلامة مسار التخزين ووجود الملف على القرص",
    passed: safeKey && diskStat.exists,
    detailAr:
      safeKey && diskStat.exists
        ? `الملف موجود في مجلد المستندات وحجمه الفعلي ${diskStat.sizeBytes.toLocaleString("en-US")} بايت.`
        : "تعذّر التحقق من وجود الملف الفعلي في مجلد التخزين الآمن.",
  });

  const dbSizeBytes = Number(doc.size_bytes ?? 0);
  const eligible = blockers.length === 0;
  const expectedReclaimableBytes = eligible ? diskStat.sizeBytes : 0;

  const purgeToken = sha256Hex({
    v: 1,
    documentId: doc.id,
    patientId: doc.patient_id,
    rowRevision: doc.row_revision,
    removedAt: removedIso,
    storageKey: doc.storage_key,
    sha256: doc.sha256,
    dbSizeBytes,
    actualDiskBytes: diskStat.sizeBytes,
    sharedReferences,
    eligible,
    blockers: blockers.map((b) => b.code),
  }).slice(0, 40);

  return {
    documentId: doc.id,
    patientId: doc.patient_id,
    patientNumber: doc.patient_number ?? `#${doc.patient_id}`,
    patientName: doc.patient_name ?? `مريض #${doc.patient_id}`,
    title: doc.title,
    kind: doc.kind,
    mimeType: doc.mime_type,
    isImage: isImageMime(doc.mime_type),
    previewUrl: `/api/documents/${doc.id}?variant=preview`,
    uploadedBy: doc.uploaded_by,
    uploadedAt: toIso(doc.uploaded_at) ?? "",
    inTrash,
    removedAt: removedIso,
    removedBy: doc.removed_by,
    removedNote: doc.removed_note,
    restoreDaysRemaining,
    restoreWindowStatus,
    dbSizeBytes,
    actualDiskBytes: diskStat.sizeBytes,
    diskFileExists: diskStat.exists,
    expectedReclaimableBytes,
    sharedReferences,
    checks,
    blockers,
    eligible,
    purgeToken,
    requiredConfirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
    backupsUntouchedGuaranteeAr:
      "لا يمسّ هذا الإجراء أي نسخة احتياطية سابقة أو بيانات مرضى أخرى؛ ويقتصر على تحرير مساحة هذا الملف غير المرتبط داخل مجلد المستندات فقط.",
  };
}

export async function loadOwnerTrashedMediaView(
  client: DbClient,
  now = new Date(),
): Promise<OwnerTrashedMediaBinView> {
  const nowMs = now.getTime();
  const hasDocs = await tableExists(client, "patient_documents");
  const hasPatients = await tableExists(client, "patients");
  const purgedHistory = (await readPurgeLedger(client, false)).slice().reverse();

  let trashedItems: OwnerTrashedMediaItem[] = [];
  let activeCandidates: OwnerSoftTrashCandidateMedia[] = [];

  if (hasDocs) {
    const trashedSql = hasPatients
      ? `SELECT d.id, d.patient_id, p.patient_number, p.full_name AS patient_name,
                d.kind, d.title, d.mime_type, d.size_bytes,
                d.uploaded_by, d.uploaded_at, d.removed_at, d.removed_by, d.removed_note
           FROM patient_documents d
           LEFT JOIN patients p ON p.id = d.patient_id
          WHERE d.removed_at IS NOT NULL
          ORDER BY d.removed_at DESC, d.id DESC
          LIMIT 100`
      : `SELECT d.id, d.patient_id, NULL::text AS patient_number, NULL::text AS patient_name,
                d.kind, d.title, d.mime_type, d.size_bytes,
                d.uploaded_by, d.uploaded_at, d.removed_at, d.removed_by, d.removed_note
           FROM patient_documents d
          WHERE d.removed_at IS NOT NULL
          ORDER BY d.removed_at DESC, d.id DESC
          LIMIT 100`;

    const { rows: trashedRows } = await client.query<{
      id: number;
      patient_id: number;
      patient_number: string | null;
      patient_name: string | null;
      kind: string;
      title: string;
      mime_type: string;
      size_bytes: string | number;
      uploaded_by: string;
      uploaded_at: string | Date;
      removed_at: string | Date;
      removed_by: string | null;
      removed_note: string | null;
    }>(trashedSql);

    trashedItems = trashedRows.map((row) => {
      const removedIso = toIso(row.removed_at) ?? new Date(nowMs).toISOString();
      const expiresMs = Date.parse(removedIso) + OWNER_MEDIA_TRASH_RETENTION_DAYS * MS_PER_DAY;
      const expired = !Number.isFinite(expiresMs) || expiresMs <= nowMs;
      const restoreDaysRemaining = expired ? 0 : Math.max(0, Math.ceil((expiresMs - nowMs) / MS_PER_DAY));
      return {
        id: Number(row.id),
        patientId: Number(row.patient_id),
        patientNumber: row.patient_number ?? `#${row.patient_id}`,
        patientName: row.patient_name ?? `مريض #${row.patient_id}`,
        kind: row.kind,
        title: row.title,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes ?? 0),
        isImage: isImageMime(row.mime_type),
        previewUrl: `/api/documents/${row.id}?variant=preview`,
        uploadedBy: row.uploaded_by,
        uploadedAt: toIso(row.uploaded_at) ?? "",
        removedAt: removedIso,
        removedBy: row.removed_by,
        removedNote: row.removed_note,
        restoreExpiresAt: new Date(expiresMs).toISOString(),
        restoreDaysRemaining,
        restoreWindowStatus: expired ? "expired" : "active",
      };
    });

    const candidatesSql = hasPatients
      ? `SELECT d.id, d.patient_id, p.patient_number, p.full_name AS patient_name,
                d.kind, d.title, d.mime_type, d.size_bytes, d.uploaded_at
           FROM patient_documents d
           LEFT JOIN patients p ON p.id = d.patient_id
          WHERE d.removed_at IS NULL
            AND d.kind NOT IN ('consent', 'report')
          ORDER BY d.id DESC
          LIMIT 40`
      : `SELECT d.id, d.patient_id, NULL::text AS patient_number, NULL::text AS patient_name,
                d.kind, d.title, d.mime_type, d.size_bytes, d.uploaded_at
           FROM patient_documents d
          WHERE d.removed_at IS NULL
            AND d.kind NOT IN ('consent', 'report')
          ORDER BY d.id DESC
          LIMIT 40`;

    const { rows: candidateRows } = await client.query<{
      id: number;
      patient_id: number;
      patient_number: string | null;
      patient_name: string | null;
      kind: string;
      title: string;
      mime_type: string;
      size_bytes: string | number;
      uploaded_at: string | Date;
    }>(candidatesSql);

    activeCandidates = candidateRows.map((row) => ({
      id: Number(row.id),
      patientId: Number(row.patient_id),
      patientNumber: row.patient_number ?? `#${row.patient_id}`,
      patientName: row.patient_name ?? `مريض #${row.patient_id}`,
      kind: row.kind,
      title: row.title,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes ?? 0),
      uploadedAt: toIso(row.uploaded_at) ?? "",
    }));
  }

  const trashedTotalBytes = trashedItems.reduce((sum, item) => sum + item.sizeBytes, 0);
  const totalBytesFreed = purgedHistory.reduce((sum, item) => sum + Number(item.bytesFreed ?? 0), 0);

  return {
    retentionDays: OWNER_MEDIA_TRASH_RETENTION_DAYS,
    autoPurge: false,
    trashedItems,
    activeCandidates,
    purgedHistory,
    totals: {
      trashedCount: trashedItems.length,
      trashedTotalBytes,
      purgedCount: purgedHistory.length,
      totalBytesFreed,
    },
  };
}

/**
 * نقل مرفق غير مرتبط إلى سلة المحذوفات (مهلة استعادة 30 يومًا دون حذف مادي).
 */
export async function softTrashDocumentForOwner(
  client: DbClient,
  session: SessionPayload,
  input: { documentId: number; reason: string },
  now = new Date(),
): Promise<{ documentId: number; removedAt: string; summaryAr: string }> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 240) {
    throw new OwnerMediaPurgeError(
      "reason_required",
      400,
      "أدخل سببًا توثيقيًا (من 3 إلى 240 حرفًا) قبل نقل الملف إلى سلة المحذوفات.",
    );
  }

  const doc = await fetchDocumentRow(client, input.documentId, true);
  if (!doc) {
    throw new OwnerMediaPurgeError("document_not_found", 404, "المستند أو الصورة غير موجودة.");
  }
  if (doc.removed_at !== null) {
    throw new OwnerMediaPurgeError("already_in_trash", 409, "هذا الملف موجود بالفعل في سلة المحذوفات.");
  }

  // Block moving protected clinical/analysis/locked documents into trash
  if (PROTECTED_RETENTION_KINDS.has(doc.kind) || parseStoredConsent(doc.note) !== null) {
    throw new OwnerMediaPurgeError(
      "retention_protected",
      409,
      "التقارير وإقرارات الموافقة محمية ولا تُنقل إلى سلة الحذف.",
    );
  }
  if (await tableExists(client, "ceph_analyses")) {
    const { rows: [c] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM ceph_analyses WHERE document_id = $1 AND status <> 'discarded') AS linked",
      [doc.id],
    );
    if (c?.linked) {
      throw new OwnerMediaPurgeError(
        "linked_ceph_analysis",
        409,
        "هذا المرفق مرتبط بتحليل سيفالومتري ولا يمكن نقله إلى السلة حفاظًا على الإحداثيات والمعايرة.",
      );
    }
  }
  if (await tableExists(client, "ortho_adjustment_locks")) {
    const { rows: [l] } = await client.query<{ linked: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM ortho_adjustment_locks l
          WHERE l.locked = TRUE
            AND (
              ($2::int IS NOT NULL AND l.adjustment_id = $2::int)
              OR EXISTS (
                SELECT 1 FROM ortho_adjustment_photos p
                 WHERE p.document_id = $1 AND p.adjustment_id = l.adjustment_id
              )
            )
       ) AS linked`,
      [doc.id, doc.adjustment_id],
    );
    if (l?.linked) {
      throw new OwnerMediaPurgeError(
        "linked_locked_ortho_adjustment",
        409,
        "هذا المرفق مرتبط بجلسة تقويم مقفلة/معتمدة ولا يمكن نقله إلى السلة.",
      );
    }
  }
  const wsRefs = await checkOrthoAndClinicalWorkspaceRefs(client, doc);
  if (
    wsRefs.clinicalWorkspace ||
    wsRefs.clinicalWorkspaceRevision ||
    wsRefs.caseWorkspace ||
    wsRefs.assessmentRevision
  ) {
    throw new OwnerMediaPurgeError(
      "linked_ortho_workspace",
      409,
      "هذا المرفق مرتبط بمساحة أو مراجعة تقويم ولا يمكن نقله إلى السلة.",
    );
  }

  const removedAt = now.toISOString();
  await client.query(
    `UPDATE patient_documents
        SET removed_at = $2::timestamptz, removed_by = $3, removed_note = $4
      WHERE id = $1 AND removed_at IS NULL`,
    [doc.id, removedAt, session.username, reason],
  );
  if (await tableExists(client, "patients")) {
    const pCols = await getTableColumns(client, "patients");
    if (pCols.has("photo_document_id")) {
      await client.query(
        "UPDATE patients SET photo_document_id = NULL WHERE photo_document_id = $1",
        [doc.id],
      );
    }
  }

  await insertAuditRow(client, {
    action: "document.remove",
    entity: "patient_document",
    entityId: doc.id,
    entityLabel: doc.title,
    details: {
      source: "owner_trash_soft_remove",
      patientId: doc.patient_id,
      reason,
      retentionDays: OWNER_MEDIA_TRASH_RETENTION_DAYS,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return {
    documentId: doc.id,
    removedAt,
    summaryAr: `نُقل الملف «${doc.title}» إلى سلة المحذوفات لمدة 30 يومًا دون حذف نهائي.`,
  };
}

/**
 * استعادة مستند أو صورة من سلة المحذوفات خلال مهلة 30 يومًا بنفس المعرّف والأصل والملف.
 */
export async function restoreTrashedDocumentForOwner(
  client: DbClient,
  session: SessionPayload,
  input: { documentId: number; reason: string },
  now = new Date(),
): Promise<{ documentId: number; restoredAt: string; summaryAr: string }> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 240) {
    throw new OwnerMediaPurgeError(
      "reason_required",
      400,
      "أدخل سببًا توثيقيًا للاستعادة (من 3 إلى 240 حرفًا).",
    );
  }

  const doc = await fetchDocumentRow(client, input.documentId, true);
  if (!doc) {
    // Check if permanently purged previously
    const ledger = await readPurgeLedger(client, false);
    if (ledger.some((item) => item.documentId === input.documentId)) {
      throw new OwnerMediaPurgeError(
        "already_permanently_purged",
        409,
        "تم حذف هذا الملف نهائيًا في وقت سابق ولا يمكن استعادته من السلة.",
      );
    }
    throw new OwnerMediaPurgeError("document_not_found", 404, "المستند المطلوب غير موجود.");
  }
  const removedIso = toIso(doc.removed_at);
  if (!removedIso) {
    throw new OwnerMediaPurgeError("not_in_trash", 409, "هذا الملف نشط بالفعل وليس في سلة المحذوفات.");
  }

  const expiresMs = Date.parse(removedIso) + OWNER_MEDIA_TRASH_RETENTION_DAYS * MS_PER_DAY;
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    throw new OwnerMediaPurgeError(
      "restore_window_expired",
      409,
      "انتهت مهلة الاستعادة (30 يومًا). الملف محفوظ بلا حذف تلقائي.",
    );
  }

  await client.query(
    `UPDATE patient_documents
        SET removed_at = NULL, removed_by = NULL, removed_note = NULL
      WHERE id = $1`,
    [doc.id],
  );

  const restoredAt = now.toISOString();
  await insertAuditRow(client, {
    action: "document.restore",
    entity: "patient_document",
    entityId: doc.id,
    entityLabel: doc.title,
    details: {
      patientId: doc.patient_id,
      reason,
      previousRemovedAt: removedIso,
      restoredAt,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return {
    documentId: doc.id,
    restoredAt,
    summaryAr: `استُعيد الملف «${doc.title}» (#${doc.id}) بمعرّفه وأصله الكامل بنجاح.`,
  };
}

/**
 * تنفيذ الحذف النهائي الآمن لملف غير مرتبط موجود داخل سلة المالك.
 *
 * ملاحظة معمارية مهمة:
 * تُعيد هذه الدالة `stagedRemoval` ليتم استدعاء `commitStagedRemoval` فقط بعد نجاح `COMMIT`
 * وتأكيد إثبات الملكية الثالث، واستدعاء `rollbackStagedRemoval` تلقائيًا عند أي فشل قبل `COMMIT`.
 */
export async function executeOwnerTrashedMediaPurge(
  client: DbClient,
  session: SessionPayload,
  input: {
    documentId: number;
    purgeToken: string;
    reason: string;
    confirmPermanentDelete: boolean;
    confirmPhrase: string;
    idempotencyKey?: string | null;
  },
  now = new Date(),
  storage: MediaPurgeStorageAdapter = DEFAULT_MEDIA_PURGE_STORAGE,
): Promise<{
  result: ExecuteMediaPurgeResult;
  stagedRemoval: StagedFileRemoval | null;
}> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 240) {
    throw new OwnerMediaPurgeError(
      "reason_required",
      400,
      "السبب التوثيقي إلزامي للحذف النهائي (من 3 إلى 240 حرفًا).",
    );
  }
  if (!input.confirmPermanentDelete || !isValidPurgeConfirmPhrase(input.confirmPhrase)) {
    throw new OwnerMediaPurgeError(
      "confirmation_required",
      400,
      `يتطلب الحذف النهائي إقرارًا صريحًا وكتابة عبارة التأكيد «${OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR}».`,
    );
  }
  const purgeToken = input.purgeToken.trim();
  if (!purgeToken || purgeToken.length > 80) {
    throw new OwnerMediaPurgeError(
      "preview_token_required",
      400,
      "أجرِ معاينة الملف وفحص الارتباطات أولًا قبل تأكيد الحذف النهائي.",
    );
  }

  const idempotencyKey =
    typeof input.idempotencyKey === "string" && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim().slice(0, 120)
      : null;

  // 1. Serialize all permanent media purges via the immutable ledger row lock.
  const ledger = await readPurgeLedger(client, true, session.username);

  // 2. Idempotent replay handling (by explicit key or already-purged documentId).
  if (idempotencyKey) {
    const byKey = ledger.find((entry) => entry.idempotencyKey === idempotencyKey);
    if (byKey) {
      if (byKey.documentId !== input.documentId) {
        throw new OwnerMediaPurgeError(
          "idempotency_key_conflict",
          409,
          "مفتاح منع التكرار مستخدم مسبقًا لملف آخر.",
        );
      }
      return {
        stagedRemoval: null,
        result: {
          ok: true,
          idempotentReplay: true,
          alreadyPurged: true,
          bytesFreed: 0,
          originalBytesFreed: byKey.bytesFreed,
          receipt: byKey,
          summaryAr: `تم تنفيذ الحذف النهائي لهذا الملف مسبقًا (إعادة طلب آمنة بلا أثر مكرر؛ المساحة المحررة سابقًا ${byKey.bytesFreed.toLocaleString("en-US")} بايت).`,
        },
      };
    }
  }

  const byDocId = ledger.find((entry) => entry.documentId === input.documentId);
  if (byDocId) {
    return {
      stagedRemoval: null,
      result: {
        ok: true,
        idempotentReplay: true,
        alreadyPurged: true,
        bytesFreed: 0,
        originalBytesFreed: byDocId.bytesFreed,
        receipt: byDocId,
        summaryAr: `تم حذف هذا الملف نهائيًا مسبقًا (طلب مكرر آمن بلا أثر إضافي؛ المساحة المحررة سابقًا ${byDocId.bytesFreed.toLocaleString("en-US")} بايت).`,
      },
    };
  }

  // 3. Lock the document row and serialize on storage_key via PostgreSQL advisory lock.
  const doc = await fetchDocumentRow(client, input.documentId, true);
  if (!doc) {
    throw new OwnerMediaPurgeError("document_not_found", 404, "المستند أو الصورة المطلوبة غير موجودة.");
  }

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('owner_media_purge_key'), hashtext($1))",
    [doc.storage_key],
  );

  // 4. Recompute full fail-closed eligibility & reference audit under lock.
  const preview = await inspectDocumentPurgeEligibility(client, input.documentId, now, storage, true);
  if (!preview.eligible) {
    const first = preview.blockers[0];
    throw new OwnerMediaPurgeError(
      first?.code ?? "purge_blocked",
      409,
      first?.message ?? "لا يمكن حذف هذا الملف نهائيًا بسبب ارتباطاته أو سياسة الحفظ.",
    );
  }
  if (purgeToken !== preview.purgeToken) {
    throw new OwnerMediaPurgeError(
      "stale_preview",
      409,
      "تغيّرت حالة الملف أو ارتباطاته منذ المعاينة. أعد المعاينة ثم أعد التأكيد.",
    );
  }

  // 5. Phase 1 of 2-phase disk removal: atomically stage the file before deleting DB row.
  let stageOutcome: StageRemoveFileResult;
  try {
    stageOutcome = await storage.stageRemoveFileByKey(doc.storage_key);
  } catch {
    throw new OwnerMediaPurgeError(
      "storage_delete_failed",
      503,
      "تعذّر حذف الملف الفعلي من وحدة التخزين. تم إلغاء العملية بالكامل وبقي السجل والملف سليمين دون أي مرجع مكسور.",
    );
  }
  if (stageOutcome.status === "missing") {
    throw new OwnerMediaPurgeError(
      "storage_file_missing",
      409,
      "الملف الفعلي غير موجود على القرص؛ تم إيقاف الحذف النهائي لحماية اتساق قاعدة البيانات.",
    );
  }

  const staged = stageOutcome.staged;
  const purgedAt = now.toISOString();
  const purgeId = randomUUID();
  const receipt: PermanentMediaPurgeReceipt = {
    purgeId,
    documentId: doc.id,
    patientId: doc.patient_id,
    patientNumber: preview.patientNumber,
    patientName: preview.patientName,
    title: doc.title,
    kind: doc.kind,
    mimeType: doc.mime_type,
    bytesFreed: staged.sizeBytes,
    dbSizeBytes: preview.dbSizeBytes,
    storageKeyPrefix: doc.storage_key.slice(0, 14),
    sha256Prefix: doc.sha256.slice(0, 12),
    reason,
    purgedAt,
    purgedBy: session.username,
    idempotencyKey,
  };

  // 6. Execute atomic DB deletion + immutable ledger append + immutable audit log.
  //    On ANY DB error, roll back the staged file immediately to keep DB & disk 100% consistent.
  try {
    const deleted = await client.query(
      "DELETE FROM patient_documents WHERE id = $1 AND removed_at IS NOT NULL RETURNING id",
      [doc.id],
    );
    if (deleted.rows.length !== 1) {
      throw new OwnerMediaPurgeError(
        "stale_preview",
        409,
        "تغيّرت حالة الملف أثناء التنفيذ؛ تم التراجع الكامل دون حذف.",
      );
    }

    await writePurgeLedger(client, [...ledger, receipt], session);

    await insertAuditRow(client, {
      action: "document.permanent_purge",
      entity: "patient_document",
      entityId: doc.id,
      entityLabel: `${doc.title} (${preview.patientName})`,
      details: {
        purgeId,
        documentId: doc.id,
        patientId: doc.patient_id,
        patientNumber: preview.patientNumber,
        kind: doc.kind,
        mimeType: doc.mime_type,
        bytesFreed: staged.sizeBytes,
        dbSizeBytes: preview.dbSizeBytes,
        storageKeyPrefix: receipt.storageKeyPrefix,
        sha256Prefix: receipt.sha256Prefix,
        reason,
        idempotencyKey,
        backupsUntouched: true,
      },
      actor: session.username,
      actorRole: session.role,
    });
  } catch (error) {
    await storage.rollbackStagedRemoval(staged);
    throw error;
  }

  return {
    stagedRemoval: staged,
    result: {
      ok: true,
      idempotentReplay: false,
      alreadyPurged: false,
      bytesFreed: staged.sizeBytes,
      originalBytesFreed: staged.sizeBytes,
      receipt,
      summaryAr: `تم الحذف النهائي الآمن للملف «${doc.title}» (#${doc.id}) وتحرير ${staged.sizeBytes.toLocaleString("en-US")} بايت مع توثيق دائم في سجل التدقيق.`,
    },
  };
}
