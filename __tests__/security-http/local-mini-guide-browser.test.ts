import { describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { authedGet, authedMutation, baseUrl, harness } from "./_server";

describe("local guide on isolated built Mini", () => {
  it("shows a sourced unsaved draft, navigates manually, and leaves the appointment list unchanged", async () => {
    expect(process.env.AQLAN_LOCAL_GUIDE_ONLY).toBe("1");
    const h = await harness();
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Aden", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(Date.now() + 86_400_000));
    const path = "/api/appointments?date=" + day;
    const before = await authedGet(path, h.sessions.admin);
    expect(before.status).toBe(200);
    const snapshot: unknown = await before.json();
    expect(Array.isArray(snapshot)).toBe(true);
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, locale: "ar-YE", serviceWorkers: "block" });
      const blocked: string[] = [];
      await context.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl ||
            (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && url.pathname !== "/api/ai/chat")) {
          blocked.push(request.method() + " " + url.pathname);
          await route.abort();
        } else await route.continue();
      });
      const [name, ...rest] = h.sessions.admin.cookie.split("=");
      await context.addCookies([{ name, value: rest.join("="), url: baseUrl }]);
      const page = await context.newPage();
      await page.goto(baseUrl + "/patients");
      await page.waitForURL(baseUrl + "/patients");
      await page.getByRole("button", { name: "المساعد الذكي للعيادة", exact: true }).click();
      const field = page.getByPlaceholder(/اسأل عن أي مريض/);
      await field.fill("احجز لي موعد بكره الساعة ٤ العصر لمدة ٣٠ دقيقة");
      const started = performance.now();
      const responsePromise = page.waitForResponse(r => r.url() === baseUrl + "/api/ai/chat" && r.request().method() === "POST");
      await field.press("Enter");
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toContain("no-store");
      const data = await response.json();
      expect(data).toMatchObject({ intent: "local_draft", model: "mini-local-guide-v2", sourceType: "internal_engine", toolsUsed: [],
        actions: [{ label: "فتح المواعيد", href: "/appointments", actionType: "navigate" }] });
      expect(data).not.toHaveProperty("confirmation");
      expect(data).not.toHaveProperty("providerId");
      expect(data.answer).toContain("16:00");
      expect(data.answer).toContain("المصدر");
      expect(typeof data.latencyMs).toBe("number");
      console.info("Synthetic guide timing (ms):", { server: data.latencyMs, browser: Math.round(performance.now() - started) });
      await page.getByText("mini-local-guide-v2", { exact: true }).waitFor();
      expect(await page.getByRole("button", { name: /تأكيد التنفيذ/ }).count()).toBe(0);
      const link = page.getByRole("link", { name: /فتح المواعيد/ });
      await link.waitFor();
      expect(await link.getAttribute("href")).toBe("/appointments");
      await link.click();
      await page.waitForURL(baseUrl + "/appointments");
      const after = await authedGet(path, h.sessions.admin);
      expect(after.status).toBe(200);
      expect(await after.json()).toEqual(snapshot);
      expect(blocked).toEqual([]);
    } finally { await browser.close(); }
  });

  it("uses the authenticated role, rejects another doctor's case, and refuses missing sources", async () => {
    const h = await harness();
    const ask = (session: typeof h.sessions.doctorA, body: object) =>
      authedMutation("/api/ai/chat", session, "POST", JSON.stringify(body));
    const noChat = await ask(h.sessions.reception, { message: "افتح المواعيد", role: "admin" });
    expect(noChat.status).toBe(403);
    const forbidden = await ask(h.sessions.doctorA, { message: "افتح المستخدمين والصلاحيات", role: "admin" });
    expect(forbidden.status).toBe(200);
    expect(await forbidden.json()).toMatchObject({ intent: "local_denied", actions: [], toolsUsed: [] });
    const other = await ask(h.sessions.doctorA, { message: "افتح المواعيد", conversationPatientId: h.seeded.patientBId });
    expect(other.status).toBe(403);
    const denied = await other.json();
    expect(denied.actions).toBeUndefined();
    const refused = await ask(h.sessions.admin, { message: "احفظ الموعد" });
    expect(refused.status).toBe(200);
    expect(await refused.json()).toMatchObject({ intent: "local_refusal", actions: [], toolsUsed: [] });
    const unknown = await ask(h.sessions.doctorA, { message: "كيف اربط المخزون بالبلوتوث؟" });
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toMatchObject({ intent: "local_unknown", actions: [], toolsUsed: [] });
  });

  it("keeps synthetic patient, lab, inventory and accounting read views unchanged for guide requests", async () => {
    expect(process.env.AQLAN_LOCAL_GUIDE_ONLY).toBe("1");
    const h = await harness();
    // HTTP projections only: no direct database access, no real patient data.
    // The patient page and the accounting period are bounded views, not a full DB proof.
    const paths = ["/api/patients?sort=name", "/api/lab", "/api/inventory", "/api/accounting"];
    async function snapshot() {
      const result: Record<string, unknown> = {};
      for (const path of paths) {
        const response = await authedGet(path, h.sessions.admin);
        expect(response.status, path).toBe(200);
        result[path] = await response.json();
      }
      return result;
    }
    const before = await snapshot();
    const cases = [
      { message: "جهز مسودة ملف مريض جديد", intent: "local_draft", href: "/patients" },
      { message: "احجز لي موعد بكره لمدة ١٥", intent: "local_clarify", href: null },
      { message: "احجز لي موعد اليوم 16:00 واكتب لي رسالة تذكير", intent: "local_clarify", href: null },
      { message: "اكتب لي رسالة تذكير للموعد", intent: "local_draft", href: "/appointments" },
      { message: "احجز لي موعد اليوم 16:00 لمدة ٤ دقائق", intent: "local_clarify", href: null },
      { message: "احجز لي موعد اليوم 16:00 لمدة ٤٨١ دقيقة", intent: "local_clarify", href: null },
      { message: "جهز مسودة ملف مريض جديد وبعدين احجز لي موعد اليوم 16:00 لمدة ٤ دقائق", intent: "local_clarify", href: null },
      { message: "احجز لي موعد اليوم 16:00 لمدة ٥ دقائق", intent: "local_draft", href: "/appointments" },
      { message: "احجز لي موعد اليوم 16:00 لمدة ٤٨٠ دقيقة", intent: "local_draft", href: "/appointments" },
      { message: "جهز مسودة ملف مريض جديد وبعدين احجز لي موعد بكره لمدة ١٥", intent: "local_clarify", href: null },
      { message: "جهز مسودة بحث عن مريض", intent: "local_clarify", href: null },
      { message: "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة بحث عن مريض", intent: "local_clarify", href: null },
      { message: "جهز لي مسودة طلب معمل زركون مستعجل", intent: "local_draft", href: "/lab" },
      { message: "جهز مسودة طلب معمل اغير لون", intent: "local_clarify", href: null },
      { message: "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة شغل معمل متاخر", intent: "local_clarify", href: null },
      { message: "حضّر لي مسودة صنف جديد", intent: "local_draft", href: "/inventory" },
      { message: "جهز مسودة اغير حد الطلب لصنف", intent: "local_clarify", href: null },
      { message: "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة صنف", intent: "local_clarify", href: null },
      { message: "كيف اطلع فاتورة ثم اسجل سند قبض؟", intent: "system_guide", href: "/finance" },
      { message: "سجل سند قبض الآن", intent: "local_refusal", href: null },
      { message: "احذف ملف", intent: "local_refusal", href: null },
    ] as const;
    for (const scenario of cases) {
      const response = await authedMutation("/api/ai/chat", h.sessions.admin, "POST",
        JSON.stringify({ message: scenario.message }));
      expect(response.status, scenario.message).toBe(200);
      const data = await response.json();
      // Check for visible business changes even if the guide classified the prompt incorrectly.
      expect(await snapshot(), scenario.message).toEqual(before);
      expect(data, scenario.message).toMatchObject({ intent: scenario.intent, toolsUsed: [] });
      expect(data).not.toHaveProperty("confirmation");
      if (scenario.href) {
        expect(data.answer).toContain("المصدر");
        expect(data.actions).toContainEqual(expect.objectContaining({ href: scenario.href, actionType: "navigate" }));
        expect(data.actions.every((action: { actionType: string }) => action.actionType === "navigate")).toBe(true);
      } else {
        expect(data.actions).toEqual([]);
      }
    }
  });
});
