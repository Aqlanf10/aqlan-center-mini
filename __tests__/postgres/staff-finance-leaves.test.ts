import {afterAll,beforeAll,expect,it,vi} from "vitest";
import {randomUUID} from "node:crypto";
import {NextRequest} from "next/server";
import {assertRealPostgresUrl,dropPublicSchema,stubPostgresEnv} from "./_setup";
import {bindTestStaffOwner} from "./_staff-owner-proof";
import type {SessionPayload} from "../../lib/auth";
vi.mock("server-only",()=>({}));
let actor:SessionPayload;
vi.mock("../../lib/session",async original=>({...await original<typeof import("../../lib/session")>(),requireSession:async()=>actor}));
assertRealPostgresUrl();stubPostgresEnv();
const db=await import("../../lib/db");
const {sessionCredentialVersion}=await import("../../lib/auth");
const payable=await import("../../app/api/payables/route"), parties=await import("../../app/api/parties/route");
const party=await import("../../app/api/parties/[id]/route"),service=await import("../../app/api/services/route");
const prices=await import("../../app/api/services/prices/route"),provisional=await import("../../app/api/services/provisional/route");
const fx=await import("../../app/api/finance/fx/route"),commission=await import("../../app/api/finance/commissions/route");
const overrides=await import("../../app/api/finance/commission-overrides/route"),reconcile=await import("../../app/api/finance/reconciliation/route");
const req=(method="GET",body?:object,url="http://localhost")=> new Request(url,{method,...(body&&{headers:{"content-type":"application/json"},body:JSON.stringify(body)})});
let employee:number,doctor:number,other:number,supplier:number;
async function grant(keys:string[]) {
  const permissions=Object.fromEntries(keys.map(key=>[key,true]));
  await db.getPool().query("UPDATE users SET staff_access=$2 WHERE id=$1",[employee,JSON.stringify({revision:1,overrides:permissions,delegable:[]})]);
  actor={role:"assistant",userId:employee,username:"fin-leaf-employee",expiresAt:Date.now()+3600000,credentialVersion:sessionCredentialVersion("synthetic-hash"),staffAccessOverrides:permissions};
}
beforeAll(async()=>{
  vi.stubEnv("SESSION_SECRET","synthetic-fin-leaf-signed-request");
  await dropPublicSchema(process.env.DATABASE_URL!);await db.ensureSchema();
  const {rows:[owner]}=await db.getPool().query("INSERT INTO users(username,role,password_hash,display_name) VALUES('fin-leaf-owner','admin','synthetic-hash','Synthetic owner') RETURNING id");
  bindTestStaffOwner(owner.id,sessionCredentialVersion("synthetic-hash"));
  for(const [name,kind] of [["Synthetic doctor","doctor"],["Other synthetic doctor","doctor"],["Synthetic supplier","supplier"]]){
    const {rows:[p]}=await db.getPool().query("INSERT INTO parties(name,kind) VALUES($1,$2) RETURNING id",[name,kind]);
    if(kind==="supplier")supplier=p.id;else if(!doctor)doctor=p.id;else other=p.id;
  }
  const {rows:[e]}=await db.getPool().query("INSERT INTO users(username,role,password_hash,display_name,party_id) VALUES('fin-leaf-employee','assistant','synthetic-hash','Synthetic employee',$1) RETURNING id",[doctor]);
  employee=e.id;
});
afterAll(async()=>{await db.resetPoolForTesting();vi.unstubAllEnvs();});
it("keeps a prior supplier-directory grant separate from balances and obligations, records one authorized payable and rolls back if audit fails",async()=>{
  await grant(["finance.suppliers.view"]);
  expect(await (await parties.GET(req())).json()).toEqual(expect.arrayContaining([{id:supplier,name:"Synthetic supplier",kind:"supplier",isActive:true}]));
  expect((await payable.GET(req())).status).toBe(403);
  const bill={partyId:supplier,description:"Declared synthetic expense liability",amount:"200",currency:"YER"};
  expect((await payable.POST(req("POST",bill))).status).toBe(403);
  await grant(["finance.suppliers.view","finance.payables.view","finance.payables.record"]);
  const result=await payable.POST(req("POST",bill));expect(result.status,await result.clone().text()).toBe(201);
  expect((await payable.GET(req("GET",undefined,"http://localhost?partyId="+supplier))).status).toBe(200);
  await db.getPool().query(`CREATE FUNCTION test_fail_leaf_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='payable.create' THEN RAISE EXCEPTION 'synthetic receipt outage'; END IF; RETURN NEW; END$$;
    CREATE TRIGGER test_fail_leaf_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_fail_leaf_audit()`);
  try{expect((await payable.POST(req("POST",bill))).status).toBe(500);}
  finally{await db.getPool().query("DROP TRIGGER test_fail_leaf_audit ON audit_log; DROP FUNCTION test_fail_leaf_audit()");}
  expect((await db.getPool().query("SELECT id FROM payables WHERE party_id=$1",[supplier])).rowCount).toBe(1);
  const stale=actor;await grant([]);actor=stale;
  expect((await payable.POST(req("POST",bill))).status).toBe(403);
});
it("creates and prices services only under separate live grants, while party management cannot change commission rates",async()=>{
  await grant(["finance.service-prices.view","finance.parties.manage"]);
  expect((await service.GET(req())).status).toBe(200);expect((await service.POST(req("POST",{name:"Synthetic service",price:"2"}))).status).toBe(403);
  expect((await provisional.POST()).status).toBe(403);
  expect((await party.PATCH(req("PATCH",{commissionPercent:20}),{params:Promise.resolve({id:String(doctor)})})).status).toBe(403);
  const made=await parties.POST(req("POST",{kind:"supplier",name:"Synthetic supplier "+randomUUID()}));expect(made.status,await made.clone().text()).toBe(201);
  await grant(["finance.service-prices.view","finance.service-prices.edit","finance.parties.manage","finance.commissions.manage-rates"]);
  const created=await service.POST(req("POST",{name:"Synthetic fee "+randomUUID(),price:"123"}));expect(created.status,await created.clone().text()).toBe(201);
  const output=await created.json();const id=output.id??output.service?.id;
  const batch=await prices.POST(req("POST",{entries:[{id,price:"126"}]}));expect(batch.status,await batch.clone().text()).toBe(200);
  expect((await party.PATCH(req("PATCH",{commissionPercent:20,reason:"Prospective approved rate"}),{params:Promise.resolve({id:String(doctor)})})).status).toBe(200);
});
it("isolates own commissions to the live doctor link and honors independent FX, reconciliation and terms grants",async()=>{
  await grant(["finance.commissions.view-own"]);
  const own=await commission.GET(req());expect(own.status,await own.clone().text()).toBe(200);
  const report=await own.json();expect(report.isPersonalOnly).toBe(true);expect(report.rows.every((r:{doctorId:number})=>r.doctorId===doctor)).toBe(true);
  const foreign=await commission.GET(req("GET",undefined,"http://localhost?detail=1&doctorId="+other));
  if(foreign.status===200)expect((await foreign.json()).lines.every((line:{doctorId:number})=>line.doctorId===doctor)).toBe(true);else expect(foreign.status).toBe(403);
  expect((await overrides.GET(req())).status).toBe(403);
  expect((await fx.GET(req())).status).toBe(403);expect((await reconcile.GET(new NextRequest("http://localhost"))).status).toBe(403);
  await grant(["finance.reconciliation.view","finance.fx.manage"]);
  expect((await reconcile.GET(new NextRequest("http://localhost"))).status).toBe(200);
  const outlook=await fx.GET(req());expect(outlook.status,await outlook.clone().text()).toBe(200);
  const result=await fx.POST(req("POST",{currency:"SAR"}));expect(result.status).toBe(409);
  await db.getPool().query("UPDATE users SET party_id=NULL WHERE id=$1",[employee]);
  await grant(["finance.commissions.view-own"]);expect((await commission.GET(req())).status).toBe(403);
});
