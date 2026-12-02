import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll,beforeAll,expect,it } from "vitest";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { valuationSnapshot } from "../../lib/inventory-domain/procurement";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import { INVENTORY_STOCK_SQL } from "../../lib/inventory-domain/stock-schema-proposal";
import { staffAccessFixture } from "./_staff-access-server";

let f:Awaited<ReturnType<typeof staffAccessFixture>>,browser:Browser,owner:BrowserContext,operator:BrowserContext;
let doctorParty:number;
const store="movement-store";
beforeAll(async()=>{
  const old=process.env.INVENTORY_INTEGRATION_ENABLED;
  process.env.INVENTORY_INTEGRATION_ENABLED="true";
  try{f=await staffAccessFixture();}finally{if(old===undefined)delete process.env.INVENTORY_INTEGRATION_ENABLED;else process.env.INVENTORY_INTEGRATION_ENABLED=old;}
  await f.db.query(INVENTORY_PROCUREMENT_SQL);
  await f.db.query(INVENTORY_CUSTODY_SQL);
  await f.db.query(INVENTORY_STOCK_SQL);
  await f.db.query(INVENTORY_SUPPLIER_FINANCE_SQL);
  await f.db.query("INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES($1,'clinic',$1,'store')",[store]);
  doctorParty=(await f.db.query("INSERT INTO parties(name,kind) VALUES('Movement doctor','doctor') RETURNING id")).rows[0].id;
  const user=await f.addStaff("reception","operator","مسؤول صرف تجريبي");
  browser=await chromium.launch({headless:true,executablePath:process.env.INVENTORY_CHROMIUM_EXECUTABLE||undefined});
  owner=await f.signIn(browser,f.owner.username);operator=await f.signIn(browser,user.username);
});
afterAll(async()=>{await browser?.close();await f?.close();});
const post=(actor:BrowserContext,path:string,data:unknown)=>actor.request.post(path,{headers:{Origin:f.origin},data});
const issue=(actor:BrowserContext,itemId:number,qty:number,extra:object={})=>
  post(actor,`/api/inventory/${itemId}/movements`,{kind:"out",issueId:randomUUID(),qty,reason:"Recorded synthetic consumption",...extra});
const control=(actor:BrowserContext,itemId:number,lotId:string,data:object)=>
  post(actor,`/api/inventory/${itemId}/stock`,{lotId,locationId:store,...data});
async function item(name:string){
  return (await f.db.query("INSERT INTO inventory_items(name,category,unit,min_level,created_by) VALUES($1,'material','piece',0,$2) RETURNING id",[name,f.owner.username])).rows[0].id as number;
}
// These are preserved opening movements with explicitly reconciled unknown source history.
async function lot(itemId:number,code:string,qty:number,expiry:string,status="accepted",unitCost:number|null=null){
  const movement=(await f.db.query("INSERT INTO inventory_movements(item_id,kind,qty,expiry_date,reason,created_by,unit_cost_minor) VALUES($1,'in',$2,$3,'Preserved opening fixture',$4,$5) RETURNING id",[itemId,qty,expiry,f.owner.username,unitCost])).rows[0].id;
  const id=randomUUID();
  const snapshot={source:"legacy_reconciliation",requiresExpiry:true,conversion:{itemId,version:1,enteredUnit:"box",baseUnit:"piece",baseUnitsPerEnteredUnit:"50",enteredPrecision:0,basePrecision:0}};
  await f.db.query("INSERT INTO stock_lots(id,item_id,location_id,movement_id,lot_code,expiry_date,status,cost_status,cost_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,'missing',$8)",[id,itemId,store,movement,code,expiry,status,snapshot]);
  await f.db.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",[randomUUID(),movement,id,store,qty]);
  return id;
}
async function visit(itemId:number,quantity:number){
  const patientId=(await f.db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic movement patient') RETURNING id",[randomUUID()])).rows[0].id as number;
  const serviceId=(await f.db.query("INSERT INTO services(name,category,price_minor,price_configured,is_active) VALUES($1,'filling',10000,TRUE,TRUE) RETURNING id",["Movement "+randomUUID()])).rows[0].id as number;
  await f.db.query("INSERT INTO service_materials(service_id,item_id,qty_per_unit,created_by) VALUES($1,$2,$3,$4)",[serviceId,itemId,quantity,f.owner.username]);
  const visitId=(await f.db.query("INSERT INTO visits(patient_id,patient_name,doctor_id,diagnosis) VALUES($1,'Synthetic movement patient',$2,'Synthetic diagnosis') RETURNING id",[patientId,doctorParty])).rows[0].id as number;
  await f.db.query("INSERT INTO visit_procedures(visit_id,service_id,doctor_id,tooth_code,quantity,unit_price_minor) VALUES($1,$2,$3,11,1,10000)",[visitId,serviceId,doctorParty]);
  return {patientId,visitId,serviceId};
}
async function issued(itemId:number){
  return (await f.db.query("SELECT a.lot_id AS lot,a.qty::int AS qty FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id WHERE m.item_id=$1 AND m.kind='out' ORDER BY m.id,a.qty",[itemId])).rows;
}
const sign=(visitId:number)=>post(owner,`/api/visits/${visitId}/clinical`,{action:"sign"});
it("P05/P13 manual FEFO issues across exact eligible lots and replays the one stable request",async()=>{
  const stock=await item("P05/P13 material");
  const late=await lot(stock,"later",147,"2099-10-01");
  const early=await lot(stock,"first",3,"2099-01-01");
  const id=randomUUID();
  const first=await issue(owner,stock,2,{issueId:id});
  expect(first.status(),await first.text()).toBe(201);
  expect((await first.json()).balance).toBe(148);
  const again=await issue(owner,stock,2,{issueId:id});
  expect(again.status()).toBe(201);expect((await again.json()).movement.id).toBe((await first.json()).movement.id);
  const changed=await issue(owner,stock,3,{issueId:id});
  expect(changed.status()).toBe(409);
  expect((await issue(operator,stock,4)).status()).toBe(201);
  expect(await issued(stock)).toEqual([{lot:early,qty:2},{lot:early,qty:1},{lot:late,qty:3}]);
});
it("P14 both ordinary issue and signed visit refuse expiry, quarantine and a recalled balance despite clinic total",async()=>{
  const stock=await item("P14 blocked lot");
  await lot(stock,"expired",20,"2020-01-01");await lot(stock,"quarantined",30,"2090-04-02","quarantined");
  const recalled=await lot(stock,"recall",50,"2090-01-01");
  const recall=await control(owner,stock,recalled,{command:"recall",reason:"Manufacturer recall"});
  expect(recall.status(),await recall.text()).toBe(201);
  await lot(stock,"valid",1,"2085-01-01");
  const ref=await visit(stock,2);
  const manual=await issue(operator,stock,2);expect(manual.status(),await manual.text()).toBe(409);
  expect((await manual.json()).code).toBe("insufficient_valid_stock");
  const signed=await sign(ref.visitId);expect(signed.status(),await signed.text()).toBe(409);
  expect((await signed.json()).code).toBe("insufficient_valid_stock");
  expect(await issued(stock)).toEqual([]);
  expect((await f.db.query("SELECT signed_at,invoice_id FROM visits WHERE id=$1",[ref.visitId])).rows[0]).toEqual({signed_at:null,invoice_id:null});
});
it("P25/P42 confirms service use manually, signs the visit and replays without another stock issue",async()=>{
  const stock=await item("P25 service confirmation"),source=await lot(stock,"service",8,"2099-01-01"),ref=await visit(stock,3);
  const result=await issue(operator,stock,3,ref);expect(result.status(),await result.text()).toBe(201);
  const signed=await sign(ref.visitId);expect(signed.status(),await signed.text()).toBe(200);
  const verified=await issue(owner,stock,3,ref);expect(verified.status(),await verified.text()).toBe(201);
  expect(await issued(stock)).toEqual([{lot:source,qty:3}]);
  expect((await f.db.query("SELECT visit_id,service_id,patient_id,doctor_party_id FROM inventory_stock_issues WHERE item_id=$1",[stock])).rows[0])
    .toEqual({visit_id:ref.visitId,service_id:ref.serviceId,patient_id:ref.patientId,doctor_party_id:doctorParty});
  const conflicting=await issue(owner,stock,2,ref);expect(conflicting.status()).toBe(409);
});
it("P25 concurrent operators compete for the last quantity and preserve the balance",async()=>{
  const stock=await item("P25 concurrent"),source=await lot(stock,"race",3,"2099-01-01"),ref=await visit(stock,2);
  const responses=await Promise.all([issue(operator,stock,2,ref),sign(ref.visitId)]);
  // A short NOWAIT refusal is retryable and cannot publish partial signing effects.
  expect(responses.some(r=>r.ok())).toBe(true);
  if(!responses[1].ok())expect((await sign(ref.visitId)).ok()).toBe(true);
  if(!responses[0].ok())expect((await issue(operator,stock,2,ref)).ok()).toBe(true);
  const last=await Promise.all([issue(owner,stock,1),issue(operator,stock,1)]);
  expect(last.map(r=>r.status()).sort()).toEqual([201,409]);
  expect(await issued(stock)).toEqual([{lot:source,qty:2},{lot:source,qty:1}]);
});
it("P27 refuses a stale count, applies a current count to its own lot exactly once",async()=>{
  const stock=await item("P27 stocktake"),source=await lot(stock,"count",10,"2099-01-01");
  const id=randomUUID();
  expect((await control(owner,stock,source,{command:"count.open",id})).status()).toBe(201);
  expect((await issue(operator,stock,2)).status()).toBe(201);
  const count={command:"count.finish",id,reason:"Physical count",quantity:"7"};
  const stale=await control(owner,stock,source,count);
  expect(stale.status(),await stale.text()).toBe(409);expect((await stale.json()).code).toBe("stale_count");
  count.id=randomUUID();
  expect((await control(owner,stock,source,{command:"count.open",id:count.id})).status()).toBe(201);
  const saved=await control(owner,stock,source,count);expect(saved.status(),await saved.text()).toBe(201);
  expect((await (await control(owner,stock,source,count)).json()).movementId).toBe((await saved.json()).movementId);
  expect((await f.db.query("SELECT qty::int AS qty FROM inventory_movements WHERE item_id=$1 AND kind='adjust'",[stock])).rows).toEqual([{qty:-1}]);
});
it("P28/P29 disposes from the explicitly approved lot, blocks recalled material and returns actual trace plus old-history limits",async()=>{
  const stock=await item("P28 named waste"),early=await lot(stock,"early",5,"2096-01-01"),late=await lot(stock,"late",12,"2099-01-01");
  const data={id:randomUUID(),quantity:"3",reason:"Damaged specified package"};
  expect((await control(owner,stock,late,{...data,command:"waste.approve"})).status()).toBe(201);
  expect((await control(owner,stock,late,{...data,command:"waste.execute"})).status()).toBe(409);
  expect((await control(operator,stock,early,{...data,command:"waste.execute"})).status()).toBe(409);
  const waste=await control(operator,stock,late,{...data,command:"waste.execute"});expect(waste.status(),await waste.text()).toBe(201);
  expect(await issued(stock)).toEqual([{lot:late,qty:3}]);
  const ref=await visit(stock,1);const signed=await sign(ref.visitId);expect(signed.status(),await signed.text()).toBe(200);
  expect((await control(operator,stock,early,{command:"recall",reason:"Alert"})).status()).toBe(403);
  expect((await control(owner,stock,early,{command:"recall",reason:"Manufacturer alert"})).status()).toBe(201);
  expect((await issue(operator,stock,1)).status()).toBe(201);
  const read=await owner.request.get(`/api/inventory/${stock}/stock`);expect(read.status()).toBe(200);
  const trace=await read.json();expect(trace.historicalTraceIncomplete).toBe(true);
  expect(trace.lots).toContainEqual(expect.objectContaining({id:early,recalled:true}));
  expect(trace.movements).toContainEqual(expect.objectContaining({lot_id:early,visit_id:ref.visitId,patient_id:ref.patientId}));
  expect(await issued(stock)).toEqual([{lot:late,qty:3},{lot:early,qty:1},{lot:late,qty:1}]);
});

it("P40 opens without consumption, then decomposes one kit once into separately traced components conserving its actual WAC",async()=>{
  const stock=await item("P40 kit"),source=await lot(stock,"kit",1,"2099-01-01","accepted",3000);
  const small=await item("P40 small components"),large=await item("P40 large components");
  for(const id of [small,large])await f.db.query("INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'piece','piece',1,0,0)",[id]);
  const data={id:randomUUID(),packageRef:"Manufacturer package 14",quantity:"1",reason:"Open manufacturer kit"};
  const opened=await control(operator,stock,source,{...data,command:"package.open"});
  expect(opened.status(),await opened.text()).toBe(201);expect(await issued(stock)).toEqual([]);
  const components=[{itemId:small,unitVersion:1,quantity:"5",valueMinor:1000,lotCode:"small",expiryDate:"2098-01-01"},
    {itemId:large,unitVersion:1,quantity:"4",valueMinor:2000,lotCode:"large",expiryDate:"2098-01-01"}];
  const split={...data,command:"kit.decompose",components};
  expect((await control(operator,stock,source,split)).status()).toBe(403);
  expect((await control(owner,stock,source,{...split,components:[components[0],{...components[1],valueMinor:2500}]})).status()).toBe(409);
  expect(await issued(stock)).toEqual([]);
  const posted=await control(owner,stock,source,split);
  expect(posted.status(),await posted.text()).toBe(201);expect((await posted.json()).outputs).toHaveLength(2);
  expect((await (await control(owner,stock,source,split)).json()).outputs).toEqual((await posted.json()).outputs);
  expect(await issued(stock)).toEqual([{lot:source,qty:1}]);
  expect((await f.db.query("SELECT item_id,qty::int AS qty,(qty*unit_cost_minor)::int AS value FROM inventory_movements WHERE item_id=ANY($1::int[]) ORDER BY item_id",[[small,large]])).rows).toEqual([{item_id:small,qty:5,value:1000},{item_id:large,qty:4,value:2000}]);
  expect((await issue(operator,stock,1)).status()).toBe(409);
  expect((await issue(operator,small,2)).status()).toBe(201);
});

it("P39 prices real 6/120 cones, 10/200 points, 1/10 wires and a cheap package after extending exact pieces against immutable SAR quotes",async()=>{
  const supplier=(await f.db.query("INSERT INTO parties(name,kind) VALUES('P39 signed quotation supplier','supplier') RETURNING id")).rows[0].id;
  const requester=(await f.db.query("SELECT id FROM users WHERE username LIKE '%-operator'")).rows[0].id;
  await f.db.query("INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,created_by) VALUES($1,'clinic',1,'YER',1000000,$2)",[randomUUID(),f.owner.id]);
  const cmd=(a:BrowserContext,command:string,fields:object)=>post(a,"/api/inventory/procurement",{command,operationKey:randomUUID(),...fields});
  for(const [name,pieces,quote,used,expected] of [["gutta",120,6000,6,300],["paper",200,2000,10,100],["wire",10,8000,1,800],["cheap",1000,1,1000,1]] as const){
    const itemId=await item("P39 "+name);
    const conversion={itemId,version:1,enteredUnit:"box",baseUnit:"piece",baseUnitsPerEnteredUnit:String(pieces),enteredPrecision:0,basePrecision:0};
    await f.db.query("INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'box','piece',$2,0,0)",[itemId,pieces]);
    const line={id:randomUUID(),itemId,quantity:"1",conversion};
    const req={id:randomUUID(),version:1,branchId:"clinic",requestedBy:requester,reason:"P39 "+name,proposedSupplierPartyId:supplier,value:{currency:"YER",amountMinor:10000},lines:[line]};
    const submitted=await cmd(operator,"request.submit",{document:req});expect(submitted.status(),await submitted.text()).toBe(201);
    const approved=await cmd(owner,"request.approve",{approval:{requestId:req.id,version:1,decisions:[{lineId:line.id,quantity:"1",reason:"Approve P39"}],
      valuation:valuationSnapshot({purpose:"approval_estimate",currency:"YER",amountMinor:10000,rateToBase:"1",capturedAt:"2026-10-14T00:00:00Z",sourceRef:"P39"})}});
    expect(approved.status(),await approved.text()).toBe(200);
    const orderLine={id:randomUUID(),itemId,kind:"stock",quantity:"1",conversion,price:{state:"known",currency:"SAR",unitPriceMinor:quote,reason:"Supplier quote"},trackLot:true,requiresExpiry:true,minimumShelfLifeDays:30,
      sources:[{id:randomUUID(),requestId:req.id,requestLineId:line.id,baseQuantity:String(pieces)}]};
    const order={id:randomUUID(),version:1,branchId:"clinic",supplierPartyId:supplier,currency:"SAR",shippingMinor:0,discountMinor:0,lines:[orderLine]};
    const ordered=await cmd(owner,"order.issue",{document:order});expect(ordered.status(),await ordered.text()).toBe(201);
    const receipt={id:randomUUID(),version:1,orderId:order.id,orderVersion:1,branchId:"clinic",supplierPartyId:supplier,actualArrivalDate:"2026-10-14",
      lines:[{orderLineId:orderLine.id,arrivedQuantity:"1",portions:[{id:randomUUID(),quantity:"1",disposition:"accepted",lotCode:"P39-"+name,expiryDate:"2099-01-01",locationId:store,damaged:false,reason:"Inspected"}]}]};
    const received=await cmd(owner,"receipt.post",{document:receipt});expect(received.status(),await received.text()).toBe(201);
    const consumed=await issue(operator,itemId,used);expect(consumed.status(),await consumed.text()).toBe(201);
    const body=await consumed.json();expect(body.balance).toBe(pieces-used);
    const url=`/api/inventory/${itemId}/stock?movement=${body.movement.id}`;
    const prices=await owner.request.get(url);expect(prices.status(),await prices.text()).toBe(200);
    expect((await prices.json()).allocations[0].native).toMatchObject({state:"estimated",currency:"SAR",amountMinor:expected,sourceAmountMinor:quote,pricedQuantityAtoms:pieces*1000});
    expect((await operator.request.get(url)).status()).toBe(403);
  }
});
