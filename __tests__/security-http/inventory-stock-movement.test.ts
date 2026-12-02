import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { stockMovementScenarios } from "../stock-movement-scenarios";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import { INVENTORY_STOCK_SQL } from "../../lib/inventory-domain/stock-schema-proposal";
import { staffAccessFixture } from "./_staff-access-server";

let f: Awaited<ReturnType<typeof staffAccessFixture>>,
  browser: Browser,
  owner: BrowserContext,
  operator: BrowserContext;
let doctorParty: number;
const store = "movement-store";
beforeAll(async () => {
  const old = process.env.INVENTORY_INTEGRATION_ENABLED;
  process.env.INVENTORY_INTEGRATION_ENABLED = "true";
  try {
    f = await staffAccessFixture();
  } finally {
    if (old === undefined) delete process.env.INVENTORY_INTEGRATION_ENABLED;
    else process.env.INVENTORY_INTEGRATION_ENABLED = old;
  }
  await f.db.query(INVENTORY_PROCUREMENT_SQL);
  await f.db.query(INVENTORY_CUSTODY_SQL);
  await f.db.query(INVENTORY_STOCK_SQL);
  await f.db.query(INVENTORY_SUPPLIER_FINANCE_SQL);
  await f.db.query("INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES($1,'clinic',$1,'store')", [
    store,
  ]);
  doctorParty = (
    await f.db.query("INSERT INTO parties(name,kind) VALUES('Movement doctor','doctor') RETURNING id")
  ).rows[0].id;
  const user = await f.addStaff("reception", "operator", "مسؤول صرف تجريبي");
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.INVENTORY_CHROMIUM_EXECUTABLE || undefined,
  });
  owner = await f.signIn(browser, f.owner.username);
  operator = await f.signIn(browser, user.username);
});
afterAll(async () => {
  await browser?.close();
  await f?.close();
});
stockMovementScenarios(() => ({
  db: f.db,
  username: f.owner.username,
  ownerId: f.owner.id,
  origin: f.origin,
  owner,
  operator,
  doctorParty,
}));

it("uses the normal Arabic inventory screen to open and finish a physical count, and displays the scoped branch journey", async () => {
  const page = await owner.newPage();
  try {
    await page.goto("/inventory");
    const search = page.getByRole("searchbox");
    await search.fill("P27 stocktake");
    await page.getByText("P27 stocktake", { exact: true }).click();
    await page.getByText("تتبع دفعات المخزن والجرد والإتلاف", { exact: true }).click();
    const box = page
      .locator("details")
      .filter({ has: page.getByText("تتبع دفعات المخزن والجرد والإتلاف", { exact: true }) });
    const lot = (
      await f.db.query(
        "SELECT l.id FROM stock_lots l JOIN inventory_items i ON i.id=l.item_id WHERE i.name='P27 stocktake'",
      )
    ).rows[0].id;
    await box.getByLabel("الدفعة", { exact: true }).selectOption(lot);
    await box.getByLabel("موقع المخزن", { exact: true }).selectOption(store);
    await box.getByLabel("العملية", { exact: true }).selectOption("count.open");
    await box.getByRole("button", { name: "حفظ عملية الدفعة" }).click();
    await expect.poll(() => box.getByRole("status").textContent()).toContain("بدأ العد عند 7");
    await box.getByLabel("الكمية", { exact: true }).fill("7");
    await box.getByLabel("سبب العملية").fill("Synthetic physical inspection corroborated seven pieces");
    await box.getByRole("button", { name: "حفظ عملية الدفعة" }).click();
    await expect.poll(() => box.getByRole("status").textContent()).toContain("تم تسجيل العملية");
    await page.reload();
    await search.fill("P26 branch material");
    await page.getByText("P26 branch material", { exact: true }).click();
    await page.getByText("تحويل مخزون الفروع", { exact: true }).click();
    const transfer = page
      .locator("details")
      .filter({ has: page.getByText("تحويل مخزون الفروع", { exact: true }) });
    await expect.poll(() => transfer.getByRole("row").nth(1).textContent()).toContain("north");
    expect(await transfer.getByRole("cell").last().textContent()).toMatch(/^0(\.0+)?$/);
  } finally {
    await page.close();
  }
});
