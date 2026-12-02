import { spawn } from "node:child_process";
import { Client, type Pool } from "pg";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MIGRATION_ADVISORY_LOCK_KEY } from "../../lib/migrations";
import { MIGRATION_TARGET_HELD, STAFF_LIFECYCLE_LOCK_KEY } from "../../lib/staff-initialization-fence";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
beforeEach(async () => { fixture = await openBackupTimestampFixture({ ...process.env }); });
afterEach(async () => { await fixture?.close(); });

function run(pool: Pool, args: string[], skipSeed = false) {
  const url = pool.options.connectionString!;
  const child = spawn(process.execPath, ["--import", "tsx", ...args], {
    env: { ...process.env, NODE_ENV: "test", DATABASE_ENVIRONMENT: "test", DATABASE_URL: url, TEST_DATABASE_URL: url,
      SKIP_SEED: String(skipSeed), USE_LOCAL_DB: "false", DB_POOL_MAX: "1",
      SESSION_SECRET: "synthetic-lifecycle-fence-fixture-secret", OWNER_PROOF_ENVIRONMENT: "", OWNER_PROOF_CLINIC: "", OWNER_PROOF_REDEEMER_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stderr.on("data", chunk => { output += chunk; });
  child.stdout.on("data", chunk => { output += chunk; });
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => resolve({ code, output }));
  });
}
const bootstrap = (pool: Pool, skipSeed = false) => run(pool, ["--input-type=module", "-e",
  "import {ensureSchema,resetPoolForTesting} from './lib/db.ts'; try { await ensureSchema() } finally { await resetPoolForTesting() }"], skipSeed);
async function complete(process: ReturnType<typeof bootstrap>) {
  const result = await process;
  expect(result.code, result.output).toBe(0);
}
async function connection(pool: Pool) {
  const client = new Client({ connectionString: pool.options.connectionString });
  await client.connect();
  return client;
}
async function blockedBy(pool: Pool, gate: number, skipPid = 0) {
  let pid = 0;
  await expect.poll(async () => {
    const { rows } = await pool.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>$2 AND $1=ANY(pg_blocking_pids(pid))", [gate, skipPid]);
    pid = rows[0]?.pid ?? 0;
    return pid;
  }, { timeout: 20_000 }).toBeGreaterThan(0);
  return pid;
}
async function backend(client: Client) {
  return Number((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
}
const fence = "SELECT pg_advisory_xact_lock(hashtextextended($1,0))";
// The target-owned footprint and the real WORK installer's exclusive lock and empty-target refusal.
async function syntheticHold(client: Client) {
  await client.query("BEGIN");
  try {
    await client.query(fence, [STAFF_LIFECYCLE_LOCK_KEY]);
    const { rows: [state] } = await client.query("SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'");
    if (state.tables) throw new Error("restore_target_not_empty");
    await client.query("CREATE TABLE public.staff_restore_hold(hold_id uuid PRIMARY KEY)");
    await client.query("INSERT INTO public.staff_restore_hold VALUES(gen_random_uuid())");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
async function catalog(pool: Pool) {
  return (await pool.query(`SELECT
    (SELECT count(*)::int FROM schema_migrations) AS registered,
    (SELECT count(DISTINCT version)::int FROM schema_migrations) AS versions,
    (SELECT count(*)::int FROM ceph_reference_sets) AS sets,
    (SELECT count(*)::int FROM ceph_reference_values) AS measurements,
    (SELECT count(*)::int FROM services) AS services,
    (SELECT count(*)::int FROM settings WHERE key='services.seeded') AS markers,
    (SELECT count(*)::int FROM appointment_services) AS appointments`)).rows[0];
}

it("P1/P6: a committed hold wins before the first DDL, and the real migrate CLI refuses it", async () => {
  const db = fixture.source, gate = await connection(db);
  try {
    await syntheticHold(gate);
    const startup = bootstrap(db);
    await blockedBy(db, await backend(gate));
    await gate.query("COMMIT");
    const result = await startup;
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(MIGRATION_TARGET_HELD);
    const login = await run(db, ["--input-type=module", "-e", `
      import {POST} from './app/api/auth/login/route.ts';
      import {resetPoolForTesting} from './lib/db.ts';
      try {
        const result = await POST(new Request('http://localhost/api/auth/login', { method:'POST',
          headers:{'Content-Type':'application/json'}, body:JSON.stringify({username:'SYN-hold',password:'synthetic'}) }));
        if (result.status !== 503 || result.headers.has('set-cookie')) throw Error('Unexpected held login ' + result.status);
      } finally { await resetPoolForTesting() }
    `]);
    expect(login.code, login.output).toBe(0);
    const cli = await run(db, ["scripts/db-migrate.ts", "--apply"]);
    expect(cli.code).not.toBe(0);
    expect(cli.output).toContain(MIGRATION_TARGET_HELD);
    expect((await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows)
      .toEqual([{ tablename: "staff_restore_hold" }]);
  } finally { await gate.end(); }
});

it("P2: a hold waits for the actual initializer and then refuses its occupied target", async () => {
  const db = fixture.source, barrier = await connection(db), hold = await connection(db);
  try {
    await barrier.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
    const initializer = bootstrap(db);
    const initializerPid = await blockedBy(db, await backend(barrier));
    const attempt = syntheticHold(hold).then(() => "unexpected success", e => (e as Error).message);
    await blockedBy(db, initializerPid);
    await barrier.query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
    await complete(initializer);
    expect(await attempt).toBe("restore_target_not_empty");
    expect((await db.query("SELECT to_regclass('public.staff_restore_hold') AS hold")).rows[0].hold).toBeNull();
  } finally { await barrier.end(); await hold.end(); }
});

it("P3/P7: two application processes queue on the migration lock and reproduce a clean startup's registry and seeds", async () => {
  const db = fixture.source, barrier = await connection(db);
  try {
    await barrier.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
    const first = bootstrap(db);
    const firstPid = await blockedBy(db, await backend(barrier));
    const second = bootstrap(db);
    await blockedBy(db, firstPid);
    await barrier.query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
    await Promise.all([complete(first), complete(second), complete(bootstrap(fixture.sqlTarget))]);
    const state = await catalog(db);
    expect(state).toEqual(await catalog(fixture.sqlTarget));
    expect(state.markers).toBe(1);
    expect(state.registered).toBeGreaterThan(0);
    expect(state.versions).toBe(state.registered);
    expect(state.measurements).toBeGreaterThan(0);
    expect(state.appointments).toBeGreaterThan(0);
  } finally { await barrier.end(); }
});

it.each(["failure", "backend death"] as const)("P4/P5: %s during a multi-statement seed rolls it back and permits a clean retry", async mode => {
  const db = fixture.source, gate = await connection(db);
  const key = 908711;
  try {
    await complete(bootstrap(db, true));
    const fault = mode === "failure" ? "RAISE EXCEPTION 'synthetic_seed_failure'" : `PERFORM pg_advisory_xact_lock(${key})`;
    await db.query(`CREATE FUNCTION synthetic_seed_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN ${fault}; RETURN NEW; END $$;
      CREATE TRIGGER synthetic_seed_fault BEFORE INSERT ON ceph_reference_values FOR EACH ROW EXECUTE FUNCTION synthetic_seed_fault()`);
    if (mode === "backend death") await gate.query("SELECT pg_advisory_lock($1)", [key]);
    const startup = bootstrap(db);
    if (mode === "backend death") {
      const pid = await blockedBy(db, await backend(gate));
      await db.query("SELECT pg_terminate_backend($1)", [pid]);
    }
    expect((await startup).code).not.toBe(0);
    const state = await catalog(db);
    expect(state.registered).toBeGreaterThan(0);
    expect(state.sets).toBe(0);
    expect(state.measurements).toBe(0);
    const { rows: [locks] } = await db.query(`SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS lifecycle,
      pg_try_advisory_xact_lock($2::bigint) AS migration`, [STAFF_LIFECYCLE_LOCK_KEY, MIGRATION_ADVISORY_LOCK_KEY]);
    expect(locks).toEqual({ lifecycle: true, migration: true });
    await db.query("DROP TRIGGER synthetic_seed_fault ON ceph_reference_values");
    await complete(bootstrap(db));
    await complete(bootstrap(fixture.sqlTarget));
    expect(await catalog(db)).toEqual(await catalog(fixture.sqlTarget));
  } finally { await gate.end(); }
});
