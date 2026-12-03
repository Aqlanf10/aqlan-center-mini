import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { guardBrowserRoutes } from "../helpers/guarded-browser-routes";

it("hides the numbering editor while rechecking a lost session, owner authority or bridge (synthetic network)", async () => {
  // Mount the real client page; intercept all requests. This does not exercise
  // a Next server, the actual numbering API, a database, or a Railway stage.
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../../", import.meta.url)),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import PatientNumberingPage from "./app/settings/patient-numbering/page";
        createRoot(document.getElementById("root")).render(<PatientNumberingPage />);
      `,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "numbering-link-fixture",
      setup(build) {
        build.onResolve({ filter: /^next\/link$/ }, () => ({ path: "link", namespace: "numbering-fixture" }));
        build.onLoad({ filter: /^link$/, namespace: "numbering-fixture" }, () => ({
          loader: "tsx",
          resolveDir: fileURLToPath(new URL("../../", import.meta.url)),
          contents: "export default function Link(props: { href: string, children: React.ReactNode }) { return <a {...props} /> }",
        }));
      },
    }],
  });
  const origin = "https://numbering-page.test";
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  try {
    for (const status of [401, 403, 503]) {
      const context = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
      const unexpected: string[] = [];
      const writes: { payload: Record<string, unknown>; header: string | null }[] = [];
      let reads = 0;
      let releaseRead!: () => void;
      const heldRead = new Promise<void>((resolve) => { releaseRead = resolve; });
      const guard = await guardBrowserRoutes(context, origin, unexpected, async (route) => {
        const request = route.request();
        const method = request.method();
        if (method === "GET" && request.url() === origin + "/") {
          return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        }
        if (request.url() === origin + "/api/settings/patient-numbering") {
          if (method === "GET") {
            reads += 1;
            if (reads === 1) {
              return route.fulfill({
                json: { locked: false, canConfigure: true, perPrefix: true, prefix: "P", nextNumber: "7001" },
              });
            }
            await heldRead;
            return route.fulfill({
              status,
              json: { locked: true, canConfigure: false, message: "سجل الترقيم المستقل غير متاح." },
            });
          }
          if (method === "PATCH") {
            writes.push({ payload: request.postDataJSON(), header: await request.headerValue("Idempotency-Key") });
            // An unsuccessful PATCH need not return the shape of a locked GET.
            return route.fulfill({ status, body: "temporarily unavailable" });
          }
        }
        unexpected.push(method + " " + request.url());
        return route.abort();
      });
      try {
        await guard.run(async () => {
          const page = await context.newPage();
          await page.goto(origin + "/");
          await page.addScriptTag({ content: bundle.outputFiles[0].text });
          const form = page.getByRole("form", { name: "ترقيم ملفات المرضى الجديدة" });
          await form.waitFor();
          const prefix = form.getByTestId("patient-numbering-prefix-input");
          const first = form.getByTestId("patient-numbering-first-input");
          const save = form.getByTestId("patient-numbering-save");
          expect(await first.inputValue()).toBe("7001");
          await prefix.fill("a");
          expect(await prefix.inputValue()).toBe("A");
          expect(await first.inputValue()).toBe("");
          expect(await save.isDisabled()).toBe(true);
          await first.press("Enter");
          expect(writes).toEqual([]);
          await first.fill("١");
          await form.getByText("الرقم المقترح قبل الحفظ").waitFor();
          expect(await form.innerText()).toContain("A-00001");
          expect(writes).toEqual([]);

          await save.click();
          await page.getByText("جارٍ التحقق من جاهزية الترقيم…").waitFor();
          expect(await form.count()).toBe(0);
          releaseRead();
          await page.getByRole("heading", {
            name: status === 503 ? "تعديل الترقيم مقفل" : "إعدادات المالك فقط",
          }).waitFor();
          expect(await form.count()).toBe(0);
          expect(await page.getByText("حُفظ إعداد الترقيم", { exact: false }).count()).toBe(0);
        }, () => {
          expect(unexpected).toEqual([]);
          expect(reads).toBe(2);
          expect(writes).toHaveLength(1);
          expect(writes[0].payload).toEqual({
            prefix: "A", firstNumber: "1", requestId: writes[0].header,
          });
          expect(writes[0].header).toMatch(/^[0-9a-f-]{36}$/i);
        });
      } finally {
        releaseRead();
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}, 30_000);
