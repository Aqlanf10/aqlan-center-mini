import { protectInventoryHistoryForReset } from "../inventory-domain/reset-protection";
import { withTransaction } from "../transactions";
import { AGREEMENT_HISTORY_TABLES, COLLECTION_ATTEMPT_HISTORY_TABLES, PARITY_IMMUTABLE_HISTORY_TABLES, PURCHASE_RESET_FENCE, ProtectedAgreementHistoryError, ProtectedCollectionAttemptHistoryError, ProtectedParityHistoryError, ProtectedPurchaseHistoryError, RESET_SEQUENCES, RESET_WIPE_TABLES } from "../clinic-reset";
import { currentAuditSource } from "../audit-source";
import { describeAudit, sanitizeDetails } from "../audit";
import { ensureSchema, getPool, type DbClient } from "../db";

// ─── إعادة الضبط: مسح البيانات التجريبية ─────────────────────────────────────

/** كم في كل جدول مما سيُمسح — لشاشة التأكيد. */
export async function clinicResetPreview(): Promise<Record<string, number>> {
  await ensureSchema();
  const counts: Record<string, number> = {};
  for (const table of RESET_WIPE_TABLES) {
    const { rows } = await getPool().query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${table}`);
    counts[table] = Number(rows[0].n);
  }
  return counts;
}

/**
 * يمسح البيانات التجريبية في معاملةٍ واحدة — كلها أو لا شيء.
 *
 * - TRUNCATE **بلا CASCADE**: إن أشار جدولٌ باقٍ إلى جدولٍ ممسوح رفضت القاعدة المسح
 *   كله — فلا يتسلّل المسح إلى الإعداد عبر مفتاحٍ أجنبي نُسي.
 * - الترقيم يعود إلى ١ (RESTART IDENTITY والتسلسلات الأربعة).
 * - يأخذ قفل استيراد المرضى حصريًّا: لا إنشاء مريض ولا استيراد أثناءه.
 * - سطر التدقيق يُكتب في المعاملة نفسها: لا مسح بلا شاهد.
 *
 * ويُرجع مفاتيح ملفات الأشعة والمرفقات الممسوحة لتُحذف من القرص بعد نجاح المعاملة
 * — لا قبلها، فمعاملةٌ تراجعت لا تترك سجلاتٍ بلا ملفاتها.
 */
/** خطوة النسخة داخل التجميد: تُعطى اتصالًا للقراءة، وتُرجع المعرّف أو سبب الفشل. */
export type ResetBackupStep<F> = (client: DbClient) => Promise<
  { ok: true; backupId: string | null } | { ok: false; failure: F }
>;

class ResetBackupFailed<F> extends Error {
  constructor(readonly failure: F) { super("reset backup failed"); }
}

/**
 * إعادة الضبط: **تجميد ← نسخة ← مسح** في معاملةٍ واحدة.
 *
 * التجميد قفل EXCLUSIVE على كل جدولٍ يُمسح: القراءة تمضي (فالنسخة تقرأ)، والكتابة
 * تنتظر. فما تراه النسخة هو بالضبط ما يُمسح — لا دفعةٌ تُسجَّل بين النسخة والمسح
 * فتضيع من الاثنين. وإن فشلت النسخة تراجعت المعاملة كلها ولم يُمسح شيء، وانفكّ التجميد.
 *
 * النسخة تعمل على اتصالٍ ثانٍ محجوزٍ **قبل** التجميد — فلا تنتظر اتصالًا يحبسه
 * كاتبٌ ينتظر التجميد نفسه.
 */
export async function resetClinicData<F>(
  input: { actor: string; actorRole: string | null },
  backup: ResetBackupStep<F>,
): Promise<
  | { ok: true; counts: Record<string, number>; storageKeys: string[]; backupId: string | null }
  | { ok: false; failure: F }
> {
  await ensureSchema();
  const source = await currentAuditSource();
  const backupClient = await getPool().connect();
  try {
    return await withTransaction(getPool(), async (client) => {
      // النسخة قد تطول (ملفات + رفع خارجي): لا يقتل الخادمُ معاملةً تنتظرها،
      // ولا ينتظر التجميدُ طويلًا معاملةً عالقة — يفشل برسالة ويُعاد.
      await client.query(`SET LOCAL idle_in_transaction_session_timeout = '30min'`);
      await client.query(`SET LOCAL statement_timeout = '5min'`);
      await client.query(`SET LOCAL lock_timeout = '20s'`);
      // Same fence is acquired shared by purchases before user/key/table locks.
      // EXCLUSIVE permits the separate backup connection to read; ACCESS
      // EXCLUSIVE here would deadlock while awaiting that backup.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [PURCHASE_RESET_FENCE]);
      await client.query("LOCK TABLE inventory_purchase_receipts IN EXCLUSIVE MODE");
      const { rows: [purchaseHistory] } = await client.query<{ exists: boolean }>("SELECT EXISTS (SELECT 1 FROM inventory_purchase_receipts) AS exists");
      if (purchaseHistory.exists) throw new ProtectedPurchaseHistoryError();
      // Agreement amendment history (0066) is protected the same way; EXCLUSIVE blocks new rows.
      await client.query(`LOCK TABLE ${AGREEMENT_HISTORY_TABLES.join(", ")} IN EXCLUSIVE MODE`);
      const { rows: [agreementHistory] } = await client.query<{ exists: boolean }>(
        `SELECT ${AGREEMENT_HISTORY_TABLES.map((table) => `EXISTS (SELECT 1 FROM ${table})`).join(" OR ")} AS exists`);
      if (agreementHistory.exists) throw new ProtectedAgreementHistoryError();
      // Retired collection keys (0068) are permanent proof; EXCLUSIVE blocks a concurrent retirement.
      await client.query(`LOCK TABLE ${COLLECTION_ATTEMPT_HISTORY_TABLES.join(", ")} IN EXCLUSIVE MODE`);
      const { rows: [attemptHistory] } = await client.query<{ exists: boolean }>(
        `SELECT ${COLLECTION_ATTEMPT_HISTORY_TABLES.map((table) => `EXISTS (SELECT 1 FROM ${table})`).join(" OR ")} AS exists`);
      if (attemptHistory.exists) throw new ProtectedCollectionAttemptHistoryError();
      await client.query(`LOCK TABLE ${PARITY_IMMUTABLE_HISTORY_TABLES.join(", ")} IN EXCLUSIVE MODE`);
      const { rows: [parityHistory] } = await client.query<{ exists: boolean }>(
        `SELECT ${PARITY_IMMUTABLE_HISTORY_TABLES.map((table) => `EXISTS (SELECT 1 FROM ${table})`).join(" OR ")} AS exists`);
      if (parityHistory.exists) throw new ProtectedParityHistoryError();
      const emptyInventoryTables = await protectInventoryHistoryForReset(client);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('patient_import'))`);
      await client.query(`LOCK TABLE ${RESET_WIPE_TABLES.join(", ")} IN EXCLUSIVE MODE`);

      const backed = await backup(backupClient);
      if (!backed.ok) throw new ResetBackupFailed(backed.failure);

      const counts: Record<string, number> = {};
      for (const table of RESET_WIPE_TABLES) {
        const { rows } = await client.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${table}`);
        counts[table] = Number(rows[0].n);
      }
      const { rows: files } = await client.query<{ storage_key: string }>(
        `SELECT storage_key FROM patient_documents UNION SELECT storage_key FROM expense_attachments`,
      );
      // The receipt table is KEEP, never an unconditional wipe target. It is
      // provably empty under the held lock; including it satisfies the movement
      // FK. The table trigger rechecks emptiness under TRUNCATE's stronger lock.
      const extraEmptyTruncate = emptyInventoryTables.length ? `, ${emptyInventoryTables.join(", ")}` : "";
      await client.query(`TRUNCATE TABLE ${RESET_WIPE_TABLES.join(", ")}, inventory_purchase_receipts, ${AGREEMENT_HISTORY_TABLES.join(", ")}, ${COLLECTION_ATTEMPT_HISTORY_TABLES.join(", ")}, ${PARITY_IMMUTABLE_HISTORY_TABLES.join(", ")}${extraEmptyTruncate} RESTART IDENTITY`);
      for (const sequence of RESET_SEQUENCES) {
        await client.query(`ALTER SEQUENCE ${sequence} RESTART WITH 1`);
      }
      await client.query(`UPDATE hr_leave_balances SET used_days = 0, pending_days = 0`);
      await client.query(
        `INSERT INTO audit_log (action, entity, entity_id, summary, details, actor, actor_role, source_ip, user_agent)
         VALUES ('system.reset', 'system', NULL, $1, $2::jsonb, $3, $4::text, $5::text, $6::text)`,
        [
          describeAudit("system.reset", `${counts.patients ?? 0} مريضًا`),
          JSON.stringify(sanitizeDetails({ ...counts, نسخة_قبل_المسح: backed.backupId })),
          input.actor, input.actorRole, source.ip, source.userAgent,
        ],
      );
      return { ok: true as const, counts, storageKeys: files.map((row) => row.storage_key), backupId: backed.backupId };
    });
  } catch (error) {
    if (error instanceof ResetBackupFailed) return { ok: false, failure: error.failure as F };
    throw error;
  } finally {
    backupClient.release();
  }
}



