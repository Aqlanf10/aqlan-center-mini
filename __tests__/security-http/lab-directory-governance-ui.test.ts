import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { baseUrl, harness } from "./_server";

let browser: Browser;
let cookie: string;
beforeAll(async () => {
  const h = await harness();
  cookie = h.sessions.admin.cookie;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
}, 240_000);
afterAll(async () => { await browser?.close(); });

it.each([true,false])("saves a directory profile with functional-currency visibility %s", async accounting => {
  const context = await browser.newContext({locale:"ar-YE"});
  const [name,...value] = cookie.split("=");
  await context.addCookies([{name,value:value.join("="),url:baseUrl}]);
  try {
    const page = await context.newPage();
    const lab = {id:99141,name:"مختبر اختبار صناعي",isActive:true,deliveryDays:6,...(accounting && {currency:"SAR"})};
    await page.route("**/api/laboratories", route => route.fulfill({json:{laboratories:[lab],
      projection:{accounting,currency:accounting,profile:true,counts:false}}}));
    let saved: Record<string, unknown> | undefined;
    await page.route(`**/api/laboratories/${lab.id}`, async route => {
      saved = route.request().postDataJSON();
      await route.fulfill({json:lab});
    });
    await page.goto(baseUrl+"/settings/laboratories");
    await page.getByRole("button",{name:"تعديل",exact:true}).click();
    const editor = page.locator("form").filter({has:page.getByRole("button",{name:/حفظ/})});
    const currency = editor.locator("select").filter({has:page.locator("option[value=SAR]")});
    if (accounting) expect(await currency.inputValue()).toBe("SAR");
    else expect(await currency.count()).toBe(0);
    await editor.getByRole("button",{name:/حفظ/}).click();
    await expect.poll(()=>saved?.name).toBe(lab.name);
    if (accounting) expect(saved?.currency).toBe("SAR");
    else expect(saved).not.toHaveProperty("currency");
  } finally { await context.close(); }
}, 60_000);
