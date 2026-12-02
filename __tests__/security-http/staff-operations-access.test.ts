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

it("grants aggregate report reading, then printing and downloads, while keeping raw options and clinical detail closed", async () => {
  const staff = await fixture.addStaff("cashier", "room", "قارئ تقرير إشغال اصطناعي");
  const employee = await fixture.signIn(browser, staff.username);
  const path = "/api/reports?report=chair-utilization&preset=today";
  try {
    await change(staff.id, {"reports.unified.view":true});
    const read = await employee.request.get(path);
    expect(read.status(), await read.text()).toBe(200);
    expect((await read.json()).result.report).toBe("chair-utilization");
    expect((await employee.request.get("/api/reports?report=options")).status()).toBe(403);
    expect((await employee.request.get("/api/reports?report=patients")).status()).toBe(403);
    expect((await employee.request.get(path + "&format=csv")).status()).toBe(403);
    await change(staff.id, {"reports.unified.print":true, "reports.unified.export":true});
    const page = await employee.newPage();
    await page.goto("/reports?report=chair-utilization&preset=today");
    await page.locator('a[href*="/print/report"]').first().waitFor();
    for (const format of ["csv","xls"]) {
      const file = await employee.request.get(path + "&format=" + format);
      expect(file.status(), String(file.status())).toBe(200);
      expect(file.headers()["content-disposition"]).toContain("chair-utilization." + format);
      expect(file.headers()["cache-control"]).toContain("no-store");
    }
    await page.goto("/print/report?report=chair-utilization&preset=today");
    await page.getByRole("button",{name:"اطبع",exact:true}).waitFor();
    await change(staff.id,{"reports.unified.print":false, "reports.unified.export":false});
    await page.getByRole("button",{name:"اطبع",exact:true}).click();
    await expect.poll(()=>page.getByRole("button",{name:"اطبع",exact:true}).count()).toBe(0);
    expect((await employee.request.get(path+"&format=xls")).status()).toBe(403);
    expect((await employee.request.get(path)).status()).toBe(200);
    expect((await employee.request.get("/api/reports/daily-clinic")).status()).toBe(403);
    const recap = "/api/report?date=2034-03-01";
    expect((await employee.request.get(recap)).status()).toBe(403);
    await change(staff.id,{"reports.day.view":true});
    const aggregate = await employee.request.get(recap);
    expect(aggregate.status()).toBe(200);
    expect((await aggregate.json()).plannedToday).toEqual([]);
    expect((await employee.request.get(recap+"&output=print")).status()).toBe(403);
    expect((await employee.request.get(recap+"&output=share",{maxRedirects:0})).status()).toBe(403);
    await change(staff.id,{"reports.day.share":true, "reports.day.print":true});
    const share = await employee.request.get(recap+"&output=share",{maxRedirects:0});
    expect(share.status()).toBe(302);
    const summaryLink = new URL(share.headers().location);
    expect(summaryLink.origin).toBe("https://wa.me");
    expect(summaryLink.searchParams.get("text")).toContain("الحضور:");
    expect((await employee.request.get(recap+"&output=print")).status()).toBe(200);
    await change(staff.id,{"reports.day.print":false,"reports.day.share":false});
    expect((await employee.request.get(recap+"&output=share",{maxRedirects:0})).status()).toBe(403);
    await change(staff.id,{"reports.daily-clinic.view":true});
    expect((await employee.request.get("/api/reports/daily-clinic?date=2034-03-01")).status()).toBe(200);
    expect((await employee.request.get("/api/reports/daily-clinic?date=2034-03-01&print=1")).status()).toBe(403);
  } finally { await employee.close(); }
});

it("prints linked employee documents without peer pay or draft contract amendments and restricts external messaging to the registered recipient", async () => {
  const staff = await fixture.addStaff("cashier", "documents", "موظف مستندات اصطناعي");
  const peer = await fixture.addStaff("cashier", "documents-peer", "زميل خاص اصطناعي");
  const employee = await fixture.signIn(browser,staff.username);
  const query = (sql:string, args?:unknown[])=>fixture.db.query(sql,args);
  const ids = (await query("INSERT INTO hr_staff(user_id,full_name,created_by) VALUES($1,$2,'test'),($3,$4,'test') RETURNING id",
    [staff.id,staff.name,peer.id,peer.name])).rows;
  const contracts = (await query(`INSERT INTO hr_contracts(staff_id,contract_number,template_kind,title,status,start_date,end_date,compensation_kind,created_by)
    VALUES ($1,'OPS-CON-A','support_staff','Own approved','approved',CURRENT_DATE,CURRENT_DATE+8,'salary','test'),
    ($2,'OPS-CON-B','support_staff','Peer approved','approved',CURRENT_DATE,CURRENT_DATE+8,'salary','test') RETURNING id`,[ids[0].id,ids[1].id])).rows;
  await query(`INSERT INTO hr_contracts(staff_id,parent_contract_id,version_number,contract_number,template_kind,title,status,start_date,compensation_kind,created_by)
    VALUES ($1,$2,2,'OPS-CON-DRAFT','support_staff','Pending private amendment','draft',CURRENT_DATE,'salary','test')`,
    [ids[0].id,contracts[0].id]);
  const period = (await query("INSERT INTO hr_payroll_periods(period_key,name,start_date,end_date,created_by) VALUES('2034-03','Synthetic March','2034-03-01','2034-03-31','test') RETURNING id")).rows[0].id;
  const run = (await query("INSERT INTO hr_payroll_runs(period_id,currency,status,created_by) VALUES($1,'YER','approved','test') RETURNING id",[period])).rows[0].id;
  await query(`INSERT INTO hr_payroll_items(run_id,staff_id,currency,base_salary_minor,net_due_minor,remaining_minor)
    VALUES($1,$2,'YER',11000,11000,11000),($1,$3,'YER',87000,87000,87000)`,[run,ids[0].id,ids[1].id]);
  const patient = (await query("INSERT INTO patients(patient_number,full_name,phone) VALUES('OPS-NOSEND','Synthetic outbound recipient','771234321') RETURNING id")).rows[0].id;
  try {
    await change(staff.id,{"hr.reports.workforce":true, "hr.reports.contracts":true, "hr.contracts.print":true,
      "hr.staff.print":true, "hr.payroll.print":true, "communications.outbound.view":true, "communications.outbound.send":true});
    const summary = await (await employee.request.get("/api/hr/reports")).json();
    expect(summary.expiringContracts.map((row:{id:string})=>String(row.id))).toEqual([String(contracts[0].id)]);
    expect(summary).not.toHaveProperty("payrollSummaryByCurrency");
    const page = await employee.newPage();
    await page.goto("/hr/documents");
    expect(await page.getByRole("link",{name:/OPS-CON-A/}).count()).toBe(1);
    expect(await page.getByRole("link",{name:/OPS-CON-B/}).count()).toBe(0);
    await page.goto("/print/hr/payroll/"+run);
    await page.getByText(staff.name, {exact:true}).first().waitFor();
    expect(await page.locator("body").innerText()).not.toContain(peer.name);
    await page.goto("/print/hr/staff");
    await page.getByText(staff.name, {exact:true}).first().waitFor();
    expect(await page.locator("body").innerText()).not.toContain(peer.name);
    await page.goto("/print/hr/contracts/"+contracts[0].id);
    expect(await page.locator("body").innerText()).not.toContain("OPS-CON-DRAFT");
    const peerDocument = await employee.request.get("/print/hr/contracts/"+contracts[1].id);
    expect(await peerDocument.text()).not.toContain("Peer approved");
    const send = (data:object)=> employee.request.post("/api/messages/outbound",{headers:{Origin:fixture.origin},data});
    expect((await send({channel:"sms", to:"779999999",body:"unapproved request"})).status()).toBe(403);
    expect((await send({channel:"sms", patientId:patient,to:"779999999",body:"unapproved address"})).status()).toBe(403);
    const delivery = await send({channel:"sms",patientId:patient,body:"Consent fixture"});
    expect(delivery.status(), await delivery.text()).toBe(409);
    const deliveries = (await query(`INSERT INTO message_deliveries(channel,patient_id,counterpart,body,status,created_by) VALUES
      ('sms',$1,'771234321','Scoped prior attempt','failed',$2),('sms',$1,'771234321','Unrelated employee attempt','failed',$3) RETURNING id`,
      [patient,staff.username,peer.username])).rows;
    for (const [index, actor] of [staff,peer].entries()) {
      await query("INSERT INTO audit_log(action,entity,summary,details,actor,actor_role) VALUES('messaging.send','patient','Synthetic',$1::jsonb,$2,$3)",
        [JSON.stringify({actorUserId:actor.id,deliveryId:deliveries[index].id}),actor.username,"cashier"]);
    }
    const selectedLog = await employee.request.get("/api/messages/outbound?patientId="+patient);
    expect((await selectedLog.json()).rows.map((row:{body:string})=>row.body)).toEqual(["Scoped prior attempt"]);
    const log = await employee.request.get("/api/messages/outbound");
    expect((await log.json()).rows).toEqual([]);
    const ledger = await query("SELECT id FROM message_deliveries WHERE status='sent' AND patient_id=$1",[patient]);
    expect(ledger.rowCount).toBe(0);
    await change(staff.id,{"hr.payroll.print":false,"communications.outbound.view":false,"communications.outbound.send":false});
    await page.goto("/print/hr/payroll/"+run);
    expect(await page.locator("body").innerText()).not.toContain(staff.name);
    expect((await employee.request.get("/api/messages/outbound?patientId="+patient)).status()).toBe(403);
  } finally { await employee.close(); }
});
