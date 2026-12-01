#!/usr/bin/env node
/**
 * تمرين تحقق شامل بالمتصفح الحقيقي (Playwright Chromium) وخادم HTTP المحلي للمساعد (#637):
 * - يعمل حصراً على 127.0.0.1:3333 بقاعدة محلية مؤقتة معزولة (`aqlan_b3_rehearsal_*`) تُحذف في `finally`.
 * - يتحقق بحساب استقبال تجريبي متصل من:
 *   1. فصل رقم الملف الورقي القصير (`45`) عن المعرّف الداخلي (`id = 45` / `id = 46`).
 *   2. المطابقة الدقيقة من القاعدة للرقم الورقي القصير وللأرقام ذات البادئة `BRW`.
 *   3. عدم اختيار ملف بالتخمين عند اشتراك أفراد أسرة في هاتف واحد (`777555111`).
 *   4. التزام المساعد بصلاحيات الاستقبال الحية + رفض 403 فوري عند سحب الصلاحية في نفس الجلسة المفتوحة.
 *   5. عدم ظهور الرصيد المستحق بعملة أجنبية (`SAR` / `USD`) كأنه مسدّد حتى عند سداد الريال اليمني.
 *   6. صفر مفاتيح مزود خارجي وصفر طلبات شبكة خارجية.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadChromium, executablePath } from "./journeys/playwright.mjs";

async function launchBrowser(chromium) {
  if (executablePath && existsSync(executablePath)) {
    return chromium.launch({ executablePath });
  }
  try {
    return await chromium.launch();
  } catch {
    try {
      return await chromium.launch({ channel: "msedge" });
    } catch {
      return chromium.launch({ channel: "chrome" });
    }
  }
}

const PORT = Number(process.env.BATCH3_HTTP_PORT || 3333);
const BASE = `http://127.0.0.1:${PORT}`;
const SESSION_SECRET = "batch3-rehearsal-session-secret-0123456789abcdef";
const TEMP_DB_DIR = join(tmpdir(), `aqlan_b3_rehearsal_${Date.now()}`);
const OUT_DIR = process.argv[2] ? resolve(process.argv[2]) : null;

if (OUT_DIR) {
  mkdirSync(OUT_DIR, { recursive: true });
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION_FAILED: ${message}`);
  }
}

async function seedIsolatedLocalDatabase() {
  process.env.SESSION_SECRET = SESSION_SECRET;
  process.env.USE_LOCAL_DB = "true";
  process.env.LOCAL_DB_DIR = TEMP_DB_DIR;
  process.env.DATABASE_URL = "";
  process.env.CLINIC_TIME_ZONE = "Asia/Aden";
  delete process.env.RAILWAY_PROJECT_ID;

  const db = await import("../lib/db.ts");
  const auth = await import("../lib/auth.ts");
  const q = async (sql, values = []) => (await db.getPool().query(sql, values)).rows;

  try {
    await db.ensureSchema();
    await q(
      `INSERT INTO ai_settings (id, enabled, provider, base_url, model, api_key_enc, updated_by, updated_at)
       VALUES (1, TRUE, 'custom', '', 'local-deterministic', NULL, 'b3-rehearsal', NOW())
       ON CONFLICT (id) DO UPDATE SET enabled = TRUE, api_key_enc = NULL, base_url = ''`,
    );
    await q(`DELETE FROM ai_providers`);
    await q(
      `INSERT INTO settings (key, value)
       VALUES ('finance.rate.SAR', '140'), ('finance.rate.USD', '530'), ('ai.clinical_external', 'false')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    );

    const adminHash = await auth.hashPassword("AdminB3Ui#2026");
    const recHash = await auth.hashPassword("RecB3Ui#2026");

    await q(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('b3_ui_admin', 'مدير الاختبار الاصطناعي', $1, 'admin', TRUE, NULL)`,
      [adminHash],
    );
    const [{ id: recUserId }] = await q(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('b3_ui_reception', 'موظف استقبال تجريبي متصل', $1, 'reception', TRUE, $2)
       RETURNING id`,
      [
        recHash,
        JSON.stringify({
          canUseAiChat: true,
          canCollectPayments: true,
          canPrintOwnReceipts: true,
        }),
      ],
    );

    await q(
      `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert)
       OVERRIDING SYSTEM VALUE
       VALUES
         (45, 'BRW-09999', 'سالم المعرف الداخلي اصطناعي', '770100045', 'male', 'تنبيه داخلي 45'),
         (46, 'BRW-08888', 'خالد المعرف الداخلي اصطناعي', '770100046', 'male', NULL),
         (502, '45', 'نبيل الملف الورقي اصطناعي', '771999502', 'male', 'حساسية بنسلين سرية للغاية'),
         (601, 'BRW-01500', 'ماجد البادئة السعودي اصطناعي', '772601500', 'male', NULL),
         (602, 'BRW-7000', 'هدى البادئة الدولار اصطناعية', '772607000', 'female', NULL),
         (701, 'BRW-03001', 'فؤاد الأسرة الأب اصطناعي', '777555111', 'male', NULL),
         (702, 'BRW-03002', 'سميرة الأسرة الأم اصطناعية', '0777555111', 'female', NULL),
         (703, '312', 'ريان الأسرة الابن اصطناعي', NULL, 'male', NULL)`,
    );
    await q(`UPDATE patients SET guardian_phone = '+967 777 555 111' WHERE id = 703`);

    for (let i = 1; i <= 12; i += 1) {
      await q(
        `INSERT INTO patients (id, patient_number, full_name, phone, gender)
         OVERRIDING SYSTEM VALUE
         VALUES ($1, $2, $3, $4, 'male')`,
        [200 + i, `BRW-02${String(i).padStart(3, "0")}`, `تعبئة هاتف ${i}`, `7700045${String(i).padStart(2, "0")}`],
      );
    }
    await q(`SELECT setval(pg_get_serial_sequence('patients', 'id'), 1000, true)`);

    const shift = await db.openShift({ openedBy: "b3_ui_admin", opening: { YER: 0, SAR: 0, USD: 0 } });
    await q(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
       VALUES ('UI-SAR-OPEN', 601, 35000, 0, 'open', 'SAR')`,
    );
    const [{ id: yerPaidId }] = await q(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
       VALUES ('UI-YER-PAID', 602, 20000, 0, 'paid', 'YER') RETURNING id`,
    );
    await q(
      `INSERT INTO payments (receipt_number, shift_id, patient_id, invoice_id, amount_minor, currency, exchange_rate, base_amount_minor, method, kind)
       VALUES ('UI-R-YER', $1, 602, $2, 20000, 'YER', 1, 20000, 'cash', 'payment')`,
      [shift.id, yerPaidId],
    );
    await q(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
       VALUES ('UI-USD-OPEN', 602, 15000, 0, 'open', 'USD')`,
    );

    return { recUserId };
  } finally {
    await db.resetPoolForTesting();
  }
}

async function waitForServer(url, timeoutMs, serverLogs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/ping`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return;
    } catch {
      // waiting for server startup
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Next server failed to start within ${timeoutMs}ms:\n${serverLogs.join("").slice(-3000)}`);
}

async function killProcessTree(child) {
  if (!child || child.killed || !child.pid) return;
  if (process.platform === "win32") {
    await new Promise((res) => {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      killer.on("close", () => res());
      killer.on("error", () => res());
    });
  } else {
    child.kill("SIGTERM");
  }
}

let serverProcess = null;
let browser = null;
let activePage = null;
const serverLogs = [];

try {
  console.log("1) Seeding isolated synthetic local database...");
  const { recUserId } = await seedIsolatedLocalDatabase();

  console.log(`2) Starting local Next.js server on ${BASE}...`);
  const nextBin = resolve("node_modules/next/dist/bin/next");
  serverProcess = spawn(
    process.execPath,
    [nextBin, "dev", "-p", String(PORT), "-H", "127.0.0.1"],
    {
      env: {
        ...process.env,
        NODE_OPTIONS: "--max-old-space-size=1536",
        NODE_ENV: "development",
        USE_LOCAL_DB: "true",
        LOCAL_DB_DIR: TEMP_DB_DIR,
        DATABASE_URL: "",
        SESSION_SECRET,
        CLINIC_TIME_ZONE: "Asia/Aden",
        APP_ORIGIN: BASE,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  serverProcess.stdout?.on("data", (d) => serverLogs.push(String(d)));
  serverProcess.stderr?.on("data", (d) => serverLogs.push(String(d)));

  await waitForServer(BASE, 120_000, serverLogs);
  console.log("   Server ready.");

  console.log("3) Launching Playwright Chromium as connected Receptionist...");
  const chromium = await loadChromium();
  browser = await launchBrowser(chromium);
  const context = await browser.newContext({
    viewport: { width: 1366, height: 920 },
    locale: "ar",
  });

  const externalRequests = [];
  context.on("request", (req) => {
    const url = req.url();
    if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) return;
    if (!url.startsWith(BASE)) {
      externalRequests.push(url);
    }
  });

  const page = await context.newPage();
  activePage = page;
  await page.goto(`${BASE}/login`, { waitUntil: "load", timeout: 90_000 });
  await page.locator("#username").waitFor({ state: "visible", timeout: 90_000 });
  // الانتظار حتى يكتمل ربط React التفاعلي بحقول تسجيل الدخول قبل الكتابة والإرسال
  await page.waitForFunction(
    () => Object.keys(document.querySelector("#username") || {}).some((k) => k.startsWith("__reactProps$")),
    null,
    { timeout: 60_000 },
  );
  await page.locator("#username").fill("b3_ui_reception");
  await page.locator("#password").fill("RecB3Ui#2026");
  const loginApiPromise = page.waitForResponse(
    (r) => r.url().includes("/api/auth/login") && r.request().method() === "POST",
    { timeout: 60_000 },
  );
  await page.locator("#login-submit-btn").click();
  const loginApiRes = await loginApiPromise;
  const loginApiJson = await loginApiRes.json().catch(() => null);
  console.log("   Login API status:", loginApiRes.status(), "payload:", JSON.stringify(loginApiJson));
  await page.waitForURL((u) => u.pathname === "/", { timeout: 90_000 });
  console.log("   Landed on URL:", page.url());

  // فتح نافذة المساعد الذكي لطاقم المركز
  const aiBtn = page.locator('button[aria-label="المساعد الذكي للعيادة"]');
  await aiBtn.waitFor({ state: "visible", timeout: 60_000 });
  await aiBtn.click();

  const chatInput = page.locator('textarea[placeholder*="اسأل عن أي مريض"]');
  await chatInput.waitFor({ state: "visible", timeout: 30_000 });

  const submitBtn = page.locator('button[type="submit"]:has-text("إرسال")');
  const sendChatAndWait = async (promptText) => {
    const bubblesBefore = await page.locator("div.whitespace-pre-wrap").count();
    await chatInput.fill(promptText);
    await page.waitForFunction(
      () => {
        const btns = Array.from(document.querySelectorAll('button[type="submit"]'));
        const btn = btns.find((b) => b.textContent?.includes("إرسال"));
        return Boolean(btn && !btn.hasAttribute("disabled"));
      },
      null,
      { timeout: 15_000 },
    );
    const [chatRes] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/ai/chat") && r.request().method() === "POST", {
        timeout: 60_000,
      }),
      submitBtn.click(),
    ]);
    const payload = await chatRes.json().catch(() => ({}));
    assert(
      chatRes.status() === 200,
      `Expected 200 from /api/ai/chat for "${promptText}", got ${chatRes.status()}: ${JSON.stringify(payload)}`,
    );
    await page.waitForFunction(
      (prev) => document.querySelectorAll("div.whitespace-pre-wrap").length >= prev + 2,
      bubblesBefore,
      { timeout: 30_000 },
    );
    const lastBubbleContainer = page.locator("div.whitespace-pre-wrap").last().locator("..");
    const renderedText = await lastBubbleContainer.innerText();
    console.log(`   [chat ok] "${promptText}" -> ${chatRes.status()}`);
    return renderedText;
  };

  // أ) الرقم الورقي القصير مقابل المعرّف الداخلي
  const reply45 = await sendChatAndWait("ملف 45");
  assert(reply45.includes("نبيل الملف الورقي اصطناعي"), "Expected paper file '45' to resolve patient 502");
  assert(!reply45.includes("سالم المعرف الداخلي اصطناعي"), "Must NOT resolve internal id=45");
  assert(!reply45.includes("حساسية بنسلين سرية للغاية"), "Reception must NOT see medicalAlert");
  assert((await page.locator('a[href*="/print/statement/"]').count()) === 0, "Reception must NOT see statement print link");
  if (OUT_DIR) await page.screenshot({ path: join(OUT_DIR, "01-short-paper-45.png") });

  const reply46 = await sendChatAndWait("46");
  assert(!reply46.includes("خالد المعرف الداخلي اصطناعي"), "Must NOT resolve internal id=46 when no file_number='46' exists");

  // ب + هـ) رقم ذو بادئة BRW + مديونية بعملة أجنبية (SAR ثم USD مع يمني مسدّد)
  const replySar = await sendChatAndWait("BRW-01500");
  assert(replySar.includes("ماجد البادئة السعودي اصطناعي"), "Expected BRW-01500 match");
  assert(replySar.includes("350.00 ر.س"), "Expected 350.00 SAR debt");
  assert(!replySar.includes("مسدّد"), "Foreign SAR debt must NOT appear settled");

  const replyUsd = await sendChatAndWait("ملف BRW-7000");
  assert(replyUsd.includes("هدى البادئة الدولار اصطناعية"), "Expected BRW-7000 match");
  assert(replyUsd.includes("150.00 $"), "Expected 150.00 USD debt");
  assert(!replyUsd.includes("مسدّد"), "Foreign USD debt must NOT appear settled even when YER is paid");
  if (OUT_DIR) await page.screenshot({ path: join(OUT_DIR, "02-foreign-debt-brw-7000.png") });

  // ج) أسرة تشترك في هاتف واحد => عدم التخمين في البحث ولا في الحجز
  const replyFamily = await sendChatAndWait("777555111");
  assert(replyFamily.includes("BRW-03001") && replyFamily.includes("BRW-03002") && replyFamily.includes("312"), "Expected all 3 family members listed");
  if (OUT_DIR) await page.screenshot({ path: join(OUT_DIR, "03-family-shared-phone-disambiguation.png") });

  const replyFamilyBook = await sendChatAndWait("احجز موعد لرقم الهاتف 777555111 غداً الساعة 5 عصراً");
  assert(replyFamilyBook.includes("BRW-03001") && replyFamilyBook.includes("312"), "Booking on shared phone must disambiguate without guessing");
  assert((await page.locator('button:has-text("تأكيد التنفيذ")').count()) === 0, "Must NOT issue confirmation offer on ambiguous phone");

  // د) حواجز صلاحيات الاستقبال الحية
  const replyFinanceDenied = await sendChatAndWait("كم دخل المركز اليوم؟");
  assert(/تنبيه أمني|غير مصرح/.test(replyFinanceDenied), "Reception must be denied clinic revenue report");

  const replyClinicalDenied = await sendChatAndWait("ما هي جرعة أموكسيسيلين للبالغين؟");
  assert(replyClinicalDenied.includes("الهوية السريرية"), "Reception must be denied clinical dosage advice");

  // سحب صلاحية canUseAiChat حياً من قِبل المدير والتحقق من رفض 403 الفوري في نفس جلسة المتصفح المفتوحة
  const adminLoginRes = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ username: "b3_ui_admin", password: "AdminB3Ui#2026" }),
  });
  assert(adminLoginRes.status === 200, "Admin login failed");
  const adminCookie = (adminLoginRes.headers.getSetCookie?.() || [])
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("aqlan_flow_session="));
  assert(Boolean(adminCookie), "Missing admin session cookie");

  const revokeRes = await fetch(`${BASE}/api/users/${recUserId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE,
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      permissions: { canUseAiChat: false, canCollectPayments: true },
    }),
  });
  assert(revokeRes.status === 200, `Expected 200 revoking canUseAiChat, got ${revokeRes.status}`);

  await chatInput.fill("BRW-01500");
  const [revokedHttpRes] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/ai/chat") && r.request().method() === "POST"),
    page.locator('button[type="submit"]:has-text("إرسال")').click(),
  ]);
  assert(revokedHttpRes.status() === 403, `Expected 403 after live permission revocation, got ${revokedHttpRes.status()}`);
  await page.locator("text=ليس لديك صلاحية استخدام المساعد الذكي").waitFor({ state: "visible", timeout: 10_000 });
  if (OUT_DIR) await page.screenshot({ path: join(OUT_DIR, "04-live-revocation-403.png") });

  assert(externalRequests.length === 0, `Expected 0 external requests, saw: ${externalRequests.join(", ")}`);

  const summary = {
    ok: true,
    port: PORT,
    externalRequestsCount: externalRequests.length,
    verifiedScenarios: [
      "short_paper_45_vs_internal_id_45_and_46",
      "prefixed_BRW_01500_and_BRW_7000_exact_db_lookup",
      "family_shared_phone_777555111_no_guessing_search_and_booking",
      "foreign_currency_SAR_and_USD_debt_never_appears_settled",
      "reception_live_permissions_and_immediate_403_revocation",
      "zero_external_provider_keys_and_zero_outbound_requests",
    ],
  };

  if (OUT_DIR) {
    writeFileSync(join(OUT_DIR, "rehearsal-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  }
  console.log("REHEARSAL_PASSED", JSON.stringify(summary));
} catch (err) {
  if (activePage) {
    try {
      console.error("DIAG_URL:", activePage.url());
      const me = await activePage.evaluate(async () => {
        const r = await fetch("/api/auth/me");
        return { status: r.status, body: await r.text() };
      });
      console.error("DIAG_AUTH_ME:", JSON.stringify(me));
      const bodyText = await activePage.evaluate(() => document.body?.innerText?.slice(0, 600));
      console.error("DIAG_BODY:", bodyText);
    } catch {}
  }
  console.error("DIAG_SERVER_LOGS:\n", serverLogs.join("").slice(-2500));
  throw err;
} finally {
  if (browser) {
    await browser.close().catch(() => {});
  }
  await killProcessTree(serverProcess);
  await new Promise((r) => setTimeout(r, 800));
  rmSync(TEMP_DB_DIR, { recursive: true, force: true });
  rmSync(resolve(".next"), { recursive: true, force: true });
}
