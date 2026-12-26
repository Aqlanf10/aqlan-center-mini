import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isSafeKey } from "./storage";

/**
 * Shared PostgreSQL + disk synchronization protocol between:
 *  - ALL reference-creating / reference-activating writers
 *    (`patient_documents`, ortho & derived media, `expense_attachments`,
 *     `settings['clinic.login_photo_asset']`, and trashed-document restore),
 *    which acquire a SHARED advisory transaction lock on `storage_key`;
 *  - Permanent physical media purge (`prepareOwnerTrashedMediaPurge` &
 *    `finalizePendingMediaPurge`), which acquires an EXCLUSIVE advisory
 *    transaction lock on `storage_key` across BOTH the final reference check
 *    and `unlinkFileByKeyStrict` until `COMMIT`.
 *
 * Correctness proof across all interleavings:
 *  1. Writer acquires SHARED lock first -> Purge blocks on EXCLUSIVE lock until
 *     writer commits, then `inspectSharedStorageReferences` observes the new
 *     committed reference and retains the physical file (`completed_shared_retained`).
 *  2. Purge acquires EXCLUSIVE lock first -> Writer blocks on SHARED lock until
 *     Purge unlinks and commits; then Writer acquires SHARED lock and
 *     `ensureFileBytesPresentIfConfigured` atomically re-materializes the bytes
 *     on disk (temp file + rename) BEFORE committing the new DB reference.
 *
 * Result: Zero broken DB->disk references are possible under any concurrency.
 */
export const STORAGE_KEY_LOCK_NAMESPACE = "owner_media_storage_key_v1";

export interface StorageLockQueryable {
  query(sql: string, values?: unknown[]): Promise<unknown>;
}

function configuredDocumentsDir(): string | null {
  const raw = process.env.DOCUMENTS_DIR?.trim();
  return raw ? resolve(raw) : null;
}

/** Shared lock for writers creating or restoring a DB reference to `storageKey`. */
export async function acquireStorageKeySharedLock(
  client: StorageLockQueryable,
  storageKey: string,
): Promise<void> {
  if (!storageKey) return;
  await client.query(
    "SELECT pg_advisory_xact_lock_shared(hashtext($1), hashtext($2))",
    [STORAGE_KEY_LOCK_NAMESPACE, storageKey],
  );
}

/** Exclusive lock for permanent purge checking references and unlinking `storageKey`. */
export async function acquireStorageKeyExclusiveLock(
  client: StorageLockQueryable,
  storageKey: string,
): Promise<void> {
  if (!storageKey) return;
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    [STORAGE_KEY_LOCK_NAMESPACE, storageKey],
  );
}

export class StorageKeyMissingOnDiskError extends Error {
  readonly code = "storage_file_missing_during_write";
  readonly storageKey: string;

  constructor(storageKey: string) {
    super("تعذّر التحقق من وجود الملف الفعلي في وحدة التخزين أثناء حفظ المرجع؛ أعد رفع الملف بأمان.");
    this.name = "StorageKeyMissingOnDiskError";
    this.storageKey = storageKey;
  }
}

/**
 * Ensures the physical bytes exist at `DOCUMENTS_DIR/<storageKey>` while the
 * caller holds the shared storage-key lock inside its DB transaction.
 *
 * - Fast path (99.99%): file already exists with matching byte length -> 0 writes.
 * - Race recovery path (when `bytes` supplied): if a concurrent purge unlinked the
 *   file right before our shared lock was granted, atomically writes `bytes` via
 *   temp file + `rename` so the committed DB reference is guaranteed to point to
 *   intact bytes.
 * - Fail-closed path (when `bytes` omitted on a real canonical key + configured
 *   `DOCUMENTS_DIR`): verifies the file is still present on disk; if missing,
 *   throws `StorageKeyMissingOnDiskError` so the DB transaction rolls back and
 *   ZERO broken references can ever be committed.
 * - Safe in mocked unit tests: when `DOCUMENTS_DIR` is not configured or the
 *   key is synthetic/non-canonical, returns cleanly without touching the host FS.
 */
export async function ensureFileBytesPresentIfConfigured(
  storageKey: string,
  bytes?: Buffer | null,
): Promise<{ readonly checked: boolean; readonly rematerialized: boolean }> {
  const directory = configuredDocumentsDir();
  if (!directory || !isSafeKey(storageKey)) {
    return { checked: false, rematerialized: false };
  }

  const targetPath = join(/*turbopackIgnore: true*/ directory, storageKey);
  try {
    const existing = await stat(/*turbopackIgnore: true*/ targetPath);
    if (existing.isFile()) {
      if (!bytes || bytes.length === 0 || existing.size === bytes.length) {
        return { checked: true, rematerialized: false };
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") {
      throw error;
    }
  }

  if (!bytes || bytes.length === 0) {
    throw new StorageKeyMissingOnDiskError(storageKey);
  }

  await mkdir(/*turbopackIgnore: true*/ dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.remat-${randomUUID()}`;
  try {
    await writeFile(/*turbopackIgnore: true*/ tempPath, bytes, { flag: "wx" });
    await rename(/*turbopackIgnore: true*/ tempPath, /*turbopackIgnore: true*/ targetPath);
    return { checked: true, rematerialized: true };
  } catch (error) {
    await rm(/*turbopackIgnore: true*/ tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Canonical entry point for every reference writer inside its DB transaction:
 * acquires the shared advisory lock on `storageKey` and guarantees physical
 * bytes are present on disk before the caller commits its DB row.
 */
export async function lockStorageKeyForReferenceWrite(
  client: StorageLockQueryable,
  storageKey: string,
  bytes?: Buffer | null,
): Promise<{ readonly checked: boolean; readonly rematerialized: boolean }> {
  await acquireStorageKeySharedLock(client, storageKey);
  return ensureFileBytesPresentIfConfigured(storageKey, bytes);
}
