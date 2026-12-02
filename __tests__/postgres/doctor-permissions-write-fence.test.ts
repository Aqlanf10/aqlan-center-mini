import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureSchema, getPool, listUsers, readDoctorPermissionsPrecondition, resetPoolForTesting, updateUser } from "../../lib/db";
import { doctorPermissionDraftDelta } from "../../lib/doctor-permissions-draft";
import { parseDoctorPermissions } from "../../lib/doctor-permissions";
import { validatePostgresTestTarget } from "./_safe-target";

let client: Client;
let owned: { name: string; oid: string; owner: string } | undefined;
const envKeys = ["DATABASE_URL", "SKIP_SEED", "DB_POOL_MAX"] as const;
const env = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const raw = '{"canViewAllAppointments":false,"canViewXrays":false,"opaque":{"num":123456789012345678901234567890,"x":true}}';

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env);
  client = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await client.connect();
  const name = `aqlan_doctor_fence_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await client.query("SELECT datname AS name, oid::text,datdba::text AS owner FROM pg_database WHERE datname=$1", [name]);
  if (!identity || identity.name !== name) throw new Error("Owned doctor permissions fixture unavailable.");
  owned = identity;
  const url = new URL(target.testUrl); url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString(); process.env.SKIP_SEED = "true"; process.env.DB_POOL_MAX = "6";
  await resetPoolForTesting(); await ensureSchema();
});

afterAll(async () => {
  try {
    await resetPoolForTesting();
    if (owned && client) {
      const { rows: [row] } = await client.query("SELECT datname AS name, oid::text,datdba::text AS owner FROM pg_database WHERE datname=$1", [owned.name]);
      if (!row || !/^aqlan_doctor_fence_[a-f0-9]{32}$/.test(owned.name) || row.name !== owned.name || row.oid !== owned.oid || row.owner !== owned.owner) {
        throw new Error("Doctor permissions fixture identity changed, cleanup refused.");
      }
      await client.query(`DROP DATABASE "${owned.name}"`);
    }
  } finally {
    await client?.end();
    for (const key of envKeys) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  }
});

async function doctor(tag: string, permissions: string | null) {
  const { rows: [{ id }] } = await getPool().query<{ id: number }>(
    "INSERT INTO users(username,display_name,password_hash,role,permissions) VALUES($1,$1,'synthetic-no-login','doctor',$2) RETURNING id",
    [`fixture_${tag}`, permissions],
  );
  return id;
}
const account = async (id: number) => (await listUsers()).find(row => row.id === id)!;

it("uses actual read/write projections for raw doctor revisions, leaves profile-only unchanged, and merges a full normalized draft losslessly", async () => {
  const id = await doctor("lossless", raw);
  const before = await account(id);
  const revision = before.doctorPermissionsRevision!;
  expect(revision).toMatch(/^[a-z0-9]{64}$/);
  expect((await updateUser(id, { displayName: "Profile only" }))?.doctorPermissionsRevision).toBe(revision);
  const precondition = (await readDoctorPermissionsPrecondition(id, revision))!;
  expect(precondition.permissions).toBe(raw);
  expect(await updateUser(id, { displayName: "Must not save", doctorPermissionDelta: { canViewAllAppointments: true } })).toBeNull();
  expect((await account(id)).displayName).toBe("Profile only");
  const draft = { ...parseDoctorPermissions(raw), canViewAllAppointments: true, canViewPlans: false };
  const written = await updateUser(id, { doctorPermissionsPrecondition: precondition,
    doctorPermissionDelta: doctorPermissionDraftDelta(raw, draft)! });
  expect(written?.doctorPermissionsRevision).not.toBe(revision);
  expect(written?.permissions).toMatchObject({ canViewAllAppointments: true, canViewPlans: false, canViewXrays: false });
  const { rows: [inspection] } = await getPool().query(
    `SELECT permissions::jsonb ? 'canUploadXrays' AS materialized_upload,
      permissions::jsonb #>> '{opaque,num}' AS untouched, permissions::jsonb ->> 'canViewXrays' AS explicit_false
       FROM users WHERE id=$1`,
    [id],
  );
  expect(inspection).toEqual({ materialized_upload: false, untouched: "123456789012345678901234567890", explicit_false: "false" });
});

it("allows one same-revision winner and rejects a stale form in its entirety after permission, role, status or link changes", async () => {
  const id = await doctor("race", raw);
  const revision = (await account(id)).doctorPermissionsRevision!;
  const precondition = (await readDoctorPermissionsPrecondition(id, revision))!;
  const [a, b] = await Promise.all([
    updateUser(id, { displayName: "Winner A", doctorPermissionsPrecondition: precondition, doctorPermissionDelta: { canViewAllAppointments: true } }),
    updateUser(id, { displayName: "Winner B", doctorPermissionsPrecondition: precondition, doctorPermissionDelta: { canViewXrays: true } }),
  ]);
  expect([a, b].filter(Boolean)).toHaveLength(1);
  expect(await readDoctorPermissionsPrecondition(id, revision)).toBeNull();
  const previous = await account(id);
  expect(await updateUser(id, { displayName: "Stale no-write", doctorPermissionsPrecondition: precondition,
    doctorPermissionDelta: { canViewAllAppointments: true } })).toBeNull();
  expect((await account(id)).displayName).toBe(previous.displayName);
  const current = (await readDoctorPermissionsPrecondition(id, previous.doctorPermissionsRevision))!;
  const { rows: [{ id: party }] } = await getPool().query<{ id: number }>("INSERT INTO parties(kind,name) VALUES('doctor','Synthetic link') RETURNING id");
  await getPool().query("UPDATE users SET party_id=$1 WHERE id=$2", [party, id]);
  expect(await updateUser(id, { doctorPermissionsPrecondition: current, doctorPermissionDelta: { canViewAllAppointments: false } })).toBeNull();
  const linked = (await readDoctorPermissionsPrecondition(id, (await account(id)).doctorPermissionsRevision))!;
  await updateUser(id, { isActive: false });
  expect(await updateUser(id, { doctorPermissionsPrecondition: linked, doctorPermissionDelta: { canViewAllAppointments: false } })).toBeNull();
  const inactive = (await readDoctorPermissionsPrecondition(id, (await account(id)).doctorPermissionsRevision))!;
  await updateUser(id, { role: "assistant" });
  expect(await updateUser(id, { doctorPermissionsPrecondition: inactive, doctorPermissionDelta: { canViewAllAppointments: false } })).toBeNull();
});

it.each([null, "", "null"])("can save an authorized explicit change on a defaults-only raw document (%s)", async (data) => {
  const id = await doctor(`default_${randomUUID().slice(0, 8)}`, data);
  const before = await account(id);
  const precondition = (await readDoctorPermissionsPrecondition(id, before.doctorPermissionsRevision))!;
  expect(precondition.permissions).toBe(data);
  await updateUser(id, { doctorPermissionsPrecondition: precondition, doctorPermissionDelta: { canViewAllAppointments: true } });
  expect((await getPool().query("SELECT permissions::jsonb AS data FROM users WHERE id=$1", [id])).rows[0].data)
    .toEqual({ canViewAllAppointments: true });
});
