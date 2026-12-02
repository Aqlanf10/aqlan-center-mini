import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { valuationSnapshot, type PurchaseOrder, type RequestRevision } from "../../lib/inventory-domain/procurement";
import { staffAccessFixture } from "./_staff-access-server";

const endpoint = "/api/inventory/procurement";
const store = "synthetic-receipt-store", transit = "synthetic-receipt-transit", custody = "synthetic-receipt-custody";
let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser, owner: BrowserContext, requester: BrowserContext, purchaser: BrowserContext, receiver: BrowserContext;
let requesterId: number, purchaserId: number, receiverId: number, supplierId: number, clinicianId: number;

beforeAll(async () => {
  const previous = process.env.INVENTORY_INTEGRATION_ENABLED;
  process.env.INVENTORY_INTEGRATION_ENABLED = "true";
  try { fixture = await staffAccessFixture({inventoryTarget:true});
    await fixture.inventoryOperator("bind",fixture.owner.id); } finally {
    if (previous === undefined) delete process.env.INVENTORY_INTEGRATION_ENABLED;
    else process.env.INVENTORY_INTEGRATION_ENABLED = previous;
  }
  const db = fixture.db;
  await db.query(INVENTORY_PROCUREMENT_SQL);
  await db.query(INVENTORY_CUSTODY_SQL);
  supplierId = (await db.query("INSERT INTO parties(name,kind) VALUES('Synthetic receipt supplier','supplier') RETURNING id")).rows[0].id;
  clinicianId = (await db.query("INSERT INTO parties(name,kind) VALUES('Synthetic receipt doctor','doctor') RETURNING id")).rows[0].id;
  await db.query(`INSERT INTO inventory_locations(id,branch_key,label,kind,doctor_party_id)
    VALUES($1,'clinic','Synthetic receiving store','store',NULL),($2,'clinic','Synthetic transit','transit',NULL),
          ($3,'clinic','Synthetic doctor custody','custody',$4)`, [store, transit, custody, clinicianId]);
  await db.query("INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,created_by) VALUES($1,'clinic',1,'YER',1000000,$2)",
    [randomUUID(), fixture.owner.id]);
  browser = await chromium.launch({ headless: true, executablePath: process.env.INVENTORY_CHROMIUM_EXECUTABLE || undefined });
  owner = await fixture.signIn(browser, fixture.owner.username);
  const doctor = await fixture.addStaff("doctor", "requester", "طبيب توريد تجريبي");
  requesterId = doctor.id;
  await db.query("UPDATE users SET party_id=$1 WHERE id=$2", [clinicianId, requesterId]);
  requester = await fixture.signIn(browser, doctor.username);
  const buyer = await fixture.addStaff("assistant", "purchaser", "موظف توريد تجريبي");
  const inspector = await fixture.addStaff("reception", "inspector", "موظف استلام تجريبي");
  purchaserId = buyer.id; receiverId = inspector.id;
  const shared = { "inventory.orders.view": true, "inventory.receipts.post": true,
    "inventory.costs.view": true, "finance.suppliers.view": true };
  for (const [id, grants] of [[buyer.id, { ...shared, "inventory.requests.view": true, "inventory.orders.manage": true }],
    [inspector.id, shared]] as const) {
    const profile = await owner.request.get("/api/staff-access/" + id);
    expect(profile.status()).toBe(200);
    const saved = await owner.request.patch("/api/staff-access/" + id, { headers: { Origin: fixture.origin },
      data: { expectedRevision: (await profile.json()).revision, reason: "Synthetic purchasing and receipt duties", grants } });
    expect(saved.status(), await saved.text()).toBe(200);
  }
  purchaser = await fixture.signIn(browser, buyer.username);
  receiver = await fixture.signIn(browser, inspector.username);
}, 120000);
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

const post = (actor: BrowserContext, command: string, payload: object) => actor.request.post(endpoint,
  { headers: { Origin: fixture.origin }, data: { command, operationKey: randomUUID(), ...payload } });

async function approvedItem(name: string, quantity: number, factor: number) {
  const { rows: [row] } = await fixture.db.query(
    "INSERT INTO inventory_items(name,category,unit,min_level,created_by) VALUES($1,'materials','piece',0,$2) RETURNING id",
    [name, fixture.owner.username]);
  const conversion = { itemId: Number(row.id), version: 1, baseUnit: "piece", enteredUnit: "box",
    baseUnitsPerEnteredUnit: String(factor), enteredPrecision: 0, basePrecision: 0 };
  await fixture.db.query(`INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision)
    VALUES($1,1,'box','piece',$2,0,0)`, [row.id, factor]);
  const line = { id: randomUUID(), itemId: Number(row.id), quantity: String(quantity), conversion };
  const document: RequestRevision = { id: randomUUID(), version: 1, branchId: "clinic", requestedBy: requesterId,
    reason: name, proposedSupplierPartyId: supplierId, value: { currency: "YER", amountMinor: 10000 }, lines: [line] };
  const submitted = await post(requester, "request.submit", { document });
  expect(submitted.status(), await submitted.text()).toBe(201);
  const approved = await post(owner, "request.approve", { approval: { requestId: document.id, version: 1,
    decisions: [{ lineId: line.id, quantity: line.quantity, reason: name }],
    valuation: valuationSnapshot({ purpose: "approval_estimate", currency: "YER", amountMinor: 10000,
      rateToBase: "1", capturedAt: "2026-10-14T01:00:00Z", sourceRef: name }) } });
  expect(approved.status(), await approved.text()).toBe(200);
  return { line, requestId: document.id, name, quantity, factor };
}
type Source = Awaited<ReturnType<typeof approvedItem>>;

function orderFrom(sources: Source[]): PurchaseOrder {
  return { id: randomUUID(), version: 1, branchId: "clinic", supplierPartyId: supplierId, currency: "YER", shippingMinor: 0,
    discountMinor: 0, lines: sources.map(({ line, requestId, quantity, factor }) => ({ id: randomUUID(), itemId: line.itemId,
      kind: "stock", quantity: line.quantity, conversion: line.conversion, price: { state: "known", currency: "YER",
        unitPriceMinor: 100, reason: "Synthetic signed quote" }, trackLot: true, requiresExpiry: true, minimumShelfLifeDays: 30,
      sources: [{ id: randomUUID(), requestId, requestLineId: line.id, baseQuantity: String(quantity * factor) }] })) };
}

async function issue(sources: Source[]) {
  const document = orderFrom(sources);
  const result = await post(purchaser, "order.issue", { document });
  expect(result.status(), await result.text()).toBe(201);
  return document;
}

function submittedThrough(page: Page, command: string) {
  return page.waitForResponse(response => new URL(response.url()).pathname === endpoint &&
    response.request().method() === "POST" && response.request().postDataJSON().command === command);
}

async function receiptForm(actor: BrowserContext, order: PurchaseOrder) {
  const page = await actor.newPage();
  await page.goto("/inventory/procurement/operations");
  await page.locator("article").filter({ hasText: order.id.slice(0, 8) }).getByRole("button").click();
  const form = page.getByTestId("goods-receipt-form");
  await form.getByLabel("تاريخ الوصول الفعلي", { exact: true }).fill("2026-10-14");
  await form.getByLabel("مخزن الاستلام", { exact: true }).selectOption(store);
  await form.getByLabel("نتيجة الفحص وسبب الرفض أو الحجر", { exact: true }).fill("Synthetic receiving inspection");
  for (const [index, line] of order.lines.entries()) {
    const fields = form.locator("fieldset").nth(index);
    await fields.getByLabel("الواصل الآن", { exact: true }).fill(line.quantity);
    await fields.getByLabel("المقبول الآن", { exact: true }).fill(line.quantity);
    await fields.getByLabel("LOT المورد", { exact: true }).fill("SYN-" + line.id);
    await fields.getByLabel("صلاحية الدفعة", { exact: true }).fill("2027-11-01");
  }
  return { page, form };
}

async function submitReceipt(page: Page, form: Locator) {
  const pending = submittedThrough(page, "receipt.post");
  await form.getByRole("button", { name: "ترحيل الفحص والاستلام", exact: true }).click();
  return pending;
}

async function effects(order: PurchaseOrder) {
  const ids = order.lines.map(line => line.itemId);
  const { rows: [counts] } = await fixture.db.query(`SELECT
    (SELECT count(*)::int FROM goods_receipts WHERE order_id=$1) AS receipts,
    (SELECT count(*)::int FROM goods_receipt_lines WHERE order_id=$1) AS lines,
    (SELECT count(*)::int FROM stock_lots WHERE item_id=ANY($2::int[])) AS lots,
    (SELECT count(*)::int FROM inventory_movements WHERE item_id=ANY($2::int[])) AS movements,
    (SELECT count(*)::int FROM inventory_movement_allocations a JOIN stock_lots l ON l.id=a.lot_id WHERE l.item_id=ANY($2::int[])) AS allocations,
    (SELECT count(*)::int FROM audit_log WHERE entity='goods_receipt' AND entity_id IN (SELECT id::text FROM goods_receipts WHERE order_id=$1)) AS audits`,
    [order.id, ids]);
  return counts;
}
const zero = { receipts: 0, lines: 0, lots: 0, movements: 0, allocations: 0, audits: 0 };

it("P06 issues one delegated order from two independently approved requests and refuses reuse of either approved quantity", async () => {
  const sources = [await approvedItem("P06 synthetic gloves", 3, 50), await approvedItem("P06 synthetic gauze", 2, 12)];
  const page = await purchaser.newPage();
  try {
    await page.goto("/inventory/procurement/operations");
    const form = page.getByTestId("purchase-order-form");
    await form.getByLabel("المورد المسجل", { exact: true }).selectOption(String(supplierId));
    await form.getByLabel("عملة الأمر", { exact: true }).selectOption("YER");
    await form.getByLabel("مرجع عرض المورد", { exact: true }).fill("P06 synthetic package quote");
    for (const [index, source] of sources.entries()) {
      const select = form.getByLabel("مصدر معتمد", { exact: true });
      const choice = select.locator("option").filter({ hasText: source.name });
      await choice.waitFor({ state: "attached" });
      await select.selectOption((await choice.getAttribute("value"))!);
      await form.getByRole("button", { name: "إضافة مصدر للأمر", exact: true }).click();
      await form.getByLabel("كمية أمر الشراء", { exact: true }).nth(index).fill(String(source.quantity));
      await form.getByLabel("ثمن box في العرض", { exact: true }).nth(index).fill("100");
    }
    const pending = submittedThrough(page, "order.issue");
    await form.getByRole("button", { name: "حفظ أمر الشراء", exact: true }).click();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(201);
    const { id } = await response.json();
    const { rows } = await fixture.db.query(`SELECT o.created_by, a.request_id, a.request_version, a.request_line_id,
      a.base_qty::int AS qty, l.item_id, l.ordered_base_qty::int AS ordered FROM purchase_orders o
      JOIN purchase_order_lines l ON l.order_id=o.id JOIN purchase_order_source_allocations a
      ON a.order_id=l.order_id AND a.order_line_id=l.id WHERE o.id=$1 ORDER BY l.item_id`, [id]);
    expect(rows).toEqual(sources.map(s => ({ created_by: purchaserId, request_id: s.requestId, request_version: 1,
      request_line_id: s.line.id, qty: s.quantity * s.factor, item_id: s.line.itemId, ordered: s.quantity * s.factor })));
    for (const source of sources) {
      const duplicate = orderFrom([source]);
      const refused = await post(purchaser, "order.issue", { document: duplicate });
      expect(refused.status()).toBeGreaterThanOrEqual(400);
      expect(refused.status()).toBeLessThan(500);
      expect(await refused.json()).toMatchObject({ code: "source_overallocated" });
      expect((await fixture.db.query("SELECT id FROM purchase_orders WHERE id=$1", [duplicate.id])).rows).toEqual([]);
    }
  } finally { await page.close(); }
});

it("P10 rolls back the entire multi-item browser receipt when its second lot cannot be recorded", async () => {
  const sources = [await approvedItem("P10 synthetic first material", 2, 12), await approvedItem("P10 synthetic second material", 1, 8)];
  const order = await issue(sources);
  const invalid = await receiptForm(receiver, order);
  try {
    await invalid.form.locator("fieldset").nth(1).getByLabel("LOT المورد", { exact: true }).fill("");
    const refused = await submitReceipt(invalid.page, invalid.form);
    expect(refused.status()).toBeGreaterThanOrEqual(400);
    expect(refused.status()).toBeLessThan(500);
    expect(await refused.json()).toMatchObject({ code: "missing_lot" });
    expect(await effects(order)).toEqual(zero);
  } finally { await invalid.page.close(); }
  const { page, form } = await receiptForm(receiver, order);
  const second = order.lines[1].itemId;
  try {
    expect(await effects(order)).toEqual(zero);
    // nextval survives transaction rollback, so it witnesses the first lot actually being present when the second fails.
    await fixture.db.query(`CREATE SEQUENCE synthetic_second_lot_witness;
      CREATE FUNCTION synthetic_refuse_second_lot() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.item_id = ${second} THEN
        IF EXISTS(SELECT FROM stock_lots WHERE item_id=${order.lines[0].itemId}) THEN PERFORM nextval('synthetic_second_lot_witness'); END IF;
        RAISE EXCEPTION 'Synthetic second lot write refused';
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER synthetic_refuse_second_lot BEFORE INSERT ON stock_lots FOR EACH ROW EXECUTE FUNCTION synthetic_refuse_second_lot()`);
    const refused = await submitReceipt(page, form);
    expect(refused.status()).toBe(500);
    expect((await fixture.db.query("SELECT is_called FROM synthetic_second_lot_witness")).rows).toEqual([{ is_called: true }]);
    expect(await effects(order)).toEqual(zero);
    const command = refused.request().postDataJSON();
    expect(command.document.lines).toHaveLength(2);
    expect((await fixture.db.query("SELECT id FROM audit_log WHERE entity='goods_receipt' AND entity_id=$1", [command.document.id])).rows).toEqual([]);
    await fixture.db.query("DROP TRIGGER synthetic_refuse_second_lot ON stock_lots");
    const retry = await receiver.request.post(endpoint, { headers: { Origin: fixture.origin }, data: command });
    expect(retry.status(), await retry.text()).toBe(201);
    expect(await effects(order)).toEqual({ receipts: 1, lines: 2, lots: 2, movements: 2, allocations: 2, audits: 1 });
  } finally {
    await fixture.db.query("DROP TRIGGER IF EXISTS synthetic_refuse_second_lot ON stock_lots");
    await page.close();
  }
});

it("P12 serializes two signed-in operators submitting the final box from separate receipt forms", async () => {
  const order = await issue([await approvedItem("P12 synthetic final package", 1, 12)]);
  const first = await receiptForm(purchaser, order), second = await receiptForm(receiver, order);
  try {
    await fixture.db.query("BEGIN");
    await fixture.db.query("SELECT id FROM purchase_orders WHERE id=$1 FOR UPDATE", [order.id]);
    const submitted = [submitReceipt(first.page, first.form), submitReceipt(second.page, second.form)];
    try {
      await expect.poll(async () => {
        await fixture.db.query("SELECT pg_stat_clear_snapshot()");
        const observed = await fixture.db.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT document FROM purchase_orders%FOR UPDATE%'`);
        return observed.rows[0].waiting;
      }, { timeout: 15000 }).toBe(2);
    } finally { await fixture.db.query("COMMIT"); }
    const responses = await Promise.all(submitted);
    const winner = responses.findIndex(response => response.status() === 201);
    expect(responses.filter(response => response.status() === 201)).toHaveLength(1);
    const loser = responses[1 - winner];
    expect(loser.status()).toBeGreaterThanOrEqual(400);
    expect(loser.status()).toBeLessThan(500);
    expect(await loser.json()).toMatchObject({ code: "overdelivery" });
    const payload = responses[winner].request().postDataJSON();
    const actor = winner === 0 ? purchaser : receiver;
    const replay = await actor.request.post(endpoint, { headers: { Origin: fixture.origin }, data: payload });
    expect(replay.ok(), await replay.text()).toBe(true);
    expect(await effects(order)).toEqual({ receipts: 1, lines: 1, lots: 1, movements: 1, allocations: 1, audits: 1 });
    const { rows } = await fixture.db.query(`SELECT r.created_by, l.base_qty::int AS qty FROM goods_receipts r
      JOIN goods_receipt_lines l ON l.receipt_id=r.id WHERE r.order_id=$1`, [order.id]);
    expect(rows).toEqual([{ created_by: winner === 0 ? purchaserId : receiverId, qty: 12 }]);
  } finally { await Promise.all([first.page.close(), second.page.close()]); }
});

it("P05 keeps 3 × 50 on the issued documents after a new package version, and consumes two pieces from the received lot", async () => {
  const source = await approvedItem("P05 synthetic package", 3, 50);
  const order = await issue([source]);
  const item = source.line.itemId;
  await fixture.db.query(`INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision)
    VALUES($1,2,'box','piece',60,0,0)`, [item]);
  const { page, form } = await receiptForm(receiver, order);
  try {
    const receipt = await submitReceipt(page, form);
    expect(receipt.status(), await receipt.text()).toBe(201);
    const lot = (await fixture.db.query(`SELECT l.id, l.cost_snapshot->'conversion' AS conversion, r.base_qty::int AS qty,
      r.document->'conversion' AS receipt_conversion, o.document->'lines'->0->'conversion' AS order_conversion
      FROM stock_lots l JOIN goods_receipt_lines r ON l.receipt_line_id=r.id JOIN purchase_orders o ON o.id=r.order_id
      WHERE l.item_id=$1`, [item])).rows[0];
    expect(lot).toMatchObject({ qty: 150, conversion: source.line.conversion, receipt_conversion: source.line.conversion,
      order_conversion: source.line.conversion });
    const manual = await owner.request.post("/api/inventory/" + item + "/movements", { headers: { Origin: fixture.origin },
      data: { kind: "out", qty: 2, reason: "Synthetic legacy issue" } });
    expect(manual.status(), await manual.text()).toBe(409);
    expect((await manual.json()).message).toContain("متتبعة بالدفعة");
    const db = fixture.db;
    const patient = (await db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic receipt case') RETURNING id",
      [randomUUID()])).rows[0].id;
    const service = (await db.query("INSERT INTO services(name,category,price_minor,price_configured,is_active) VALUES('Synthetic receipt service','filling',10000,TRUE,TRUE) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO service_materials(service_id,item_id,qty_per_unit,created_by) VALUES($1,$2,2,$3)",
      [service, item, fixture.owner.username]);
    const visit = (await db.query(`INSERT INTO visits(patient_id,patient_name,doctor_id,diagnosis)
      VALUES($1,'Synthetic receipt case',$2,'Synthetic filling') RETURNING id`, [patient, clinicianId])).rows[0].id;
    await db.query(`INSERT INTO visit_procedures(visit_id,service_id,doctor_id,tooth_code,quantity,unit_price_minor)
      VALUES($1,$2,$3,11,1,10000)`, [visit, service, clinicianId]);
    const automatic = await requester.request.post("/api/visits/" + visit + "/clinical", {
      headers: { Origin: fixture.origin }, data: { action: "sign" },
    });
    expect(automatic.status(), await automatic.text()).toBe(409);
    expect(await automatic.json()).toMatchObject({ code: "inventory_tracking_required" });
    expect((await db.query(`SELECT v.signed_at, v.invoice_id,
      (SELECT count(*)::int FROM inventory_movements WHERE visit_id=v.id) AS movement_count,
      (SELECT count(*)::int FROM invoices WHERE patient_id=v.patient_id) AS invoice_count
      FROM visits v WHERE v.id=$1`, [visit])).rows).toEqual([{ signed_at: null, invoice_id: null, movement_count: 0, invoice_count: 0 }]);
    const transfer = { id: randomUUID(), fromLocationId: store, toLocationId: custody, transitLocationId: transit,
      reason: "Move sealed packages into the named clinician's custody",
      lines: [{ id: randomUUID(), lotId: lot.id, quantity: "150" }] };
    const dispatch = await post(owner, "custody.dispatch", { transfer });
    expect(dispatch.status(), await dispatch.text()).toBe(201);
    const acknowledgement = { id: randomUUID(), transferId: transfer.id, reason: "Received the three sealed packages",
      lines: [{ lineId: transfer.lines[0].id, acceptedQuantity: "150", returnedQuantity: "0" }] };
    const ack = await post(requester, "custody.acknowledge", { acknowledgement });
    expect(ack.status(), await ack.text()).toBe(201);
    const usage = { id: randomUUID(), locationId: custody, lotId: lot.id, kind: "consumed", quantity: "2", reason: "Synthetic two-piece issue" };
    const consumed = await post(requester, "custody.consume", { usage });
    expect(consumed.status(), await consumed.text()).toBe(201);
    const balance = await fixture.db.query(`SELECT sum(CASE WHEN kind='out' THEN -qty ELSE qty END)::int AS stock
      FROM inventory_movements WHERE item_id=$1`, [item]);
    expect(balance.rows).toEqual([{ stock: 148 }]);
    expect((await fixture.db.query(`SELECT qty::int AS qty, cost_snapshot->'conversion' AS conversion
      FROM custody_usage_events WHERE id=$1 AND lot_id=$2`, [usage.id, lot.id])).rows)
      .toEqual([{ qty: 2, conversion: source.line.conversion }]);
    expect((await fixture.db.query(`SELECT document->'lines'->0->'conversion' AS conversion
      FROM purchase_request_revisions WHERE request_id=$1 AND version=1`, [source.requestId])).rows)
      .toEqual([{ conversion: source.line.conversion }]);
  } finally { await page.close(); }
});

it("P07/P08 authorizes a rejected delivery replacement and prints the exact original source", async () => {
  const source = await approvedItem("P08 synthetic replacement", 2, 10);
  const order = await issue([source]);
  const {page,form} = await receiptForm(receiver, order);
  try {
    await form.getByLabel("المقبول الآن", {exact:true}).fill("0");
    await form.getByLabel("المرفوض الآن", {exact:true}).fill("2");
    const rejected = await submitReceipt(page,form);
    expect(rejected.status(),await rejected.text()).toBe(201);
    expect(await effects(order)).toMatchObject({receipts:1,lots:0,movements:0,allocations:0});
    const {rows:[line]}=await fixture.db.query("SELECT id FROM goods_receipt_lines WHERE order_id=$1",[order.id]);
    const originalId=String(line.id);
    const input={orderId:order.id,orderVersion:1,originalReceiptLineId:originalId,quantity:"20",reason:"Replacement for torn packaging"};
    expect((await post(receiver,"receipt.replacement.approve",{document:input})).status()).toBe(403);
    const accepted=await receiptForm(receiver,order);
    try {
      const blocked=await submitReceipt(accepted.page,accepted.form);
      expect(blocked.status(),await blocked.text()).toBe(409);
      expect(await blocked.json()).toMatchObject({code:"replacement_required"});
    } finally {await accepted.page.close();}
    const approvalPage=await owner.newPage();
    await approvalPage.goto("/inventory/procurement/operations");
    await approvalPage.locator("article").filter({hasText:order.id.slice(0,8)}).getByRole("button").click();
    const approvalForm=approvalPage.getByTestId("replacement-decision");
    await approvalForm.getByLabel("بند الاستلام الأصلي").selectOption(originalId);
    await approvalForm.getByLabel("كمية الاستبدال بوحدة الأساس").fill("20");
    await approvalForm.getByLabel("سبب الاستبدال").fill(input.reason);
    const pending=submittedThrough(approvalPage,"receipt.replacement.approve");
    await approvalForm.getByRole("button",{name:"اعتماد الاستبدال"}).click();
    const approved=await pending;
    expect(approved.status(),await approved.text()).toBe(201);
    const {id:decisionId}=await approved.json();
    await approvalPage.close();
    const duplicate=await post(owner,"receipt.replacement.approve",{document:input});
    expect(duplicate.status(),await duplicate.text()).toBe(409);
    const replacement=await receiptForm(receiver,order);
    try {
      await replacement.form.getByLabel("اعتماد الاستبدال").selectOption(decisionId);
      const posted=await submitReceipt(replacement.page,replacement.form);
      expect(posted.status(),await posted.text()).toBe(201);
      const result=await posted.json();
      expect(await effects(order)).toMatchObject({receipts:2,lots:1,movements:1,allocations:1});
      await replacement.page.getByLabel("مستند الطباعة").selectOption("receipt:"+result.id);
      await replacement.page.emulateMedia({media:"print"});
      await replacement.page.getByText("استبدال لبند الاستلام", {exact:false}).filter({hasText:originalId}).waitFor();
      const extracted=execFileSync("pdftotext",["-","-"],{input:await replacement.page.pdf({format:"A4"}),encoding:"utf8"});
      expect(extracted.replaceAll(/[^a-z0-9-]/gi,"")).toContain(originalId);
    } finally {await replacement.page.close();}
  } finally {await page.close();}
},60000);

it("P11 observes a lost committed receipt after reload without resubmission, and keeps lookup actor-scoped",async()=>{
  const order=await issue([await approvedItem("P11 synthetic receipt",2,10)]);
  const {page,form}=await receiptForm(receiver,order);
  try{
    let submitted:{operationKey:string;document:{id:string}}|undefined;
    const intercepted=new Promise<void>((resolve,reject)=>{
      void page.route("**/api/inventory/procurement",async route=>{
        if(route.request().method()!=="POST" || route.request().postDataJSON().command!=="receipt.post")return route.fallback();
        try{
          submitted=route.request().postDataJSON();
          const server=await route.fetch();
          expect(server.status(),await server.text()).toBe(201);
          await route.abort();resolve();
        }catch(error){reject(error);}
      });
    });
    await form.getByRole("button",{name:"ترحيل الفحص والاستلام"}).click();
    await intercepted;
    await page.reload();
    await page.getByRole("button",{name:"التحقق من آخر استلام غير مؤكد"}).click();
    await page.getByRole("status").filter({hasText:submitted!.document.id}).waitFor();
    expect(await effects(order)).toMatchObject({receipts:1,movements:1,allocations:1,audits:1});
    const params=new URLSearchParams({view:"receipt-result",operationKey:submitted!.operationKey,receiptId:submitted!.document.id});
    const other=await purchaser.request.get(endpoint+"?"+params);
    expect(other.status()).toBe(200);expect(await other.json()).toEqual({status:"unconfirmed"});
    expect((await requester.request.get(endpoint+"?"+params)).status()).toBe(403);
  }finally{await page.close();}
},60000);

it("P32/P33 maps a workbook to a verified target, preserves original historic movements/payables and rejects duplicate imports",async()=>{
  const db=fixture.db;
  await db.query("INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES('P33-IMPORT-STORE','clinic','Synthetic import store','store')");
  const page=await owner.newPage();
  try{
    await page.goto("/inventory/procurement/setup");
    const ui=page.getByTestId("opening-import");
    await ui.locator("summary").click();
    await ui.getByLabel("مرجع المصدر",{exact:true}).fill("Synthetic opening P33");
    await ui.getByLabel("تاريخ الجرد الافتتاحي").fill("2026-10-14");
    await ui.locator("input[type=file]").setInputFiles("__tests__/fixtures/inventory-opening.xlsx");
    const previewResponse=submittedThrough(page,"opening.preview");
    await ui.getByRole("button",{name:"معاينة دون ترحيل"}).click();
    const preview=await previewResponse;expect(preview.status(),await preview.text()).toBe(200);
    expect(await preview.json()).toMatchObject({applicable:true,rows:[{rowKey:"XR01",costReview:true}]});
    await ui.getByText("تكلفة غير معلومة؛ راجعها",{exact:false}).waitFor();
    expect((await db.query("SELECT id FROM inventory_items WHERE name='P33 synthetic workbook item'")).rowCount).toBe(0);
    const saved=submittedThrough(page,"opening.apply");
    await ui.getByRole("button",{name:"تأكيد الدفعة المراجعة"}).click();
    const applied=await saved;
    expect(applied.status(),await applied.text()).toBe(200);
    const batch=await applied.json();const {itemId,movementId,lotId}=batch.rows[0];
    expect((await db.query("SELECT kind,qty::int,payable_id FROM inventory_movements WHERE id=$1",[movementId])).rows)
      .toEqual([{kind:"adjust",qty:10,payable_id:null}]);
    expect((await db.query("SELECT status,cost_status,lot_code FROM stock_lots WHERE id=$1",[lotId])).rows)
      .toEqual([{status:"accepted",cost_status:"missing",lot_code:"SYN-P33"}]);
    const replay=await owner.request.post(endpoint,{headers:{Origin:fixture.origin},data:applied.request().postDataJSON()});
    expect(replay.status()).toBe(200);expect(await replay.json()).toMatchObject({id:batch.id,replayed:true});
    const sameFile=await post(owner,"opening.preview",{sheet:applied.request().postDataJSON().sheet});
    expect(await sameFile.json()).toMatchObject({applicable:false,rows:[{issue:"duplicate_row"}]});
    // CSV headings are user-mapped; an existing opening cannot be imported as a second count.
    const csv="External,mode,itemId,baseUnit,precision,locationId,quantity,lot,expiry\nCSV-2,opening,"+itemId+",piece,0,P33-IMPORT-STORE,10,SYN-P33,2028-12-31";
    await ui.locator("input[type=file]").setInputFiles({name:"renamed.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
    await ui.getByLabel("مرجع السطر في المصدر",{exact:true}).selectOption("0");
    const csvReply=submittedThrough(page,"opening.preview");
    await ui.getByRole("button",{name:"معاينة دون ترحيل"}).click();
    expect(await (await csvReply).json()).toMatchObject({applicable:false,rows:[{issue:"opening_history_exists"}]});
    const download=page.waitForEvent("download");
    await ui.getByRole("button",{name:"تنزيل تقرير الصفوف المرفوضة"}).click();
    expect((await download).suggestedFilename()).toContain("rejections");
    const historic=await approvedItem("P32 synthetic legacy material",1,1);
    const {rows:[debt]}=await db.query("INSERT INTO payables(party_id,category,description,amount_minor,currency,base_amount_minor,created_by) VALUES($1,'supplier','Prior actual purchase',156,'YER',156,$2) RETURNING id",[supplierId,fixture.owner.username]);
    const {rows:[movement]}=await db.query("INSERT INTO inventory_movements(item_id,kind,qty,expiry_date,unit_cost_minor,reason,created_by,payable_id) VALUES($1,'in',12,'2028-12-31',13,'Prior purchase',$2,$3) RETURNING id",
      [historic.line.itemId,fixture.owner.username,debt.id]);
    const financialState=()=>db.query("SELECT (SELECT count(*)::int FROM payables) AS debts,(SELECT count(*)::int FROM expenses) AS cash,(SELECT amount_minor::int FROM payables WHERE id=$1) AS original",[debt.id]).then(r=>r.rows);
    const beforeMoney=await financialState();
    const itemLedger=()=>db.query("SELECT id,kind,qty::text,unit_cost_minor::text,payable_id,reason FROM inventory_movements WHERE item_id=$1 ORDER BY id",[historic.line.itemId]).then(r=>r.rows);
    const previous=await itemLedger();
    const sheet={source:"P32 historic register",cutover:"2026-10-14",rows:[{rowKey:"H1",mode:"history",itemId:String(historic.line.itemId),name:"",category:"",baseUnit:"piece",precision:"0",locationId:store,quantity:"12",lot:"",expiry:"",unitCostMinor:""}]};
    const historicalPreview=await post(owner,"opening.preview",{sheet});
    expect(await historicalPreview.json()).toMatchObject({applicable:true,rows:[{historyQuantity:"12.000"}]});
    const history=await post(owner,"opening.apply",{sheet,digest:(await historicalPreview.json()).digest});
    expect(history.status(),await history.text()).toBe(200);expect(await itemLedger()).toEqual(previous);expect(await financialState()).toEqual(beforeMoney);
    expect((await db.query("SELECT qty::int FROM inventory_movement_allocations WHERE movement_id=$1",[movement.id])).rows).toEqual([{qty:12}]);
    expect((await post(requester,"opening.preview",{sheet})).status()).toBe(403);
    const second=await owner.request.post(endpoint,{headers:{Origin:fixture.origin},data:{...applied.request().postDataJSON(),operationKey:randomUUID()}});
    expect(second.status()).toBe(409);
  }finally{await page.close();}
},60000);

it("P01/P04/P07/P09/P34 rejects forged branch, supplier and oversupply and keeps partial stock and demand distinct",async()=>{
  const source=await approvedItem("P07 partial original supply",3,50);
  const order=await issue([source]);
  expect(await effects(order)).toEqual(zero);
  const receipt={id:randomUUID(),version:1,orderId:order.id,orderVersion:1,supplierPartyId:supplierId,
    branchId:"clinic",actualArrivalDate:"2026-10-14",lines:[{orderLineId:order.lines[0].id,arrivedQuantity:"2",portions:[{
    id:randomUUID(),quantity:"2",disposition:"accepted",lotCode:"SYN-P07",expiryDate:"2028-04-02",locationId:store,damaged:false,reason:"Partial delivery verified"}]}]};
  const before=await fixture.db.query("SELECT count(*)::int AS n FROM payables");
  for(const overrides of [{branchId:"other"},{supplierPartyId:clinicianId}]){
    const forged=await post(receiver,"receipt.post",{document:{...receipt,...overrides}});
    expect(forged.status()).toBeGreaterThanOrEqual(400);
    expect(await effects(order)).toEqual(zero);
  }
  expect((await post(requester,"receipt.post",{document:receipt})).status()).toBe(403);
  const accepted=await post(receiver,"receipt.post",{document:receipt});
  expect(accepted.status(),await accepted.text()).toBe(201);
  const result=await accepted.json();
  expect(result.remaining[0]).toMatchObject({acceptedBaseQuantity:"100",remainingDeliveryBaseQuantity:"50"});
  const excess=await post(receiver,"receipt.post",{document:{...receipt,id:randomUUID(),lines:[{...receipt.lines[0],portions:[{...receipt.lines[0].portions[0],id:randomUUID()}]}]}});
  expect(excess.status()).toBeGreaterThanOrEqual(400);
  expect(await effects(order)).toMatchObject({receipts:1,lots:1,movements:1,allocations:1,audits:1});
  expect((await fixture.db.query("SELECT count(*)::int AS n FROM payables")).rows).toEqual(before.rows);
});

it("P49–P51 carries 100 → 70/30 → 72/20 and a doctor-to-doctor transfer through the same stock and patient trail",async()=>{
  const order=await issue([await approvedItem("P50 synthetic clinical supply",2,50)]);
  const {page,form}=await receiptForm(receiver,order);
  try{
    const delivered=await submitReceipt(page,form);expect(delivered.status()).toBe(201);
  }finally{await page.close();}
  const db=fixture.db,item=order.lines[0].itemId;
  const {rows:[lot]}=await db.query("SELECT id FROM stock_lots WHERE item_id=$1",[item]);
  const patient=(await db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic patient') RETURNING id",[randomUUID()])).rows[0].id;
  const visit=(await db.query("INSERT INTO visits(patient_id,patient_name,doctor_id) VALUES($1,'Synthetic patient',$2) RETURNING id",[patient,clinicianId])).rows[0].id;
  const money=()=>db.query("SELECT (SELECT count(*) FROM payables) AS debt,(SELECT count(*) FROM expenses) AS expenses").then(r=>r.rows);
  const beforeMoney=await money();
  async function at(location:string){
    const result=await owner.request.get(endpoint+"?view=custody");expect(result.status()).toBe(200);
    const view=await result.json();
    const place=view.locations.find((row:{id:string})=>row.id===location);
    const entry=place?.lots.find((r:{lotId:string})=>r.lotId===lot.id);
    return Number(entry?.quantity??0);
  }
  async function sendTo(from:string,to:string,qty:string,doctor:BrowserContext){
    const line={id:randomUUID(),lotId:lot.id,quantity:qty};
    const transfer={id:randomUUID(),fromLocationId:from,toLocationId:to,transitLocationId:transit,lines:[line],reason:"Counted handover of the same lot"};
    const sent=await post(owner,"custody.dispatch",{transfer});expect(sent.status(),await sent.text()).toBe(201);
    const ack=await post(doctor,"custody.acknowledge",{acknowledgement:{id:randomUUID(),transferId:transfer.id,reason:"Counted and accepted",
      lines:[{lineId:line.id,acceptedQuantity:qty,returnedQuantity:"0"}]}});
    expect(ack.status(),await ack.text()).toBe(201);
  }
  await sendTo(store,custody,"30",requester);
  expect([await at(store),await at(custody)]).toEqual([70,30]);
  const use=await post(requester,"custody.consume",{usage:{id:randomUUID(),locationId:custody,lotId:lot.id,quantity:"8",
    patientId:String(patient),visitId:String(visit),reason:"Eight confirmed pieces at this patient visit"}});
  expect(use.status(),await use.text()).toBe(201);
  const returned=await post(requester,"custody.return_to_store",{usage:{id:randomUUID(),locationId:custody,storeLocationId:store,lotId:lot.id,
    quantity:"2",reason:"Two unused pieces returned to the store"}});
  expect(returned.status(),await returned.text()).toBe(201);
  expect([await at(store),await at(custody)]).toEqual([72,20]);
  const next=await fixture.addStaff("doctor","transferdoctor","طبيب مستلم تجريبي");
  const newParty=(await db.query("INSERT INTO parties(name,kind) VALUES('Synthetic receiving doctor','doctor') RETURNING id")).rows[0].id;
  const newPlace="P51-"+randomUUID();
  await db.query("UPDATE users SET party_id=$1 WHERE id=$2",[newParty,next.id]);
  await db.query("INSERT INTO inventory_locations(id,branch_key,label,kind,doctor_party_id) VALUES($1,'clinic','Second custody','custody',$2)",[newPlace,newParty]);
  const nextDoctor=await fixture.signIn(browser,next.username);
  try{
    await sendTo(custody,newPlace,"5",nextDoctor);
    expect([await at(store),await at(custody),await at(newPlace)]).toEqual([72,15,5]);
    const count=await post(nextDoctor,"custody.stocktake",{stocktake:{id:randomUUID(),locationId:newPlace,lotId:lot.id,
      countedQuantity:"4",reason:"One piece under investigation"}});
    expect(count.status(),await count.text()).toBe(201);
    expect(await count.json()).toMatchObject({differenceQuantity:"-1",reviewRequired:true,automaticFinancialAdjustmentMinor:0});
    expect(await at(newPlace)).toBe(5);
    expect((await db.query("SELECT m.kind,m.qty::int,u.patient_id::int,u.visit_id::int FROM inventory_movements m LEFT JOIN custody_usage_events u ON u.movement_id=m.id WHERE m.item_id=$1 ORDER BY m.id",[item])).rows)
      .toEqual([{kind:"in",qty:100,patient_id:null,visit_id:null},{kind:"out",qty:8,patient_id:patient,visit_id:visit}]);
    expect(await money()).toEqual(beforeMoney);
  }finally{await nextDoctor.close();}
},60000);

it("R167 imports a verified doctor's counted opening once and keeps clinic, patient and supplier ledgers distinct",async()=>{
  const base={rowKey:"C1",mode:"opening",itemId:"",name:"Counted synthetic custody pack",category:"materials",baseUnit:"piece",precision:"0",
    locationId:custody,doctorPartyId:String(clinicianId),quantity:"12",lot:"SYN-OPENING-C",expiry:"2028-10-14",unitCostMinor:"17"};
  const sheet={source:"Signed custody count",cutover:"2026-10-14",rows:[base]};
  const invalid=await post(owner,"opening.preview",{sheet:{...sheet,rows:[{...base,doctorPartyId:String(supplierId)}]}});
  expect(await invalid.json()).toMatchObject({applicable:false,rows:[{issue:"location_forbidden"}]});
  const count=()=>fixture.db.query("SELECT (SELECT count(*) FROM expenses) AS expenses,(SELECT count(*) FROM payables) AS debts,(SELECT count(*) FROM custody_usage_events) AS consumption").then(r=>r.rows);
  const before=await count();
  const initial=await post(owner,"opening.preview",{sheet});expect(initial.status()).toBe(200);
  const preview=await initial.json();expect(preview.applicable).toBe(true);
  const payload={command:"opening.apply",operationKey:randomUUID(),sheet,digest:preview.digest};
  const replies=await Promise.all([1,2].map(()=>owner.request.post(endpoint,{headers:{Origin:fixture.origin},data:payload})));
  const results=await Promise.all(replies.map(async reply=>{expect(reply.status(),await reply.text()).toBe(200);return reply.json();}));
  expect(results.map(row=>row.id)).toEqual([results[0].id,results[0].id]);
  expect(results.map(row=>row.replayed).sort()).toEqual([false,true]);
  const {itemId,lotId,movementId}=results[0].rows[0];
  expect((await fixture.db.query(`SELECT m.kind,m.qty::int,m.unit_cost_minor::int,m.payable_id,l.location_id,
    l.cost_snapshot->>'doctorPartyId' AS doctor,l.cost_snapshot->>'cutover' AS cutover,l.cost_snapshot->>'sourceRow' AS source,
    l.cost_snapshot->'conversion'->>'baseUnit' AS unit,a.qty::int AS assigned FROM inventory_movements m JOIN stock_lots l ON l.movement_id=m.id
    JOIN inventory_movement_allocations a ON a.movement_id=m.id AND a.lot_id=l.id WHERE m.id=$1`,[movementId])).rows)
    .toEqual([{kind:"adjust",qty:12,unit_cost_minor:17,payable_id:null,location_id:custody,doctor:String(clinicianId),cutover:sheet.cutover,source:"C1",unit:"piece",assigned:12}]);
  const custodyRead=await requester.request.get(endpoint+"?view=custody");
  const statement=(await custodyRead.json()).locations.find((l:{id:string})=>l.id===custody);
  expect(statement.lots).toContainEqual(expect.objectContaining({lotId,quantity:"12"}));
  const value=await owner.request.get("/api/inventory/value");
  expect(value.status()).toBe(200);
  const report=await value.json();
  expect(report.items).toContainEqual(expect.objectContaining({id:itemId,qty:12,valueMinor:204,costStatus:"known"}));
  expect(await count()).toEqual(before);
});
