import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureSchema, getPool, resetPoolForTesting } from "../../lib/db";
import { validatePostgresTestTarget } from "./_safe-target";

let client: Client;
let owned: { name: string; oid: string; owner: string } | undefined;
const envKeys = ["DATABASE_URL", "SKIP_SEED", "DB_POOL_MAX", "SESSION_SECRET"] as const;
const env = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const raw = '{"canViewAllAppointments":false,"canViewXrays":false,"opaque":{"num":123456789012345678901234567890,"x":true}}';

beforeAll(async () => {
  process.env.SESSION_SECRET = "synthetic-contact-test-secret-".repeat(3);
  const target = validatePostgresTestTarget(process.env);
  client = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await client.connect();
  const name = `aqlan_contact_edit_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await client.query("SELECT datname AS name, oid::text,datdba::text AS owner FROM pg_database WHERE datname=$1", [name]);
  if (!identity || identity.name !== name) throw new Error("Owned contact edit fixture unavailable.");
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
      if (!row || !/^aqlan_contact_edit_[a-f0-9]{32}$/.test(owned.name) || row.name !== owned.name || row.oid !== owned.oid || row.owner !== owned.owner) {
        throw new Error("Profile audit fixture identity changed, cleanup refused.");
      }
      await client.query(`DROP DATABASE "${owned.name}"`);
    }
  } finally {
    await client?.end();
    for (const key of envKeys) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  }
});

import { editReceptionPatientName, parseNameEdit } from "../../lib/reception-patient-name";
import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { parseDoctorPermissions } from "../../lib/doctor-permissions";

async function nameFixture() {
  const username=`contact_${randomUUID()}`;
  const u=(await getPool().query("INSERT INTO users(username,display_name,password_hash,role,permissions) VALUES($1,'Synthetic desk','synthetic-no-login','reception',$2) RETURNING id",[username,JSON.stringify({canEditPatientName:true,canCollectPayments:false})])).rows[0];
  const p=(await getPool().query("INSERT INTO patients(patient_number,full_name,phone,medical_alert,note) VALUES($1,'Synthetic patient','123','Synthetic clinical alert','Synthetic clinical note') RETURNING id",[`C-${randomUUID()}`])).rows[0];
  const session:SessionPayload={userId:u.id,username,role:"reception",expiresAt:Date.now()+60000,credentialVersion:sessionCredentialVersion("synthetic-no-login")};
  return {id:p.id,session};
}
const patient=async(id:number)=>(await getPool().query("SELECT full_name,phone,medical_alert,note,patient_number FROM patients WHERE id=$1",[id])).rows[0];
const audit=async(id:number)=>(await getPool().query("SELECT details,actor,summary,source_ip,user_agent FROM audit_log WHERE action='patient.update' AND entity_id=$1",[String(id)])).rows;
it("defaults new authority off without changing the doctor's legacy defaults",()=>{
  expect(parseDoctorPermissions(null,"reception").canEditPatientName).toBe(false);
  expect(parseDoctorPermissions('{"canEditPatientContact":true}',"reception").canEditPatientName).toBe(false);
  expect(parseDoctorPermissions(null,"doctor").canEditPatient).toBe(true);
  expect(parseDoctorPermissions('{"canEditPatient":false}',"doctor").canEditPatient).toBe(false);
  expect(parseDoctorPermissions('{"canEditPatientName":true}',"reception").canEditPatientName).toBe(true);
});
it("accepts an exact name-only contract and rejects non-name fields without issuing requests",()=>{
 const valid={expected:{fullName:"Synthetic patient"},changes:{fullName:"Synthetic edited"}};
 expect(parseNameEdit(valid)).toEqual(valid);
 for(const field of ["phone","patientNumber","medicalAlert","note"]){
   expect(parseNameEdit({...valid,changes:{...valid.changes,[field]:"synthetic"}})).toBeNull();
   expect(parseNameEdit({...valid,expected:{...valid.expected,[field]:"synthetic"}})).toBeNull();
 }
 expect(parseNameEdit({...valid,changes:{}})).toBeNull();
 expect(parseNameEdit({...valid,changes:{fullName:123}})).toBeNull();
 expect(parseNameEdit({...valid,extra:true})).toBeNull();
});
const communicationState=async(id:number)=>{
 const tables=["patient_contact_consents","appointments","message_deliveries"];
 const result:Record<string,unknown>={};
 for(const table of tables) result[table]=(await getPool().query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE patient_id=$1 ORDER BY id`,[id])).rows;
 return result;
};
it("saves only name, atomically audits categories, and leaves clinical data and no-op unchanged",async()=>{
 const {id,session}=await nameFixture();const before=await patient(id);
 await getPool().query("INSERT INTO patient_contact_consents(patient_id,channel,granted,source,recorded_by) VALUES($1,'whatsapp',true,'in_person','synthetic')",[id]);
 await getPool().query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time,reminder_sent_at) VALUES($1,CURRENT_DATE+1,'10:00',NOW())",[id]);
 await getPool().query("INSERT INTO message_deliveries(patient_id,channel,counterpart,body,status,purpose) VALUES($1,'whatsapp','123','Synthetic historical record','sent','reminder')",[id]);
 const communicationBefore=await communicationState(id);
 const input=parseNameEdit({expected:{fullName:before.full_name},changes:{fullName:"Synthetic edited"}})!;
 const saved=await editReceptionPatientName(session,id,input);
 expect(saved.fullName).toBe("Synthetic edited");expect(Object.keys(saved).sort()).toEqual(["fullName","id","patientNumber"]);
 expect(await patient(id)).toEqual({...before,full_name:"Synthetic edited"});
 expect(await communicationState(id)).toEqual(communicationBefore);
 const events=await audit(id);expect(events).toHaveLength(1);expect(events[0].actor).toBe(`user:${session.userId}`);expect(events[0].summary).toBe("تعديل بيانات مريض");expect(events[0].source_ip).toBeNull();expect(events[0].user_agent).toBeNull();
 expect(events[0].details).toEqual({operation:"reception-name",actorUserId:session.userId,fields:["fullName"],categories:["identity"]});
 await editReceptionPatientName(session,id,parseNameEdit({expected:{fullName:saved.fullName},changes:{fullName:saved.fullName}})!);
 expect(await audit(id)).toHaveLength(1);
 await editReceptionPatientName(session,id,parseNameEdit({expected:{fullName:saved.fullName},changes:{fullName:before.full_name}})!);
 expect(await patient(id)).toEqual(before);expect(await audit(id)).toHaveLength(2);expect(await communicationState(id)).toEqual(communicationBefore);
});
it("rolls back an ordinary authorized edit on synthetic audit-storage failure",async()=>{
 const {id,session}=await nameFixture();const before=await patient(id);
 await getPool().query(`CREATE FUNCTION synthetic_name_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.details->>'operation'='reception-name' THEN RAISE EXCEPTION 'synthetic name audit failure'; END IF; RETURN NEW; END $$`);
 await getPool().query("CREATE TRIGGER synthetic_name_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_name_audit_failure()");
 try {await expect(editReceptionPatientName(session,id,parseNameEdit({expected:{fullName:before.full_name},changes:{fullName:"Synthetic rollback"}})!)).rejects.toThrow("synthetic name audit failure");expect(await patient(id)).toEqual(before);expect(await audit(id)).toHaveLength(0);}
 finally {await getPool().query("DROP TRIGGER synthetic_name_audit_failure ON audit_log");await getPool().query("DROP FUNCTION synthetic_name_audit_failure()");}
});
