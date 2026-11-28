import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { baseUrl, harness, TEST_USERS } from "./_server";

let db: Client, browser: Browser, patientId: number;
let sessions: Awaited<ReturnType<typeof harness>>["sessions"];
beforeAll(async () => {
  const h = await harness();
  sessions = h.sessions;
  const target = new URL(h.seeded.dbUrl);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(target.hostname);
  expect(target.pathname).toBe("/aqlan_sec_http");
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  patientId = (await db.query<{id:number}>(
    "INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic collection assignment') RETURNING id",
    ["SYN-ASSIGN-" + randomUUID()],
  )).rows[0].id;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true });
}, 120_000);
afterAll(async () => { await browser?.close(); await db?.end(); });

async function staffPage(cookie: string) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const [name, ...value] = cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  await context.route("**/*", route => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
  return context.newPage();
}

it("shows collection only while an administrator's explicit patient assignment is effective", async () => {
  const manager = await staffPage(sessions.admin.cookie);
  const reception = await staffPage(sessions.reception.cookie);
  const view = baseUrl + "/patients/" + patientId;
  const accountPath = "/api/patients/" + patientId;
  try {
    await manager.goto(view + "?tab=account");
    const assignment = manager.getByRole("region", { name: "تكليف التحصيل" });
    await assignment.getByRole("textbox").fill(TEST_USERS.reception.username);
    const verifyReception = async (expected: boolean) => {
      const [response] = await Promise.all([
        reception.waitForResponse(r => {
          const url = new URL(r.url());
          return url.pathname === accountPath && url.searchParams.get("projection") === "reception-money";
        }),
        reception.goto(view + "?tab=summary"),
      ]);
      expect(response.status()).toBe(200);
      expect((await response.json()).canCollect).toBe(expected);
      await reception.getByRole("button", { name: "حجز موعد", exact: true }).waitFor();
      if (expected) {
        await reception.getByRole("button", { name: "تحصيل دفعة", exact: true }).waitFor();
      } else {
        await reception.getByText("يتطلب التحصيل والطباعة زيارة أو موعدًا للمريض اليوم، أو تكليفًا من الإدارة.").waitFor();
        expect(await reception.getByRole("button", { name: "تحصيل دفعة", exact: true }).count()).toBe(0);
      }
    };
    const assign = async (action: "grant" | "revoke") => {
      const [response] = await Promise.all([
        manager.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === accountPath + "/collection-assignment"),
        assignment.getByRole("button", {name: action === "grant" ? "تكليف" : "إلغاء التكليف", exact: true}).click(),
      ]);
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({saved: true});
    };
    await verifyReception(false);
    await assign("grant");
    await verifyReception(true);
    await assign("revoke");
    await verifyReception(false);
  } finally { await manager.context().close(); await reception.context().close(); }
}, 90_000);
