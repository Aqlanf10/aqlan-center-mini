import type { DbClient, DbPool } from "./db";

import { requireLegacyTarget, STAFF_LIFECYCLE_LOCK_KEY } from "./staff-lifecycle-target.mjs";
export { MIGRATION_TARGET_HELD, STAFF_LIFECYCLE_LOCK_KEY } from "./staff-lifecycle-target.mjs";

export async function withLegacyInitializationFence<T>(
  pool: DbPool, migrationKey: number, work: (client: DbClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let lifecycle = false;
  let migration = false;
  let failure: { error: unknown } | undefined;
  let result!: T;
  let timeout: string | undefined;
  try {
    const previous = await client.query<{ lock_timeout: string }>("SHOW lock_timeout");
    timeout = previous.rows[0].lock_timeout;
    await client.query("SET lock_timeout = '30s'");
    await client.query("SELECT pg_advisory_lock_shared(hashtextextended($1,0))", [STAFF_LIFECYCLE_LOCK_KEY]);
    lifecycle = true;
    // Session-level locks remain held across individual migration commits.
    await requireLegacyTarget(client);
    await client.query("SELECT pg_advisory_lock($1)", [migrationKey]);
    migration = true;
    result = await work(client);
  } catch (error) {
    failure = { error };
  }
  try {
    if (migration) await client.query("SELECT pg_advisory_unlock($1)", [migrationKey]);
    if (lifecycle) await client.query("SELECT pg_advisory_unlock_shared(hashtextextended($1,0))", [STAFF_LIFECYCLE_LOCK_KEY]);
    if (timeout !== undefined) await client.query("SELECT set_config('lock_timeout',$1,false)", [timeout]);
  } catch (error) {
    failure ??= { error };
  } finally {
    client.release(!!failure);
  }
  if (failure) throw failure.error;
  return result;
}

/** Nested file migrations use this already checked-out backend and cannot release the outer locks. */
export function initializationPoolFor(client: DbClient): DbPool {
  const query = client.query.bind(client);
  return { query, connect: async () => ({ query, release() {} }) };
}
