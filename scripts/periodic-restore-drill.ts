#!/usr/bin/env node
/**
 * npm run backup:drill:periodic — اختبار استعادة دوري آلي وموثَّق للنسخ الاحتياطية.
 *
 * وضعان معتمدان:
 *
 * 1) `--mode synthetic` (للتشغيل الدوري في CI أو التحقق المحلي على PostgreSQL 18):
 *    - ينشئ قاعدتي بيانات معزولتين مؤقتتين (مصدر + هدف) على PostgreSQL المحلي فقط،
 *      ويرفض أي رابط إنتاجي أو غير محلي بنيويًا.
 *    - يبذر بيانات اصطناعية متعددة العملات (YER / SAR / USD) + مستند مريض +
 *      مرفق مصروف + صورة دخول + علاقة معمل/ذمم متبادلة + سجل تدقيق.
 *    - ينشئ نسخة احتياطية حقيقية كاملة عبر runBackupCycle + fullBackupBlocks.
 *    - يشغّل runPeriodicRestoreDrill إلى القاعدة الهدف المعزولة، ويتحقق من:
 *      • readyForCutover === false و cutoverBlocker === "numbering-freshness-unverified"
 *      • تطابق أعداد الجداول والعملات وبصمات SHA-256 للملفات المستعادة
 *      • شاهد مصدر/هدف مطابق للأرصدة الموقّعة والعملات والمرفقات وعدّاد رقم الملف، بما في ذلك حجز مستهلك بلا صفّ
 *      • سلامة العدّادات التسلسلية (sequences) بعد الاستعادة
 *      • التخطي الآمن (idempotency) عند إعادة التشغيل بدون --force
 *      • رفض تصادم الإنتاج بنيويًا (production-collision)
 *      • رفض الأرشيف المعطوب قبل لمس القاعدة الهدف (0 جداول منشأة)
 *
 * 2) `--mode volume` (للتشغيل المجدول على Staging أو بيئة مشغّل معزولة):
 *    - يستخدم RAILWAY_VOLUME_MOUNT_PATH و RESTORE_DRILL_DATABASE_URL المخصص.
 *    - يفشل مغلقًا عند أي تطابق مع DATABASE_URL أو تصنيف غير staging/test.
 *    - يختبر أحدث نسخة Verified (أو يتخطاها بسلام إن كانت مختبرة وضمن الدورية،
 *      إلا مع --force).
 *
 * يُخرج تقريرًا منسّقًا JSON + Markdown في `--report-dir` (افتراضيًا `.restore-drill-reports`).
 */

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { Client } from "pg";
import {
  captureSyntheticRestoreWitness, compareSyntheticRestoreWitness, type SyntheticRestoreWitness,
} from "./synthetic-restore-witness";

interface SyntheticDrillEvidence {
  mode: "synthetic";
  ok: boolean;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  postgresVersion: string;
  backupId: string | null;
  archiveSha256: string | null;
  archiveBytes: number | null;
  readyForCutover: false;
  cutoverBlocker: string | null;
  documentsVerified: number;
  tablesCount: number;
  verificationSummary: {
    patients: number;
    appointments: number;
    invoices: number;
    payments: number;
    patientDocuments: number;
    expenseAttachments: number;
    prescriptions: number;
    auditLog: number;
    currenciesSeen: string[];
    migrationsApplied: number;
  } | null;
  sourceWitness: SyntheticRestoreWitness | null;
  restoredWitness: SyntheticRestoreWitness | null;
  checks: {
    backupCreatedAndVerified: boolean;
    periodicDrillRestored: boolean;
    cutoverHeld: boolean;
    domainCountsMatched: boolean;
    currenciesPreserved: boolean;
    filesSha256Verified: boolean;
    sequencesResetVerified: boolean;
    exactRowCountsMatched: boolean;
    financialTotalsMatched: boolean;
    mediaMapMatched: boolean;
    fileNumberStateMatched: boolean;
    signedCrossCurrencyFixtureVerified: boolean;
    nextFileNumberVerified: boolean;
    idempotentSkipVerified: boolean;
    productionCollisionBlocked: boolean;
    corruptedArchiveRejected: boolean;
  };
  errors: string[];
}

interface VolumeDrillEvidence {
  mode: "volume";
  ok: boolean;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  ran: boolean;
  reason: string | null;
  backupId: string | null;
  archiveSha256: string | null;
  readyForCutover: false;
  cutoverBlocker: string | null;
  documentsVerified: number | null;
  tablesCount: number | null;
  verificationSummary: unknown;
  freshness: unknown;
  errors: string[];
}

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

/** يبني صورة PNG ثابتة صالحة تمامًا (64x64 RGBA) دون تبعيات خارجية لاختبار صورة الدخول. */
function buildValidStaticPng(width = 64, height = 64): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 15;
      raw[px + 1] = 35;
      raw[px + 2] = 74;
      raw[px + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function withDatabaseName(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function assertLocalDisposableUrl(urlString: string): URL {
  const parsed = new URL(urlString);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`وضع synthetic يسمح بقاعدة محلية فقط (127.0.0.1 / localhost) — تم رفض المضيف: ${parsed.hostname}`);
  }
  return parsed;
}

function formatMarkdownReport(evidence: SyntheticDrillEvidence | VolumeDrillEvidence): string {
  const lines: string[] = [
    "# تقرير اختبار الاستعادة الدوري للنسخ الاحتياطية — AQLAN Center Mini",
    "",
    `- **الوضع:** \`${evidence.mode}\``,
    `- **النتيجة:** ${evidence.ok ? "✅ ناجح (معزول بالكامل)" : "❌ فشل"}`,
    `- **بداية التشغيل:** \`${evidence.startedAt}\``,
    `- **نهاية التشغيل:** \`${evidence.completedAt}\``,
    `- **المدة:** ${(evidence.durationMs / 1000).toFixed(2)} ثانية`,
    `- **معرّف النسخة:** \`${evidence.backupId ?? "—"}\``,
    `- **بصمة SHA-256:** \`${evidence.archiveSha256 ?? "—"}\``,
    `- **جاهزية التحويل التلقائي (readyForCutover):** \`${String(evidence.readyForCutover)}\` (المانع: \`${evidence.cutoverBlocker ?? "—"}\`)`,
    `- **المستندات المتحققة:** ${evidence.documentsVerified ?? "—"} · **الجداول:** ${evidence.tablesCount ?? "—"}`,
  ];
  if (evidence.mode === "synthetic") {
    lines.push(`- **إصدار PostgreSQL:** \`${evidence.postgresVersion}\``);
    lines.push("", "## مصفوفة التحقق الإلزامية", "");
    for (const [key, passed] of Object.entries(evidence.checks)) {
      lines.push(`- ${passed ? "✅" : "❌"} \`${key}\``);
    }
    if (evidence.verificationSummary) {
      lines.push(
        "",
        "## ملخص السجلات المستعادة",
        "",
        `- المرضى: **${evidence.verificationSummary.patients}**`,
        `- المواعيد: **${evidence.verificationSummary.appointments}**`,
        `- الفواتير: **${evidence.verificationSummary.invoices}**`,
        `- الدفعات (بما فيها الردود): **${evidence.verificationSummary.payments}**`,
        `- مستندات المرضى: **${evidence.verificationSummary.patientDocuments}**`,
        `- مرفقات المصروفات: **${evidence.verificationSummary.expenseAttachments}**`,
        `- الوصفات: **${evidence.verificationSummary.prescriptions}**`,
        `- سجل التدقيق: **${evidence.verificationSummary.auditLog}**`,
        `- العملات المرصودة: **${evidence.verificationSummary.currenciesSeen.join(" / ")}**`,
        `- الهجرات المطبقة: **${evidence.verificationSummary.migrationsApplied}**`,
      );
    }
  } else {
    lines.push(`- **هل نُفِّذ اختبار جديد؟** ${evidence.ran ? "نعم" : `لا (${evidence.reason ?? "تخطّي"})`}`);
  }
  if (evidence.errors.length > 0) {
    lines.push("", "## الأخطاء", "");
    for (const err of evidence.errors) lines.push(`- ${err}`);
  }
  lines.push("");
  return lines.join("\n");
}

async function writeReports(
  reportDir: string,
  evidence: SyntheticDrillEvidence | VolumeDrillEvidence,
): Promise<{ jsonPath: string; mdPath: string }> {
  await mkdir(reportDir, { recursive: true });
  const stamp = evidence.startedAt.replace(/[:.]/g, "-");
  const jsonPath = path.join(reportDir, `periodic-restore-drill-${stamp}.json`);
  const mdPath = path.join(reportDir, `periodic-restore-drill-${stamp}.md`);
  await writeFile(jsonPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  await writeFile(mdPath, formatMarkdownReport(evidence), "utf8");
  return { jsonPath, mdPath };
}

async function runSyntheticMode(reportDir: string): Promise<number> {
  const startedAt = new Date();
  const baseUrl = (process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "").trim();
  if (!baseUrl) {
    throw new Error("يلزم ضبط TEST_DATABASE_URL أو DATABASE_URL على قاعدة PostgreSQL 18 محلية لوضع synthetic.");
  }
  assertLocalDisposableUrl(baseUrl);

  const suffix = `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
  const sourceDbName = `aqlan_pdrill_src_${suffix}`;
  const targetDbName = `aqlan_pdrill_tgt_${suffix}`;
  const corruptDbName = `aqlan_pdrill_bad_${suffix}`;
  const adminUrl = withDatabaseName(baseUrl, "postgres");
  const sourceUrl = withDatabaseName(baseUrl, sourceDbName);
  const targetUrl = withDatabaseName(baseUrl, targetDbName);
  const corruptUrl = withDatabaseName(baseUrl, corruptDbName);

  const workRoot = await mkdtemp(path.join(tmpdir(), "aqlan-periodic-drill-"));
  const volumeRoot = path.join(workRoot, "volume");
  const documentsDir = path.join(volumeRoot, "documents");
  await mkdir(documentsDir, { recursive: true });

  const evidence: SyntheticDrillEvidence = {
    mode: "synthetic",
    ok: false,
    startedAt: startedAt.toISOString(),
    completedAt: startedAt.toISOString(),
    durationMs: 0,
    postgresVersion: "unknown",
    backupId: null,
    archiveSha256: null,
    archiveBytes: null,
    readyForCutover: false,
    cutoverBlocker: null,
    documentsVerified: 0,
    tablesCount: 0,
    verificationSummary: null,
    sourceWitness: null,
    restoredWitness: null,
    checks: {
      backupCreatedAndVerified: false,
      periodicDrillRestored: false,
      cutoverHeld: false,
      domainCountsMatched: false,
      currenciesPreserved: false,
      filesSha256Verified: false,
      sequencesResetVerified: false,
      exactRowCountsMatched: false,
      financialTotalsMatched: false,
      mediaMapMatched: false,
      fileNumberStateMatched: false,
      signedCrossCurrencyFixtureVerified: false,
      nextFileNumberVerified: false,
      idempotentSkipVerified: false,
      productionCollisionBlocked: false,
      corruptedArchiveRejected: false,
    },
    errors: [],
  };

  const admin = new Client({ connectionString: adminUrl, ssl: false });
  await admin.connect();
  try {
    const versionRow = await admin.query<{ server_version: string }>("SHOW server_version");
    evidence.postgresVersion = versionRow.rows[0]?.server_version ?? "unknown";
    for (const dbName of [sourceDbName, targetDbName, corruptDbName]) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${dbName}`);
    }
  } finally {
    await admin.end().catch(() => {});
  }

  // عزل متغيرات البيئة على قاعدة المصدر المؤقتة ومجلد المستندات المؤقت فقط
  process.env.DATABASE_URL = sourceUrl;
  process.env.DATABASE_ENVIRONMENT = "test";
  process.env.DOCUMENTS_DIR = documentsDir;
  process.env.CLINIC_TIME_ZONE = process.env.CLINIC_TIME_ZONE || "Asia/Aden";
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "synthetic-periodic-drill-secret-0123456789";

  let resetPoolForTesting: (() => Promise<void>) | null = null;
  try {
    const dbMod = await import("../lib/db");
    resetPoolForTesting = dbMod.resetPoolForTesting;
    await dbMod.resetPoolForTesting();
    await dbMod.ensureSchema();
    await dbMod.openShift({ openedBy: "periodic-drill", opening: { YER: 0, SAR: 0, USD: 0 } });

    const pool = dbMod.getPool();
    const { putFile } = await import("../lib/files");
    const { storeLoginPhoto } = await import("../lib/login-photo-server");

    // 1) بذر بيانات اصطناعية متعددة العملات + مرفقات + صورة دخول + علاقات متبادلة
    const patientFixture = {
      phone: null, altPhone: null, gender: "unknown" as const, birthYear: null,
      address: null, medicalAlert: null, note: null,
    };
    const p1 = await dbMod.createPatient({ ...patientFixture, fullName: "مريض اختبار دوري ١" });
    const p2 = await dbMod.createPatient({ ...patientFixture, fullName: "مريض اختبار دوري ٢" });
    // Consume a reservation without a surviving patient row: restoring only the
    // maximum existing file number would silently reissue this archived value.
    const { rows: [retired] } = await pool.query<{ number: string }>(
      "SELECT nextval('patient_number_seq')::text AS number",
    );
    if (p1.patientNumber !== "P-07000" || p2.patientNumber !== "P-07001" || retired.number !== "7002") {
      throw new Error("Synthetic numbering fixture did not exercise the expected retired reservation.");
    }
    await pool.query(
      `INSERT INTO appointments (patient_id, scheduled_date, scheduled_time, appointment_type)
       VALUES ($1, CURRENT_DATE + 1, '09:30', 'كشف'), ($2, CURRENT_DATE + 2, '11:00', 'متابعة')`,
      [p1.id, p2.id],
    );
    const { rows: [invYer] } = await pool.query<{ id: number }>(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency)
       VALUES ('PDRILL-YER-1', $1, 40000, 0, 'YER') RETURNING id`,
      [p1.id],
    );
    const { rows: [invSar] } = await pool.query<{ id: number }>(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency)
       VALUES ('PDRILL-SAR-1', $1, 132000, 0, 'YER') RETURNING id`,
      [p1.id],
    );
    const { rows: [invUsd] } = await pool.query<{ id: number }>(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency)
       VALUES ('PDRILL-USD-1', $1, 15000, 0, 'USD') RETURNING id`,
      [p2.id],
    );

    const payYer = await dbMod.recordPayment({
      patientId: p1.id, invoiceId: invYer.id, kind: "payment", amountMinor: 40000,
      currency: "YER", baseCurrency: "YER", exchangeRate: 1, method: "cash",
      note: "دفعة ريال يمني", createdBy: "periodic-drill", idempotencyKey: `pdrill-yer-${suffix}`,
    });
    const paySar = await dbMod.recordPayment({
      patientId: p1.id, invoiceId: invSar.id, kind: "payment", amountMinor: 20000,
      currency: "SAR", baseCurrency: "YER", exchangeRate: 660, method: "cash",
      note: "دفعة ريال سعودي", createdBy: "periodic-drill", idempotencyKey: `pdrill-sar-${suffix}`,
    });
    const payUsd = await dbMod.recordPayment({
      patientId: p2.id, invoiceId: invUsd.id, kind: "payment", amountMinor: 15000,
      currency: "USD", baseCurrency: "USD", exchangeRate: 1, method: "cash",
      note: "دفعة دولار", createdBy: "periodic-drill", idempotencyKey: `pdrill-usd-${suffix}`,
    });
    if (!payYer.payment || !paySar.payment || !payUsd.payment) {
      throw new Error("فشل إنشاء الدفعات الاصطناعية.");
    }
    const refundSar = await dbMod.recordPayment({
      patientId: p1.id, invoiceId: null, kind: "refund", amountMinor: 5000,
      currency: "SAR", baseCurrency: "YER", exchangeRate: 660, method: "cash",
      note: "رد جزئي بعملة الأصل", createdBy: "periodic-drill", reversalOfId: paySar.payment.id,
    });
    if (!refundSar.payment) throw new Error("فشل إنشاء الرد الاصطناعي.");

    await pool.query(
      `INSERT INTO prescriptions (patient_id, diagnosis, items, created_by)
       VALUES ($1, 'التهاب لثة', $2::jsonb, 'periodic-drill')`,
      [p1.id, JSON.stringify([{ drug: "أموكسيسيلين", dose: "500mg" }])],
    );

    // علاقة دائرية بين lab_orders و payables
    const { rows: [party] } = await pool.query<{ id: number }>(
      `INSERT INTO parties (name, kind) VALUES ('PDRILL LAB', 'lab') RETURNING id`,
    );
    const { rows: [labOrder] } = await pool.query<{ id: number }>(
      `INSERT INTO lab_orders (patient_id, lab_name, work_type, due_date)
       VALUES ($1, 'PDRILL LAB', 'zirconia', CURRENT_DATE + 3) RETURNING id`,
      [p1.id],
    );
    const { rows: [payable] } = await pool.query<{ id: number }>(
      `INSERT INTO payables (party_id, description, amount_minor, currency, base_amount_minor, lab_order_id)
       VALUES ($1, 'PDRILL LAB FEE', 12000, 'YER', 12000, $2) RETURNING id`,
      [party.id, labOrder.id],
    );
    await pool.query(`UPDATE lab_orders SET payable_id = $1 WHERE id = $2`, [payable.id, labOrder.id]);

    // مرفق مريض + مرفق مصروف + صورة دخول صالحة
    const patientDocBytes = Buffer.from(`SYNTHETIC-PATIENT-XRAY-${suffix}`, "utf8");
    const storedPatientDoc = await putFile(patientDocBytes, "png");
    await dbMod.recordDocument({
      patientId: p1.id, visitId: null, kind: "xray" as never, title: "أشعة اختبار دوري",
      mimeType: "image/png", sizeBytes: storedPatientDoc.sizeBytes, sha256: storedPatientDoc.sha256,
      storageKey: storedPatientDoc.key, note: null, takenOn: null, uploadedBy: "periodic-drill",
    });

    const { rows: [openShiftRow] } = await pool.query<{ id: number }>(
      `SELECT id FROM cashier_shifts WHERE status = 'open' LIMIT 1`,
    );
    const { rows: [expense] } = await pool.query<{ id: number }>(
      `INSERT INTO expenses (voucher_number, category, shift_id, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, note, created_by)
       VALUES ($1, 'مستلزمات', $2, 5000, 'YER', 1, 5000, 'YER', 'مصروف اختبار دوري', 'periodic-drill') RETURNING id`,
      [`PDRILL-VCH-${suffix.slice(0, 8)}`, openShiftRow.id],
    );
    const expenseDocBytes = Buffer.from(`SYNTHETIC-EXPENSE-RECEIPT-${suffix}`, "utf8");
    const storedExpenseDoc = await putFile(expenseDocBytes, "pdf");
    await pool.query(
      `INSERT INTO expense_attachments (expense_id, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1, 'إيصال اختبار دوري', 'application/pdf', $2, $3, $4, 'periodic-drill')`,
      [expense.id, storedExpenseDoc.sizeBytes, storedExpenseDoc.sha256, storedExpenseDoc.key],
    );

    const reversal = await dbMod.voidExpense(expense.id, {
      actor: "periodic-drill", reason: "synthetic restore reversal",
    });
    if (!reversal.ok) throw new Error("فشل إنشاء قيد إبطال المصروف الاصطناعي.");

    const loginPhotoPng = buildValidStaticPng(64, 64);
    const loginPhotoAsset = await storeLoginPhoto(loginPhotoPng, "image/png");
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('clinic.login_photo_asset', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(loginPhotoAsset)],
    );

    // Source fixture is quiescent here: no concurrent writes run while the
    // backup is captured. Capture an independent source witness before replay.
    const sourceWitness = await captureSyntheticRestoreWitness(sql => pool.query(sql));
    evidence.sourceWitness = sourceWitness;
    const sarPayment = sourceWitness.finance.payments.find(row => row.currency === "SAR" && row.kind === "payment");
    const sarRefund = sourceWitness.finance.payments.find(row => row.currency === "SAR" && row.kind === "refund");
    const expenseReversal = sourceWitness.finance.expenses.find(row => row.is_reversal === true);
    evidence.checks.signedCrossCurrencyFixtureVerified =
      sarPayment?.base_currency === "YER" && sarPayment.native_minor === "20000"
      && sarPayment.base_minor === "132000" && sarRefund?.native_minor === "-5000"
      && sarRefund.base_minor === "-33000" && expenseReversal?.native_minor === "-5000"
      && expenseReversal.base_minor === "-5000";
    if (!evidence.checks.signedCrossCurrencyFixtureVerified) {
      evidence.errors.push("The source fixture did not exercise exact signed FX amounts and expense reversal.");
    }

    // 2) إنشاء نسخة احتياطية حقيقية كاملة والتحقق منها
    const { fullBackupBlocks } = await import("../lib/fullBackup");
    const { runBackupCycle } = await import("../lib/backupEngine");
    const { resolveBackupDirectory, backupStateDir, resolveBackupArchivePath } = await import("../lib/backupVolume");

    const backupResult = await runBackupCycle({
      triggerType: "scheduled",
      volumeRoot,
      documentsDir,
      config: {
        backupEnabled: true,
        scheduleEnabled: true,
        scheduleTime: "03:00",
        scheduleTimeZone: process.env.CLINIC_TIME_ZONE || "Asia/Aden",
        retentionDailyCount: 7,
        retentionWeeklyCount: 4,
        destinations: { railwayVolume: true, googleDrive: false, s3: false },
      },
      blocks: fullBackupBlocks,
      providers: [],
      appCommitSha: process.env.GITHUB_SHA?.slice(0, 12) ?? "synthetic",
      pgVersion: evidence.postgresVersion,
    });

    if (!backupResult.ran || backupResult.backup?.status !== "verified" || !backupResult.backup.archiveSha256) {
      throw new Error(`فشل إنشاء النسخة الاحتياطية الاصطناعية: ${backupResult.backup?.message ?? backupResult.reason ?? "unknown"}`);
    }
    evidence.checks.backupCreatedAndVerified = true;
    evidence.backupId = backupResult.backup.backupId;
    evidence.archiveSha256 = backupResult.backup.archiveSha256;
    evidence.archiveBytes = backupResult.backup.archiveBytes ?? null;

    const backupDir = resolveBackupDirectory(volumeRoot);
    const drillEnv: Record<string, string | undefined> = {
      ...process.env,
      DATABASE_URL: sourceUrl,
      RESTORE_DRILL_DATABASE_URL: targetUrl,
      RESTORE_DRILL_DATABASE_ENVIRONMENT: "test",
      RESTORE_DRILL_DEDICATED_TARGET: "true",
      RESTORE_DRILL_MAX_AGE_DAYS: "7",
    };

    // 3) التحقق من رفض تصادم الإنتاج بنيويًا
    const { restoreDrillAvailability } = await import("../lib/restore/admin");
    const collision = restoreDrillAvailability({
      DATABASE_URL: sourceUrl,
      RESTORE_DRILL_DATABASE_URL: sourceUrl,
      RESTORE_DRILL_DATABASE_ENVIRONMENT: "test",
      RESTORE_DRILL_DEDICATED_TARGET: "true",
    });
    evidence.checks.productionCollisionBlocked = !collision.available && collision.reason === "production-collision";
    if (!evidence.checks.productionCollisionBlocked) {
      evidence.errors.push(`فشل فحص رفض تصادم الإنتاج: ${JSON.stringify(collision)}`);
    }

    // 4) تشغيل اختبار الاستعادة الدوري إلى الهدف المعزول
    const { runPeriodicRestoreDrill } = await import("../lib/restore/periodic-drill");
    const drillRun = await runPeriodicRestoreDrill({
      backupDir,
      actor: "ci-periodic-drill",
      trigger: "scheduled",
      env: drillEnv,
    });

    if (!drillRun.ok || !drillRun.ran) {
      throw new Error(`فشل اختبار الاستعادة الدوري: ${JSON.stringify(drillRun)}`);
    }
    evidence.checks.periodicDrillRestored = true;
    evidence.readyForCutover = drillRun.drill.readyForCutover;
    evidence.cutoverBlocker = drillRun.drill.cutoverBlocker;
    evidence.documentsVerified = drillRun.drill.documentsVerified;
    evidence.tablesCount = drillRun.drill.tablesCount;
    evidence.verificationSummary = drillRun.drill.verificationSummary;

    evidence.checks.cutoverHeld =
      drillRun.drill.readyForCutover === false
      && drillRun.drill.cutoverBlocker === "numbering-freshness-unverified";
    if (!evidence.checks.cutoverHeld) {
      evidence.errors.push("تحذير حرج: لم يبقَ مانع التحويل التلقائي (readyForCutover=false) مفعلًا.");
    }

    const summary = drillRun.drill.verificationSummary;
    evidence.checks.domainCountsMatched =
      summary.patients === 2
      && summary.appointments === 2
      && summary.invoices === 3
      && summary.payments === 4
      && summary.patientDocuments === 1
      && summary.expenseAttachments === 1
      && summary.prescriptions === 1
      && drillRun.drill.documentsVerified === 3;
    if (!evidence.checks.domainCountsMatched) {
      evidence.errors.push(`عدم تطابق أعداد السجلات المستعادة: ${JSON.stringify(summary)}`);
    }

    evidence.checks.currenciesPreserved =
      summary.currenciesSeen.includes("YER")
      && summary.currenciesSeen.includes("SAR")
      && summary.currenciesSeen.includes("USD");
    if (!evidence.checks.currenciesPreserved) {
      evidence.errors.push(`نقص في العملات المستعادة: ${JSON.stringify(summary.currenciesSeen)}`);
    }

    // 5) تحقق مستقل لبصمات SHA-256 للملفات الثلاثة المستعادة في مجلد staging
    const stagingDir = path.join(backupStateDir(backupDir), "restore-drill-current");
    const shaOf = async (rel: string) =>
      createHash("sha256").update(await readFile(path.join(stagingDir, rel))).digest("hex");
    const [restoredPatientSha, restoredExpenseSha, restoredLoginSha] = await Promise.all([
      shaOf(storedPatientDoc.key),
      shaOf(storedExpenseDoc.key),
      shaOf(loginPhotoAsset.key),
    ]);
    evidence.checks.filesSha256Verified =
      restoredPatientSha === storedPatientDoc.sha256
      && restoredExpenseSha === storedExpenseDoc.sha256
      && restoredLoginSha === loginPhotoAsset.sha256;
    if (!evidence.checks.filesSha256Verified) {
      evidence.errors.push("عدم تطابق بصمة SHA-256 لأحد الملفات المستعادة.");
    }

    // 6) Compare exact source/target witnesses before any target-side patient
    // creation can change the restored counts or sequence.
    // The target is the disposable database generated in this command.
    const targetClient = new Client({ connectionString: targetUrl, ssl: false });
    await targetClient.connect();
    let maxBefore = "";
    try {
      const restoredWitness = await captureSyntheticRestoreWitness(sql => targetClient.query(sql));
      evidence.restoredWitness = restoredWitness;
      const comparison = compareSyntheticRestoreWitness(sourceWitness, restoredWitness);
      Object.assign(evidence.checks, comparison);
      for (const [key, matched] of Object.entries(comparison)) {
        if (!matched) evidence.errors.push("Source/target restore witness mismatch: " + key);
      }
      const max = await targetClient.query<{ m: string }>("SELECT MAX(id)::text AS m FROM patients");
      maxBefore = max.rows[0].m;
    } finally {
      await targetClient.end().catch(() => {});
    }
    // Exercise the actual application file allocator on the restored target.
    // Always restore the source process environment/pool after this synthetic
    // write; no real or non-local database is reachable from this fixture.
    const oldSkipSeed = process.env.SKIP_SEED;
    await dbMod.resetPoolForTesting();
    try {
      process.env.DATABASE_URL = targetUrl;
      process.env.SKIP_SEED = "true";
      const nextPatient = await dbMod.createPatient({ ...patientFixture, fullName: "مريض بعد الاستعادة" });
      evidence.checks.sequencesResetVerified = BigInt(nextPatient.id) > BigInt(maxBefore);
      evidence.checks.nextFileNumberVerified = nextPatient.patientNumber === "P-07003";
    } finally {
      await dbMod.resetPoolForTesting();
      process.env.DATABASE_URL = sourceUrl;
      if (oldSkipSeed === undefined) delete process.env.SKIP_SEED;
      else process.env.SKIP_SEED = oldSkipSeed;
    }
    if (!evidence.checks.sequencesResetVerified || !evidence.checks.nextFileNumberVerified) {
      evidence.errors.push("Restored allocator did not preserve the retired patient-file high-water.");
    }

    // 7) تحقق التخطي الآمن (idempotency) عند إعادة التشغيل بدون force
    const secondRun = await runPeriodicRestoreDrill({
      backupDir,
      actor: "ci-periodic-drill",
      trigger: "scheduled",
      env: drillEnv,
    });
    evidence.checks.idempotentSkipVerified =
      secondRun.ok && !secondRun.ran && secondRun.reason === "already-verified-latest";
    if (!evidence.checks.idempotentSkipVerified) {
      evidence.errors.push(`فشل فحص التخطي الآمن: ${JSON.stringify(secondRun)}`);
    }

    // 8) تحقق رفض الأرشيف المعطوب قبل لمس القاعدة الهدف
    const originalArchivePath = resolveBackupArchivePath(backupDir, backupResult.backup.backupId);
    const corruptArchivePath = path.join(workRoot, "corrupted.tar.gz");
    const rawArchive = Buffer.from(await readFile(originalArchivePath));
    rawArchive[Math.max(0, rawArchive.length - 512)] = (rawArchive[Math.max(0, rawArchive.length - 512)] + 1) % 256;
    await writeFile(corruptArchivePath, rawArchive);

    const { stagedRestore } = await import("../lib/restore/staging");
    const corruptResult = await stagedRestore({
      archivePath: corruptArchivePath,
      targetUrl: corruptUrl,
      stagingDir: path.join(workRoot, "corrupt-staging"),
    });
    const corruptClient = new Client({ connectionString: corruptUrl, ssl: false });
    await corruptClient.connect();
    let corruptTables = -1;
    try {
      const { rows: [row] } = await corruptClient.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      corruptTables = row.n;
    } finally {
      await corruptClient.end().catch(() => {});
    }
    evidence.checks.corruptedArchiveRejected = !corruptResult.ok && corruptTables === 0;
    if (!evidence.checks.corruptedArchiveRejected) {
      evidence.errors.push(`فشل فحص رفض الأرشيف المعطوب (ok=${corruptResult.ok}, tables=${corruptTables}).`);
    }

    evidence.ok = Object.values(evidence.checks).every(Boolean) && evidence.errors.length === 0;
  } catch (error) {
    evidence.errors.push(error instanceof Error ? error.message : String(error));
    evidence.ok = false;
  } finally {
    if (resetPoolForTesting) {
      await resetPoolForTesting().catch(() => {});
    }
    const cleanupAdmin = new Client({ connectionString: adminUrl, ssl: false });
    await cleanupAdmin.connect().catch(() => {});
    for (const dbName of [sourceDbName, targetDbName, corruptDbName]) {
      await cleanupAdmin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
    }
    await cleanupAdmin.end().catch(() => {});
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }

  const completedAt = new Date();
  evidence.completedAt = completedAt.toISOString();
  evidence.durationMs = completedAt.getTime() - startedAt.getTime();

  const { jsonPath, mdPath } = await writeReports(reportDir, evidence);
  console.log(formatMarkdownReport(evidence));
  console.log(`JSON: ${jsonPath}`);
  console.log(`Markdown: ${mdPath}`);
  return evidence.ok ? 0 : 2;
}

async function runVolumeMode(reportDir: string): Promise<number> {
  const startedAt = new Date();
  const force = hasFlag("force");
  const volumeRoot = process.env.RAILWAY_VOLUME_MOUNT_PATH?.trim() ?? "";
  if (!volumeRoot || !path.isAbsolute(volumeRoot)) {
    throw new Error("وضع volume يتطلب RAILWAY_VOLUME_MOUNT_PATH كمسار مطلق.");
  }

  const { resolveBackupDirectory } = await import("../lib/backupVolume");
  const { runPeriodicRestoreDrill } = await import("../lib/restore/periodic-drill");
  const backupDir = resolveBackupDirectory(volumeRoot);
  const result = await runPeriodicRestoreDrill({
    backupDir,
    actor: process.env.USER ?? "scheduled-cli-drill",
    trigger: "scheduled",
    force,
    env: process.env,
  });

  const completedAt = new Date();
  const evidence: VolumeDrillEvidence = {
    mode: "volume",
    ok: result.ok,
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
    durationMs: completedAt.getTime() - startedAt.getTime(),
    ran: result.ran,
    reason: result.ok ? (result.ran ? null : result.reason) : result.reason,
    backupId: result.ok ? (result.ran ? result.drill.backupId : result.latestBackupId) : result.latestBackupId,
    archiveSha256: result.ok && result.ran ? result.drill.archiveSha256 : null,
    readyForCutover: false,
    cutoverBlocker: result.ok && result.ran ? result.drill.cutoverBlocker : null,
    documentsVerified: result.ok && result.ran ? result.drill.documentsVerified : null,
    tablesCount: result.ok && result.ran ? result.drill.tablesCount : null,
    verificationSummary: result.ok && result.ran ? result.drill.verificationSummary : null,
    freshness: result.freshness,
    errors: result.ok ? [] : [`فشل الاختبار الدوري: ${result.reason}`],
  };

  const { jsonPath, mdPath } = await writeReports(reportDir, evidence);
  console.log(formatMarkdownReport(evidence));
  console.log(`JSON: ${jsonPath}`);
  console.log(`Markdown: ${mdPath}`);
  return evidence.ok ? 0 : 2;
}

async function main(): Promise<number> {
  const mode = (arg("mode") ?? "synthetic").trim().toLowerCase();
  const reportDir = path.resolve(arg("report-dir") ?? ".restore-drill-reports");
  if (mode === "synthetic") return runSyntheticMode(reportDir);
  if (mode === "volume") return runVolumeMode(reportDir);
  console.error(`وضع غير معروف: ${mode}. استعمل --mode synthetic أو --mode volume.`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`✘ تعذّر اختبار الاستعادة الدوري: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(3);
  },
);
