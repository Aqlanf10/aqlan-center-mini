import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { baseUrl, harness, TEST_PATIENTS } from "./_server";
import { Client } from "pg";
import { SETTING_DEFAULTS } from "../../lib/settings";

let browser: Browser;
beforeAll(async () => {
  await harness();
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
}, 240_000);
afterAll(async () => { await browser?.close(); });

describe("public portal bootstrap, before any patient authentication", () => {
  it("keeps identity and accessibility usable when bootstrap fails, without inventing a city or policy", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "ar-YE" });
    try {
      const page = await context.newPage();
      await page.route("**/api/portal/bootstrap", (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"synthetic bootstrap unavailable"}' }));
      const failed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/portal/bootstrap");
      await page.goto(`${baseUrl}/portal`);
      expect((await failed).status()).toBe(503);
      const screen = page.locator("main[dir]");
      await screen.getByText(SETTING_DEFAULTS["clinic.address"], { exact: true }).waitFor();
      expect(await screen.innerText()).not.toContain("صنعاء");
      expect(await screen.locator('a[href="/book"]').count()).toBe(0);
      const font = screen.getByTestId("portal-font-size-toggle");
      await font.click();
      expect(await font.getAttribute("aria-pressed")).toBe("true");
      await screen.getByTestId("portal-lang-toggle").click();
      await expect.poll(() => screen.getAttribute("dir")).toBe("ltr");
      expect(await font.getAttribute("aria-pressed")).toBe("true");
      await screen.getByTestId("portal-lang-toggle").click();
      await expect.poll(() => screen.getAttribute("dir")).toBe("rtl");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  });

  it("renders the actual public settings after a successful read", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    try {
      const page = await context.newPage();
      const pending = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/portal/bootstrap");
      await page.goto(`${baseUrl}/portal`);
      const response = await pending;
      expect(response.status()).toBe(200);
      const bootstrap = await response.json() as { clinic: { address: string; hours: string }; showBookingLink: boolean };
      const screen = page.locator("main[dir]");
      if (bootstrap.clinic.address) await screen.getByText(bootstrap.clinic.address, { exact: true }).waitFor();
      if (bootstrap.clinic.hours) await screen.getByText(bootstrap.clinic.hours, { exact: true }).waitFor();
      await expect.poll(() => screen.locator('a[href="/book"]').count()).toBe(bootstrap.showBookingLink ? 1 : 0);
    } finally {
      await context.close();
    }
  });


  it("honors the owner's hidden sections immediately after real login, and retries a failed policy read without another login", async () => {
    const h = await harness();
    const db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
    await db.connect();
    const before = (await db.query<{ show_appointments: boolean; show_statement: boolean; show_messages: boolean; show_prescriptions: boolean }>(
      "SELECT show_appointments, show_statement, show_messages, show_prescriptions FROM patient_portal_settings WHERE singleton = TRUE",
    )).rows[0];
    expect(before).toBeTruthy();
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "ar-YE" });
    try {
      await db.query("UPDATE patient_portal_settings SET show_appointments = FALSE, show_statement = FALSE, show_messages = FALSE, show_prescriptions = TRUE WHERE singleton = TRUE");
      const page = await context.newPage();
      let submitted = false;
      let postLoginReads = 0;
      let loginRequests = 0;
      const hiddenReads: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/portal/login" && request.method() === "POST") loginRequests++;
        if (submitted && ["/api/portal/appointments", "/api/portal/statement", "/api/portal/messages"].includes(path)) hiddenReads.push(path);
      });
      await page.route("**/api/portal/me", async (route) => {
        if (submitted && postLoginReads++ === 0) {
          await route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"synthetic policy read unavailable"}' });
          return;
        }
        await route.continue();
      });
      await page.goto(`${baseUrl}/portal`);
      const username = page.locator("#portal-username");
      await username.fill(TEST_PATIENTS.patientA.loginName);
      await page.locator("#portal-password").fill(TEST_PATIENTS.patientA.password);
      submitted = true;
      const loggedIn = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/portal/login" && response.request().method() === "POST");
      await page.getByTestId("portal-login-submit").click();
      expect((await loggedIn).status()).toBe(200);
      const retry = page.getByTestId("portal-session-retry");
      await retry.waitFor();
      const nav = page.getByRole("navigation", { name: "أقسام بوابة المريض" });
      expect(await nav.count()).toBe(0);
      expect(hiddenReads).toEqual([]);
      await retry.click();
      await nav.getByRole("button", { name: "روشتاتي", exact: true }).waitFor();
      await page.getByTestId("portal-sandbox-mode-badge").waitFor();
      for (const label of ["مواعيدي", "حسابي", "الرسائل"]) expect(await nav.getByRole("button", { name: label, exact: true }).count()).toBe(0);
      expect(loginRequests).toBe(1);
      expect(postLoginReads).toBe(2);
      expect(hiddenReads).toEqual([]);
      expect(await page.evaluate(async () => (await fetch("/api/portal/statement", { cache: "no-store" })).status)).toBe(403);
      // The authoritative sections remain the same after refresh as well.
      await page.reload();
      await nav.getByRole("button", { name: "روشتاتي", exact: true }).waitFor();
      expect(await nav.getByRole("button", { name: "حسابي", exact: true }).count()).toBe(0);
    } finally {
      await context.close();
      await db.query("UPDATE patient_portal_settings SET show_appointments = $1, show_statement = $2, show_messages = $3, show_prescriptions = $4 WHERE singleton = TRUE",
        [before.show_appointments, before.show_statement, before.show_messages, before.show_prescriptions]);
      await db.end();
    }
  });
});
