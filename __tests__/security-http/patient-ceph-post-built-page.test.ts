import { mkdir } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { Client } from "pg";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, harness, TEST_USERS } from "./_server";

// Actual built Next patient page, CSS, SessionProvider, PatientOrtho and unified
// MiniCephAnalysis handlers. Verifies that legacy PatientCeph creation is retired
// (read-only archive) and that the unified Ceph editor handles delayed POST writes
// and styled uncertain-result warnings without blind resubmission or DB mutation.
let h: Awaited<ReturnType<typeof harness>>;
let db: Client, browser: Browser, patientId: number, caseId: number, documentId: number;
const marker = "SYNTHETIC-CEPH-POST-LIFETIME";
const LEGACY_NEW = "+ دراسة سيفالومترية جديدة";
const SAVE_CEPH = "حفظ مسودة السيفالو";
const UNCERTAIN_WARNING = "استلم الخادم الحفظ، لكن لم نتحقق من فتح المسودة. حدّث الصفحة قبل محاولة جديدة.";

function makeSyntheticPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((1 + width * 3) * height, 0x40);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

beforeAll(async () => {
  h = await harness();
  expect(new URL(h.seeded.dbUrl).pathname).toBe("/aqlan_sec_http");
  expect(new URL(baseUrl).hostname).toBe("127.0.0.1");
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false }); await db.connect();
  const doctor = Number((await db.query("SELECT party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0].party_id);
  expect(Number.isSafeInteger(doctor)).toBe(true);
  patientId = Number((await db.query(
    "INSERT INTO patients (patient_number,full_name,primary_doctor_id) VALUES ($1,$2,$3) RETURNING id",
    ["CEPH-POST-UI-" + Date.now(), "مريض سيفالو اصطناعي — ليس حقيقياً", doctor],
  )).rows[0].id);
  caseId = Number((await db.query(
    "INSERT INTO ortho_cases (patient_id,status,phase,bracket_system,created_by) VALUES ($1,'active','aligning',$2,'synthetic-ceph-post-ui') RETURNING id",
    [patientId, marker],
  )).rows[0].id);
  documentId = Number((await db.query(
    "INSERT INTO patient_documents (patient_id,ortho_case_id,kind,title,mime_type,size_bytes,width,height,sha256,storage_key,uploaded_by,photo_stage,photo_view)"
      + " VALUES ($1,$2,'xray','صورة سيفالو اصطناعية','image/png',180,240,120,$3,$4,'synthetic-ceph-post-ui','initial','lateral_ceph') RETURNING id",
    [patientId, caseId, "0".repeat(64), "synthetic-ceph-post-ui/" + patientId + "/image.png"],
  )).rows[0].id);
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  await mkdir(".settings-ui-artifacts", { recursive: true });
}, 240_000);
afterAll(async () => { await browser?.close(); await db?.end(); });

async function storedState() {
  return (await db.query([
    "SELECT",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb) FROM patients p WHERE p.id=$1) AS patient,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb) FROM ortho_cases c WHERE c.patient_id=$1) AS cases,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb) FROM patient_documents d WHERE d.patient_id=$1) AS documents,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]'::jsonb) FROM ceph_analyses a WHERE a.patient_id=$1) AS analyses,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.id),'[]'::jsonb) FROM visits v WHERE v.patient_id=$1) AS visits,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb) FROM payments p WHERE p.patient_id=$1) AS payments,",
    "(SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.id),'[]'::jsonb) FROM invoices i WHERE i.patient_id=$1) AS invoices",
  ].join("\n"), [patientId])).rows;
}

function caseCard(page: Page) {
  return page.locator("li").filter({ has: page.getByText(new RegExp("^" + marker + "\\s*·")) });
}
async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

type Mode = "hold" | "invalid-json";
async function fixture(width: number) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 1000 },
    locale: "ar-YE",
    timezoneId: "Asia/Aden",
    serviceWorkers: "block",
  });
  const [name, ...value] = h.sessions.admin.cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  const postPath = "/api/ortho/workspace/" + patientId;
  const pngBytes = makeSyntheticPng(240, 120);
  let armed: Mode | null = null;
  const posts: Array<{ body: Record<string, unknown>; release: () => void }> = [];
  const unexpected: string[] = [], errors: string[] = [];

  await context.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (url.origin !== baseUrl) { unexpected.push(method + " " + url.origin + url.pathname); await route.abort(); return; }
    if (method === "POST" && url.pathname === postPath && armed) {
      const mode = armed; armed = null;
      let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
      posts.push({ body: request.postDataJSON() as Record<string, unknown>, release });
      if (mode === "hold") await gate;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: mode === "invalid-json"
          ? "{synthetic-unreadable-response"
          : JSON.stringify({ draftId: "mini-ceph-synthetic", revision: 1 }),
      });
      return;
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      unexpected.push(method + " " + url.pathname); await route.abort(); return;
    }
    if (url.pathname === "/api/documents/" + documentId) {
      await route.fulfill({ status: 200, contentType: "image/png", body: pngBytes }); return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    // 1. Confirm legacy PatientCeph creation UI is retired (read-only archive only).
    const response = await page.goto(baseUrl + "/patients/" + patientId + "?tab=treatment&sub=ortho", { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    const card = caseCard(page); await card.waitFor();
    await card.getByRole("button", { name: /السجلات/ }).click();
    expect(await card.getByRole("button", { name: LEGACY_NEW, exact: true }).count()).toBe(0);

    // 2. Open the unified Ceph editor (القياسات والتحليلات) and place minimal valid landmarks (S, N, A, B).
    const nav = page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" });
    await nav.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click();
    const area = page.getByTestId("mini-ceph-raster");
    await area.waitFor();
    const place = (x: number, y: number, isPrimary = true) => area.evaluate((element, coords) => {
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerType: "mouse",
        isPrimary: coords.isPrimary,
        clientX: bounds.left + bounds.width * coords.x,
        clientY: bounds.top + bounds.height * coords.y,
      }));
    }, { x, y, isPrimary });
    await page.getByRole("button").filter({ hasText: /^S$/ }).click();
    await place(0.14, 0.15, false);
    await expect.poll(() => area.locator('[data-landmark="S"]').count()).toBe(0);
    for (const [point, x, y] of [["S", 0.3, 0.3], ["N", 0.5, 0.3], ["A", 0.4, 0.5], ["B", 0.4, 0.7]] as const) {
      await page.getByRole("button").filter({ hasText: new RegExp(`^${point}( ✓)?$`) }).click();
      await place(x, y);
    }
    const saveBtn = page.getByRole("button", { name: SAVE_CEPH, exact: true });
    await expect.poll(() => saveBtn.isDisabled()).toBe(false);

    return {
      page, context, nav, saveBtn, posts,
      arm: (mode: Mode) => { if (armed) throw new Error("Synthetic POST already armed"); armed = mode; },
      release: async (index = 0) => {
        const resp = page.waitForResponse((one) => one.request().method() === "POST" && new URL(one.url()).pathname === postPath);
        posts[index].release();
        const delivered = await resp;
        expect(delivered.status()).toBe(201);
        await settle(page);
      },
      assertIsolated: () => { expect(armed).toBeNull(); expect(unexpected).toEqual([]); expect(errors).toEqual([]); },
    };
  } catch (error) { await context.close(); throw error; }
}

async function captureWarning(page: Page, warning: Locator, width: number) {
  await warning.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await page.evaluate(async () => { await document.fonts.ready; }); await settle(page);
  const bounds = await warning.evaluate((element) => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    const clear = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.5]].map(([x, y]) => {
      const hit = document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y);
      return hit !== null && (hit === element || element.contains(hit));
    });
    return {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height,
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      direction: style.direction, background: style.backgroundColor,
      clear, noOverflow: document.documentElement.scrollWidth <= innerWidth + 1,
    };
  });
  await page.screenshot({ path: ".settings-ui-artifacts/patient-ceph-post-uncertain-" + width + ".png" });
  expect(bounds.direction).toBe("rtl"); expect(bounds.noOverflow).toBe(true);
  expect(bounds.background).not.toBe("rgba(0, 0, 0, 0)"); expect(bounds.background).not.toBe("transparent");
  expect(bounds.width).toBeGreaterThan(160); expect(bounds.height).toBeGreaterThan(20);
  expect(bounds.left).toBeGreaterThanOrEqual(0); expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth); expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight);
  expect(bounds.clear).toEqual([true, true, true, true, true]);
}

describe("Unified MiniCephAnalysis delayed writes on the real built patient page", () => {
  it.each([1280, 390])("blocks resubmission and captures the styled uncertain-result warning at %ipx", async (width) => {
    const before = await storedState(), f = await fixture(width);
    try {
      f.arm("invalid-json");
      await f.saveBtn.click();
      const warning = f.page.getByRole("alert").filter({ hasText: UNCERTAIN_WARNING });
      await warning.waitFor();
      expect(await warning.textContent()).toBe(UNCERTAIN_WARNING);
      await captureWarning(f.page, warning, width);
      expect(f.posts).toHaveLength(1);
      expect(f.posts[0].body).toMatchObject({ operation: "append-ceph-draft" });
      // Clicking save again MUST NOT send a second blind POST while unresolvedMeasurementSave is latched!
      await f.saveBtn.click();
      await settle(f.page);
      expect(f.posts).toHaveLength(1);
      expect(new URL(f.page.url()).pathname).toBe("/patients/" + patientId);
      f.assertIsolated();
      expect(await storedState()).toEqual(before);
    } finally { await f.context.close(); }
  });

  it.each([1280, 390])("retires a delayed POST safely without mutating stored state at %ipx", async (width) => {
    const before = await storedState(), f = await fixture(width);
    try {
      f.arm("hold");
      await f.saveBtn.click();
      await expect.poll(() => f.posts.length).toBe(1);
      expect(f.posts[0].body).toMatchObject({ operation: "append-ceph-draft" });
      await f.release();
      // Even after release, since server receipt wasn't persisted to DB, verification alerts and never resubmits
      const warning = f.page.getByRole("alert").filter({ hasText: UNCERTAIN_WARNING });
      await warning.waitFor();
      expect(f.posts).toHaveLength(1);
      f.assertIsolated();
      expect(await storedState()).toEqual(before);
    } finally { await f.context.close(); }
  });
});
