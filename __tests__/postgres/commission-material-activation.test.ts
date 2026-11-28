import { readFileSync } from "node:fs";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { CommissionMaterialNameRuleError, guardCommissionMaterialConfigWrite } from "../../lib/commission-material-activation";
import { parseDoctorCommissionConfig } from "../../lib/doctor-permissions";
import type { DbClient } from "../../lib/db";

vi.mock("server-only", () => ({}));
const url = assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const sql = readFileSync(new URL("../../migrations/proposals/activate-service-material-history.sql", import.meta.url), "utf8");
const legacy = { serviceRates: { "Private old service name": 18 } };
const stable = { customServiceRates: [{ serviceName: "Private old service name", serviceId: 7, percent: 18 }],
  serviceRates: { "7": 18, "Private old service name": 18 } };

beforeEach(async () => {
  await db.resetPoolForTesting();
  await dropPublicSchema(url);
  await db.ensureSchema();
});
afterAll(() => db.resetPoolForTesting());

const epochs = async () => (await db.getPool().query("SELECT id::text, effective_from::text, applied FROM commission_material_switch_history ORDER BY id")).rows;
async function insertUser(client: Pick<DbClient, "query">, config: unknown, username: string, partyId: number | null = null) {
  const result = await client.query<{ id: number }>(`INSERT INTO users(username,display_name,password_hash,role,party_id,commission_config)
    VALUES ($1,'Synthetic guard fixture','unused','doctor',$2,$3) RETURNING id`, [username, partyId, JSON.stringify(config)]);
  return result.rows[0].id;
}
async function pid(client: DbClient) {
  return (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
}
async function expectBlocked(waiter: number, blocker: number) {
  await expect.poll(async () => (await db.getPool().query<{ waiting: boolean }>(
    "SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS waiting", [waiter, blocker],
  )).rows[0].waiting, { timeout: 10_000 }).toBe(true);
}

it("refuses textual rules in linked and unlinked users and nested historical records; identifies only numeric owners", async () => {
  const pool = db.getPool();
  const party = (await pool.query<{ id: number }>("INSERT INTO parties(kind,name) VALUES('doctor','Private clinician') RETURNING id")).rows[0].id;
  const past = (await pool.query<{ id: number }>("INSERT INTO parties(kind,name) VALUES('doctor','Past clinician') RETURNING id")).rows[0].id;
  const unlinked = await insertUser(pool, { rateHistory: [{ customServiceRates: [], ...legacy }] }, "syn-name-unlinked");
  const zero = await insertUser(pool, { serviceRates: { "00": 20 } }, "syn-zero-name");
  await insertUser(pool, { ...stable, rateHistory: [{ customServiceRates: [{ serviceName: "Private old service name", serviceId: 0, percent: 0 }] }] },
    "syn-name-linked", party);
  const history = { ...stable, rateHistory: [{ ...stable, rateHistory: [legacy] }] };
  await pool.query(`INSERT INTO doctor_commission_history(party_id,percent,config,effective_from,source)
    VALUES ($1,20,$2::jsonb,'2020-01-01','baseline')`, [past, JSON.stringify(history)]);
  const operator = await pool.connect();
  try {
    const error = await operator.query(sql).then(() => null, (cause: Error) => cause);
    expect(error?.message).toContain("service");
    const owners = error?.message.split("Affected accounts: ")[1]?.split(", ");
    expect(owners?.sort()).toEqual([`user #${unlinked}`, `user #${zero}`, `doctor #${party}`, `doctor #${past}`].sort());
    expect(error?.message).not.toMatch(/Private|syn-name|Past clinician/);
    await operator.query("ROLLBACK");
    expect(await epochs()).toEqual([]);
    expect((await pool.query("SELECT config FROM doctor_commission_history WHERE party_id=$1", [past])).rows[0].config).toEqual(history);
  } finally { await operator.query("ROLLBACK"); operator.release(); }
});

it("allows an effective name rule while the cutoff storage is absent on an older installation", async () => {
  const writer = await db.getPool().connect();
  try {
    await writer.query("BEGIN");
    await writer.query("ALTER TABLE public.commission_material_switch_history RENAME TO synthetic_uninstalled_cutoff");
    await guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig(legacy));
    await insertUser(writer, legacy, "syn-older-installation");
  } finally { await writer.query("ROLLBACK"); writer.release(); }
  expect(await epochs()).toEqual([]);
});

it("keeps ID lists authoritative over their mirrored names and leaves an existing or restored epoch intact", async () => {
  const pool = db.getPool();
  await insertUser(pool, { ...stable, rateHistory: [{ ...stable }, { serviceRates: { "071": 20 } }] }, "syn-safe-list");
  await insertUser(pool, { customServiceRates: [], ...legacy }, "syn-stale-mirror");
  await insertUser(pool, { customServiceRates: [{ serviceName: " " }], ...legacy }, "syn-invalid-list");
  await insertUser(pool, { rateHistory: [{ customServiceRates: [{ serviceName: "Only a label" }], ...legacy }] }, "syn-unmatched-history");
  await pool.query("INSERT INTO users(username,display_name,role,password_hash,commission_config) VALUES ('syn-malformed','Synthetic','doctor','unused','not a JSON config')");
  await pool.query(sql);
  const first = await epochs();
  expect(first).toHaveLength(1);
  // A restored historical epoch must never be re-approved, renumbered, or re-dated.
  await insertUser(pool, legacy, "syn-prior-epoch");
  await pool.query(sql);
  expect(await epochs()).toEqual(first);
  const writer = await pool.connect();
  try {
    await writer.query("BEGIN");
    await guardCommissionMaterialConfigWrite(writer);
    await guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig(stable));
    await guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig({ customServiceRates: [], ...legacy }));
    await guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig({ rateHistory: [{ customServiceRates: [{ serviceName: "Only a label" }], ...legacy }] }));
    await expect(guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig({ rateHistory: [{ customServiceRates: [], ...legacy }] })))
      .rejects.toBeInstanceOf(CommissionMaterialNameRuleError);
    await expect(guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig({ serviceRates: { "0": 20 } })))
      .rejects.toBeInstanceOf(CommissionMaterialNameRuleError);
    await expect(guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig(legacy))).rejects.toBeInstanceOf(CommissionMaterialNameRuleError);
    await expect(guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig({ ...stable, rateHistory: [legacy] })))
      .rejects.toBeInstanceOf(CommissionMaterialNameRuleError);
  } finally { await writer.query("ROLLBACK"); writer.release(); }
});

it("activation waits for an admitted policy writer and observes its committed rule before inserting a cutoff", async () => {
  const pool = db.getPool(), writer = await pool.connect(), operator = await pool.connect();
  try {
    const writerPid = await pid(writer), operatorPid = await pid(operator);
    await writer.query("BEGIN");
    await guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig(legacy));
    const id = await insertUser(writer, legacy, "syn-writer-first");
    const approval = operator.query(sql).then(() => null, (cause: Error) => cause);
    await expectBlocked(operatorPid, writerPid);
    await writer.query("COMMIT");
    expect((await approval)?.message).toContain(`user #${id}`);
    await operator.query("ROLLBACK");
    expect(await epochs()).toEqual([]);
  } finally {
    await writer.query("ROLLBACK"); await operator.query("ROLLBACK");
    writer.release(); operator.release();
  }
});

it("a name-only writer waiting for approval sees the new cutoff before it can create a policy", async () => {
  const pool = db.getPool(), writer = await pool.connect(), operator = await pool.connect();
  try {
    const writerPid = await pid(writer), operatorPid = await pid(operator);
    await operator.query(sql.replace(/COMMIT;\s*$/, ""));
    await writer.query("BEGIN");
    const write = guardCommissionMaterialConfigWrite(writer, parseDoctorCommissionConfig(legacy))
      .then(() => insertUser(writer, legacy, "syn-activation-first"))
      .then(() => null, (cause: Error) => cause);
    await expectBlocked(writerPid, operatorPid);
    await operator.query("COMMIT");
    expect(await write).toBeInstanceOf(CommissionMaterialNameRuleError);
    await writer.query("ROLLBACK");
    expect((await pool.query("SELECT id FROM users WHERE username='syn-activation-first'")).rows).toEqual([]);
    expect(await epochs()).toHaveLength(1);
  } finally {
    await operator.query("ROLLBACK"); await writer.query("ROLLBACK");
    writer.release(); operator.release();
  }
});
