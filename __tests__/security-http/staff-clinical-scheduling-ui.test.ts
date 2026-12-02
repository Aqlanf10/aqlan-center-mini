import { afterAll, beforeAll, expect, it } from "vitest";
import { Pool } from "pg";
import { chromium, type Browser } from "playwright";
import { baseUrl, harness } from "./_server";

let browser: Browser, db: Pool;
let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness(); db = new Pool({ connectionString: h.seeded.dbUrl });
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
});
afterAll(async () => { await browser?.close(); await db?.end(); });

it("creates and cancels a real schedule block in the calendar, while a front-desk reader sees only the read panel", async () => {
  const date = "2031-06-12", reason = "Synthetic scheduled leave";
  const {rows:[doctor]} = await db.query<{id:number}>("INSERT INTO parties (name,kind) VALUES ('Synthetic schedule witness','doctor') RETURNING id");
  const open = async (role: "admin" | "reception") => {
    const context = await browser.newContext({ locale:"ar-YE", timezoneId:"Asia/Aden" });
    const [name,...parts] = h.sessions[role].cookie.split("=");
    await context.addCookies([{ name, value:parts.join("="), url:baseUrl }]);
    const page = await context.newPage();
    await page.goto(baseUrl + "/appointments?date=" + date);
    const panel = page.getByTestId("provider-blocks-panel");
    await panel.locator("summary").click();
    return { context, panel };
  };
  const admin = await open("admin");
  try {
    await admin.panel.getByRole("combobox").selectOption(String(doctor.id));
    await admin.panel.getByLabel("السبب (إلزامي)").fill(reason);
    await admin.panel.getByRole("button",{name:"حجب الوقت",exact:true}).click();
    await admin.panel.getByText(reason,{exact:true}).waitFor();
    const reception = await open("reception");
    try {
      await reception.panel.getByText(reason,{exact:true}).waitFor();
      expect(await reception.panel.getByRole("button",{name:"إلغاء الحجب"}).count()).toBe(0);
      expect(await reception.panel.getByTestId("provider-block-form").count()).toBe(0);
    } finally { await reception.context.close(); }
    await admin.panel.getByRole("button",{name:"إلغاء الحجب",exact:true}).click();
    await admin.panel.getByText(reason,{exact:true}).waitFor({state:"detached"});
    expect((await db.query("SELECT cancelled_at FROM provider_blocks WHERE provider_id=$1 AND reason=$2",[doctor.id,reason])).rows[0].cancelled_at).not.toBeNull();
  } finally { await admin.context.close(); }
}, 90_000);
