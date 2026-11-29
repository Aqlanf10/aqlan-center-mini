import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import type { Browser } from "playwright";
import { baseUrl, harness, TEST_USERS } from "./_server";

/** Start a second copy of the built app. Its owner binding belongs solely to a
 * new synthetic account and database, independent of the legacy HTTP server. */
export async function staffAccessFixture() {
  const { seeded } = await harness();
  const url = new URL(seeded.dbUrl);
  if (url.pathname !== "/aqlan_sec_http" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Staff access fixture requires the local isolated HTTP test database.");
  }
  const shared = new Client({ connectionString: url.toString(), ssl: false });
  const databaseName = `aqlan_staff_http_${randomUUID().replaceAll("-", "")}`;
  const privateUrl = new URL(url);
  privateUrl.pathname = `/${databaseName}`;
  const db = new Client({ connectionString: privateUrl.toString(), ssl: false });
  let identity: string | undefined;
  let connected = false;
  let sharedConnected = false;
  let passwordHash: string;
  const prefix = `qa-access-${randomUUID().slice(0, 8)}`;
  const addStaff = async (role: string, tag: string, name: string) => {
    const username = `${prefix}-${tag}`;
    const { rows: [row] } = await db.query<{ id: number }>(`
      INSERT INTO users (username, display_name, password_hash, role)
      VALUES ($1, $2, $3, $4) RETURNING id`, [username, name, passwordHash, role]);
    return { id: row.id, username, name };
  };
  const storage = await mkdtemp(join(tmpdir(), "staff-access-http-"));
  const origin = `http://127.0.0.1:${Number(new URL(baseUrl).port) + 2}`;
  let server: ReturnType<typeof spawn> | undefined;
  const removeDatabase = async () => {
    if (connected) await db.end();
    if (identity) {
      const { rows } = await shared.query("SELECT oid::text FROM pg_database WHERE datname=$1", [databaseName]);
      if (rows[0]?.oid !== identity) throw new Error("Owned staff HTTP fixture database changed before cleanup.");
      await shared.query(`DROP DATABASE "${databaseName}"`);
    }
  };
  const close = async () => {
    try {
      if (server && server.exitCode === null && server.signalCode === null) {
        const exited = once(server, "exit");
        server.kill("SIGTERM");
        const timer = setTimeout(() => server?.kill("SIGKILL"), 5000);
        try { await exited; } finally { clearTimeout(timer); }
      }
    } finally {
      try {
        await removeDatabase();
      } finally {
        try { if (sharedConnected) await shared.end(); }
        finally { await rm(storage, { recursive: true, force: true }); }
      }
    }
  };
  try {
    await shared.connect();
    sharedConnected = true;
    const { rows: [admin] } = await shared.query<{password_hash:string}>(
      "SELECT password_hash FROM users WHERE username=$1", [TEST_USERS.admin.username]);
    passwordHash = admin.password_hash;
    await shared.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const created = await shared.query<{oid:string}>("SELECT oid::text FROM pg_database WHERE datname=$1", [databaseName]);
    identity = created.rows[0].oid;
    const initialize = "import {ensureSchema,resetPoolForTesting} from './lib/db.ts'; await ensureSchema(); await resetPoolForTesting()";
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", initialize], {
      env: { ...process.env, DATABASE_URL:privateUrl.toString(), NODE_ENV:"test", SKIP_SEED:"true", USE_LOCAL_DB:"false" },
      stdio: "pipe",
    });
    await db.connect();
    connected = true;
    const owner = await addStaff("admin", "owner", "المالك التجريبي");
    const { rows: [binding] } = await db.query<{ key: string }>(`
      SELECT encode(sha256(convert_to(id::text || ':' || username || ':' ||
        (extract(epoch FROM created_at)*1000000)::bigint::text, 'UTF8')), 'hex') AS key
        FROM users WHERE id = $1`, [owner.id]);
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: new URL(origin).port,
      DATABASE_URL: privateUrl.toString(), TEST_DATABASE_URL: privateUrl.toString(), APP_ORIGIN: origin, SKIP_SEED: "true",
      DURABLE_STORAGE_ROOT: storage, DOCUMENTS_DIR: join(storage, "documents"), CI: "false",
      SESSION_SECRET: randomBytes(32).toString("hex"), STAFF_VERIFIED_OWNER_USER_ID: String(owner.id),
      STAFF_VERIFIED_OWNER_ACCOUNT_KEY: binding.key,
    };
    const child = spawn(process.execPath, [".next/standalone/server.js"], { env: childEnv, stdio: "ignore" });
    server = child;
    const deadline = Date.now() + 60000;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("Bound staff test server exited early.");
      if (Date.now() >= deadline) throw new Error("Bound staff test server readiness timed out.");
      const ready = await fetch(origin + "/api/ping", { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (ready?.ok) break;
      await delay(200);
    }
    async function signIn(browser: Browser, username: string, width = 1280) {
      const context = await browser.newContext({ baseURL: origin, locale: "ar-YE", serviceWorkers: "block",
        viewport: { width, height: width < 700 ? 844 : 900 } });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const response = await context.request.post("/api/auth/login", { headers: { Origin: origin },
        data: { username, password: TEST_USERS.admin.password } });
      if (response.status() !== 200) {
        await context.close();
        throw new Error(`Synthetic staff login failed (${response.status()}).`);
      }
      // The production server sets Secure. Install the real login cookie on this
      // fixture's HTTP loopback origin, as the shared Chromium harness does.
      const cookie = response.headersArray().find(header => header.name.toLowerCase() === "set-cookie"
        && header.value.startsWith("aqlan_flow_session="))?.value.split(";")[0];
      if (!cookie) { await context.close(); throw new Error("Synthetic staff login cookie is missing."); }
      const value = cookie.slice("aqlan_flow_session=".length);
      await context.addCookies([{name:"aqlan_flow_session", value, url:origin, httpOnly:true, sameSite:"Lax"}]);
      return context;
    }
    return { db, owner, signIn, addStaff, origin, close };
  } catch (error) { await close(); throw error; }
}
