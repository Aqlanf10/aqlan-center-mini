import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { beforeAll, afterAll, expect, it } from "vitest";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { staffAccessFixture } from "./_staff-access-server";

let fixture: Awaited<ReturnType<typeof staffAccessFixture>>, browser: Browser;
const endpoint = "/api/inventory/procurement";
const location = "synthetic-custody-" + randomUUID();
const lotId = randomUUID();
let itemId: number;
beforeAll(async () => {
  // This suite belongs to the inventory opt-in command. Only the private child
  // app uses this flag. Its accounts, authority, stock and database are discarded.
  const previous = process.env.INVENTORY_INTEGRATION_ENABLED;
  process.env.INVENTORY_INTEGRATION_ENABLED = "true";
  try { fixture = await staffAccessFixture(); } finally {
    if (previous === undefined) delete process.env.INVENTORY_INTEGRATION_ENABLED;
    else process.env.INVENTORY_INTEGRATION_ENABLED = previous;
  }
  browser = await chromium.launch({headless:true,executablePath:process.env.INVENTORY_CHROMIUM_EXECUTABLE || undefined});
  const db = fixture.db;
  await db.query(INVENTORY_PROCUREMENT_SQL);
  await db.query(INVENTORY_CUSTODY_SQL);
  const party = (await db.query("INSERT INTO parties(name,kind) VALUES('Synthetic custody doctor','doctor') RETURNING id")).rows[0].id;
  await db.query("INSERT INTO inventory_locations(id,branch_key,label,kind,doctor_party_id) VALUES($1,'clinic','Synthetic custody','custody',$2)",[location,party]);
  await db.query("INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,allow_self_approval,created_by) VALUES($1,'clinic',1,'YER',50000,TRUE,$2)",[randomUUID(),fixture.owner.id]);
  itemId = await receivedLot(lotId,"Synthetic gauze",7);
}, 120_000);
afterAll(async () => {try { await browser?.close(); } finally { await fixture?.close(); }});
async function receivedLot(lotId: string, name: string, pieces: number, hazard: "none" | "sharp" | "contaminated" = "none") {
  const db = fixture.db;
  const itemId = (await db.query("INSERT INTO inventory_items(name,category,unit,min_level,created_by) VALUES($2,'materials','piece',0,$1) RETURNING id",[fixture.owner.username,name])).rows[0].id;
  await db.query("INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'piece','piece',1,0,0)",[itemId]);
  const movement = (await db.query("INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by) VALUES($1,'in',$3,'Synthetic opening evidence',$2) RETURNING id",[itemId,fixture.owner.username,pieces])).rows[0].id;
  const snapshot = {source:"legacy_reconciliation",hazard,policy:hazard === "none" ? "safe_empty_return" : "safe_disposal_record",requiresExpiry:false,conversion:{itemId,version:1,enteredUnit:"piece",baseUnit:"piece",baseUnitsPerEnteredUnit:"1",basePrecision:0,enteredPrecision:0}};
  await db.query("INSERT INTO stock_lots(id,item_id,location_id,movement_id,lot_code,status,cost_status,cost_snapshot) VALUES($1,$2,$3,$4,'SYN-LOT','accepted','missing',$5::jsonb)",[lotId,itemId,location,movement,JSON.stringify(snapshot)]);
  await db.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",[randomUUID(),movement,lotId,location,pieces]);
  return itemId;
}
async function post(context: BrowserContext, command: string, fields: Record<string,unknown>) {
  return context.request.post(endpoint,{headers:{Origin:fixture.origin},data:{operationKey:randomUUID(),command,...fields}});
}

it("P67 lets an assigned assistant request early replenishment and an independent approver review the actual balance and emergency reason", async () => {
  const owner = await fixture.signIn(browser,fixture.owner.username);
  const assistant = await fixture.addStaff("assistant","assistant","مساعدة عهدة تجريبية");
  const targetProfile = await owner.request.get("/api/staff-access/"+assistant.id);
  expect(targetProfile.status(),await targetProfile.text()).toBe(200);
  const {revision} = await targetProfile.json();
  const grants = { "inventory.references.view":true, "inventory.requests.view":true, "inventory.requests.create":true,
    "inventory.requests.approve":true, "inventory.custody.view":true, "inventory.custody.dispatch":true };
  const patch = await owner.request.patch("/api/staff-access/"+assistant.id,{headers:{Origin:fixture.origin},
    data:{expectedRevision:revision,grants,reason:"Assign synthetic custody and purchasing duties"}});
  expect(patch.status(),await patch.text()).toBe(200);
  const staff = await fixture.signIn(browser,assistant.username,390);
  try {
    const manager = await owner.newPage();
    await manager.goto("/inventory/custody");
    const form = manager.locator("form").filter({has:manager.getByRole("heading",{name:"إعادة تزويد العهدة"})});
    await form.getByLabel("موقع العهدة").selectOption(location);
    await form.getByLabel(/^المادة/).selectOption(String(itemId));
    await form.getByLabel("سبب الطلب أو تعديل الهدف").fill("Reviewed baseline target");
    await form.getByLabel("الهدف بوحدة الأساس").fill("10");
    const [target] = await Promise.all([manager.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method()==="POST"),
      form.getByRole("button",{name:"حفظ الهدف"}).click()]);
    expect(target.status(),await target.text()).toBe(201);
    const desk = await staff.newPage();
    await desk.goto("/inventory/custody");
    const requestForm = desk.locator("form").filter({has:desk.getByRole("heading",{name:"إعادة تزويد العهدة"})});
    await requestForm.getByLabel("موقع العهدة").selectOption(location);
    await requestForm.getByLabel(/^المادة/).selectOption(String(itemId));
    await requestForm.getByLabel("الكمية المطلوبة").fill("6");
    await requestForm.getByRole("checkbox").check();
    const requestButton=requestForm.getByRole("button",{name:"إرسال طلب تزويد"});
    expect(await requestButton.isDisabled()).toBe(true);
    const reason = "Synthetic emergency before stock is exhausted";
    await requestForm.getByLabel("سبب الطلب أو تعديل الهدف").fill(reason);
    const [made] = await Promise.all([desk.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method()==="POST"),requestButton.click()]);
    expect(made.status(),await made.text()).toBe(201);
    const {id} = await made.json();
    const request = (await fixture.db.query("SELECT document FROM purchase_request_revisions WHERE request_id=$1",[id])).rows[0].document;
    expect(request).toMatchObject({requestedBy:assistant.id,custodyReplenishment:{locationId:location,emergency:true,reason}});
    const preview = await staff.request.get(endpoint+"?view=replenishment-review&requestId="+id);
    expect(preview.status(),await preview.text()).toBe(200);
    const {lines} = await preview.json();
    expect(lines).toEqual([{itemId,targetVersion:1,targetQuantity:"10",remainingQuantity:"7"}]);
    const own = await post(staff,"request.approve",{approval:{requestId:id,version:1,expectedCustody:lines,valuation:null,
      selfApprovalReason:"ordinary self approval is permitted in fixture",decisions:[{lineId:request.lines[0].id,quantity:"6",reason:"Emergency"}]}});
    expect(own.status(),await own.text()).toBe(403);
    expect(await own.json()).toMatchObject({code:"replenishment_self_approval_forbidden"});
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM purchase_approval_events WHERE request_id=$1",[id])).rows[0].n).toBe(0);
    await manager.goto("/inventory/procurement/review");
    await manager.getByRole("article").filter({hasText:reason}).getByRole("button",{name:"مراجعة هذا الطلب"}).click();
    const decision = manager.getByTestId("purchase-request-decision");
    await decision.getByText(/المتبقي 7، الهدف 10/).waitFor();
    const [saved] = await Promise.all([manager.waitForResponse(r => r.url().endsWith(endpoint)&&r.request().method()==="POST"),
      decision.getByRole("button",{name:"حفظ قرار الاعتماد / الرفض"}).click()]);
    expect(saved.status(),await saved.text()).toBe(200);
    const decisions = (await fixture.db.query("SELECT actor_id,decision FROM purchase_approval_events WHERE request_id=$1",[id])).rows;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({actor_id:fixture.owner.id,decision:{custodyReview:{locationId:location,emergency:true,
      lines:[{itemId,remainingQuantity:"7",targetQuantity:"10",approvedQuantity:"6",earlyReplenishment:true,exceptionReviewRequired:true}]}}});
    await manager.emulateMedia({media:"print"});
    await manager.getByText(/المتبقي 7، الهدف 10، المعتمد 6/).last().waitFor();
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM inventory_movements WHERE item_id=$1",[itemId])).rows[0].n).toBe(1);
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM payables")).rows[0].n).toBe(0);
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM expenses")).rows[0].n).toBe(0);
  } finally {await staff.close(); await owner.close();}
});

it("P64/P66 closes a physical empty package once across concurrent requests without reversing its cost or material", async () => {
  const ctx = await fixture.signIn(browser,fixture.owner.username);
  try {
    const lotId = randomUUID();
    const itemId = await receivedLot(lotId,"Synthetic safe package",8);
    const usage = {id:randomUUID(),locationId:location,lotId,quantity:"8",kind:"consumed",reason:"Documented full material consumption"};
    const used = await post(ctx,"custody.consume",{usage});
    expect(used.status(),await used.text()).toBe(201);
    const count = {id:randomUUID(),locationId:location,lotId,countedQuantity:"0",reason:"Empty package physically counted"};
    expect((await post(ctx,"custody.stocktake",{stocktake:count})).status()).toBe(201);
    const read = await ctx.request.get(endpoint+"?view=custody");
    expect(read.status()).toBe(200);
    const row = (await read.json()).closableLots.find((lot:{lotId:string}) => lot.lotId === lotId);
    expect(row).toMatchObject({originalQuantity:"8",remainingQuantity:"0"});
    const source = row.defaultPackageId;
    expect(source).toBeTruthy();
    const evidence = async () => (await fixture.db.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM inventory_movements m WHERE item_id=$1) AS movements,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM inventory_movement_allocations a WHERE lot_id=$2) AS allocations,
      (SELECT cost_snapshot FROM stock_lots WHERE id=$2) AS cost,
      (SELECT count(*)::int FROM expenses) AS expenses,(SELECT count(*)::int FROM payables) AS debt`,[itemId,lotId])).rows[0];
    const before = await evidence();
    const closure = {packageId:source,locationId:location,lotId,hazard:"none",policy:"safe_empty_return",evidenceAction:"receive_safe_empty_package",
      originalQuantity:"8",recordedConsumptionQuantity:"8",returnedOrTransferredQuantity:"0",approvedWasteQuantity:"0",
      remainingQuantity:"0",reason:"Receive empty safe package"};
    const results = await Promise.all([count.id,usage.id].map(evidenceEventId =>
      post(ctx,"custody.close_package",{packageClosure:{...closure,id:randomUUID(),evidenceEventId}})));
    expect(results.filter(r => r.status() === 201)).toHaveLength(1);
    expect(results.filter(r => r.status() >= 400 && r.status() < 500)).toHaveLength(1);
    const saved = await results.find(r => r.status() === 201)!.json();
    expect(saved).toMatchObject({evidenceAction:"receive_safe_empty_package",closureKind:"terminal",materialStockDeltaAtoms:0,
      consumptionDeltaAtoms:0,automaticDebtMinor:0,reviewRequired:false});
    const replay = await post(ctx,"custody.close_package",{packageClosure:{...closure,id:randomUUID(),evidenceEventId:saved.evidenceEventId}});
    expect(replay.status()).toBeGreaterThanOrEqual(400);
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM custody_package_closures WHERE lot_id=$1",[lotId])).rows[0].n).toBe(1);
    expect(await evidence()).toEqual(before);

    const secondLot = randomUUID();
    const secondItem = await receivedLot(secondLot,"Synthetic two safe packages",8);
    const extraMovement = (await fixture.db.query("INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by) VALUES($1,'in',8,'Second opening package',$2) RETURNING id",[secondItem,fixture.owner.username])).rows[0].id;
    await fixture.db.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,8)",[randomUUID(),extraMovement,secondLot,location]);
    const secondUsage = {...usage,id:randomUUID(),lotId:secondLot,quantity:"16"};
    expect((await post(ctx,"custody.consume",{usage:secondUsage})).status()).toBe(201);
    const secondCount = {...count,id:randomUUID(),lotId:secondLot};
    expect((await post(ctx,"custody.stocktake",{stocktake:secondCount})).status()).toBe(201);
    const statement = await (await ctx.request.get(endpoint+"?view=custody")).json();
    const tranches = statement.closableLots.find((lot:{lotId:string}) => lot.lotId === secondLot).tranches as {packageId:string}[];
    expect(tranches).toHaveLength(2);
    const sharedEvidence = await Promise.all(tranches.map(tranche => post(ctx,"custody.close_package",{
      packageClosure:{...closure,id:randomUUID(),lotId:secondLot,packageId:tranche.packageId,evidenceEventId:secondCount.id},
    })));
    expect(sharedEvidence.filter(r => r.status() === 201)).toHaveLength(1);
    expect(sharedEvidence.filter(r => r.status() >= 400 && r.status() < 500)).toHaveLength(1);
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM custody_package_closures WHERE lot_id=$1",[secondLot])).rows[0].n).toBe(1);
  } finally {await ctx.close();}
});

it("P65/P69 investigates forty unexplained pieces independently, preserves the original decision on reopen and refuses a double liability", async () => {
  const owner = await fixture.signIn(browser,fixture.owner.username);
  const doctor = await fixture.addStaff("doctor","counter","طبيب الجرد التجريبي");
  await fixture.db.query("UPDATE users SET party_id=(SELECT doctor_party_id FROM inventory_locations WHERE id=$2) WHERE id=$1",[doctor.id,location]);
  const clinical = await fixture.signIn(browser,doctor.username,390);
  try {
    const lotId = randomUUID();
    const itemId = await receivedLot(lotId,"Synthetic count discrepancy",120);
    const used = await post(owner,"custody.consume",{usage:{id:randomUUID(),locationId:location,lotId,
      kind:"consumed",quantity:"80",reason:"Evidenced actual use"}});
    expect(used.status(),await used.text()).toBe(201);
    const op = randomUUID();
    const count = {id:randomUUID(),locationId:location,lotId,countedQuantity:"0",reason:"No remaining pieces found"};
    const submit = (stocktake:object) => clinical.request.post(endpoint,{headers:{Origin:fixture.origin},
      data:{operationKey:op,command:"custody.stocktake",stocktake}});
    const effects = async () => (await fixture.db.query(`SELECT
      (SELECT count(*)::int FROM inventory_movements WHERE item_id=$1) AS stock,
      (SELECT count(*)::int FROM custody_usage_events WHERE lot_id=$2) AS usage,
      (SELECT count(*)::int FROM payables) AS debt,(SELECT count(*)::int FROM expenses) AS cash`,[itemId,lotId])).rows[0];
    const before = await effects();
    expect((await submit({...count,doctorDebtMinor:4000,assistantDebtMinor:4000})).status()).toBe(400);
    const response = await submit(count);
    expect(response.status(),await response.text()).toBe(201);
    expect(await response.json()).toMatchObject({expectedQuantity:"40",countedQuantity:"0",differenceQuantity:"-40",
      reviewRequired:true,automaticFinancialAdjustmentMinor:0});
    expect(await (await submit(count)).json()).toMatchObject({replayed:true});
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM custody_stocktakes WHERE id=$1",[count.id])).rows[0].n).toBe(1);
    const desk = await clinical.newPage();
    const manager = await owner.newPage();
    const investigation = async (page: typeof desk) => {
      await page.goto("/inventory/custody");
      const panel = page.locator("section").filter({has:page.getByRole("heading",{name:"تحقيق فروق العهدة"})}).last();
      await panel.getByLabel("مصدر الفرق").selectOption("stocktake/"+count.id);
      return panel;
    };
    const original = await investigation(desk);
    await original.getByLabel("السبب المدعوم بالأدلة").fill("Physical empty package and independent count sheet");
    const [reported] = await Promise.all([desk.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST"),
      original.getByRole("button",{name:"حفظ نتيجة التحقيق"}).click()]);
    expect(reported.status(),await reported.text()).toBe(201);
    expect(await reported.json()).toMatchObject({step:"investigate",sourceId:count.id,version:1,investigatedBy:doctor.id});
    const supervisor = await investigation(manager);
    await supervisor.getByText(/Physical empty package and independent count sheet/).first().waitFor();
    await supervisor.getByLabel("سبب القرار").fill("Reviewed unexplained loss against physical record");
    const [approved] = await Promise.all([manager.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST"),
      supervisor.getByRole("button",{name:"اعتماد السبب"}).click()]);
    expect(approved.status(),await approved.text()).toBe(201);
    const confirmation = await approved.json();
    expect(confirmation).toMatchObject({step:"approve",sourceId:count.id,version:2,investigatedBy:doctor.id,actorId:fixture.owner.id});
    const reopened = await post(owner,"custody.variance.reopen",{variance:{source:"stocktake",sourceId:count.id,expectedVersion:2,reason:"A new supporting document arrived"}});
    expect(reopened.status(),await reopened.text()).toBe(201);
    expect(await reopened.json()).toMatchObject({step:"reopen",version:3,previousId:confirmation.id,sourceId:count.id});
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM inventory_operations WHERE result->>'sourceId'=$1",[count.id])).rows[0].n).toBe(3);
    expect(await effects()).toEqual(before);
  } finally {await clinical.close(); await owner.close();}
});

it.each(["sharp","contaminated"] as const)("P68 directs %s packages to evidenced safe disposal and disables empty returns", async hazard => {
  const owner = await fixture.signIn(browser,fixture.owner.username);
  const doctor = await fixture.addStaff("doctor","safety-"+hazard,"طبيب السلامة التجريبي");
  await fixture.db.query("UPDATE users SET party_id=(SELECT doctor_party_id FROM inventory_locations WHERE id=$2) WHERE id=$1",[doctor.id,location]);
  const clinical = await fixture.signIn(browser,doctor.username,hazard === "sharp" ? 390 : 1280);
  try {
    const lotId=randomUUID();
    await receivedLot(lotId,"Synthetic "+hazard+" package",3,hazard);
    const approvalId=randomUUID();
    const approval=await post(owner,"custody.approve_waste",{wasteApproval:{id:approvalId,locationId:location,lotId,quantity:"3",reason:"Authorised safety disposal"}});
    expect(approval.status(),await approval.text()).toBe(201);
    const eventId=randomUUID();
    const use=await post(clinical,"custody.consume",{usage:{id:eventId,approvalId,locationId:location,lotId,kind:"approved_waste",quantity:"3",reason:"Documented approved disposal"}});
    expect(use.status(),await use.text()).toBe(201);
    const page=await clinical.newPage();
    await page.goto("/inventory/custody");
    const screen=page.getByTestId("doctor-custody");
    await screen.getByText(/لا تعاد للمخزن ولا تستخرج من النفايات/).first().waitFor();
    const form=screen.getByTestId("custody-package-closure-form");
    await form.getByLabel("موقع العهدة للعبوة",{exact:true}).selectOption(location);
    await form.getByLabel("دفعة العبوة في العهدة",{exact:true}).selectOption(lotId);
    expect(await form.getByLabel("تصنيف الخطورة",{exact:true}).inputValue()).toBe(hazard);
    const policy=form.getByLabel("سياسة إثبات العبوة",{exact:true});
    expect(await policy.inputValue()).toBe("safe_disposal_record");
    await expect.poll(() => policy.locator('option[value="safe_empty_return"]').evaluate((option:HTMLOptionElement) => option.disabled)).toBe(true);
    await form.getByLabel("معرف واقعة الإثبات").fill(eventId);
    await form.getByRole("checkbox",{name:/وثّقت التخلص الآمن/}).check();
    await form.getByLabel("ملاحظة إغلاق العبوة / التخلص الآمن").fill("Safe disposal verified against the executed waste record");
    const [stored]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST"),
      form.getByRole("button",{name:"توثيق إغلاق العبوة / التخلص الآمن"}).click()]);
    expect(stored.status(),await stored.text()).toBe(201);
    expect(await stored.json()).toMatchObject({hazard,policy:"safe_disposal_record",evidenceAction:"document_safe_disposal",
      evidenceVerificationStatus:"verified_disposal_record",terminalClosure:true,reviewRequired:false,materialStockDeltaAtoms:0});
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM custody_package_closures WHERE lot_id=$1",[lotId])).rows[0].n).toBe(1);
  } finally {await clinical.close();await owner.close();}
});

it("first-use setup shows protected counts only to the authorized owner and refuses mutation without trusted target identity", async () => {
  const owner=await fixture.signIn(browser,fixture.owner.username);
  const clerk=await fixture.addStaff("reception","reference-clerk","موظفة دليل المخزون");
  const desk=await fixture.signIn(browser,clerk.username,390);
  try {
    const page=await owner.newPage();
    await page.goto("/inventory/procurement/setup");
    await page.getByText(/إعداد المراجع للقراءة حالياً/).waitFor();
    await page.getByText("فحص الاستخدام الأول",{exact:true}).waitFor();
    expect(await page.getByRole("button",{name:"إضافة إصدار",exact:true}).isDisabled()).toBe(true);
    const observation=await owner.request.get(endpoint+"?view=first-use-readiness");
    expect(observation.status(),await observation.text()).toBe(200);
    expect(await observation.json()).toMatchObject({snapshotOnly:true,state:"history_review_required",protectedSupplierFinance:{liabilities:"0",payments:"0"}});
    const clerkPage=await desk.newPage();
    await clerkPage.goto("/inventory/procurement/setup");
    await clerkPage.getByText(/إعداد المراجع للقراءة حالياً/).waitFor();
    expect(await clerkPage.getByText("فحص الاستخدام الأول",{exact:true}).count()).toBe(0);
    expect((await desk.request.get(endpoint+"?view=first-use-readiness")).status()).toBe(403);
    const projection=await (await desk.request.get(endpoint+"?view=reference-setup")).json();
    expect(projection).toMatchObject({authority:null,allowedActions:[],policy:null,doctors:[]});
    const before=await fixture.db.query("SELECT COUNT(*)::int AS n FROM inventory_locations");
    const denied=await post(owner,"reference.admit",{intent:{protocol:"inventory-reference-v1",nonce:randomUUID(),
      authority:{realmId:randomUUID(),subjectId:randomUUID(),generation:randomUUID()},
      input:{action:"location.create",id:"ref-"+randomUUID(),label:"Unproven location",kind:"store",doctorPartyId:null,reason:"Synthetic negative test"}}});
    expect(denied.status(),await denied.text()).toBe(503);
    expect((await fixture.db.query("SELECT COUNT(*)::int AS n FROM inventory_locations")).rows).toEqual(before.rows);
  } finally {await desk.close();await owner.close();}
});
