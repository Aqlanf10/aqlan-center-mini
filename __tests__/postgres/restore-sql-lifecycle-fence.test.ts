import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { MIGRATION_TARGET_HELD, STAFF_LIFECYCLE_LOCK_KEY } from "../../lib/staff-lifecycle-target.mjs";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";

let databases: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let directory: string;
let archive: string;
let holdSql: string;
const entry = "BEGIN;\nINSERT INTO restore_evidence (\"id\") VALUES (7);\nCOMMIT;\n";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

beforeAll(async () => {
  // Unmodified RESTORE_HOLD_SQL from e01d667f:lib/restore/restore-hold.ts.
  holdSql = await readFile(new URL("../fixtures/work-staff-restore-hold.sql", import.meta.url), "utf8");
  expect(sha256(holdSql)).toBe("0205b2f66c6cc0c0098276cbed10ec8d627a81d35dba3ffef0e877021832a0d9");
  databases = await openBackupTimestampFixture(process.env);
  directory = await mkdtemp(join(tmpdir(), "restore-sql-fence-"));
  archive = join(directory, "synthetic.sql");
  await writeFile(archive, entry);
});

afterAll(async () => {
  try { await databases?.close(); }
  finally { if (directory) await rm(directory, {recursive:true, force:true}); }
});

function runImporter(target: Pool) {
  const url = target.options.connectionString!;
  return promisify(execFile)(process.execPath, ["scripts/restore.mjs", archive], {
    env:{...process.env, DATABASE_URL:url, TEST_DATABASE_URL:url, NODE_ENV:"test", SKIP_SEED:"true"},
  }).then(
    ({ stdout }) => ({ok:true, output:stdout}),
    (error: Error & {stderr:string}) => ({ok:false, output:error.stderr}),
  );
}

async function connect(target: Pool) {
  const client = new Client({connectionString:target.options.connectionString!, ssl:false});
  await client.connect();
  return client;
}

async function backend(client: Client) {
  return (await client.query<{pid:number}>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
}

async function waitsFor(target: Pool, blocker: number) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const {rows} = await target.query<{pid:number}>(
      "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))", [blocker],
    );
    if (rows.length) return rows[0].pid;
    await delay(15);
  }
  throw new Error("Expected blocked importer or restore operator was not observed");
}

it("waits for the genuine WORK hold to commit and refuses before archive replay", async () => {
  const target = databases.sqlTarget;
  const operator = await connect(target);
  let running: ReturnType<typeof runImporter> | undefined;
  try {
    await operator.query("BEGIN");
    await operator.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [STAFF_LIFECYCLE_LOCK_KEY]);
    await operator.query(holdSql);
    const id = randomUUID();
    await operator.query("INSERT INTO public.staff_restore_hold(hold_id,source_manifest_digest) VALUES($1,$2)", [id,sha256(entry)]);
    await operator.query("CREATE TABLE public.restore_evidence(id integer PRIMARY KEY)");
    running = runImporter(target);
    await waitsFor(target, await backend(operator));
    await operator.query("COMMIT");
    const result = await running;
    expect(result.ok).toBe(false);
    expect(result.output).toContain(MIGRATION_TARGET_HELD);
    expect((await target.query("SELECT * FROM public.restore_evidence")).rows).toEqual([]);
    expect((await target.query("SELECT hold_id,state,source_manifest_digest FROM public.staff_restore_hold")).rows)
      .toEqual([{ hold_id:id, state:"held", source_manifest_digest:sha256(entry) }]);
  } finally {
    await operator.end();
    await running;
  }
});

it("holds the destination lock through permitted legacy replay and releases it when the process closes", async () => {
  const target = databases.archiveTarget;
  await target.query("CREATE TABLE public.restore_evidence(id integer PRIMARY KEY)");
  const barrier = await connect(target);
  const operator = await connect(target);
  let running: ReturnType<typeof runImporter> | undefined;
  let waiting: Promise<unknown> | undefined;
  try {
    await barrier.query("BEGIN");
    await barrier.query("LOCK TABLE public.restore_evidence IN ACCESS EXCLUSIVE MODE");
    running = runImporter(target);
    const importer = await waitsFor(target, await backend(barrier));
    // A shared lifecycle reader can only wait here if the importer has the
    // exclusive session lock while actually replaying its data transaction.
    waiting = operator.query("SELECT pg_advisory_lock_shared(hashtextextended($1,0))", [STAFF_LIFECYCLE_LOCK_KEY]);
    await waitsFor(target, importer);
    expect((await target.query("SELECT EXISTS(SELECT FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND mode='ExclusiveLock' AND granted) AS held", [importer])).rows[0].held)
      .toBe(true);
    await barrier.query("COMMIT");
    expect((await running).ok).toBe(true);
    await waiting;
    expect((await target.query("SELECT id FROM public.restore_evidence")).rows).toEqual([{id:7}]);
  } finally {
    await barrier.end();
    await running;
    await waiting;
    await operator.end();
  }
});
