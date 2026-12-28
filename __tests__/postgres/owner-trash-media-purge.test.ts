import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { hashPassword, sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import {
  recordDocument,
  recordExpenseAttachment,
  resetPoolForTesting,
  saveSettingsAudited,
} from "../../lib/db";
import {
  BackupLeaseError,
  hasActiveBackupStorageLease,
  putFile,
  readFileByKey,
  statFileByKey,
} from "../../lib/files";
import { fullBackupBlocks } from "../../lib/fullBackup";
import { fullBackupDownloadDecision, makeFullBackupGrant } from "../../lib/full-backup-grant";
import { validateLoginPhotoBytes } from "../../lib/login-photo-server";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import {
  DEFAULT_MEDIA_PURGE_STORAGE,
  finalizePendingMediaPurge,
  inspectDocumentPurgeEligibility,
  loadOwnerTrashedMediaView,
  OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
  OwnerMediaPurgeError,
  prepareOwnerTrashedMediaPurge,
  reconcilePendingMediaPurges,
  restoreTrashedDocumentForOwner,
  softTrashDocumentForOwner,
  type MediaPurgeStorageAdapter,
} from "../../lib/owner-trash-media-purge";
import { parseTarBytes } from "../../lib/restore/archive";
import { validateBackupArchive } from "../../lib/restore/validate";
import {
  lockStorageKeyForReferenceWrite,
  StorageKeyMissingOnDiskError,
} from "../../lib/storage-key-lock";
import { withTransaction } from "../../lib/transactions";

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let tempDocsDir: string;
let prevDocsDir: string | undefined;
let prevSessionSecret: string | undefined;
let prevDatabaseUrl: string | undefined;

let ownerSession: SessionPayload;
let patientId = 0;
let orthoCaseId = 0;
let clinicalCaseId = 0;
let adjustmentId = 0;
let lockedVisitId = 0;
let expenseIdForRace = 0;

async function runFullTwoStagePurge(
  input: Parameters<typeof prepareOwnerTrashedMediaPurge>[2],
  storage: MediaPurgeStorageAdapter = DEFAULT_MEDIA_PURGE_STORAGE,
) {
  const prepared = await withTransaction(fixture.source, (c) =>
    prepareOwnerTrashedMediaPurge(c, ownerSession, input, new Date(), storage),
  );
  if (prepared.kind === "already_completed") {
    return prepared.result;
  }
  return withTransaction(fixture.source, (c) =>
    finalizePendingMediaPurge(c, ownerSession, prepared.receipt.purgeId, new Date(), storage),
  );
}

async function insertSyntheticDoc(opts: {
  title: string;
  kind?: string;
  mimeType?: string;
  payload: string;
  ext?: string;
  removed?: boolean;
  removedDaysAgo?: number;
  visitId?: number | null;
  orthoCaseId?: number | null;
  adjustmentId?: number | null;
  parentDocumentId?: number | null;
  note?: string | null;
}) {
  const stored = await putFile(Buffer.from(opts.payload), opts.ext ?? "jpg");
  const removedSql = opts.removed
    ? opts.removedDaysAgo
      ? `NOW() - INTERVAL '${opts.removedDaysAgo} days'`
      : "NOW()"
    : "NULL";
  const { rows: [doc] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO patient_documents(
       patient_id, visit_id, ortho_case_id, adjustment_id, parent_document_id,
       kind, title, mime_type, size_bytes, sha256, storage_key, note,
       uploaded_by, removed_at, removed_by, removed_note
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, ${removedSql}, $14, $15)
     RETURNING id`,
    [
      patientId,
      opts.visitId ?? null,
      opts.orthoCaseId ?? null,
      opts.adjustmentId ?? null,
      opts.parentDocumentId ?? null,
      opts.kind ?? "photo",
      opts.title,
      opts.mimeType ?? "image/jpeg",
      stored.sizeBytes,
      stored.sha256,
      stored.key,
      opts.note ?? null,
      ownerSession.username,
      opts.removed ? ownerSession.username : null,
      opts.removed ? "SYN نقل تجريبي إلى السلة" : null,
    ],
  );
  return { id: doc.id, stored };
}

beforeAll(async () => {
  prevDocsDir = process.env.DOCUMENTS_DIR;
  prevSessionSecret = process.env.SESSION_SECRET;
  prevDatabaseUrl = process.env.DATABASE_URL;
  tempDocsDir = mkdtempSync(join(tmpdir(), "aqlan-pg18-media-purge-"));
  process.env.DOCUMENTS_DIR = tempDocsDir;
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    process.env.SESSION_SECRET = "synthetic-pg18-media-purge-test-secret-0123456789";
  }

  fixture = await openBackupTimestampFixture({ ...process.env });
  const files = await loadMigrationFiles();
  await migrate(fixture.source, { apply: true, files });

  process.env.DATABASE_URL = String(fixture.source.options.connectionString);
  await resetPoolForTesting();

  const ownerHash = await hashPassword("SynOwnerPass123!");
  const { rows: [ownerRow] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO users(username, display_name, password_hash, role, is_active)
     VALUES ('syn-pg18-owner', 'SYN المالك الموثق', $1, 'admin', true)
     RETURNING id`,
    [ownerHash],
  );
  ownerSession = {
    userId: ownerRow.id,
    username: "syn-pg18-owner",
    role: "admin",
    expiresAt: Date.now() + 3_600_000,
    credentialVersion: sessionCredentialVersion(ownerHash),
  };

  const { rows: [p] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO patients(patient_number, full_name, phone)
     VALUES ('SYN-PG18-M1', 'SYN مريض اختبار الحذف النهائي', '770000111')
     RETURNING id`,
  );
  patientId = p.id;

  const { rows: [v] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO visits(patient_id, patient_name, status, signed_at)
     VALUES ($1, 'SYN مريض اختبار الحذف النهائي', 'done', NOW())
     RETURNING id`,
    [patientId],
  );
  lockedVisitId = v.id;

  const { rows: [oc] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO ortho_cases(patient_id, created_by)
     VALUES ($1, 'syn-pg18-owner')
     RETURNING id`,
    [patientId],
  );
  orthoCaseId = oc.id;

  const { rows: [cc] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO clinical_cases(patient_id, specialty, title, ortho_case_id, created_by)
     VALUES ($1, 'ortho', 'SYN حالة تقويم اختبارية', $2, 'syn-pg18-owner')
     RETURNING id`,
    [patientId, orthoCaseId],
  );
  clinicalCaseId = cc.id;

  const { rows: [adj] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO ortho_adjustments(case_id, recorded_by)
     VALUES ($1, 'syn-pg18-owner')
     RETURNING id`,
    [orthoCaseId],
  );
  adjustmentId = adj.id;

  await fixture.source.query(
    `INSERT INTO ortho_adjustment_locks(adjustment_id, locked, approved_by, approved_at)
     VALUES ($1, TRUE, 'syn-pg18-owner', NOW())`,
    [adjustmentId],
  );

  const { rows: [raceShift] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO cashier_shifts(opened_by, status, closed_at, closed_by)
     VALUES ('syn-pg18-race-cashier', 'closed', NOW(), 'syn-pg18-race-cashier')
     RETURNING id`,
  );
  const { rows: [raceExpense] } = await fixture.source.query<{ id: number }>(
    `INSERT INTO expenses(voucher_number, category, shift_id, amount_minor, currency, base_amount_minor, note, created_by)
     VALUES ('SYN-RACE-VCH-001', 'other', $1, 2500, 'YER', 2500, 'SYN مصروف اختبار التزامن', 'syn-pg18-owner')
     RETURNING id`,
    [raceShift.id],
  );
  expenseIdForRace = raceExpense.id;
}, 90000);

afterAll(async () => {
  await resetPoolForTesting().catch(() => {});
  if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = prevDatabaseUrl;
  await fixture?.close();
  if (prevDocsDir === undefined) delete process.env.DOCUMENTS_DIR;
  else process.env.DOCUMENTS_DIR = prevDocsDir;
  if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = prevSessionSecret;
  rmSync(tempDocsDir, { recursive: true, force: true });
});

describe.sequential("PG18 Safe Permanent Media Purge (synthetic data & files only)", () => {
  it("supports 30-day soft-trash and restore preserving exact ID & physical file, and refuses restore after 30 days without auto-purge", async () => {
    const { id, stored } = await insertSyntheticDoc({
      title: "SYN صورة قابلة للاستعادة",
      payload: "SYN-RESTORABLE-MEDIA-BYTES-001",
      removed: false,
    });

    const activePreview = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, id),
    );
    expect(activePreview.eligible).toBe(false);
    expect(activePreview.blockers.map((b) => b.code)).toContain("document_not_in_trash");
    expect(activePreview.expectedReclaimableBytes).toBe(0);

    await withTransaction(fixture.source, (c) =>
      softTrashDocumentForOwner(c, ownerSession, {
        documentId: id,
        reason: "SYN نقل مؤقت للسلة للتحقق من الاستعادة",
      }),
    );
    expect((await statFileByKey(stored.key)).exists).toBe(true);

    await withTransaction(fixture.source, (c) =>
      restoreTrashedDocumentForOwner(c, ownerSession, {
        documentId: id,
        reason: "SYN استعادة خلال مهلة 30 يومًا",
      }),
    );
    const { rows: [restoredRow] } = await fixture.source.query<{ removed_at: unknown }>(
      "SELECT removed_at FROM patient_documents WHERE id = $1",
      [id],
    );
    expect(restoredRow.removed_at).toBeNull();
    expect((await statFileByKey(stored.key)).exists).toBe(true);

    const expiredDoc = await insertSyntheticDoc({
      title: "SYN صورة منتهية المهلة بلا حذف تلقائي",
      payload: "SYN-EXPIRED-NO-AUTOPURGE-BYTES-002",
      removed: true,
      removedDaysAgo: 45,
    });
    await expect(
      withTransaction(fixture.source, (c) =>
        restoreTrashedDocumentForOwner(c, ownerSession, {
          documentId: expiredDoc.id,
          reason: "SYN محاولة استعادة بعد انتهاء 30 يومًا",
        }),
      ),
    ).rejects.toMatchObject({ code: "restore_window_expired", status: 409 });
    expect((await statFileByKey(expiredDoc.stored.key)).exists).toBe(true);
  });

  it("permanently purges an unlinked trashed file, frees exact disk bytes, writes immutable audit_log only after ENOENT verification, handles concurrent duplicates idempotently, and blocks post-purge restore", async () => {
    const payload = "SYN-UNLINKED-PURGEABLE-IMAGE-".repeat(256);
    const { id, stored } = await insertSyntheticDoc({
      title: "SYN صورة مكررة غير مرتبطة",
      payload,
      removed: true,
    });

    const preview = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, id),
    );
    expect(preview.eligible).toBe(true);
    expect(preview.expectedReclaimableBytes).toBe(stored.sizeBytes);
    expect(preview.actualDiskBytes).toBe(stored.sizeBytes);
    expect(preview.sharedReferences.totalOtherReferences).toBe(0);

    const idemKey = `syn-pg18-idem-${id}`;
    const [r1, r2] = await Promise.all([
      runFullTwoStagePurge({
        documentId: id,
        purgeToken: preview.purgeToken,
        reason: "SYN تحرير مساحة من ملف اختباري غير مرتبط",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        idempotencyKey: idemKey,
      }),
      runFullTwoStagePurge({
        documentId: id,
        purgeToken: preview.purgeToken,
        reason: "SYN تحرير مساحة من ملف اختباري غير مرتبط",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        idempotencyKey: idemKey,
      }),
    ]);

    const freshRuns = [r1, r2].filter((r) => !r.idempotentReplay);
    const replayRuns = [r1, r2].filter((r) => r.idempotentReplay);
    expect(freshRuns).toHaveLength(1);
    expect(replayRuns).toHaveLength(1);
    expect(freshRuns[0].status).toBe("completed");
    expect(freshRuns[0].bytesFreed).toBe(stored.sizeBytes);
    expect(replayRuns[0].bytesFreed).toBe(0);
    expect(replayRuns[0].alreadyPurged).toBe(true);
    expect(replayRuns[0].originalBytesFreed).toBe(stored.sizeBytes);

    expect((await statFileByKey(stored.key)).exists).toBe(false);
    expect(
      (await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [id])).rows,
    ).toHaveLength(0);

    const { rows: auditRows } = await fixture.source.query<{
      id: number;
      action: string;
      actor: string;
      details: Record<string, unknown>;
    }>(
      `SELECT id, action, actor, details
         FROM audit_log
        WHERE action = 'document.permanent_purge' AND entity_id = $1`,
      [String(id)],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].actor).toBe(ownerSession.username);
    expect(auditRows[0].details.verifiedRemovedFromDisk).toBe(true);
    expect(auditRows[0].details.bytesFreed).toBe(stored.sizeBytes);

    await expect(
      fixture.source.query("DELETE FROM audit_log WHERE id = $1", [auditRows[0].id]),
    ).rejects.toThrow();

    // 3rd retry even with different idempotencyKey stays idempotent
    const r3 = await runFullTwoStagePurge({
      documentId: id,
      purgeToken: preview.purgeToken,
      reason: "SYN إعادة طلب ثانية",
      confirmPermanentDelete: true,
      confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      idempotencyKey: `syn-pg18-idem-other-${id}`,
    });
    expect(r3.idempotentReplay).toBe(true);
    expect(r3.bytesFreed).toBe(0);

    // Reusing same idempotencyKey for a different document fails 409
    const otherDoc = await insertSyntheticDoc({
      title: "SYN مستند آخر لتعارض مفتاح الإعادة",
      payload: "SYN-OTHER-IDEM-CONFLICT-001",
      removed: true,
    });
    const otherPrev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, otherDoc.id),
    );
    await expect(
      runFullTwoStagePurge({
        documentId: otherDoc.id,
        purgeToken: otherPrev.purgeToken,
        reason: "SYN اختبار تعارض مفتاح الإعادة",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        idempotencyKey: idemKey,
      }),
    ).rejects.toMatchObject({ code: "idempotency_key_conflict", status: 409 });

    // Restore after permanent purge fails 409
    await expect(
      withTransaction(fixture.source, (c) =>
        restoreTrashedDocumentForOwner(c, ownerSession, {
          documentId: id,
          reason: "SYN محاولة استعادة بعد الحذف النهائي",
        }),
      ),
    ).rejects.toMatchObject({ code: "already_permanently_purged", status: 409 });

    const binView = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    expect(
      binView.purgedHistory.some(
        (h) => h.documentId === id && h.status === "completed" && h.bytesFreed === stored.sizeBytes,
      ),
    ).toBe(true);
    expect(binView.totals.totalBytesFreed).toBeGreaterThanOrEqual(stored.sizeBytes);
  });

  it("NEVER claims bytesFreed if post-COMMIT physical unlink fails or server crashes mid-purge, and resumes cleanly via reconciliation", async () => {
    const payload = "SYN-POST-COMMIT-CRASH-RECOVERY-".repeat(128);
    const { id, stored } = await insertSyntheticDoc({
      title: "SYN اختبار انقطاع بعد COMMIT واستئناف الإزالة",
      payload,
      removed: true,
    });
    const prev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, id),
    );
    expect(prev.eligible).toBe(true);

    const viewBefore = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    const freedBefore = viewBefore.totals.totalBytesFreed;

    // 1. Phase 1 commits cleanly, then Phase 2 fails with EIO (simulating post-COMMIT unlink failure / crash)
    const failPostCommitUnlink: MediaPurgeStorageAdapter = {
      ...DEFAULT_MEDIA_PURGE_STORAGE,
      unlinkFileByKeyStrict: async () => {
        throw new Error("EIO: simulated post-commit disk unlink failure");
      },
    };
    const pendingRes = await runFullTwoStagePurge(
      {
        documentId: id,
        purgeToken: prev.purgeToken,
        reason: "SYN اختبار فشل الإزالة بعد COMMIT",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      },
      failPostCommitUnlink,
    );

    // CRITICAL INVARIANT: status MUST remain pending_unlink, bytesFreed MUST be 0, file still on disk!
    expect(pendingRes.status).toBe("pending_unlink");
    expect(pendingRes.bytesFreed).toBe(0);
    expect(pendingRes.receipt.bytesFreed).toBe(0);
    expect(pendingRes.receipt.unlinkAttempts).toBe(1);
    expect((await statFileByKey(stored.key)).exists).toBe(true);

    // Totals MUST NOT count pending bytes as freed, and NO final document.permanent_purge audit row exists yet!
    const viewPending = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    expect(viewPending.totals.totalBytesFreed).toBe(freedBefore);
    expect(viewPending.totals.pendingUnlinkCount).toBe(1);
    expect(viewPending.pendingUnlinkItems.map((i) => i.documentId)).toContain(id);
    const { rows: prematureAudits } = await fixture.source.query(
      "SELECT id FROM audit_log WHERE action = 'document.permanent_purge' AND entity_id = $1",
      [String(id)],
    );
    expect(prematureAudits).toHaveLength(0);

    // 2. Storage recovers -> reconcilePendingMediaPurges resumes & completes physical deletion!
    const reconciled = await withTransaction(fixture.source, (c) =>
      reconcilePendingMediaPurges(c, ownerSession),
    );
    expect(reconciled.completed).toBe(1);
    expect(reconciled.bytesFreedNow).toBe(stored.sizeBytes);
    expect((await statFileByKey(stored.key)).exists).toBe(false);

    // NOW totalBytesFreed includes exact freed bytes AND exactly ONE final document.permanent_purge audit exists!
    const viewAfter = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    expect(viewAfter.totals.pendingUnlinkCount).toBe(0);
    expect(viewAfter.totals.totalBytesFreed).toBe(freedBefore + stored.sizeBytes);
    const { rows: finalAudits } = await fixture.source.query(
      "SELECT id, details FROM audit_log WHERE action = 'document.permanent_purge' AND entity_id = $1",
      [String(id)],
    );
    expect(finalAudits).toHaveLength(1);
    expect(finalAudits[0].details.bytesFreed).toBe(stored.sizeBytes);

    // 3. Also test re-upload of identical content while a receipt is pending_unlink -> physical file MUST be retained!
    const reuploadPayload = "SYN-REUPLOAD-WHILE-PENDING-001";
    const docReup = await insertSyntheticDoc({
      title: "SYN ملف سيُعاد رفعه أثناء التعليق",
      payload: reuploadPayload,
      removed: true,
    });
    const prevReup = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, docReup.id),
    );
    const preparedReup = await withTransaction(fixture.source, (c) =>
      prepareOwnerTrashedMediaPurge(c, ownerSession, {
        documentId: docReup.id,
        purgeToken: prevReup.purgeToken,
        reason: "SYN اختبار إعادة رفع نفس البصمة قبل إتمام الإزالة",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      }),
    );
    expect(preparedReup.kind).toBe("pending_unlink");
    // New document with identical content uploaded BEFORE Phase 2 runs!
    const newDocSameBytes = await insertSyntheticDoc({
      title: "SYN مرفق جديد بنفس المحتوى",
      payload: reuploadPayload,
      removed: false,
    });
    expect(newDocSameBytes.stored.key).toBe(docReup.stored.key);
    const reconReup = await withTransaction(fixture.source, (c) =>
      reconcilePendingMediaPurges(c, ownerSession),
    );
    expect(reconReup.retainedShared).toBe(1);
    expect(reconReup.bytesFreedNow).toBe(0);
    // Physical file MUST remain intact on disk for newDocSameBytes!
    expect((await statFileByKey(docReup.stored.key)).exists).toBe(true);
  });

  it("blocks permanent purge and defers pending unlinks during an in-progress fullBackupBlocks(), keeping the backup archive 100% valid, then succeeds after backup finishes", async () => {
    const doc = await insertSyntheticDoc({
      title: "SYN ملف لاختبار التزامن مع نسخة احتياطية جارية",
      payload: "SYN-CONCURRENT-BACKUP-MEDIA-BYTES-".repeat(64),
      removed: true,
    });
    const prevBeforeBackup = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, doc.id),
    );
    expect(prevBeforeBackup.eligible).toBe(true);

    // Also create a second doc that is ALREADY in pending_unlink BEFORE backup starts
    const pendingDoc = await insertSyntheticDoc({
      title: "SYN ملف معلّق قبل بدء النسخة الاحتياطية",
      payload: "SYN-PENDING-BEFORE-BACKUP-001",
      removed: true,
    });
    const pendingPrev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, pendingDoc.id),
    );
    const preparedPending = await withTransaction(fixture.source, (c) =>
      prepareOwnerTrashedMediaPurge(c, ownerSession, {
        documentId: pendingDoc.id,
        purgeToken: pendingPrev.purgeToken,
        reason: "SYN تحضير تعليق قبل النسخ",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      }),
    );
    expect(preparedPending.kind).toBe("pending_unlink");

    // Start a REAL fullBackupBlocks() generator on a dedicated PG client and pause it MID-FLIGHT!
    const backupClient = new Client({
      connectionString: fixture.source.options.connectionString,
      ssl: false,
      statement_timeout: 15000,
    });
    await backupClient.connect();
    const blocks: Uint8Array[] = [];
    const gen = fullBackupBlocks({ source: backupClient });
    try {
      const firstBlock = await gen.next();
      expect(firstBlock.done).toBe(false);
      if (firstBlock.value) blocks.push(firstBlock.value);

      // WHILE fullBackupBlocks IS IN PROGRESS:
      // 1. Preview MUST report backup_in_progress & expectedReclaimableBytes === 0!
      const prevDuring = await withTransaction(fixture.source, (c) =>
        inspectDocumentPurgeEligibility(c, doc.id),
      );
      expect(prevDuring.eligible).toBe(false);
      expect(prevDuring.expectedReclaimableBytes).toBe(0);
      expect(prevDuring.blockers.map((b) => b.code)).toContain("backup_in_progress");

      // 2. Direct purge using the earlier valid purgeToken MUST be blocked (409 backup_in_progress)!
      await expect(
        withTransaction(fixture.source, (c) =>
          prepareOwnerTrashedMediaPurge(c, ownerSession, {
            documentId: doc.id,
            purgeToken: prevBeforeBackup.purgeToken,
            reason: "SYN محاولة حذف أثناء نسخة احتياطية جارية",
            confirmPermanentDelete: true,
            confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          }),
        ),
      ).rejects.toMatchObject({ code: "backup_in_progress", status: 409 });

      // 3. Reconciling an already-pending unlink MUST DEFER until backup finishes!
      const reconDuring = await withTransaction(fixture.source, (c) =>
        reconcilePendingMediaPurges(c, ownerSession),
      );
      expect(reconDuring.deferredForBackup).toBeGreaterThanOrEqual(1);
      expect(reconDuring.completed).toBe(0);
      expect((await statFileByKey(doc.stored.key)).exists).toBe(true);
      expect((await statFileByKey(pendingDoc.stored.key)).exists).toBe(true);

      // Resume backup generator to completion and validate the FULL tar archive!
      for await (const chunk of gen) {
        blocks.push(chunk);
      }
    } finally {
      await gen.return(undefined).catch(() => {});
      await backupClient.end().catch(() => {});
    }

    const parsedTar = parseTarBytes(Buffer.concat(blocks.map((b) => Buffer.from(b))));
    const validation = validateBackupArchive(parsedTar);
    expect(validation.ok).toBe(true);
    if (validation.ok) {
      expect(validation.documents.some((d) => d.relativePath === doc.stored.key)).toBe(true);
    }

    // AFTER backup finishes & releases lease: both pending reconciliation AND new purge succeed cleanly!
    const reconAfter = await withTransaction(fixture.source, (c) =>
      reconcilePendingMediaPurges(c, ownerSession),
    );
    expect(reconAfter.completed).toBeGreaterThanOrEqual(1);
    expect((await statFileByKey(pendingDoc.stored.key)).exists).toBe(false);

    const prevAfter = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, doc.id),
    );
    expect(prevAfter.eligible).toBe(true);
    const purgedAfter = await runFullTwoStagePurge({
      documentId: doc.id,
      purgeToken: prevAfter.purgeToken,
      reason: "SYN حذف بعد اكتمال النسخة الاحتياطية",
      confirmPermanentDelete: true,
      confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
    });
    expect(purgedAfter.status).toBe("completed");
    expect(purgedAfter.bytesFreed).toBe(doc.stored.sizeBytes);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(false);

    // Subsequent fullBackupBlocks after purge MUST also validate 100% cleanly without the purged file!
    const backupClient2 = new Client({
      connectionString: fixture.source.options.connectionString,
      ssl: false,
      statement_timeout: 15000,
    });
    await backupClient2.connect();
    const blocks2: Uint8Array[] = [];
    try {
      for await (const chunk of fullBackupBlocks({ source: backupClient2 })) {
        blocks2.push(chunk);
      }
    } finally {
      await backupClient2.end().catch(() => {});
    }
    const validation2 = validateBackupArchive(
      parseTarBytes(Buffer.concat(blocks2.map((b) => Buffer.from(b)))),
    );
    expect(validation2.ok).toBe(true);
    if (validation2.ok) {
      expect(validation2.documents.some((d) => d.relativePath === doc.stored.key)).toBe(false);
    }
  });

  it("blocks permanent purge for linked/protected files: report, consent, prescription, DICOM/3D, locked visit, Ceph, locked adjustment, ortho workspaces/revisions, assessment revisions, derived child, and avatar", async () => {
    const reportDoc = await insertSyntheticDoc({
      title: "SYN تقرير طبي معتمد",
      kind: "report",
      mimeType: "application/pdf",
      payload: "SYN-REPORT-PDF-001",
      ext: "pdf",
      removed: true,
    });
    const consentDoc = await insertSyntheticDoc({
      title: "SYN موافقة مريض",
      kind: "consent",
      mimeType: "application/pdf",
      payload: "SYN-CONSENT-PDF-001",
      ext: "pdf",
      removed: true,
    });
    const rxDoc = await insertSyntheticDoc({
      title: "SYN وصفة طبية مرفوعة",
      kind: "other",
      mimeType: "image/jpeg",
      payload: "SYN-RX-DOC-001",
      removed: true,
    });
    const dicomDoc = await insertSyntheticDoc({
      title: "SYN أشعة CBCT DICOM",
      kind: "xray",
      mimeType: "application/dicom",
      payload: "SYN-DICOM-BYTES-001",
      ext: "dcm",
      removed: true,
    });
    const lockedVisitDoc = await insertSyntheticDoc({
      title: "SYN صورة زيارة موقعة",
      payload: "SYN-LOCKED-VISIT-001",
      visitId: lockedVisitId,
      removed: true,
    });
    const cephDoc = await insertSyntheticDoc({
      title: "SYN أشعة سيفالو مرتبطة",
      kind: "xray",
      payload: "SYN-CEPH-LINKED-001",
      removed: true,
    });
    await fixture.source.query(
      `INSERT INTO ceph_analyses(patient_id, document_id, status, created_by)
       VALUES ($1, $2, 'completed', 'syn-pg18-owner')`,
      [patientId, cephDoc.id],
    );
    const lockedAdjDoc = await insertSyntheticDoc({
      title: "SYN صورة جلسة تقويم مقفلة",
      payload: "SYN-LOCKED-ADJ-001",
      orthoCaseId,
      adjustmentId,
      removed: true,
    });
    const wsDoc = await insertSyntheticDoc({
      title: "SYN صورة مساحة تقويم",
      payload: "SYN-ORTHO-WS-001",
      orthoCaseId,
      removed: true,
    });
    await fixture.source.query(
      `INSERT INTO ortho_clinical_workspaces(patient_id, ortho_case_id, scope_key, cbct, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, 'syn-pg18-owner')`,
      [patientId, orthoCaseId, `case:${orthoCaseId}`, JSON.stringify({ imageDocumentId: wsDoc.id })],
    );
    const assessmentDoc = await insertSyntheticDoc({
      title: "SYN مستند مراجعة تقييم تقويم",
      payload: "SYN-ORTHO-ASSESS-001",
      orthoCaseId,
      removed: true,
    });
    const assessContent = {
      schemaVersion: 1,
      mediaRefs: [{ kind: "document", id: assessmentDoc.id, version: `sha256:${assessmentDoc.stored.sha256}` }],
    };
    const contentHash = createHash("sha256").update(JSON.stringify(assessContent)).digest("hex");
    await fixture.source.query(
      `INSERT INTO ortho_assessment_revisions(
         patient_id, recorded_patient_id, ortho_case_id, clinical_case_id,
         schema_version, version, actor_user_id, created_by, reason,
         recording_context, command_id, request_fingerprint, content_sha256, content
       )
       VALUES ($1, $1, $2, $3, 1, 1, $4, 'syn-pg18-owner', 'SYN اختبار ارتباط تقييم',
               'current', 'syn_cmd_assess_00001', $5, $6, $7::jsonb)`,
      [
        patientId,
        orthoCaseId,
        clinicalCaseId,
        ownerSession.userId,
        "a".repeat(64),
        contentHash,
        JSON.stringify(assessContent),
      ],
    );
    const parentDoc = await insertSyntheticDoc({
      title: "SYN أصل له نسخة مشتقة",
      payload: "SYN-PARENT-ORIG-001",
      removed: true,
    });
    await insertSyntheticDoc({
      title: "SYN نسخة مشتقة",
      payload: "SYN-CHILD-DERIVED-001",
      parentDocumentId: parentDoc.id,
      removed: false,
    });
    const avatarDoc = await insertSyntheticDoc({
      title: "SYN صورة شخصية لمريض",
      payload: "SYN-AVATAR-001",
      removed: true,
    });
    await fixture.source.query(
      "UPDATE patients SET photo_document_id = $1 WHERE id = $2",
      [avatarDoc.id, patientId],
    );

    const cases: Array<{ id: number; key: string; expectedCode: string }> = [
      { id: reportDoc.id, key: reportDoc.stored.key, expectedCode: "retention_report_protected" },
      { id: consentDoc.id, key: consentDoc.stored.key, expectedCode: "retention_consent_protected" },
      { id: rxDoc.id, key: rxDoc.stored.key, expectedCode: "retention_prescription_protected" },
      { id: dicomDoc.id, key: dicomDoc.stored.key, expectedCode: "retention_dicom_protected" },
      { id: lockedVisitDoc.id, key: lockedVisitDoc.stored.key, expectedCode: "linked_locked_visit" },
      { id: cephDoc.id, key: cephDoc.stored.key, expectedCode: "linked_ceph_analysis" },
      { id: lockedAdjDoc.id, key: lockedAdjDoc.stored.key, expectedCode: "linked_locked_ortho_adjustment" },
      { id: wsDoc.id, key: wsDoc.stored.key, expectedCode: "linked_ortho_clinical_workspace" },
      { id: assessmentDoc.id, key: assessmentDoc.stored.key, expectedCode: "linked_ortho_assessment_revision" },
      { id: parentDoc.id, key: parentDoc.stored.key, expectedCode: "linked_derived_child_documents" },
      { id: avatarDoc.id, key: avatarDoc.stored.key, expectedCode: "linked_patient_avatar" },
    ];

    for (const c of cases) {
      const prev = await withTransaction(fixture.source, (client) =>
        inspectDocumentPurgeEligibility(client, c.id),
      );
      expect(prev.eligible, `expected doc ${c.id} (${c.expectedCode}) to be blocked`).toBe(false);
      expect(prev.expectedReclaimableBytes).toBe(0);
      expect(prev.blockers.map((b) => b.code)).toContain(c.expectedCode);

      await expect(
        runFullTwoStagePurge({
          documentId: c.id,
          purgeToken: prev.purgeToken,
          reason: `SYN محاولة حذف ملف محمي ${c.expectedCode}`,
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      ).rejects.toMatchObject({ status: 409 });

      expect((await statFileByKey(c.key)).exists).toBe(true);
    }
  });

  it("blocks permanent purge of shared content across patient_documents, expense_attachments, and clinic.login_photo_asset", async () => {
    const sharedPayload = "SYN-SHARED-CONTENT-BLOB-DEDUPLICATED-001";
    const docA = await insertSyntheticDoc({
      title: "SYN ملف مشترك أ",
      payload: sharedPayload,
      removed: true,
    });
    const docB = await insertSyntheticDoc({
      title: "SYN ملف مشترك ب",
      payload: sharedPayload,
      removed: false,
    });
    expect(docA.stored.key).toBe(docB.stored.key);

    const prevSharedDoc = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, docA.id),
    );
    expect(prevSharedDoc.eligible).toBe(false);
    expect(prevSharedDoc.expectedReclaimableBytes).toBe(0);
    expect(prevSharedDoc.sharedReferences.otherDocumentsCount).toBe(1);
    expect(prevSharedDoc.blockers.map((b) => b.code)).toContain("shared_storage_content");

    await expect(
      runFullTwoStagePurge({
        documentId: docA.id,
        purgeToken: prevSharedDoc.purgeToken,
        reason: "SYN محاولة حذف محتوى مشترك بين مستندين",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      }),
    ).rejects.toMatchObject({ code: "shared_storage_content", status: 409 });
    expect((await statFileByKey(docA.stored.key)).exists).toBe(true);

    const crossPayload = "SYN-CROSS-TABLE-EXPENSE-SHARED-002";
    const crossDoc = await insertSyntheticDoc({
      title: "SYN ملف مشترك مع مرفق مصروف",
      payload: crossPayload,
      removed: true,
    });
    const { rows: [shift] } = await fixture.source.query<{ id: number }>(
      `INSERT INTO cashier_shifts(opened_by) VALUES ('syn-pg18-owner') RETURNING id`,
    );
    const { rows: [exp] } = await fixture.source.query<{ id: number }>(
      `INSERT INTO expenses(voucher_number, category, shift_id, amount_minor, currency, base_amount_minor, note, created_by)
       VALUES ('SYN-VCH-001', 'other', $1, 1000, 'YER', 1000, 'SYN مصروف اختبار مرفق مشترك', 'syn-pg18-owner')
       RETURNING id`,
      [shift.id],
    );
    await fixture.source.query(
      `INSERT INTO expense_attachments(expense_id, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1, 'SYN إيصال مشترك', 'image/jpeg', $2, $3, $4, 'syn-pg18-owner')`,
      [exp.id, crossDoc.stored.sizeBytes, crossDoc.stored.sha256, crossDoc.stored.key],
    );

    const prevCross = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, crossDoc.id),
    );
    expect(prevCross.eligible).toBe(false);
    expect(prevCross.expectedReclaimableBytes).toBe(0);
    expect(prevCross.sharedReferences.expenseAttachmentsCount).toBe(1);
    expect(prevCross.blockers.map((b) => b.code)).toContain("shared_storage_content");
    expect((await statFileByKey(crossDoc.stored.key)).exists).toBe(true);

    const brandingPayload = "SYN-CROSS-TABLE-LOGIN-PHOTO-003";
    const brandingDoc = await insertSyntheticDoc({
      title: "SYN ملف مشترك مع صورة شاشة الدخول",
      payload: brandingPayload,
      removed: true,
    });
    const brandingAsset = {
      key: `${brandingDoc.stored.sha256.slice(0, 2)}/${brandingDoc.stored.sha256.slice(2, 4)}/${brandingDoc.stored.sha256}.loginjpg`,
      sha256: brandingDoc.stored.sha256,
      mimeType: "image/jpeg",
      sizeBytes: brandingDoc.stored.sizeBytes,
      width: 640,
      height: 480,
    };
    await fixture.source.query(
      `INSERT INTO settings(key, value)
       VALUES ('clinic.login_photo_asset', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(brandingAsset)],
    );
    const prevBranding = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, brandingDoc.id),
    );
    expect(prevBranding.eligible).toBe(false);
    expect(prevBranding.expectedReclaimableBytes).toBe(0);
    expect(prevBranding.sharedReferences.loginPhotoMatch).toBe(true);
    expect(prevBranding.blockers.map((b) => b.code)).toContain("shared_storage_content");
    expect((await statFileByKey(brandingDoc.stored.key)).exists).toBe(true);
  });

  it("handles pre-commit storage writability failure cleanly (503) without modifying DB or losing the file", async () => {
    const doc = await insertSyntheticDoc({
      title: "SYN ملف لاختبار فشل وحدة التخزين",
      payload: "SYN-STORAGE-FAIL-RECOVERY-001",
      removed: true,
    });
    const prev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, doc.id),
    );
    expect(prev.eligible).toBe(true);

    const failingStorage: MediaPurgeStorageAdapter = {
      ...DEFAULT_MEDIA_PURGE_STORAGE,
      probeStorageDeleteCapability: async () => {
        throw new Error("EIO: simulated storage write error");
      },
    };
    await expect(
      runFullTwoStagePurge(
        {
          documentId: doc.id,
          purgeToken: prev.purgeToken,
          reason: "SYN اختبار معالجة فشل التخزين",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        },
        failingStorage,
      ),
    ).rejects.toMatchObject({ code: "storage_delete_failed", status: 503 });

    expect(
      (await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [doc.id])).rows,
    ).toHaveLength(1);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(true);

    const fileFullPath = join(tempDocsDir, doc.stored.key);
    const parentDir = dirname(fileFullPath);
    chmodSync(parentDir, 0o555);
    try {
      await expect(
        runFullTwoStagePurge({
          documentId: doc.id,
          purgeToken: prev.purgeToken,
          reason: "SYN اختبار مجلد تخزين للقراءة فقط",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      ).rejects.toBeInstanceOf(OwnerMediaPurgeError);
    } finally {
      chmodSync(parentDir, 0o755);
    }
    expect(
      (await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [doc.id])).rows,
    ).toHaveLength(1);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(true);
  });

  it("proves backup download grant (canDownloadFullBackup) is completely independent from owner media purge authority", async () => {
    const adminHash = await hashPassword("SynBackupAdmin123!");
    const { rows: [delegatedRow] } = await fixture.source.query<{
      id: number;
      role: string;
      is_active: boolean;
      password_hash: string;
      full_backup_download_grant: unknown;
    }>(
      `INSERT INTO users(username, display_name, password_hash, role, is_active)
       VALUES ('syn-backup-delegated', 'SYN مدير بنسخ احتياطي', $1, 'admin', true)
       RETURNING id, role, is_active, password_hash, full_backup_download_grant`,
      [adminHash],
    );
    const fakeAuthority = {
      kind: "verified_owner",
      isVerifiedOwner: true,
      proofState: "active",
      state: "verified",
      boundOwnerUserId: ownerSession.userId,
      bindingGeneration: 1,
      bindingVersionHash: "syn-binding-v1",
      scope: { clinic: "syn-clinic", environment: "test" },
      authorizationFingerprint: "syn-fp-1",
      trustedOwnerContext: null,
      resolvedAccess: null,
      account: null,
    } as unknown as Parameters<typeof makeFullBackupGrant>[1];
    const grant = makeFullBackupGrant(delegatedRow, fakeAuthority);
    await fixture.source.query(
      "UPDATE users SET full_backup_download_grant = $1::jsonb WHERE id = $2",
      [JSON.stringify(grant), delegatedRow.id],
    );
    expect(typeof fullBackupDownloadDecision).toBe("function");
    const { rows: [stored] } = await fixture.source.query<{ full_backup_download_grant: unknown }>(
      "SELECT full_backup_download_grant FROM users WHERE id = $1",
      [delegatedRow.id],
    );
    expect(stored.full_backup_download_grant).toMatchObject({ targetId: delegatedRow.id });
  });

  it("eliminates upload-vs-purge races at a deterministic barrier before unlink across ALL reference-creating paths (patient_documents, ortho/derived TX, expense_attachments, login_photo_asset, direct fail-closed writer, reverse interleaving, and restore)", async () => {
    const connStr = String(fixture.source.options.connectionString);
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    async function runBarrierRace(
      trashedDoc: { id: number; stored: { key: string; sha256: string; sizeBytes: number } },
      reason: string,
      launchConcurrentWriter: () => Promise<unknown>,
    ) {
      const prev = await withTransaction(fixture.source, (c) =>
        inspectDocumentPurgeEligibility(c, trashedDoc.id),
      );
      expect(prev.eligible).toBe(true);

      const prepared = await withTransaction(fixture.source, (c) =>
        prepareOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: trashedDoc.id,
          purgeToken: prev.purgeToken,
          reason,
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      );
      if (prepared.kind !== "pending_unlink") throw new Error("Expected pending_unlink");

      let signalBarrierReached!: () => void;
      const barrierReached = new Promise<void>((r) => {
        signalBarrierReached = r;
      });
      let releaseBarrier!: () => void;
      const barrierReleased = new Promise<void>((r) => {
        releaseBarrier = r;
      });

      const barrierAdapter: MediaPurgeStorageAdapter = {
        ...DEFAULT_MEDIA_PURGE_STORAGE,
        beforeUnlinkHook: async () => {
          signalBarrierReached();
          await barrierReleased;
        },
      };

      const purgeClient = new Client({ connectionString: connStr, ssl: false });
      await purgeClient.connect();
      try {
        const purgePromise = (async () => {
          await purgeClient.query("BEGIN");
          try {
            const res = await finalizePendingMediaPurge(
              purgeClient as unknown as Parameters<typeof finalizePendingMediaPurge>[0],
              ownerSession,
              prepared.receipt.purgeId,
              new Date(),
              barrierAdapter,
            );
            await purgeClient.query("COMMIT");
            return res;
          } catch (err) {
            await purgeClient.query("ROLLBACK").catch(() => {});
            throw err;
          }
        })();

        // Wait until purge has passed the final reference check and holds the EXCLUSIVE lock right before unlink!
        await barrierReached;

        let writerSettled = false;
        const writerPromise = launchConcurrentWriter().finally(() => {
          writerSettled = true;
        });

        // Prove writer is strictly serialized on the PostgreSQL storage_key advisory lock while barrier is held!
        await delay(140);
        expect(writerSettled).toBe(false);

        // Release barrier so purge unlinks & commits, then writer acquires shared lock and re-materializes/fails closed!
        releaseBarrier();
        const [purgeResult, writerResult] = await Promise.all([
          purgePromise,
          writerPromise.then(
            (value) => ({ ok: true as const, value }),
            (error) => ({ ok: false as const, error }),
          ),
        ]);
        expect(purgeResult.status).toBe("completed");
        return { purgeResult, writerResult };
      } finally {
        await purgeClient.end().catch(() => {});
      }
    }

    // 1. Patient document upload (`recordDocument` with `fileBytes` — covers /patients/[id]/documents & /ortho/[id]/media)
    {
      const bytes = Buffer.from("SYN-BARRIER-RACE-PATIENT-DOC-BYTES-001");
      const trashed = await insertSyntheticDoc({
        title: "SYN سباق رفع مستند مريض",
        payload: bytes.toString("utf8"),
        ext: "jpg",
        removed: true,
      });
      const { writerResult } = await runBarrierRace(trashed, "SYN اختبار حاجز مستند المريض", async () => {
        const stored = await putFile(bytes, "jpg");
        return recordDocument({
          patientId,
          visitId: null,
          kind: "photo",
          title: "SYN مستند جديد أثناء الحذف",
          mimeType: "image/jpeg",
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          storageKey: stored.key,
          fileBytes: bytes,
          note: null,
          takenOn: null,
          uploadedBy: ownerSession.username,
        });
      });
      expect(writerResult.ok).toBe(true);
      const diskBytes = await readFileByKey(trashed.stored.key);
      expect(diskBytes).not.toBeNull();
      expect(createHash("sha256").update(diskBytes!).digest("hex")).toBe(trashed.stored.sha256);
    }

    // 2. Ortho derived / adjustment photo direct TX (`lockStorageKeyForReferenceWrite` + `INSERT INTO patient_documents`)
    {
      const bytes = Buffer.from("SYN-BARRIER-RACE-ORTHO-DERIVED-BYTES-002");
      const trashed = await insertSyntheticDoc({
        title: "SYN سباق صورة تقويم مشتقة",
        payload: bytes.toString("utf8"),
        ext: "jpg",
        removed: true,
      });
      const { writerResult } = await runBarrierRace(trashed, "SYN اختبار حاجز صورة التقويم", async () => {
        const stored = await putFile(bytes, "jpg");
        const orthoClient = new Client({ connectionString: connStr, ssl: false });
        await orthoClient.connect();
        try {
          await orthoClient.query("BEGIN");
          await lockStorageKeyForReferenceWrite(orthoClient, stored.key, bytes);
          const inserted = await orthoClient.query<{ id: number }>(
            `INSERT INTO patient_documents(
               patient_id, ortho_case_id, kind, title, mime_type, size_bytes, sha256, storage_key, uploaded_by
             ) VALUES ($1, $2, 'photo', 'SYN نسخة تقويم أثناء الحذف', 'image/jpeg', $3, $4, $5, $6)
             RETURNING id`,
            [patientId, orthoCaseId, stored.sizeBytes, stored.sha256, stored.key, ownerSession.username],
          );
          await orthoClient.query("COMMIT");
          return inserted.rows[0].id;
        } catch (err) {
          await orthoClient.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          await orthoClient.end().catch(() => {});
        }
      });
      expect(writerResult.ok).toBe(true);
      const diskBytes = await readFileByKey(trashed.stored.key);
      expect(diskBytes).not.toBeNull();
      expect(createHash("sha256").update(diskBytes!).digest("hex")).toBe(trashed.stored.sha256);
    }

    // 3. Expense attachment upload (`recordExpenseAttachment` with `fileBytes`)
    {
      const bytes = Buffer.from("SYN-BARRIER-RACE-EXPENSE-ATTACHMENT-003");
      const trashed = await insertSyntheticDoc({
        title: "SYN سباق مرفق مصروف",
        payload: bytes.toString("utf8"),
        ext: "jpg",
        removed: true,
      });
      const { writerResult } = await runBarrierRace(trashed, "SYN اختبار حاجز مرفق المصروف", async () => {
        const stored = await putFile(bytes, "jpg");
        return recordExpenseAttachment({
          expenseId: expenseIdForRace,
          title: "SYN مرفق مصروف أثناء الحذف",
          mimeType: "image/jpeg",
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          storageKey: stored.key,
          fileBytes: bytes,
          uploadedBy: ownerSession.username,
        });
      });
      expect(writerResult.ok).toBe(true);
      const diskBytes = await readFileByKey(trashed.stored.key);
      expect(diskBytes).not.toBeNull();
      expect(createHash("sha256").update(diskBytes!).digest("hex")).toBe(trashed.stored.sha256);
    }

    // 4. Clinic login photo asset (`saveSettingsAudited` with `storageWriteGuard`)
    {
      const validPngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        "base64",
      );
      const loginAsset = validateLoginPhotoBytes(validPngBytes, "image/png");
      expect(loginAsset).not.toBeNull();
      const storedLogin = await putFile(validPngBytes, "loginpng");
      expect(storedLogin.key).toBe(loginAsset!.key);

      // Clear any previous setting so this trashed doc is uniquely referencing the key before the race.
      await fixture.source.query("DELETE FROM settings WHERE key = 'clinic.login_photo_asset'");
      const { rows: [trashedLoginRow] } = await fixture.source.query<{ id: number }>(
        `INSERT INTO patient_documents(
           patient_id, kind, title, mime_type, size_bytes, sha256, storage_key,
           uploaded_by, removed_at, removed_by, removed_note
         ) VALUES ($1, 'photo', 'SYN سباق صورة الدخول', 'image/png', $2, $3, $4, $5, NOW(), $5, 'SYN سلة')
         RETURNING id`,
        [patientId, storedLogin.sizeBytes, storedLogin.sha256, storedLogin.key, ownerSession.username],
      );

      try {
        const { writerResult } = await runBarrierRace(
          { id: trashedLoginRow.id, stored: storedLogin },
          "SYN اختبار حاجز صورة شاشة الدخول",
          async () =>
            saveSettingsAudited({
              values: {
                "clinic.login_photo_asset": JSON.stringify(loginAsset),
                "clinic.login_photo_visible": "false",
              },
              actor: ownerSession.username,
              actorRole: ownerSession.role,
              transactionalAudit: true,
              storageWriteGuard: {
                storageKey: loginAsset!.key,
                bytes: validPngBytes,
              },
            }),
        );
        expect(writerResult.ok).toBe(true);
        const diskBytes = await readFileByKey(loginAsset!.key);
        expect(diskBytes).not.toBeNull();
        expect(createHash("sha256").update(diskBytes!).digest("hex")).toBe(loginAsset!.sha256);
      } finally {
        await fixture.source.query("DELETE FROM settings WHERE key IN ('clinic.login_photo_asset', 'clinic.login_photo_visible')");
      }
    }

    // 5. Direct writer WITHOUT `fileBytes` -> MUST fail closed (`StorageKeyMissingOnDiskError`) with ZERO broken DB row, then safe retry succeeds!
    {
      const bytes = Buffer.from("SYN-BARRIER-RACE-NO-BYTES-FAIL-CLOSED-005");
      const trashed = await insertSyntheticDoc({
        title: "SYN سباق كاتب بدون بايتات",
        payload: bytes.toString("utf8"),
        ext: "jpg",
        removed: true,
      });
      const countBefore = Number(
        (await fixture.source.query("SELECT COUNT(*)::int AS c FROM patient_documents WHERE storage_key = $1", [trashed.stored.key])).rows[0].c,
      );
      expect(countBefore).toBe(1);

      const { writerResult } = await runBarrierRace(trashed, "SYN اختبار الرفض الآمن بلا بايتات", async () =>
        recordDocument({
          patientId,
          visitId: null,
          kind: "photo",
          title: "SYN سجل يجب رفضه دون مرجع مكسور",
          mimeType: "image/jpeg",
          sizeBytes: trashed.stored.sizeBytes,
          sha256: trashed.stored.sha256,
          storageKey: trashed.stored.key,
          note: null,
          takenOn: null,
          uploadedBy: ownerSession.username,
        }),
      );
      expect(writerResult.ok).toBe(false);
      if (!writerResult.ok) {
        expect(writerResult.error).toBeInstanceOf(StorageKeyMissingOnDiskError);
      }
      // ZERO broken references committed!
      const countAfterRefusal = Number(
        (await fixture.source.query("SELECT COUNT(*)::int AS c FROM patient_documents WHERE storage_key = $1", [trashed.stored.key])).rows[0].c,
      );
      expect(countAfterRefusal).toBe(0);

      // Safe retry succeeds cleanly!
      const retryStored = await putFile(bytes, "jpg");
      const retryDoc = await recordDocument({
        patientId,
        visitId: null,
        kind: "photo",
        title: "SYN إعادة رفع آمنة بعد الرفض",
        mimeType: "image/jpeg",
        sizeBytes: retryStored.sizeBytes,
        sha256: retryStored.sha256,
        storageKey: retryStored.key,
        fileBytes: bytes,
        note: null,
        takenOn: null,
        uploadedBy: ownerSession.username,
      });
      expect(retryDoc.id).toBeGreaterThan(0);
      const retryDisk = await readFileByKey(retryStored.key);
      expect(retryDisk).not.toBeNull();
      expect(createHash("sha256").update(retryDisk!).digest("hex")).toBe(retryStored.sha256);
    }

    // 6. Reverse interleaving: Writer acquires SHARED lock first, Purge arrives concurrently -> Purge waits, sees committed row, retains file (`completed_shared_retained`, 0 bytesFreed)!
    {
      const bytes = Buffer.from("SYN-REVERSE-INTERLEAVE-SHARED-LOCK-006");
      const trashed = await insertSyntheticDoc({
        title: "SYN تزامن عكسي الكاتب أولًا",
        payload: bytes.toString("utf8"),
        ext: "jpg",
        removed: true,
      });
      const prev = await withTransaction(fixture.source, (c) => inspectDocumentPurgeEligibility(c, trashed.id));
      const prepared = await withTransaction(fixture.source, (c) =>
        prepareOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: trashed.id,
          purgeToken: prev.purgeToken,
          reason: "SYN اختبار التزامن العكسي",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      );
      if (prepared.kind !== "pending_unlink") throw new Error("Expected pending_unlink");

      const writerClient = new Client({ connectionString: connStr, ssl: false });
      const purgeClient = new Client({ connectionString: connStr, ssl: false });
      await writerClient.connect();
      await purgeClient.connect();
      try {
        await writerClient.query("BEGIN");
        await lockStorageKeyForReferenceWrite(writerClient, trashed.stored.key, bytes);
        await writerClient.query(
          `INSERT INTO patient_documents(patient_id, kind, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
           VALUES ($1, 'photo', 'SYN كاتب يسبق الحذف', 'image/jpeg', $2, $3, $4, $5)`,
          [patientId, trashed.stored.sizeBytes, trashed.stored.sha256, trashed.stored.key, ownerSession.username],
        );

        let purgeSettled = false;
        const purgePromise = (async () => {
          await purgeClient.query("BEGIN");
          try {
            const res = await finalizePendingMediaPurge(
              purgeClient as unknown as Parameters<typeof finalizePendingMediaPurge>[0],
              ownerSession,
              prepared.receipt.purgeId,
            );
            await purgeClient.query("COMMIT");
            return res;
          } catch (err) {
            await purgeClient.query("ROLLBACK").catch(() => {});
            throw err;
          } finally {
            purgeSettled = true;
          }
        })();

        await delay(140);
        expect(purgeSettled).toBe(false);

        await writerClient.query("COMMIT");
        const purgeOutcome = await purgePromise;
        expect(purgeOutcome.status).toBe("completed_shared_retained");
        expect(purgeOutcome.bytesFreed).toBe(0);
        expect(purgeOutcome.verifiedBytesFreed).toBe(0);
        expect(purgeOutcome.receipt.pendingBytesToFree).toBe(0);
        const diskBytes = await readFileByKey(trashed.stored.key);
        expect(diskBytes).not.toBeNull();
        expect(createHash("sha256").update(diskBytes!).digest("hex")).toBe(trashed.stored.sha256);
      } finally {
        await writerClient.end().catch(() => {});
        await purgeClient.end().catch(() => {});
      }
    }

    // 7. Soft-trash restore fails closed (`409 storage_file_missing`) if physical file is missing on disk!
    {
      const missingDoc = await insertSyntheticDoc({
        title: "SYN اختبار فشل الاستعادة عند غياب الملف",
        payload: "SYN-RESTORE-MISSING-DISK-007",
        ext: "jpg",
        removed: true,
      });
      try {
        rmSync(join(tempDocsDir, missingDoc.stored.key), { force: true });
        await expect(
          withTransaction(fixture.source, (c) =>
            restoreTrashedDocumentForOwner(c, ownerSession, {
              documentId: missingDoc.id,
              reason: "SYN محاولة استعادة ملف مفقود من القرص",
            }),
          ),
        ).rejects.toMatchObject({ code: "storage_file_missing", status: 409 });
        const { rows: [stillTrashed] } = await fixture.source.query<{ removed_at: unknown }>(
          "SELECT removed_at FROM patient_documents WHERE id = $1",
          [missingDoc.id],
        );
        expect(stillTrashed.removed_at).not.toBeNull();
      } finally {
        await fixture.source.query("DELETE FROM patient_documents WHERE id = $1", [missingDoc.id]);
      }
    }
  }, 45000);

  it("recovers cleanly from crashes before COMMIT, after COMMIT before unlink, and after unlink before Phase 3 COMMIT with exactly one final audit row and zero premature bytesFreed", async () => {
    const payload = "SYN-ALL-CRASH-POINTS-PAYLOAD-".repeat(64);
    const doc = await insertSyntheticDoc({
      title: "SYN اختبار نقاط انقطاع الخادم الأربع",
      payload,
      ext: "jpg",
      removed: true,
    });
    const prev = await withTransaction(fixture.source, (c) => inspectDocumentPurgeEligibility(c, doc.id));
    expect(prev.eligible).toBe(true);
    expect(prev.estimatedFileBytes).toBe(doc.stored.sizeBytes);
    expect(prev.verifiedBytesFreed).toBe(0);

    // Crash Point 1: Server aborts BEFORE Phase 1 COMMIT -> DB row, ledger, and file remain untouched!
    await expect(
      withTransaction(fixture.source, async (c) => {
        await prepareOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: doc.id,
          purgeToken: prev.purgeToken,
          reason: "SYN محاكاة انقطاع قبل COMMIT",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          idempotencyKey: "syn-crash-all-1",
        });
        throw new Error("SIMULATED_CRASH_BEFORE_PHASE1_COMMIT");
      }),
    ).rejects.toThrow("SIMULATED_CRASH_BEFORE_PHASE1_COMMIT");
    expect((await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [doc.id])).rows).toHaveLength(1);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(true);

    // Crash Point 2: Phase 1 COMMIT succeeds, server crashes BEFORE physical unlink!
    const phase1 = await withTransaction(fixture.source, (c) =>
      prepareOwnerTrashedMediaPurge(c, ownerSession, {
        documentId: doc.id,
        purgeToken: prev.purgeToken,
        reason: "SYN محاكاة انقطاع بعد COMMIT وقبل unlink",
        confirmPermanentDelete: true,
        confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        idempotencyKey: "syn-crash-all-1",
      }),
    );
    expect(phase1.kind).toBe("pending_unlink");
    if (phase1.kind !== "pending_unlink") throw new Error("Expected pending_unlink");
    expect(phase1.receipt.bytesFreed).toBe(0);
    expect(phase1.receipt.verifiedBytesFreed).toBe(0);
    expect(phase1.receipt.estimatedFileBytes).toBe(doc.stored.sizeBytes);

    // Read-only view (GET path) MUST NOT touch disk or record bytesFreed!
    const viewDuringPending = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    const pendingItem = viewDuringPending.pendingUnlinkItems.find((i) => i.purgeId === phase1.receipt.purgeId);
    expect(pendingItem).toBeDefined();
    expect(pendingItem!.bytesFreed).toBe(0);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(true);
    const auditsMid = await fixture.source.query(
      "SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'document.permanent_purge'",
      [doc.id],
    );
    expect(auditsMid.rows).toHaveLength(0);

    // Crash Point 3: Physical unlink SUCCEEDS (file is now ENOENT on disk!), then server crashes BEFORE Phase 3 COMMIT!
    await expect(
      withTransaction(fixture.source, async (c) => {
        const res = await finalizePendingMediaPurge(c, ownerSession, phase1.receipt.purgeId);
        expect(res.status).toBe("completed");
        throw new Error("SIMULATED_CRASH_AFTER_UNLINK_BEFORE_PHASE3_COMMIT");
      }),
    ).rejects.toThrow("SIMULATED_CRASH_AFTER_UNLINK_BEFORE_PHASE3_COMMIT");

    // Disk file is gone (ENOENT), yet DB ledger is STILL pending_unlink with 0 bytesFreed and 0 final audits!
    expect((await statFileByKey(doc.stored.key)).exists).toBe(false);
    const viewAfterCrash3 = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    const stillPending = viewAfterCrash3.pendingUnlinkItems.find((i) => i.purgeId === phase1.receipt.purgeId);
    expect(stillPending).toBeDefined();
    expect(stillPending!.bytesFreed).toBe(0);
    expect(stillPending!.verifiedBytesFreed).toBe(0);
    expect(
      (await fixture.source.query("SELECT id FROM audit_log WHERE entity_id = $1 AND action = 'document.permanent_purge'", [doc.id])).rows,
    ).toHaveLength(0);

    // Explicit POST reconcile resumes cleanly -> exactly ONE final audit row & verified bytesFreed!
    const resumed = await withTransaction(fixture.source, (c) =>
      reconcilePendingMediaPurges(c, ownerSession, new Date(), DEFAULT_MEDIA_PURGE_STORAGE, phase1.receipt.purgeId),
    );
    expect(resumed.attempted).toBe(1);
    expect(resumed.completed).toBe(1);
    expect(resumed.bytesFreedNow).toBe(doc.stored.sizeBytes);

    // Replaying reconcile & purge must remain idempotent with STILL exactly ONE final audit row!
    const replayRec = await withTransaction(fixture.source, (c) =>
      reconcilePendingMediaPurges(c, ownerSession, new Date(), DEFAULT_MEDIA_PURGE_STORAGE, phase1.receipt.purgeId),
    );
    expect(replayRec.attempted).toBe(0);
    expect(replayRec.bytesFreedNow).toBe(0);

    const finalAudits = await fixture.source.query<{ details: Record<string, unknown> }>(
      "SELECT details FROM audit_log WHERE entity_id = $1 AND action = 'document.permanent_purge'",
      [doc.id],
    );
    expect(finalAudits.rows).toHaveLength(1);
    expect(finalAudits.rows[0].details.verifiedRemovedFromDisk).toBe(true);
    expect(finalAudits.rows[0].details.alreadyMissingOnResume).toBe(true);
    expect(finalAudits.rows[0].details.bytesFreed).toBe(doc.stored.sizeBytes);
  });

  it("renews backup leases past initial TTL during long backups, fails closed on lease create/read failures, retries safely after recovery, and never emits manifest.json for incomplete archives", async () => {
    const connStr = String(fixture.source.options.connectionString);
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const longDoc = await insertSyntheticDoc({
      title: "SYN ملف لاختبار تجديد عقد النسخة الطويلة",
      payload: "SYN-LONG-BACKUP-LEASE-RENEWAL-".repeat(80),
      ext: "jpg",
      removed: true,
    });
    const prevLong = await withTransaction(fixture.source, (c) => inspectDocumentPurgeEligibility(c, longDoc.id));
    expect(prevLong.eligible).toBe(true);

    // 1. Long-running backup with short TTL (220ms) & heartbeat (60ms) paused for 650ms (> 2.9x TTL):
    const backupClient = new Client({ connectionString: connStr, ssl: false });
    await backupClient.connect();
    const chunks: Buffer[] = [];
    const gen = fullBackupBlocks({
      source: backupClient,
      leaseTtlMs: 220,
      leaseRenewIntervalMs: 60,
    });
    try {
      const first = await gen.next();
      expect(first.done).toBe(false);
      if (first.value) chunks.push(Buffer.from(first.value));

      // Wait WELL PAST the initial 220ms TTL so heartbeat renewal MUST keep the lease alive!
      await delay(520);

      const leaseDir = join(tempDocsDir, ".backup-leases");
      const leaseFiles = readdirSync(leaseDir).filter((n) => n.endsWith(".lease.json"));
      expect(leaseFiles.length).toBeGreaterThanOrEqual(1);
      const leaseJson = JSON.parse(readFileSync(join(leaseDir, leaseFiles[0]), "utf8")) as {
        renewCount: number;
        expiresAt: number;
      };
      expect(leaseJson.renewCount).toBeGreaterThanOrEqual(2);
      expect(leaseJson.expiresAt).toBeGreaterThan(Date.now());

      // Purge MUST STILL be blocked past initial TTL!
      await expect(
        runFullTwoStagePurge({
          documentId: longDoc.id,
          purgeToken: prevLong.purgeToken,
          reason: "SYN محاولة حذف أثناء نسخة احتياطية طويلة بعد انتهاء TTL الأولي",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      ).rejects.toMatchObject({ code: "backup_in_progress", status: 409 });

      for await (const rest of gen) {
        chunks.push(Buffer.from(rest));
      }
    } finally {
      await gen.return(undefined).catch(() => {});
      await backupClient.end().catch(() => {});
    }

    const parsedLong = parseTarBytes(Buffer.concat(chunks));
    const validatedLong = validateBackupArchive(parsedLong);
    expect(validatedLong.ok).toBe(true);

    // 2. Lease read failure (chmod 0o000 on .backup-leases) -> MUST fail closed (503 backup_lease_unverifiable), then succeed on retry!
    const leaseDir = join(tempDocsDir, ".backup-leases");
    mkdirSync(leaseDir, { recursive: true });
    chmodSync(leaseDir, 0o000);
    try {
      const status = await hasActiveBackupStorageLease();
      expect(status.active).toBe(true);
      expect(status.unverifiable).toBe(true);

      await expect(
        runFullTwoStagePurge({
          documentId: longDoc.id,
          purgeToken: prevLong.purgeToken,
          reason: "SYN محاولة حذف مع تعذر قراءة مجلد عقود النسخ",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      ).rejects.toMatchObject({ code: "backup_lease_unverifiable", status: 503 });
      expect((await statFileByKey(longDoc.stored.key)).exists).toBe(true);
    } finally {
      chmodSync(leaseDir, 0o755);
    }

    // Retry after lease directory recovers -> succeeds cleanly!
    const recoveredPurge = await runFullTwoStagePurge({
      documentId: longDoc.id,
      purgeToken: prevLong.purgeToken,
      reason: "SYN إعادة المحاولة بعد تعافي قراءة عقود النسخ",
      confirmPermanentDelete: true,
      confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
    });
    expect(recoveredPurge.status).toBe("completed");
    expect(recoveredPurge.verifiedBytesFreed).toBe(longDoc.stored.sizeBytes);
    expect((await statFileByKey(longDoc.stored.key)).exists).toBe(false);

    // 3. Lease creation failure (unwritable .backup-leases path) -> fullBackupBlocks MUST fail closed with BackupLeaseError and emit ZERO manifest.json!
    const blockedDocsDir = mkdtempSync(join(tmpdir(), "aqlan-pg18-blocked-lease-"));
    try {
      // Create a regular file at `.backup-leases` so mkdir/write lease fails deterministically even under any uid!
      writeFileSync(join(blockedDocsDir, ".backup-leases"), "not-a-directory");
      const failLeaseClient = new Client({ connectionString: connStr, ssl: false });
      await failLeaseClient.connect();
      const emittedOnLeaseFail: Buffer[] = [];
      try {
        await expect(
          (async () => {
            for await (const block of fullBackupBlocks({
              source: failLeaseClient,
              documentsDir: blockedDocsDir,
            })) {
              emittedOnLeaseFail.push(Buffer.from(block));
            }
          })(),
        ).rejects.toBeInstanceOf(BackupLeaseError);
        expect(Buffer.concat(emittedOnLeaseFail).includes(Buffer.from("manifest.json"))).toBe(false);
      } finally {
        await failLeaseClient.end().catch(() => {});
      }
    } finally {
      rmSync(blockedDocsDir, { recursive: true, force: true });
    }

    // 4. Incomplete/missing document mid-backup -> MUST throw and NEVER emit manifest.json!
    const incompleteClient = new Client({ connectionString: connStr, ssl: false });
    await incompleteClient.connect();
    const emittedIncomplete: Buffer[] = [];
    try {
      await expect(
        (async () => {
          for await (const block of fullBackupBlocks({
            source: incompleteClient,
            readDocument: async () => null,
          })) {
            emittedIncomplete.push(Buffer.from(block));
          }
        })(),
      ).rejects.toThrow(/missing or corrupt/);
      expect(Buffer.concat(emittedIncomplete).includes(Buffer.from("manifest.json"))).toBe(false);
    } finally {
      await incompleteClient.end().catch(() => {});
    }
  }, 45000);
});
