#!/usr/bin/env node
/**
 * بروفة شاملة وقابلة للتكرار للدفعة الثانية (#625 الجراحية):
 * - ربط حساب المالك المحمي بملفه كطبيب بنفس تسجيل الدخول ودون حساب أو كلمة سر ثانية
 * - حماية حساب المالك من أي مدير آخر
 * - منح وسحب إذن «إلغاء فاتورة صادرة بالخطأ» في الجلسة المفتوحة نفسها
 * - رفض إلغاء الفواتير المدفوعة أو المرتبطة أو الواقعة في فترة مقفلة دون تغيير الأرصدة أو حذف السجلات
 * - الحفاظ على حدود رؤية الاستقبال لرصيد المريض دون إجماليات العيادة أو بياناته السريرية
 * - تعديل أذونات الكاشير والمحاسب من لوحة المالك وتجربتها بعد دخول جديد دون المساس بزملائهما
 *
 * الاستخدام بعد `npm run build`:
 *   node scripts/rehearse-batch2-permissions-cancel-e2e.mjs
 */
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(path.join(ROOT, "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { Client } = require("pg");
const { chromium } = require("playwright");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function buildParameterStatus(key, value) {
  const k = Buffer.from(`${key}\0`, "utf8");
  const v = Buffer.from(`${value}\0`, "utf8");
  const buf = Buffer.alloc(1 + 4 + k.length + v.length);
  buf[0] = 0x53;
  buf.writeInt32BE(4 + k.length + v.length, 1);
  k.copy(buf, 5);
  v.copy(buf, 5 + k.length);
  return buf;
}

function buildStartupResponse() {
  const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]);
  const params = Buffer.concat([
    buildParameterStatus("server_version", "16.4 (isolated batch2 e2e)"),
    buildParameterStatus("server_encoding", "UTF8"),
    buildParameterStatus("client_encoding", "UTF8"),
    buildParameterStatus("DateStyle", "ISO, MDY"),
    buildParameterStatus("TimeZone", "Asia/Aden"),
    buildParameterStatus("standard_conforming_strings", "on"),
    buildParameterStatus("integer_datetimes", "on"),
  ]);
  const keyData = Buffer.from([
    0x4b, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  const ready = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49]);
  return Buffer.concat([authOk, params, keyData, ready]);
}

function parseStartupUser(packet) {
  let idx = 8;
  while (idx < packet.length) {
    const kEnd = packet.indexOf(0, idx);
    if (kEnd <= idx) break;
    const key = packet.subarray(idx, kEnd).toString("utf8");
    const vEnd = packet.indexOf(0, kEnd + 1);
    if (vEnd < 0) break;
    const val = packet.subarray(kEnd + 1, vEnd).toString("utf8");
    if (key === "user") return val;
    idx = vEnd + 1;
  }
  return "postgres";
}

async function startIsolatedPgServer(dbLabel, honorSessionRole) {
  const pglite = new PGlite();
  await pglite.waitReady;

  let queue = Promise.resolve();
  let stopped = false;
  const sockets = new Set();

  const enqueue = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  const server = net.createServer((socket) => {
    if (stopped) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});

    let startupDone = false;
    let connectedUser = "postgres";
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0 && !stopped) {
        if (!startupDone) {
          if (buffer.length < 4) return;
          const len = buffer.readInt32BE(0);
          if (buffer.length < len) return;
          const packet = buffer.subarray(0, len);
          buffer = buffer.subarray(len);
          const code = packet.length >= 8 ? packet.readInt32BE(4) : 0;
          if (code === 80877103) {
            socket.write(Buffer.from("N"));
            continue;
          }
          if (code === 80877102) {
            socket.end();
            return;
          }
          connectedUser = parseStartupUser(packet);
          startupDone = true;
          socket.write(buildStartupResponse());
          continue;
        }

        if (buffer.length < 5) return;
        const msgType = buffer[0];
        const msgLen = buffer.readInt32BE(1);
        const totalLen = 1 + msgLen;
        if (buffer.length < totalLen) return;

        if (msgType === 0x58) {
          buffer = buffer.subarray(totalLen);
          socket.end();
          return;
        }

        let batchEnd = totalLen;
        if (msgType !== 0x51) {
          let cursor = totalLen;
          let foundSync = msgType === 0x53 || msgType === 0x48;
          while (!foundSync && cursor + 5 <= buffer.length) {
            const nextType = buffer[cursor];
            const nextLen = buffer.readInt32BE(cursor + 1);
            if (cursor + 1 + nextLen > buffer.length) return;
            cursor += 1 + nextLen;
            if (nextType === 0x53 || nextType === 0x48) foundSync = true;
          }
          if (!foundSync) return;
          batchEnd = cursor;
        }

        const rawBatch = Uint8Array.from(buffer.subarray(0, batchEnd));
        buffer = buffer.subarray(batchEnd);

        enqueue(async () => {
          if (socket.destroyed || stopped) return;
          try {
            if (honorSessionRole) {
              if (/^[a-z_][a-z0-9_]{1,60}$/.test(connectedUser) && connectedUser !== "postgres") {
                await pglite.exec(`SET SESSION AUTHORIZATION ${connectedUser};`);
              } else {
                await pglite.exec("RESET SESSION AUTHORIZATION;");
              }
            }
            const resp = await pglite.execProtocolRaw(rawBatch);
            if (honorSessionRole) {
              await pglite.exec("RESET SESSION AUTHORIZATION;").catch(() => {});
            }
            if (resp && resp.length > 0 && !socket.destroyed && !stopped) {
              socket.write(Buffer.from(resp));
            }
          } catch {
            if (!socket.destroyed) socket.destroy();
          }
        });
      }
    });
  });

  const port = await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    server.on("error", reject);
  });

  return {
    port,
    url: `postgresql://postgres:local@127.0.0.1:${port}/${dbLabel}?sslmode=disable`,
    async stop() {
      stopped = true;
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      await pglite.close().catch(() => {});
    },
  };
}

async function pickBatch2HttpPort() {
  for (let candidate = 3320; candidate <= 3329; candidate++) {
    const free = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.listen(candidate, "127.0.0.1", () => {
        probe.close(() => resolve(true));
      });
    });
    if (free) return candidate;
  }
  throw new Error("No free port available in reserved Batch 2 range 3320-3329");
}

async function waitForPing(baseUrl, timeoutMs, logs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/ping`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server failed to start on ${baseUrl}\n${logs.join("").slice(-3000)}`);
}

async function main() {
  const serverEntry = path.join(ROOT, ".next", "standalone", "server.js");
  if (!fs.existsSync(serverEntry)) {
    throw new Error("Missing .next/standalone/server.js — run `npm run build` first.");
  }

  const suffix = randomBytes(4).toString("hex");
  const financePassword = "Batch2#" + randomBytes(16).toString("hex");
  console.log("=== STARTING ISOLATED BATCH 2 BUILT-APP E2E REHEARSAL ===");
  const appBridge = await startIsolatedPgServer(`aqlan_b2_app_e2e_${suffix}`, false);
  const proofBridge = await startIsolatedPgServer(`aqlan_b2_proof_e2e_${suffix}`, true);

  let nextServer = null;
  let browser = null;
  const storageDir = path.join(ROOT, ".batch2-rehearsal-storage");
  const serverLogs = [];

  try {
    const { stdout: provOut } = await execFileAsync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "owner-proof-authority.mjs"),
        "provision-local",
        "--bootstrap-url",
        proofBridge.url,
        "--json",
      ],
      { cwd: ROOT },
    );
    const provisioned = JSON.parse(provOut.trim());
    assert(provisioned.ok === true, "provision-local succeeded");

    const redClient = new Client({ connectionString: provisioned.redeemerUrl, ssl: false });
    await redClient.connect();
    let tableDenied = false;
    try {
      await redClient.query("SELECT * FROM owner_proof.scopes");
    } catch (e) {
      tableDenied = e.code === "42501";
    } finally {
      await redClient.end();
    }
    assert(tableDenied, "proof_redeemer denied direct table SELECT (42501)");
    console.log("✓ 1/10 Verified proof_redeemer role cannot access owner_proof tables directly (42501)");

    const { stdout: seedStdout } = await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        `
        process.env.DATABASE_URL = ${JSON.stringify(appBridge.url)};
        process.env.SESSION_SECRET = ${JSON.stringify("s".repeat(48))};
        const { ensureSchema, getPool, resetPoolForTesting } = await import("./lib/db.ts");
        const { hashPassword } = await import("./lib/auth.ts");
        await ensureSchema();
        const pool = getPool();

        const hOther = await hashPassword("OtherAdmin#Pass1");
        const hOwner = await hashPassword("DrAqlan#Pass1234");
        const hDesk = await hashPassword("DeskStaff#Pass12");
        const hFinance = await hashPassword(process.env.BATCH2_TEST_FINANCE_PASSWORD);

        await pool.query(
          \`INSERT INTO users (username, display_name, password_hash, role, permissions)
           VALUES
             ($1, $2, $3, 'admin', NULL),
             ($4, $5, $6, 'admin', NULL),
             ($7, $8, $9, 'reception', $10)\`,
          [
            "other.admin", "المدير الإداري الآخر", hOther,
            "dr.aqlan", "د. عقلان الكامل", hOwner,
            "desk.staff", "موظف الاستقبال", hDesk,
            JSON.stringify({ canCollectPayments: true, canPrintOwnReceipts: true }),
          ]
        );

        const { rows: financeStaff } = await pool.query(
          \`INSERT INTO users (username, display_name, password_hash, role, permissions)
           VALUES
             ('b2.cashier.target', 'كاشير التحقق المستهدف', $1, 'cashier', NULL),
             ('b2.cashier.peer', 'كاشير التحقق الزميل', $1, 'cashier', NULL),
             ('b2.accountant.target', 'محاسب التحقق المستهدف', $1, 'accountant', NULL),
             ('b2.accountant.peer', 'محاسب التحقق الزميل', $1, 'accountant', NULL)
           RETURNING id, username\`,
          [hFinance]
        );

        const { rows: [docA] } = await pool.query(
          "INSERT INTO parties (name, kind, is_active) VALUES ('د. عقلان الكامل', 'doctor', TRUE) RETURNING id"
        );
        const { rows: [docB] } = await pool.query(
          "INSERT INTO parties (name, kind, is_active) VALUES ('د. سارة أحمد', 'doctor', TRUE) RETURNING id"
        );
        const { rows: [pat] } = await pool.query(
          "INSERT INTO patients (patient_number, full_name, phone, medical_alert) VALUES ('B2-E2E-001', 'سالم عبدالله المريض', '777123456', 'تشخيص سريري سري للطبيب فقط') RETURNING id"
        );
        const { rows: [patDocA] } = await pool.query(
          "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-E2E-DOCA', 'مريض د. عقلان الحصري', '777222111') RETURNING id"
        );
        const { rows: [patDocB] } = await pool.query(
          "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-E2E-DOCB', 'مريض طبيب آخر', '777222112') RETURNING id"
        );
        const { rows: [patUnassigned] } = await pool.query(
          "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-E2E-NONE', 'مريض غير معين', '777222113') RETURNING id"
        );
        await pool.query(
          \`INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, note, status)
           VALUES
             ($1, $2, (NOW() AT TIME ZONE 'Asia/Aden')::date, '09:00', 'جلسة متابعة المالك', 'booked'),
             ($3, $4, (NOW() AT TIME ZONE 'Asia/Aden')::date, '10:00', 'جلسة طبيب آخر', 'booked'),
             ($5, NULL, (NOW() AT TIME ZONE 'Asia/Aden')::date, '11:00', 'موعد غير معيّن', 'booked')\`,
          [patDocA.id, docA.id, patDocB.id, docB.id, patUnassigned.id]
        );
        const patientId = pat.id;

        const { rows: [shift] } = await pool.query(
          "INSERT INTO cashier_shifts (opened_by, status) VALUES ('desk.staff', 'open') RETURNING id"
        );

        const insertInv = async (no, amount, status, createdAt, planId = null) => {
          const { rows: [inv] } = await pool.query(
            \`INSERT INTO invoices (invoice_number, patient_id, plan_id, total_minor, discount_minor, base_currency, status, created_at)
             VALUES ($1, $2, $3, $4, 0, 'YER', $5, $6) RETURNING id\`,
            [no, patientId, planId, amount, status, createdAt]
          );
          await pool.query(
            "INSERT INTO invoice_items (invoice_id, description, quantity, unit_price_minor, total_minor) VALUES ($1, 'خدمة مسجلة', 1, $2, $2)",
            [inv.id, amount]
          );
          return inv.id;
        };

        const invMistaken1 = await insertInv("B2-E2E-OPEN-1", 25000, "open", "2026-06-20T09:00:00Z");
        const invMistaken2 = await insertInv("B2-E2E-OPEN-2", 15000, "open", "2026-06-20T09:15:00Z");
        const invPaid = await insertInv("B2-E2E-PAID", 30000, "paid", "2026-06-18T10:00:00Z");
        await pool.query(
          \`INSERT INTO payments (receipt_number, patient_id, invoice_id, shift_id, kind, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, method, created_at)
           VALUES ('B2-E2E-RCP-1', $1, $2, $3, 'payment', 30000, 'YER', 1, 30000, 'YER', 'cash', '2026-06-18T10:05:00Z')\`,
          [patientId, invPaid, shift.id]
        );

        const { rows: [plan] } = await pool.query(
          "INSERT INTO treatment_plans (patient_id, title, total_minor, base_currency, status, created_by) VALUES ($1, 'خطة تقويم مرتبطة', 40000, 'YER', 'active', 'dr.aqlan') RETURNING id",
          [patientId]
        );
        await pool.query(
          "INSERT INTO plan_installments (plan_id, number, due_date, amount_minor) VALUES ($1, 1, '2026-07-01', 20000), ($1, 2, '2026-08-01', 20000)",
          [plan.id]
        );
        const invPlan = await insertInv("B2-E2E-PLAN", 40000, "open", "2026-06-19T11:00:00Z", plan.id);

        const invLocked = await insertInv("B2-E2E-LOCKED", 10000, "open", "2026-03-10T10:00:00Z");
        await pool.query(
          "INSERT INTO settings (key, value) VALUES ('finance.locked_before', '2026-04-01') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
        );

        console.log(JSON.stringify({ patientId, doctorAId: docA.id, doctorBId: docB.id, invMistaken1, invMistaken2, invPaid, invPlan, invLocked,
          financeStaffIds: Object.fromEntries(financeStaff.map(({ id, username }) => [username, id])) }));
        await resetPoolForTesting();
        `,
      ],
      { cwd: ROOT, env: { ...process.env, BATCH2_TEST_FINANCE_PASSWORD: financePassword } },
    );
    const seeded = JSON.parse(seedStdout.trim().split("\n").pop());

    const standalone = path.join(ROOT, ".next", "standalone");
    fs.cpSync(path.join(ROOT, "public"), path.join(standalone, "public"), { recursive: true });
    fs.cpSync(path.join(ROOT, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
    fs.rmSync(storageDir, { recursive: true, force: true });

    const appPort = await pickBatch2HttpPort();
    const baseUrl = `http://127.0.0.1:${appPort}`;
    const clinicSlug = `aqlan-b2-e2e-${suffix}`;
    const envSlug = "local-e2e";

    nextServer = spawn(process.execPath, [serverEntry], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        PORT: String(appPort),
        HOSTNAME: "127.0.0.1",
        APP_ORIGIN: baseUrl,
        CI: "false",
        CLINIC_TIME_ZONE: "Asia/Aden",
        // The fake wire server has one PGlite backend. Do not interleave two
        // logical app connections or their transactions on that one backend.
        DB_POOL_MAX: "1",
        SESSION_SECRET: randomBytes(32).toString("hex"),
        DATABASE_URL: appBridge.url,
        TEST_DATABASE_URL: appBridge.url,
        OWNER_PROOF_REDEEMER_URL: provisioned.redeemerUrl,
        OWNER_PROOF_CLINIC: clinicSlug,
        OWNER_PROOF_ENVIRONMENT: envSlug,
        DOCUMENTS_DIR: path.join(storageDir, "documents"),
        DURABLE_STORAGE_ROOT: storageDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    nextServer.stdout.on("data", (d) => serverLogs.push(String(d)));
    nextServer.stderr.on("data", (d) => serverLogs.push(String(d)));

    await waitForPing(baseUrl, 60000, serverLogs);
    console.log(`  [Server listening on ${baseUrl} (reserved Batch 2 port ${appPort})]`);

    const runIssuer = (args) =>
      execFileAsync(
        process.execPath,
        [path.join(ROOT, "scripts", "owner-proof-authority.mjs"), ...args],
        {
          cwd: ROOT,
          env: { PATH: process.env.PATH, OWNER_PROOF_ISSUER_URL: provisioned.issuerUrl },
        },
      );

    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    const aqlanCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    const otherCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });

    const loginViaUi = async (ctx, page, username, password) => {
      await page.goto(`${baseUrl}/login`);
      await page.locator("#username").fill(username);
      await page.locator("#password").fill(password);
      const [loginRes] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/login" && r.request().method() === "POST"),
        page.locator("#login-submit-btn").click(),
      ]);
      assert(loginRes.status() === 200, `Login HTTP 200 for ${username}`);
      const allCookies = await ctx.cookies();
      let flowCookie = allCookies.find((c) => c.name === "aqlan_flow_session");
      if (!flowCookie) {
        const rawSetCookie = (await loginRes.headerValue("set-cookie")) || "";
        const pair = rawSetCookie.split(";")[0];
        const [name, ...rest] = pair.split("=");
        flowCookie = { name, value: rest.join("=") };
      }
      await ctx.addCookies([{ name: flowCookie.name, value: flowCookie.value, url: baseUrl }]);
      return `${flowCookie.name}=${flowCookie.value}`;
    };

    const aqlanPage = await aqlanCtx.newPage();
    let aqlanCookie = await loginViaUi(aqlanCtx, aqlanPage, "dr.aqlan", "DrAqlan#Pass1234");
    const otherPage = await otherCtx.newPage();
    const otherCookie = await loginViaUi(otherCtx, otherPage, "other.admin", "OtherAdmin#Pass1");
    const deskPage = await deskCtx.newPage();
    const deskCookie = await loginViaUi(deskCtx, deskPage, "desk.staff", "DeskStaff#Pass12");

    const api = async (cookie, p, method = "GET", body) => {
      const headers = { Cookie: cookie };
      let payload;
      if (method !== "GET") {
        headers.Origin = baseUrl;
        headers["Sec-Fetch-Site"] = "same-origin";
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body ?? {});
      }
      const r = await fetch(`${baseUrl}${p}`, { method, headers, body: payload });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };

    const aqlanMeInitial = (await api(aqlanCookie, "/api/auth/me")).json;
    assert(aqlanMeInitial.isOwner === false, "Dr. Aqlan not owner before enrollment");
    assert(aqlanMeInitial.clinicalCapability === false, "Dr. Aqlan has no clinical capability before clinician link");
    assert((await api(aqlanCookie, "/api/appointments/mine")).status === 403, "Personal doctor schedule 403 before clinician link");
    assert((await api(otherCookie, "/api/auth/me")).json.isOwner === false, "Other admin (#1) is NOT owner");
    console.log("✓ 2/10 Single login established for dr.aqlan (#2), other.admin (#1), and desk.staff (#3); default capabilities locked");

    // Step 3: Enroll Dr. Aqlan as Owner, link & unlink his clinician profile via /settings/users under SAME login/password
    const shotDir = process.env.PROOF_SHOT_DIR ? path.resolve(process.env.PROOF_SHOT_DIR) : null;
    if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

    await aqlanPage.goto(`${baseUrl}/my-work`);
    await aqlanPage.getByTestId("my-work-unlinked-notice").waitFor({ state: "visible" });
    assert((await aqlanPage.locator('a[href="/my-work"]').count()) === 0, "Sidebar hides عملي السريري before linking");

    await aqlanPage.goto(`${baseUrl}/settings`);
    const card = aqlanPage.getByTestId("owner-identity-card");
    await card.waitFor({ state: "visible" });
    const descriptor = (await card.getByTestId("owner-enrollment-target").textContent()).trim();
    const genuineCode = (
      await runIssuer(["issue", "--target", descriptor, "--ttl", "60", "--code-only"])
    ).stdout.trim();

    await card.getByTestId("owner-enrollment-code-input").fill(genuineCode);
    const [redeemHttpRes] = await Promise.all([
      aqlanPage.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/settings/owner-identity" && r.request().method() === "POST",
      ),
      card.getByTestId("owner-enrollment-submit").click(),
    ]);
    assert(redeemHttpRes.status() === 200, `Owner enrollment POST returned 200 (got ${redeemHttpRes.status()})`);
    await aqlanPage.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="owner-identity-state-badge"]');
        return Boolean(badge && badge.textContent && badge.textContent.includes("مفعّلة لهذا الحساب"));
      },
      undefined,
      { timeout: 15000 },
    );

    await aqlanPage.goto(`${baseUrl}/settings/users`);
    // Regression for the hosted Staging witness: the actual doctor creation form
    // sends the full doctor-default permissions, including shared reception keys.
    await aqlanPage.getByRole("button", { name: "+ إضافة طبيب / مستخدم جديد", exact: true }).click();
    await aqlanPage.getByPlaceholder("د. أحمد علي").fill("طبيب اختبار إنشاء الحساب");
    await aqlanPage.getByPlaceholder("dr.ahmed").fill("qa.doctor.creation");
    await aqlanPage.getByPlaceholder("••••••••").fill("Synthetic.Doctor.Creation.251225!");
    const [doctorCreate] = await Promise.all([
      aqlanPage.waitForResponse(r => new URL(r.url()).pathname === "/api/users" && r.request().method() === "POST"),
      aqlanPage.getByRole("button", { name: "حفظ وإنشاء الحساب", exact: true }).click(),
    ]);
    assert(doctorCreate.status() === 201, "Verified owner can create a doctor using the actual default form");
    await aqlanPage.getByText("@qa.doctor.creation", { exact: true }).waitFor();
    if (process.env.MINI_CLASSIC_PERMISSIONS_WORKSPACE_ONLY === "1") {
      const modules = ["patients", "appointments", "visits", "clinical", "lab", "finance", "reports", "inventory", "hr", "settings"];
      const panel = aqlanPage.locator("#staff-permissions");
      const browserErrors = [];
      aqlanPage.on("pageerror", error => browserErrors.push(error.message));
      const deskSelector = () => aqlanPage.locator("div.rounded-2xl", { hasText: "@desk.staff" }).first().getByRole("button", { name: "الأذونات التفصيلية", exact: true });
      for (const width of [1280, 390]) {
        await aqlanPage.setViewportSize({ width, height: 900 });
        await aqlanPage.goto(`${baseUrl}/settings/users`);
        await aqlanPage.getByRole("button", { name: "لوحة صلاحيات الوحدات" }).waitFor();
        await deskSelector().click();
        await panel.getByRole("heading", { name: "موظف الاستقبال", exact: true }).waitFor();
        const grants = panel.locator("#staff-permissions-panel details[data-permission-module]");
        await grants.last().waitFor();
        assert(JSON.stringify(await grants.evaluateAll(elements => elements.map(element => element.getAttribute("data-permission-module")))) === JSON.stringify(modules), "All ten Classic modules rendered in order");
        // Exercise an independent permission: revoking inventory visibility would
        // correctly block saving while inventory-dependent defaults remain on.
        const focus = panel.locator("#reception-perm-canEditPatientName");
        await focus.waitFor();
        assert(await aqlanPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "No horizontal page overflow");
        assert(!(await aqlanPage.getByRole("heading", { name: "إدارة حسابات المستخدمين والأطباء" }).isVisible()), "No duplicate account list in permission workspace");
        if (width === 390) assert(await panel.getByRole("combobox", { name: "اختيار الموظف" }).isVisible(), "Compact mobile employee selector");
        else assert(await panel.getByRole("searchbox", { name: "اختر الموظف" }).isVisible(), "Searchable desktop employee selector");
        const initial = await focus.isChecked();
        await focus.setChecked(!initial);
        assert(!(await panel.getByRole("button", { name: "قائمة الحسابات", exact: true }).isEnabled()), "Draft protects workspace navigation");
        await panel.getByRole("button", { name: "تجاهل التعديلات", exact: true }).click();
        assert(await focus.isChecked() === initial, "Discard restores original setting");
        if (width === 390) {
          await focus.setChecked(!initial);
          await panel.getByLabel("سبب التغيير", { exact: true }).fill("تحقق اصطناعي من لوحة الصلاحيات");
          const saveButton = panel.getByRole("button", { name: "حفظ الأذونات", exact: true });
          assert(await saveButton.isEnabled(), "Independent name permission can be saved");
          const [saved] = await Promise.all([
            aqlanPage.waitForResponse(res => new URL(res.url()).pathname === "/api/staff-access/3" && res.request().method() === "PATCH"),
            saveButton.click(),
          ]);
          assert(saved.status() === 200, "Owner saves through the unchanged central writer");
          await panel.getByRole("tab", { name: "سجل التغييرات" }).click();
          await panel.getByRole("button", { name: "تحميل سجل أذونات الاستقبال" }).click();
          await panel.getByText("سبب التغيير: تحقق اصطناعي من لوحة الصلاحيات").waitFor();
          await aqlanPage.goto(`${baseUrl}/settings/users`);
          await aqlanPage.getByRole("button", { name: "لوحة صلاحيات الوحدات" }).waitFor();
          await deskSelector().click();
          await focus.waitFor();
          assert(await focus.isChecked() === !initial, "Saved choice survives reload");
        }
      }
      for (const role of ["doctor", "assistant"]) {
        const added = await api(aqlanCookie, "/api/users", "POST", {
          username: `workspace.${role}`, password: "Synthetic.Workspace.159!", displayName: `موظف اختبار ${role}`, role,
        });
        assert(added.status === 201, `Synthetic ${role} account created`);
      }
      await aqlanPage.setViewportSize({ width: 1280, height: 900 });
      for (const username of ["workspace.doctor", "workspace.assistant", "b2.cashier.target", "b2.accountant.target", "other.admin"]) {
        await aqlanPage.goto(`${baseUrl}/settings/users`);
        await aqlanPage.getByRole("button", { name: "لوحة صلاحيات الوحدات" }).waitFor();
        const card = aqlanPage.locator("div.rounded-2xl", { hasText: `@${username}` }).first();
        await card.getByRole("button", { name: "الأذونات التفصيلية", exact: true }).click();
        const permissions = panel.locator("#staff-permissions-panel details[data-permission-module]");
        await permissions.last().waitFor();
        assert(await permissions.count() === 10, `All modules rendered on direct entry for ${username}`);
        const ortho = panel.locator("#staff-ortho-permissions");
        await ortho.getByText("صلاحيات وحدة تقويم الأسنان", { exact: true }).waitFor();
        if (username === "workspace.doctor") {
          const print = ortho.getByRole("checkbox", { name: "منع طباعة العرض من التقارير (PDF)", exact: true });
          const pptx = ortho.getByRole("checkbox", { name: /منع تصدير العرض/ });
          await pptx.waitFor();
          const daily = ortho.getByRole("checkbox", { name: /منع توثيق شدّة يومية جديدة/ });
          const lifecycle = ortho.getByRole("checkbox", { name: /منع تغيير مرحلة الحالة/ });
          assert(await daily.isVisible() && await lifecycle.isVisible(), "Two independent Ortho controls render");
          assert(!(await daily.isChecked()) && !(await lifecycle.isChecked()), "Neither new restriction changes baseline");
          assert(await ortho.getByRole("checkbox").count() === 10, "All ten scoped doctor restrictions are visible");
          assert(!(await print.isChecked()) && !(await pptx.isChecked()), "No restrictions assigned automatically");
          await pptx.check();
          assert(!(await print.isChecked()), "PPTX and PDF are independent controls");
          await ortho.getByRole("button", { name: "تجاهل مسودة التقويم" }).click();
          assert(!(await pptx.isChecked()), "Discard does not apply the restriction");
          await pptx.check();
          await ortho.getByRole("button", { name: "حفظ قيود التقويم", exact: true }).click();
          await ortho.getByText("حُفظت قيود مساحة التقويم.", { exact: true }).waitFor();
          await aqlanPage.reload();
          const doctorCard = aqlanPage.locator("div.rounded-2xl", { hasText: "@workspace.doctor" }).first();
          await doctorCard.getByRole("button", { name: "الأذونات التفصيلية", exact: true }).click();
          await pptx.waitFor();
          assert(await pptx.isChecked() && !(await print.isChecked()), "PPTX-only restriction persisted without changing PDF");

        } else {
          assert(await ortho.getByRole("checkbox").count() === 0, "Non-doctor editor never offers doctor grants");
        }
      }
      // The previous loop leaves the synthetic, non-owner admin selected.
      const history = panel.locator("#staff-history-panel");
      await panel.getByRole("tab", { name: "سجل التغييرات" }).click();
      await history.getByRole("button", { name: "تحميل سجل صلاحيات الدور" }).click();
      await history.getByText("لا توجد تغييرات صلاحيات تفصيلية مسجّلة لهذا الموظف بعد.").waitFor();
      await panel.getByRole("tab", { name: "الصلاحيات", exact: true }).click();
      const auditToggle = panel.getByRole("checkbox", { name: "عرض سجل التدقيق والرقابة", exact: true });
      assert(await auditToggle.isChecked(), "Synthetic admin starts with inherited audit read");
      await auditToggle.uncheck();
      const auditReason = "اختبار ظهور سجل المدير فور الحفظ";
      await panel.getByLabel("سبب تغيير صلاحيات مدير", { exact: true }).fill(auditReason);
      const [savedRole] = await Promise.all([
        aqlanPage.waitForResponse(res => new URL(res.url()).pathname === "/api/staff-access/1/role-grants" && res.request().method() === "PATCH"),
        panel.getByRole("button", { name: "حفظ صلاحيات مدير", exact: true }).click(),
      ]);
      assert(savedRole.status() === 200, "Role permission saved with reason");
      await panel.getByRole("tab", { name: "سجل التغييرات" }).click();
      await history.getByText(`سبب التغيير: ${auditReason}`, { exact: true }).waitFor();
      console.log("✓ Previously loaded non-owner admin history refreshes after the owner's saved role change");
      await otherPage.goto(`${baseUrl}/settings/staff-access`);
      await otherPage.getByRole("heading", { name: "الطاقم والصلاحيات" }).waitFor();
      assert(await otherPage.locator("#staff-permissions").count() === 0, "Non-owner admin cannot see central editor");
      assert(browserErrors.length === 0, "No browser errors");
      console.log("✓ Classic permissions workspace: owner desktop and mobile, ten modules, drafts, save, history, reload and non-owner isolation");
      return;
    }
    const aqlanUserCard = aqlanPage.locator("div.rounded-2xl", { hasText: "@dr.aqlan" }).first();
    await aqlanUserCard.waitFor({ state: "visible" });
    await aqlanUserCard.getByRole("button", { name: /^تعديل/ }).click();
    const doctorLinkSelect = aqlanPage.locator('select[aria-label="ربط الطبيب"]');
    await doctorLinkSelect.waitFor({ state: "visible" });
    const [linkPatchRes] = await Promise.all([
      aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/users/2" && r.request().method() === "PATCH"),
      doctorLinkSelect.selectOption(String(seeded.doctorAId)),
    ]);
    assert(linkPatchRes.status() === 200, "Linking owner to active doctor returned 200");

    // In SAME open session (no re-login or full page reload), sidebar shows «عملي السريري» immediately!
    const myWorkNavLink = aqlanPage.locator('aside a[href="/my-work"]');
    await myWorkNavLink.waitFor({ state: "visible", timeout: 10000 });
    await aqlanPage.getByRole("button", { name: "إغلاق" }).click();
    await myWorkNavLink.click();
    await aqlanPage.waitForFunction(
      () => document.body.innerText.includes("مريض د. عقلان الحصري"),
      undefined,
      { timeout: 15000 },
    );
    const linkedMyWorkText = await aqlanPage.locator("body").innerText();
    assert(linkedMyWorkText.includes("مريض د. عقلان الحصري"), "Owner's own doctor appointment visible in عملي السريري");
    assert(!linkedMyWorkText.includes("مريض طبيب آخر"), "Other doctor's appointment MUST NOT appear");
    assert(!linkedMyWorkText.includes("مريض غير معين"), "Unassigned appointment MUST NOT appear");
    if (shotDir) {
      await aqlanPage.screenshot({ path: path.join(shotDir, "owner_clinician_linked_my_work.png"), fullPage: true });
    }

    const aqlanMeLinked = (await api(aqlanCookie, "/api/auth/me")).json;
    assert(aqlanMeLinked.isOwner === true, "Dr. Aqlan isOwner === true");
    assert(aqlanMeLinked.clinicalCapability === true, "Dr. Aqlan clinicalCapability === true on same login");
    assert(Number(aqlanMeLinked.doctorPartyId) === seeded.doctorAId, "Dr. Aqlan doctorPartyId populated on same login");
    assert((await api(aqlanCookie, "/api/appointments/mine")).status === 200, "Personal doctor schedule 200 on same login without second account");

    // Reject incomplete linking without removing the current doctor.
    assert((await api(aqlanCookie, "/api/users/2", "PATCH", { action: "link_doctor" })).status === 400,
      "Missing doctor identifier cannot unlink the Owner");
    assert((await api(aqlanCookie, "/api/users/2", "PATCH", { action: "link_doctor", partyId: String(seeded.doctorAId) })).status === 400,
      "A nonnumeric doctor identifier cannot unlink or relink the Owner");
    assert((await api(aqlanCookie, "/api/auth/me")).json.doctorPartyId === seeded.doctorAId,
      "Rejected input preserved the active doctor link");

    // Sign in with the same account after it has a doctor, so the login
    // cookie contains the previous doctor link. Unlink within THIS session.
    await aqlanCtx.clearCookies();
    aqlanCookie = await loginViaUi(aqlanCtx, aqlanPage, "dr.aqlan", "DrAqlan#Pass1234");
    const linkedLogin = await api(aqlanCookie, "/api/auth/me");
    assert(linkedLogin.status === 200 && linkedLogin.json.doctorPartyId === seeded.doctorAId,
      "The same account signs in already linked before the unlink test");
    // Now unlink in SAME session -> sidebar hides link immediately, clinical view disappears, Owner remains protected!
    await aqlanPage.goto(`${baseUrl}/settings/users`);
    await aqlanPage.locator("div.rounded-2xl", { hasText: "@dr.aqlan" }).first().getByRole("button", { name: /^تعديل/ }).click();
    const doctorUnlinkSelect = aqlanPage.locator('select[aria-label="ربط الطبيب"]');
    await doctorUnlinkSelect.waitFor({ state: "visible" });
    const [unlinkPatchRes] = await Promise.all([
      aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/users/2" && r.request().method() === "PATCH"),
      doctorUnlinkSelect.selectOption(""),
    ]);
    assert(unlinkPatchRes.status() === 200, "Unlinking owner doctor returned 200");
    await aqlanPage.waitForFunction(
      () => document.querySelectorAll('a[href="/my-work"]').length === 0,
      undefined,
      { timeout: 15000 },
    );
    await aqlanPage.getByRole("button", { name: "إغلاق" }).click();
    assert((await api(aqlanCookie, "/api/appointments/mine")).status === 403, "Personal doctor schedule returns 403 immediately after unlink");
    const currentUnlinked = await api(aqlanCookie, "/api/auth/me");
    assert(currentUnlinked.json.doctorPartyId === null && currentUnlinked.json.isOwner === true,
      "The stale linked cookie cannot restore doctor access or lose owner protection");
    await aqlanPage.goto(`${baseUrl}/my-work`);
    await aqlanPage.getByTestId("my-work-unlinked-notice").waitFor({ state: "visible" });
    const unlinkedMyWorkText = await aqlanPage.locator("body").innerText();
    assert(!unlinkedMyWorkText.includes("مريض د. عقلان الحصري"), "Owner clinical schedule hidden after unlink");
    if (shotDir) {
      await aqlanPage.screenshot({ path: path.join(shotDir, "owner_clinician_unlinked_my_work.png"), fullPage: true });
    }
    assert((await api(otherCookie, "/api/users/2", "PATCH", { isActive: false })).status === 403, "Other admin still blocked from disabling unlinked owner");

    // Re-link so Step 4 validates protected unlink denial and Step 10 validates fail-closed link mutation
    await aqlanPage.goto(`${baseUrl}/settings/users`);
    await aqlanPage.locator("div.rounded-2xl", { hasText: "@dr.aqlan" }).first().getByRole("button", { name: /^تعديل/ }).click();
    const doctorRelinkSelect = aqlanPage.locator('select[aria-label="ربط الطبيب"]');
    await doctorRelinkSelect.waitFor({ state: "visible" });
    await Promise.all([
      aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/users/2" && r.request().method() === "PATCH"),
      doctorRelinkSelect.selectOption(String(seeded.doctorAId)),
    ]);
    await aqlanPage.getByRole("button", { name: "إغلاق" }).click().catch(() => {});
    console.log("✓ 3/10 Bound Owner linked/unlinked to «د. عقلان الكامل» in SAME session with strict عملي السريري isolation & post-unlink protection");

    // Step 4: Other admin blocked from touching bound Owner or granting mistaken-invoice cancellation
    await otherPage.goto(`${baseUrl}/settings/users`);
    await otherPage.getByTestId("protected-owner-badge-2").waitFor({ state: "visible" });
    assert((await otherPage.getByTestId("protected-owner-badge-2").textContent()).includes("حساب المالك محمي"), "Protected owner badge visible to other admin");

    assert((await api(otherCookie, "/api/users/2", "PATCH", { isActive: false })).status === 403, "Other admin cannot disable owner");
    assert((await api(otherCookie, "/api/users/2", "PATCH", { role: "reception" })).status === 403, "Other admin cannot demote owner");
    assert((await api(otherCookie, "/api/users/2", "PATCH", { password: "HijackPassword#99" })).status === 403, "Other admin cannot reset owner password");
    assert((await api(otherCookie, "/api/users/2", "PATCH", { action: "link_doctor", partyId: null })).status === 403, "Other admin cannot unlink owner doctor party");
    assert((await api(otherCookie, "/api/users/3", "PATCH", { permissions: { canCancelMistakenInvoices: true } })).status === 403, "Other admin cannot grant canCancelMistakenInvoices");
    console.log("✓ 4/10 Other admin blocked in UI & API (403 + audited) from disabling Owner, altering link/permissions, or granting cancellation");

    // Step 5: Receptionist privacy boundaries & pre-grant refusal in her open browser session
    await deskPage.goto(`${baseUrl}/patients/${seeded.patientId}`);
    await deskPage.getByTestId("patient-workspace").waitFor({ state: "visible" });
    await deskPage.waitForFunction(
      () => document.body.innerText.includes("90,000") || document.body.innerText.includes("٩٠٬٠٠٠"),
      { timeout: 10000 },
    );
    const deskBodyBefore = await deskPage.locator("body").innerText();
    assert(!deskBodyBefore.includes("تشخيص سريري سري للطبيب فقط"), "Clinical notes hidden from reception");
    assert((await deskPage.locator('[data-testid^="cancel-mistaken-invoice-"]').count()) === 0, "No cancel button before owner grant");

    assert((await api(deskCookie, `/api/patients/${seeded.patientId}/ledger?view=account`)).status === 200, "Reception reads authorized patient ledger");
    assert((await api(deskCookie, "/api/reports?report=daily")).status === 403, "Reception denied /api/reports");
    assert((await api(deskCookie, "/api/reports/daily-clinic")).status === 403, "Reception denied /api/reports/daily-clinic");
    assert((await api(deskCookie, "/api/finance/report")).status === 403, "Reception denied /api/finance/report");
    assert((await api(deskCookie, "/api/accounting")).status === 403, "Reception denied /api/accounting");
    assert((await api(deskCookie, `/api/patients/${seeded.patientId}`)).status === 403, "Reception denied full clinical patient file");
    assert((await api(deskCookie, `/api/patients/${seeded.patientId}/prescriptions`)).status === 403, "Reception denied clinical prescriptions");
    assert((await api(deskCookie, `/api/invoices/${seeded.invMistaken1}`, "PATCH", { status: "cancelled", reason: "محاولة قبل المنح", confirmed: true })).status === 403, "Reception denied cancellation before grant");
    console.log("✓ 5/10 Reception sees patient balance (90,000 YER) while blocked (403) from clinic totals, clinical data, and ungranted cancellation");

    // Focused central-panel acceptance: no payment is created. Empty input
    // crosses the collection admission only while that employee has the grant.
    const oldDesk = (await api(aqlanCookie, "/api/users")).json.find((user) => user.id === 3);
    assert(typeof oldDesk?.receptionPermissionRevision === "string", "Legacy editor exposes current revision");
    assert((await api(deskCookie, "/api/payments", "POST", {})).status === 400, "Same-session baseline crosses collection admission");
    await aqlanPage.goto(`${baseUrl}/settings/staff-access`);
    await aqlanPage.getByLabel("اختر الموظف").fill("desk.staff");
    await aqlanPage.getByRole("button", { name: /desk|موظف الاستقبال/ }).first().click();
    const deskCollect = aqlanPage.getByRole("checkbox", { name: "تحصيل مدفوعات المرضى" });
    await deskCollect.waitFor({ state: "visible" });
    assert(await deskCollect.isChecked(), "Central editor shows current collection grant");
    // The owner-only backup grant is a separate control, not one of the ten
    // ordinary permission groups or the shared permission change reason.
    const backupGrant = aqlanPage.locator("details[data-backup-download-permission]");
    await backupGrant.getByText("غير ممنوحة", { exact: true }).waitFor();
    assert(await backupGrant.count() === 1, "Exactly one independent full-backup download control");
    assert(await backupGrant.getByLabel("سبب تغيير صلاحية التنزيل", { exact: true }).count() === 1, "Backup has its own audit reason");
    assert(await backupGrant.getByRole("button", { name: "منح صلاحية التنزيل", exact: true }).isDisabled(), "No grant without an explicit audit reason");
    const saveCentral = async (checked) => {
      await deskCollect.setChecked(checked);
      await aqlanPage.getByLabel("سبب التغيير").fill("تحقق اصطناعي من فصل الأذونات");
      const [res] = await Promise.all([
        aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/staff-access/3" && r.request().method() === "PATCH"),
        aqlanPage.getByRole("button", { name: "حفظ الأذونات" }).click(),
      ]);
      assert(res.status() === 200, "Central editor committed audited permission update");
    };
    await saveCentral(false);
    assert((await api(deskCookie, "/api/payments", "POST", {})).status === 403, "Same open session denied after collection withdrawal");
    assert(await aqlanPage.getByRole("checkbox", { name: "طباعة سندات القبض التي أصدرها الموظف" }).isChecked(), "Receipt printing remains unchanged");
    assert((await api(aqlanCookie, "/api/users/3", "PATCH", {
      receptionPermissionRevision: oldDesk.receptionPermissionRevision,
      permissions: oldDesk.permissions,
    })).status === 409, "Stale legacy editor cannot reverse newer withdrawal");
    await saveCentral(true);
    assert((await api(deskCookie, "/api/payments", "POST", {})).status === 400, "Same session regains collection admission");
    const openReceptionHistory = async () => {
      await aqlanPage.getByRole("tab", { name: "سجل التغييرات", exact: true }).click();
      await aqlanPage.getByRole("button", { name: "تحميل سجل أذونات الاستقبال", exact: true }).click();
    };
    await openReceptionHistory();
    const centralAudit = aqlanPage.getByRole("list", { name: "سجل أذونات الاستقبال", exact: true });
    await centralAudit.getByText("سحب: تحصيل مدفوعات المرضى", { exact: true }).waitFor({ state: "visible" });
    await centralAudit.getByText("منح: تحصيل مدفوعات المرضى", { exact: true }).waitFor({ state: "visible" });
    const targetReason = "تحقق اصطناعي من فصل الأذونات";
    assert(await centralAudit.getByText(`سبب التغيير: ${targetReason}`, { exact: true }).count() === 2,
      "Verified owner sees the exact recorded reason for both changes");
    const deskAudit = await api(deskCookie, "/api/staff-access/3?view=audit");
    assert(deskAudit.status === 403 && !JSON.stringify(deskAudit.json).includes(targetReason), "Reception cannot read central change history or reasons");
    console.log("✓ Central reception grant: preview, audited save, same-session revoke, stale editor refused, restore and scoped history");

    // Step 6: Owner grants «إلغاء فاتورة صادرة بالخطأ» to desk.staff from /settings/users UI
    await aqlanPage.goto(`${baseUrl}/settings/users`);
    const deskCard = aqlanPage.locator("div.rounded-2xl", { hasText: "@desk.staff" }).first();
    await deskCard.waitFor({ state: "visible" });
    await deskCard.getByRole("button", { name: "تعديل الملف", exact: true }).click();
    await aqlanPage.getByRole("button", { name: /الصلاحيات والخصوصية/ }).click();
    const permCheckbox = aqlanPage.getByTestId("perm-cancel-mistaken-invoices");
    await permCheckbox.waitFor({ state: "visible" });
    assert(!(await permCheckbox.isChecked()), "canCancelMistakenInvoices initially unchecked");
    await permCheckbox.check();
    const [grantRes] = await Promise.all([
      aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/users/3" && r.request().method() === "PATCH"),
      aqlanPage.getByRole("button", { name: "حفظ التغييرات والصلاحيات" }).click(),
    ]);
    assert(grantRes.status() === 200, "Owner grant PATCH /api/users/3 returned 200");
    console.log("✓ 6/10 Bound Owner granted «إلغاء فاتورة صادرة بالخطأ» to desk.staff from /settings/users");

    // Step 7: SAME open Receptionist session (no re-login!) — verify protected invoices are refused with ZERO balance change
    await deskPage.reload();
    await deskPage.getByTestId("patient-workspace").waitFor({ state: "visible" });
    await deskPage.getByTestId("patient-tab-account").click();
    const invoicesSummary = deskPage.locator("summary", { hasText: "الفواتير" });
    await invoicesSummary.waitFor({ state: "visible" });
    await invoicesSummary.click();

    for (const protId of [seeded.invPaid, seeded.invPlan, seeded.invLocked]) {
      const btn = deskPage.getByTestId(`cancel-mistaken-invoice-${protId}`);
      await btn.waitFor({ state: "visible" });
      await btn.click();
      // Modal shows refusal guidance and does NOT render confirm button
      await deskPage.getByRole("button", { name: "إغلاق" }).waitFor({ state: "visible" });
      assert(
        (await deskPage.getByRole("button", { name: "تأكيد إلغاء الفاتورة" }).count()) === 0,
        `Confirm button hidden for protected invoice #${protId}`,
      );
      await deskPage.getByRole("button", { name: "إغلاق" }).click();

      const directAttempt = await api(deskCookie, `/api/invoices/${protId}`, "PATCH", {
        status: "cancelled",
        reason: "محاولة إلغاء فاتورة محمية عبر الطلب المباشر",
        confirmed: true,
      });
      assert(directAttempt.status === 409, `Direct PATCH returned 409 for protected invoice #${protId}`);
    }

    const ledgerAfterRefusals = (await api(deskCookie, `/api/patients/${seeded.patientId}/ledger?view=account`)).json;
    const dueAfterRefusals = ledgerAfterRefusals.balances.YER.dueMinor;
    assert(dueAfterRefusals === 90000, `Patient balance unchanged at 90,000 YER after protected refusals (got ${dueAfterRefusals})`);
    console.log("✓ 7/10 Protected invoices (paid, plan/installment, locked period) refused in UI & API (409) with ZERO balance change");

    // Step 8: SAME open Receptionist session — cancel mistaken open invoice #1 with mandatory reason
    await deskPage.getByTestId(`cancel-mistaken-invoice-${seeded.invMistaken1}`).click();
    const confirmBtn = deskPage.getByRole("button", { name: "تأكيد إلغاء الفاتورة" });
    await confirmBtn.waitFor({ state: "visible" });
    assert(await confirmBtn.isDisabled(), "Confirm button disabled before entering mandatory reason");

    const reasonBox = deskPage.getByLabel("سبب الإلغاء");
    await reasonBox.fill("خط");
    assert(await confirmBtn.isDisabled(), "Confirm button disabled when reason < 3 chars");

    await reasonBox.fill("صدرت الفاتورة بالخطأ قبل أي سداد أو ارتباط");
    assert(!(await confirmBtn.isDisabled()), "Confirm button enabled with valid reason");

    const [cancelHttpRes] = await Promise.all([
      deskPage.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/invoices/${seeded.invMistaken1}` && r.request().method() === "PATCH",
      ),
      confirmBtn.click(),
    ]);
    assert(cancelHttpRes.status() === 200, "Mistaken open invoice cancelled HTTP 200");
    await deskPage.waitForFunction(
      () =>
        document.body.innerText.includes("65,000") ||
        document.body.innerText.includes("٦٥٬٠٠٠") ||
        document.body.innerText.includes("تم إلغاء الفاتورة B2-E2E-OPEN-1"),
      { timeout: 10000 },
    );
    const closeBtnAfterCancel = deskPage.getByRole("button", { name: "إغلاق" });
    if ((await closeBtnAfterCancel.count()) > 0) {
      await closeBtnAfterCancel.click({ timeout: 2000 }).catch(() => {});
    }

    const ledgerAfterCancel = (await api(deskCookie, `/api/patients/${seeded.patientId}/ledger?view=account`)).json;
    const dueAfterCancel = ledgerAfterCancel.balances.YER.dueMinor;
    assert(dueAfterCancel === 65000, `Patient balance reduced from 90,000 to 65,000 YER (got ${dueAfterCancel})`);

    // Verify DB preservation (zero deleted invoices/receipts + atomic audit_log entry)
    const appClient = new Client({ connectionString: appBridge.url, ssl: false });
    await appClient.connect();
    try {
      const { rows: [dbCheck] } = await appClient.query(
        `SELECT
           (SELECT status FROM invoices WHERE id = $1) AS cancelled_status,
           (SELECT COUNT(*)::int FROM invoices WHERE patient_id = $2) AS total_invoices,
           (SELECT COUNT(*)::int FROM payments WHERE patient_id = $2) AS total_payments,
           (SELECT COUNT(*)::int FROM audit_log WHERE action = 'invoice.cancel' AND entity_id = $3) AS cancel_audits`,
        [seeded.invMistaken1, seeded.patientId, String(seeded.invMistaken1)],
      );
      assert(dbCheck.cancelled_status === "cancelled", "Original invoice marked cancelled");
      assert(dbCheck.total_invoices === 5, "All 5 invoices preserved in DB (none deleted)");
      assert(dbCheck.total_payments === 1, "Receipt preserved in DB (none deleted)");
      assert(dbCheck.cancel_audits === 1, "Atomic invoice.cancel audit row recorded");
    } finally {
      await appClient.end();
    }
    console.log("✓ 8/10 Mistaken open invoice cancelled in SAME Receptionist session; due 90,000 -> 65,000 YER; records preserved + audited");

    // Step 9: Owner revokes «إلغاء فاتورة صادرة بالخطأ» -> immediate refusal in SAME open Receptionist session!
    await deskCard.getByRole("button", { name: "تعديل الملف", exact: true }).click();
    await aqlanPage.getByRole("button", { name: /الصلاحيات والخصوصية/ }).click();
    const revokeCheckbox = aqlanPage.getByTestId("perm-cancel-mistaken-invoices");
    await revokeCheckbox.waitFor({ state: "visible" });
    assert(await revokeCheckbox.isChecked(), "Checkbox is checked before revoke");
    await revokeCheckbox.uncheck();
    const [revokeRes] = await Promise.all([
      aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/users/3" && r.request().method() === "PATCH"),
      aqlanPage.getByRole("button", { name: "حفظ التغييرات والصلاحيات" }).click(),
    ]);
    assert(revokeRes.status() === 200, "Owner revoke PATCH /api/users/3 returned 200");

    // Without even reloading deskPage first, click the still-rendered button for invMistaken2 -> server immediately refuses 403 and UI hides buttons!
    const btnMistaken2 = deskPage.getByTestId(`cancel-mistaken-invoice-${seeded.invMistaken2}`);
    if (!(await btnMistaken2.isVisible())) {
      await deskPage.locator("summary", { hasText: "الفواتير" }).click();
    }
    await btnMistaken2.click();
    await deskPage.waitForFunction(
      () => document.body.innerText.includes("لا تملك إذن إلغاء الفواتير الصادرة بالخطأ") || document.querySelectorAll('[data-testid^="cancel-mistaken-invoice-"]').length === 0,
      { timeout: 10000 },
    );
    assert(
      (await api(deskCookie, `/api/invoices/${seeded.invMistaken2}`, "PATCH", { status: "cancelled", reason: "محاولة بعد السحب", confirmed: true })).status === 403,
      "Immediate 403 in same open session after revoke",
    );
    const ledgerAfterRevoke = (await api(deskCookie, `/api/patients/${seeded.patientId}/ledger?view=account`)).json;
    assert(ledgerAfterRevoke.balances.YER.dueMinor === 65000, "Balance remains 65,000 YER after revoked attempt");
    console.log("✓ 9/10 Revoking permission took effect immediately in Receptionist's SAME open browser session (403)");

    // Genuine owner proof is already active. Empty collection input tests admission
    // without creating a payment; the report uses only the funded synthetic date.
    const checkCollection = (cookie) => api(cookie, "/api/payments", "POST", {});
    const checkReport = (cookie) => api(cookie, "/api/finance/report?from=2026-06-18&to=2026-06-18");
    const financeScenarios = [
      { role: "cashier", name: "كاشير التحقق المستهدف", key: "collectPayments",
        label: "تحصيل المدفوعات", absent: "عرض التقارير المالية", check: checkCollection, admitted: 400, outsideRole: checkReport },
      { role: "accountant", name: "محاسب التحقق المستهدف", key: "viewReports",
        label: "عرض التقارير المالية", absent: "تحصيل المدفوعات", check: checkReport, admitted: 200, outsideRole: checkCollection },
    ];
    await aqlanPage.goto(`${baseUrl}/settings/staff-access`);
    const financeSearch = aqlanPage.getByLabel("اختر الموظف");
    const editor = aqlanPage.getByRole("region", { name: "الأذونات المالية للموظف" });
    const expectedFinanceAudits = [];
    for (const { role, name, key, label, absent, check, admitted, outsideRole } of financeScenarios) {
      const target = `b2.${role}.target`;
      const peer = `b2.${role}.peer`;
      const targetId = seeded.financeStaffIds[target];
      const peerId = seeded.financeStaffIds[peer];
      assert(targetId > 3 && peerId > 3 && targetId !== peerId, `${role}: separate synthetic fixtures`);
      const financeRoute = `/api/staff-access/${targetId}/finance`;
      const peerRoute = `/api/staff-access/${peerId}/finance`;
      const targetCtx = await browser.newContext({ locale: "ar-YE" });
      const peerCtx = await browser.newContext({ locale: "ar-YE" });
      try {
        const signInFinance = async (ctx, username) => {
          const page = await ctx.newPage();
          try {
            return await loginViaUi(ctx, page, username, financePassword);
          } finally {
            // The API checks below use the real browser login's signed cookie.
            // Stop dashboard background fetches before inspecting database state.
            await page.close();
          }
        };
        const initialCookie = await signInFinance(targetCtx, target);
        const peerCookie = await signInFinance(peerCtx, peer);
        const assertStatus = async (response, status, message) => {
          const result = await response;
          assert(result.status === status, `${role}: ${message} (got ${result.status}, expected ${status})`);
          return result;
        };
        const assertAdmitted = async (cookie, message) => {
          const { json } = await assertStatus(check(cookie), admitted, message);
          if (role === "cashier") {
            assert(json.message === "اختر المريض أولًا.", "Collection passed admission and stopped at patient input validation");
          } else {
            assert(json.income?.byCurrency?.YER === 30000, "Financial report reads exactly the seeded payment");
          }
        };
        await assertAdmitted(initialCookie, "target has unmodified role default");
        await assertAdmitted(peerCookie, "peer has unmodified role default");
        await assertStatus(outsideRole(initialCookie), 403, "other finance role operation stays closed");
        await assertStatus(api(otherCookie, financeRoute), 403, "ordinary admin cannot load central finance data");
        const peerBefore = (await assertStatus(api(aqlanCookie, peerRoute), 200, "owner can read peer's baseline")).json.staff;
        assert(peerBefore.id === peerId && peerBefore.grants[key] === true, `${role}: correct peer's default`);

        await financeSearch.fill(target);
        const [viewResponse] = await Promise.all([
          aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === financeRoute && r.request().method() === "GET"),
          aqlanPage.getByRole("button", { name: new RegExp(name) }).click(),
        ]);
        assert(viewResponse.status() === 200, `${role}: selected target loaded in central editor`);
        const initial = (await viewResponse.json()).staff;
        assert(initial.id === targetId && initial.role === role && initial.grants[key] === true, `${role}: exact target and safe default`);
        const checkbox = editor.getByRole("checkbox", { name: label, exact: true });
        await checkbox.waitFor({ state: "visible" });
        assert(await checkbox.isChecked(), `${role}: current effective grant visible`);
        assert((await editor.getByRole("checkbox", { name: absent, exact: true }).count()) === 0, `${role}: controls stay within role ceiling`);

        const saveFinance = async (enabled, previous) => {
          await checkbox.setChecked(enabled);
          const reason = enabled ? "إرجاع إذن الاختبار الاصطناعي" : "سحب مؤقت في الاختبار الاصطناعي";
          await editor.getByLabel("سبب التغيير", { exact: true }).fill(reason);
          const [res] = await Promise.all([
            aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === financeRoute && r.request().method() === "PATCH"),
            editor.getByRole("button", { name: "حفظ الأذونات المالية", exact: true }).click(),
          ]);
          assert(res.status() === 200, `${role}: editor saved ${enabled ? "grant" : "revoke"} (HTTP ${res.status()})`);
          const request = res.request().postDataJSON();
          assert(request.revision === previous.revision && request.reason === reason &&
            Object.keys(request.grants).length === 1 && request.grants[key] === enabled,
          `${role}: browser submits only the changed grant, current revision and reason`);
          const staff = (await res.json()).staff;
          assert(staff.id === targetId && staff.role === role && staff.revision !== previous.revision &&
            staff.grants[key] === enabled &&
            Object.entries(previous.grants).every(([name, value]) => name === key || staff.grants[name] === value),
          `${role}: exact employee and unchanged sibling grants in saved response`);
          await editor.getByText("حُفظت الأذونات المالية.", { exact: true }).waitFor({ state: "visible" });
          expectedFinanceAudits.push({ targetId, role, key, enabled, reason });
          return staff;
        };
        const reloginTarget = async () => {
          await targetCtx.clearCookies();
          const cookie = await signInFinance(targetCtx, target);
          const me = await assertStatus(api(cookie, "/api/auth/me"), 200, "fresh signed session is valid");
          assert(me.json.id === targetId && me.json.role === role, `${role}: valid fresh login for same target`);
          return cookie;
        };
        const revoked = await saveFinance(false, initial);
        await assertStatus(api(initialCookie, "/api/auth/me"), 401, "previous permission version no longer matches");
        const revokedCookie = await reloginTarget();
        const blocked = await assertStatus(check(revokedCookie), 403, "fresh target login has the selected permission revoked");
        assert(!Object.hasOwn(blocked.json, "income"), "Denied response does not disclose synthetic report totals");
        await assertAdmitted(peerCookie, "same peer session still admitted while target is revoked");

        await saveFinance(true, revoked);
        await assertStatus(api(revokedCookie, "/api/auth/me"), 401, "prior revoked permission version no longer matches");
        const grantedCookie = await reloginTarget();
        await assertAdmitted(grantedCookie, "fresh target login regained the selected operation");
        await assertStatus(outsideRole(grantedCookie), 403, "grant does not open other finance role operation");
        await assertAdmitted(peerCookie, "same peer session unchanged after grant");
        const peerAfter = (await assertStatus(api(aqlanCookie, peerRoute), 200, "owner can still read peer")).json.staff;
        assert(peerAfter.revision === peerBefore.revision, `${role}: peer persisted permission row unchanged`);
      } finally {
        await targetCtx.close();
        await peerCtx.close();
      }
    }

    const financeAuditClient = new Client({ connectionString: appBridge.url, ssl: false });
    await financeAuditClient.connect();
    try {
      const { rows } = await financeAuditClient.query(
        // The earlier legacy receptionist workflow uses this action label as
        // well. Include all four finance fixtures (even the untouched peers).
        `SELECT entity, entity_id, actor, actor_role, details FROM audit_log
           WHERE action = $1 AND entity_id = ANY($2::text[]) ORDER BY id`,
        ["user.finance-permissions.update", Object.values(seeded.financeStaffIds).map(String)],
      );
      assert(rows.length === 4 && rows.length === expectedFinanceAudits.length,
        `Only four central finance changes were audited across targets and peers (got ${rows.length})`);
      for (const [index, expected] of expectedFinanceAudits.entries()) {
        const row = rows[index];
        assert(row.entity === "user" && row.entity_id === String(expected.targetId) && row.actor === "dr.aqlan" &&
          row.actor_role === "admin" && row.details.targetRole === expected.role && row.details.reason === expected.reason &&
          Object.keys(row.details.changes).length === 1 && row.details.changes[expected.key] === expected.enabled,
        "Each finance audit identifies the genuine owner, exact target, one change and reason");
      }
      const { rows: [payments] } = await financeAuditClient.query("SELECT count(*)::int AS count FROM payments");
      assert(payments.count === 1, "Finance permission witness created no new payment");
    } finally {
      await financeAuditClient.end();
    }
    console.log("✓ Central finance: cashier/accountant revoke and grant in UI, valid relogin, unchanged peers, role limits, and four audit entries");

    // One central-controls witness with two genuine reception sessions. Keep the
    // isolated monetary mutation after all preceding exact fee/count assertions.
    {
      const peerUsername = `b2.reception.${suffix}`;
      const peerPassword = `B2Reception!${randomBytes(8).toString("hex")}`;
      const peerName = "استقبال التحقق الزميل";
      const createdPeer = await api(aqlanCookie, "/api/users", "POST", {
        username: peerUsername, displayName: peerName, role: "reception", password: peerPassword,
      });
      const peerId = createdPeer.json.id;
      assert(createdPeer.status === 201 && Number.isInteger(peerId) && peerId > 3, "Separate synthetic receptionist created normally");
      const peerCtx = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
      try {
        const peerPage = await peerCtx.newPage();
        const peerCookie = await loginViaUi(peerCtx, peerPage, peerUsername, peerPassword);
        await peerPage.close();
        const accountPath = `/api/patients/${seeded.patientId}/ledger?view=account`;
        const targetPath = "/api/staff-access/3";
        const peerPath = `/api/staff-access/${peerId}`;
        const collectLabel = "تحصيل مدفوعات المرضى";
        const printLabel = "طباعة سندات القبض التي أصدرها الموظف";
        const reason = "تحقق اصطناعي مستقل من سجل زميل الاستقبال";
        const targetBefore = await api(aqlanCookie, `${targetPath}?view=audit`);
        const peerBefore = await api(aqlanCookie, `${peerPath}?view=audit`);
        assert(targetBefore.status === 200 && targetBefore.json.staffId === 3 &&
          targetBefore.json.audit.some((entry) => entry.changes.canCollectPayments === true) &&
          targetBefore.json.audit.some((entry) => entry.changes.canCollectPayments === false),
        "Target begins with separately observed collection grant and withdrawal");
        assert(peerBefore.status === 200 && peerBefore.json.staffId === peerId && peerBefore.json.audit.length === 0,
          "New peer starts with no permission changes, not the target's history");
        const peerAccountBefore = await api(peerCookie, accountPath);
        assert(peerAccountBefore.status === 200 && peerAccountBefore.json.canCollect === false &&
          peerAccountBefore.json.canPrintOwnReceipts === false, "Independent receptionist has normal read-only account access");

        // The staff directory is loaded on mount; refresh after creating the peer.
        await aqlanPage.reload();
        await aqlanPage.getByLabel("اختر الموظف").fill(peerUsername);
        await aqlanPage.getByRole("button", { name: new RegExp(peerName) }).click();
        const staffPanel = aqlanPage.getByRole("region", { name: "صلاحيات الطاقم حسب الوحدات", exact: true });
        await staffPanel.getByRole("heading", { name: peerName, exact: true }).waitFor();
        const peerPrint = aqlanPage.getByRole("checkbox", { name: printLabel, exact: true });
        await peerPrint.waitFor({ state: "visible" });
        assert(!(await peerPrint.isChecked()), "Selected peer starts without print authority");
        const peerPrintRow = staffPanel.locator('[data-permission-key="canPrintOwnReceipts"]');
        await peerPrintRow.getByText(/^محفوظ: غير مفعّل/u).waitFor();
        await peerPrint.check();
        await peerPrintRow.getByText("مسودة: منح", { exact: true }).waitFor();
        await peerPrintRow.getByText(/^محفوظ: غير مفعّل/u).waitFor();
        await aqlanPage.getByLabel("سبب التغيير").fill(reason);
        const [peerSaved] = await Promise.all([
          aqlanPage.waitForResponse((response) => new URL(response.url()).pathname === peerPath &&
            response.request().method() === "PATCH"),
          aqlanPage.getByRole("button", { name: "حفظ الأذونات", exact: true }).click(),
        ]);
        assert(peerSaved.status() === 200, "Verified owner saved only peer's receipt-print grant");
        await aqlanPage.getByText("حُفظت الأذونات وسُجّل التغيير.", { exact: true }).waitFor();
        await peerPrintRow.getByText(/^محفوظ: مفعّل/u).waitFor();
        assert(await peerPrintRow.getByText("مسودة: منح", { exact: true }).count() === 0, "Saved permission has no draft badge");
        await openReceptionHistory();
        const history = aqlanPage.getByRole("list", { name: "سجل أذونات الاستقبال", exact: true });
        await history.getByText(`منح: ${printLabel}`, { exact: true }).waitFor();
        assert(!(await history.innerText()).includes(collectLabel) && !(await history.innerText()).includes(targetReason) &&
          await history.getByText(`سبب التغيير: ${reason}`, { exact: true }).count() === 1,
          "Verified owner sees only the selected peer's print change and its own reason");

        const [targetAfter, peerAfter, deskView, peerAccountAfter] = await Promise.all([
          api(aqlanCookie, `${targetPath}?view=audit`),
          api(aqlanCookie, `${peerPath}?view=audit`),
          api(aqlanCookie, targetPath),
          api(peerCookie, accountPath),
        ]);
        assert(targetAfter.status === 200 && JSON.stringify(targetAfter.json) === JSON.stringify(targetBefore.json),
          "Saving the peer did not replace target's history");
        const [peerEvent] = peerAfter.json.audit ?? [];
        assert(peerAfter.status === 200 && peerAfter.json.staffId === peerId && peerAfter.json.audit.length === 1 &&
          peerEvent.actor === "dr.aqlan" && Object.keys(peerEvent.changes).length === 1 &&
          peerEvent.changes.canPrintOwnReceipts === true && peerEvent.reason === reason &&
          Object.keys(peerEvent).sort().join(",") === "actor,changes,createdAt,id,reason" &&
          !targetAfter.json.audit.some((entry) => entry.id === peerEvent.id),
        "Per-account owner JSON contains exact actor, reason and one changed gate, no extra fields or cross-account event");
        assert(deskView.status === 200 && deskView.json.staff.grants.canCollectPayments === true &&
          deskView.json.staff.grants.canPrintOwnReceipts === true && peerAccountAfter.status === 200 &&
          peerAccountAfter.json.canCollect === false && peerAccountAfter.json.canPrintOwnReceipts === true,
        "Existing sessions reflect only their own permission sets");
        assert((await api(peerCookie, `${peerPath}?view=audit`)).status === 403 &&
          (await api(peerCookie, `${targetPath}?view=audit`)).status === 403,
        "Reception cannot see either central audit list");

        // Verified-Owner UI parity proof for newly added multi-module Reception keys & prerequisites
        await aqlanPage.getByRole("tab", { name: "الصلاحيات", exact: true }).click();
        const searchBox = aqlanPage.getByLabel("بحث في صلاحيات الاستقبال", { exact: true });
        await searchBox.fill("المخزون");
        const invView = aqlanPage.getByRole("checkbox", { name: "عرض أصناف المخزون والتنبيهات", exact: true });
        const invManage = aqlanPage.getByRole("checkbox", { name: "إضافة وتعديل أصناف المخزون", exact: true });
        const invMove = aqlanPage.getByRole("checkbox", { name: "تسجيل حركات المخزون واستهلاك المواد", exact: true });
        await invView.waitFor({ state: "visible" });
        assert(!(await invView.isChecked()) && !(await invManage.isChecked()) && !(await invMove.isChecked()),
          "Peer starts with opt-in inventory administrative permissions unchecked by default");
        assert((await api(peerCookie, "/api/inventory")).status === 403 &&
          (await api(deskCookie, "/api/inventory")).status === 403,
        "Both receptionists start denied /api/inventory by default");
        await invManage.check();
        await aqlanPage.getByText(/توجد صلاحيات تتطلب متطلبًا مسبقًا قبل الحفظ/).waitFor({ state: "visible" });
        await aqlanPage.getByLabel("سبب التغيير").fill("منح صلاحيات المخزون بعد استيفاء المتطلبات");
        assert(await aqlanPage.getByRole("button", { name: "حفظ الأذونات", exact: true }).isDisabled(),
          "Save button stays disabled while dependent permissions lack prerequisite");
        await invView.check();
        const [invSaved] = await Promise.all([
          aqlanPage.waitForResponse((response) => new URL(response.url()).pathname === peerPath &&
            response.request().method() === "PATCH"),
          aqlanPage.getByRole("button", { name: "حفظ الأذونات", exact: true }).click(),
        ]);
        assert(invSaved.status() === 200, "Verified owner saved multi-module Reception explicit inventory grant");
        await aqlanPage.getByText("حُفظت الأذونات وسُجّل التغيير.", { exact: true }).waitFor();
        await aqlanPage.reload();
        await aqlanPage.getByLabel("اختر الموظف").fill(peerUsername);
        await aqlanPage.getByRole("button", { name: new RegExp(peerName) }).click();
        assert(await aqlanPage.getByRole("checkbox", { name: "عرض أصناف المخزون والتنبيهات", exact: true }).isChecked(),
          "Explicit inventory grant persists across full reload");
        assert((await api(peerCookie, "/api/inventory")).status === 200 &&
          (await api(deskCookie, "/api/inventory")).status === 403 &&
          (await api(peerCookie, "/api/patients")).status === 200,
        "Granted peer immediately allowed /api/inventory while peer receptionist stays denied (403) and patients route keeps working");
        console.log("✓ Central reception 37-key parity: opt-in admin defaults, search, prerequisite guard, explicit grant, reload persistence, live peer isolation");

        // Verified-Owner UI parity proof for non-owner admin via RolePermissionsEditor
        const scopedAdminUser = `b2.admin.${suffix}`;
        const scopedAdminPass = `B2Admin!${randomBytes(8).toString("hex")}`;
        const scopedAdminName = "مدير التحقق المفوّض";
        const createdAdmin = await api(aqlanCookie, "/api/users", "POST", {
          username: scopedAdminUser, displayName: scopedAdminName, role: "admin", password: scopedAdminPass,
        });
        assert(createdAdmin.status === 201 && Number.isInteger(createdAdmin.json.id), "Synthetic non-owner admin created");
        const scopedAdminId = createdAdmin.json.id;
        const scopedAdminCtx = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
        try {
          const scopedAdminPage = await scopedAdminCtx.newPage();
          const scopedAdminCookie = await loginViaUi(scopedAdminCtx, scopedAdminPage, scopedAdminUser, scopedAdminPass);
          await scopedAdminPage.close();
          assert((await api(scopedAdminCookie, "/api/audit")).status === 200, "New non-owner admin inherits audit read");
          await aqlanPage.reload();
          await aqlanPage.getByLabel("اختر الموظف").fill(scopedAdminUser);
          await aqlanPage.getByRole("button", { name: new RegExp(scopedAdminName) }).click();
          const auditBox = aqlanPage.getByRole("checkbox", { name: "عرض سجل التدقيق والرقابة", exact: true });
          await auditBox.waitFor({ state: "visible" });
          assert(await auditBox.isChecked(), "Non-owner admin starts with inherited audit read");
          await auditBox.uncheck();
          await aqlanPage.getByLabel("سبب تغيير صلاحيات مدير", { exact: true }).fill("سحب قراءة سجل التدقيق للمدير المفوّض");
          const [admSaved] = await Promise.all([
            aqlanPage.waitForResponse((r) => new URL(r.url()).pathname === `/api/staff-access/${scopedAdminId}/role-grants` && r.request().method() === "PATCH"),
            aqlanPage.getByRole("button", { name: "حفظ صلاحيات مدير", exact: true }).click(),
          ]);
          assert(admSaved.status() === 200, "Verified owner saved non-owner admin revocation");
          await aqlanPage.getByText("حُفظت الصلاحيات وسُجّل التغيير.", { exact: true }).waitFor();
          assert((await api(scopedAdminCookie, "/api/audit")).status === 403, "Active non-owner admin session immediately denied /api/audit");
          assert((await api(aqlanCookie, "/api/audit")).status === 200, "Verified owner keeps full audit read");
          await aqlanPage.reload();
          await aqlanPage.getByLabel("اختر الموظف").fill(scopedAdminUser);
          await aqlanPage.getByRole("button", { name: new RegExp(scopedAdminName) }).click();
          assert(!(await aqlanPage.getByRole("checkbox", { name: "عرض سجل التدقيق والرقابة", exact: true }).isChecked()),
            "Non-owner admin revocation persists across reload");
          console.log("✓ Central non-owner admin parity: origin badges, audited revoke, reload persistence, live enforcement, owner immune");
        } finally {
          await scopedAdminCtx.close();
        }

        await aqlanPage.getByLabel("اختر الموظف").fill("desk.staff");
        await aqlanPage.getByRole("button", { name: /^موظف الاستقبال/ }).click();
        await staffPanel.getByRole("heading", { name: "موظف الاستقبال", exact: true }).waitFor();
        await openReceptionHistory();
        await history.getByText(`منح: ${collectLabel}`, { exact: true }).waitFor();
        assert(!(await history.innerText()).includes(printLabel) && !(await history.innerText()).includes(reason) &&
          (await history.innerText()).includes(targetReason), "Switching back isolates both events and reasons");

        await deskPage.goto(`${baseUrl}/patients/${seeded.patientId}?tab=account`);
        await deskPage.getByRole("heading", { name: "حساب المريض" }).waitFor();
        const detailedPayments = deskPage.getByRole("region", { name: "الدفعات", exact: true });
        await detailedPayments.waitFor();
        const beforePaymentCount = await detailedPayments.getByRole("listitem").count();
        await deskPage.evaluate(() => { document.documentElement.dataset.qaCollectionRead = "before"; });
        await deskPage.getByLabel("تقييد الدفعة").selectOption("account");
        await deskPage.getByRole("button", { name: "تحصيل دفعة", exact: true }).click();
        await deskPage.getByLabel("المبلغ", { exact: true }).fill("13");
        const [posted] = await Promise.all([
          deskPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/payments" &&
            response.request().method() === "POST"),
          deskPage.getByRole("dialog", { name: "تحصيل دفعة" }).getByRole("button", { name: /سجّل الدفعة/ }).click(),
        ]);
        assert(posted.status() === 201, `Same session submitted a real on-account payment (${posted.status()})`);
        const receipt = await posted.json();
        assert(Number.isInteger(receipt.id) && typeof receipt.receiptNumber === "string" && receipt.receiptNumber.length > 0,
          "Successful ordinary collection returns the newly issued receipt");
        // The account tab's own modal writes outside PatientLedger. Both read
        // projections must update from the confirmed payment without navigation.
        await detailedPayments.getByRole("heading", { name: `الدفعات (${beforePaymentCount + 1})`, exact: true }).waitFor();
        const newPaymentRow = detailedPayments.getByRole("listitem").filter({ hasText: receipt.receiptNumber });
        await newPaymentRow.waitFor();
        assert(await newPaymentRow.count() === 1 && await newPaymentRow.getByRole("link", { name: "السند", exact: true })
          .getAttribute("href") === `/print/receipt/${receipt.id}`,
          "Detailed PatientLedger immediately shows the single newly issued receipt without reload");
        await deskPage.getByText(/^الدفعات والسندات \(\d+\)$/).click();
        await deskPage.locator(`a[href="/print/receipt/${receipt.id}?patientId=${seeded.patientId}"]`).and(
          deskPage.getByRole("link", { name: "طباعة السند", exact: true })).waitFor();
        assert(await deskPage.evaluate(() => document.documentElement.dataset.qaCollectionRead) === "before",
          "Account projections update without a full-page reload");
        await deskPage.reload();
        await deskPage.getByRole("heading", { name: "حساب المريض" }).waitFor();
        await deskPage.getByText(/^الدفعات والسندات \(\d+\)$/).click();
        const ownReceipt = deskPage.getByRole("link", { name: "طباعة السند", exact: true })
          .and(deskPage.locator(`a[href="/print/receipt/${receipt.id}?patientId=${seeded.patientId}"]`));
        const [popup] = await Promise.all([deskPage.waitForEvent("popup"), ownReceipt.click()]);
        try {
          await popup.getByText(receipt.receiptNumber, { exact: true }).waitFor();
          // Only suppress the host's native print dialog; application logging is real.
          await popup.evaluate(() => {
            document.body.dataset.printCalls = "0";
            window.print = () => { document.body.dataset.printCalls = "1"; };
          });
          const [printed] = await Promise.all([
            popup.waitForResponse((response) => new URL(response.url()).pathname === "/api/print-log" &&
              response.request().method() === "POST"),
            popup.getByRole("button", { name: "اطبع", exact: true }).click(),
          ]);
          assert(printed.status() === 200, "Issuer's real print-log accepted");
          await popup.waitForFunction(() => document.body.dataset.printCalls === "1");
        } finally {
          await popup.close();
        }
        assert((await peerCtx.request.get(`${baseUrl}/print/receipt/${receipt.id}`)).status() === 404 &&
          (await api(peerCookie, "/api/print-log", "POST", { docType: "receipt", docId: receipt.id })).status === 404,
        "Print-enabled second receptionist cannot print the first employee's receipt");
        const verification = new Client({ connectionString: appBridge.url, ssl: false });
        await verification.connect();
        try {
          const { rows: [witness] } = await verification.query(
            `SELECT count(*)::int AS prints, min(printed_by) AS printer
               FROM document_prints WHERE doc_type = 'receipt' AND doc_id = $1`, [String(receipt.id)]);
          const { rows: payments } = await verification.query(
            "SELECT created_by, currency, amount_minor::text AS amount_minor FROM payments WHERE receipt_number = $1",
            [receipt.receiptNumber]);
          assert(witness.prints === 1 && witness.printer === "desk.staff" && payments.length === 1 &&
            payments[0].created_by === "desk.staff" && payments[0].currency === "YER" && payments[0].amount_minor === "13",
          "Exactly one owned synthetic payment and one issuer-owned print persisted after peer refusal");
        } finally {
          await verification.end();
        }
        console.log("✓ Central reception: two distinct audit histories, peer isolation, real collection and issuer-only print");
        // The actual verified-owner panel and two real signed reception sessions.
        // Slow access polling must finish instead of being aborted every 4s.
        await aqlanPage.getByRole("tab", { name: "الصلاحيات", exact: true }).click();
        const selectReception = async (username, name) => {
          await aqlanPage.getByLabel("اختر الموظف").fill(username);
          await aqlanPage.getByRole("button", { name }).click();
        };
        const settingsGrant = async (id, enabled) => {
          const checkbox = aqlanPage.locator("#reception-perm-canViewSettings");
          await checkbox.waitFor({ state: "visible" });
          if ((await checkbox.isChecked()) === enabled) return;
          await checkbox.setChecked(enabled);
          await aqlanPage.locator("#permission-change-reason").fill("تحقق حي لصلاحية قراءة الإعدادات الأساسية");
          const [response] = await Promise.all([
            aqlanPage.waitForResponse(r => new URL(r.url()).pathname === `/api/staff-access/${id}` && r.request().method() === "PATCH"),
            aqlanPage.getByRole("button", { name: "حفظ الأذونات", exact: true }).click(),
          ]);
          assert(response.status() === 200, "Real owner saves settings grant");
          await aqlanPage.getByText("حُفظت الأذونات وسُجّل التغيير.", { exact: true }).waitFor();
        };
        await selectReception(peerUsername, new RegExp(peerName));
        await settingsGrant(peerId, true);
        await selectReception("desk.staff", /^موظف الاستقبال/);
        await settingsGrant(3, true);
        const livePeerPage = await peerCtx.newPage();
        await livePeerPage.setViewportSize({ width: 390, height: 844 });
        const delayedAccess = async (route) => {
          // Delay the actual request (not a fabricated snapshot); this keeps
          // the same server/session and exercises the 4s polling race.
          await new Promise(resolve => setTimeout(resolve, 5_300));
          await route.continue().catch(() => {});
        };
        const slowUnread = "**/api/messages?unread=1";
        const slowMe = "**/api/auth/me";
        try {
          await livePeerPage.goto(`${baseUrl}/settings`);
          await livePeerPage.getByText("عرض للقراءة فقط حسب صلاحيات حسابك.").waitFor();
          await deskPage.goto(`${baseUrl}/settings`);
          await deskPage.getByText("عرض للقراءة فقط حسب صلاحيات حسابك.").waitFor();
          await deskPage.route(slowUnread, delayedAccess);
          await deskPage.route(slowMe, delayedAccess);
          const settingsNavigation = 'a[href="/settings"]';
          const blocked = deskPage.getByTestId("module-visibility-blocked");
          const visibilityPath = "/api/staff-access/3/module-visibility";
          const targetVisibility = await api(aqlanCookie, visibilityPath);
          const peerVisibility = await api(aqlanCookie, `${peerPath}/module-visibility`);
          assert(targetVisibility.status === 200 && peerVisibility.status === 200, "Owner may inspect both visibility records");
          // Prevent the shared revision refresh from silently dropping the
          // other unsaved draft. Prove both edit orders without writing either.
          const moduleBox = aqlanPage.getByLabel("إظهار وحدة الإعدادات", { exact: true });
          const operationBox = aqlanPage.locator("#reception-perm-canViewSettings");
          await moduleBox.waitFor({ state: "visible" });
          const initialVisibility = await moduleBox.isChecked();
          const initialGrant = await operationBox.isChecked();
          await moduleBox.setChecked(!initialVisibility);
          assert(!(await operationBox.isEnabled()), "Unsaved visibility draft locks the operation editor");
          assert(await moduleBox.isChecked() === !initialVisibility, "Visibility draft is retained");
          await aqlanPage.getByRole("region", { name: "مراجعة تغييرات إظهار الوحدات قبل الحفظ" }).getByRole("button", { name: "تجاهل التعديلات", exact: true }).click();
          assert(await moduleBox.isChecked() === initialVisibility && await operationBox.isEnabled(), "Discard restores visibility and unlocks operations");
          await operationBox.setChecked(!initialGrant);
          assert(!(await moduleBox.isEnabled()), "Unsaved operation draft locks the visibility editor");
          assert(await operationBox.isChecked() === !initialGrant, "Operation draft is retained");
          await aqlanPage.getByRole("button", { name: "تجاهل التعديلات", exact: true }).click();
          assert(await operationBox.isChecked() === initialGrant && await moduleBox.isEnabled(), "Discard restores grant and unlocks visibility");
          console.log("✓ Shared permission revision: both draft edit orders are protected from silent discard");
          const toggleVisibility = async (enabled) => {
            const checkbox = aqlanPage.getByLabel("إظهار وحدة الإعدادات", { exact: true });
            await checkbox.waitFor({ state: "visible" });
            await checkbox.setChecked(enabled);
            await aqlanPage.locator("#module-visibility-reason-3").fill("تحقق حي لإظهار أو إخفاء الإعدادات دون تعديل منح العمليات");
            const [response] = await Promise.all([
              aqlanPage.waitForResponse(r => new URL(r.url()).pathname === visibilityPath && r.request().method() === "PATCH"),
              aqlanPage.getByRole("button", { name: "حفظ إظهار الوحدات", exact: true }).click(),
            ]);
            assert(response.status() === 200, "Verified owner saves one visibility key");
            await aqlanPage.getByText("حُفظت اختيارات إظهار وإخفاء الوحدات وتنعكس فورًا في قائمة الكمبيوتر والجوال.", { exact: true }).waitFor();
          };
          await toggleVisibility(false);
          await deskPage.bringToFront();
          await blocked.waitFor({ state: "visible", timeout: 35_000 });
          assert(new URL(deskPage.url()).pathname === "/settings", "No reload or redirect required to hide an already-open settings page");
          assert(await deskPage.locator(settingsNavigation).count() === 0, "Hidden settings removed from staff navigation");
          assert((await api(deskCookie, "/api/settings")).status === 200, "Visibility alone does not revoke server authority");
          assert((await api(peerCookie, "/api/settings")).status === 200 &&
            await livePeerPage.getByText("عرض للقراءة فقط حسب صلاحيات حسابك.").isVisible(), "Fast peer remains visible and authorized");
          // Only after proving live hiding, verify the persisted state in
          // the same signed session on the narrow RTL layout and direct URL.
          await deskPage.setViewportSize({ width: 390, height: 844 });
          await deskPage.reload();
          await blocked.waitFor({ state: "visible", timeout: 35_000 });
          assert(await deskPage.locator(settingsNavigation).count() === 0, "Persisted mobile direct page remains hidden without affecting server read");
          await settingsGrant(3, false);
          assert((await api(deskCookie, "/api/settings")).status === 403, "Actual view grant revocation is immediate on server");
          await toggleVisibility(true);
          await deskPage.bringToFront();
          await blocked.waitFor({ state: "visible", timeout: 35_000 });
          assert((await api(deskCookie, "/api/settings")).status === 403, "Showing navigation never grants a denied operation");
          await settingsGrant(3, true);
          await deskPage.bringToFront();
          await deskPage.getByText("عرض للقراءة فقط حسب صلاحيات حسابك.").waitFor({ timeout: 35_000 });
          const peerVisibilityAfter = await api(aqlanCookie, `${peerPath}/module-visibility`);
          assert(peerVisibilityAfter.json.staff.revision === peerVisibility.json.staff.revision && (await api(peerCookie, "/api/settings")).status === 200,
            "Peer visibility and access unchanged throughout target hide/revoke/show/restore");
          const visibilityAudit = await api(aqlanCookie, `${visibilityPath}?view=audit`);
          assert(visibilityAudit.status === 200 && visibilityAudit.json.audit.some(e => e.actor === "dr.aqlan" && e.changes.settings === false) &&
            visibilityAudit.json.audit.some(e => e.actor === "dr.aqlan" && e.changes.settings === true), "Visibility hide/show independently audited by owner");
          console.log("✓ Actual owner control: slow >4s open Reception page hides live, user grant separate, independent fast peer, restore and audit");
        } finally {
          await deskPage.setViewportSize({ width: 1280, height: 900 });
          await deskPage.unroute(slowUnread, delayedAccess);
          await deskPage.unroute(slowMe, delayedAccess);
          await livePeerPage.close();
        }
      } finally {
        await peerCtx.close();
      }
    }

    // Legacy doctor editor must preserve its own versioned permission intent,
    // including when a genuine second editor already has a stale snapshot open.
    {
      const doctorUser = `b2.doctor.${suffix}`;
      const doctorName = "طبيب تحقق الصلاحيات القديمة";
      const profileName = `${doctorName} - تحديث الملف`;
      const password = `B2Doctor!${randomBytes(8).toString("hex")}`;
      const seedClient = new Client({ connectionString: appBridge.url, ssl: false });
      await seedClient.connect();
      const doctorContext = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
      const pages = [];
      try {
        const { stdout: hashOut } = await execFileAsync(process.execPath, [
          "--import", "tsx", "-e", 'import("./lib/auth.ts").then(({hashPassword}) => hashPassword(process.env.BATCH2_TEST_PASSWORD)).then((value) => console.log(value))',
        ], { cwd: ROOT, env: { PATH: process.env.PATH, BATCH2_TEST_PASSWORD: password } });
        const rawFlags = {
          canViewServicePrices: true, canEditPlans: true, canViewXrays: true, canViewAllPatients: false,
          canUseAiChat: false, activeOnlyUnderAnotherRole: { provenance: "synthetic" },
          financeAccess: { viewReports: false, operateShift: false },
        };
        const { rows: [created] } = await seedClient.query(
          `INSERT INTO users (username, display_name, password_hash, role, permissions)
           VALUES ($1, $2, $3, 'doctor', $4) RETURNING id`,
          [doctorUser, doctorName, hashOut.trim(), JSON.stringify(rawFlags)]);
        const userId = created.id;
        const userPath = `/api/users/${userId}`;
        const doctorPage = await doctorContext.newPage();
        const doctorCookie = await loginViaUi(doctorContext, doctorPage, doctorUser, password);
        await doctorPage.close();
        const catalogue = (cookie) => api(cookie, "/api/services");
        const snapshot = async () => {
          const { rows: [row] } = await seedClient.query(
            "SELECT display_name, role, permissions::text AS permissions, commission_config::text AS commission_config FROM users WHERE id = $1", [userId]);
          const { rows: [audit] } = await seedClient.query(
            `SELECT count(*)::int AS n FROM audit_log
             WHERE action = 'doctor.permissions.update' AND entity = 'user' AND entity_id = $1`, [String(userId)]);
          return { row, auditCount: audit.n };
        };
        const flags = ({ row }) => JSON.parse(row.permissions);
        const unrelated = (state) => {
          const stored = flags(state);
          return JSON.stringify(stored.activeOnlyUnderAnotherRole) === JSON.stringify(rawFlags.activeOnlyUnderAnotherRole) &&
            JSON.stringify(stored.financeAccess) === JSON.stringify(rawFlags.financeAccess) &&
            stored.canUseAiChat === false && stored.canViewAllPatients === false &&
            state.row.commission_config === null;
        };
        const open = async (tab, name, permissions = false) => {
          await tab.goto(`${baseUrl}/settings/users`);
          await tab.getByPlaceholder("بحث بالاسم أو التخصص...").fill(name);
          await tab.getByRole("button", { name: "تعديل الملف", exact: true }).click();
          if (permissions) await tab.getByRole("button", { name: /الصلاحيات والخصوصية/ }).click();
        };
        const save = async (tab, expected) => {
          const [response] = await Promise.all([
            tab.waitForResponse((result) => new URL(result.url()).pathname === userPath && result.request().method() === "PATCH"),
            tab.getByRole("button", { name: "حفظ التغييرات والصلاحيات", exact: true }).click(),
          ]);
          assert(response.status() === expected, `Legacy doctor save expected HTTP ${expected}, got ${response.status()}`);
          if (expected === 200) await tab.getByRole("button", { name: "إغلاق", exact: true }).waitFor({ state: "hidden" });
          return { body: response.request().postDataJSON(), response };
        };
        const nameInput = (tab) => tab.getByText("الاسم الظاهر", { exact: true }).locator("..").locator("input");
        const editor = async () => {
          const tab = await aqlanCtx.newPage();
          pages.push(tab);
          return tab;
        };
        const isDoctorWrite = (body) => /^[a-f0-9]{64}$/.test(body.doctorPermissionsRevision ?? "") &&
          Boolean(body.permissions) && !Object.hasOwn(body.permissions, "financeAccess");
        const noPermissionIntent = (body) =>
          ["permissions", "doctorPermissionsRevision", "receptionPermissionRevision", "commissionConfig"]
            .every((key) => !Object.hasOwn(body, key));
        assert((await catalogue(doctorCookie)).status === 200, "Initial genuine doctor session has catalogue access");
        const preset = await editor();
        await open(preset, doctorName, true);
        await preset.getByRole("button", { name: /مقيد سريرياً/ }).click();
        const presetSave = await save(preset, 200);
        const afterPreset = await snapshot();
        assert(isDoctorWrite(presetSave.body) && presetSave.body.permissions.canViewServicePrices === false &&
          presetSave.body.permissions.canEditPlans === false && afterPreset.auditCount === 1 &&
          flags(afterPreset).canEditPlans === false && unrelated(afterPreset), "Restricted preset persists intended doctor flags only");
        assert((await catalogue(doctorCookie)).status === 403, "Restricted preset affects this already-signed-in doctor");

        const [fresh, stale, basic] = [await editor(), await editor(), await editor()];
        await open(fresh, doctorName, true);
        await open(stale, doctorName, true);
        await open(basic, doctorName);
        await nameInput(basic).fill(profileName);
        await stale.getByRole("button", { name: /استعراض صور وأشعة المرضى/ }).click();
        await stale.getByRole("button", { name: "👤 البيانات الأساسية", exact: true }).click();
        await nameInput(stale).fill(`${doctorName} - يجب ألا يحفظ`);
        await fresh.getByRole("button", { name: /الاطلاع على لائحة أسعار الخدمات الرسمية/ }).click();
        const freshSave = await save(fresh, 200);
        const afterFresh = await snapshot();
        assert(isDoctorWrite(freshSave.body) && freshSave.body.permissions.canViewServicePrices === true &&
          afterFresh.auditCount === 2 && flags(afterFresh).canViewServicePrices === true &&
          flags(afterFresh).canViewXrays === true && unrelated(afterFresh), "Fresh single toggle preserves unrelated stored flags");
        assert((await catalogue(doctorCookie)).status === 200, "Fresh grant immediately allows the same doctor session");

        const staleSave = await save(stale, 409);
        assert(isDoctorWrite(staleSave.body) && staleSave.body.doctorPermissionsRevision === freshSave.body.doctorPermissionsRevision &&
          staleSave.body.permissions.canViewXrays === false && staleSave.body.displayName !== doctorName &&
          (staleSave.response.headers()["cache-control"] ?? "").includes("no-store"), "Conflict is a real outdated browser form, not a synthetic error");
        assert(JSON.stringify(await snapshot()) === JSON.stringify(afterFresh),
          "Stale permission form cannot alter the live grant, other flags, profile, role, or audit");
        const basicSave = await save(basic, 200);
        const afterBasic = await snapshot();
        assert(noPermissionIntent(basicSave.body) && basicSave.body.displayName === profileName &&
          afterBasic.row.display_name === profileName && afterBasic.row.permissions === afterFresh.row.permissions &&
          afterBasic.row.role === "doctor" && afterBasic.auditCount === afterFresh.auditCount,
        "Basic save from before the grant update does not rewrite current permission data");

        await open(fresh, profileName, true);
        await fresh.getByRole("button", { name: /استعراض صور وأشعة المرضى/ }).click();
        await fresh.getByRole("button", { name: "👤 البيانات الأساسية", exact: true }).click();
        await fresh.getByText("الدور الوظيفي", { exact: true }).locator("..").locator("select").selectOption("reception");
        const roleSave = await save(fresh, 200);
        const afterRole = await snapshot();
        assert(noPermissionIntent(roleSave.body) && roleSave.body.role === "reception" &&
          afterRole.row.role === "reception" && afterRole.row.display_name === profileName &&
          afterRole.row.permissions === afterFresh.row.permissions && unrelated(afterRole) &&
          afterRole.auditCount === afterFresh.auditCount, "Owner role-only transition does not apply the discarded permission draft");
        assert((await api(doctorCookie, "/api/auth/me")).status === 401, "Old doctor session ends after an actual role change");
        const freshRolePage = await doctorContext.newPage();
        const receptionCookie = await loginViaUi(doctorContext, freshRolePage, doctorUser, password);
        const roleIdentity = await api(receptionCookie, "/api/auth/me");
        assert(roleIdentity.status === 200 && roleIdentity.json.role === "reception" &&
          (await api(receptionCookie, "/api/finance/report")).status === 403, "Ordinary re-login receives only the new role boundary");
        console.log("✓ Legacy doctor: preset, fresh grant, stale refusal, profile-only and role-only safe saves");
      } finally {
        await Promise.all(pages.map((tab) => tab.close()));
        await doctorContext.close();
        await seedClient.end();
      }
    }

    // Step 10: Independent proof DB outage fails closed (503) on user/permission mutations while keeping ordinary login working
    await aqlanCtx.close();
    await otherCtx.close();
    await deskCtx.close();
    await proofBridge.stop();
    const outageCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    const outagePage = await outageCtx.newPage();
    await loginViaUi(outageCtx, outagePage, "dr.aqlan", "DrAqlan#Pass1234");
    await outageCtx.close();
    assert((await api(aqlanCookie, "/api/users/3", "PATCH", { permissions: { canCancelMistakenInvoices: true } })).status === 503, "Permission mutation returns 503 during proof outage");
    assert((await api(otherCookie, "/api/users/2", "PATCH", { isActive: false })).status === 503, "User mutation returns 503 during proof outage");
    assert((await api(aqlanCookie, "/api/users/2", "PATCH", { action: "link_doctor", partyId: null })).status === 503, "Clinician link mutation returns 503 during proof outage");
    console.log("✓ 10/10 Proof DB outage fails closed (503) on account/permission mutations while ordinary login succeeds (200)");

    console.log("=== ALL 10 BATCH 2 E2E CHECKS AND CENTRAL RECEPTION/FINANCE WITNESSES PASSED ===");
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (nextServer) nextServer.kill("SIGKILL");
    await appBridge.stop().catch(() => {});
    await proofBridge.stop().catch(() => {});
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
