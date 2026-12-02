import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";
import { TEST_USERS } from "./_server";

let browser: Browser, patientId: number;
let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
beforeAll(async () => {
  fixture = await staffAccessFixture();
  patientId = (await fixture.db.query<{ id: number }>(
    "INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic employee collection') RETURNING id",
    ["SYN-DESK-" + randomUUID()],
  )).rows[0].id;
  await fixture.db.query("INSERT INTO cashier_shifts(opened_by) SELECT 'synthetic-desk' WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true });
}, 120_000);
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function createReceptionist(ownerPage: Page, tag: string) {
  const username = tag + "-" + randomUUID().slice(0, 12);
  const response = await ownerPage.request.post("/api/users", {
    headers: { Origin: fixture.origin },
    data: { username, password: TEST_USERS.admin.password, displayName: username, role: "reception" },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { id } = await response.json();
  const context = await fixture.signIn(browser, username);
  return { id, username, page: await context.newPage() };
}

async function showAccount(page: Page, expected: boolean) {
  const path = "/api/patients/" + patientId;
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname === path && url.searchParams.get("projection") === "reception-money";
    }),
    page.goto(fixture.origin + "/patients/" + patientId),
  ]);
  expect(response.status()).toBe(200);
  const account = await response.json();
  expect(account.canCollect).toBe(expected);
  const arrival = await page.request.get(fixture.origin + path + "/arrival-panel");
  expect(arrival.status()).toBe(200);
  expect(await arrival.json()).toMatchObject({ canCollect: expected, ortho: null, money: expect.any(Object) });
  await page.getByRole("button", { name: "حجز موعد", exact: true }).waitFor();
  await page.getByRole("heading", { name: "حساب المريض" }).waitFor();
  expect(await page.getByRole("button", { name: "تحصيل دفعة", exact: true }).count()).toBe(expected ? 1 : 0);
  return account;
}

async function enterPayment(page: Page, amount: string) {
  await page.getByLabel("تقييد الدفعة").selectOption("account");
  await page.getByRole("button", { name: "تحصيل دفعة", exact: true }).click();
  await page.getByLabel("المبلغ", { exact: true }).fill(amount);
}

async function submitPayment(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === fixture.origin + "/api/payments" && r.request().method() === "POST"),
    page.getByRole("dialog", { name: "تحصيل دفعة" }).getByRole("button", { name: /سجّل الدفعة/ }).click(),
  ]);
  return response;
}

it("applies the verified owner’s collection and own-receipt decisions independently to a live employee session while a peer retains ordinary access", async () => {
  const owner = await fixture.signIn(browser, fixture.owner.username);
  const ownerPage = await owner.newPage();
  const collector = await createReceptionist(ownerPage, "collector");
  const peer = await createReceptionist(ownerPage, "peer");
  const changeSettings = async (canCollect: boolean, canPrint: boolean) => {
    await ownerPage.goto("/staff-access?employee=" + collector.id);
    const editor = ownerPage.getByRole("region", { name: "محرّر الصلاحيات" });
    for (const [key, decision] of [
      ["finance.payments.collect", canCollect], ["finance.receipts.print-own", canPrint],
    ] as const) {
      const row = editor.locator(`[data-action="${key}"]`);
      const group = editor.locator("details").filter({ has: ownerPage.locator(`[data-action="${key}"]`) });
      if (await group.getAttribute("open") === null) await group.locator("summary").click();
      await row.locator("input[data-grant]").setChecked(decision);
    }
    await ownerPage.getByRole("button", { name: "مراجعة التغييرات" }).click();
    const preview = ownerPage.getByRole("dialog", { name: "مراجعة التغييرات" });
    await preview.getByLabel("سبب التغيير").fill("اختبار تحصيل موظف الاستقبال وطباعة سنده");
    const [saved] = await Promise.all([
      ownerPage.waitForResponse(r => new URL(r.url()).pathname === "/api/staff-access/" + collector.id && r.request().method() === "PATCH"),
      preview.getByRole("button", { name: "تأكيد الحفظ" }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(200);
    await preview.waitFor({ state: "hidden" });
  };
  const snapshot = async () => (await fixture.db.query(`SELECT
    (SELECT COUNT(*)::int FROM payments WHERE patient_id=$1) AS payments,
    (SELECT COUNT(*)::int FROM audit_log WHERE actor=ANY($2::text[]) AND entity='payment') AS audits`,
    [patientId, [collector.username, peer.username]])).rows[0];
  const printLog = (id: number) => collector.page.request.post("/api/print-log", {
    headers: { Origin: fixture.origin }, data: { docType: "receipt", docId: id },
  });
  try {
    await showAccount(collector.page, false);
    await changeSettings(true, false);
    await showAccount(collector.page, true);
    await enterPayment(collector.page, "13");
    const posted = await submitPayment(collector.page);
    expect(posted.status(), await posted.text()).toBe(201);
    const own = await posted.json();
    const account = await showAccount(collector.page, true);
    expect(account.receipts).toMatchObject([{ id: own.id, canPrint: false }]);
    const receiptUrl = fixture.origin + "/print/receipt/" + own.id;
    expect((await collector.page.request.get(receiptUrl)).status()).toBe(404);
    expect((await printLog(own.id)).status()).toBe(403);

    // A booked patient still has the same per-employee collection policy.
    await fixture.db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,(now() AT TIME ZONE 'Asia/Aden')::date,'11:00')", [patientId]);
    await showAccount(peer.page, false);
    const collect = (page: Page, amount: string, key: string) => page.request.post("/api/payments", {
      data: { patientId, currency: "YER", kind: "payment", method: "cash", amount },
      headers: { Origin: fixture.origin, "Idempotency-Key": key },
    });
    const beforePeer = await snapshot();
    expect((await collect(peer.page, "17", "desk-peer-" + patientId)).status()).toBe(403);
    expect(await snapshot()).toEqual(beforePeer);

    // Submit a normal form that the employee prepared before the owner saved the change.
    await enterPayment(collector.page, "19");
    await changeSettings(false, true);
    const beforeRevoke = await snapshot();
    expect((await submitPayment(collector.page)).status()).toBe(403);
    const replay = await collector.page.request.post("/api/payments", {
      headers: { Origin: fixture.origin, "Idempotency-Key": posted.request().headers()["idempotency-key"] },
      data: posted.request().postDataJSON(),
    });
    expect(replay.status()).toBe(403);
    expect(await snapshot()).toEqual(beforeRevoke);

    const another = await collect(ownerPage, "29", "desk-other-issuer-" + patientId);
    expect(another.status(), await another.text()).toBe(201);
    const otherReceipt = await another.json();
    const printOnly = await showAccount(collector.page, false);
    expect(printOnly.receipts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: own.id, canPrint: true }),
      expect.objectContaining({ id: otherReceipt.id, canPrint: false }),
    ]));
    await collector.page.getByText("الدفعات والسندات (2)").click();
    const link = collector.page.getByRole("link", { name: "طباعة السند", exact: true });
    expect(await link.count()).toBe(1);
    const [printed] = await Promise.all([collector.page.waitForEvent("popup"), link.click()]);
    await printed.getByText(own.receiptNumber, { exact: true }).waitFor();
    // Only replace the OS print dialog. The print button uses the real application endpoint.
    await printed.evaluate(() => {
      document.body.dataset.printCalls = "0";
      window.print = () => { document.body.dataset.printCalls = String(Number(document.body.dataset.printCalls) + 1); };
    });
    const printFromOpenTab = async () => {
      const [logged] = await Promise.all([
        printed.waitForResponse(r => r.url() === fixture.origin + "/api/print-log" && r.request().method() === "POST"),
        printed.getByRole("button", { name: "اطبع", exact: true }).click(),
      ]);
      return logged.status();
    };
    expect(await printFromOpenTab()).toBe(200);
    await expect.poll(() => printed.locator("body").getAttribute("data-print-calls")).toBe("1");
    expect((await printLog(otherReceipt.id)).status()).toBe(404);
    expect((await collector.page.request.get(fixture.origin + "/print/receipt/" + otherReceipt.id)).status()).toBe(404);
    await changeSettings(false, false);
    expect(await printFromOpenTab()).toBe(403);
    await printed.getByRole("alert").filter({ hasText: "صلاحية طباعة سندات القبض" }).waitFor();
    expect(await printed.locator("body").getAttribute("data-print-calls")).toBe("1");
    await printed.close();
    expect((await collector.page.request.get(receiptUrl)).status()).toBe(404);
    expect((await fixture.db.query("SELECT doc_id FROM document_prints WHERE printed_by=$1", [collector.username])).rows)
      .toEqual([{ doc_id: String(own.id) }]);
    expect(await snapshot()).toEqual({ payments: 2, audits: 1 });
  } finally {
    await ownerPage.context().close();
    await collector.page.context().close();
    await peer.page.context().close();
  }
}, 120_000);

it("shows the owner the last twenty changes to this reception employee in clinic time, with both audit formats", async () => {
  const owner = await fixture.signIn(browser, fixture.owner.username);
  const page = await owner.newPage();
  const employee = await createReceptionist(page, "history");
  const peer = await fixture.addStaff("reception", "history-other", "موظف استقبال آخر");
  const path = `/api/staff-access/${employee.id}?view=audit`;
  try {
    await fixture.db.query(`INSERT INTO audit_log (summary,action,entity,entity_id,actor,details,created_at)
      SELECT 'Synthetic history verification', 'user.finance-permissions.update','user',$1,'synthetic-historic-' || n::text,
             '{"changes":{"canCollectPayments":true},"reason":"private-legacy-reason"}'::jsonb,'2026-03-01T02:00:00Z'::timestamptz
        FROM generate_series(1,21) n`, [String(employee.id)]);
    await fixture.db.query(`INSERT INTO audit_log (summary,action,entity,entity_id,actor,details) VALUES
      ('Synthetic history verification','user.finance-permissions.update','user',$2,'synthetic-other-employee','{"changes":{"canCollectPayments":false}}'),
      ('Synthetic history verification','staff.access.update','user',$1,'synthetic-irrelevant','{"changes":[{"key":"patients.create","after":true}]}'),
      ('Synthetic history verification','staff.access.update','user',$1,'synthetic-current','{"reason":"private-central-reason","changes":[{"key":"finance.receipts.print-own","after":null},{"key":"patients.create","after":false}]}')`,
      [String(employee.id), String(peer.id)]);
    const read = await owner.request.get(path);
    expect(read.status()).toBe(200);
    expect(read.headers()["cache-control"]).toContain("no-store");
    const result = await read.json();
    expect(result.staffId).toBe(employee.id);
    expect(result.timeZone).toBeTruthy();
    expect(result.audit).toHaveLength(20);
    expect(Object.keys(result.audit[0]).sort()).toEqual(["actor", "changes", "createdAt", "id"]);
    expect(result.audit[0]).toMatchObject({ actor: "synthetic-current", changes: { canPrintOwnReceipts: null } });
    expect(result.audit[1]).toMatchObject({ actor: "synthetic-historic-21", changes: { canCollectPayments: true } });
    expect(JSON.stringify(result)).not.toMatch(/private-(?:central|legacy)-reason|synthetic-(?:other-employee|irrelevant)|patients\.create/);
    expect((await employee.page.request.get(path)).status()).toBe(403);
    expect((await owner.request.get(`/api/staff-access/${fixture.owner.id}?view=audit`)).status()).toBe(403);
    await page.goto("/staff-access?employee=" + employee.id);
    await page.getByRole("button", { name: "عرض سجل تغييرات الأذونات" }).click();
    const history = page.getByRole("list", { name: "سجل تغييرات الأذونات" });
    await history.getByText("synthetic-current", { exact: true }).waitFor();
    expect(await history.getByText(/استعادة قالب الدور/).count()).toBe(1);
    const stamp = history.locator("time").nth(1);
    expect(await stamp.textContent()).toBe(new Date(result.audit[1].createdAt).toLocaleString("ar-YE", { timeZone: result.timeZone }));
    await page.goto("/staff-access?employee=" + peer.id);
    expect(await page.getByText("synthetic-current", {exact: true}).count()).toBe(0);
    await fixture.db.query("UPDATE users SET is_active=false WHERE id=$1", [employee.id]);
    expect((await owner.request.get(path)).status()).toBe(409);
  } finally {
    await employee.page.context().close();
    await owner.close();
  }
});
