import { NUMBERING_CUTOVER_BLOCKER } from "./numbering-hold";
import path from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { Client } from "pg";
import { sslForConnection, parseDatabaseHost } from "../db-tls";
import { classifyDbTarget } from "../db-target";
import { readBackupHistory } from "../backupHistory";
import {
  acquireBackupLock,
  atomicWriteJson,
  backupStateDir,
  readJsonFile,
  releaseBackupLock,
  resolveBackupArchivePath,
  verifyBackupArchiveFile,
} from "../backupVolume";
import { stagedRestore } from "./staging";

export const RESTORE_DRILL_STATE_FILE = "restore-drill-state.json";
export const RESTORE_DRILL_HISTORY_FILE = "restore-drill-history.json";
export const RESTORE_DRILL_LOCK_FILE = "restore-drill.lock";
export const MAX_RESTORE_DRILL_HISTORY_ENTRIES = 30;

export type RestoreDrillTriggerType = "manual" | "scheduled";

export type RestoreDrillUnavailableReason =
  | "missing-target"
  | "missing-classification"
  | "unsafe-classification"
  | "target-not-dedicated"
  | "production-collision";

type EnvironmentLike = Record<string, string | undefined>;

export interface RestoreDrillAvailability {
  available: boolean;
  targetEnvironment: "staging" | "test" | null;
  reason: RestoreDrillUnavailableReason | null;
}

export interface RestoreDrillVerificationSummary {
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
}

export interface RestoreDrillState {
  backupId: string;
  requestedAt: string;
  completedAt: string | null;
  requestedBy: string;
  triggerType?: RestoreDrillTriggerType;
  status: "running" | "restored" | "failed";
  targetEnvironment: "staging" | "test";
  archiveSha256: string;
  documentsVerified: number;
  tablesCount: number;
  durationMs: number | null;
  readyForCutover: false;
  cutoverBlocker: typeof NUMBERING_CUTOVER_BLOCKER | null;
  errorCode: string | null;
  verificationSummary?: RestoreDrillVerificationSummary | null;
}

type StoredRestoreDrillState = Omit<RestoreDrillState, "status" | "readyForCutover" | "cutoverBlocker"> & {
  status: RestoreDrillState["status"] | "ready";
};

function normalizeStoredDrillState(raw: StoredRestoreDrillState): RestoreDrillState {
  const status = raw.status === "ready" ? "restored" : raw.status;
  return {
    ...raw,
    triggerType: raw.triggerType === "scheduled" ? "scheduled" : "manual",
    status,
    readyForCutover: false,
    cutoverBlocker: status === "restored" ? NUMBERING_CUTOVER_BLOCKER : null,
    verificationSummary: raw.verificationSummary ?? null,
  };
}

function sameDatabaseTarget(first: string, second: string): boolean {
  const a = parseDatabaseHost(first);
  const b = parseDatabaseHost(second);
  if (!a || !b) return first.trim() === second.trim();
  return a.host === b.host && a.port === b.port && a.database === b.database;
}

/**
 * هدف الاستعادة التجريبية لا يأتي من DATABASE_URL الإنتاجي أبدًا.
 * يلزم URL مستقل + تصنيف staging/test + إعلان أنه هدف مخصص قابل للمسح.
 */
export function restoreDrillAvailability(
  env: EnvironmentLike = process.env,
): RestoreDrillAvailability {
  const targetUrl = env.RESTORE_DRILL_DATABASE_URL?.trim() ?? "";
  if (!targetUrl) return { available: false, targetEnvironment: null, reason: "missing-target" };

  const classification = env.RESTORE_DRILL_DATABASE_ENVIRONMENT?.trim().toLowerCase() ?? "";
  if (!classification) {
    return { available: false, targetEnvironment: null, reason: "missing-classification" };
  }
  if (classification !== "staging" && classification !== "test") {
    return { available: false, targetEnvironment: null, reason: "unsafe-classification" };
  }
  if ((env.RESTORE_DRILL_DEDICATED_TARGET ?? "").trim().toLowerCase() !== "true") {
    return { available: false, targetEnvironment: classification, reason: "target-not-dedicated" };
  }

  const target = classifyDbTarget(targetUrl, { ...process.env, ...env, DATABASE_ENVIRONMENT: classification });
  if (!target.allowsRestoreFull || (target.environment !== "staging" && target.environment !== "test")) {
    return { available: false, targetEnvironment: classification, reason: "unsafe-classification" };
  }

  const productionUrl = env.DATABASE_URL?.trim() ?? "";
  if (productionUrl && sameDatabaseTarget(targetUrl, productionUrl)) {
    return { available: false, targetEnvironment: classification, reason: "production-collision" };
  }

  return { available: true, targetEnvironment: classification, reason: null };
}

export async function readRestoreDrillState(backupDir: string): Promise<RestoreDrillState | null> {
  const read = await readJsonFile<StoredRestoreDrillState>(
    path.join(backupStateDir(backupDir), RESTORE_DRILL_STATE_FILE),
  );
  if (!read.ok || !read.data) return null;
  return normalizeStoredDrillState(read.data);
}

export async function readRestoreDrillHistory(backupDir: string): Promise<RestoreDrillState[]> {
  const read = await readJsonFile<{ entries?: StoredRestoreDrillState[] } | StoredRestoreDrillState[]>(
    path.join(backupStateDir(backupDir), RESTORE_DRILL_HISTORY_FILE),
  );
  if (!read.ok || !read.data) return [];
  const rawList = Array.isArray(read.data)
    ? read.data
    : Array.isArray(read.data.entries)
      ? read.data.entries
      : [];
  return rawList
    .filter((entry): entry is StoredRestoreDrillState => Boolean(entry && typeof entry.backupId === "string"))
    .map(normalizeStoredDrillState)
    .sort((first, second) => {
      const a = first.completedAt ?? first.requestedAt ?? "";
      const b = second.completedAt ?? second.requestedAt ?? "";
      return b.localeCompare(a);
    })
    .slice(0, MAX_RESTORE_DRILL_HISTORY_ENTRIES);
}

async function writeRestoreDrillState(backupDir: string, state: RestoreDrillState): Promise<void> {
  await mkdir(backupStateDir(backupDir), { recursive: true });
  await atomicWriteJson(path.join(backupStateDir(backupDir), RESTORE_DRILL_STATE_FILE), state);
}

async function appendRestoreDrillHistory(backupDir: string, entry: RestoreDrillState): Promise<void> {
  await mkdir(backupStateDir(backupDir), { recursive: true });
  const existing = await readRestoreDrillHistory(backupDir);
  const next = [entry, ...existing].slice(0, MAX_RESTORE_DRILL_HISTORY_ENTRIES);
  await atomicWriteJson(path.join(backupStateDir(backupDir), RESTORE_DRILL_HISTORY_FILE), {
    version: 1,
    entries: next,
  });
}

/**
 * فحص قراءة فقط على القاعدة الهدف المعزولة بعد الاستعادة — يتحقق من حضور السجلات
 * الأساسية وتوزّع العملات بلا أي تجميع عبر العملات أو كتابة على أي قاعدة.
 */
async function collectPostRestoreVerification(
  targetUrl: string,
  migrationsApplied: number,
): Promise<RestoreDrillVerificationSummary> {
  const client = new Client({ connectionString: targetUrl, ssl: sslForConnection(targetUrl) });
  await client.connect();
  try {
    const { rows: [counts] } = await client.query<{
      patients: number;
      appointments: number;
      invoices: number;
      payments: number;
      patient_documents: number;
      expense_attachments: number;
      prescriptions: number;
      audit_log: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM patients) AS patients,
         (SELECT COUNT(*)::int FROM appointments) AS appointments,
         (SELECT COUNT(*)::int FROM invoices) AS invoices,
         (SELECT COUNT(*)::int FROM payments) AS payments,
         (SELECT COUNT(*)::int FROM patient_documents) AS patient_documents,
         (SELECT COUNT(*)::int FROM expense_attachments) AS expense_attachments,
         (SELECT COUNT(*)::int FROM prescriptions) AS prescriptions,
         (SELECT COUNT(*)::int FROM audit_log) AS audit_log`,
    );
    const currencyRows = await client.query<{ currency: string }>(
      `SELECT DISTINCT currency FROM (
         SELECT currency FROM payments WHERE currency IS NOT NULL
         UNION
         SELECT base_currency AS currency FROM invoices WHERE base_currency IS NOT NULL
       ) c ORDER BY currency`,
    );
    return {
      patients: counts?.patients ?? 0,
      appointments: counts?.appointments ?? 0,
      invoices: counts?.invoices ?? 0,
      payments: counts?.payments ?? 0,
      patientDocuments: counts?.patient_documents ?? 0,
      expenseAttachments: counts?.expense_attachments ?? 0,
      prescriptions: counts?.prescriptions ?? 0,
      auditLog: counts?.audit_log ?? 0,
      currenciesSeen: currencyRows.rows.map((row) => row.currency),
      migrationsApplied,
    };
  } finally {
    await client.end().catch(() => {});
  }
}

/** الهدف مخصص صراحةً للـdrill؛ يمسح قبل كل تشغيل كي تبقى التجربة قابلة للتكرار. */
async function resetDedicatedTarget(targetUrl: string): Promise<void> {
  const client = new Client({ connectionString: targetUrl, ssl: sslForConnection(targetUrl) });
  try {
    await client.connect();
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
  } finally {
    await client.end().catch(() => {});
  }
}

export type AdminRestoreDrillResult =
  | {
      ok: true;
      readyForCutover: false;
      cutoverBlocker: typeof NUMBERING_CUTOVER_BLOCKER;
      backupId: string;
      archiveSha256: string;
      documentsVerified: number;
      tablesCount: number;
      durationMs: number;
      targetEnvironment: "staging" | "test";
      triggerType: RestoreDrillTriggerType;
      verificationSummary: RestoreDrillVerificationSummary;
    }
  | {
      ok: false;
      reason:
        | RestoreDrillUnavailableReason
        | "backup-not-found"
        | "archive-integrity-mismatch"
        | "drill-in-progress"
        | "restore-failed";
    };

/**
 * استعادة تجريبية حقيقية إلى هدف staging/test مخصص. لا يوجد في هذا المسار
 * أي كتابة إلى DATABASE_URL الإنتاجي، ولا cutover آلي.
 */
export async function runAdminRestoreDrill(input: {
  backupDir: string;
  backupId: string;
  actor: string;
  triggerType?: RestoreDrillTriggerType;
  env?: EnvironmentLike;
}): Promise<AdminRestoreDrillResult> {
  const env = input.env ?? process.env;
  const triggerType: RestoreDrillTriggerType = input.triggerType === "scheduled" ? "scheduled" : "manual";
  const availability = restoreDrillAvailability(env);
  if (!availability.available || !availability.targetEnvironment) {
    return { ok: false, reason: availability.reason ?? "unsafe-classification" };
  }

  const records = await readBackupHistory(input.backupDir);
  const record = records.find(
    (candidate) =>
      candidate.backupId === input.backupId
      && candidate.status === "verified"
      && !candidate.deletedAt,
  );
  if (!record) return { ok: false, reason: "backup-not-found" };

  let archivePath: string;
  try {
    archivePath = resolveBackupArchivePath(input.backupDir, input.backupId);
  } catch {
    return { ok: false, reason: "backup-not-found" };
  }

  const stateDirectory = backupStateDir(input.backupDir);
  await mkdir(stateDirectory, { recursive: true });
  const lock = await acquireBackupLock(stateDirectory, RESTORE_DRILL_LOCK_FILE);
  if (lock === "in-progress") {
    return { ok: false, reason: "drill-in-progress" };
  }

  try {
    const stagingDir = path.join(stateDirectory, "restore-drill-current");
    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true });

    const startedAt = new Date();
    const baseState: RestoreDrillState = {
      backupId: input.backupId,
      requestedAt: startedAt.toISOString(),
      completedAt: null,
      requestedBy: input.actor.slice(0, 120),
      triggerType,
      status: "running",
      targetEnvironment: availability.targetEnvironment,
      archiveSha256: record.archiveSha256,
      documentsVerified: 0,
      tablesCount: 0,
      durationMs: null,
      readyForCutover: false,
      cutoverBlocker: null,
      errorCode: null,
      verificationSummary: null,
    };

    let verified;
    try {
      verified = await verifyBackupArchiveFile(archivePath, stagingDir);
    } catch {
      const failedState: RestoreDrillState = {
        ...baseState,
        completedAt: new Date().toISOString(),
        status: "failed",
        durationMs: Date.now() - startedAt.getTime(),
        errorCode: "archive-integrity-mismatch",
      };
      await writeRestoreDrillState(input.backupDir, failedState).catch(() => {});
      await appendRestoreDrillHistory(input.backupDir, failedState).catch(() => {});
      return { ok: false, reason: "archive-integrity-mismatch" };
    }
    if (
      verified.sha256 !== record.archiveSha256
      || verified.bytes !== record.archiveBytes
      || verified.databaseSha256 !== record.databaseSha256
      || verified.documents !== record.documentCount
    ) {
      const failedState: RestoreDrillState = {
        ...baseState,
        completedAt: new Date().toISOString(),
        status: "failed",
        durationMs: Date.now() - startedAt.getTime(),
        errorCode: "archive-integrity-mismatch",
      };
      await writeRestoreDrillState(input.backupDir, failedState).catch(() => {});
      await appendRestoreDrillHistory(input.backupDir, failedState).catch(() => {});
      return { ok: false, reason: "archive-integrity-mismatch" };
    }

    await writeRestoreDrillState(input.backupDir, baseState);

    try {
      const targetUrl = env.RESTORE_DRILL_DATABASE_URL!.trim();
      await resetDedicatedTarget(targetUrl);
      const result = await stagedRestore({
        archivePath,
        targetUrl,
        stagingDir,
        allowNonEmptyTarget: false,
      });

      if (!result.ok) {
        const durationMs = Date.now() - startedAt.getTime();
        const failedState: RestoreDrillState = {
          ...baseState,
          completedAt: new Date().toISOString(),
          status: "failed",
          documentsVerified: result.documentsVerified,
          tablesCount: result.verification.tablesCount,
          durationMs,
          errorCode: "restore-failed",
        };
        await writeRestoreDrillState(input.backupDir, failedState);
        await appendRestoreDrillHistory(input.backupDir, failedState);
        return { ok: false, reason: "restore-failed" };
      }

      const verificationSummary = await collectPostRestoreVerification(
        targetUrl,
        result.migrationsApplied.length,
      );
      const durationMs = Date.now() - startedAt.getTime();
      const restoredState: RestoreDrillState = {
        ...baseState,
        completedAt: new Date().toISOString(),
        status: "restored",
        documentsVerified: result.documentsVerified,
        tablesCount: result.verification.tablesCount,
        durationMs,
        readyForCutover: false,
        cutoverBlocker: NUMBERING_CUTOVER_BLOCKER,
        verificationSummary,
      };
      await writeRestoreDrillState(input.backupDir, restoredState);
      await appendRestoreDrillHistory(input.backupDir, restoredState);
      return {
        ok: true,
        readyForCutover: false,
        cutoverBlocker: NUMBERING_CUTOVER_BLOCKER,
        backupId: input.backupId,
        archiveSha256: record.archiveSha256,
        documentsVerified: result.documentsVerified,
        tablesCount: result.verification.tablesCount,
        durationMs,
        targetEnvironment: availability.targetEnvironment,
        triggerType,
        verificationSummary,
      };
    } catch {
      const durationMs = Date.now() - startedAt.getTime();
      const failedState: RestoreDrillState = {
        ...baseState,
        completedAt: new Date().toISOString(),
        status: "failed",
        durationMs,
        errorCode: "restore-failed",
      };
      await writeRestoreDrillState(input.backupDir, failedState).catch(() => {});
      await appendRestoreDrillHistory(input.backupDir, failedState).catch(() => {});
      return { ok: false, reason: "restore-failed" };
    }
  } finally {
    await releaseBackupLock(lock);
  }
}
