import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import type { SessionPayload } from "../../lib/auth";
import { schedulingKeys as key } from "../../lib/staff-access-clinical-full";

vi.mock("server-only", () => ({}));
let actor: SessionPayload;
vi.mock("../../lib/session", async load => ({
  ...await load<typeof import("../../lib/session")>(), requireSession: async () => actor,
}));
assertRealPostgresUrl(); stubPostgresEnv();
const db = await import("../../lib/db");
const { sessionCredentialVersion } = await import("../../lib/auth");
const blocks = await import("../../app/api/provider-blocks/route");
const block = await import("../../app/api/provider-blocks/[id]/route");
const notice = await import("../../app/api/display/notice/route");
const recall = await import("../../app/api/recall/route");

const accounts = new Map<string, { id: number; party: number | null }>();
let doctor: number, other: number;
function request(method: string, path: string, data?: object) {
  return new Request("http://localhost" + path, { method,
    ...(data && { body: JSON.stringify(data), headers: { "Content-Type": "application/json" } }) });
}
async function login(role: string, overrides: Record<string, boolean> = {}) {
  const user = accounts.get(role)!;
  await db.getPool().query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1", [user.id,
    JSON.stringify({ revision: 1, overrides, delegable: [] })]);
  actor = { role, userId: user.id, username: "schedule-" + role, partyId: user.party,
    expiresAt: Date.now() + 3600000, credentialVersion: sessionCredentialVersion("test-hash"), staffAccessOverrides: overrides };
}
beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "synthetic-clinic-schedule-test-key");
  await dropPublicSchema(process.env.DATABASE_URL!); await db.ensureSchema();
  const pool = db.getPool();
  const { rows } = await pool.query<{ id: number }>("INSERT INTO parties (name,kind) VALUES ('Synthetic A','doctor'),('Synthetic B','doctor') RETURNING id");
  doctor = rows[0].id; other = rows[1].id;
  for (const role of ["owner", "admin", "reception", "doctor"]) {
    const { rows: [user] } = await pool.query<{ id: number }>("INSERT INTO users(username,role,password_hash,display_name,party_id) VALUES ($1,$2,'test-hash','Synthetic',$3) RETURNING id",
      ["schedule-"+role, role === "owner" ? "admin" : role, role === "doctor" ? doctor : null]);
    accounts.set(role, { id: user.id, party: role === "doctor" ? doctor : null });
  }
  bindTestStaffOwner(accounts.get("owner")!.id, sessionCredentialVersion("test-hash"));
});
afterAll(async () => { await db.resetPoolForTesting(); vi.unstubAllEnvs(); });

it("keeps doctor reads within the current calendar and rechecks individual block grants after an earlier admission", async () => {
  const send = (providerId: number) => blocks.POST(request("POST", "/api/provider-blocks", { providerId,
    startsAt: "2031-02-07T12:00:00Z", endsAt: "2031-02-07T14:00:00Z", reason: "synthetic leave" }));
  await login("admin");
  const initial = await send(other); expect(initial.status).toBe(201);
  const saved = await initial.json(); expect(saved.overlappingAppointments).toBe(0);
  await login("doctor");
  const filtered = await blocks.GET(request("GET", "/api/provider-blocks?date=2031-02-07"));
  expect(await filtered.json()).toEqual({ doctors: [{ id: doctor, name: "Synthetic A" }], blocks: [], canManage: false });
  expect((await send(doctor)).status).toBe(403);
  await login("doctor", { [key.manageBlocks]: true });
  const owned = await send(doctor); expect(owned.status).toBe(201);
  expect((await send(other)).status).toBe(400);
  expect((await block.DELETE(request("DELETE", "/"), { params: Promise.resolve({ id: saved.id }) })).status).toBe(404);
  await login("admin", { [key.manageBlocks]: false }); actor = { ...actor, staffAccessOverrides: {} };
  expect((await send(other)).status).toBe(403);
  expect((await block.DELETE(request("DELETE", "/"), { params: Promise.resolve({ id: saved.id }) })).status).toBe(403);
  expect((await db.listProviderBlocks(other, "2031-02-07"))).toHaveLength(1);
});

it("preserves a stale notice decision and rolls back the setting on an audit failure", async () => {
  await login("reception");
  const before = await (await notice.GET()).json();
  const change = (on: boolean, expectedVersion: string | null) => notice.PATCH(request("PATCH", "/", { on, expectedVersion }));
  const set = await change(!before.on, before.version); expect(set.status).toBe(200);
  const after = await set.json();
  expect((await change(before.on, before.version)).status).toBe(409);
  const pool = db.getPool();
  await pool.query("CREATE FUNCTION refuse_notice_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='display.delay_notice' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_notice_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_notice_audit()");
  try {
    expect((await change(before.on, after.version)).status).toBe(500);
    expect((await (await notice.GET()).json()).on).toBe(after.on);
  } finally { await pool.query("DROP TRIGGER refuse_notice_audit ON audit_log"); }
  await login("reception", { [key.toggle]: false });
  expect((await (await notice.GET()).json()).canEdit).toBe(false);
  expect((await change(before.on, after.version)).status).toBe(403);
});

it("restricts recall before list limits and records only an in-scope first follow-up", async () => {
  const pool = db.getPool();
  const { rows } = await pool.query<{id:number}>("INSERT INTO patients (patient_number,full_name) VALUES ('SYN111','Synthetic own'),('SYN222','Synthetic other') RETURNING id");
  const { rows: appt } = await pool.query<{id:number}>("INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, status) VALUES($1,$3,CURRENT_DATE-2,'10:00','no_show'),($2,$4,CURRENT_DATE-2,'11:00','no_show') RETURNING id",
    [rows[0].id, rows[1].id, doctor, other]);
  await login("doctor", { [key.contact]: true });
  const feed = await (await recall.GET(request("GET","/"))).json();
  expect(feed.missed.map((v:{id:number}) => v.id)).toEqual([appt[0].id]);
  expect(feed.canRecord).toBe(true);
  const mark = (id:number) => recall.POST(request("POST","/",{kind:"missed",id}));
  expect((await mark(appt[1].id)).status).toBe(404);
  expect((await mark(appt[0].id)).status).toBe(200);
  expect((await pool.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE action='recall.contact' AND entity_id=$1",[String(appt[0].id)])).rows[0].n).toBe(1);
  await login("reception", { "appointments.create": false });
  expect((await (await recall.GET(request("GET","/"))).json()).canRecord).toBe(false);
});

it("protects ordinary reminder, no-show, past close and delete including rollback when deletion auditing fails", async () => {
  const appointments = await import("../../app/api/appointments/[id]/route");
  const pool = db.getPool();
  const {rows:[p]} = await pool.query<{id:number}>("INSERT INTO patients (patient_number,full_name) VALUES('SYNCLOSE','Synthetic lifecycle') RETURNING id");
  const {rows:[a]} = await pool.query<{id:number; day:string}>("INSERT INTO appointments (patient_id,doctor_id,scheduled_date,scheduled_time,status) VALUES($1,$2,CURRENT_DATE-2,'10:15','booked') RETURNING id,scheduled_date::text AS day",[p.id,doctor]);
  const ctx = { params: Promise.resolve({ id:String(a.id) }) };
  const patch = (action:string, data:object={}) => appointments.PATCH(request("PATCH","/",{ action, ...data }),ctx);
  const remove = () => appointments.DELETE(request("DELETE","/",{reason:"synthetic"}),ctx);
  const snapshot = { patientId:p.id, patientName:"Synthetic lifecycle",patientPhone:null,scheduledDate:a.day,scheduledTime:"10:15",status:"booked" };
  await login("admin",{[key.reminder]:false,[key.closePast]:false,"appointments.cancel":false,[key.delete]:false});
  actor = {...actor,staffAccessOverrides:{}};
  expect((await patch("reminded",{snapshot})).status).toBe(403);
  expect((await patch("no_show")).status).toBe(403);
  expect((await patch("close_done")).status).toBe(403);
  expect((await remove()).status).toBe(403);
  await login("reception", { [key.delete]:true });
  expect((await patch("reminded",{snapshot})).status).toBe(200);
  await pool.query("CREATE FUNCTION refuse_appt_delete_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='appointment.delete' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_appt_delete_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_appt_delete_audit()");
  try {
    expect((await remove()).status).toBe(500);
    expect((await db.getAppointment(a.id))?.status).toBe("booked");
  } finally { await pool.query("DROP TRIGGER refuse_appt_delete_audit ON audit_log"); }
  expect((await patch("close_no_show")).status).toBe(200);
  expect((await db.getAppointment(a.id))?.status).toBe("no_show");
  expect((await remove()).status).toBe(200);
  expect(await db.getAppointment(a.id)).toBeNull();
});

it("keeps administrative family edits independent of the recorded guarantor and current family authority", async () => {
  const families = await import("../../app/api/families/route");
  const family = await import("../../app/api/families/[id]/route");
  const guarantor = await import("../../app/api/families/[id]/guarantor/route");
  const { familyKeys } = await import("../../lib/staff-family-policy");
  await login("reception", { [familyKeys.guarantor]:false });
  const create = await families.POST(request("POST","/",{name:"Synthetic household",members:[],guarantor:{kind:"none"}}));
  expect(create.status).toBe(201);
  const created = await create.json(), ctx = {params:Promise.resolve({id:String(created.id)})};
  expect((await family.PATCH(request("PATCH","/", {name:"Synthetic revised"}),ctx)).status).toBe(200);
  expect((await guarantor.PUT(request("PUT","/", {kind:"external",name:"Synthetic contact"}),ctx)).status).toBe(403);
  await login("reception", { [familyKeys.manage]:false }); actor={...actor,staffAccessOverrides:{}};
  expect((await family.PATCH(request("PATCH","/", {name:"Stale family write"}),ctx)).status).toBe(403);
  expect((await db.getPatientFamilyRecord(created.id))?.name).toBe("Synthetic revised");
});

it("filters the queue by the current clinician and rechecks movement, creation, deletion and patient scope at write time", async () => {
  const live = await import("../../app/api/visits/route");
  const visit = await import("../../app/api/visits/[id]/route");
  const { visitKeys } = await import("../../lib/staff-visit-policy");
  const create = (patientName:string, doctorId:number, extra={}) => live.POST(request("POST","/",{patientName, doctorId, note:"synthetic intake note",...extra}));
  await login("doctor");
  expect((await create("Synthetic unrelated walk-in",other)).status).toBe(404);
  const pool = db.getPool();
  const {rows:[privateFile]} = await pool.query<{id:number}>("INSERT INTO patients (patient_number,full_name,phone) VALUES ('SYNWALK','Synthetic existing record','777123456') RETURNING id");
  const byPhone = await create("Synthetic matching walk-in",doctor,{patientPhone:"777123456"});
  const matchingId = (await byPhone.json()).id;
  const byPhoneContext = {params:Promise.resolve({id:String(matchingId)})};
  expect((await visit.PATCH(request("PATCH","/",{action:"open_file"}),byPhoneContext)).status).toBe(404);
  expect(await db.getVisitOwner(matchingId)).toEqual({found:true,patientId:null});
  expect(await db.getPatient(privateFile.id)).not.toBeNull();
  const own = await create("Synthetic clinician walk-in",doctor); expect(own.status).toBe(201);
  const ownId = (await own.json()).id;
  await login("admin"); const outside=await create("Synthetic other queue",other); expect(outside.status).toBe(201);
  const otherId=(await outside.json()).id;
  await login("doctor",{[visitKeys.notes]:false});
  const queue=await (await live.GET(request("GET","/"))).json();
  expect(queue.find((row:{id:number})=>row.id===ownId).note).toBeNull();
  expect(queue.some((row:{id:number})=>row.id===otherId)).toBe(false);
  const ctx = {params:Promise.resolve({id:String(ownId)})};
  await login("admin",{[visitKeys.move]:false,[visitKeys.remove]:false,[visitKeys.create]:false});
  actor={...actor, staffAccessOverrides:{}};
  expect((await create("Stale walk-in",doctor)).status).toBe(403);
  expect((await visit.PATCH(request("PATCH","/",{action:"call",chair:1}),ctx)).status).toBe(403);
  expect((await visit.DELETE(request("DELETE","/",{reason:"synthetic"}),ctx)).status).toBe(403);
  await login("admin");
  expect((await visit.PATCH(request("PATCH","/",{action:"call",chair:1}),ctx)).status).toBe(200);
  await pool.query("CREATE FUNCTION refuse_visit_delete_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='visit.delete' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_visit_delete_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_visit_delete_audit()");
  try {
    expect((await visit.DELETE(request("DELETE","/",{reason:"synthetic"}),ctx)).status).toBe(500);
    expect((await db.getVisitOwner(ownId)).found).toBe(true);
  } finally { await pool.query("DROP TRIGGER refuse_visit_delete_audit ON audit_log"); }
});

it("checks both locked files, retains the numbered confirmation, redacts counts and rolls back destructive actions when auditing fails", async () => {
  const { maintenanceKeys: keys } = await import("../../lib/staff-patient-maintenance-policy");
  const merge = await import("../../app/api/patients/[id]/merge/route");
  const file = await import("../../app/api/patients/[id]/route");
  const pool = db.getPool();
  const {rows: patients} = await pool.query<{id:number;patient_number:string}>("INSERT INTO patients(patient_number,full_name,medical_alert) VALUES ('SYNMAINA','Synthetic original','sensitive'),('SYNMAINB','Synthetic duplicate',NULL),('SYNMAINC','Synthetic third',NULL) RETURNING id,patient_number");
  const [original, duplicate, third] = patients;
  const context = (id:number) => ({params:Promise.resolve({id:String(id)})});
  const remove = (confirmation:string) => file.DELETE(request("DELETE","/",{confirmPatientNumber:confirmation}),context(third.id));
  const join = () => merge.POST(request("POST","/",{duplicatePatientNumber:duplicate.patient_number,confirmDuplicateNumber:duplicate.patient_number}),context(original.id));
  await login("admin",{[keys.remove]:false,[keys.merge]:false});
  actor={...actor,staffAccessOverrides:{}};
  expect((await join()).status).toBe(403);
  expect((await remove(third.patient_number)).status).toBe(403);
  await pool.query("INSERT INTO visits(patient_name,doctor_id,patient_id) VALUES('Synthetic scoped patient',$1,$2)",[doctor,original.id]);
  await login("doctor",{[keys.merge]:true,[keys.remove]:true});
  expect((await join()).status).toBe(404);
  expect((await remove(third.patient_number)).status).toBe(404);
  await login("admin",{"finance.patient-ledger.view":false,"clinical.vitals.view":false});
  expect((await remove("wrong-number")).status).toBe(400);
  await pool.query("CREATE FUNCTION refuse_maintenance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('patient.delete','patient.merge') THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_maintenance_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_maintenance_audit()");
  try {
    expect((await join()).status).toBe(500);
    expect((await remove(third.patient_number)).status).toBe(500);
    expect((await pool.query("SELECT id FROM patients WHERE id=ANY($1::int[])",[patients.map(row=>row.id)])).rowCount).toBe(3);
  } finally { await pool.query("DROP TRIGGER refuse_maintenance_audit ON audit_log"); }
  const done=await join(); expect(done.status).toBe(200);
  expect(await done.json()).toMatchObject({moved:{},patient:{id:original.id,medicalAlert:null}});
  expect((await remove(third.patient_number)).status).toBe(200);
  expect((await pool.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE action='patient.merge' AND entity_id=$1",[String(original.id)])).rows[0].n).toBe(1);
  expect((await pool.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE action='patient.delete' AND entity_id=$1",[String(third.id)])).rows[0].n).toBe(1);
});

it("keeps waiting roster, slot facts, contact events and contact writes inside current authority", async () => {
  const list = await import("../../app/api/waiting-list/route");
  const row = await import("../../app/api/waiting-list/[id]/route");
  const {waitingRosterKeys: keys} = await import("../../lib/staff-waiting-roster-policy");
  const pool=db.getPool();
  const {rows:[mine,foreign]} = await pool.query<{id:number}>("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYNWL1','Synthetic own waiting',$1),('SYNWL2','Synthetic outside waiting',$2) RETURNING id",[doctor,other]);
  await login("doctor");
  const put=(patientId:number, doctorId?:number)=>list.POST(request("POST","/",{patientId,doctorId}));
  expect((await put(mine.id,other)).status).toBe(403);
  const own=await put(mine.id); expect(own.status).toBe(201);
  const ownEntry=await own.json(); expect(ownEntry.doctorId).toBe(doctor);
  await login("admin");
  const otherEntry=await (await put(foreign.id,other)).json();
  const {rows:[slot]}=await pool.query<{id:number}>("INSERT INTO appointments(patient_id,doctor_id,scheduled_date,scheduled_time,duration_minutes,status) VALUES($1,$2,'2030-01-16','11:15',75,'booked') RETURNING id",[foreign.id,other]);
  const ctx=(id:number)=>({params:Promise.resolve({id:String(id)})});
  const contact=()=>row.PATCH(request("PATCH","/",{action:"contact",outcome:"no_answer"}),ctx(ownEntry.id));
  await login("doctor",{[keys.contact]:false});
  expect((await row.GET(request("GET","/"),ctx(otherEntry.id))).status).toBe(404);
  const response=await list.GET(request("GET","/?date=2030-01-16&time=11:15&withHistory=1&appointmentId="+slot.id)); expect(response.status).toBe(200);
  const feed=await response.json(); expect(feed.entries.map((e:{id:number})=>e.id)).toEqual([ownEntry.id]);
  expect(feed.slot).toMatchObject({doctorId:null,durationMinutes:30});
  actor={...actor,staffAccessOverrides:{}};
  expect((await contact()).status).toBe(403);
  await login("reception",{[keys.view]:false});
  actor={...actor,staffAccessOverrides:{}};
  expect((await list.GET(request("GET","/"))).status).toBe(403);
  expect((await row.GET(request("GET","/"),ctx(ownEntry.id))).status).toBe(403);
  expect((await contact()).status).toBe(403);
  await login("reception");
  await pool.query("CREATE FUNCTION refuse_waiting_contact_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='waiting_list.contact' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_waiting_contact_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_waiting_contact_audit()");
  try {
    expect((await contact()).status).toBe(500);
    expect((await db.getWaitingEntry(ownEntry.id))?.status).toBe("waiting");
    expect(await db.listWaitingContactEvents(ownEntry.id)).toEqual([]);
  } finally { await pool.query("DROP TRIGGER refuse_waiting_contact_audit ON audit_log"); }
  expect((await contact()).status).toBe(200);
  expect((await (await row.GET(request("GET","/"),ctx(ownEntry.id))).json()).events).toHaveLength(1);
});

it("revalidates clinical root-canal reads and writes before replay or audit and guards the same patient", async () => {
  const endo=await import("../../app/api/patients/[id]/endo/route");
  const crown=await import("../../app/api/patients/[id]/endo/[treatmentId]/crown/route");
  const {careKeys}=await import("../../lib/staff-care-policy");
  const pool=db.getPool();
  const {rows:[p]}=await pool.query<{id:number}>("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYNENDO2','Synthetic patient',$1) RETURNING id",[doctor]);
  const {rows:[c]}=await pool.query<{id:number}>("INSERT INTO clinical_cases(patient_id,specialty,title,created_by) VALUES($1,'endodontics','Synthetic case','synthetic') RETURNING id",[p.id]);
  const ctx={params:Promise.resolve({id:String(p.id)})};
  const open=()=>endo.POST(request("POST","/",{caseId:c.id,toothCode:36}),ctx);
  await login("admin",{[careKeys.endoDocument]:false}); actor={...actor,staffAccessOverrides:{}};
  expect((await open()).status).toBe(403);
  expect((await pool.query("SELECT id FROM endo_treatments WHERE patient_id=$1",[p.id])).rowCount).toBe(0);
  await login("doctor");
  const made=await open(); expect(made.status).toBe(201);
  const tx=await made.json();
  const crownCtx={params:Promise.resolve({id:String(p.id),treatmentId:String(tx.id)})};
  await login("doctor",{[careKeys.endoView]:false}); actor={...actor,staffAccessOverrides:{}};
  expect((await endo.GET(request("GET","/"),ctx)).status).toBe(403);
  expect((await crown.PATCH(request("PATCH","/",{crownRequired:true}),crownCtx)).status).toBe(403);
  await login("reception");
  expect((await (await endo.GET(request("GET","/"),ctx)).json()).treatments).toHaveLength(1);
  expect((await open()).status).toBe(403);
  expect((await pool.query("SELECT id FROM audit_log WHERE action='endo.open' AND entity_id=$1",[String(p.id)])).rowCount).toBe(1);
});

it("replays a scoped specialty case once and refuses stale case and problem revisions", async () => {
  const cases=await import("../../app/api/patients/[id]/cases/route");
  const problems=await import("../../app/api/patients/[id]/problems/route");
  const oneCase=await import("../../app/api/cases/[id]/route");
  const problem=await import("../../app/api/problems/[id]/route");
  const {careKeys:k}=await import("../../lib/staff-care-policy");
  const pool=db.getPool();
  const {rows:[p]}=await pool.query<{id:number}>("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYNCASE2','Synthetic case patient',$1) RETURNING id",[doctor]);
  const ctx=(id:number)=>({params:Promise.resolve({id:String(id)})});
  const open=(title:string,assignee=doctor)=>{
    const req=request("POST","/",{title,specialty:"endodontics",responsiblePartyId:assignee});
    req.headers.set("Idempotency-Key","case:synthetic-key");
    return cases.POST(req,ctx(p.id));
  };
  await login("doctor");
  expect((await open("Synthetic root canal",other)).status).toBe(403);
  const first=await open("Synthetic root canal"); expect(first.status).toBe(201);
  const existing=await first.json();
  expect((await (await open("Synthetic root canal")).json()).id).toBe(existing.id);
  expect((await open("Changed intent")).status).toBe(409);
  await login("doctor",{[k.caseCreate]:false});actor={...actor,staffAccessOverrides:{}};
  expect((await open("Synthetic root canal")).status).toBe(403);
  await login("doctor");
  const transition=(state:string)=>oneCase.PATCH(request("PATCH","/",{status:state,expectedVersion:existing.version}),ctx(existing.id));
  expect((await transition("waiting")).status).toBe(200);
  expect((await transition("active")).status).toBe(409);
  const added=await problems.POST(request("POST","/",{label:"Synthetic problem",caseId:existing.id}),ctx(p.id));
  expect(added.status).toBe(201); const saved=await added.json();
  const update=(status:string)=>problem.PATCH(request("PATCH","/",{status,expectedVersion:saved.version}),ctx(saved.id));
  expect((await update("resolved")).status).toBe(200); expect((await update("active")).status).toBe(409);
  await login("admin",{[k.problemsView]:false,[k.caseStatus]:false});actor={...actor,staffAccessOverrides:{}};
  expect((await problems.GET(request("GET","/"),ctx(p.id))).status).toBe(403);
  const composite=await cases.GET(request("GET","/"),ctx(p.id));
  expect(composite.status).toBe(200);expect((await composite.json()).problems).toEqual([]);
  expect((await transition("active")).status).toBe(403);
  expect((await pool.query("SELECT id FROM audit_log WHERE action='case.create' AND entity_id=$1",[String(p.id)])).rowCount).toBe(1);
});
