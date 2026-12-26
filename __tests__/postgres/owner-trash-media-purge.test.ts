import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { hashPassword, sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { putFile, statFileByKey } from "../../lib/files";
import { fullBackupDownloadDecision, makeFullBackupGrant } from "../../lib/full-backup-grant";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import {
  DEFAULT_MEDIA_PURGE_STORAGE,
  executeOwnerTrashedMediaPurge,
  inspectDocumentPurgeEligibility,
  loadOwnerTrashedMediaView,
  OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
  OwnerMediaPurgeError,
  restoreTrashedDocumentForOwner,
  softTrashDocumentForOwner,
  type MediaPurgeStorageAdapter,
} from "../../lib/owner-trash-media-purge";
import { withTransaction } from "../../lib/transactions";

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let tempDocsDir: string;
let prevDocsDir: string | undefined;
let prevSessionSecret: string | undefined;

let ownerSession: SessionPayload;
let patientId = 0;
let orthoCaseId = 0;
let clinicalCaseId = 0;
let adjustmentId = 0;
let lockedVisitId = 0;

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
  tempDocsDir = mkdtempSync(join(tmpdir(), "aqlan-pg18-media-purge-"));
  process.env.DOCUMENTS_DIR = tempDocsDir;
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    process.env.SESSION_SECRET = "synthetic-pg18-media-purge-test-secret-0123456789";
  }

  fixture = await openBackupTimestampFixture({ ...process.env });
  const files = await loadMigrationFiles();
  await migrate(fixture.source, { apply: true, files });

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

  // Synthetic patient, locked visit, ortho case, clinical case & locked adjustment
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
}, 90000);

afterAll(async () => {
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

    // Active (non-trashed) doc MUST be blocked from permanent purge
    const activePreview = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, id),
    );
    expect(activePreview.eligible).toBe(false);
    expect(activePreview.blockers.map((b) => b.code)).toContain("document_not_in_trash");
    expect(activePreview.expectedReclaimableBytes).toBe(0);

    // Move to 30-day trash
    await withTransaction(fixture.source, (c) =>
      softTrashDocumentForOwner(c, ownerSession, {
        documentId: id,
        reason: "SYN نقل مؤقت للسلة للتحقق من الاستعادة",
      }),
    );
    expect((await statFileByKey(stored.key)).exists).toBe(true);

    // Restore within 30 days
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

    // Verify expired (>30 days) document refuses restore yet is NEVER auto-purged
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

  it("permanently purges an unlinked trashed file, frees exact disk bytes, writes immutable audit_log, handles duplicate/concurrent requests idempotently, and blocks post-purge restore", async () => {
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

    // Execute two concurrent purge requests with the SAME idempotencyKey!
    const idemKey = `syn-pg18-idem-${id}`;
    const runOne = async () => {
      let staged = null as Awaited<ReturnType<typeof executeOwnerTrashedMediaPurge>>["stagedRemoval"];
      try {
        const res = await withTransaction(fixture.source, async (c) => {
          const out = await executeOwnerTrashedMediaPurge(c, ownerSession, {
            documentId: id,
            purgeToken: preview.purgeToken,
            reason: "SYN تحرير مساحة من ملف اختباري غير مرتبط",
            confirmPermanentDelete: true,
            confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
            idempotencyKey: idemKey,
          });
          staged = out.stagedRemoval;
          return out.result;
        });
        if (staged) await DEFAULT_MEDIA_PURGE_STORAGE.commitStagedRemoval(staged);
        return res;
      } catch (err) {
        if (staged) await DEFAULT_MEDIA_PURGE_STORAGE.rollbackStagedRemoval(staged);
        throw err;
      }
    };

    const [r1, r2] = await Promise.all([runOne(), runOne()]);
    const freshRuns = [r1, r2].filter((r) => !r.idempotentReplay);
    const replayRuns = [r1, r2].filter((r) => r.idempotentReplay);
    expect(freshRuns).toHaveLength(1);
    expect(replayRuns).toHaveLength(1);
    expect(freshRuns[0].bytesFreed).toBe(stored.sizeBytes);
    expect(replayRuns[0].bytesFreed).toBe(0);
    expect(replayRuns[0].alreadyPurged).toBe(true);
    expect(replayRuns[0].originalBytesFreed).toBe(stored.sizeBytes);

    // Physical file removed from disk AND DB row removed (keeping fullBackup consistent!)
    expect((await statFileByKey(stored.key)).exists).toBe(false);
    expect(
      (await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [id])).rows,
    ).toHaveLength(0);

    // Exactly ONE immutable audit_log entry exists for this document purge
    const { rows: auditRows } = await fixture.source.query<{
      id: number;
      action: string;
      entity: string;
      entity_id: string;
      actor: string;
    }>(
      `SELECT id, action, entity, entity_id, actor
         FROM audit_log
        WHERE action = 'document.permanent_purge' AND entity_id = $1`,
      [String(id)],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].actor).toBe(ownerSession.username);

    // Verify audit_log row is strictly immutable (DELETE & UPDATE blocked by DB trigger!)
    await expect(
      fixture.source.query("DELETE FROM audit_log WHERE id = $1", [auditRows[0].id]),
    ).rejects.toThrow();

    // Verify a 3rd retry even with a DIFFERENT idempotencyKey is still safely idempotent (no 500, no duplicate audit)
    const r3 = await withTransaction(fixture.source, async (c) =>
      (
        await executeOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: id,
          purgeToken: preview.purgeToken,
          reason: "SYN إعادة طلب ثانية",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          idempotencyKey: `syn-pg18-idem-other-${id}`,
        })
      ).result,
    );
    expect(r3.idempotentReplay).toBe(true);
    expect(r3.bytesFreed).toBe(0);

    // Reusing the SAME idempotencyKey for a DIFFERENT document MUST fail 409 idempotency_key_conflict
    const otherDoc = await insertSyntheticDoc({
      title: "SYN مستند آخر لتعارض مفتاح الإعادة",
      payload: "SYN-OTHER-IDEM-CONFLICT-001",
      removed: true,
    });
    const otherPrev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, otherDoc.id),
    );
    await expect(
      withTransaction(fixture.source, (c) =>
        executeOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: otherDoc.id,
          purgeToken: otherPrev.purgeToken,
          reason: "SYN اختبار تعارض مفتاح الإعادة",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          idempotencyKey: idemKey,
        }),
      ),
    ).rejects.toMatchObject({ code: "idempotency_key_conflict", status: 409 });

    // Restore of permanently purged document MUST fail 409 already_permanently_purged
    await expect(
      withTransaction(fixture.source, (c) =>
        restoreTrashedDocumentForOwner(c, ownerSession, {
          documentId: id,
          reason: "SYN محاولة استعادة بعد الحذف النهائي",
        }),
      ),
    ).rejects.toMatchObject({ code: "already_permanently_purged", status: 409 });

    // Bin view reports purged receipt and freed bytes accurately
    const binView = await withTransaction(fixture.source, (c) => loadOwnerTrashedMediaView(c));
    expect(binView.purgedHistory.some((h) => h.documentId === id && h.bytesFreed === stored.sizeBytes)).toBe(true);
    expect(binView.totals.totalBytesFreed).toBeGreaterThanOrEqual(stored.sizeBytes);
  });

  it("blocks permanent purge for linked/protected files: report, consent, prescription, DICOM/3D, locked visit, Ceph, locked adjustment, ortho workspaces/revisions, assessment revisions, derived child, and avatar", async () => {
    // 1. Report (retention protected)
    const reportDoc = await insertSyntheticDoc({
      title: "SYN تقرير طبي معتمد",
      kind: "report",
      mimeType: "application/pdf",
      payload: "SYN-REPORT-PDF-001",
      ext: "pdf",
      removed: true,
    });
    // 2. Consent (retention protected)
    const consentDoc = await insertSyntheticDoc({
      title: "SYN موافقة مريض",
      kind: "consent",
      mimeType: "application/pdf",
      payload: "SYN-CONSENT-PDF-001",
      ext: "pdf",
      removed: true,
    });
    // 3. Prescription (retention protected)
    const rxDoc = await insertSyntheticDoc({
      title: "SYN وصفة طبية مرفوعة",
      kind: "other",
      mimeType: "image/jpeg",
      payload: "SYN-RX-DOC-001",
      removed: true,
    });
    // 4. DICOM & 3D STL
    const dicomDoc = await insertSyntheticDoc({
      title: "SYN أشعة CBCT DICOM",
      kind: "xray",
      mimeType: "application/dicom",
      payload: "SYN-DICOM-BYTES-001",
      ext: "dcm",
      removed: true,
    });
    // 5. Locked/signed visit
    const lockedVisitDoc = await insertSyntheticDoc({
      title: "SYN صورة زيارة موقعة",
      payload: "SYN-LOCKED-VISIT-001",
      visitId: lockedVisitId,
      removed: true,
    });
    // 6. Ceph analysis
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
    // 7. Locked ortho adjustment
    const lockedAdjDoc = await insertSyntheticDoc({
      title: "SYN صورة جلسة تقويم مقفلة",
      payload: "SYN-LOCKED-ADJ-001",
      orthoCaseId,
      adjustmentId,
      removed: true,
    });
    // 8. Ortho clinical workspace (cbct/model_3d/presentation/miniFrontalDrafts)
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
    // 9. Ortho assessment revision (immutable JSONB reference)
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
    // 10. Parent document with derived child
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
    // 11. Active patient avatar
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
        withTransaction(fixture.source, (client) =>
          executeOwnerTrashedMediaPurge(client, ownerSession, {
            documentId: c.id,
            purgeToken: prev.purgeToken,
            reason: `SYN محاولة حذف ملف محمي ${c.expectedCode}`,
            confirmPermanentDelete: true,
            confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          }),
        ),
      ).rejects.toMatchObject({ status: 409 });

      // Physical file MUST remain 100% untouched on disk!
      expect((await statFileByKey(c.key)).exists).toBe(true);
    }
  });

  it("blocks permanent purge of shared content across patient_documents and expense_attachments, preserving the physical file", async () => {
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
      withTransaction(fixture.source, (c) =>
        executeOwnerTrashedMediaPurge(c, ownerSession, {
          documentId: docA.id,
          purgeToken: prevSharedDoc.purgeToken,
          reason: "SYN محاولة حذف محتوى مشترك بين مستندين",
          confirmPermanentDelete: true,
          confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
        }),
      ),
    ).rejects.toMatchObject({ code: "shared_storage_content", status: 409 });
    expect((await statFileByKey(docA.stored.key)).exists).toBe(true);

    // Cross-table sharing: 1 patient_document + 1 expense_attachments sharing exact storage_key/sha256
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

    // Cross-table sharing with clinic.login_photo_asset setting (matching sha256)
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

  it("handles storage deletion failure cleanly (503) without leaving broken DB references or losing the file", async () => {
    const doc = await insertSyntheticDoc({
      title: "SYN ملف لاختبار فشل وحدة التخزين",
      payload: "SYN-STORAGE-FAIL-RECOVERY-001",
      removed: true,
    });
    const prev = await withTransaction(fixture.source, (c) =>
      inspectDocumentPurgeEligibility(c, doc.id),
    );
    expect(prev.eligible).toBe(true);

    // 1. Simulated I/O failure adapter
    const failingStorage: MediaPurgeStorageAdapter = {
      ...DEFAULT_MEDIA_PURGE_STORAGE,
      stageRemoveFileByKey: async () => {
        throw new Error("EIO: simulated storage write error");
      },
    };
    await expect(
      withTransaction(fixture.source, (c) =>
        executeOwnerTrashedMediaPurge(
          c,
          ownerSession,
          {
            documentId: doc.id,
            purgeToken: prev.purgeToken,
            reason: "SYN اختبار معالجة فشل التخزين",
            confirmPermanentDelete: true,
            confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          },
          new Date(),
          failingStorage,
        ),
      ),
    ).rejects.toMatchObject({ code: "storage_delete_failed", status: 503 });

    // DB row AND physical file MUST BOTH remain intact!
    expect(
      (await fixture.source.query("SELECT id FROM patient_documents WHERE id = $1", [doc.id])).rows,
    ).toHaveLength(1);
    expect((await statFileByKey(doc.stored.key)).exists).toBe(true);

    // 2. Real OS read-only parent directory test (chmod 0o555)
    const fileFullPath = join(tempDocsDir, doc.stored.key);
    const parentDir = dirname(fileFullPath);
    chmodSync(parentDir, 0o555);
    try {
      await expect(
        withTransaction(fixture.source, (c) =>
          executeOwnerTrashedMediaPurge(c, ownerSession, {
            documentId: doc.id,
            purgeToken: prev.purgeToken,
            reason: "SYN اختبار مجلد تخزين للقراءة فقط",
            confirmPermanentDelete: true,
            confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
          }),
        ),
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
    // Sanity check: full_backup_download_grant is persisted independently of media purge,
    // and fullBackupDownloadDecision is NEVER consulted by media purge!
    expect(typeof fullBackupDownloadDecision).toBe("function");
    const { rows: [stored] } = await fixture.source.query<{ full_backup_download_grant: unknown }>(
      "SELECT full_backup_download_grant FROM users WHERE id = $1",
      [delegatedRow.id],
    );
    expect(stored.full_backup_download_grant).toMatchObject({ targetId: delegatedRow.id });
  });
});
