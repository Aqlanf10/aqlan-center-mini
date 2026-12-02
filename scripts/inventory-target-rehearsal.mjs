// Isolated PostgreSQL 18 only. An external custodian must verify and name each
// local target/account. Never import old realm, generation or subject values.
import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {Client} from "pg";
import {STAFF_LIFECYCLE_LOCK_KEY} from "../lib/staff-lifecycle-target.mjs";

function local(name) {
  const url = new URL(process.env[name] ?? "");
  assert.ok(["postgresql:","postgres:"].includes(url.protocol) && ["127.0.0.1","localhost","[::1]"].includes(url.hostname));
  assert.ok(/^\/aqlan_(?:staff_http_|inventory_|backup_|sup_|test_)[a-z0-9_]+$/.test(url.pathname),"Requires an isolated named test database");
  assert.ok([...url.searchParams].every(([key,value])=>key==="sslmode" && value==="disable"));
  return url;
}
const [command,id] = process.argv.slice(2);
assert.ok(["install","prepare","bind","rotate","hold"].includes(command));
const proof = new Client({connectionString: local("INVENTORY_PROOF_BOOTSTRAP_URL").href,ssl:false});
const app = new Client({connectionString:local("INVENTORY_REHEARSAL_TARGET_URL").href,ssl:false});
const clinic = process.env.OWNER_PROOF_CLINIC, environment = process.env.OWNER_PROOF_ENVIRONMENT;
const credential = hash => createHmac("sha256",process.env.SESSION_SECRET).update("credential:"+hash).digest("base64url");
const identity = async c => (await c.query("SELECT (pg_control_system()).system_identifier::text AS sys,oid,datname FROM pg_database WHERE datname=current_database()")).rows[0];
try {
  await proof.connect(); await app.connect();
  const a = await identity(app), p = await identity(proof);
  assert.notEqual(a.sys+":"+a.oid,p.sys+":"+p.oid,"External authority must be a separate database");
  if(command==="install"){
    await proof.query(await readFile(new URL("../schema/local-inventory-target-authority.sql",import.meta.url),"utf8"));
    console.log(JSON.stringify({installed:true}));
  } else {
    assert.ok(clinic && environment && process.env.SESSION_SECRET);
    await app.query("BEGIN");
    await app.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[STAFF_LIFECYCLE_LOCK_KEY]);
    await proof.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const {rows:[owner]} = await proof.query("SELECT account_id,binding_version,credential_version FROM owner_proof.scopes WHERE clinic=$1 AND environment=$2 AND account_id IS NOT NULL FOR SHARE",[clinic,environment]);
    assert.ok(owner,"Verified owner proof is required");
    const {rows:[account]} = await app.query("SELECT password_hash FROM users WHERE id=$1 AND role='admin' AND is_active FOR SHARE",[owner.account_id]);
    assert.ok(account && credential(account.password_hash)===owner.credential_version,"Owner credential does not match current target");
    const {rows:[anchorSetting]} = await app.query("SELECT split_part(entry,'=',2) AS anchor FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) entry WHERE s.setdatabase=$1 AND s.setrole=0 AND split_part(entry,'=',1)='aqlan.inventory_target'",[a.oid]);
    let anchor = anchorSetting?.anchor, generation;
    if(command==="prepare") {
      assert.ok(!anchor,"Previously armed target may not be reinitialized");
      anchor=randomUUID();
      const {rows:[target]} = await proof.query("INSERT INTO owner_proof.inventory_targets(anchor,cluster_id,database_oid,clinic,environment,owner_version) VALUES($1,$2,$3,$4,$5,$6) RETURNING generation",[anchor,a.sys,a.oid,clinic,environment,owner.binding_version]);
      generation=target.generation;
      await app.query(`ALTER DATABASE "${a.datname}" SET aqlan.inventory_target TO '${anchor}'`);
      await proof.query("INSERT INTO owner_proof.inventory_generations VALUES($1,$2,DEFAULT)",[anchor,generation]);
    } else {
      assert.ok(anchor,"Target has no external authority");
      const {rows:[target]}=await proof.query("SELECT generation,held FROM owner_proof.inventory_targets WHERE anchor=$1 AND cluster_id=$2 AND database_oid=$3 AND clinic=$4 AND environment=$5 AND owner_version=$6 FOR UPDATE",[anchor,a.sys,a.oid,clinic,environment,owner.binding_version]);
      assert.ok(target && !target.held,"Target authority is held or does not match");
      generation=target.generation;
      if(command==="hold") await proof.query("UPDATE owner_proof.inventory_targets SET held=true WHERE anchor=$1",[anchor]);
      if(command==="rotate") {
        const next=await proof.query("UPDATE owner_proof.inventory_targets SET generation=gen_random_uuid() WHERE anchor=$1 RETURNING generation",[anchor]);
        generation=next.rows[0].generation;
        await proof.query("INSERT INTO owner_proof.inventory_generations VALUES($1,$2,DEFAULT)",[anchor,generation]);
      }
      if(command==="bind") {
        assert.ok(/^[1-9][0-9]*$/.test(id));
        const {rows:[subject]}=await app.query("SELECT password_hash FROM users WHERE id=$1 AND is_active FOR SHARE",[id]);
        assert.ok(subject,"Active account required");
        await proof.query("INSERT INTO owner_proof.inventory_subjects(anchor,account_id,credential_version) VALUES($1,$2,$3)",[anchor,id,credential(subject.password_hash)]);
      }
    }
    await proof.query("INSERT INTO owner_proof.inventory_events(anchor,action,account_id,generation) VALUES($1,$2,$3,$4)",[anchor,command,id??null,generation]);
    // Persist a held target first. An external failure then leaves no subject
    // authority, and this target continues refusing replay.
    await app.query("COMMIT"); await proof.query("COMMIT");
    console.log(JSON.stringify({command,target:a.datname,generation}));
  }
} catch (error) {
  await app.query("ROLLBACK").catch(()=>{}); await proof.query("ROLLBACK").catch(()=>{});
  console.error(error.message); process.exitCode=1;
} finally {
  await app.end().catch(()=>{}); await proof.end().catch(()=>{});
}
