import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authedMutation, baseUrl, harness, loginStaff } from "./_server";

let db: Client, browser: Browser, patientId: number;
let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
  const target = new URL(h.seeded.dbUrl);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(target.hostname);
  expect(target.pathname).toBe("/aqlan_sec_http");
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  patientId = (await db.query<{ id: number }>(
    "INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic employee collection') RETURNING id",
    ["SYN-DESK-" + randomUUID()],
  )).rows[0].id;
  await db.query("INSERT INTO cashier_shifts(opened_by) SELECT 'synthetic-desk' WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await db?.end(); });

async function staffPage(cookie: string) {
  const context = await browser.newContext({ serviceWorkers: "block", locale: "ar-YE" });
  const [name, ...value] = cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  await context.route("**/*", route => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
  return context.newPage();
}

async function createReceptionist() {
  const username = "desk-" + randomUUID().slice(0, 12);
  const password = "Synthetic!Desk1";
  const created = await authedMutation("/api/users", h.sessions.admin, "POST", JSON.stringify({
    username, password, displayName: username, role: "reception",
  }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id } = await created.json();
  const session = await loginStaff(username, password);
  return { username, id, page: await staffPage(session.cookie), session };
}

async function showAccount(page: Page, expected: boolean) {
  const path = "/api/patients/" + patientId;
  await page.goto(baseUrl + "/patients/" + patientId);
  const accountTab = page.getByTestId("patient-tab-account");
  await accountTab.waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname === path && url.searchParams.get("projection") === "reception-money";
    }),
    accountTab.click(),
  ]);
  expect(response.status()).toBe(200);
  const account = await response.json();
  expect(account.canCollect).toBe(expected);
  const arrival = await page.request.get(baseUrl + path + "/arrival-panel");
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
    page.waitForResponse(r => r.url() === baseUrl + "/api/payments" && r.request().method() === "POST"),
    page.getByRole("dialog", { name: "تحصيل دفعة" }).getByRole("button", { name: /سجّل الدفعة/ }).click(),
  ]);
  return response;
}

it("applies the two settings independently to an employee's existing session while another receptionist keeps their ordinary account access", async () => {
  const manager = await staffPage(h.sessions.admin.cookie);
  const collector = await createReceptionist();
  const peer = await createReceptionist();
  const changeSettings = async (canCollect: boolean, canPrint: boolean) => {
    await manager.goto(baseUrl + "/settings/users");
    await manager.getByPlaceholder("بحث بالاسم أو التخصص...").fill(collector.username);
    await manager.getByText("@" + collector.username, { exact: true }).waitFor();
    await manager.getByRole("button", { name: "الأذونات التفصيلية", exact: true }).click();
    await manager.getByRole("checkbox", { name: "تحصيل مدفوعات المرضى" }).setChecked(canCollect);
    await manager.getByRole("checkbox", { name: "طباعة سندات القبض التي أصدرها" }).setChecked(canPrint);
    const [saved] = await Promise.all([
      manager.waitForResponse(r => new URL(r.url()).pathname === "/api/users/" + collector.id && r.request().method() === "PATCH"),
      manager.getByRole("button", { name: "حفظ التغييرات والصلاحيات" }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(200);
  };
  const snapshot = async () => (await db.query(`SELECT
    (SELECT COUNT(*)::int FROM payments WHERE patient_id=$1) AS payments,
    (SELECT COUNT(*)::int FROM audit_log WHERE actor=ANY($2::text[]) AND entity='payment') AS audits`,
    [patientId, [collector.username, peer.username]])).rows[0];
  const printLog = (id: number) => authedMutation("/api/print-log", collector.session, "POST", JSON.stringify({ docType: "receipt", docId: id }));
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
    const receiptUrl = baseUrl + "/print/receipt/" + own.id;
    expect((await collector.page.request.get(receiptUrl)).status()).toBe(404);
    expect((await printLog(own.id)).status).toBe(403);

    // A booked patient still has the same per-employee collection policy.
    await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,(now() AT TIME ZONE 'Asia/Aden')::date,'11:00')", [patientId]);
    await showAccount(peer.page, false);
    const collect = (session: { cookie: string }, amount: string, key: string) => authedMutation("/api/payments", session, "POST",
      JSON.stringify({ patientId, currency: "YER", kind: "payment", method: "cash", amount }), { "Idempotency-Key": key });
    const beforePeer = await snapshot();
    expect((await collect(peer.session, "17", "desk-peer-" + patientId)).status).toBe(403);
    expect(await snapshot()).toEqual(beforePeer);

    // Submit a normal form that the employee prepared before the manager saved the change.
    await enterPayment(collector.page, "19");
    await changeSettings(false, true);
    const beforeRevoke = await snapshot();
    expect((await submitPayment(collector.page)).status()).toBe(403);
    const replay = await authedMutation("/api/payments", collector.session, "POST", posted.request().postData()!,
      { "Idempotency-Key": posted.request().headers()["idempotency-key"] });
    expect(replay.status).toBe(403);
    expect(await snapshot()).toEqual(beforeRevoke);

    const another = await collect(h.sessions.admin, "29", "desk-other-issuer-" + patientId);
    expect(another.status, await another.clone().text()).toBe(201);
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
        printed.waitForResponse(r => r.url() === baseUrl + "/api/print-log" && r.request().method() === "POST"),
        printed.getByRole("button", { name: "اطبع", exact: true }).click(),
      ]);
      return logged.status();
    };
    expect(await printFromOpenTab()).toBe(200);
    await expect.poll(() => printed.locator("body").getAttribute("data-print-calls")).toBe("1");
    expect((await printLog(otherReceipt.id)).status).toBe(404);
    expect((await collector.page.request.get(baseUrl + "/print/receipt/" + otherReceipt.id)).status()).toBe(404);
    await changeSettings(false, false);
    expect(await printFromOpenTab()).toBe(403);
    await printed.getByRole("alert").filter({ hasText: "صلاحية طباعة سندات القبض" }).waitFor();
    expect(await printed.locator("body").getAttribute("data-print-calls")).toBe("1");
    await printed.close();
    expect((await collector.page.request.get(receiptUrl)).status()).toBe(404);
    expect((await db.query("SELECT doc_id FROM document_prints WHERE printed_by=$1", [collector.username])).rows)
      .toEqual([{ doc_id: String(own.id) }]);
    expect(await snapshot()).toEqual({ payments: 2, audits: 1 });
  } finally {
    await manager.context().close();
    await collector.page.context().close();
    await peer.page.context().close();
  }
}, 120_000);
