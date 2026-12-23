import { DoctorAuditUnavailable, deliverDoctorRevocations, recoverDoctorAudits } from "../../lib/doctor-revocation-delivery";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureSchema, getPool, resetPoolForTesting, updateUser, listUsers, readDoctorPermissionsPrecondition } from "../../lib/db";
import { validatePostgresTestTarget } from "./_safe-target";

let client: Client;
let owned: { name: string; oid: string; owner: string } | undefined;
const envKeys = ["DATABASE_URL", "SKIP_SEED", "DB_POOL_MAX"] as const;
const env = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env);
  client = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await client.connect();
  const name = `aqlan_doctor_audit_${randomUUID().replaceAll("-", "")}`;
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
      if (!row || !/^aqlan_doctor_audit_[a-f0-9]{32}$/.test(owned.name) || row.name !== owned.name || row.oid !== owned.oid || row.owner !== owned.owner) {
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
    [`fixture_${randomUUID()}`, '{"canAddPatient":false,"canViewAllAppointments":false,"canOverrideCapacity":false,"opaque":{"keep":true}}'],
  )).rows[0].id;
}
const read = async (id:number) => (await getPool().query("SELECT display_name,specialty,branch,permissions::jsonb AS permissions,role,is_active,party_id,commission_config,password_hash FROM users WHERE id=$1",[id])).rows[0];
const events = async (id:number) => (await getPool().query("SELECT action,entity_id,details,actor,actor_role,source_ip,user_agent FROM audit_log WHERE action='doctor.permissions.update' AND entity_id=$1 ORDER BY id",[String(id)])).rows;
const context = {actor:"synthetic-owner",actorRole:"admin"};
async function save(id:number, delta: {canAddPatient?:boolean;canViewAllAppointments?:boolean;canOverrideCapacity?:boolean}) {
  const account = (await listUsers()).find(row => row.id === id)!;
  const precondition = (await readDoctorPermissionsPrecondition(id,account.doctorPermissionsRevision))!;
  return updateUser(id, {doctorPermissionsPrecondition:precondition,doctorPermissionDelta:delta,atomicDoctorPermissionAudit:true},context);
}
it("grants, revokes and restores only changed keys in one redacted event, preserves defaults and other state",async()=>{
  const id=await fixture();const before=await read(id);
  await save(id,{canAddPatient:true,canViewAllAppointments:true,canOverrideCapacity:true});
  expect(await events(id)).toEqual([{action:"doctor.permissions.update",entity_id:String(id),details:{changes:{canAddPatient:true,canViewAllAppointments:true,canOverrideCapacity:true}},actor:"synthetic-owner",actor_role:"admin",source_ip:null,user_agent:null}]);
  expect(await read(id)).toEqual({...before,permissions:{...before.permissions,canAddPatient:true,canViewAllAppointments:true,canOverrideCapacity:true}});
  await save(id,{canAddPatient:true});
  expect(await events(id)).toHaveLength(1);
  await save(id,{canAddPatient:false,canViewAllAppointments:false,canOverrideCapacity:false});
  expect(await read(id)).toEqual(before);expect(await events(id)).toHaveLength(2);
});
it("rolls back permission changes when the transaction audit insert fails, then recovers without a fallback event",async()=>{
  const id=await fixture();const before=await read(id);
  await getPool().query(`CREATE FUNCTION synthetic_doctor_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='doctor.permissions.update' THEN RAISE EXCEPTION 'synthetic audit insert failure'; END IF; RETURN NEW; END $$`);
  await getPool().query("CREATE TRIGGER synthetic_doctor_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_doctor_audit_failure()");
  try {
    await expect(save(id,{canAddPatient:true})).rejects.toThrow("synthetic audit insert failure");
    expect(await read(id)).toEqual(before);expect(await events(id)).toHaveLength(0);
  } finally {
    await getPool().query("DROP TRIGGER synthetic_doctor_audit_failure ON audit_log");
    await getPool().query("DROP FUNCTION synthetic_doctor_audit_failure()");
  }
  await save(id,{canAddPatient:true});expect(await events(id)).toHaveLength(1);
  await save(id,{canAddPatient:false});expect(await read(id)).toEqual(before);expect(await events(id)).toHaveLength(2);
});

async function emergencyFixture() {
  const pool=getPool();
  const actorId=(await pool.query("INSERT INTO users(username,display_name,password_hash,role) VALUES ($1,'Owner','no-login','admin') RETURNING id", [randomUUID()])).rows[0].id;
  const id=await fixture();
  await pool.query("UPDATE users SET permissions=$2 WHERE id=$1",[id,JSON.stringify({canViewCostPrices:true,canViewServicePrices:true,canViewAllAppointments:true})]);
  const snapshot=async()=>{
    const account=(await listUsers()).find(u=>u.id===id)!;
    return (await readDoctorPermissionsPrecondition(id,account.doctorPermissionsRevision))!;
  };
  const evidence=async()=> (await pool.query("SELECT * FROM doctor_revocation_evidence WHERE target_id=$1 ORDER BY id",[id])).rows;
  const receipts=async()=> (await pool.query("SELECT r.* FROM doctor_revocation_receipts r JOIN doctor_revocation_evidence e ON e.id=r.evidence_id WHERE e.target_id=$1 ORDER BY r.audit_id",[id])).rows;
  let pending=0;
  const change=(prior:Awaited<ReturnType<typeof snapshot>>, delta:Parameters<typeof updateUser>[1]["doctorPermissionDelta"],fresh=true,extra:Parameters<typeof updateUser>[1]={}) =>
    updateUser(id,{doctorPermissionsPrecondition:prior,doctorPermissionDelta:delta,profileAuditActorId:actorId,
      emergencyReview:{verify:async client=>fresh&&(await client.query("SELECT id FROM users WHERE id=$1 AND is_active",[actorId])).rows.length===1,
        pending:()=>{pending++;}},...extra},context);
  return {actorId,id,snapshot,evidence,receipts,change,pending:()=>pending};
}
async function blockedSink(run:()=>Promise<void>) {
  const blocker=await getPool().connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");
    await run();
  } finally {await blocker.query("ROLLBACK"); blocker.release();}
}
async function failInsert(table:"doctor_revocation_evidence"|"doctor_revocation_receipts",run:()=>Promise<void>) {
  const pool=getPool();
  await pool.query("CREATE FUNCTION synthetic_outage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic storage unavailable'; END $$");
  await pool.query(`CREATE TRIGGER synthetic_outage BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION synthetic_outage()`);
  try { await run(); } finally {
    await pool.query(`DROP TRIGGER synthetic_outage ON ${table}`);
    await pool.query("DROP FUNCTION synthetic_outage()");
  }
}
it("blocks grant, mixed, stale owner, ordinary manager and profile during audit downtime",async()=>{
  const f=await emergencyFixture(), prior=await f.snapshot(), original=await read(f.id);
  await blockedSink(async()=>{
    for (const attempt of [
      ()=>f.change(prior,{canViewExpenses:true}),
      ()=>f.change(prior,{canViewCostPrices:false,canViewExpenses:true}),
      ()=>f.change(prior,{canViewCostPrices:false},false),
      ()=>f.change(prior,{canViewCostPrices:false},true,{emergencyReview:undefined}),
      ()=>f.change(prior,{canViewCostPrices:false},true,{branch:"Synthetic"}),
    ]) await expect(attempt()).rejects.toBeInstanceOf(DoctorAuditUnavailable);
  });
  expect(await read(f.id)).toEqual(original);expect(await f.evidence()).toEqual([]);expect(await events(f.id)).toEqual([]);
  expect(f.pending()).toBe(0);
});
it("rolls back on evidence failure and on transaction failure after writing evidence",async()=>{
  const f=await emergencyFixture(), prior=await f.snapshot(), original=await read(f.id);
  await failInsert("doctor_revocation_evidence",()=>blockedSink(async()=>{
    await expect(f.change(prior,{canViewCostPrices:false})).rejects.toThrow("synthetic storage unavailable");
  }));
  await blockedSink(async()=>{
    await expect(f.change(prior,{canViewCostPrices:false},true,{emergencyReview:{
      verify:async()=>true,pending:()=>{throw new Error("synthetic precommit failure");}
    }})).rejects.toThrow("synthetic precommit failure");
  });
  expect(await read(f.id)).toEqual(original);expect(await f.evidence()).toEqual([]);expect(await events(f.id)).toEqual([]);
});
it("serializes competing snapshots, retries delivery in order without replay and retains protected evidence",async()=>{
  const f=await emergencyFixture(), prior=await f.snapshot();
  await blockedSink(async()=>{
    const results=await Promise.all([f.change(prior,{canViewCostPrices:false}),f.change(prior,{canViewCostPrices:false})]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await f.change(await f.snapshot(),{canViewAllAppointments:false},true,{atomicDoctorPermissionAudit:true})).not.toBeNull();
    await expect(deliverDoctorRevocations(getPool(),f.id)).rejects.toMatchObject({code:"55P03"});
  });
  const saved=await read(f.id), locked=await f.evidence();
  expect(f.pending()).toBe(2);
  expect(saved.permissions).toEqual({canViewCostPrices:false,canViewServicePrices:true,canViewAllAppointments:false});
  expect(locked.map(row=>row.revoked)).toEqual([["canViewCostPrices"],["canViewAllAppointments"]]);
  expect(locked[0]).toEqual({actor_id:f.actorId,actor_role:"admin",target_id:f.id,revoked:["canViewCostPrices"],occurred_at:expect.any(Date),id:expect.any(String)});
  expect(await events(f.id)).toEqual([]);
  await failInsert("doctor_revocation_receipts",async()=>{
    await expect(deliverDoctorRevocations(getPool(),f.id)).rejects.toThrow("synthetic storage unavailable");
    expect(await events(f.id)).toEqual([]);expect(await f.receipts()).toEqual([]);
  });
  const workers=await Promise.all([deliverDoctorRevocations(getPool(),f.id),deliverDoctorRevocations(getPool(),f.id)]);
  expect(workers.sort()).toEqual([0,2]);
  await recoverDoctorAudits(getPool());
  const history=await events(f.id);
  expect(history.map(row=>row.details.evidenceId)).toEqual(locked.map(row=>row.id));
  expect(history.map(row=>row.details.revoked)).toEqual(locked.map(row=>row.revoked));
  expect(history.every(row=>row.actor==="user:"+f.actorId&&row.source_ip===null&&row.user_agent===null)).toBe(true);
  expect((await f.receipts()).map(row=>row.evidence_id)).toEqual(locked.map(row=>row.id));
  expect(await f.evidence()).toEqual(locked);expect(await read(f.id)).toEqual(saved);
  const guards=await getPool().query("SELECT tgtype::integer AS mask FROM pg_trigger WHERE tgname IN ('doctor_revocation_evidence_immutable','doctor_revocation_receipts_immutable') AND tgenabled='O'");
  expect(guards.rows.map(r=>r.mask)).toEqual([58,58]); // BEFORE statement, update/delete/truncate
});
it("drains earlier revocations before a normal grant and preserves existing generic event for mixed writes",async()=>{
  const f=await emergencyFixture(),prior=await f.snapshot();
  await blockedSink(async()=>{await f.change(prior,{canViewCostPrices:false});});
  await f.change(await f.snapshot(),{canViewCostPrices:true},true,{emergencyReview:undefined});
  await f.change(await f.snapshot(),{canViewServicePrices:false},true,{displayName:"Synthetic mixed",emergencyReview:undefined});
  const history=await events(f.id);
  expect(history).toHaveLength(3);
  expect(history[0].details.revoked).toEqual(["canViewCostPrices"]);
  expect(history.slice(1).map(row=>row.details["الصلاحيات"])).toEqual(["تعديل تفصيلي","تعديل تفصيلي"]);
  expect((await read(f.id)).permissions).toMatchObject({canViewCostPrices:true,canViewServicePrices:false});
  expect(await f.evidence()).toHaveLength(1);expect(await f.receipts()).toHaveLength(1);
});

it("refuses a silent zero-row audit without inferring an outage or accepting a grant", async () => {
  const f = await emergencyFixture(), prior = await f.snapshot(), original = await read(f.id);
  const pool = getPool();
  await pool.query(`CREATE FUNCTION synthetic_zero_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='doctor.permissions.update' THEN RETURN NULL; END IF; RETURN NEW; END $$`);
  await pool.query("CREATE TRIGGER synthetic_zero_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_zero_audit()");
  try {
    await expect(f.change(prior, { canViewCostPrices: false })).rejects.toBeInstanceOf(DoctorAuditUnavailable);
    await expect(f.change(prior, { canViewExpenses: true })).rejects.toBeInstanceOf(DoctorAuditUnavailable);
    expect(await read(f.id)).toEqual(original);
    expect(await f.evidence()).toEqual([]);
    expect(f.pending()).toBe(0);
    expect(await events(f.id)).toEqual([]);
  } finally {
    await pool.query("DROP TRIGGER synthetic_zero_audit ON audit_log");
    await pool.query("DROP FUNCTION synthetic_zero_audit()");
  }
});

it("drains once when a normal writer competes with recovery, including an inherited revocation", async () => {
  const f = await emergencyFixture();
  const before = await f.snapshot();
  await blockedSink(async () => {
    await f.change(before, { canAddPatient: false }, true, { atomicDoctorPermissionAudit: true });
  });
  const after = await f.snapshot();
  const [delivery, updated] = await Promise.all([
    deliverDoctorRevocations(getPool(), f.id),
    f.change(after, { canAddPatient: true }, true, { emergencyReview: undefined, atomicDoctorPermissionAudit: true }),
  ]);
  expect([0, 1]).toContain(delivery);
  expect(updated?.permissions?.canAddPatient).toBe(true);
  await recoverDoctorAudits(getPool());
  const history = await events(f.id);
  const [record] = await f.evidence();
  expect(history).toHaveLength(2);
  expect(history[0].details).toEqual({ evidenceId: record.id, revoked: ["canAddPatient"], occurredAt: expect.any(String) });
  expect(history[1].details).toEqual({ changes: { canAddPatient: true } });
  expect((await f.receipts()).map(r => r.evidence_id)).toEqual([record.id]);
  expect((await read(f.id)).permissions).toEqual({ ...JSON.parse(before.permissions!), canAddPatient: true });
});

it("requires verified storage in the transaction and leaves unrelated accounts intact", async () => {
  const first = await emergencyFixture(), second = await emergencyFixture();
  const other = await read(second.id), prior = await first.snapshot();
  await blockedSink(async () => {
    await first.change(prior, { canViewServicePrices: false, canViewCostPrices: false });
    await expect(first.change(prior, { canViewCostPrices: false })).resolves.toBeNull();
  });
  expect((await first.evidence()).map(r => r.revoked)).toEqual([["canViewCostPrices", "canViewServicePrices"]]);
  expect(await read(second.id)).toEqual(other);
  expect(await second.evidence()).toEqual([]);
  await recoverDoctorAudits(getPool());
  expect(await first.receipts()).toHaveLength(1);
  expect(await events(second.id)).toEqual([]);
});

it("commits owner-only workspace restrictions with the redacted log or rolls both back",async()=>{
  const id=await fixture(), actor=await fixture();
  await getPool().query("UPDATE users SET role='admin' WHERE id=$1",[actor]);
  const before=await read(id);
  const snapshot=async()=> (await readDoctorPermissionsPrecondition(id,(await listUsers()).find(u=>u.id===id)!.doctorPermissionsRevision))!;
  const original = await snapshot();
  const change=(prior: typeof original,flag:boolean,verified=true)=>updateUser(id,{
    doctorPermissionsPrecondition:prior,profileAuditActorId:actor,atomicDoctorPermissionAudit:true,
    doctorPermissionDelta:{blockOrthoWorkspaceEdit:flag},verifyOrthoOwner:async client=>verified &&
      (await client.query("SELECT id FROM users WHERE id=$1 AND is_active AND role='admin'",[actor])).rows.length===1,
  },context);
  expect(await change(original,true,false)).toBeNull();
  expect(await read(id)).toEqual(before);
  expect(await events(id)).toHaveLength(0);
  await change(original,true);
  expect(await read(id)).toEqual({...before,permissions:{...before.permissions,blockOrthoWorkspaceEdit:true}});
  expect(await change(original,true)).toBeNull();
  const current=await snapshot();
  const locker=await getPool().connect();
  try {
    await locker.query("BEGIN");
    await locker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");
    await expect(change(current,false)).rejects.toBeInstanceOf(DoctorAuditUnavailable);
    expect(await read(id)).toEqual({...before,permissions:{...before.permissions,blockOrthoWorkspaceEdit:true}});
  } finally {await locker.query("ROLLBACK");locker.release();}
  expect(await events(id)).toHaveLength(1);
  await change(current,false);
  expect(await read(id)).toEqual({...before,permissions:{...before.permissions,blockOrthoWorkspaceEdit:false}});
  expect((await events(id)).map(e=>e.details)).toEqual([true,false].map(flag=>({changes:{blockOrthoWorkspaceEdit:flag}})));
  expect((await getPool().query("SELECT id FROM doctor_revocation_evidence WHERE target_id=$1",[id])).rows).toEqual([]);
});
