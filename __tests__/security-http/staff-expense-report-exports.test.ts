import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser;
let owner: BrowserContext;
beforeAll(async () => {
  fixture = await staffAccessFixture();
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
  owner = await fixture.signIn(browser, fixture.owner.username);
});
afterAll(async () => { try { await browser?.close(); } finally { await fixture?.close(); } });

async function grant(id: number, grants: Record<string,boolean>) {
  const details = await owner.request.get(`/api/staff-access/${id}`);
  expect(details.status()).toBe(200);
  const {revision} = await details.json();
  const response = await owner.request.patch(`/api/staff-access/${id}`, {
    headers:{Origin:fixture.origin}, data:{grants,expectedRevision:revision,reason:"اختبار تقرير المصروفات المحدد"},
  });
  expect(response.status(), await response.text()).toBe(200);
}

it("offers bounded file and print links to the chosen employee, then rechecks their saved links after withdrawal", async () => {
  const worker = await fixture.addStaff("assistant","expense-report","مساعد تقرير مصروفات اصطناعي");
  const view = "finance.expense-payees.view", print = "finance.expense-payees.print", file = "finance.expense-payees.export";
  await grant(worker.id,{[view]:true,[print]:true,[file]:true});
  const context = await fixture.signIn(browser, worker.username);
  const request = context.request;
  const page = await context.newPage();
  const options: string[] = [];
  page.on("request", event => {
    const url = new URL(event.url());
    if (url.pathname === "/api/reports" && url.searchParams.get("report") === "options") options.push(url.href);
  });
  const target = "/reports?report=expense-payees&preset=custom&from=2027-01-01&to=2028-12-31&currency=SAR";
  const pageResponse = await page.goto(target);
  expect(pageResponse?.status()).toBe(200);
  const csv = page.getByRole("link",{name:"CSV",exact:true});
  await csv.waitFor();
  const excel = page.getByRole("link",{name:"Excel",exact:true});
  const paper = page.getByRole("link",{name:"مستند رسمي / PDF"});
  const hrefs = await Promise.all([csv.getAttribute("href"),excel.getAttribute("href"),paper.getAttribute("href")]);
  const urls = hrefs.map(href => new URL(href!,fixture.origin));
  for (const url of urls) {
    expect(url.searchParams.get("from")).toBe("2027-01-01");
    expect(url.searchParams.get("to")).toBe("2028-12-31");
    expect(url.searchParams.get("currency")).toBe("SAR");
  }
  for (const [index, extension] of ["csv","xls"].entries()) {
    const response = await request.get(urls[index].href);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-disposition"]).toContain("expense-payees."+extension);
  }
  const document = await request.get(urls[2].href, {maxRedirects:0});
  expect(document.status()).toBe(200);
  expect(await document.text()).toContain("المصروفات حسب المستفيد والبند");
  await page.emulateMedia({media:"print"});
  expect(await csv.isVisible()).toBe(false);
  expect(await page.getByText("المصروفات حسب المستفيد والبند",{exact:true}).first().isVisible()).toBe(false);
  await page.emulateMedia({media:"screen"});
  expect(options).toEqual([]);
  for (const path of ["/api/reports?report=options","/api/reports?report=daily-outflow","/api/export"]) {
    expect((await request.get(path)).status()).toBe(403);
  }
  await grant(worker.id,{[file]:false,[print]:false});
  for (const url of urls.slice(0,2)) expect((await request.get(url.href)).status()).toBe(403);
  const deniedPrint = await request.get(urls[2].href, {maxRedirects:0});
  expect([307,403,404]).toContain(deniedPrint.status());
  if (deniedPrint.status() === 307) expect(new URL(deniedPrint.headers().location, fixture.origin).pathname).toBe("/");
  expect(await deniedPrint.text()).not.toContain("المصروفات حسب المستفيد والبند");
  await page.reload();
  await page.getByText("المصروفات حسب المستفيد والبند",{exact:true}).first().waitFor();
  expect(await page.getByRole("link",{name:"CSV",exact:true}).count()).toBe(0);
  expect(await page.getByRole("link",{name:"مستند رسمي / PDF"}).count()).toBe(0);
  await context.close();
});
