import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { chromium, type Browser, type BrowserContext, type Page, type Request } from "playwright";
import { baseUrl, harness } from "./_server";

/**
 * (P1-1) لا سندان لتحصيلٍ واحد — في متصفحٍ حقيقي على التطبيق المبني.
 *
 * العيب: الخادم يدعم Idempotency-Key لكن نافذة التحصيل لم ترسله قط؛ فانقطاع الشبكة
 * بعد أن سجّل الخادم الدفعة، ثم «أعد المحاولة»، كان يُنتج سندين. هنا نقطع الردّ عمدًا
 * بعد وصول الطلب إلى الخادم (route.fetch ثم abort) ونعيد النقر كما يفعل المحصّل.
 */

let browser: Browser;
let db: Client;
let patientId = 0;
let securityHarness: Awaited<ReturnType<typeof harness>>;

function sessionCookie(raw: string): { name: string; value: string } {
  const [name, ...rest] = raw.split("=");
  return { name, value: rest.join("=") };
}

async function paymentsCount(): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM payments WHERE patient_id = $1`, [patientId],
  );
  return rows[0].n;
}

async function openCollect(viewport = { width: 1280, height: 900 }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, locale: "ar-YE" });
  await context.addCookies([{ ...sessionCookie(securityHarness.sessions.admin.cookie), url: baseUrl }]);
  const page = await context.newPage();
  await page.goto(`${baseUrl}/patients/${patientId}?tab=account`);
  await page.getByRole("button", { name: /الحساب/ }).first().click();
  await page.getByRole("button", { name: "قبض دفعة" }).click();
  await page.getByRole("dialog", { name: "تحصيل دفعة" }).waitFor();
  return { context, page };
}

beforeAll(async () => {
  securityHarness = await harness();
  patientId = securityHarness.seeded.patientAId;
  db = new Client({ connectionString: securityHarness.seeded.dbUrl, ssl: false });
  await db.connect();
  await db.query(
    `INSERT INTO cashier_shifts (opened_by, opening_yer, opening_sar, opening_usd)
     SELECT 'p11-ui', 0, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM cashier_shifts WHERE status = 'open')`,
  );
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await db?.end();
});

it("يرفض فواصل المبلغ الملتبسة على الجوال ويسجّل القيمة العربية المعروضة مرة واحدة", async () => {
  const { context, page } = await openCollect({ width: 412, height: 850 });
  const requests: Request[] = [];
  page.on("request", request => {
    if (request.url().endsWith("/api/payments") && request.method() === "POST") requests.push(request);
  });
  try {
    const before = await paymentsCount();
    const dialog = page.getByRole("dialog", { name: "تحصيل دفعة" });
    const field = dialog.getByLabel("المبلغ");
    const submit = dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند" });
    await field.fill("15,87");
    await dialog.getByText(/فاصلة الآلاف/).waitFor();
    expect(await submit.isEnabled()).toBe(false);
    expect(requests).toHaveLength(0);
    expect(await paymentsCount()).toBe(before);
    const malformed = await context.request.post(`${baseUrl}/api/payments`, {
      headers: { Origin: baseUrl, "Idempotency-Key": "synthetic-amount-format-invalid" },
      data: { patientId, amount: "15,87", currency: "YER" },
    });
    expect(malformed.status()).toBe(400);
    expect((await malformed.json()).message).toMatch(/فاصلة الآلاف/);
    expect(await paymentsCount()).toBe(before);

    await field.fill("١٬٥٨٧");
    await dialog.getByText(/سيُسجّل:.*1,587/).waitFor();
    const posted = page.waitForResponse(r => r.url().endsWith("/api/payments") && r.request().method() === "POST");
    await submit.click();
    const response = await posted;
    expect(response.status(), await response.text()).toBe(201);
    const receipt = await response.json();
    expect(requests).toHaveLength(1);
    expect(await paymentsCount()).toBe(before + 1);
    expect((await db.query("SELECT amount_minor::int AS amount, currency FROM payments WHERE id=$1", [receipt.id])).rows)
      .toEqual([{ amount: 1587, currency: "YER" }]);
  } finally {
    await context.close();
  }
}, 90_000);

describe("نافذة التحصيل — سندٌ واحد مهما أُعيد الطلب", () => {
  it("انقطاع الشبكة بعد تسجيل الخادم ثم إعادة المحاولة ⇒ سندٌ واحد بالمفتاح نفسه", async () => {
    const { context, page } = await openCollect();
    const keys: string[] = [];
    let dropped = false;
    const committed: { receipt?: { id: number; receiptNumber: string } } = {};
    await page.route("**/api/payments", async (route) => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!dropped) {
        dropped = true;
        const response = await route.fetch(); // الخادم يسجّل الدفعة فعلًا…
        expect(response.status()).toBe(201);
        committed.receipt = await response.json();
        await route.abort("failed"); // …والمتصفح لا يصله الرد.
        return;
      }
      await route.continue();
    });
    try {
      const before = await paymentsCount();
      const dialog = page.getByRole("dialog", { name: "تحصيل دفعة" });
      await dialog.getByLabel("المبلغ").fill("1234");
      const submit = dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند" });
      await submit.click();
      await dialog.getByRole("button", { name: "إعادة التحقق من العملية السابقة" }).waitFor();
      expect(await paymentsCount()).toBe(before + 1); // سُجّل رغم انقطاع الرد

      const ledgerBeforeReplay = await (await context.request.get(`${baseUrl}/api/patients/${patientId}/ledger`)).json();
      const paymentRows = () => db.query("SELECT id, receipt_number, amount_minor, currency FROM payments WHERE patient_id=$1 ORDER BY id", [patientId]).then(result => result.rows);
      const rowsBeforeReplay = await paymentRows();
      const replay = page.waitForResponse((response) => response.url().endsWith("/api/payments") && response.request().method() === "POST");
      await dialog.getByRole("button", { name: "إعادة التحقق من العملية السابقة" }).click();
      const replayResponse = await replay;
      expect(replayResponse.status()).toBe(200); // إعادة (replay) لا سند جديد (201)
      expect(committed.receipt).toBeDefined();
      expect(await replayResponse.json()).toMatchObject({ id: committed.receipt!.id, receiptNumber: committed.receipt!.receiptNumber });
      await dialog.waitFor({ state: "hidden" });

      expect(await paymentsCount()).toBe(before + 1);
      expect(keys).toHaveLength(2);
      expect(keys[0]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
      expect(keys[1]).toBe(keys[0]);
      expect(await paymentRows()).toEqual(rowsBeforeReplay);
      expect(await (await context.request.get(`${baseUrl}/api/patients/${patientId}/ledger`)).json()).toEqual(ledgerBeforeReplay);
      // A separate, deliberate payment must remain a separate operation.
      await page.getByRole("button", { name: "قبض دفعة", exact: true }).click();
      await dialog.getByLabel("المبلغ").fill("4321");
      await dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(await paymentsCount()).toBe(before + 2);
      expect(keys).toHaveLength(3);
      expect(keys[2]).not.toBe(keys[0]);
    } finally {
      await context.close();
    }
  }, 120_000);

  it("نقرٌ مزدوج سريع ⇒ طلبٌ واحد وسندٌ واحد", async () => {
    const { context, page } = await openCollect();
    const requests: Request[] = [];
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/payments", async route => { if (route.request().method() === "POST") await delayed; await route.continue(); });
    page.on("request", (request) => {
      if (request.url().endsWith("/api/payments") && request.method() === "POST") requests.push(request);
    });
    try {
      const before = await paymentsCount();
      const dialog = page.getByRole("dialog", { name: "تحصيل دفعة" });
      await dialog.getByLabel("المبلغ").fill("777");
      const submit = dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند" });
      await submit.dblclick();
      await expect.poll(() => requests.length).toBe(1);
      expect(await paymentsCount()).toBe(before);
      release();
      await dialog.waitFor({ state: "hidden" });
      expect(await paymentsCount()).toBe(before + 1);
      expect(requests).toHaveLength(1);
      const distinctKeys = new Set(requests.map((request) => request.headers()["idempotency-key"]));
      expect(distinctKeys.size).toBe(1);
    } finally {
      release();
      await context.close();
    }
  }, 120_000);

  it("an uncertain request freezes its amount through close and recovers the saved command with its key", async () => {
    const { context, page } = await openCollect();
    const keys: string[] = [];
    const bodies: string[] = [];
    let failFirst = true;
    await page.route("**/api/payments", async (route) => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      bodies.push(route.request().postData() ?? "");
      if (failFirst) {
        failFirst = false;
        await route.abort("failed"); // لم يصل الخادم أصلًا
        return;
      }
      await route.continue();
    });
    try {
      const before = await paymentsCount();
      const dialog = page.getByRole("dialog", { name: "تحصيل دفعة" });
      await dialog.getByLabel("المبلغ").fill("500");
      const submit = dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند" });
      await submit.click();
      await dialog.getByRole("button", { name: "إعادة التحقق من العملية السابقة" }).waitFor();
      expect(await dialog.getByLabel("المبلغ").isDisabled()).toBe(true);
      await dialog.getByRole("button", { name: "إغلاق", exact: true }).click();
      expect(await page.getByRole("button", { name: "قبض دفعة", exact: true }).isDisabled()).toBe(true);
      const recovery = page.getByTestId("money-command-recovery");
      await expect.poll(() => recovery.innerText()).toContain("500 YER");
      const replay = page.waitForResponse(response => response.url().endsWith("/api/payments") && response.request().method() === "POST");
      await recovery.getByRole("button", { name: "إعادة التحقق من العملية السابقة", exact: true }).click();
      expect((await replay).status()).toBe(201); // The first attempt never reached the server.
      await expect.poll(paymentsCount).toBe(before + 1);
      await expect.poll(() => recovery.count()).toBe(0);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(bodies[1]).toBe(bodies[0]);
      // The completed recovery releases the user; a separate intent gets a new
      // key while the recovered original remains one receipt for its amount.
      const collect = page.getByRole("button", { name: "قبض دفعة", exact: true });
      await expect.poll(() => collect.isEnabled()).toBe(true);
      await collect.click();
      await dialog.getByLabel("المبلغ").fill("700");
      await dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(await paymentsCount()).toBe(before + 2);
      expect(keys).toHaveLength(3);expect(keys[2]).not.toBe(keys[0]);
      expect(JSON.parse(bodies[2]).amount).toBe("700");
    } finally {
      await context.close();
    }
  }, 120_000);
});
