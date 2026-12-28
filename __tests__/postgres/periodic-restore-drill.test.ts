import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { assertRealPostgresUrl, createIsolatedDatabase, dropPublicSchema, stubPostgresEnv } from "./_setup";

/**
 * اختبار تكامل PostgreSQL 18 حقيقي لاختبار الاستعادة الدوري (Periodic Restore Drill):
 * - يبذر بيانات اصطناعية متعددة العملات (YER / SAR / USD) + مرفق مريض + مرفق مصروف
 * - ينشئ نسخة احتياطية كاملة متحققة عبر runBackupCycle + fullBackupBlocks
 * - يشغّل runPeriodicRestoreDrill نحو قاعدة معزولة مستقلة
 * - يتحقق من السجل الدائم (restore-drill-history.json)، حداثة الدورية (fresh)،
 *   الأعداد المستعادة، بصمات SHA-256، منع التحويل التلقائي، التخطي الآمن عند إعادة التشغيل،
 *   وإعادة التشغيل القسرية مع force=true، وتكشف الأرشيف المعطوب وتسجيل فشله.
 */

assertRealPostgresUrl();
stubPostgresEnv();

const workRoot = await mkdtemp(path.join(tmpdir(), "aqlan-pg-periodic-drill-"));
const volumeRoot = path.join(workRoot, "volume");
const documentsDir = path.join(volumeRoot, "documents");
await mkdir(documentsDir, { recursive: true });
vi.stubEnv("DOCUMENTS_DIR", documentsDir);

const { fullBackupBlocks } = await import("../../lib/fullBackup");
const { runBackupCycle } = await import("../../lib/backupEngine");
const { backupStateDir, resolveBackupArchivePath, resolveBackupDirectory } = await import("../../lib/backupVolume");
const { putFile } = await import("../../lib/files");
const {
  ensureSchema,
  getPool,
  openShift,
  recordDocument,
  recordPayment,
  resetPoolForTesting,
} = await import("../../lib/db");
const {
  readRestoreDrillHistory,
  readRestoreDrillState,
  runAdminRestoreDrill,
} = await import("../../lib/restore/admin");
const { runPeriodicRestoreDrill } = await import("../../lib/restore/periodic-drill");

const DRILL_TARGET_DB = `aqlan_p1_periodic_tgt_${Date.now().toString(36)}`;
let targetUrl = "";
let backupDir = "";
let createdBackupId = "";
let patientDocKey = "";
let patientDocSha = "";
let expenseDocKey = "";
let expenseDocSha = "";

beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await ensureSchema();
  await openShift({ openedBy: "periodic-test", opening: { YER: 0, SAR: 0, USD: 0 } });
  const pool = getPool();

  const { rows: [p1] } = await pool.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ('PGT-1', 'مريض اختبار دوري ١') RETURNING id`,
  );
  const { rows: [p2] } = await pool.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ('PGT-2', 'مريض اختبار دوري ٢') RETURNING id`,
  );
  await pool.query(
    `INSERT INTO appointments (patient_id, scheduled_date, scheduled_time, appointment_type)
     VALUES ($1, CURRENT_DATE + 1, '10:00', 'كشف')`,
    [p1.id],
  );
  const { rows: [invYer] } = await pool.query<{ id: number }>(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency)
     VALUES ('PGT-YER-1', $1, 30000, 0, 'YER') RETURNING id`,
    [p1.id],
  );
  const { rows: [invUsd] } = await pool.query<{ id: number }>(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency)
     VALUES ('PGT-USD-1', $1, 10000, 0, 'USD') RETURNING id`,
    [p2.id],
  );
  await recordPayment({
    patientId: p1.id, invoiceId: invYer.id, kind: "payment", amountMinor: 30000,
    currency: "YER", baseCurrency: "YER", exchangeRate: 1, method: "cash",
    note: null, createdBy: "periodic-test", idempotencyKey: "pgt-pay-yer-1",
  });
  await recordPayment({
    patientId: p2.id, invoiceId: invUsd.id, kind: "payment", amountMinor: 10000,
    currency: "USD", baseCurrency: "USD", exchangeRate: 1, method: "cash",
    note: null, createdBy: "periodic-test", idempotencyKey: "pgt-pay-usd-1",
  });

  const pDoc = await putFile(Buffer.from("PG-PERIODIC-PATIENT-DOC", "utf8"), "png");
  patientDocKey = pDoc.key;
  patientDocSha = pDoc.sha256;
  await recordDocument({
    patientId: p1.id, visitId: null, kind: "xray" as never, title: "أشعة اختبار",
    mimeType: "image/png", sizeBytes: pDoc.sizeBytes, sha256: pDoc.sha256,
    storageKey: pDoc.key, note: null, takenOn: null, uploadedBy: "periodic-test",
  });

  const { rows: [openShiftRow] } = await pool.query<{ id: number }>(
    `SELECT id FROM cashier_shifts WHERE status = 'open' LIMIT 1`,
  );
  const { rows: [expense] } = await pool.query<{ id: number }>(
    `INSERT INTO expenses (voucher_number, category, shift_id, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, note, created_by)
     VALUES ('PGT-VCH-1', 'تشغيل', $1, 2000, 'SAR', 1, 2000, 'SAR', 'مصروف دوري', 'periodic-test') RETURNING id`,
    [openShiftRow.id],
  );
  const eDoc = await putFile(Buffer.from("PG-PERIODIC-EXPENSE-DOC", "utf8"), "pdf");
  expenseDocKey = eDoc.key;
  expenseDocSha = eDoc.sha256;
  await pool.query(
    `INSERT INTO expense_attachments (expense_id, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1, 'مرفق مصروف', 'application/pdf', $2, $3, $4, 'periodic-test')`,
    [expense.id, eDoc.sizeBytes, eDoc.sha256, eDoc.key],
  );

  const cycle = await runBackupCycle({
    triggerType: "scheduled",
    volumeRoot,
    documentsDir,
    config: {
      backupEnabled: true,
      scheduleEnabled: true,
      scheduleTime: "03:00",
      scheduleTimeZone: "Asia/Aden",
      retentionDailyCount: 7,
      retentionWeeklyCount: 4,
      destinations: { railwayVolume: true, googleDrive: false, s3: false },
    },
    blocks: fullBackupBlocks,
    providers: [],
    appCommitSha: "periodic-pg18",
  });
  expect(cycle.ran).toBe(true);
  expect(cycle.backup?.status).toBe("verified");
  createdBackupId = cycle.backup!.backupId;
  backupDir = resolveBackupDirectory(volumeRoot);
  targetUrl = await createIsolatedDatabase(DRILL_TARGET_DB);
}, 300_000);

afterAll(async () => {
  try {
    const admin = new Client({
      connectionString: process.env.DATABASE_URL!.replace(/\/[^/]+$/, "/postgres"),
      ssl: false,
    });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DRILL_TARGET_DB} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  } catch {}
  await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  await resetPoolForTesting();
});

describe("اختبار الاستعادة الدوري المتكامل على PostgreSQL 18", () => {
  const drillEnv = () => ({
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL,
    RESTORE_DRILL_DATABASE_URL: targetUrl,
    RESTORE_DRILL_DATABASE_ENVIRONMENT: "test",
    RESTORE_DRILL_DEDICATED_TARGET: "true",
    RESTORE_DRILL_MAX_AGE_DAYS: "7",
  });

  it("يختبر أحدث نسخة Verified ويحفظ السجل الدائم ويتحقق من الجداول والعملات والملفات مع readyForCutover=false", async () => {
    const res = await runPeriodicRestoreDrill({
      backupDir,
      actor: "scheduled-restore-drill",
      trigger: "scheduled",
      env: drillEnv(),
    });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.ran) throw new Error("expected drill to run");

    expect(res.drill.backupId).toBe(createdBackupId);
    expect(res.drill.readyForCutover).toBe(false);
    expect(res.drill.cutoverBlocker).toBe("numbering-freshness-unverified");
    expect(res.drill.triggerType).toBe("scheduled");
    expect(res.drill.documentsVerified).toBe(2);
    expect(res.drill.verificationSummary.patients).toBe(2);
    expect(res.drill.verificationSummary.appointments).toBe(1);
    expect(res.drill.verificationSummary.invoices).toBe(2);
    expect(res.drill.verificationSummary.payments).toBe(2);
    expect(res.drill.verificationSummary.patientDocuments).toBe(1);
    expect(res.drill.verificationSummary.expenseAttachments).toBe(1);
    expect(res.drill.verificationSummary.currenciesSeen).toEqual(["USD", "YER"]);

    expect(res.freshness.status).toBe("fresh");
    expect(res.freshness.needsDrill).toBe(false);
    expect(res.freshness.latestVerifiedBackupTested).toBe(true);

    // التحقق من بصمات الملفات المستعادة في مجلد staging المعزول
    const stagingDir = path.join(backupStateDir(backupDir), "restore-drill-current");
    const restoredP = await readFile(path.join(stagingDir, patientDocKey));
    const restoredE = await readFile(path.join(stagingDir, expenseDocKey));
    expect(createHash("sha256").update(restoredP).digest("hex")).toBe(patientDocSha);
    expect(createHash("sha256").update(restoredE).digest("hex")).toBe(expenseDocSha);

    // التحقق من السجل الدائم وحالة آخر اختبار
    const state = await readRestoreDrillState(backupDir);
    expect(state?.status).toBe("restored");
    expect(state?.triggerType).toBe("scheduled");
    expect(state?.verificationSummary?.patients).toBe(2);

    const history = await readRestoreDrillHistory(backupDir);
    expect(history).toHaveLength(1);
    expect(history[0].backupId).toBe(createdBackupId);
  }, 180_000);

  it("يتخطى التشغيل بسلام (idempotent) دون force، ويعيد التشغيل عند تمرير force=true", async () => {
    const skipped = await runPeriodicRestoreDrill({
      backupDir,
      actor: "scheduled-restore-drill",
      trigger: "scheduled",
      env: drillEnv(),
    });
    expect(skipped.ok).toBe(true);
    expect(skipped.ran).toBe(false);
    if (skipped.ok && !skipped.ran) {
      expect(skipped.reason).toBe("already-verified-latest");
    }

    const forced = await runPeriodicRestoreDrill({
      backupDir,
      actor: "owner",
      trigger: "manual",
      force: true,
      env: drillEnv(),
    });
    expect(forced.ok).toBe(true);
    expect(forced.ran).toBe(true);

    const history = await readRestoreDrillHistory(backupDir);
    expect(history).toHaveLength(2);
    expect(history[0].triggerType).toBe("manual");
    expect(history[1].triggerType).toBe("scheduled");
  }, 180_000);

  it("يكتشف إفساد الأرشيف ويرفضه مع تسجيل حالة failed في التاريخ دون كسر العزل", async () => {
    const archivePath = resolveBackupArchivePath(backupDir, createdBackupId);
    const original = await readFile(archivePath);
    try {
      const tampered = Buffer.from(original);
      tampered[Math.max(0, tampered.length - 128)] = (tampered[Math.max(0, tampered.length - 128)] + 1) % 256;
      await writeFile(archivePath, tampered);

      const failed = await runAdminRestoreDrill({
        backupDir,
        backupId: createdBackupId,
        actor: "scheduled-restore-drill",
        triggerType: "scheduled",
        env: drillEnv(),
      });
      expect(failed).toEqual({ ok: false, reason: "archive-integrity-mismatch" });

      const state = await readRestoreDrillState(backupDir);
      expect(state?.status).toBe("failed");
      expect(state?.errorCode).toBe("archive-integrity-mismatch");

      const history = await readRestoreDrillHistory(backupDir);
      expect(history[0].status).toBe("failed");
    } finally {
      await writeFile(archivePath, original);
    }
  });
});
