import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

const cancelGrant = "finance.invoices.cancel";
const reason = "أُصدرت الفاتورة التجريبية بالخطأ";
let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser, owner: BrowserContext, employee: BrowserContext;
let operatorId: number, patientId: number, serviceId: number, clinicianId: number;

beforeAll(async () => {
  fixture = await staffAccessFixture();
  browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
  owner = await fixture.signIn(browser, fixture.owner.username);
  const tag = `CANCEL-${randomUUID()}`;
  const insert = async (text: string) => (await fixture.db.query<{id:number}>(text, [tag])).rows[0].id;
  clinicianId = await insert("INSERT INTO parties(name,kind) VALUES($1,'doctor') RETURNING id");
  serviceId = await insert("INSERT INTO services(name,price_minor,is_active,price_configured) VALUES($1,20000,true,true) RETURNING id");
  await fixture.db.query(`INSERT INTO cashier_shifts(opened_by) SELECT $1
    WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')`, [tag]);
});
beforeEach(async () => {
  const patient = await fixture.db.query<{id:number}>(
    "INSERT INTO patients(patient_number,full_name) VALUES($1,'مريض إلغاء تجريبي') RETURNING id", [`CANCEL-${randomUUID()}`]);
  patientId = patient.rows[0].id;
  const operator = await fixture.addStaff("reception", `cancel-${randomUUID().slice(0,6)}`, "موظف إلغاء تجريبي");
  operatorId = operator.id;
  employee = await fixture.signIn(browser, operator.username);
});
afterEach(async () => {
  if (!browser) return;
  await Promise.all(browser.contexts().filter(context => context !== owner).map(context => context.close()));
  await Promise.all(owner.pages().map(page => page.close()));
});
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function setGrants(id: number, grants: Record<string,boolean>) {
  const target = await owner.request.get(`/api/staff-access/${id}`);
  expect(target.status()).toBe(200);
  const result = await owner.request.patch(`/api/staff-access/${id}`, {headers:{Origin:fixture.origin},
    data:{expectedRevision:(await target.json()).revision, grants, reason:"مراجعة صلاحيات التحصيل والإلغاء التجريبية"}});
  expect(result.status(), await result.text()).toBe(200);
}
async function bill() {
  const result = await owner.request.post("/api/invoices", {headers:{Origin:fixture.origin},
    data:{patientId, currency:"YER", idempotencyKey:randomUUID(), items:[{serviceId,doctorId:clinicianId}]}});
  expect(result.status(), await result.text()).toBe(201);
  return await result.json() as {id:number; invoiceNumber:string; status:string};
}
function cancel(context: BrowserContext, id: number, why = reason) {
  return context.request.patch(`/api/invoices/${id}`, {headers:{Origin:fixture.origin}, data:{status:"cancelled",reason:why,confirmed:true}});
}
let receiptAmount = 42;
function pay(id: number) {
  return owner.request.post("/api/payments", { headers: {Origin:fixture.origin, "Idempotency-Key":randomUUID()},
    data:{patientId,invoiceId:id,currency:"YER",amount:String(++receiptAmount),method:"cash"}});
}
async function invoiceState(id: number) {
  return (await fixture.db.query<{status:string}>("SELECT status FROM invoices WHERE id=$1", [id])).rows[0].status;
}
async function financialSources(id: number) {
  const snapshot = await fixture.db.query(`SELECT
    (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY id), '[]') FROM payments p WHERE invoice_id=$1) AS receipts,
    (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM invoice_items i WHERE invoice_id=$1) AS lines,
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM doctor_commission_history r WHERE party_id=$2) AS rates,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM commission_case_overrides c WHERE doctor_id=$2) AS commissions,
    (SELECT count(*)::int FROM journal_manual) AS journals`, [id,clinicianId]);
  return snapshot.rows[0];
}
async function cancelAudits(id: number) {
  return (await fixture.db.query("SELECT actor,details FROM audit_log WHERE action='invoice.cancel' AND entity_id=$1 ORDER BY id", [String(id)])).rows;
}

it("requires a separate cancellation grant, preserves source rows and checks the same open session after revocation", async () => {
  const first = await bill();
  await setGrants(operatorId,{"finance.invoices.create":true,"finance.receipts.print-own":true});
  expect((await cancel(employee,first.id)).status()).toBe(403);
  expect(await invoiceState(first.id)).toBe("open");
  expect(await cancelAudits(first.id)).toHaveLength(0);
  await setGrants(operatorId,{[cancelGrant]:true});
  expect((await cancel(employee,first.id," ")).status()).toBe(400);
  const sources = await financialSources(first.id);
  expect(sources.lines).toMatchObject([{doctor_id:clinicianId,service_id:serviceId}]);
  const result = await cancel(employee,first.id);
  expect(result.status(),await result.text()).toBe(200);
  expect(await invoiceState(first.id)).toBe("cancelled");
  expect(await cancelAudits(first.id)).toHaveLength(1);
  expect(await financialSources(first.id)).toEqual(sources);
  const second = await bill();
  await setGrants(operatorId,{[cancelGrant]:false});
  expect((await cancel(employee,second.id)).status()).toBe(403);
  expect(await invoiceState(second.id)).toBe("open");
  const admin = await fixture.addStaff("admin", "cancel-admin", "مدير إلغاء تجريبي");
  const other = await fixture.signIn(browser, admin.username);
  await setGrants(admin.id,{[cancelGrant]:false});
  expect((await cancel(other,second.id)).status()).toBe(403);
  await setGrants(admin.id,{[cancelGrant]:true});
  expect((await cancel(other,second.id)).status()).toBe(200);
  const ownerBill = await bill();
  expect((await cancel(owner,ownerBill.id)).status()).toBe(200);
  expect(await invoiceState(ownerBill.id)).toBe("cancelled");
});

it("limits an assistant's explicit grant to today's patients and rechecks scope before saving", async () => {
  const billForToday = await bill();
  const assistant = await fixture.addStaff("assistant", "cancel-assistant", "مساعد إلغاء تجريبي");
  const actor = await fixture.signIn(browser, assistant.username);
  await setGrants(assistant.id, { [cancelGrant]: true });
  const review = () => actor.request.get(`/api/invoices/${billForToday.id}?view=cancellation`);
  expect((await review()).status()).toBe(404);
  expect((await cancel(actor, billForToday.id)).status()).toBe(404);
  const visit = await fixture.db.query<{ id: number }>(
    "INSERT INTO visits(patient_id,patient_name) VALUES($1,'Synthetic same-day patient') RETURNING id", [patientId]);
  expect(await (await review()).json()).toMatchObject({ id: billForToday.id, canCancel: true });
  await fixture.db.query("UPDATE visits SET arrived_at = arrived_at - interval '2 days' WHERE id=$1", [visit.rows[0].id]);
  expect((await cancel(actor, billForToday.id)).status()).toBe(404);
  expect(await invoiceState(billForToday.id)).toBe("open");
  expect(await cancelAudits(billForToday.id)).toHaveLength(0);
  await fixture.db.query("UPDATE visits SET arrived_at = now() WHERE id=$1", [visit.rows[0].id]);
  expect((await cancel(actor, billForToday.id)).status()).toBe(200);
  expect(await cancelAudits(billForToday.id)).toHaveLength(1);
});

it("keeps a linked receipt intact and serializes a concurrent collection against delegated cancellation", async () => {
  await setGrants(operatorId,{[cancelGrant]:true});
  const linked = await bill();
  const paid = await pay(linked.id);
  expect(paid.status(),await paid.text()).toBe(201);
  const sources = await financialSources(linked.id);
  expect(sources.receipts).toHaveLength(1);
  expect((await cancel(employee,linked.id)).status()).toBe(409);
  expect(await invoiceState(linked.id)).toBe("open");
  expect(await financialSources(linked.id)).toEqual(sources);
  expect(await cancelAudits(linked.id)).toHaveLength(0);
  const racing = await bill();
  const [collected, cancelled] = await Promise.all([pay(racing.id),cancel(employee,racing.id)]);
  const saved = await financialSources(racing.id);
  if (collected.status() === 201) {
    expect(cancelled.status()).toBe(409);
    expect(await invoiceState(racing.id)).toBe("open");
    expect(saved.receipts).toHaveLength(1);
    expect(await cancelAudits(racing.id)).toHaveLength(0);
  } else {
    expect(cancelled.status(),await cancelled.text()).toBe(200);
    expect([400,409]).toContain(collected.status());
    expect(await invoiceState(racing.id)).toBe("cancelled");
    expect(saved.receipts).toHaveLength(0);
    expect(await cancelAudits(racing.id)).toHaveLength(1);
  }
});

it("refuses a paid invoice, a linked visit and a closed period without changing the original financial records", async () => {
  await setGrants(operatorId,{[cancelGrant]:true});
  const paid = await bill();
  const markPaid = await owner.request.patch(`/api/invoices/${paid.id}`, {headers:{Origin:fixture.origin},data:{status:"paid"}});
  expect(markPaid.status(), await markPaid.text()).toBe(200);
  const paidSources = await financialSources(paid.id);
  expect((await cancel(employee,paid.id)).status()).toBe(409);
  expect(await invoiceState(paid.id)).toBe("paid");
  expect(await financialSources(paid.id)).toEqual(paidSources);
  const linked = await bill();
  await fixture.db.query(`INSERT INTO visits(patient_id,patient_name,status,invoice_id)
    VALUES($1,'مريض ارتباط تجريبي','waiting',$2)`, [patientId,linked.id]);
  expect((await cancel(employee,linked.id)).status()).toBe(409);
  expect(await invoiceState(linked.id)).toBe("open");
  expect(await cancelAudits(linked.id)).toHaveLength(0);
  const closed = await bill();
  await fixture.db.query("UPDATE invoices SET created_at='1997-01-01 12:00:00+00' WHERE id=$1", [closed.id]);
  async function period(value?: string) {
    const r = await owner.request.get("/api/settings");
    expect(r.status()).toBe(200);
    const settings = await r.json();
    if (value !== undefined) {
      const change = await owner.request.patch("/api/settings", {headers:{Origin:fixture.origin},data:{
        "finance.locked_before":value,
        __versions:{"finance.locked_before":settings.__versions["finance.locked_before"] ?? null},
        __reason:"تجربة منع إلغاء فاتورة فترة مقفلة",
      }});
      expect(change.status(),await change.text()).toBe(200);
    }
    return String(settings["finance.locked_before"] ?? "");
  }
  const previous = await period("1998-01-01");
  try {
    const before = await financialSources(closed.id);
    expect((await cancel(employee,closed.id)).status()).toBe(409);
    expect(await invoiceState(closed.id)).toBe("open");
    expect(await financialSources(closed.id)).toEqual(before);
  } finally { await period(previous); }
});

it("keeps a paid invoice closed to a receptionist whose invoice-creation permission was revoked", async () => {
  const selected = await bill();
  const changeStatus = (actor: BrowserContext, status: "open" | "paid") =>
    actor.request.patch(`/api/invoices/${selected.id}`, { headers: { Origin: fixture.origin }, data: { status } });
  expect((await changeStatus(owner, "paid")).status()).toBe(200);
  await setGrants(operatorId, { "finance.invoices.create": false, [cancelGrant]: true });
  expect((await changeStatus(employee, "open")).status()).toBe(403);
  expect(await invoiceState(selected.id)).toBe("paid");
  await setGrants(operatorId, { "finance.invoices.create": true });
  expect((await changeStatus(employee, "open")).status()).toBe(200);
  expect(await invoiceState(selected.id)).toBe("open");
  expect((await cancel(employee, selected.id)).status()).toBe(409);
});

it("shows the selected invoice and effect in Arabic before a granted employee confirms, then rereads the saved status", async () => {
  await setGrants(operatorId,{[cancelGrant]:true});
  const selected = await bill();
  const page = await employee.newPage();
  await page.goto("/staff/finance");
  await page.getByLabel("رقم الفاتورة في النظام").fill(String(selected.id));
  await page.getByRole("button", {name:"إلغاء فاتورة بالخطأ"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(selected.invoiceNumber, {exact:true}).waitFor();
  const confirm = dialog.getByRole("button", {name:"تأكيد إلغاء الفاتورة"});
  expect(await confirm.isEnabled()).toBe(false);
  await dialog.getByLabel("سبب الإلغاء").fill(reason);
  expect(await invoiceState(selected.id)).toBe("open");
  const evidence = process.env.STAFF_ACCESS_EVIDENCE_DIR;
  if (evidence) {
    await mkdir(evidence, {recursive:true});
    await page.screenshot({path:join(evidence,"desktop-cancel-impact.png")});
  }
  const saved = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith(`/api/invoices/${selected.id}`));
  const reread = page.waitForResponse(r => r.request().method() === "GET" && r.url().endsWith(`/api/invoices/${selected.id}?view=cancellation`));
  await confirm.click();
  const receipt = await saved;
  expect(receipt.status()).toBe(200);
  expect(await receipt.json()).toMatchObject({id:selected.id, status:"cancelled", cancellation:{reason,impactMinor:-20000,currency:"YER"}});
  expect(await (await reread).json()).toMatchObject({id:selected.id, status:"cancelled"});
  await dialog.getByRole("status").filter({hasText:`تم إلغاء الفاتورة ${selected.invoiceNumber}`}).waitFor();
  await expect.poll(() => invoiceState(selected.id)).toBe("cancelled");
  const repeated = await cancel(employee,selected.id);
  expect(repeated.status()).toBe(409);
  expect(await cancelAudits(selected.id)).toHaveLength(1);
});
