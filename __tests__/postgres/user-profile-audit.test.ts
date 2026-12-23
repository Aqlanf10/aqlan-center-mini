import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureSchema, getPool, resetPoolForTesting, updateUser } from "../../lib/db";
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
  const name = `aqlan_profile_audit_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await client.query("SELECT datname AS name, oid::text,datdba::text AS owner FROM pg_database WHERE datname=$1", [name]);
  if (!identity || identity.name !== name) throw new Error("Owned profile audit fixture unavailable.");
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
      if (!row || !/^aqlan_profile_audit_[a-f0-9]{32}$/.test(owned.name) || row.name !== owned.name || row.oid !== owned.oid || row.owner !== owned.owner) {
        throw new Error("Profile audit fixture identity changed, cleanup refused.");
      }
      await client.query(`DROP DATABASE "${owned.name}"`);
    }
  } finally {
    await client?.end();
    for (const key of envKeys) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  }
});


async function fixture() {
  return (await getPool().query<{id:number}>(
    "INSERT INTO users(username,display_name,password_hash,role,permissions) VALUES($1,'Synthetic original','synthetic-no-login','doctor',$2) RETURNING id",
    [`fixture_${randomUUID()}`, raw],
  )).rows[0].id;
}
const read = async (id:number) => (await getPool().query("SELECT display_name,specialty,branch,permissions,role FROM users WHERE id=$1",[id])).rows[0];
const events = async (id:number) => (await getPool().query("SELECT action,entity_id,summary,details,actor,source_ip,user_agent FROM audit_log WHERE action='user.update' AND entity_id=$1 ORDER BY id",[String(id)])).rows;
const actor = {profileAuditActorId:17};
const context = {actor:"not-copied-account-name",actorRole:"admin"};

it("records only changed profile categories with internal actor id, preserving raw grants and no-op silence",async()=>{
  const id=await fixture();
  await updateUser(id,{...actor,displayName:"Synthetic edited",specialty:"Synthetic specialty",branch:"Synthetic branch"},context);
  const log=await events(id);
  expect(log).toHaveLength(1);
  expect(log[0]).toEqual({action:"user.update",entity_id:String(id),summary:"تعديل مستخدم",details:{fields:["display_name","specialty","branch"]},actor:"user:17",source_ip:null,user_agent:null});
  await updateUser(id,{...actor,displayName:"Synthetic edited",specialty:"Synthetic specialty",branch:"Synthetic branch"},context);
  expect(await events(id)).toHaveLength(1);
  expect((await read(id)).permissions).toBe(raw);
});

it("rolls back the profile and audit together on ordinary synthetic audit insert failure",async()=>{
  const id=await fixture();const before=await read(id);
  await getPool().query(`CREATE FUNCTION synthetic_profile_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='user.update' THEN RAISE EXCEPTION 'synthetic audit insert failure'; END IF; RETURN NEW; END $$`);
  await getPool().query("CREATE TRIGGER synthetic_profile_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_profile_audit_failure()");
  try {
    await expect(updateUser(id,{...actor,displayName:"Must roll back"},context)).rejects.toThrow("synthetic audit insert failure");
    expect(await read(id)).toEqual(before);expect(await events(id)).toHaveLength(0);
  } finally {
    await getPool().query("DROP TRIGGER synthetic_profile_audit_failure ON audit_log");
    await getPool().query("DROP FUNCTION synthetic_profile_audit_failure()");
  }
  await updateUser(id,{...actor,displayName:"Synthetic recovery"},context);
  expect(await events(id)).toHaveLength(1);
  await updateUser(id,{...actor,displayName:before.display_name},context);
  expect(await read(id)).toEqual(before);expect(await events(id)).toHaveLength(2);
});

it("does not record a missing row or metadata-only call as a profile edit",async()=>{
  const id=await fixture();
  await updateUser(id,actor,context);expect(await events(id)).toHaveLength(0);
  expect(await updateUser(2147483647,{...actor,displayName:"Missing"},context)).toBeNull();
  expect(await events(2147483647)).toHaveLength(0);
});
