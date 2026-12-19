import type { Page, Request } from "playwright";
import { expect } from "vitest";

export function isFixtureReceiptPrint(request: Request, baseUrl: string, receiptIds: readonly number[]) {
  if (request.url() !== baseUrl + "/api/print-log" || request.method() !== "POST") return false;
  try {
    const body = request.postDataJSON();
    return body?.docType === "receipt" && receiptIds.includes(body.docId);
  } catch {
    return false;
  }
}

export async function registerFixtureReceiptPrint(page: Page, baseUrl: string, receiptId: number, previous = 0) {
  // Replace only the native OS dialog; the authenticated app records the print.
  await page.evaluate(() => {
    document.body.dataset.fixtureReceiptPrint = "pending";
    window.print = () => { document.body.dataset.fixtureReceiptPrint = "opened"; };
  });
  const [logged] = await Promise.all([
    page.waitForResponse(response => isFixtureReceiptPrint(response.request(), baseUrl, [receiptId])),
    page.getByRole("button", { name: "اطبع", exact: true }).click(),
  ]);
  expect(logged.status()).toBe(200);
  expect(await logged.json()).toEqual({ previous, reprint: previous > 0 });
  await expect.poll(() => page.locator("body").getAttribute("data-fixture-receipt-print")).toBe("opened");
}
