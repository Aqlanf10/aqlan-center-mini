import { describeAudit } from "./audit";
import type { DbClient, DbPool } from "./db";
import { withTransaction } from "./transactions";

export class DoctorAuditUnavailable extends Error {}

const pending = `FROM doctor_revocation_evidence e
  WHERE NOT EXISTS (SELECT 1 FROM doctor_revocation_receipts r WHERE r.evidence_id=e.id)`;

// Same transaction-level lock for normal writers and catch-up workers. The
// worker never takes a user lock or executes a permission update.
async function serialize(client: DbClient, id: number) {
  await client.query("SELECT pg_advisory_xact_lock(1470040, $1::integer)", [id]);
}

// Only a failure of the actual audit INSERT can report this SQLSTATE.
// Failures of the evidence queue or receipt table always abort the writer.
class OfflineSink extends Error {}
async function auditInsert<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) {
    if ((error as {code?: string})?.code === "PDA01") throw new OfflineSink();
    throw error;
  }
}

// The runtime migration registry proves what was installed, not the current
// storage contract. Pin both tables until commit and require durable, protected
// storage before accepting a deferred event or acknowledging delivery.
async function requireEvidenceStorage(client: DbClient) {
  await client.query("LOCK TABLE doctor_revocation_evidence, doctor_revocation_receipts IN ROW EXCLUSIVE MODE NOWAIT");
  const { rows } = await client.query<{ ready: boolean }>(`
    SELECT current_setting('fsync') = 'on'
       AND current_setting('session_replication_role') = 'origin'
       AND count(*) = 2 AS ready
    FROM (VALUES ('doctor_revocation_evidence'::regclass, 'doctor_revocation_evidence_immutable'),
                 ('doctor_revocation_receipts'::regclass, 'doctor_revocation_receipts_immutable')) AS expected(rel, guard)
    JOIN pg_catalog.pg_class c ON c.oid = expected.rel AND c.relpersistence = 'p' AND c.relkind = 'r'
    JOIN pg_catalog.pg_trigger t ON t.tgrelid = c.oid AND t.tgname = expected.guard
      AND t.tgfoid = 'doctor_revocation_append_only()'::regprocedure
      AND t.tgenabled IN ('O','A') AND t.tgtype = 58 AND t.tgqual IS NULL`);
  if (rows[0]?.ready !== true) throw new DoctorAuditUnavailable();
  await client.query("SET LOCAL synchronous_commit = on");
}

async function drainLocked(client: DbClient, id: number) {
  const { rows } = await client.query<{
    id: string; actor_id: number; actor_role: string; revoked: string[]; occurred: string;
  }>(`SELECT e.id, e.actor_id, e.actor_role, e.revoked, e.occurred_at::text AS occurred
      ${pending} AND e.target_id=$1 ORDER BY e.id`, [id]);
  if (rows.length) await requireEvidenceStorage(client);
  for (const row of rows) {
    const action = "doctor.permissions.update";
    const inserted = await auditInsert(() => client.query<{ id: string }>(
      `INSERT INTO audit_log(action,entity,entity_id,summary,details,actor,actor_role,created_at)
       VALUES ($1,'user',$2,$3,$4::jsonb,$5,$6,clock_timestamp()) RETURNING id`,
      [action, String(id), describeAudit(action, "سحب عاجل موثّق أُدرج بعد عودة التدقيق"),
       JSON.stringify({ evidenceId: row.id, revoked: row.revoked, occurredAt: row.occurred }),
       `user:${row.actor_id}`, row.actor_role]));
    if (inserted.rows.length !== 1) throw new DoctorAuditUnavailable();
    const receipt = await client.query(
      "INSERT INTO doctor_revocation_receipts(evidence_id,audit_id) VALUES ($1,$2) RETURNING evidence_id",
      [row.id, inserted.rows[0].id]);
    if (receipt.rows.length !== 1) throw new DoctorAuditUnavailable();
  }
  return rows.length;
}

// A busy/missing audit relation or a specific audit-sink outage signal.
// Never reinterpret arbitrary database, validation or serialization errors.
const lockAudit = "LOCK TABLE audit_log IN ROW EXCLUSIVE MODE NOWAIT";
export async function auditDoctorWrite(client: DbClient, id: number, insert: () => Promise<void>,
  emergency?: () => Promise<{ actorId: number; role: string; keys: string[] } | null>) {
  await serialize(client, id);
  await client.query("SAVEPOINT doctor_audit");
  let locking = true;
  try {
    await client.query(lockAudit);
    locking = false;
    await drainLocked(client, id);
    await auditInsert(insert);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (!(locking && (code === "55P03" || code === "42P01")) && !(error instanceof OfflineSink)) throw error;
    await client.query("ROLLBACK TO SAVEPOINT doctor_audit");
    const proof = await emergency?.();
    if (!proof) throw new DoctorAuditUnavailable();
    await requireEvidenceStorage(client);
    const evidence = await client.query(
      `INSERT INTO doctor_revocation_evidence(target_id, actor_id, actor_role, revoked)
       VALUES ($1,$2,$3,$4::text[]) RETURNING id`, [id, proof.actorId, proof.role, proof.keys]);
    if (evidence.rows.length !== 1) throw new DoctorAuditUnavailable();
    await client.query("RELEASE SAVEPOINT doctor_audit");
    return "pending";
  }
  await client.query("RELEASE SAVEPOINT doctor_audit");
  return "recorded";
}

export async function deliverDoctorRevocations(pool: DbPool, id: number) {
  return withTransaction(pool, async client => {
    await serialize(client, id);
    await client.query(lockAudit);
    return drainLocked(client, id);
  });
}

export async function recoverDoctorAudits(pool: DbPool) {
  const accounts = await pool.query<{ target_id: number }>(
    `SELECT DISTINCT e.target_id ${pending} ORDER BY e.target_id`);
  let failed = 0;
  for (const {target_id} of accounts.rows) {
    try { await deliverDoctorRevocations(pool, target_id); } catch { failed++; }
  }
  if (failed) throw new DoctorAuditUnavailable();
}
