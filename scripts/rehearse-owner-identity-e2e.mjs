#!/usr/bin/env node
/**
 * بروفة شاملة وقابلة للتكرار لربط هوية المالك على التطبيق المبني (.next/standalone/server.js)
 * مع قاعدتي بيانات اصطناعيتين معزولتين كليًا ومتصفح Chromium حقيقي.
 *
 * الاستخدام بعد `npm run build`:
 *   node scripts/rehearse-owner-identity-e2e.mjs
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
    buildParameterStatus("server_version", "16.4 (isolated synthetic)"),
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

  console.log("=== STARTING ISOLATED SYNTHETIC BUILT-APP E2E REHEARSAL ===");
  const appBridge = await startIsolatedPgServer("synthetic_clinic_app", false);
  const proofBridge = await startIsolatedPgServer("synthetic_owner_proof", true);

  let nextServer = null;
  let browser = null;
  const storageDir = path.join(ROOT, ".owner-rehearsal-storage");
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

    await execFileAsync(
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
        const h1 = await hashPassword("FirstAdmin#Pass1");
        const h2 = await hashPassword("DrAqlan#Pass1234");
        const h3 = await hashPassword("DeskStaff#Pass12");
        await getPool().query(
          "INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,'admin'), ($4,$5,$6,'admin'), ($7,$8,$9,'reception')",
          ["first.admin", "المدير الأول", h1, "dr.aqlan", "د. عقلان الكامل", h2, "desk.staff", "موظف استقبال", h3]
        );
        await resetPoolForTesting();
        `,
      ],
      { cwd: ROOT },
    );

    const standalone = path.join(ROOT, ".next", "standalone");
    fs.cpSync(path.join(ROOT, "public"), path.join(standalone, "public"), { recursive: true });
    fs.cpSync(path.join(ROOT, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
    fs.rmSync(storageDir, { recursive: true, force: true });

    const appPort = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
      s.on("error", reject);
    });
    const baseUrl = `http://127.0.0.1:${appPort}`;
    const clinicSlug = "aqlan-center-rehearsal";
    const envSlug = "local-rehearsal";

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
    const aqlanCookie = await loginViaUi(aqlanCtx, aqlanPage, "dr.aqlan", "DrAqlan#Pass1234");
    const otherPage = await otherCtx.newPage();
    const otherCookie = await loginViaUi(otherCtx, otherPage, "first.admin", "FirstAdmin#Pass1");
    console.log("✓ 2/10 Ordinary login with existing dr.aqlan (#2) and first.admin (#1) succeeded");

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

    assert((await api(otherCookie, "/api/auth/me")).json.isOwner === false, "First admin (#1) is NOT owner");
    assert((await api(aqlanCookie, "/api/auth/me")).json.isOwner === false, "Dr. Aqlan (#2) is NOT owner before binding");
    console.log("✓ 3/10 Verified neither role=admin nor first registered account (#1) confers ownership");

    await aqlanPage.goto(`${baseUrl}/settings`);
    const card = aqlanPage.getByTestId("owner-identity-card");
    await card.waitFor({ state: "visible" });
    const descriptor = (await card.getByTestId("owner-enrollment-target").textContent()).trim();
    const credVer = descriptor.split(":").pop();

    const wrongEnvCode = (
      await runIssuer([
        "issue",
        "--clinic",
        clinicSlug,
        "--environment",
        "other-env",
        "--account-id",
        "2",
        "--credential-version",
        credVer,
        "--code-only",
      ])
    ).stdout.trim();
    await card.getByTestId("owner-enrollment-code-input").fill(wrongEnvCode);
    await card.getByTestId("owner-enrollment-submit").click();
    await card.getByTestId("owner-identity-error").waitFor({ state: "visible" });
    console.log("✓ 4/10 Code issued for a different environment rejected (403)");

    const expiredCode = (
      await runIssuer(["issue", "--target", descriptor, "--ttl", "1", "--code-only"])
    ).stdout.trim();
    await new Promise((r) => setTimeout(r, 1300));
    await card.getByTestId("owner-enrollment-code-input").fill(expiredCode);
    await card.getByTestId("owner-enrollment-submit").click();
    await card.getByTestId("owner-identity-error").waitFor({ state: "visible" });
    console.log("✓ 5/10 Expired code rejected (403)");

    const genuineCode = (
      await runIssuer(["issue", "--target", descriptor, "--ttl", "60", "--code-only"])
    ).stdout.trim();
    await otherPage.goto(`${baseUrl}/settings`);
    const otherCard = otherPage.getByTestId("owner-identity-card");
    await otherCard.waitFor({ state: "visible" });
    await otherCard.getByTestId("owner-enrollment-code-input").fill(genuineCode);
    await otherCard.getByTestId("owner-enrollment-submit").click();
    await otherCard.getByTestId("owner-identity-error").waitFor({ state: "visible" });
    assert((await api(otherCookie, "/api/auth/me")).json.isOwner === false, "Other admin still not owner");
    console.log("✓ 6/10 Other admin rejected when submitting Dr. Aqlan's code without consuming it");

    await card.getByTestId("owner-enrollment-code-input").fill(genuineCode);
    await card.getByTestId("owner-enrollment-submit").click();
    await card.getByTestId("owner-identity-success").waitFor({ state: "visible" });
    assert((await card.getByTestId("owner-identity-state-badge").textContent()).includes("مفعّلة لهذا الحساب"), "Badge shows bound_self");
    assert((await api(aqlanCookie, "/api/auth/me")).json.isOwner === true, "Dr. Aqlan isOwner === true");
    assert((await api(aqlanCookie, "/api/settings/owner-identity", "POST", { code: genuineCode })).status === 403, "Duplicate code rejected");
    assert(!serverLogs.join("").includes(genuineCode), "Genuine code absent from server logs");
    console.log("✓ 7/10 Dr. Aqlan bound via Arabic UI card; replay rejected; zero code leakage in logs");

    assert((await api(otherCookie, "/api/users/2", "PATCH", { isActive: false })).status === 403, "Other admin cannot disable bound owner");
    assert((await api(aqlanCookie, "/api/users/3", "PATCH", { password: "OwnerResetPassword#1" })).status === 200, "Bound owner reset staff password succeeded");
    console.log("✓ 8/10 Other admin blocked from disabling bound owner (403); bound owner exclusive op succeeded (200)");

    await runIssuer(["revoke", "--clinic", clinicSlug, "--environment", envSlug]);
    assert((await api(aqlanCookie, "/api/users/3", "PATCH", { password: "AfterRevoke#1" })).status === 403, "Revoked open session immediately denied exclusive action");
    await card.getByTestId("owner-identity-refresh").click();
    await new Promise((r) => setTimeout(r, 400));
    assert((await card.getByTestId("owner-identity-state-badge").textContent()).includes("غير مرتبطة بعد"), "Open UI reflects revocation");
    console.log("✓ 9/10 Out-of-band revocation took effect immediately on Dr. Aqlan's open browser session");

    await proofBridge.stop();
    const outageCtx = await browser.newContext();
    const outagePage = await outageCtx.newPage();
    await loginViaUi(outageCtx, outagePage, "dr.aqlan", "DrAqlan#Pass1234");
    assert((await api(aqlanCookie, "/api/users", "POST", { username: "new.admin", displayName: "مدير", password: "Admin#Pass123", role: "admin" })).status === 403, "Exclusive owner op blocked during proof outage");
    assert((await api(otherCookie, "/api/users/2", "PATCH", { isActive: false })).status === 403, "Disabling owner blocked during proof outage");
    assert((await api(aqlanCookie, "/api/settings/patient-numbering")).status === 404, "Patient numbering remains locked");
    console.log("✓ 10/10 Proof service outage allows ordinary login while blocking exclusive owner ops & keeping numbering locked");

    console.log("=== ALL 10 REPRODUCIBLE E2E CHECKS PASSED ===");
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
