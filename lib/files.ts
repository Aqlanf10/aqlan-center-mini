import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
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
    return { sha256, key, sizeBytes: existing.size, deduplicated: true };
  } catch {
    // غير موجود — يُكتب.
  }

  await mkdir(/*turbopackIgnore: true*/ dirname(path), { recursive: true });
  await writeFile(/*turbopackIgnore: true*/ path, bytes);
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


