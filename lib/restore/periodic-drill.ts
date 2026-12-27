import { readBackupHistory, type BackupHistoryRecord } from "../backupHistory";
import {
  readRestoreDrillHistory,
  readRestoreDrillState,
  restoreDrillAvailability,
  runAdminRestoreDrill,
  type AdminRestoreDrillResult,
  type RestoreDrillState,
  type RestoreDrillTriggerType,
  type RestoreDrillUnavailableReason,
} from "./admin";

export const DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS = 7;
export const MIN_RESTORE_DRILL_MAX_AGE_DAYS = 1;
export const MAX_RESTORE_DRILL_MAX_AGE_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

type EnvironmentLike = Record<string, string | undefined>;

export type RestoreDrillFreshnessStatus =
  | "fresh"
  | "due"
  | "overdue"
  | "failed"
  | "never-tested"
  | "no-verified-backup";

export type RestoreDrillFreshnessReason =
  | "fresh"
  | "cadence-elapsed"
  | "overdue"
  | "last-drill-failed"
  | "never-tested"
  | "no-verified-backup";

export interface RestoreDrillFreshness {
  status: RestoreDrillFreshnessStatus;
  reason: RestoreDrillFreshnessReason;
  maxAgeDays: number;
  needsDrill: boolean;
  lastSuccessAt: string | null;
  lastSuccessBackupId: string | null;
  ageHours: number | null;
  daysSinceLastSuccess: number | null;
  nextDueAt: string | null;
  latestVerifiedBackupId: string | null;
  latestVerifiedBackupTested: boolean;
}

export function resolveRestoreDrillMaxAgeDays(env: EnvironmentLike = process.env): number {
  const raw = env.RESTORE_DRILL_MAX_AGE_DAYS?.trim();
  if (!raw) return DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS;
  return Math.min(MAX_RESTORE_DRILL_MAX_AGE_DAYS, Math.max(MIN_RESTORE_DRILL_MAX_AGE_DAYS, parsed));
}

function drillTimestampMs(entry: RestoreDrillState | null | undefined): number {
  if (!entry) return Number.NaN;
  const raw = entry.completedAt ?? entry.requestedAt;
  if (!raw) return Number.NaN;
  return Date.parse(raw);
}

/**
 * تقييم حداثة اختبارات الاستعادة الدورية بدالةٍ نقية قابلة للاختبار الزمني.
 *
 * - لا يعامل النسخة الأحدث غير المختبرة كـ«إنذار يومي» ما دامت الدورية المعتمدة (افتراضيًا 7 أيام)
 *   لم تنقضِ بعد، لكنه يصرّح بوضوح عبر `latestVerifiedBackupTested` إن كانت أحدث نسخة قد اختُبرت.
 * - فشل آخر محاولة أو غياب أي اختبار ناجح أو انقضاء الدورية ⇒ `needsDrill: true`.
 */
export function evaluateRestoreDrillFreshness(input: {
  latestVerifiedBackup: Pick<BackupHistoryRecord, "backupId" | "archiveSha256" | "createdAt"> | null;
  lastDrill: RestoreDrillState | null;
  history?: readonly RestoreDrillState[];
  maxAgeDays?: number;
  now?: Date;
}): RestoreDrillFreshness {
  const nowMs = (input.now ?? new Date()).getTime();
  const maxAgeDays = Math.min(
    MAX_RESTORE_DRILL_MAX_AGE_DAYS,
    Math.max(MIN_RESTORE_DRILL_MAX_AGE_DAYS, Math.trunc(input.maxAgeDays ?? DEFAULT_RESTORE_DRILL_MAX_AGE_DAYS)),
  );
  const latest = input.latestVerifiedBackup;

  const combined: RestoreDrillState[] = [];
  if (input.lastDrill) combined.push(input.lastDrill);
  if (input.history) {
    for (const item of input.history) {
      const duplicate = combined.some(
        (existing) =>
          existing.backupId === item.backupId
          && existing.requestedAt === item.requestedAt
          && existing.status === item.status,
      );
      if (!duplicate) combined.push(item);
    }
  }
  combined.sort((first, second) => {
    const a = drillTimestampMs(first);
    const b = drillTimestampMs(second);
    return (Number.isFinite(b) ? b : 0) - (Number.isFinite(a) ? a : 0);
  });

  const lastSuccess = combined.find((entry) => entry.status === "restored") ?? null;
  const lastCompleted = combined.find((entry) => entry.status === "restored" || entry.status === "failed") ?? null;
  const lastSuccessMs = drillTimestampMs(lastSuccess);
  const lastSuccessAt = lastSuccess ? (lastSuccess.completedAt ?? lastSuccess.requestedAt) : null;
  const ageMs = Number.isFinite(lastSuccessMs) ? Math.max(0, nowMs - lastSuccessMs) : null;
  const ageHours = ageMs === null ? null : Math.round((ageMs / (60 * 60 * 1000)) * 10) / 10;
  const daysSinceLastSuccess = ageMs === null ? null : Math.round((ageMs / DAY_MS) * 10) / 10;
  const nextDueAt = Number.isFinite(lastSuccessMs)
    ? new Date(lastSuccessMs + maxAgeDays * DAY_MS).toISOString()
    : null;

  const latestVerifiedBackupTested = Boolean(
    latest
    && combined.some(
      (entry) =>
        entry.status === "restored"
        && entry.backupId === latest.backupId
        && entry.archiveSha256 === latest.archiveSha256,
    ),
  );

  if (!latest) {
    return {
      status: "no-verified-backup",
      reason: "no-verified-backup",
      maxAgeDays,
      needsDrill: false,
      lastSuccessAt,
      lastSuccessBackupId: lastSuccess?.backupId ?? null,
      ageHours,
      daysSinceLastSuccess,
      nextDueAt,
      latestVerifiedBackupId: null,
      latestVerifiedBackupTested: false,
    };
  }

  if (lastCompleted?.status === "failed") {
    const failedMs = drillTimestampMs(lastCompleted);
    if (!Number.isFinite(lastSuccessMs) || (Number.isFinite(failedMs) && failedMs >= lastSuccessMs)) {
      return {
        status: "failed",
        reason: "last-drill-failed",
        maxAgeDays,
        needsDrill: true,
        lastSuccessAt,
        lastSuccessBackupId: lastSuccess?.backupId ?? null,
        ageHours,
        daysSinceLastSuccess,
        nextDueAt,
        latestVerifiedBackupId: latest.backupId,
        latestVerifiedBackupTested,
      };
    }
  }

  if (!lastSuccess || ageMs === null) {
    return {
      status: "never-tested",
      reason: "never-tested",
      maxAgeDays,
      needsDrill: true,
      lastSuccessAt: null,
      lastSuccessBackupId: null,
      ageHours: null,
      daysSinceLastSuccess: null,
      nextDueAt: null,
      latestVerifiedBackupId: latest.backupId,
      latestVerifiedBackupTested: false,
    };
  }

  if (ageMs >= maxAgeDays * 2 * DAY_MS) {
    return {
      status: "overdue",
      reason: "overdue",
      maxAgeDays,
      needsDrill: true,
      lastSuccessAt,
      lastSuccessBackupId: lastSuccess.backupId,
      ageHours,
      daysSinceLastSuccess,
      nextDueAt,
      latestVerifiedBackupId: latest.backupId,
      latestVerifiedBackupTested,
    };
  }

  if (ageMs >= maxAgeDays * DAY_MS) {
    return {
      status: "due",
      reason: "cadence-elapsed",
      maxAgeDays,
      needsDrill: true,
      lastSuccessAt,
      lastSuccessBackupId: lastSuccess.backupId,
      ageHours,
      daysSinceLastSuccess,
      nextDueAt,
      latestVerifiedBackupId: latest.backupId,
      latestVerifiedBackupTested,
    };
  }

  return {
    status: "fresh",
    reason: "fresh",
    maxAgeDays,
    needsDrill: false,
    lastSuccessAt,
    lastSuccessBackupId: lastSuccess.backupId,
    ageHours,
    daysSinceLastSuccess,
    nextDueAt,
    latestVerifiedBackupId: latest.backupId,
    latestVerifiedBackupTested,
  };
}

export type PeriodicRestoreDrillSkipReason =
  | "no-verified-backup"
  | "already-verified-latest"
  | "fresh-within-cadence";

export type PeriodicRestoreDrillResult =
  | {
      ok: true;
      ran: false;
      reason: PeriodicRestoreDrillSkipReason;
      latestBackupId: string | null;
      freshness: RestoreDrillFreshness;
    }
  | {
      ok: true;
      ran: true;
      drill: Extract<AdminRestoreDrillResult, { ok: true }>;
      freshness: RestoreDrillFreshness;
    }
  | {
      ok: false;
      ran: boolean;
      reason:
        | RestoreDrillUnavailableReason
        | "backup-not-found"
        | "archive-integrity-mismatch"
        | "drill-in-progress"
        | "restore-failed";
      latestBackupId: string | null;
      freshness: RestoreDrillFreshness | null;
    };

/**
 * تشغيل دوري أو عند الطلب لاختبار استعادة أحدث نسخة Verified على هدف معزول.
 *
 * - يفشل مغلقًا إذا كان الهدف الإنتاجي نفسه أو غير مخصص.
 * - يتخطى التشغيل بسلام (idempotent) إذا كانت أحدث نسخة مختبرةً وضمن الدورية المعتمدة
 *   ما لم يُمرّر `force: true`.
 * - لا يكتب إلى Production ولا يفعّل cutover آليًّا أبدًا.
 */
export async function runPeriodicRestoreDrill(input: {
  backupDir: string;
  actor: string;
  trigger?: RestoreDrillTriggerType;
  force?: boolean;
  maxAgeDays?: number;
  now?: Date;
  env?: EnvironmentLike;
}): Promise<PeriodicRestoreDrillResult> {
  const env = input.env ?? process.env;
  const trigger: RestoreDrillTriggerType = input.trigger === "manual" ? "manual" : "scheduled";
  const maxAgeDays = input.maxAgeDays ?? resolveRestoreDrillMaxAgeDays(env);
  const now = input.now ?? new Date();

  const availability = restoreDrillAvailability(env);
  if (!availability.available || !availability.targetEnvironment) {
    return {
      ok: false,
      ran: false,
      reason: availability.reason ?? "unsafe-classification",
      latestBackupId: null,
      freshness: null,
    };
  }

  const backupHistory = await readBackupHistory(input.backupDir);
  const latestVerified = backupHistory
    .filter((record) => record.status === "verified" && !record.deletedAt)
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0] ?? null;

  const [lastDrill, drillHistory] = await Promise.all([
    readRestoreDrillState(input.backupDir),
    readRestoreDrillHistory(input.backupDir),
  ]);

  const freshness = evaluateRestoreDrillFreshness({
    latestVerifiedBackup: latestVerified,
    lastDrill,
    history: drillHistory,
    maxAgeDays,
    now,
  });

  if (!latestVerified) {
    return {
      ok: true,
      ran: false,
      reason: "no-verified-backup",
      latestBackupId: null,
      freshness,
    };
  }

  if (!input.force && !freshness.needsDrill) {
    return {
      ok: true,
      ran: false,
      reason: freshness.latestVerifiedBackupTested ? "already-verified-latest" : "fresh-within-cadence",
      latestBackupId: latestVerified.backupId,
      freshness,
    };
  }

  const drillResult = await runAdminRestoreDrill({
    backupDir: input.backupDir,
    backupId: latestVerified.backupId,
    actor: input.actor,
    triggerType: trigger,
    env,
  });

  const [updatedLastDrill, updatedHistory] = await Promise.all([
    readRestoreDrillState(input.backupDir),
    readRestoreDrillHistory(input.backupDir),
  ]);
  const updatedFreshness = evaluateRestoreDrillFreshness({
    latestVerifiedBackup: latestVerified,
    lastDrill: updatedLastDrill,
    history: updatedHistory,
    maxAgeDays,
    now: new Date(),
  });

  if (!drillResult.ok) {
    return {
      ok: false,
      ran: drillResult.reason !== "drill-in-progress" && drillResult.reason !== "backup-not-found",
      reason: drillResult.reason,
      latestBackupId: latestVerified.backupId,
      freshness: updatedFreshness,
    };
  }

  return {
    ok: true,
    ran: true,
    drill: drillResult,
    freshness: updatedFreshness,
  };
}
