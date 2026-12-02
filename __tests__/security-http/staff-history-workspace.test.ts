import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

it("shows clinical history by file number on mobile and rechecks the same login after revocation", async () => {
  const fixture = await staffAccessFixture();
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
  try {
    const reviewer = await fixture.addStaff("cashier", "clinical-history", "موظف سجل تجريبي");
    const owner = await fixture.signIn(browser, fixture.owner.username);
    const worker = await fixture.signIn(browser, reviewer.username, 390);
    const file = "HIST-" + randomUUID();
    const {rows: [patient]} = await fixture.db.query(
      "INSERT INTO patients(patient_number,full_name) VALUES ($1,'مريض السجل الاصطناعي') RETURNING id", [file]);
    const serviceName = "علاج جذور تجريبي";
    const {rows: [service]} = await fixture.db.query(
      "INSERT INTO services(name,price_minor,is_active,price_configured,category) VALUES ($1,300000,true,true,'rct') RETURNING id", [serviceName]);
    const treatments = `/api/patients/${patient.id}/legacy-treatments`;
    const created = await owner.request.post(treatments, { headers: {Origin: fixture.origin}, data: {
      serviceId: service.id, toothCode: 36, currency: "YER", agreedAmount: "300000",
      previouslyPaidAmount: "120000", historicalAsOf: "2026-09-30", idempotencyKey: randomUUID(),
    } });
    expect(created.status(), await created.text()).toBe(201);
    async function grant(read: boolean) {
      const path = `/api/staff-access/${reviewer.id}`;
      const current = await owner.request.get(path);
      const edit = await owner.request.patch(path, {headers: {Origin: fixture.origin}, data: {
        grants: {"patients.history.view": read, "finance.patient-ledger.view": false},
        expectedRevision: (await current.json()).revision, reason: "اختبار وصول مستقل إلى سجل العلاج السابق",
      }});
      expect(edit.status(), await edit.text()).toBe(200);
    }
    await grant(true);
    const page = await worker.newPage();
    await page.goto("/staff/history");
    await page.getByRole("textbox", {name: "رقم ملف المريض"}).fill(file);
    await page.getByRole("button", {name: "فتح السجل"}).click();
    await page.getByText(serviceName, {exact: false}).first().waitFor();
    const result = await worker.request.get(treatments);
    expect(result.status()).toBe(200);
    const {agreements: [row]} = await result.json();
    expect(row.serviceName).toBe(serviceName);
    for (const key of ["currency", "agreedMinor", "previouslyPaidMinor", "remainingMinor", "note"]) expect(row).not.toHaveProperty(key);
    expect(await page.getByRole("button", {name: "تسجيل علاج سابق"}).count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await grant(false);
    expect((await worker.request.get(treatments)).status()).toBe(403);
    await page.reload();
    expect(await page.getByText(serviceName, {exact: false}).count()).toBe(0);
  } finally {
    await browser.close(); await fixture.close();
  }
}, 120_000);
