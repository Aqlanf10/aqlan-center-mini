import { describeAudit } from "./audit";
import type { DbClient, DbPool } from "./db";
import { withTransaction } from "./transactions";

export class StaffAuditUnavailable extends Error {}

const pending = `FROM staff_revocation_evidence e
  WHERE NOT EXISTS (SELECT 1 FROM staff_revocation_receipts r WHERE r.evidence_id=e.id)`;

// Advisory lock separate from doctor_revocation_evidence so parallel catches stay deadlock-free.
async function serialize(client: DbClient, id: number) {
  await client.query("SELECT pg_advisory_xact_lock(1480040, $1::integer)", [id]);
}

class OfflineSink extends Error {}
async function auditInsert<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if ((error as { code?: string })?.code === "PDA01") throw new OfflineSink();
    throw error;
  }
}

async function requireEvidenceStorage(client: DbClient) {
  await client.query("LOCK TABLE staff_revocation_evidence, staff_revocation_receipts IN ROW EXCLUSIVE MODE NOWAIT");
  const { rows } = await client.query<{ ready: boolean }>(`
    SELECT current_setting('fsync') = 'on'
       AND current_setting('session_replication_role') = 'origin'
       AND count(*) = 2 AS ready
    FROM (VALUES ('staff_revocation_evidence'::regclass, 'staff_revocation_evidence_immutable'),
                 ('staff_revocation_receipts'::regclass, 'staff_revocation_receipts_immutable')) AS expected(rel, guard)
    JOIN pg_catalog.pg_class c ON c.oid = expected.rel AND c.relpersistence = 'p' AND c.relkind = 'r'
    JOIN pg_catalog.pg_trigger t ON t.tgrelid = c.oid AND t.tgname = expected.guard
      AND t.tgfoid = 'staff_revocation_append_only()'::regprocedure
      AND t.tgenabled IN ('O','A') AND t.tgtype = 58 AND t.tgqual IS NULL`);
  if (rows[0]?.ready !== true) throw new StaffAuditUnavailable();
  await client.query("SET LOCAL synchronous_commit = on");
}

async function hasEvidenceTable(client: DbClient): Promise<boolean> {
  const { rows } = await client.query<{ ready: boolean }>(
    "SELECT to_regclass('staff_revocation_evidence') IS NOT NULL AS ready",
  );
  return rows[0]?.ready === true;
}

async function drainLocked(client: DbClient, id: number, skipIfAbsent = false) {
  if (skipIfAbsent && !(await hasEvidenceTable(client))) return 0;
  const { rows } = await client.query<{
    id: string; target_role: string; actor_id: number; actor_role: string; revoked: string[]; reason: string; occurred: string;
  }>(`SELECT e.id, e.target_role, e.actor_id, e.actor_role, e.revoked, e.reason, e.occurred_at::text AS occurred
      ${pending} AND e.target_id=$1 ORDER BY e.id`, [id]);
  if (rows.length) await requireEvidenceStorage(client);
  for (const row of rows) {
    const isFinanceKeySet =
      row.target_role === "reception" ||
      ((row.target_role === "cashier" || row.target_role === "accountant") &&
        row.revoked.every((k) =>
          ["operateShift", "collectPayments", "createExpenses", "viewPatientLedger", "viewReports", "viewSuppliers", "viewCommissions", "viewReconciliation"].includes(k),
        ));
    const action = row.revoked.length === 1 && row.revoked[0] === "canDownloadFullBackup"
      ? "user.full-backup-permission.update" : isFinanceKeySet ? "user.finance-permissions.update" : "user.role-permissions.update";
    const changes = Object.fromEntries(row.revoked.map((key) => [key, false]));
    const inserted = await auditInsert(() => client.query<{ id: string }>(
      `INSERT INTO audit_log(action,entity,entity_id,summary,details,actor,actor_role,created_at)
       VALUES ($1,'user',$2,$3,$4::jsonb,$5,$6,clock_timestamp()) RETURNING id`,
      [
        action,
        String(id),
        describeAudit(action, "سحب عاجل موثّق أُدرج بعد عودة التدقيق"),
        JSON.stringify({ evidenceId: row.id, targetRole: row.target_role, changes, reason: row.reason, occurredAt: row.occurred }),
        `user:${row.actor_id}`,
        row.actor_role,
      ],
    ));
    if (inserted.rows.length !== 1) throw new StaffAuditUnavailable();
    const receipt = await client.query(
      "INSERT INTO staff_revocation_receipts(evidence_id,audit_id) VALUES ($1,$2) RETURNING evidence_id",
      [row.id, inserted.rows[0].id],
    );
    if (receipt.rows.length !== 1) throw new StaffAuditUnavailable();
  }
  return rows.length;
}

export interface StaffEmergencyProof {
  readonly targetRole: "reception" | "cashier" | "accountant" | "doctor" | "assistant" | "admin";
  readonly actorId: number;
  readonly role: string;
  readonly keys: readonly string[];
  readonly reason: string;
}

const lockAudit = "LOCK TABLE audit_log IN ROW EXCLUSIVE MODE NOWAIT";

/**
 * يسجّل تعديل صلاحيات الموظف داخل نفس المعاملة، وإذا تعذّر الوصول لجدول التدقيق
 * (55P03 / 42P01 / PDA01):
 * - يمنع أي منح بالكامل (fails closed -> StaffAuditUnavailable -> 503).
 * - يسمح بالسحب العاجل المحض فقط عند وجود إثبات دائم محمي بمشغّلات append-only.
 */
export async function auditStaffPermissionWrite(
  client: DbClient,
  id: number,
  insert: () => Promise<void>,
  emergency?: () => Promise<StaffEmergencyProof | null>,
): Promise<"recorded" | "pending"> {
  await serialize(client, id);
  await client.query("SAVEPOINT staff_audit");
  let locking = true;
  try {
    await client.query(lockAudit);
    locking = false;
    await drainLocked(client, id, true);
    await auditInsert(insert);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (!(locking && (code === "55P03" || code === "42P01")) && !(error instanceof OfflineSink)) throw error;
    await client.query("ROLLBACK TO SAVEPOINT staff_audit");
    const proof = await emergency?.();
    if (!proof || !proof.keys.length) throw new StaffAuditUnavailable();
    await requireEvidenceStorage(client);
    const evidence = await client.query(
      `INSERT INTO staff_revocation_evidence(target_id, target_role, actor_id, actor_role, revoked, reason)
       VALUES ($1,$2,$3,$4,$5::text[],$6) RETURNING id`,
      [id, proof.targetRole, proof.actorId, proof.role, proof.keys, proof.reason],
    );
    if (evidence.rows.length !== 1) throw new StaffAuditUnavailable();
    await client.query("RELEASE SAVEPOINT staff_audit");
    return "pending";
  }
  await client.query("RELEASE SAVEPOINT staff_audit");
  return "recorded";
}

export async function deliverStaffRevocations(pool: DbPool, id: number) {
  return withTransaction(pool, async (client) => {
    await serialize(client, id);
    await client.query(lockAudit);
    return drainLocked(client, id);
  });
}

export async function recoverStaffAudits(pool: DbPool) {
  const accounts = await pool.query<{ target_id: number }>(
    `SELECT DISTINCT e.target_id ${pending} ORDER BY e.target_id`,
  );
  let failed = 0;
  for (const { target_id } of accounts.rows) {
    try {
      await deliverStaffRevocations(pool, target_id);
    } catch {
      failed++;
    }
  }
  if (failed) throw new StaffAuditUnavailable();
}
