import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isSafeKey, storageKey } from "./storage";

/**
 * القرص — سائقُ التخزين الوحيد اليوم.
 *
 * الواجهة هنا صغيرة عمدًا (`put` و`read` و`ready`) كي يكون الانتقال إلى تخزينٍ
 * كائنيّ (S3 أو R2) **تبديلَ سائقٍ لا إعادةَ كتابة**: لا شيء خارج هذا الملف يعرف
 * أن الملفّات على قرص.
 *
 * ### الفقد الصامت — وهو الخطر الحقيقي هنا
 *
 * حاويةُ النشر مؤقّتة: ما يُكتب على قرصها يزول عند أول إعادة نشر. فلو رُفعت أشعةٌ
 * إلى قرصٍ مؤقّت لبدا كل شيء ناجحًا — ثم تختفي أشعة المرضى في أول تحديث، ولا أحد
 * يعرف متى ولا لماذا.
 *
 * فالبرنامج **يرفض الرفع** ما لم يُضبط `DOCUMENTS_DIR` صراحةً على مجلّدٍ دائم
 * (قرصٌ ملحق بالخدمة). ورفضٌ بصوتٍ عالٍ خيرٌ من فقدٍ صامت: الأول يُصلَح في دقيقة،
 * والثاني يُكتشف بعد شهور حين تُطلب الأشعة ولا تُوجد.
 */

/**
 * رسالةُ التهيئة تقول **الخطوات** لا الشرط.
 *
 * «اضبط DOCUMENTS_DIR» جملةٌ تفترض أن قارئها يعرف أين يضبطه وبأيّ قيمة — وقارئها
 * طبيبٌ أمام مريض. فتُكتب الخطوات كما تُنقر على الشاشة، فيحلّها بنفسه في دقيقة بدل
 * أن ينتظر من يشرحها له.
 */
export const STORAGE_SETUP = [
  "تخزين الأشعة غير مهيَّأ بعد، ولذلك يُرفض الرفع — وبلا قرصٍ دائم تضيع الصور عند أول تحديث للبرنامج.",
  "الحلّ في لوحة Railway، خطوتان:",
  "١) في خدمة البرنامج ← Volumes ← أضف قرصًا واجعل مساره /data",
  "٢) في Variables ← أضف: DOCUMENTS_DIR = /data/documents",
  "ستُعيد الخدمة تشغيل نفسها، ثم يعمل الرفع.",
].join("\n");

export interface StorageStatus {
  ready: boolean;
  directory: string | null;
  message: string;
}

function configuredDirectory(): string | null {
  const raw = process.env.DOCUMENTS_DIR?.trim();
  return raw ? resolve(raw) : null;
}

export async function storageStatus(): Promise<StorageStatus> {
  const directory = configuredDirectory();
  if (!directory) {
    return {
      ready: false,
      directory: null,
      message: STORAGE_SETUP,
    };
  }
  try {
    await mkdir(/*turbopackIgnore: true*/ directory, { recursive: true });
    // كتابةٌ فعلية: مجلّدٌ موجود لا يعني مجلّدًا قابلًا للكتابة — والقرص المُلحق
    // قد يُركَّب للقراءة فقط بخطأٍ في الإعداد، فيفشل أول رفعٍ لا هذا الفحص.
    const probe = join(/*turbopackIgnore: true*/ directory, ".write-probe");
    await writeFile(/*turbopackIgnore: true*/ probe, "ok");
    return { ready: true, directory, message: "جاهز" };
  } catch {
    return {
      ready: false,
      directory,
      message: "مجلّد التخزين غير قابل للكتابة. تحقّق من القرص الملحق وصلاحياته.",
    };
  }
}

export interface StoredFile {
  sha256: string;
  key: string;
  sizeBytes: number;
  /** صحيحٌ إن كان الملف مخزَّنًا من قبل — نفس المحتوى يُخزَّن مرة. */
  deduplicated: boolean;
}

export async function putFile(bytes: Buffer, extension: string): Promise<StoredFile> {
  const status = await storageStatus();
  if (!status.ready || !status.directory) throw new Error(status.message);

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const key = storageKey(sha256, extension);
  const path = join(/*turbopackIgnore: true*/ status.directory, key);

  try {
    const existing = await stat(/*turbopackIgnore: true*/ path);
    if (existing.isFile() && existing.size === bytes.length) {
      return { sha256, key, sizeBytes: existing.size, deduplicated: true };
    }
  } catch {
    // غير موجود — يُكتب ذرّيًا.
  }

  await mkdir(/*turbopackIgnore: true*/ dirname(path), { recursive: true });
  const tempPath = `${path}.put-${randomUUID()}`;
  try {
    await writeFile(/*turbopackIgnore: true*/ tempPath, bytes, { flag: "wx" });
    await rename(/*turbopackIgnore: true*/ tempPath, /*turbopackIgnore: true*/ path);
  } catch (error) {
    await rm(/*turbopackIgnore: true*/ tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return { sha256, key, sizeBytes: bytes.length, deduplicated: false };
}

export async function readFileByKey(key: string): Promise<Buffer | null> {
  if (!isSafeKey(key)) return null;
  const status = await storageStatus();
  if (!status.directory) return null;
  try {
    return await readFile(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ status.directory, key));
  } catch {
    return null;
  }
}

/**
 * (إعادة الضبط) حذف ملفٍّ بمفتاحه — بعد مسح كل سجلٍّ يشير إليه. مفتاحٌ غير آمن أو
 * ملفٌ غائب لا يُعدّ خطأً: الغاية ألّا يبقى، لا أن يكون موجودًا.
 */
export async function removeFileByKey(key: string): Promise<boolean> {
  if (!isSafeKey(key)) return false;
  const directory = configuredDirectory();
  if (!directory) return false;
  try {
    await rm(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ directory, key), { force: true });
    return true;
  } catch {
    return false;
  }
}

export interface FileKeyStat {
  readonly exists: boolean;
  readonly sizeBytes: number;
}

/** فحص وجود وحجم الملف الفعلي على القرص بمفتاحه الآمن داخل DOCUMENTS_DIR فقط. */
export async function statFileByKey(key: string): Promise<FileKeyStat> {
  if (!isSafeKey(key)) return { exists: false, sizeBytes: 0 };
  const directory = configuredDirectory();
  if (!directory) return { exists: false, sizeBytes: 0 };
  try {
    const info = await stat(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ directory, key));
    if (!info.isFile()) return { exists: false, sizeBytes: 0 };
    return { exists: true, sizeBytes: Number(info.size) };
  } catch {
    return { exists: false, sizeBytes: 0 };
  }
}

export interface StagedFileRemoval {
  readonly key: string;
  readonly originalPath: string;
  readonly stagedPath: string;
  readonly sizeBytes: number;
  readonly directory: string;
}

export type StageRemoveFileResult =
  | { readonly status: "staged"; readonly staged: StagedFileRemoval }
  | { readonly status: "missing" };

/**
 * المرحلة الأولى من الحذف النهائي الآمن (2-Phase):
 * تُثبّت صلاحية الكتابة والحذف داخل `DOCUMENTS_DIR` عبر نقل ذرّي داخل نفس النظام
 * (`rename`) قبل اعتماد معاملة قاعدة البيانات. إن تعذّر النقل (قرص للقراءة فقط أو عطل I/O)
 * يُرمى الخطأ فتُتراجع معاملة قاعدة البيانات دون ترك أي مرجع مكسور.
 */
export async function stageRemoveFileByKey(key: string): Promise<StageRemoveFileResult> {
  if (!isSafeKey(key)) {
    throw new Error("invalid_storage_key");
  }
  const directory = configuredDirectory();
  if (!directory) {
    throw new Error("storage_not_configured");
  }
  const originalPath = join(/*turbopackIgnore: true*/ directory, key);
  let sizeBytes = 0;
  try {
    const info = await stat(/*turbopackIgnore: true*/ originalPath);
    if (!info.isFile()) return { status: "missing" };
    sizeBytes = Number(info.size);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return { status: "missing" };
    throw error;
  }

  const stagedPath = `${originalPath}.purging-${randomUUID()}`;
  await rename(/*turbopackIgnore: true*/ originalPath, /*turbopackIgnore: true*/ stagedPath);
  return {
    status: "staged",
    staged: {
      key,
      originalPath,
      stagedPath,
      sizeBytes,
      directory,
    },
  };
}

/** التراجع الذرّي عن المرحلة الأولى إذا فشلت معاملة قاعدة البيانات قبل COMMIT. */
export async function rollbackStagedRemoval(staged: StagedFileRemoval): Promise<void> {
  try {
    await rename(/*turbopackIgnore: true*/ staged.stagedPath, /*turbopackIgnore: true*/ staged.originalPath);
  } catch {
    // Best effort: if already rolled back or moved, do not mask original DB error.
  }
}

/**
 * المرحلة الثانية بعد نجاح COMMIT في قاعدة البيانات:
 * إزالة الملف المُرحَّل نهائيًا وتنظيف المجلدات الفرعية الفارغة فقط (دون لمس DOCUMENTS_DIR).
 */
export async function commitStagedRemoval(staged: StagedFileRemoval): Promise<void> {
  await rm(/*turbopackIgnore: true*/ staged.stagedPath, { force: true });
  const level2 = dirname(staged.originalPath);
  const level1 = dirname(level2);
  if (level2 !== staged.directory && level2.startsWith(staged.directory)) {
    await rmdir(/*turbopackIgnore: true*/ level2).catch(() => {});
  }
  if (level1 !== staged.directory && level1.startsWith(staged.directory)) {
    await rmdir(/*turbopackIgnore: true*/ level1).catch(() => {});
  }
}

const BACKUP_LEASE_DIR_NAME = ".backup-leases";
export const DEFAULT_BACKUP_LEASE_TTL_MS = 5 * 60 * 1000;
let activeInProcessBackupLeases = 0;

export class BackupLeaseError extends Error {
  readonly code: "backup_lease_create_failed" | "backup_lease_renew_failed";

  constructor(
    code: "backup_lease_create_failed" | "backup_lease_renew_failed",
    message: string,
  ) {
    super(message);
    this.name = "BackupLeaseError";
    this.code = code;
  }
}

export interface AcquireBackupLeaseOptions {
  readonly label?: string;
  readonly documentsDir?: string | null;
  readonly ttlMs?: number;
  readonly renewIntervalMs?: number;
  readonly requireDurableLease?: boolean;
}

export interface BackupStorageLease {
  readonly leaseId: string;
  readonly leasePath: string | null;
  readonly directory: string | null;
  readonly ttlMs: number;
  readonly renewCount: () => number;
  readonly renew: () => Promise<void>;
  readonly assertHealthy: () => void;
  readonly isReleased: () => boolean;
}

export interface BackupLeaseStatus {
  readonly active: boolean;
  readonly activeCount: number;
  readonly unverifiable: boolean;
  readonly error?: string;
}

async function writeLeaseAtomically(
  leaseDir: string,
  leasePath: string,
  payload: {
    leaseId: string;
    pid: number;
    label: string;
    startedAt: string;
    renewedAt: string;
    renewCount: number;
    ttlMs: number;
    expiresAt: number;
  },
): Promise<void> {
  await mkdir(/*turbopackIgnore: true*/ leaseDir, { recursive: true });
  const tempPath = `${leasePath}.tmp-${randomUUID()}`;
  try {
    await writeFile(/*turbopackIgnore: true*/ tempPath, JSON.stringify(payload), { flag: "wx" });
    await rename(/*turbopackIgnore: true*/ tempPath, /*turbopackIgnore: true*/ leasePath);
  } catch (error) {
    await rm(/*turbopackIgnore: true*/ tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * حجز عقد قراءة مشترك قابل للتجديد تلقائيًا على وحدة التخزين طوال فترة النسخ الاحتياطي الكامل
 * (من قبل لقطة SQL وحتى نهاية كتابة `manifest.json`).
 *
 * الضمانات:
 * 1. يعمل عبر العمليات على نفس القرص الدائم (`.backup-leases`) + عدّاد داخل العملية،
 *    دون إرسال أي استعلام SQL إضافي إلى اتصال النسخ المقفل READ ONLY.
 * 2. يُجدّد العقد ذرّيًا (temp + rename) بنبض دوري طوال عمر النسخ الطويل، ويُجدّد أيضًا
 *    عند معالجة الملفات، فلا تنتهي صلاحيته أبدًا أثناء نسخة طويلة جارية.
 * 3. Fail-Closed: إذا كان مجلد المستندات مضبوطًا وتعذّر إنشاء ملف العقد أو تجديده
 *    يرفض المتابعة بخطأ صريح (`BackupLeaseError`) بدل السكوت وتعريض الأرشيف للنقص.
 */
export async function acquireBackupStorageLease(
  labelOrOptions: string | AcquireBackupLeaseOptions = "full-backup",
): Promise<BackupStorageLease> {
  const opts: AcquireBackupLeaseOptions =
    typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions;
  const label = opts.label?.trim() || "full-backup";
  const ttlMs = Math.max(100, Math.floor(opts.ttlMs ?? DEFAULT_BACKUP_LEASE_TTL_MS));
  const renewIntervalMs = Math.max(
    40,
    Math.floor(opts.renewIntervalMs ?? Math.max(40, Math.floor(ttlMs / 3))),
  );
  const explicitDir = opts.documentsDir?.trim() ? resolve(opts.documentsDir.trim()) : null;
  const directory = explicitDir ?? configuredDirectory();
  const requireDurable = opts.requireDurableLease !== false;

  const leaseId = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const startedAt = new Date().toISOString();
  let released = false;
  let renewals = 0;
  let lastError: Error | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlightRenew: Promise<void> | null = null;

  let leaseDir: string | null = null;
  let leasePath: string | null = null;

  if (directory) {
    leaseDir = join(/*turbopackIgnore: true*/ directory, BACKUP_LEASE_DIR_NAME);
    leasePath = join(/*turbopackIgnore: true*/ leaseDir, `${leaseId}.lease.json`);
    const now = Date.now();
    try {
      await writeLeaseAtomically(leaseDir, leasePath, {
        leaseId,
        pid: process.pid,
        label,
        startedAt,
        renewedAt: startedAt,
        renewCount: 0,
        ttlMs,
        expiresAt: now + ttlMs,
      });
    } catch (error) {
      if (requireDurable) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new BackupLeaseError(
          "backup_lease_create_failed",
          `تعذّر إنشاء عقد حماية النسخة الاحتياطية على وحدة التخزين؛ تم إيقاف النسخ احترازيًا: ${detail}`,
        );
      }
      leasePath = null;
    }
  }

  activeInProcessBackupLeases += 1;

  const doRenew = async (): Promise<void> => {
    if (released) return;
    if (lastError) {
      throw new BackupLeaseError(
        "backup_lease_renew_failed",
        `فشل تجديد عقد حماية النسخة الاحتياطية: ${lastError.message}`,
      );
    }
    if (!leaseDir || !leasePath) return;
    const now = Date.now();
    const nextCount = renewals + 1;
    try {
      await writeLeaseAtomically(leaseDir, leasePath, {
        leaseId,
        pid: process.pid,
        label,
        startedAt,
        renewedAt: new Date(now).toISOString(),
        renewCount: nextCount,
        ttlMs,
        expiresAt: now + ttlMs,
      });
      if (!released) {
        renewals = nextCount;
      }
    } catch (error) {
      const wrapped = new BackupLeaseError(
        "backup_lease_renew_failed",
        `تعذّر تجديد عقد حماية النسخة الاحتياطية على القرص: ${error instanceof Error ? error.message : String(error)}`,
      );
      lastError = wrapped;
      throw wrapped;
    }
  };

  const renew = (): Promise<void> => {
    if (released) return Promise.resolve();
    if (inFlightRenew) return inFlightRenew;
    inFlightRenew = doRenew().finally(() => {
      inFlightRenew = null;
    });
    return inFlightRenew;
  };

  if (leasePath) {
    timer = setInterval(() => {
      if (released) return;
      void renew().catch(() => {
        // Error captured in `lastError` and surfaced fail-closed via `assertHealthy()` / `renew()`.
      });
    }, renewIntervalMs);
    timer.unref?.();
  }

  const lease: BackupStorageLease & {
    readonly _markReleased: () => Promise<void>;
  } = {
    leaseId,
    leasePath,
    directory,
    ttlMs,
    renewCount: () => renewals,
    renew,
    assertHealthy: () => {
      if (lastError) {
        throw lastError;
      }
    },
    isReleased: () => released,
    _markReleased: async () => {
      if (released) return;
      released = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      activeInProcessBackupLeases = Math.max(0, activeInProcessBackupLeases - 1);
      if (inFlightRenew) {
        await inFlightRenew.catch(() => {});
      }
      if (leasePath) {
        await rm(/*turbopackIgnore: true*/ leasePath, { force: true }).catch(() => {});
      }
    },
  };

  return lease;
}

export async function releaseBackupStorageLease(
  lease: BackupStorageLease | null | undefined,
): Promise<void> {
  if (!lease) return;
  const internal = lease as BackupStorageLease & { _markReleased?: () => Promise<void> };
  if (typeof internal._markReleased === "function") {
    await internal._markReleased();
    return;
  }
  activeInProcessBackupLeases = Math.max(0, activeInProcessBackupLeases - 1);
  if (lease.leasePath) {
    await rm(/*turbopackIgnore: true*/ lease.leasePath, { force: true }).catch(() => {});
  }
}

/**
 * فحص وجود نسخة احتياطية كاملة قيد التنفيذ (داخل العملية أو عبر عملية أخرى تشارك DOCUMENTS_DIR).
 *
 * - افتراضيًا بلا أي آثار جانبية على القرص (`cleanupExpired: false`) لتكون قراءة `GET` نقية تمامًا.
 * - Fail-Closed: أي خطأ غير `ENOENT` عند قراءة `.backup-leases` أو أحد ملفات العقد يعيد
 *   `{ active: true, unverifiable: true }` لرفض الحذف النهائي احترازيًا حتى يتعافى التخزين.
 */
export async function hasActiveBackupStorageLease(
  nowMs = Date.now(),
  options?: { readonly cleanupExpired?: boolean; readonly documentsDir?: string | null },
): Promise<BackupLeaseStatus> {
  let count = activeInProcessBackupLeases;
  let unverifiable = false;
  let firstError: string | undefined;
  const cleanupExpired = options?.cleanupExpired === true;
  const explicitDir = options?.documentsDir?.trim() ? resolve(options.documentsDir.trim()) : null;
  const directory = explicitDir ?? configuredDirectory();

  if (directory) {
    const leaseDir = join(/*turbopackIgnore: true*/ directory, BACKUP_LEASE_DIR_NAME);
    try {
      const entries = await readdir(/*turbopackIgnore: true*/ leaseDir);
      let diskCount = 0;
      for (const name of entries) {
        if (!name.endsWith(".lease.json")) continue;
        const fullPath = join(/*turbopackIgnore: true*/ leaseDir, name);
        try {
          const raw = await readFile(/*turbopackIgnore: true*/ fullPath, "utf8");
          const parsed = JSON.parse(raw) as { expiresAt?: unknown };
          const expiresAt =
            typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)
              ? parsed.expiresAt
              : Number.NaN;
          if (!Number.isFinite(expiresAt)) {
            const info = await stat(/*turbopackIgnore: true*/ fullPath).catch(() => null);
            if (!info || nowMs - info.mtimeMs < DEFAULT_BACKUP_LEASE_TTL_MS) {
              diskCount += 1;
              unverifiable = true;
              firstError ??= "invalid_lease_payload";
            }
          } else if (expiresAt > nowMs) {
            diskCount += 1;
          } else if (cleanupExpired) {
            // عقد منتهي من عملية متوقفة — لا يُنظَّف إلا في مسارات الكتابة المخوّلة فقط.
            await rm(/*turbopackIgnore: true*/ fullPath, { force: true }).catch(() => {});
          }
        } catch (readError) {
          const readCode = (readError as NodeJS.ErrnoException | null)?.code;
          if (readCode === "ENOENT") {
            // العقد أُزيل للتو مع انتهاء النسخة الاحتياطية.
            continue;
          }
          // فشل القراءة/التحليل: نفحص stat، وإن تعذّر ذلك أيضًا نُغلق احترازيًا (fail-closed).
          try {
            const info = await stat(/*turbopackIgnore: true*/ fullPath);
            if (nowMs - info.mtimeMs < DEFAULT_BACKUP_LEASE_TTL_MS) {
              diskCount += 1;
              unverifiable = true;
              firstError ??= readCode ?? "lease_read_failed";
            }
          } catch (statError) {
            const statCode = (statError as NodeJS.ErrnoException | null)?.code;
            if (statCode !== "ENOENT") {
              diskCount += 1;
              unverifiable = true;
              firstError ??= statCode ?? readCode ?? "lease_unreadable";
            }
          }
        }
      }
      count = Math.max(count, diskCount);
    } catch (dirError) {
      const code = (dirError as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") {
        // Fail-Closed: تعذّر قراءة مجلد العقود (مثل EACCES أو EIO أو ENOTDIR) -> لا نسمح بالحذف النهائي!
        unverifiable = true;
        firstError = code ?? (dirError instanceof Error ? dirError.message : "lease_dir_unreadable");
        count = Math.max(count, 1);
      }
    }
  }
  return {
    active: count > 0 || unverifiable,
    activeCount: count,
    unverifiable,
    ...(firstError ? { error: firstError } : {}),
  };
}

/**
 * فحص قابلية الحذف والكتابة في المجلد الأب الفعلي للملف دون تحريك الملف الأصلي أو المساس به.
 * يُستخدم قبل اعتماد حذف الصف في قاعدة البيانات بحيث تبقى النسخ الاحتياطية والملف سليمين إذا كان القرص للقراءة فقط.
 */
export async function probeStorageDeleteCapability(
  key: string,
): Promise<{ readonly exists: boolean; readonly sizeBytes: number }> {
  if (!isSafeKey(key)) {
    throw new Error("invalid_storage_key");
  }
  const directory = configuredDirectory();
  if (!directory) {
    throw new Error("storage_not_configured");
  }
  const fullPath = join(/*turbopackIgnore: true*/ directory, key);
  let sizeBytes = 0;
  try {
    const info = await stat(/*turbopackIgnore: true*/ fullPath);
    if (!info.isFile()) return { exists: false, sizeBytes: 0 };
    sizeBytes = Number(info.size);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return { exists: false, sizeBytes: 0 };
    throw error;
  }

  const probePath = join(/*turbopackIgnore: true*/ dirname(fullPath), `.purge-probe-${randomUUID()}`);
  await writeFile(/*turbopackIgnore: true*/ probePath, "ok", { flag: "wx" });
  await rm(/*turbopackIgnore: true*/ probePath, { force: false });
  return { exists: true, sizeBytes };
}

export interface StrictUnlinkResult {
  readonly removed: true;
  readonly alreadyMissing: boolean;
  readonly sizeBytes: number;
}

/**
 * حذف فيزيائي صارم لملف داخل DOCUMENTS_DIR مع التحقق الفعلي بعد الإزالة من غيابه (`ENOENT`).
 * لا يُعيد نجاحًا إلا بعد ثبوت اختفاء الملف فعليًا من القرص.
 */
export async function unlinkFileByKeyStrict(key: string): Promise<StrictUnlinkResult> {
  if (!isSafeKey(key)) {
    throw new Error("invalid_storage_key");
  }
  const directory = configuredDirectory();
  if (!directory) {
    throw new Error("storage_not_configured");
  }
  const fullPath = join(/*turbopackIgnore: true*/ directory, key);
  let sizeBytes = 0;
  let alreadyMissing = false;
  try {
    const info = await stat(/*turbopackIgnore: true*/ fullPath);
    if (!info.isFile()) {
      throw new Error("storage_target_not_file");
    }
    sizeBytes = Number(info.size);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      alreadyMissing = true;
    } else {
      throw error;
    }
  }

  if (!alreadyMissing) {
    await rm(/*turbopackIgnore: true*/ fullPath, { force: false });
    // تحقق صارم بعد الإزالة: يجب أن يعيد stat الخطأ ENOENT.
    const stillThere = await stat(/*turbopackIgnore: true*/ fullPath)
      .then(() => true)
      .catch((error: NodeJS.ErrnoException) => {
        if (error?.code === "ENOENT") return false;
        throw error;
      });
    if (stillThere) {
      throw new Error("storage_file_still_present_after_unlink");
    }
  }

  const level2 = dirname(fullPath);
  const level1 = dirname(level2);
  if (level2 !== directory && level2.startsWith(directory)) {
    await rmdir(/*turbopackIgnore: true*/ level2).catch(() => {});
  }
  if (level1 !== directory && level1.startsWith(directory)) {
    await rmdir(/*turbopackIgnore: true*/ level1).catch(() => {});
  }

  return { removed: true, alreadyMissing, sizeBytes };
}



