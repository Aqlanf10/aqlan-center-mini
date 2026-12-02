import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type APIResponse, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";
import { authedGet, baseUrl, harness } from "./_server";

const issueInvoice = "finance.invoices.create";
const inventoryView = "inventory.references.view";
const inventoryCreate = "inventory.items.create";
let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser, owner: BrowserContext;
let patientId: number, serviceId: number;

beforeAll(async () => {
  fixture = await staffAccessFixture();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  owner = await fixture.signIn(browser, fixture.owner.username);
  const { rows: [patient] } = await fixture.db.query<{id: number}>(
    "INSERT INTO patients(patient_number, full_name) VALUES($1, 'مريض تجريبي للصلاحيات') RETURNING id", [`QA-${randomUUID()}`]);
  const { rows: [service] } = await fixture.db.query<{id: number}>(
    "INSERT INTO services(name, price_minor, is_active, price_configured) VALUES($1, 20000, TRUE, TRUE) RETURNING id", [`QA-${randomUUID()}`]);
  patientId = patient.id;
  serviceId = service.id;
});
afterEach(async () => {
  if (!browser) return;
  await Promise.all(browser.contexts().filter(context => context !== owner).map(context => context.close()));
  await Promise.all(owner.pages().map(page => page.close()));
});
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function status(response: APIResponse, expected: number) {
  if (response.status() === expected) return;
  const error = await response.json().catch(() => null) as { code?: string; message?: string } | null;
  expect(response.status(), `${response.url()} ${error?.code ?? ""} ${error?.message ?? ""}`).toBe(expected);
}
async function profile(target: number, context = owner) {
  const response = await context.request.get(`/api/staff-access/${target}`);
  await status(response, 200);
  return await response.json() as { revision: string; editable: boolean; isOwner: boolean;
    grants: Record<string,boolean>; overrides: Record<string,boolean>; delegated: string[] };
}
function patch(context: BrowserContext, target: number, expectedRevision: string,
  grants: Record<string,boolean|null>, delegable?: string[]) {
  return context.request.patch(`/api/staff-access/${target}`, { headers: { Origin: fixture.origin },
    data: { expectedRevision, grants, reason: "تحقق دورة صلاحيات موظف تجريبي", ...(delegable ? {delegable} : {}) } });
}
async function change(target: number, grants: Record<string,boolean|null>, delegable?: string[]) {
  const current = await profile(target);
  await status(await patch(owner, target, current.revision, grants, delegable), 200);
}
function invoice(context: BrowserContext) {
  return context.request.post("/api/invoices", { headers: { Origin: fixture.origin },
    data: { patientId, currency: "YER", items: [{ serviceId }], idempotencyKey: randomUUID() } });
}
async function openEmployee(page: Page, username: string) {
  const directory = page.getByRole("region", {name: "دليل الطاقم"});
  const switchEmployee = page.getByRole("button", {name:"تغيير الموظف"});
  if (await switchEmployee.isVisible()) await switchEmployee.click();
  await directory.getByLabel("بحث عن موظف").fill(username);
  await directory.getByRole("button", {name: new RegExp(username)}).click();
}
async function grant(page: Page, key: string) {
  const row = page.locator(`[data-action="${key}"]`);
  const group = page.locator("details").filter({has: row});
  if (await group.getAttribute("open") === null) await group.locator("summary").click();
  return row.locator("input[data-grant]");
}
async function screenshot(page: Page, name: string) {
  const dir = process.env.STAFF_ACCESS_EVIDENCE_DIR;
  if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({path: join(dir, `${name}.png`)}); }
}
async function save(page: Page, target: number) {
  await page.getByRole("button", {name: "مراجعة التغييرات"}).click();
  const saved = page.waitForResponse(r => new URL(r.url()).pathname === `/api/staff-access/${target}` && r.request().method() === "PATCH");
  await page.getByRole("dialog").getByLabel("سبب التغيير").fill("تحديث صلاحيات موظف تجريبي");
  await page.getByRole("dialog").getByRole("button", {name: "تأكيد الحفظ"}).click();
  expect((await saved).status()).toBe(200);
  await page.getByRole("dialog").waitFor({state:"hidden"});
}

it("keeps legacy account management available until an owner account is verified", async () => {
  const managed = await fixture.addStaff("reception", "isolation", "موظف المنشأة المستقلة");
  await change(managed.id, { [issueInvoice]: false });
  const shared = await harness();
  const directory = await authedGet("/api/staff-access", shared.sessions.admin);
  expect(directory.status).toBe(200);
  expect(await directory.json()).toMatchObject({ownerVerified:false, users:[], total:0});
  const context = await browser.newContext({ baseURL:baseUrl, locale:"ar-YE", serviceWorkers:"block" });
  try {
    const [name, value] = shared.sessions.admin.cookie.split("=");
    await context.addCookies([{name, value, url:baseUrl}]);
    await context.route("**/*", route => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto("/staff-access");
    const originalSettings = page.getByRole("link", {name:"إدارة الحسابات والأتعاب"});
    await originalSettings.waitFor();
    expect(await originalSettings.getAttribute("href")).toBe("/settings/users");
    expect(await page.getByRole("button", {name:"تأكيد الحفظ"}).count()).toBe(0);
    await originalSettings.click();
    await page.waitForURL("**/settings/users");
    const legacyUsers = await context.request.get("/api/users");
    await status(legacyUsers, 200);
    expect(await legacyUsers.json()).not.toContainEqual(expect.objectContaining({ username: managed.username }));
  } finally { await context.close(); }
});

it("issues a real invoice only for the selected receptionist, then revokes the original session before its next write", async () => {
  const desk = await fixture.addStaff("reception", "cash-desk", "موظفة الفوترة التجريبية");
  const peer = await fixture.addStaff("reception", "peer", "موظف استقبال آخر");
  const employee = await fixture.signIn(browser, desk.username);
  const colleague = await fixture.signIn(browser, peer.username);
  expect((await profile(desk.id)).grants[issueInvoice]).toBe(true);
  await status(await invoice(employee), 201); // A pre-editor reception account retains its actual role default.
  await change(desk.id, {[issueInvoice]: false});
  await change(peer.id, {[issueInvoice]: false});
  await status(await invoice(employee), 403);
  const peerBefore = await profile(peer.id);
  const page = await owner.newPage();
  await page.goto("/settings");
  await page.getByRole("link", {name: /الطاقم والصلاحيات/}).click();
  await openEmployee(page, desk.username);
  expect(await page.locator("main[dir=rtl]").count()).toBeGreaterThan(0);
  const search = page.getByRole("searchbox", {name:"بحث عن صلاحية"});
  await search.fill("إصدار فاتورة لمريض");
  const box = await grant(page, issueInvoice);
  expect(await box.isChecked()).toBe(false);
  await box.check();
  await search.fill("no-matching-permission");
  expect(await page.getByText("لا توجد صلاحية تطابق هذا البحث.").isVisible()).toBe(true);
  await page.getByRole("button", {name: "مراجعة التغييرات"}).click();
  const preview = page.getByRole("dialog", {name:"مراجعة التغييرات"});
  await preview.waitFor();
  expect(await preview.innerText()).toContain("الحالية · محجوب، بعد الحفظ · مسموح");
  expect(await preview.getByRole("listitem").count()).toBe(1);
  await screenshot(page, "desktop-invoice-preview");
  await status(await invoice(employee), 403); // Reviewing the draft is side-effect free.
  const response = page.waitForResponse(r => r.url().endsWith(`/api/staff-access/${desk.id}`) && r.request().method() === "PATCH");
  await page.getByRole("dialog").getByLabel("سبب التغيير").fill("تحديث صلاحيات موظف تجريبي");
  await page.getByRole("dialog").getByRole("button", {name: "تأكيد الحفظ"}).click();
  expect((await response).status()).toBe(200);
  await page.getByRole("dialog").waitFor({state:"hidden"});
  await status(await invoice(employee), 201);
  await status(await invoice(colleague), 403);
  expect(await profile(peer.id)).toEqual(peerBefore);
  const forbiddenPaths = ["/api/reports?report=daily", `/api/patients/${patientId}/documents`, "/api/export?table=invoices"];
  for (const path of forbiddenPaths) {
    const denied = await employee.request.get(path);
    await status(denied, 403);
    expect(Object.keys(await denied.json())).toContain("message");
    expect(denied.headers()["content-disposition"]).toBeUndefined();
  }
  const printed = await employee.request.get("/print/report?report=daily", {maxRedirects:0});
  await status(printed, 404);
  const rows = () => fixture.db.query<{count: number}>(
    "SELECT count(*)::int AS count FROM invoices WHERE patient_id=$1 AND created_by=$2", [patientId, desk.username]);
  const before = (await rows()).rows[0].count;
  expect(before).toBe(2);
  await change(desk.id, {[issueInvoice]: false});
  await status(await invoice(employee), 403);
  expect((await rows()).rows[0].count).toBe(before);
  await change(desk.id, {[issueInvoice]: null});
  expect((await profile(desk.id)).grants[issueInvoice]).toBe(true);
  await status(await invoice(employee), 201);
});

it("keeps a mobile RTL draft, requires its read dependency and gives a cashier a separate inventory action", async () => {
  const cashier = await fixture.addStaff("cashier", "inventory", "أمين مخزون تجريبي");
  const operator = await fixture.signIn(browser, cashier.username);
  const createItem = () => operator.request.post("/api/inventory", {headers:{Origin:fixture.origin},
    data:{name:`QA-${randomUUID()}`, category:"other", unit:"وحدة", minLevel:0}});
  await status(await createItem(), 403);
  const mobile = await fixture.signIn(browser, fixture.owner.username, 390);
  const page = await mobile.newPage();
  await page.goto("/staff-access");
  await openEmployee(page, cashier.username);
  const create = await grant(page, inventoryCreate);
  await create.check();
  const review = page.getByRole("button", {name:"مراجعة التغييرات"});
  expect(await review.isEnabled()).toBe(false);
  const required = page.getByRole("region", {name:"محرّر الصلاحيات"}).getByRole("alert").filter({hasText:"أكمل المتطلبات قبل الحفظ"});
  await required.scrollIntoViewIfNeeded();
  expect(await required.innerText()).toContain("إنشاء مادة مخزون يتطلب عرض دليل المخزون");
  await screenshot(page, "mobile-dependency");
  await openEmployee(page, fixture.owner.username);
  const unsaved = page.getByRole("dialog", {name:"تغييرات غير محفوظة"});
  await unsaved.getByRole("button", {name:"متابعة التعديل"}).click();
  expect(await create.isChecked()).toBe(true);
  await (await grant(page, inventoryView)).check();
  expect(await review.isEnabled()).toBe(true);
  const geometry = await page.evaluate(() => ({
    bodyWidth: document.documentElement.scrollWidth, viewport: innerWidth,
    direction: getComputedStyle(document.querySelector('main[dir=rtl]')!).direction,
  }));
  expect(geometry.direction).toBe("rtl");
  expect(geometry.bodyWidth).toBeLessThanOrEqual(geometry.viewport + 1);
  await save(page, cashier.id);
  await status(await operator.request.get("/api/inventory"), 200);
  const inventory = await operator.newPage();
  await inventory.goto("/inventory");
  const add = inventory.getByRole("button", {name:/إضافة مادة جديدة للمخزن/});
  await add.click();
  const itemName = `QA-${randomUUID()}`;
  await inventory.getByLabel(/اسم المادة أو البند/).fill(itemName);
  const posted = inventory.waitForResponse(r => new URL(r.url()).pathname === "/api/inventory" && r.request().method() === "POST");
  await inventory.getByRole("button", {name:"حفظ البند في المخزن"}).click();
  const stored = await posted;
  expect(stored.status()).toBe(201);
  expect(await stored.json()).toMatchObject({name:itemName});
  await status(await operator.request.get("/api/inventory/value"), 403);
  await status(await invoice(operator), 403);
  await change(cashier.id, {[inventoryCreate]:false});
  await status(await createItem(), 403);
  await status(await operator.request.get("/api/inventory"), 200);
});

it("protects the owner through both staff interfaces and bounds a delegated editor", async () => {
  const manager = await fixture.addStaff("cashier", "delegate", "مشرف مواد تجريبي");
  const target = await fixture.addStaff("cashier", "delegate-target", "موظف مواد تجريبي");
  const admin = await fixture.addStaff("admin", "legacy-admin", "مدير تجريبي");
  const subordinate = await fixture.signIn(browser, manager.username);
  const nonOwnerAdmin = await fixture.signIn(browser, admin.username);
  const invalidTarget = "/api/staff-access/0";
  await status(await nonOwnerAdmin.request.get(invalidTarget), 403);
  await status(await nonOwnerAdmin.request.patch(invalidTarget, { headers: { Origin: fixture.origin }, data: {} }), 403);
  await status(await owner.request.get(invalidTarget), 404);
  const invalidEdit = (account: BrowserContext) => account.request.patch(`/api/staff-access/${target.id}`, {
    headers: { Origin: fixture.origin }, data: {},
  });
  await status(await invalidEdit(nonOwnerAdmin), 403);
  await status(await invalidEdit(owner), 422);
  const ownerProfile = await profile(fixture.owner.id);
  expect(ownerProfile).toMatchObject({isOwner: true, editable: false});
  await status(await patch(owner, fixture.owner.id, ownerProfile.revision, {[issueInvoice]:false}), 403);
  const changedOwner = await nonOwnerAdmin.request.patch(`/api/users/${fixture.owner.id}`, {
    headers: {Origin:fixture.origin}, data:{isActive:false},
  });
  await status(changedOwner, 403);
  expect(await profile(fixture.owner.id)).toEqual(ownerProfile);
  await change(manager.id, {[inventoryView]:true}, [inventoryView]);
  await status(await invalidEdit(subordinate), 422);
  const before = await profile(target.id, subordinate);
  await status(await patch(subordinate, target.id, before.revision, {[inventoryCreate]:true}), 403);
  await status(await patch(subordinate, target.id, before.revision, {[inventoryView]:true}, [inventoryView]), 403);
  const self = await profile(manager.id, subordinate);
  await status(await patch(subordinate, manager.id, self.revision, {[inventoryView]:false}), 403);
  expect(await profile(target.id, subordinate)).toEqual(before);
  await status(await patch(subordinate, target.id, before.revision, {[inventoryView]:true}), 200);
  expect((await profile(target.id)).grants[inventoryView]).toBe(true);
  await change(manager.id, {}, []);
  await status(await subordinate.request.get(`/api/staff-access/${target.id}`), 403);
});

it("commits one of two edits made from the same revision and records that decision once", async () => {
  const subject = await fixture.addStaff("reception", "concurrent", "موظف مراجعة التزامن");
  const current = await profile(subject.id);
  const decisions = [false, true];
  const replies = await Promise.all(decisions.map(value => patch(owner, subject.id, current.revision, {[issueInvoice]:value})));
  expect(replies.map(result => result.status()).sort()).toEqual([200,409]);
  const winner = decisions[replies.findIndex(result => result.status() === 200)];
  const now = await profile(subject.id);
  expect(now.revision).not.toBe(current.revision);
  expect(now.overrides[issueInvoice]).toBe(winner);
  const { rows } = await fixture.db.query(`SELECT details FROM audit_log
    WHERE action='staff.access.update' AND entity_id=$1`, [String(subject.id)]);
  expect(rows).toHaveLength(1);
});

it("separates own and other receipt printing, revenue viewing, and downloading the scoped CSV", async () => {
  const staff = await fixture.addStaff("reception", "prints", "موظف السندات التجريبي");
  const user = await fixture.signIn(browser, staff.username);
  const ownPrint = "finance.receipts.print-own", otherPrint = "finance.receipts.print-others";
  const revenue = "finance.clinic-revenue-summary.view", exportRevenue = "finance.clinic-revenue-summary.export";
  await fixture.db.query(`INSERT INTO cashier_shifts(opened_by) SELECT $1
    WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')`, [fixture.owner.username]);
  await change(staff.id, {"finance.payments.collect":true, [ownPrint]:false, [otherPrint]:false, [revenue]:false});
  async function payment(context: BrowserContext, amount: string) {
    const posted = await context.request.post("/api/payments", {
      headers: {Origin:fixture.origin, "Idempotency-Key":randomUUID()},
      data: {patientId, currency:"YER", kind:"payment", method:"cash", amount},
    });
    await status(posted, 201);
    return await posted.json() as {id:number; receiptNumber:string};
  }
  const own = await payment(user, "41"), others = await payment(owner, "52");
  const print = (id: number) => user.request.get(`/print/receipt/${id}`, {maxRedirects:0});
  await status(await print(own.id), 404);
  await change(staff.id, {[ownPrint]:true});
  const ownPage = await print(own.id);
  await status(ownPage, 200);
  expect(await ownPage.text()).toContain(own.receiptNumber);
  const otherPage = await print(others.id);
  await status(otherPage, 404);
  expect(await otherPage.text()).not.toContain(others.receiptNumber);
  await change(staff.id, {[otherPrint]:true, [ownPrint]:false});
  await status(await print(own.id), 404);
  const allowed = await print(others.id);
  await status(allowed, 200);
  expect(await allowed.text()).toContain(others.receiptNumber);
  const report = "/api/finance/report";
  const csv = () => user.request.get(report + "?format=csv");
  await status(await csv(), 403);
  const current = await profile(staff.id);
  await status(await patch(owner, staff.id, current.revision, {[exportRevenue]:true}), 422);
  await change(staff.id, {[revenue]:true});
  await status(await user.request.get(report), 200);
  await status(await csv(), 403);
  await change(staff.id, {[exportRevenue]:true});
  const file = await csv();
  await status(file, 200);
  expect(file.headers()["content-type"]).toContain("text/csv");
  expect(file.headers()["content-disposition"]).toContain("attachment");
  const data = await file.text();
  expect(data).toContain("المقبوض");
  expect(data).toContain("YER");
  expect(data).not.toContain(own.receiptNumber);
  await status(await user.request.get("/api/export?table=invoices"), 403);
  await change(staff.id, {[exportRevenue]:false});
  await status(await csv(), 403);
  await status(await user.request.get(report), 200);
});

it("applies independent case print and PPTX grants to the treating doctor's open session", async () => {
  const doctor = await fixture.addStaff("doctor", "report", "طبيب تقارير تجريبي");
  const { rows: [party] } = await fixture.db.query<{id: number}>(
    "INSERT INTO parties(name,kind) VALUES($1,'doctor') RETURNING id", [doctor.name],
  );
  await fixture.db.query("UPDATE users SET party_id=$1 WHERE id=$2", [party.id, doctor.id]);
  const { rows: [patient] } = await fixture.db.query<{id: number}>(
    "INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,$2,$3) RETURNING id",
    [`QA-${randomUUID()}`, "حالة تقويم تجريبية", party.id],
  );
  const { rows: [orthoCase] } = await fixture.db.query<{id: number}>(
    "INSERT INTO ortho_cases(patient_id,status,start_date,responsible_doctor_id,created_by) VALUES($1,'active',CURRENT_DATE,$2,$3) RETURNING id",
    [patient.id, party.id, doctor.username],
  );
  const staff = await fixture.signIn(browser, doctor.username);
  try {
    const render = (format: "pdf" | "pptx") => staff.request.post(`/api/ortho/presentation/${patient.id}`, {
      headers: { Origin: fixture.origin }, data: { format, orthoCaseId: orthoCase.id, selectedMediaIds: [] },
    });
    const permissions = async () => {
      const response = await staff.request.get(`/api/ortho/my-permissions?patientId=${patient.id}&orthoCaseId=${orthoCase.id}`);
      await status(response, 200);
      return (await response.json()).permissions;
    };
    const print = "ortho.report.print", exportDeck = "ortho.report.export";
    expect(await permissions()).toMatchObject({ "presentation.create": true, "reports.print": true, "reports.export": true });
    await change(doctor.id, { [exportDeck]: false });
    expect(await permissions()).toMatchObject({ "reports.print": true, "reports.export": false });
    await status(await render("pdf"), 200);
    await status(await render("pptx"), 403);
    await change(doctor.id, { [exportDeck]: null, [print]: false });
    await status(await render("pdf"), 403);
    const pptx = await render("pptx");
    await status(pptx, 200);
    expect((await pptx.body()).subarray(0, 2).toString()).toBe("PK");
    await change(doctor.id, { "ortho.presentation.create": false, [exportDeck]: false });
    expect(await permissions()).toMatchObject({ "presentation.create": false, "reports.print": false, "reports.export": false });
    await status(await render("pptx"), 403);
  } finally {
    await staff.close();
  }
});

it("separates reading and rejecting the public booking queue for two signed-in receptionists", async () => {
  const operator = await fixture.addStaff("reception", "request-operator", "موظف طلبات الحجز");
  const reader = await fixture.addStaff("reception", "request-reader", "قارئ طلبات الحجز");
  const operatorSession = await fixture.signIn(browser, operator.username);
  const readerSession = await fixture.signIn(browser, reader.username);
  const requestName = `QA booking ${randomUUID()}`;
  const { rows: [request] } = await fixture.db.query<{ id: number }>(
    "INSERT INTO booking_requests (full_name, phone, preferred_period, source_hash) VALUES ($1,'777000019','any',$2) RETURNING id",
    [requestName, randomUUID()],
  );
  const view = "appointments.requests.view", reject = "appointments.requests.reject", confirm = "appointments.requests.confirm";
  const rejectRequest = (account: BrowserContext) => account.request.patch(`/api/booking-requests/${request.id}`, {
    headers: { Origin: fixture.origin }, data: { action: "reject" },
  });
  const read = () => readerSession.request.get("/api/booking-requests?status=new&view=workspace");
  try {
    await change(reader.id, { [reject]: false, [confirm]: false });
    const workspace = await read();
    await status(workspace, 200);
    expect(await workspace.json()).toMatchObject({ access: { view: true, reject: false, confirm: false },
      requests: expect.arrayContaining([expect.objectContaining({ id: request.id, fullName: requestName })]) });
    await status(await rejectRequest(readerSession), 403);
    await change(reader.id, { [view]: false });
    const withdrawn = await read();
    await status(withdrawn, 403);
    expect(await withdrawn.text()).not.toContain(requestName);
    await status(await rejectRequest(operatorSession), 200);
    const { rows: [saved] } = await fixture.db.query("SELECT status, appointment_id FROM booking_requests WHERE id=$1", [request.id]);
    expect(saved).toEqual({ status: "rejected", appointment_id: null });
  } finally {
    await operatorSession.close();
    await readerSession.close();
  }
});
