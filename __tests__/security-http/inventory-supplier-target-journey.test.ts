import {randomUUID} from "node:crypto";
import {chromium, type Browser, type BrowserContext} from "playwright";
import {beforeAll, afterAll, expect, it} from "vitest";
import {staffAccessFixture} from "./_staff-access-server";
import {INVENTORY_PROCUREMENT_SQL} from "../../lib/inventory-domain/schema-proposal";
import {INVENTORY_CUSTODY_SQL} from "../../lib/inventory-domain/custody-schema-proposal";
import {INVENTORY_SUPPLIER_FINANCE_SQL} from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import {INVENTORY_COMMAND_LIFECYCLE_SQL} from "../../lib/inventory-domain/command-lifecycle-schema-proposal";
import {INVENTORY_SUPPLIER_TRANSPORT_SQL} from "../../lib/inventory-domain/supplier-transport-schema-proposal";
import {INVENTORY_SUPPLIER_NUMBER_SQL} from "../../lib/inventory-domain/supplier-number-schema-proposal";
import {valuationSnapshot} from "../../lib/inventory-domain/procurement";
import {REFERENCE_PROTOCOL, type ReferenceInput, type ReferenceAuthority} from "../../lib/inventory-reference-protocol";
import {INVENTORY_SUPPLIER_DOCUMENTS_SQL} from "../../lib/inventory-domain/supplier-document-schema-proposal";
import type {SupplierDocument} from "../../lib/inventory-domain/supplier-documents";
import {supplierDocumentPermissions} from "../../lib/inventory-domain/supplier-document-actions";
import {SUPPLIER_PROTOCOL} from "../../lib/inventory-supplier-protocol";

let f:Awaited<ReturnType<typeof staffAccessFixture>>, browser:Browser, owner:BrowserContext, doctor:BrowserContext;
let doctorAccount:number, doctorParty:number, supplier:number, patient:number, visit:number;
const k=randomUUID, proc="/api/inventory/procurement", suppliers="/api/inventory/supplier-commands";
async function post(who:BrowserContext, path:string, data:object, expected?:number) {
  const r=await who.request.post(path,{headers:{Origin:f.origin},data});
  const body=await r.text();
  if(expected) expect(r.status(),body).toBe(expected);
  else expect(r.ok(),body).toBe(true);
  return body?JSON.parse(body):null;
}
async function get(who:BrowserContext,path:string) {
  const r=await who.request.get(path); const body=await r.text(); expect(r.status(),body).toBe(200); return JSON.parse(body);
}
const inventory=(who:BrowserContext,command:string,body:object,key=k())=>post(who,proc,{command,operationKey:key,...body});
const proposals=[INVENTORY_PROCUREMENT_SQL,INVENTORY_CUSTODY_SQL,INVENTORY_SUPPLIER_FINANCE_SQL,INVENTORY_COMMAND_LIFECYCLE_SQL,INVENTORY_SUPPLIER_TRANSPORT_SQL,INVENTORY_SUPPLIER_NUMBER_SQL,INVENTORY_SUPPLIER_DOCUMENTS_SQL];
beforeAll(async()=>{
  f=await staffAccessFixture({inventoryTarget:true});
  for(const sql of proposals) await f.db.query(sql);
  await f.inventoryOperator("bind",f.owner.id);
  const employee=await f.addStaff("doctor","dentist","Synthetic treating doctor");
  doctorAccount=employee.id;
  const party=async(kind:string,name:string)=>(await f.db.query("INSERT INTO parties(kind,name) VALUES($1,$2) RETURNING id",[kind,name])).rows[0].id;
  doctorParty=await party("doctor","Synthetic treating doctor");
  await f.db.query("UPDATE users SET party_id=$1 WHERE id=$2",[doctorParty,employee.id]);
  supplier=await party("supplier","Synthetic P36 company");
  patient=(await f.db.query("INSERT INTO patients(patient_number,full_name) VALUES('SYN-INV-P36','Synthetic fixture patient') RETURNING id")).rows[0].id;
  visit=(await f.db.query("INSERT INTO visits(patient_name,patient_id,doctor_id,status) VALUES('Synthetic fixture patient',$1,$2,'completed') RETURNING id",[patient,doctorParty])).rows[0].id;
  await f.db.query("INSERT INTO settings(key,value) VALUES('finance.rate.SAR','500') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value");
  await f.db.query("INSERT INTO cashier_shifts(opened_by,opening_yer,opening_sar,opening_usd) SELECT $1,50000,0,0 WHERE NOT EXISTS(SELECT FROM cashier_shifts WHERE status='open')",[f.owner.username]);
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
  owner=await f.signIn(browser,f.owner.username); doctor=await f.signIn(browser,employee.username);
},180000);
afterAll(async()=>{try{await browser?.close();}finally{await f?.close();}});

it("P36 uses real target-bound commands for 150/148 cartridges, two supplier invoices and a 50,000 YER payment",async()=>{
  const lookup=await get(owner,proc+"?view=reference-setup");
  const authority:ReferenceAuthority=lookup.authority;
  expect(authority.realmId).toMatch(/^[a-f0-9-]{36}$/);
  async function ref(input:ReferenceInput) {
    const intent={protocol:REFERENCE_PROTOCOL,authority,nonce:k(),input};
    await post(owner,proc,{command:"reference.admit",intent});
    return (await post(owner,proc,{command:"reference.execute",intent})).result;
  }
  const reason="Synthetic P36 target-bound first use", store="store-"+k(), transit="transit-"+k(), custody="custody-"+k();
  const itemId=Number((await ref({action:"item.create",name:"Synthetic P36 cartridges",category:"anesthesia",baseUnit:"cartridge",basePrecision:0,minLevel:"0",note:"",reason})).id);
  await ref({action:"unit.revise",itemId,expectedVersion:1,enteredUnit:"box",factor:"50",enteredPrecision:0,basePrecision:0,reason});
  await ref({action:"policy.revise",expectedVersion:0,limitMinor:150000,reason});
  for(const [kind,id] of [["store",store],["transit",transit],["custody",custody]] as const)
    await ref({action:"location.create",id,label:"Synthetic "+kind,kind,doctorPartyId:kind==="custody"?doctorParty:null,reason});
  const conversion={itemId,version:2,baseUnit:"cartridge",enteredUnit:"box",baseUnitsPerEnteredUnit:"50",enteredPrecision:0,basePrecision:0};
  const value=(purpose:"invoice_valuation"|"approval_estimate",amountMinor:number)=>valuationSnapshot({purpose,currency:"SAR",amountMinor,rateToBase:"500",capturedAt:"2026-10-14T01:00:00Z",sourceRef:"P36 published example rate"});
  const req={id:k(),version:1,branchId:"clinic",requestedBy:doctorAccount,reason,proposedSupplierPartyId:supplier,value:{currency:"SAR",amountMinor:30000},lines:[{id:k(),itemId,quantity:"3",conversion}]};
  await inventory(doctor,"request.submit",{document:req});
  await inventory(owner,"request.approve",{approval:{requestId:req.id,version:1,decisions:[{lineId:req.lines[0].id,quantity:"3",reason}],valuation:value("approval_estimate",30000)}});
  const price={state:"known",currency:"SAR",unitPriceMinor:10000,reason};
  const order={id:k(),version:1,branchId:"clinic",supplierPartyId:supplier,currency:"SAR",shippingMinor:0,discountMinor:0,lines:[{id:k(),itemId,kind:"stock",quantity:"3",conversion,price,trackLot:true,requiresExpiry:true,minimumShelfLifeDays:30,sources:[{id:k(),requestId:req.id,requestLineId:req.lines[0].id,baseQuantity:"150"}]}]};
  await inventory(owner,"order.issue",{document:order});
  const stock=async()=>Number((await f.db.query("SELECT COALESCE(SUM(CASE WHEN kind='out' THEN -ABS(qty) ELSE qty END),0) AS v FROM inventory_movements WHERE item_id=$1",[itemId])).rows[0].v);
  expect(await stock()).toBe(0);
  async function receiveAndPost(boxes:number,expectedStock:number){
    const receiptLine=k(), quantity=String(boxes),key=k();
    const receipt={id:k(),version:1,orderId:order.id,orderVersion:1,branchId:"clinic",supplierPartyId:supplier,actualArrivalDate:"2026-10-14",lines:[{orderLineId:order.lines[0].id,arrivedQuantity:quantity,portions:[{id:receiptLine,quantity,disposition:"accepted",lotCode:"SYN-"+k(),expiryDate:"2035-11-01",locationId:store,damaged:false,reason}]}]};
    await inventory(owner,"receipt.post",{document:receipt},key); await inventory(owner,"receipt.post",{document:receipt},key);
    expect(await stock()).toBe(expectedStock);
    const invoiceLine=k(), invoice={id:k(),version:1,orderId:order.id,orderVersion:1,branchId:"clinic",supplierPartyId:supplier,currency:"SAR",invoiceNumber:"SYN-"+k(),invoiceDate:"2026-10-14",missingNumberReason:null,shippingMinor:0,discountMinor:0,valuation:value("invoice_valuation",boxes*10000),lines:[{id:invoiceLine,orderLineId:order.lines[0].id,quantity,price,receiptAllocations:[{id:k(),invoiceLineId:invoiceLine,receiptLineId:receiptLine,baseQuantity:String(boxes*50)}]}]};
    await inventory(owner,"invoice.match",{document:invoice});
    const view=await get(owner,suppliers+"?orderId="+order.id), row=view.invoices.find((x:{invoiceId:string})=>x.invoiceId===invoice.id);
    const intent={protocol:SUPPLIER_PROTOCOL,authority:view.authority,action:"post",nonce:k(),input:{invoiceId:invoice.id,expectedVersion:row.version,expectedDigest:row.digest,reason}};
    const admission=await post(owner,suppliers,{command:"supplier.admit",intent});
    await post(owner,suppliers,{command:"supplier.admit",intent:{...intent,nonce:k(),authority:{...view.authority,subjectId:k()}}},403);
    const ack=await post(owner,suppliers,{command:"supplier.execute",admission});
    expect((await post(owner,suppliers,{command:"supplier.execute",admission})).status).toBe("committed");
    const lot=(await f.db.query("SELECT id FROM stock_lots WHERE receipt_line_id=$1",[receiptLine])).rows[0].id;
    return {payable:Number(ack.result.payableId),lot,admission,intent,invoiceId:invoice.id,invoiceNumber:invoice.invoiceNumber,lineId:invoiceLine,receiptLineId:receiptLine};
  }
  const first=await receiveAndPost(2,100);
  const cash={category:"supplier",partyId:supplier,payableId:first.payable,amount:"50000",currency:"YER"};
  const quote=await post(owner,"/api/expenses/quote",cash);
  expect(quote.quote.payable.settledMinor).toBe(10000);
  const expected={paymentExchangeRate:1,payableExchangeRate:500,payableSettledMinor:10000,payableRemainingBeforeMinor:20000};
  await post(owner,"/api/expenses",{...cash,expected},201);
  await post(owner,"/api/expenses",{...cash,expected},409);
  const second=await receiveAndPost(1,150);
  const transfer={id:k(),fromLocationId:store,toLocationId:custody,transitLocationId:transit,reason,lines:[{id:k(),lotId:first.lot,quantity:"2"}]};
  await inventory(owner,"custody.dispatch",{transfer});
  await inventory(doctor,"custody.acknowledge",{acknowledgement:{id:k(),transferId:transfer.id,reason,lines:[{lineId:transfer.lines[0].id,acceptedQuantity:"2",returnedQuantity:"0"}]}});
  const usage={id:k(),usageKey:k(),locationId:custody,lotId:first.lot,kind:"consumed",quantity:"2",quantityState:"confirmed",patientId:String(patient),visitId:String(visit),reason};
  const useKey=k();await inventory(doctor,"custody.consume",{usage},useKey);await inventory(doctor,"custody.consume",{usage},useKey);
  expect(await stock()).toBe(148);
  const final=await get(owner,suppliers+"?orderId="+order.id);
  expect(final.invoices.map((i:{effectiveMinor:number})=>i.effectiveMinor).sort()).toEqual([10000,20000]);
  expect(final.invoices.reduce((n:number,i:{settledMinor:number})=>n+i.settledMinor,0)).toBe(10000);
  expect((await f.db.query("SELECT COUNT(*)::int AS count,SUM(amount_minor)::int AS cash FROM expenses WHERE party_id=$1",[supplier])).rows[0]).toEqual({count:1,cash:50000});
  const page=await owner.newPage();await page.goto("/inventory/suppliers");await page.getByText("فواتير الموردين",{exact:true}).first().waitFor();
  await page.getByRole("combobox").first().waitFor();
  await f.inventoryOperator("rotate");
  const newer=await get(owner,suppliers+"?orderId="+order.id);
  expect(newer.authority.realmId).toBe(authority.realmId);expect(newer.authority.executionEpochId).not.toBe(authority.generation);
  expect((await post(owner,suppliers,{command:"supplier.execute",admission:first.admission})).status).toBe("committed");
  // The complete P36 figures are verified above before independent return/advance documents.
  const staff=await f.addStaff("admin","supplier-finance","Synthetic supplier document operator");
  await f.inventoryOperator("bind",staff.id);
  const finance=await f.signIn(browser,staff.username);
  const beforeGrant=await get(finance,suppliers+"?orderId="+order.id);
  expect(beforeGrant.documentActions).toEqual([]);
  const rights=await get(owner,"/api/staff-access/"+staff.id);
  const grant=await owner.request.patch("/api/staff-access/"+staff.id,{headers:{Origin:f.origin},data:{expectedRevision:rights.revision,
    grants:Object.fromEntries(Object.values(supplierDocumentPermissions).map(key=>[key,true])),reason:"Synthetic independently scoped supplier documents"}});
  expect(grant.status(),await grant.text()).toBe(200);
  const financeView=await get(finance,suppliers+"?orderId="+order.id);
  expect(financeView.documentActions.sort()).toEqual(Object.keys(supplierDocumentPermissions).sort());
  const document=(kind:keyof typeof supplierDocumentPermissions,invoiceId:string,fields:Omit<SupplierDocument,"kind"|"id"|"invoiceId"|"authority"|"reason">):SupplierDocument=>({id:k(),kind,invoiceId,reason,authority:financeView.authority,...fields});
  const send=(d:SupplierDocument,status=201)=>post(finance,suppliers,{command:d.kind,document:d},status);
  const advance=await post(owner,"/api/expenses",{category:"supplier",partyId:supplier,amount:"400",currency:"SAR",prepayment:true,prepaymentReason:"Synthetic advance before next settlement"},201);
  const cashCount=async()=>(await f.db.query("SELECT COUNT(*)::int n FROM expenses WHERE party_id=$1",[supplier])).rows[0].n;
  expect(await cashCount()).toBe(2);
  const supplierPage=await finance.newPage();
  await supplierPage.goto("/inventory/suppliers");
  const invoiceCard=supplierPage.locator("article").filter({hasText:second.invoiceNumber});
  await invoiceCard.getByLabel("مستند المورد").selectOption("supplier.advance.apply");
  await invoiceCard.getByLabel("المصدر").selectOption(String(advance.id));
  await invoiceCard.getByLabel("المبلغ بعملة الفاتورة").fill("50");
  await invoiceCard.getByLabel("سبب العملية").fill(reason);
  const reply=supplierPage.waitForResponse(r=>r.url().endsWith(suppliers) && r.request().method()==="POST");
  await invoiceCard.getByRole("button",{name:"تأكيد المستند",exact:true}).click();
  const response=await reply;
  expect(response.status(),await response.text()).toBe(201);
  const allocate:SupplierDocument=response.request().postDataJSON().document;
  expect(allocate).toMatchObject({kind:"supplier.advance.apply",invoiceId:second.invoiceId,amountMinor:5000,expenseId:advance.id,expectedRemainingMinor:10000});
  const applied=await response.json();expect(applied.nativeMinor).toBe(5000);expect(await send(allocate)).toEqual(applied);
  await send({...allocate,id:k(),amountMinor:10000,expectedRemainingMinor:5000},409);
  expect(await cashCount()).toBe(2);
  const ret=document("supplier.return.stock",first.invoiceId,{lineId:first.lineId,receiptLineId:first.receiptLineId,quantity:"10"});
  const moved=await send(ret);expect(moved.nativeMinor).toBe(2000);expect(await stock()).toBe(138);expect(await send(ret)).toEqual(moved);
  await send({...ret,id:k(),quantity:"99"},409);
  const credit=document("supplier.return.credit",first.invoiceId,{returnId:ret.id,expectedRemainingMinor:10000});
  const credited=await send(credit);expect(credited.nativeMinor).toBe(2000);expect(await send(credit)).toEqual(credited);
  await send({...credit,id:k(),expectedRemainingMinor:8000},409);expect(await cashCount()).toBe(2);
  const original=(await f.db.query("SELECT id FROM expenses WHERE payable_id=$1 AND reversal_of_id IS NULL",[first.payable])).rows[0].id;
  const reversal=document("supplier.payment.reverse",first.invoiceId,{expenseId:original});
  const reversed=await send(reversal);expect(reversed.sourceExpenseId).toBe(original);expect(await send(reversal)).toEqual(reversed);
  await send({...reversal,id:k()},409);
  expect(await cashCount()).toBe(3);expect(await stock()).toBe(138);
  const settled=await get(finance,suppliers+"?orderId="+order.id);
  expect(settled.invoices.map((r:{effectiveMinor:number,settledMinor:number})=>[r.effectiveMinor,r.settledMinor]).sort()).toEqual([[10000,5000],[18000,0]]);
  expect((await f.db.query("SELECT count(*)::int n FROM inventory_supplier_documents")).rows[0].n).toBe(4);
  if(process.env.SUPPLIER_PREVIOUS_STANDALONE){
    const pending=await post(owner,suppliers,{command:"supplier.admit",intent:{...first.intent,nonce:k(),authority:newer.authority}});
    const competitor={...first.intent,nonce:k(),authority:newer.authority};
    const denied=await post(owner,suppliers,{command:"supplier.admit",intent:competitor});
    expect(denied).toMatchObject({status:"rejected",code:"supplier_invoice_intent_pending"});
    const retired=await post(owner,suppliers,{command:"supplier.admit",intent:{...second.intent,nonce:k(),authority:newer.authority}});
    expect((await post(owner,suppliers,{command:"supplier.retire",admission:retired,reason})).status).toBe("retired");
    await f.restoredSupplierServers(proposals,process.env.SUPPLIER_PREVIOUS_STANDALONE,async ({restoredOrigin,previousOrigin,restoredPool,prepare,bind})=>{
      const relative=suppliers+"?orderId="+order.id;
      expect((await owner.request.get(previousOrigin+relative)).status()).not.toBe(200);
      expect((await owner.request.get(restoredOrigin+relative)).status()).toBe(503);
      expect((await restoredPool.query("SELECT count(*)::int n FROM supplier_invoice_postings")).rows[0].n).toBe(2);
      await prepare();
      expect((await owner.request.get(restoredOrigin+relative)).status()).toBe(503);
      await bind(f.owner.id);
      const restored=await get(owner,restoredOrigin+relative);
      expect(restored.authority.realmId).not.toBe(newer.authority.realmId);
      expect(restored.authority.subjectId).not.toBe(newer.authority.subjectId);
      expect(restored.authority.executionEpochId).not.toBe(newer.authority.executionEpochId);
      for(const [command,admission] of [["supplier.execute",first.admission],["supplier.execute",retired],["supplier.execute",pending],["supplier.retire",pending]]){
        const res=await owner.request.post(restoredOrigin+suppliers,{headers:{Origin:restoredOrigin},data:{command,admission,reason}});
        expect(res.status(),await res.text()).toBe(403);
      }
      expect(restored.invoices.map((r:{effectiveMinor:number,settledMinor:number})=>[r.effectiveMinor,r.settledMinor]).sort()).toEqual([[10000,5000],[18000,0]]);
      for(const row of restored.invoices)expect(row).toMatchObject({canPost:false,canCancel:false});
      const sourceBlock=await owner.request.post(restoredOrigin+suppliers,{headers:{Origin:restoredOrigin},data:{command:"supplier.admit",intent:{...first.intent,nonce:k(),authority:restored.authority}}});
      expect(await sourceBlock.json()).toMatchObject({status:"rejected",code:"supplier_invoice_intent_pending"});
      const expenses=await restoredPool.query("SELECT currency, array_agg(amount_minor::text ORDER BY id) AS amounts FROM expenses WHERE party_id=$1 GROUP BY currency ORDER BY currency",[supplier]);
      expect(expenses.rows).toEqual([{currency:"SAR",amounts:["40000"]},{currency:"YER",amounts:["50000","-50000"]}]);
      await bind(staff.id);
      const replay=await finance.request.post(restoredOrigin+suppliers,{headers:{Origin:restoredOrigin},data:{command:ret.kind,document:ret}});
      expect(replay.status()).toBe(403);
    });
  }
  await finance.close();
  await f.revokeOwner();
  expect((await owner.request.get(suppliers+"?orderId="+order.id)).status()).toBe(503);
},180000);
