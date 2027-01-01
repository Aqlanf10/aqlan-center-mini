import path from "node:path";
import { lstat } from "node:fs/promises";
import {
  backupStateDir,
  isValidBackupArchiveId,
  readJsonFile,
  resolveBackupArchivePath,
  resolveBackupDirectory,
} from "./backupVolume";
import { HISTORY_FILE_NAME } from "./backupHistory";
import { SCHEDULE_DAYS_DIR_NAME } from "./backupDayClaim";
import { clinicTodayInZone, isValidTimeZone, scheduleTimeToMinutes } from "./backupSchedule";
import { mergeBackupRunConfig, type BackupRunConfig } from "./backupConfig";
import { readVolumeBackupConfig } from "./backupRuntimeConfig";
import {
  RESTORE_DRILL_STATE_FILE,
  RESTORE_DRILL_HISTORY_FILE,
} from "./restore/admin";
import { resolveRestoreDrillMaxAgeDays } from "./restore/periodic-drill";

export type BackupReadinessStatus = "pass" | "warn" | "fail";
export interface BackupReadinessFinding {
  status: BackupReadinessStatus;
  description: string;
}
export interface BackupReadiness {
  archive: BackupReadinessFinding;
  schedule: BackupReadinessFinding;
  restore: BackupReadinessFinding;
}

const HOUR = 3_600_000;
const SHA256 = /^[0-9a-f]{64}$/;
const BACKUP_FRESH_HOURS = 24;
// Time allowed for a daily attempt to finish; not a new scheduling policy.
const SCHEDULER_GRACE_MINUTES = 120;
type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject : null;
}
function timestamp(value: unknown, now: number): number | null {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isFinite(t) && t <= now && t >= 0 ? t : null;
}
function digest(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}
function finding(status: BackupReadinessStatus, description: string): BackupReadinessFinding {
  return { status, description };
}
function unknownEvidence(): BackupReadiness {
  return {
    archive: finding("warn", "تعذّر قراءة دليل النسخ المحلية — لا يمكن تأكيد توفر نسخة متحققة."),
    schedule: finding("warn", "حالة النسخ المجدول غير معلومة."),
    restore: finding("warn", "حالة اختبار الاستعادة غير معلومة."),
  };
}
interface VerifiedRecord {
  backupId: string;
  archiveSha256: string;
  archiveBytes: number;
  createdAtMs: number;
  documentCount: number;
  triggerType: "manual" | "scheduled";
}
function verifiedRecord(raw: JsonObject, now: number): VerifiedRecord | null {
  const createdAtMs = timestamp(raw.createdAt, now);
  if (
    raw.status !== "verified" || raw.deletedAt ||
    !isValidBackupArchiveId(raw.backupId) || !digest(raw.archiveSha256) ||
    !digest(raw.databaseSha256) || createdAtMs === null ||
    typeof raw.archiveBytes !== "number" || !Number.isSafeInteger(raw.archiveBytes) || raw.archiveBytes <= 0 ||
    typeof raw.documentCount !== "number" || !Number.isSafeInteger(raw.documentCount) || raw.documentCount < 0 ||
    (raw.triggerType !== "manual" && raw.triggerType !== "scheduled")
  ) return null;
  return { backupId: raw.backupId, archiveSha256: raw.archiveSha256, archiveBytes: raw.archiveBytes,
    createdAtMs, documentCount: raw.documentCount, triggerType: raw.triggerType };
}
async function archivePresent(backupDir: string, record: VerifiedRecord): Promise<"present" | "missing" | "unreadable"> {
  try {
    const file = await lstat(resolveBackupArchivePath(backupDir, record.backupId));
    return file.isFile() && file.size === record.archiveBytes ? "present" : "missing";
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "unreadable";
  }
}

function dayBefore(clinicDate: string): string {
  const day = new Date(clinicDate + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** No archive reads, checksum recomputation, writes or scheduling. Only safe aggregate status leaves this module. */
async function scheduledFinding(backupDir: string, config: BackupRunConfig | null,
  records: VerifiedRecord[], now: Date): Promise<BackupReadinessFinding> {
  if (!config) return finding("warn", "تعذّر تأكيد إعدادات النسخ المجدول.");
  if (!config.backupEnabled || !config.scheduleEnabled) {
    return finding("warn", "النسخ المجدول غير مفعّل؛ النسخ اليدوية لا تثبت تشغيل المجدول.");
  }
  const due = scheduleTimeToMinutes(config.scheduleTime);
  if (due === null || !isValidTimeZone(config.scheduleTimeZone)) {
    return finding("warn", "وقت النسخ المجدول أو منطقته الزمنية غير صالح.");
  }
  const clinic = clinicTodayInZone(config.scheduleTimeZone, now);
  // If the run is scheduled close to midnight, yesterday's grace can span into today.
  const previousDuePlusGrace = due + SCHEDULER_GRACE_MINUTES - 1440;
  if (previousDuePlusGrace > 0 && clinic.minutesOfDay < previousDuePlusGrace) {
    return finding("warn", "ما زال موعد النسخ المجدول السابق ضمن فترة الإتمام؛ لا يوجد تأكيد جديد بعد.");
  }
  const expectedDay = clinic.minutesOfDay >= due + SCHEDULER_GRACE_MINUTES
    ? clinic.date : dayBefore(clinic.date);
  const raw = await readJsonFile<unknown>(
    path.join(backupStateDir(backupDir), SCHEDULE_DAYS_DIR_NAME, expectedDay + ".json"),
  );
  if (!raw.ok) return finding("warn", raw.missing
    ? "لا يوجد دليل إتمام نسخة مجدولة للدور المستحق."
    : "تعذّر قراءة دليل إتمام النسخة المجدولة.");
  const claim = object(raw.data);
  const record = records.find(entry => entry.backupId === claim?.backupId && entry.triggerType === "scheduled");
  const recordedAt = timestamp(claim?.recordedAt, now.getTime());
  if (!record || claim?.date !== expectedDay || recordedAt === null || recordedAt < record.createdAtMs
      || clinicTodayInZone(config.scheduleTimeZone, new Date(record.createdAtMs)).date !== expectedDay) {
    return finding("warn", "دليل الدور المجدول لا يطابق نسخة مجدولة متحققة.");
  }
  const present = await archivePresent(backupDir, record);
  return present === "present"
    ? finding("pass", "يوجد سجل إتمام محفوظ للدور المجدول المستحق وأرشيفه موجود بالحجم المسجل.")
    : finding(present === "missing" ? "fail" : "warn", "الأرشيف المسجل للدور المجدول مفقود أو تعذّر تأكيده.");
}

async function restoreFinding(backupDir: string, latest: VerifiedRecord | null, now: number): Promise<BackupReadinessFinding> {
  const [state, history] = await Promise.all([
    readJsonFile<unknown>(path.join(backupStateDir(backupDir), RESTORE_DRILL_STATE_FILE)),
    readJsonFile<unknown>(path.join(backupStateDir(backupDir), RESTORE_DRILL_HISTORY_FILE)),
  ]);
  if ((!state.ok && !state.missing) || (!history.ok && !history.missing)) {
    return finding("warn", "تعذّر قراءة دليل اختبار الاستعادة.");
  }
  const entries: unknown[] = [];
  if (state.ok) entries.push(state.data);
  if (history.ok) {
    const list = Array.isArray(history.data) ? history.data : object(history.data)?.entries;
    if (!Array.isArray(list)) return finding("warn", "سجل اختبار الاستعادة غير قابل للتحقق.");
    entries.push(...list);
  }
  const completed: { result: JsonObject; date: number }[] = [];
  for (const item of entries) {
    const result = object(item);
    if (!result) return finding("warn", "سجل اختبار الاستعادة غير قابل للتحقق.");
    if (result.status === "running") continue;
    const date = timestamp(result.completedAt, now);
    if (date === null || (result.status !== "restored" && result.status !== "failed")) {
      return finding("warn", "سجل اختبار الاستعادة غير قابل للتحقق.");
    }
    completed.push({ result, date });
  }
  completed.sort((a, b) => b.date - a.date);
  if (completed[0]?.result.status === "failed") {
    return finding("fail", "آخر اختبار استعادة مسجل فشل؛ لا يُعَد الأرشيف مستعادًا.");
  }
  if (!latest) return finding("warn", "لا توجد نسخة محلية متحققة يمكن ربطها باختبار استعادة.");
  const match = completed.find(({ result, date }) =>
    result.status === "restored" && (result.targetEnvironment === "staging" || result.targetEnvironment === "test")
    && result.backupId === latest.backupId && result.archiveSha256 === latest.archiveSha256
    && result.documentsVerified === latest.documentCount && typeof result.tablesCount === "number"
    && Number.isSafeInteger(result.tablesCount) && result.tablesCount > 0 && date >= latest.createdAtMs);
  if (match) {
    const maxAgeDays = resolveRestoreDrillMaxAgeDays();
    if (now - match.date >= maxAgeDays * 24 * HOUR) return finding("warn", "توجد تجربة استعادة مطابقة، لكن انقضت دورية التحقق المعتمدة.");
    return finding("pass", "آخر أرشيف محلي متحقق له اختبار استعادة معزول مطابق؛ لا يعني ذلك اعتماد التبديل إلى الإنتاج.");
  }
  return finding("warn", completed.length > 0
    ? "يوجد اختبار سابق، لكن لا يوجد دليل استعادة مطابق لأحدث أرشيف محلي متحقق."
    : "لا يوجد اختبار استعادة مكتمل موثق.");
}

/** Read only the app's persisted evidence. Downloaded device copies/Railway provider snapshots are outside this scope. */
export async function readBackupReadiness(input: {
  volumeRoot: string;
  baseConfig: BackupRunConfig | null;
  now?: Date;
}): Promise<BackupReadiness> {
  const now = input.now ?? new Date();
  if (!path.isAbsolute(input.volumeRoot)) return unknownEvidence();
  try {
    const backupDir = resolveBackupDirectory(input.volumeRoot);
    const read = await readJsonFile<unknown>(path.join(backupStateDir(backupDir), HISTORY_FILE_NAME));
    if (!read.ok && !read.missing) return unknownEvidence();
    const rawRecords = read.ok ? object(read.data)?.records : [];
    if (!Array.isArray(rawRecords)) return unknownEvidence();
    const records: VerifiedRecord[] = [];
    const verifiedIds = new Set<string>();
    let lastFailed: number | null = null;
    for (const raw of rawRecords) {
      const entry = object(raw);
      if (!entry || timestamp(entry.createdAt, now.getTime()) === null) return unknownEvidence();
      if (entry.status === "failed") {
        const date = timestamp(entry.createdAt, now.getTime())!;
        lastFailed = Math.max(lastFailed ?? 0, date);
      } else if (entry.status === "verified" && !entry.deletedAt) {
        const record = verifiedRecord(entry, now.getTime());
        if (!record || verifiedIds.has(record.backupId)) return unknownEvidence();
        verifiedIds.add(record.backupId);
        records.push(record);
      } else if (entry.status !== "deleted" && entry.status !== "verified") return unknownEvidence();
    }
    records.sort((a, b) => b.createdAtMs - a.createdAtMs);
    const latest = records[0] ?? null;
    const newestFile = latest ? await archivePresent(backupDir, latest) : null;
    const usableLatest = newestFile === "present" ? latest : null;
    let archive: BackupReadinessFinding;
    if (!latest) {
      archive = lastFailed === null
        ? finding("warn", "لا توجد نسخة محلية متحققة مسجلة؛ لا يمكن التحقق هنا من نسخ جهاز المالك أو نسخ Railway.")
        : finding("fail", "محاولة النسخ المسجلة فشلت ولا توجد نسخة محلية متحققة مسجلة.");
    } else if (newestFile !== "present") {
      archive = finding(newestFile === "missing" ? "fail" : "warn", "تعذّر تأكيد وجود أحدث أرشيف محلي متحقق بالحجم المسجل.");
    } else {
      const ageHours = Math.floor((now.getTime() - latest.createdAtMs) / HOUR);
      const age = "عمر أحدث نسخة محلية متحققة وقت الإنشاء: " + ageHours + " ساعة.";
      archive = lastFailed !== null && lastFailed >= latest.createdAtMs
        ? finding("fail", age + " وتلتها محاولة فاشلة.")
        : finding(now.getTime() - latest.createdAtMs >= BACKUP_FRESH_HOURS * HOUR ? "warn" : "pass",
          age + " الأرشيف موجود بالحجم المسجل؛ لم يُعَد فحص البصمة الآن.");
    }
    const override = await readVolumeBackupConfig(backupDir);
    const config = input.baseConfig && override.status !== "corrupt"
      ? mergeBackupRunConfig(input.baseConfig, override.status === "present" ? override.patch : {}) : null;
    const [schedule, restore] = await Promise.all([
      scheduledFinding(backupDir, config, records, now),
      restoreFinding(backupDir, usableLatest, now.getTime()),
    ]);
    return { archive, schedule, restore };
  } catch {
    return unknownEvidence();
  }
}
