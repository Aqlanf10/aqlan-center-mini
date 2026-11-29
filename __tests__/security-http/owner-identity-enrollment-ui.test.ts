import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../lib/auth";
import { API_ROUTE_UNKNOWN_MESSAGE } from "../../lib/http-permissions";
import { authedGet, authedMutation, baseUrl, harness } from "./_server";

const execFileAsync = promisify(execFile);

function encodePasswordForServer(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      parsed.password = Array.from(parsed.password)
        .map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`)
        .join("");
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      if (!address || typeof address === "string") {
        srv.close();
        reject(new Error("Failed to allocate port"));
        return;
      }
      const port = address.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function waitForPing(url: string, timeoutMs: number, logs: string[]): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/ping`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Isolated Next server failed to start at ${url}\nLogs:\n${logs.join("").slice(-3000)}`,
  );
}

describe("Owner Identity Enrollment, Live Revocation & Fail-Closed Guards on Built App", () => {
  let sharedHarness: Awaited<ReturnType<typeof harness>>;
  let browser: Browser;

  const suffix = randomUUID().replaceAll("-", "").slice(0, 14);
  const isolatedAppDb = `aqlan_owner_app_${suffix}`;
  const isolatedProofDb = `aqlan_owner_proof_${suffix}`;
  const storageDir = join(process.cwd(), `.owner-e2e-storage-${suffix}`);
  const clinicSlug = `aqlan-mini-${suffix}`;
  const envSlug = "staging-rehearsal";

  let maintenanceUrl = "";
  let appDbUrl = "";
  let proofBootstrapUrl = "";
  let issuerUrl = "";
  let redeemerUrl = "";
  let issuerRole = "";
  let redeemerRole = "";
  let createdGroupRoles: string[] = [];

  let isolatedPort = 0;
  let isolatedBaseUrl = "";
  let isolatedServer: ChildProcess | null = null;
  const serverLogs: string[] = [];

  const firstAdminCreds = {
    username: "first.admin",
    password: "FirstAdmin#Synthetic1",
    displayName: "المدير الأول المسجّل",
  };
  const drAqlanCreds = {
    username: "dr.aqlan",
    password: "DrAqlan#SyntheticPass1",
    displayName: "د. عقلان الكامل",
  };
  const staffReceptionCreds = {
    username: "desk.staff",
    password: "DeskStaff#Synthetic1",
    displayName: "موظف الاستقبال",
  };

  let firstAdminId = 0;
  let drAqlanId = 0;
  let staffReceptionId = 0;

  async function runIssuerCli(args: string[]) {
    return execFileAsync(
      process.execPath,
      [join(process.cwd(), "scripts", "owner-proof-authority.mjs"), ...args],
      {
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          OWNER_PROOF_ISSUER_URL: issuerUrl,
          OWNER_PROOF_BOOTSTRAP_URL: proofBootstrapUrl,
        },
      },
    );
  }

  async function loginViaHttp(serverBase: string, username: string, password: string) {
    const res = await fetch(`${serverBase}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: serverBase,
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.getSetCookie?.() ?? [])
      .map((entry) => entry.split(";")[0])
      .find((pair) => pair.startsWith("aqlan_flow_session="));
    if (!cookie) throw new Error("Missing session cookie on login");
    return cookie;
  }

  async function isolatedJson(
    cookie: string,
    path: string,
    method: "GET" | "POST" | "PATCH" = "GET",
    body?: unknown,
  ) {
    const headers: Record<string, string> = { Cookie: cookie };
    let payload: string | undefined;
    if (method !== "GET") {
      headers.Origin = isolatedBaseUrl;
      headers["Sec-Fetch-Site"] = "same-origin";
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body ?? {});
    }
    const res = await fetch(`${isolatedBaseUrl}${path}`, {
      method,
      headers,
      body: payload,
      redirect: "manual",
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, json };
  }

  beforeAll(async () => {
    sharedHarness = await harness();

    // Provision two completely separate disposable PostgreSQL databases:
    // 1) isolatedAppDb (clinic schema + synthetic accounts)
    // 2) isolatedProofDb (owner_proof authority only, zero clinic tables)
    const baseDbUrl = new URL(sharedHarness.seeded.dbUrl);
    baseDbUrl.pathname = "/postgres";
    maintenanceUrl = baseDbUrl.toString();

    const adminClient = new Client({ connectionString: maintenanceUrl, ssl: false });
    await adminClient.connect();
    try {
      const { rows: existingRoles } = await adminClient.query<{ rolname: string }>(
        "SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('proof_issuer', 'proof_redeemer', 'proof_custodian')",
      );
      const existingSet = new Set(existingRoles.map((r) => r.rolname));
      createdGroupRoles = [
        "proof_issuer",
        "proof_redeemer",
        "proof_custodian",
      ].filter((r) => !existingSet.has(r));

      await adminClient.query(`CREATE DATABASE ${isolatedAppDb}`);
      await adminClient.query(`CREATE DATABASE ${isolatedProofDb}`);
    } finally {
      await adminClient.end();
    }

    const appUrlObj = new URL(maintenanceUrl);
    appUrlObj.pathname = `/${isolatedAppDb}`;
    appDbUrl = appUrlObj.toString();

    const proofUrlObj = new URL(maintenanceUrl);
    proofUrlObj.pathname = `/${isolatedProofDb}`;
    proofBootstrapUrl = proofUrlObj.toString();

    // Initialize isolated clinic database schema and synthetic accounts.
    // Crucial: first.admin is user #1 (first registered account AND role='admin'),
    // while dr.aqlan is user #2 — proving neither role='admin' nor id=1 grants owner status.
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = appDbUrl;
    const dbMod = await import("../../lib/db");
    await dbMod.resetPoolForTesting();
    await dbMod.ensureSchema();
    await dbMod.resetPoolForTesting();
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;

    const seedClient = new Client({ connectionString: appDbUrl, ssl: false });
    await seedClient.connect();
    try {
      const [firstHash, aqlanHash, deskHash] = await Promise.all([
        hashPassword(firstAdminCreds.password),
        hashPassword(drAqlanCreds.password),
        hashPassword(staffReceptionCreds.password),
      ]);
      const r1 = await seedClient.query<{ id: number }>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ($1, $2, $3, 'admin') RETURNING id`,
        [firstAdminCreds.username, firstAdminCreds.displayName, firstHash],
      );
      firstAdminId = r1.rows[0].id;
      expect(firstAdminId).toBe(1);

      const r2 = await seedClient.query<{ id: number }>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ($1, $2, $3, 'admin') RETURNING id`,
        [drAqlanCreds.username, drAqlanCreds.displayName, aqlanHash],
      );
      drAqlanId = r2.rows[0].id;
      expect(drAqlanId).toBe(2);

      const r3 = await seedClient.query<{ id: number }>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ($1, $2, $3, 'reception') RETURNING id`,
        [staffReceptionCreds.username, staffReceptionCreds.displayName, deskHash],
      );
      staffReceptionId = r3.rows[0].id;
    } finally {
      await seedClient.end();
    }

    // Provision the independent owner_proof authority via the standalone operator CLI.
    const { stdout: provOut } = await execFileAsync(
      process.execPath,
      [
        join(process.cwd(), "scripts", "owner-proof-authority.mjs"),
        "provision-local",
        "--bootstrap-url",
        proofBootstrapUrl,
        "--json",
      ],
      { env: { NODE_ENV: "test", PATH: process.env.PATH } },
    );
    const provisioned = JSON.parse(provOut.trim()) as {
      issuerUrl: string;
      redeemerUrl: string;
      issuerRole: string;
      redeemerRole: string;
    };
    issuerUrl = provisioned.issuerUrl;
    redeemerUrl = provisioned.redeemerUrl;
    issuerRole = provisioned.issuerRole;
    redeemerRole = provisioned.redeemerRole;

    // Start an isolated built Next.js standalone server wired ONLY to OWNER_PROOF_REDEEMER_URL.
    isolatedPort = await findFreePort();
    isolatedBaseUrl = `http://127.0.0.1:${isolatedPort}`;
    rmSync(storageDir, { recursive: true, force: true });

    const serverEntry = join(process.cwd(), ".next", "standalone", "server.js");
    isolatedServer = spawn(process.execPath, [serverEntry], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        PORT: String(isolatedPort),
        HOSTNAME: "127.0.0.1",
        APP_ORIGIN: isolatedBaseUrl,
        CI: "false",
        CLINIC_TIME_ZONE: "Asia/Aden",
        SESSION_SECRET: randomBytes(32).toString("hex"),
        DATABASE_URL: encodePasswordForServer(appDbUrl),
        TEST_DATABASE_URL: encodePasswordForServer(appDbUrl),
        OWNER_PROOF_REDEEMER_URL: encodePasswordForServer(redeemerUrl),
        OWNER_PROOF_CLINIC: clinicSlug,
        OWNER_PROOF_ENVIRONMENT: envSlug,
        DOCUMENTS_DIR: join(storageDir, "documents"),
        DURABLE_STORAGE_ROOT: storageDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    isolatedServer.stdout?.on("data", (chunk) => serverLogs.push(String(chunk)));
    isolatedServer.stderr?.on("data", (chunk) => serverLogs.push(String(chunk)));

    await waitForPing(isolatedBaseUrl, 90_000, serverLogs);

    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
  }, 240_000);

  afterAll(async () => {
    await browser?.close().catch(() => {});

    if (isolatedServer) {
      const proc = isolatedServer;
      proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
          resolve();
        }, 5000);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    rmSync(storageDir, { recursive: true, force: true });

    if (maintenanceUrl) {
      const cleanup = new Client({ connectionString: maintenanceUrl, ssl: false });
      await cleanup.connect().catch(() => {});
      try {
        await cleanup
          .query(`DROP DATABASE IF EXISTS ${isolatedAppDb} WITH (FORCE)`)
          .catch(() => {});
        await cleanup
          .query(`DROP DATABASE IF EXISTS ${isolatedProofDb} WITH (FORCE)`)
          .catch(() => {});
        if (issuerRole && redeemerRole) {
          await cleanup
            .query(`DROP ROLE IF EXISTS ${issuerRole}, ${redeemerRole}`)
            .catch(() => {});
        }
        if (createdGroupRoles.length > 0) {
          await cleanup
            .query(`DROP ROLE IF EXISTS ${createdGroupRoles.join(", ")}`)
            .catch(() => {});
        }
      } finally {
        await cleanup.end().catch(() => {});
      }
    }
  }, 120_000);

  it("allows ordinary login when the proof service is unconfigured while blocking exclusive owner permissions and keeping numbering locked", async () => {
    // Shared security-http server runs WITHOUT OWNER_PROOF_REDEEMER_URL.
    const meRes = await authedGet("/api/auth/me", sharedHarness.sessions.admin);
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { isOwner?: boolean; ownerBindingState?: string };
    expect(meJson.isOwner).toBe(false);
    expect(meJson.ownerBindingState).toBe("unconfigured");

    const ownerStatusRes = await authedGet(
      "/api/settings/owner-identity",
      sharedHarness.sessions.admin,
    );
    expect(ownerStatusRes.status).toBe(200);
    const ownerStatus = (await ownerStatusRes.json()) as {
      state: string;
      isOwner: boolean;
      exclusiveOperationsAllowed: boolean;
      numberingActivationLocked: boolean;
    };
    expect(ownerStatus).toMatchObject({
      state: "unconfigured",
      isOwner: false,
      exclusiveOperationsAllowed: false,
      numberingActivationLocked: true,
    });

    // Exclusive owner operations are blocked when proof service is absent:
    const createAdminRes = await authedMutation(
      "/api/users",
      sharedHarness.sessions.admin,
      "POST",
      JSON.stringify({
        username: "unauth.admin",
        displayName: "مدير غير مصرح",
        password: "Synthetic#Admin9",
        role: "admin",
      }),
    );
    expect(createAdminRes.status).toBe(403);

    // Patient numbering activation route remains locked/unexposed (404 at proxy gate):
    const numberingRes = await authedGet(
      "/api/settings/patient-numbering",
      sharedHarness.sessions.admin,
    );
    expect(numberingRes.status).toBe(404);
    expect(await numberingRes.json()).toEqual({ message: API_ROUTE_UNKNOWN_MESSAGE });
  });

  it("completes end-to-end UI enrollment, rejects wrong/expired/duplicate/other-admin codes, protects bound owner from disable, enforces live revocation on open session, and survives proof DB outage", async () => {
    const aqlanCtx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "ar-YE",
    });
    const otherAdminCtx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "ar-YE",
    });

    try {
      // 1. Ordinary login via built /login UI with Dr. Aqlan's existing account (#2) and First Admin (#1).
      const aqlanPage = await aqlanCtx.newPage();
      await aqlanPage.goto(`${isolatedBaseUrl}/login`);
      await aqlanPage.locator("#username").fill(drAqlanCreds.username);
      await aqlanPage.locator("#password").fill(drAqlanCreds.password);
      const [loginResponse] = await Promise.all([
        aqlanPage.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === "/api/auth/login" &&
            r.request().method() === "POST",
        ),
        aqlanPage.locator("#login-submit-btn").click(),
      ]);
      expect(loginResponse.status()).toBe(200);
      const aqlanCookie = await loginViaHttp(
        isolatedBaseUrl,
        drAqlanCreds.username,
        drAqlanCreds.password,
      );
      const [aqlanCookieName, ...aqlanCookieRest] = aqlanCookie.split("=");
      await aqlanCtx.addCookies([
        {
          name: aqlanCookieName,
          value: aqlanCookieRest.join("="),
          url: isolatedBaseUrl,
        },
      ]);

      const firstAdminCookie = await loginViaHttp(
        isolatedBaseUrl,
        firstAdminCreds.username,
        firstAdminCreds.password,
      );
      expect(aqlanCookie).toBeTruthy();

      // Neither First Admin (id=1, role=admin) nor Dr. Aqlan (id=2, role=admin) has owner status before enrollment.
      expect((await isolatedJson(firstAdminCookie, "/api/auth/me")).json.isOwner).toBe(false);
      expect((await isolatedJson(aqlanCookie, "/api/auth/me")).json.isOwner).toBe(false);
      expect(
        (
          await isolatedJson(firstAdminCookie, `/api/users/${drAqlanId}`, "PATCH", {
            isActive: false,
          })
        ).status,
      ).toBe(403);

      // 2. Open Arabic Settings card and verify RTL + 390px mobile responsiveness.
      await aqlanPage.goto(`${isolatedBaseUrl}/settings`);
      const card = aqlanPage.getByTestId("owner-identity-card");
      await card.waitFor({ state: "visible" });
      expect(await card.getByTestId("owner-identity-state-badge").textContent()).toContain(
        "غير مرتبطة بعد",
      );

      await aqlanPage.setViewportSize({ width: 390, height: 844 });
      expect(
        await aqlanPage.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await aqlanPage.setViewportSize({ width: 1280, height: 900 });

      const descriptor = (
        await card.getByTestId("owner-enrollment-target").textContent()
      )?.trim();
      expect(descriptor).toMatch(/^aqlan-owner-target:v1:/);
      const parts = descriptor!.split(":");
      const credVersion = parts[parts.length - 1];

      // 3. Reject code issued for a second environment (`production-other`).
      const { stdout: wrongEnvOut } = await runIssuerCli([
        "issue",
        "--clinic",
        clinicSlug,
        "--environment",
        "production-other",
        "--account-id",
        String(drAqlanId),
        "--credential-version",
        credVersion,
        "--code-only",
      ]);
      const wrongEnvCode = wrongEnvOut.trim();
      expect(wrongEnvCode).toMatch(/^[0-9a-f]{64}$/);

      await card.getByTestId("owner-enrollment-code-input").fill(wrongEnvCode);
      await card.getByTestId("owner-enrollment-submit").click();
      await card.getByTestId("owner-identity-error").waitFor({ state: "visible" });
      expect((await isolatedJson(aqlanCookie, "/api/auth/me")).json.isOwner).toBe(false);

      // 4. Reject expired code (--ttl 1).
      const { stdout: expiredOut } = await runIssuerCli([
        "issue",
        "--target",
        descriptor!,
        "--ttl",
        "1",
        "--code-only",
      ]);
      const expiredCode = expiredOut.trim();
      await new Promise((r) => setTimeout(r, 1300));

      await card.getByTestId("owner-enrollment-code-input").fill(expiredCode);
      await card.getByTestId("owner-enrollment-submit").click();
      await card.getByTestId("owner-identity-error").waitFor({ state: "visible" });
      expect((await isolatedJson(aqlanCookie, "/api/auth/me")).json.isOwner).toBe(false);

      // 5. Issue valid 60s code via independent CLI; prove First Admin (#1) is rejected without consuming it!
      const { stdout: validOut } = await runIssuerCli([
        "issue",
        "--target",
        descriptor!,
        "--ttl",
        "60",
        "--code-only",
      ]);
      const genuineCode = validOut.trim();
      expect(genuineCode).toMatch(/^[0-9a-f]{64}$/);

      const [cookieName, ...cookieRest] = firstAdminCookie.split("=");
      await otherAdminCtx.addCookies([
        { name: cookieName, value: cookieRest.join("="), url: isolatedBaseUrl },
      ]);
      const otherAdminPage = await otherAdminCtx.newPage();
      await otherAdminPage.goto(`${isolatedBaseUrl}/settings`);
      const otherCard = otherAdminPage.getByTestId("owner-identity-card");
      await otherCard.waitFor({ state: "visible" });
      await otherCard.getByTestId("owner-enrollment-code-input").fill(genuineCode);
      await otherCard.getByTestId("owner-enrollment-submit").click();
      await otherCard.getByTestId("owner-identity-error").waitFor({ state: "visible" });
      expect((await isolatedJson(firstAdminCookie, "/api/auth/me")).json.isOwner).toBe(false);

      // 6. Dr. Aqlan redeems the genuine code from the Arabic card in /settings!
      await card.getByTestId("owner-enrollment-code-input").fill(genuineCode);
      await card.getByTestId("owner-enrollment-submit").click();
      await card.getByTestId("owner-identity-success").waitFor({ state: "visible" });
      expect(await card.getByTestId("owner-identity-state-badge").textContent()).toContain(
        "مفعّلة لهذا الحساب",
      );
      expect((await isolatedJson(aqlanCookie, "/api/auth/me")).json.isOwner).toBe(true);

      // 7. Reject duplicate/reused code and verify raw code never appears in logs or DB audits!
      const replayRes = await isolatedJson(
        aqlanCookie,
        "/api/settings/owner-identity",
        "POST",
        { code: genuineCode },
      );
      expect(replayRes.status).toBe(403);

      const combinedLogs = serverLogs.join("");
      for (const secretCode of [wrongEnvCode, expiredCode, genuineCode]) {
        expect(combinedLogs.includes(secretCode)).toBe(false);
      }
      const auditCheckClient = new Client({ connectionString: appDbUrl, ssl: false });
      await auditCheckClient.connect();
      try {
        const { rows: appAudit } = await auditCheckClient.query(
          "SELECT * FROM audit_log WHERE action LIKE 'owner_identity.%'",
        );
        expect(appAudit.length).toBeGreaterThanOrEqual(2);
        const appAuditText = JSON.stringify(appAudit);
        for (const secretCode of [wrongEnvCode, expiredCode, genuineCode, credVersion]) {
          expect(appAuditText.includes(secretCode)).toBe(false);
        }
      } finally {
        await auditCheckClient.end();
      }

      // 8. Prove bound owner CAN execute exclusive owner operations while the OTHER admin CANNOT disable or edit the bound owner!
      const resetStaffPwd = await isolatedJson(
        aqlanCookie,
        `/api/users/${staffReceptionId}`,
        "PATCH",
        { password: "UpdatedByOwner#123" },
      );
      expect(resetStaffPwd.status).toBe(200);

      for (const forbiddenBody of [
        { isActive: false },
        { password: "HijackOwnerPassword#1" },
        { role: "reception" },
        { displayName: "محاولة تعديل المالك" },
      ]) {
        const attempt = await isolatedJson(
          firstAdminCookie,
          `/api/users/${drAqlanId}`,
          "PATCH",
          forbiddenBody,
        );
        expect(attempt.status).toBe(403);
      }

      // Even the bound owner cannot self-disable while bound:
      const selfDisable = await isolatedJson(
        aqlanCookie,
        `/api/users/${drAqlanId}`,
        "PATCH",
        { isActive: false },
      );
      expect(selfDisable.status).toBe(403);

      // Verify First Admin's /settings card shows "مرتبطة بحساب آخر" without leaking owner ID/secrets.
      await otherCard.getByTestId("owner-identity-refresh").click();
      await expect
        .poll(async () => otherCard.getByTestId("owner-identity-state-badge").textContent())
        .toContain("مرتبطة بحساب آخر");

      // 9. Out-of-band revocation takes effect IMMEDIATELY on Dr. Aqlan's ALREADY-OPEN browser session!
      await runIssuerCli([
        "revoke",
        "--clinic",
        clinicSlug,
        "--environment",
        envSlug,
      ]);

      // Without logging out or changing cookies, exclusive owner operations are immediately denied (403):
      const postRevokeExclusive = await isolatedJson(
        aqlanCookie,
        `/api/users/${staffReceptionId}`,
        "PATCH",
        { password: "AfterRevoke#Denied1" },
      );
      expect(postRevokeExclusive.status).toBe(403);
      expect((await isolatedJson(aqlanCookie, "/api/auth/me")).json.isOwner).toBe(false);

      // Refreshing the open Settings card immediately shows unbound state while normal clinic session stays valid!
      await card.getByTestId("owner-identity-refresh").click();
      await expect
        .poll(async () => card.getByTestId("owner-identity-state-badge").textContent())
        .toContain("غير مرتبطة بعد");
      expect((await isolatedJson(aqlanCookie, "/api/settings")).status).toBe(200);

      // 10. Simulate complete outage/absence of the proof service while the built app is running:
      // Drop the proof database completely -> prove ordinary login STILL succeeds, while exclusive owner actions & account mutations fail closed!
      const dropClient = new Client({ connectionString: maintenanceUrl, ssl: false });
      await dropClient.connect();
      try {
        await dropClient.query(`DROP DATABASE ${isolatedProofDb} WITH (FORCE)`);
      } finally {
        await dropClient.end();
      }

      // Brand-new ordinary login succeeds seamlessly despite proof DB being completely gone!
      const freshLoginDuringOutage = await loginViaHttp(
        isolatedBaseUrl,
        drAqlanCreds.username,
        drAqlanCreds.password,
      );
      const meDuringOutage = await isolatedJson(freshLoginDuringOutage, "/api/auth/me");
      expect(meDuringOutage.status).toBe(200);
      expect(meDuringOutage.json.isOwner).toBe(false);
      expect(meDuringOutage.json.ownerBindingState).toBe("unreachable");

      // Settings card reports unreachable state cleanly without crashing:
      await card.getByTestId("owner-identity-refresh").click();
      await expect
        .poll(async () => card.getByTestId("owner-identity-state-badge").textContent())
        .toContain("خدمة الإثبات غير متاحة حاليًا");

      // Exclusive owner operations and user mutations fail closed during proof outage:
      expect(
        (
          await isolatedJson(freshLoginDuringOutage, "/api/users", "POST", {
            username: "during.outage",
            displayName: "أثناء الانقطاع",
            password: "Outage#Denied123",
            role: "admin",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await isolatedJson(firstAdminCookie, `/api/users/${drAqlanId}`, "PATCH", {
            isActive: false,
          })
        ).status,
      ).toBe(403);
    } finally {
      await aqlanCtx.close();
      await otherAdminCtx.close();
    }
  }, 180_000);
});
