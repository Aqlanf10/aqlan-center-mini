import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import type { Browser } from "playwright";
import { baseUrl, seededState, TEST_USERS } from "./_server";

/** Start a second copy of the built app. Its owner binding belongs solely to a
 * new synthetic account and database, independent of the legacy HTTP server. */
export async function staffAccessFixture(options: { inventoryTarget?: boolean } = {}) {
  const seeded = seededState();
  const url = new URL(seeded.dbUrl);
  if (url.pathname !== "/aqlan_sec_http" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Staff access fixture requires the local isolated HTTP test database.");
  }
  const shared = new Client({ connectionString: url.toString(), ssl: false });
  const databaseName = `aqlan_staff_http_${randomUUID().replaceAll("-", "")}`;
  const privateUrl = new URL(url);
  privateUrl.pathname = `/${databaseName}`;
  const db = new Client({ connectionString: privateUrl.toString(), ssl: false });
  const proofName = databaseName + "_proof";
  const proofUrl = new URL(url);
  proofUrl.pathname = "/" + proofName;
  let proofIdentity: string | undefined;
  let proofLogins: string[] = [];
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
    if (proofIdentity) {
      const result = await shared.query("SELECT oid::text FROM pg_database WHERE datname=$1", [proofName]);
      if (result.rows[0]?.oid !== proofIdentity) throw new Error("Staff proof fixture identity changed.");
      await shared.query(`DROP DATABASE "${proofName}"`);
      for (const name of proofLogins) {
        if (!/^owner_(?:issuer|redeemer)_[a-f0-9]{12}$/.test(name)) throw new Error("Unexpected proof role name.");
        await shared.query(`DROP ROLE "${name}"`);
      }
    }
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
    await shared.query(`CREATE DATABASE "${proofName}" TEMPLATE template0`);
    proofIdentity = (await shared.query("SELECT oid::text FROM pg_database WHERE datname=$1", [proofName])).rows[0].oid;
    const provisioned = JSON.parse(execFileSync(process.execPath,
      ["scripts/owner-proof-authority.mjs", "provision-local", "--bootstrap-url", proofUrl.toString(), "--json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as { issuerUrl: string; redeemerUrl: string };
    proofLogins = [new URL(provisioned.issuerUrl).username, new URL(provisioned.redeemerUrl).username];
    const sessionSecret = randomBytes(32).toString("hex");
    const credential = createHmac("sha256", sessionSecret).update(`credential:${passwordHash}`).digest("base64url");
    const scope = [prefix, "staff-http", owner.id, credential];
    const code = randomBytes(32);
    const issue = new Client({ connectionString: provisioned.issuerUrl, ssl: false });
    const redeem = new Client({ connectionString: provisioned.redeemerUrl, ssl: false });
    try {
      await issue.connect();
      const issued = await issue.query("SELECT owner_proof.issue($1,$2,$3,$4,$5,60) AS ok",
        [...scope, createHash("sha256").update(code).digest()]);
      if (!issued.rows[0]?.ok) throw new Error("Staff proof issuance failed.");
      await redeem.connect();
      const redemption = await redeem.query("SELECT owner_proof.redeem($1,$2,$3,$4,$5) AS ok", [...scope, code]);
      if (!redemption.rows[0]?.ok) throw new Error("Staff proof redemption failed.");
    } finally {
      code.fill(0);
      await issue.end();
      await redeem.end();
    }
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: new URL(origin).port,
      DATABASE_URL: privateUrl.toString(), TEST_DATABASE_URL: privateUrl.toString(), APP_ORIGIN: origin, SKIP_SEED: "true",
      DURABLE_STORAGE_ROOT: storage, DOCUMENTS_DIR: join(storage, "documents"), CI: "false",
      SESSION_SECRET: sessionSecret, OWNER_PROOF_REDEEMER_URL: provisioned.redeemerUrl,
      OWNER_PROOF_CLINIC: prefix, OWNER_PROOF_ENVIRONMENT: "staff-http",
    };
    async function inventoryOperator(command: "install"|"prepare"|"bind"|"rotate"|"hold", accountId?: number) {
      if (!options.inventoryTarget) throw new Error("An explicitly isolated inventory fixture is required");
      return JSON.parse(execFileSync(process.execPath, ["scripts/inventory-target-rehearsal.mjs",command,...(accountId?[String(accountId)]:[])], {
        env:{...childEnv,INVENTORY_PROOF_BOOTSTRAP_URL:proofUrl.href,INVENTORY_REHEARSAL_TARGET_URL:privateUrl.href},encoding:"utf8",
      }));
    }
    if (options.inventoryTarget) {
      childEnv.INVENTORY_INTEGRATION_ENABLED="true";
      childEnv.INVENTORY_TARGET_REHEARSAL="local-synthetic";
      await inventoryOperator("install");
      await inventoryOperator("prepare");
    }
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
    async function revokeOwner() {
      const issuer = new Client({ connectionString: provisioned.issuerUrl, ssl: false });
      try {
        await issuer.connect();
        const { rows } = await issuer.query("SELECT owner_proof.revoke_binding($1,$2) AS ok", [prefix, "staff-http"]);
        if (!rows[0]?.ok) throw new Error("Staff proof revocation failed.");
      } finally {
        await issuer.end();
      }
    }
    async function restoredSupplierServers<T>(proposals:string[],previous:string,work:(servers:import("./_supplier-target-restore").RestoredSupplierServers)=>Promise<T>) {
      if (!options.inventoryTarget) throw new Error("Isolated target rehearsal required");
      const {withRestoredSupplierServers}=await import("./_supplier-target-restore");
      return withRestoredSupplierServers({shared,sourceUrl:privateUrl,proofUrl,env:childEnv,origin,directory:storage,proposals,previous},work);
    }
    return { db, owner, signIn, addStaff, revokeOwner, origin, close, inventoryOperator, restoredSupplierServers };
  } catch (error) { await close(); throw error; }
}
