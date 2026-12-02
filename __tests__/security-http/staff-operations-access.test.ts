import { chromium, type Browser, type BrowserContext } from "playwright";
import { beforeAll, afterAll, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

let fixture: Awaited<ReturnType<typeof staffAccessFixture>>, browser: Browser, owner: BrowserContext;
beforeAll(async () => {
  fixture = await staffAccessFixture();
  browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
  owner = await fixture.signIn(browser, fixture.owner.username);
}, 120_000);
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function change(target: number, grants: Record<string,boolean>) {
  const path = "/api/staff-access/" + target;
  const { revision } = await (await owner.request.get(path)).json();
  const saved = await owner.request.patch(path, { headers: { Origin: fixture.origin }, data: { expectedRevision: revision, grants, reason: "مراجعة نطاق العمل الاصطناعي" } });
  expect(saved.status(), await saved.text()).toBe(200);
}

it("grants a cashier a private staff conversation, enforces employee ownership and withdraws sending from its open session", async () => {
  const cashier = await fixture.addStaff("cashier","direct","موظف محادثة اصطناعي");
  const peer = await fixture.addStaff("reception","peer","موظف استقبال اصطناعي");
  const account = await fixture.signIn(browser, cashier.username);
  const peerContext = await fixture.signIn(browser, peer.username);
  const patient = (await fixture.db.query("INSERT INTO patients(patient_number,full_name) VALUES('OPS-PRIVATE','Synthetic private patient') RETURNING id")).rows[0];
  await fixture.db.query(`INSERT INTO messages(sender_type,sender_patient_id,recipient_type,body,kind) VALUES('patient',$1,'staff_all','Sensitive patient message','text')`, [patient.id]);
  const send = (context: BrowserContext, target: number, body: string) => context.request.post("/api/messages", {headers:{Origin:fixture.origin},data:{to:{type:"user",id:target},body,kind:"text"}});
  try {
    expect((await account.request.get("/api/messages?conversations=1")).status()).toBe(403);
    await change(cashier.id, {"communications.messages.view":true,"communications.messages.send":true,"communications.messages.edit-own":true});
    const response = await account.request.get("/api/messages?conversations=1");
    expect(response.status()).toBe(200);
    const threads = await response.json();
    expect(threads).toMatchObject({ patients:[], broadcast:null, urgent:0 });
    expect(JSON.stringify(threads)).not.toContain("Sensitive patient message");
    expect((await account.request.get("/api/messages?withPatient="+patient.id)).status()).toBe(403);
    const sent = await send(account,peer.id,"Synthetic message for one colleague");
    expect(sent.status(),await sent.text()).toBe(201);
    const { id } = await sent.json();
    const edit = (context: BrowserContext) => context.request.patch("/api/messages",{headers:{Origin:fixture.origin},data:{id,body:"Synthetic corrected message"}});
    expect((await edit(peerContext)).status()).toBe(403);
    expect((await edit(account)).status()).toBe(200);
    const page = await account.newPage();
    await page.goto("/messages");
    await page.getByText(peer.name,{exact:true}).first().click();
    await page.getByText("Synthetic corrected message",{exact:true}).first().waitFor();
    await change(cashier.id,{"communications.messages.send":false});
    expect((await send(account,peer.id,"Must not persist")).status()).toBe(403);
    expect((await fixture.db.query("SELECT count(*)::int AS n FROM messages WHERE body='Must not persist'")).rows[0].n).toBe(0);
    expect((await account.request.get("/api/messages/outbound")).status()).toBe(403);
  } finally { await account.close(); await peerContext.close(); }
});

it("permits only the bound owner to download full CSV and gives other staff independent aggregate HR and operational setting rights", async () => {
  const staff = await fixture.addStaff("cashier","report","موظف تشغيل اصطناعي");
  const unbound = await fixture.addStaff("admin","unbound","مدير غير مربوط");
  const employee = await fixture.signIn(browser,staff.username);
  const admin = await fixture.signIn(browser,unbound.username);
  try {
    expect((await admin.request.get("/api/export?table=patients")).status()).toBe(403);
    const exported = await owner.request.get("/api/export?table=patients");
    expect(exported.status()).toBe(200);
    expect(exported.headers()["content-type"]).toContain("text/csv");
    await change(staff.id,{"hr.reports.workforce":true,"settings.view":true,"settings.operational.edit":true});
    const report = await employee.request.get("/api/hr/reports");
    expect(report.status(),await report.text()).toBe(200);
    const summary = await report.json();
    expect(summary.staffSummary).toBeDefined();
    expect(summary).not.toHaveProperty("expiringContracts");
    expect(summary).not.toHaveProperty("payrollSummaryByCurrency");
    const page = await employee.newPage();
    await page.goto("/hr/reports");
    await page.getByText("إجمالي الطاقم",{exact:false}).first().waitFor();
    const view = await employee.request.get("/api/settings");
    expect(view.status(),await view.text()).toBe(200);
    const settings = await view.json();
    expect(settings.__canWrite).toContain("clinic.address");
    expect(settings).not.toHaveProperty("workflow.doctor_financial_view");
    const alter = (data: object) => employee.request.patch("/api/settings",{headers:{Origin:fixture.origin},data});
    expect((await alter({"clinic.address":"Not persisted","workflow.doctor_financial_view":"full",__versions:{"clinic.address":settings.__versions["clinic.address"],"workflow.doctor_financial_view":null}})).status()).toBe(403);
    expect((await alter({"clinic.address":"Synthetic operating address",__versions:{"clinic.address":settings.__versions["clinic.address"]}})).status()).toBe(200);
    await change(staff.id,{"settings.operational.edit":false,"hr.reports.workforce":false});
    expect((await employee.request.get("/api/hr/reports")).status()).toBe(403);
    expect((await employee.request.get("/api/export?table=patients")).status()).toBe(403);
  } finally { await employee.close(); await admin.close(); }
});
