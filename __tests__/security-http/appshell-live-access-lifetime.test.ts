import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Role } from "@/lib/roles";

type Snapshot = {
  username: string;
  role: Role;
  isOwner?: boolean;
  displayName: string;
  effectivePermissions: Record<string, boolean>;
  moduleVisibility: Record<string, boolean>;
};
type Fixture = Window & {
  fixtureSnapshot: Snapshot;
  fixtureRequests: { path: string; sync: boolean; aborted: boolean; completed: boolean }[];
  fixtureMount(snapshot: Snapshot, latencyMs: number, path: string): void;
};
let browser: Browser;
let script: string;
beforeAll(async () => {
  // Real AppShell and SessionProvider. Only unrelated heavy dialogs/router and
  // the network boundary are replaced by a deterministic synthetic fixture.
  const built = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { AppShell } from "./components/AppShell";
        import { SessionProvider } from "./components/SessionProvider";
        const root = createRoot(document.getElementById("root"));
        window.fixtureRequests = [];
        window.fixtureMount = (snapshot, latency, path) => {
          window.fixtureSnapshot = snapshot;
          window.fixturePath = path;
          window.fetch = (url, options={}) => {
            const path = String(url);
            const sync = !!options.signal;
            const row = { path, sync, aborted: false, completed: false };
            window.fixtureRequests.push(row);
            const captured = JSON.parse(JSON.stringify(window.fixtureSnapshot));
            const isAccess = path === "/api/auth/me" || path === "/api/messages?unread=1";
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                row.completed = true;
                const payload = path === "/api/auth/me" ? captured :
                  path === "/api/messages?unread=1" ? { unread: 0, urgent: 0, sessionAccess: captured } :
                  path.startsWith("/api/lab") ? { late: 0 } : [];
                resolve(new Response(JSON.stringify(payload), { status: 200 }));
              }, isAccess ? latency : 0);
              options.signal?.addEventListener("abort", () => {
                if (row.completed) return;
                row.aborted = true; clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
              }, { once: true });
            });
          };
          flushSync(() => root.render(<SessionProvider value={snapshot}><AppShell clinicTimeZone="Asia/Aden"><div data-testid="fixture-content">Synthetic open settings</div></AppShell></SessionProvider>));
        };
      `,
      resolveDir: process.cwd(), sourcefile: "access-fixture.jsx", loader: "jsx",
    },
    bundle: true, write: false, jsx: "automatic", platform: "browser", format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
    plugins: [{
      name: "access-fixture-boundaries",
      setup(builder) {
        builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "access-fixture" }));
        builder.onLoad({ filter: /^navigation$/, namespace: "access-fixture" }, () => ({
          contents: 'export const usePathname = () => window.fixturePath; export const useRouter = () => ({ push() {}, refresh() {} });', loader: "js",
        }));
        builder.onResolve({ filter: /^@\/app\/login\/page$/ }, () => ({ path: "login", namespace: "access-fixture" }));
        builder.onLoad({ filter: /^login$/, namespace: "access-fixture" }, () => ({ contents: 'export default function Login(){return null;}', loader: "js" }));
        builder.onResolve({ filter: /^\.\/(GlobalSearchModal|QuickAppointmentModal|QuickPatientModal|ShortcutsHelpModal|AiStaffChatModal|Chat)$/ },
          ({ path }) => ({ path: path.slice(2), namespace: "access-fixture" }));
        builder.onLoad({ filter: /^(GlobalSearchModal|QuickAppointmentModal|QuickPatientModal|ShortcutsHelpModal|AiStaffChatModal|Chat)$/, namespace: "access-fixture" }, ({ path }) => ({
          contents: path === "Chat" ? "export const playNewMessageChime=()=>{}; export const playUrgentChime=()=>{};" : `export const ${path}=()=>null;`, loader: "js",
        }));
        // Local optional before/after witness against the pinned unmodified
        // AppShell source. CI always exercises the committed source.
        const beforePath = process.env.GOVERNANCE_BASE_APPSHELL_WITNESS;
        if (beforePath) builder.onLoad({ filter: /\/components\/AppShell\.tsx$/ }, () => ({
          contents: readFileSync(beforePath, "utf8"), resolveDir: join(process.cwd(), "components"), loader: "tsx",
        }));
      },
    }],
  });
  script = built.outputFiles![0].text;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
}, 30_000);
afterAll(async () => { await browser?.close(); });

function snapshot(username: string, hidden = false, granted = true): Snapshot {
  return {
    username, role: "reception", displayName: username,
    effectivePermissions: { canViewSettings: granted, canUseMessages: true, canViewVisits: true },
    moduleVisibility: { settings: !hidden },
  };
}
async function fixture(snapshot: Snapshot, delay: number, path = "/settings") {
  const page = await browser.newPage();
  await page.clock.install();
  await page.setContent('<html dir="rtl"><body><div id="root"></div></body></html>');
  await page.addScriptTag({ content: script });
  await page.evaluate(({ snapshot, delay, path }) => (window as unknown as Fixture).fixtureMount(snapshot, delay, path), { snapshot, delay, path });
  await page.getByTestId("fixture-content").waitFor();
  return page;
}
const setAccess = (page: Page, value: Snapshot) => page.evaluate(value => { (window as unknown as Fixture).fixtureSnapshot = value; }, value);
const syncRequests = (page: Page) => page.evaluate(() => (window as unknown as Fixture).fixtureRequests.filter(r => r.sync));

it("coalesces >4s access polling, independently hides then revokes/restores open Settings for reception A, preserves B", async () => {
  const b = await fixture(snapshot("synthetic-B"), 0);
  const a = await fixture(snapshot("synthetic-A"), 5_300);
  try {
    // Emulate a real owner save by changing only the access snapshot returned
    // to A. The separate built-app rehearsal covers the real owner UI/server.
    await setAccess(a, snapshot("synthetic-A", true, true));
    await a.evaluate(() => window.dispatchEvent(new Event("aqlan-staff-access-sync")));
    await expect.poll(async () => (await syncRequests(a)).length).toBe(1);
    await a.clock.runFor(4_100);
    const inFlight = await syncRequests(a);
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0].aborted).toBe(false);
    await a.clock.runFor(1_400);
    await a.getByTestId("module-visibility-blocked").waitFor();
    expect(await a.getByTestId("fixture-content").count()).toBe(0);
    await b.bringToFront();
    await b.clock.runFor(4_500);
    expect(await b.getByTestId("module-visibility-blocked").count()).toBe(0);
    expect(await b.getByTestId("fixture-content").count()).toBe(1);

    // Show the module but withdraw its independent grant. A still cannot
    // access the page; re-grant while open restores it without reloading.
    await setAccess(a, snapshot("synthetic-A", false, false));
    await a.bringToFront();
    await a.clock.runFor(16_000);
    expect(await a.getByTestId("module-visibility-blocked").count()).toBe(1);
    await setAccess(a, snapshot("synthetic-A", false, true));
    await a.clock.runFor(16_000);
    await a.getByTestId("fixture-content").waitFor();
    expect(await a.getByTestId("module-visibility-blocked").count()).toBe(0);
    expect((await syncRequests(a)).every(request => !request.aborted)).toBe(true);
    expect(await b.getByTestId("fixture-content").count()).toBe(1);
  } finally { await a.close(); await b.close(); }
}, 35_000);

it("owner hide of entire Today module blocks the direct home route with safe account fallback when no module remains", async () => {
  const value = snapshot("synthetic-no-nav");
  value.moduleVisibility = Object.fromEntries([
    "today", "patients", "appointments", "ortho", "messages", "finance", "lab",
    "inventory", "waiting_list", "recall", "requests", "reports", "hr", "settings",
  ].map(key => [key, false]));
  const page = await browser.newPage();
  try {
    await page.setContent('<html dir="rtl"><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: script });
    await page.evaluate(value => (window as unknown as Fixture).fixtureMount(value, 0, "/"), value);
    const blocked = page.getByTestId("module-visibility-blocked");
    await blocked.waitFor();
    expect(await blocked.locator('a[href="/account"]').count()).toBe(1);
    expect(await page.getByTestId("fixture-content").count()).toBe(0);
  } finally { await page.close(); }
});

// The visible title is derived from verified session proof, never the raw
// admin role, username or an employee display name. No permission changes.
it.each([
  { role: "admin", isOwner: true, label: "المالك" },
  { role: "admin", isOwner: false, label: "مدير" },
  { role: "admin", isOwner: undefined, label: "مدير" },
  { role: "doctor", isOwner: true, label: "طبيب" },
  { role: "reception", isOwner: false, label: "استقبال" },
  { role: "assistant", isOwner: false, label: "مساعد سريري" },
  { role: "cashier", isOwner: false, label: "كاشير" },
  { role: "accountant", isOwner: false, label: "محاسب" },
] as const)("shows the account title for $role with owner proof $isOwner", async ({ role, isOwner, label }) => {
  const account = { ...snapshot("synthetic-role-label"), role, isOwner, displayName: "د. حساب اصطناعي" };
  const page = await fixture(account, 0, "/account");
  try {
    const title = page.getByTestId("shell-account-role");
    expect(await title.textContent()).toBe(label);
    expect(await page.locator("aside").getByText(account.displayName, { exact: true }).count()).toBe(1);
  } finally { await page.close(); }
});
