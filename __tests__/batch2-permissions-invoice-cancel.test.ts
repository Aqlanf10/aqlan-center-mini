import net from "node:net";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/lib/auth";

const execFileAsync = promisify(execFile);

let activeCookieToken: string | null = null;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === SESSION_COOKIE && activeCookieToken
        ? { name: SESSION_COOKIE, value: activeCookieToken }
        : undefined,
  }),
  headers: async () => new Headers(),
}));

interface IsolatedPgServer {
  readonly port: number;
  readonly url: string;
  stop(): Promise<void>;
}

function buildParameterStatus(key: string, value: string): Buffer {
  const k = Buffer.from(`${key}\0`, "utf8");
  const v = Buffer.from(`${value}\0`, "utf8");
  const buf = Buffer.alloc(1 + 4 + k.length + v.length);
  buf[0] = 0x53;
  buf.writeInt32BE(4 + k.length + v.length, 1);
  k.copy(buf, 5);
  v.copy(buf, 5 + k.length);
  return buf;
}

function buildStartupResponse(): Buffer {
  const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]);
  const params = Buffer.concat([
    buildParameterStatus("server_version", "16.4 (isolated batch2)"),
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

function parseStartupUser(packet: Buffer): string {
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

async function startIsolatedPgServer(
  dbLabel: string,
  honorSessionRole: boolean,
): Promise<IsolatedPgServer> {
  const pglite = new PGlite();
  await pglite.waitReady;

  let queue: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const sockets = new Set<net.Socket>();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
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

    socket.on("data", (chunk: Buffer) => {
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

        void enqueue(async () => {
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

  const port = await new Promise<number>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
    server.on("error", reject);
  });

  return {
    port,
    url: `postgresql://postgres:local@127.0.0.1:${port}/${dbLabel}?sslmode=disable`,
    async stop() {
      stopped = true;
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pglite.close().catch(() => {});
    },
  };
}

async function withSessionToken<T>(token: string | null, fn: () => Promise<T>): Promise<T> {
  const prev = activeCookieToken;
  activeCookieToken = token;
  try {
    return await fn();
  } finally {
    activeCookieToken = prev;
  }
}

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const receptionistRevision = async (id: number) => (await (await import("@/lib/db")).listUsers())
  .find((account) => account.id === id)?.receptionPermissionRevision;

describe("Batch 2 — Owner clinician link, protected owner account, and mistaken invoice cancellation", () => {
  const suffix = randomBytes(4).toString("hex");
  const clinicSlug = `aqlan-b2-${suffix}`;
  const envSlug = "batch2-integration";
  const savedEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    SESSION_SECRET: process.env.SESSION_SECRET,
    OWNER_PROOF_REDEEMER_URL: process.env.OWNER_PROOF_REDEEMER_URL,
    OWNER_PROOF_CLINIC: process.env.OWNER_PROOF_CLINIC,
    OWNER_PROOF_ENVIRONMENT: process.env.OWNER_PROOF_ENVIRONMENT,
  };

  let appServer: IsolatedPgServer | null = null;
  let proofServer: IsolatedPgServer | null = null;
  let provisionedRedeemerUrl = "";
  let provisionedIssuerUrl = "";

  let ownerUserId = 0;
  let receptionUserId = 0;
  let ownerToken = "";
  let otherAdminToken = "";
  let receptionToken = "";

  const cliPath = path.resolve(process.cwd(), "scripts", "owner-proof-authority.mjs");

  const runIssuerCli = async (args: string[]): Promise<string> => {
    const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_OPTIONS: "--max-old-space-size=256",
        OWNER_PROOF_ISSUER_URL: provisionedIssuerUrl,
      },
    });
    return stdout.trim();
  };

  beforeAll(async () => {
    appServer = await startIsolatedPgServer(`aqlan_b2_app_${suffix}`, false);
    proofServer = await startIsolatedPgServer(`aqlan_b2_proof_${suffix}`, true);

    const { stdout: provOut } = await execFileAsync(
      process.execPath,
      [cliPath, "provision-local", "--bootstrap-url", proofServer.url, "--json"],
      {
        cwd: process.cwd(),
        env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=256" },
      },
    );
    const provisioned = JSON.parse(provOut.trim()) as {
      ok: boolean;
      redeemerUrl: string;
      issuerUrl: string;
    };
    expect(provisioned.ok).toBe(true);
    provisionedRedeemerUrl = provisioned.redeemerUrl;
    provisionedIssuerUrl = provisioned.issuerUrl;

    process.env.DATABASE_URL = appServer.url;
    process.env.TEST_DATABASE_URL = appServer.url;
    process.env.SESSION_SECRET = "b2-session-secret-key-for-isolated-verification-20261130";
    process.env.OWNER_PROOF_REDEEMER_URL = provisionedRedeemerUrl;
    process.env.OWNER_PROOF_CLINIC = clinicSlug;
    process.env.OWNER_PROOF_ENVIRONMENT = envSlug;

    const { ensureSchema, findUserByUsername, getPool, resetPoolForTesting } = await import(
      "@/lib/db"
    );
    const {
      SESSION_DURATION_MS,
      createSessionToken,
      hashPassword,
      sessionCredentialVersion,
    } = await import("@/lib/auth");
    const { resetOwnerProofPoolForTesting } = await import("@/lib/owner-proof-runtime");

    await resetPoolForTesting();
    await resetOwnerProofPoolForTesting();
    await ensureSchema();

    const otherHash = await hashPassword("OtherAdmin#Pass1");
    const ownerHash = await hashPassword("DrAqlan#Pass1234");
    const receptionHash = await hashPassword("Reception#Pass12");

    await getPool().query(
      `INSERT INTO users (username, display_name, password_hash, role, permissions)
       VALUES
         ($1, $2, $3, 'admin', NULL),
         ($4, $5, $6, 'admin', NULL),
         ($7, $8, $9, 'reception', $10)`,
      [
        "other.admin",
        "مدير إداري آخر",
        otherHash,
        "dr.aqlan",
        "د. عقلان الكامل",
        ownerHash,
        "desk.staff",
        "موظف الاستقبال",
        receptionHash,
        JSON.stringify({ canCollectPayments: true, canPrintOwnReceipts: true }),
      ],
    );

    const otherUser = (await findUserByUsername("other.admin"))!;
    const ownerUser = (await findUserByUsername("dr.aqlan"))!;
    const receptionUser = (await findUserByUsername("desk.staff"))!;

    ownerUserId = ownerUser.id;
    receptionUserId = receptionUser.id;

    const expiresAt = Date.now() + SESSION_DURATION_MS;

    // Single signed login tokens per account — never re-minted during tests so
    // same-session live evaluation is proven end-to-end.
    otherAdminToken = createSessionToken({
      userId: otherUser.id,
      username: otherUser.username,
      role: "admin",
      expiresAt,
      partyId: null,
      credentialVersion: sessionCredentialVersion(otherUser.passwordHash),
    });
    ownerToken = createSessionToken({
      userId: ownerUser.id,
      username: ownerUser.username,
      role: "admin",
      expiresAt,
      partyId: null,
      credentialVersion: sessionCredentialVersion(ownerUser.passwordHash),
    });
    receptionToken = createSessionToken({
      userId: receptionUser.id,
      username: receptionUser.username,
      role: "reception",
      expiresAt,
      partyId: null,
      credentialVersion: sessionCredentialVersion(receptionUser.passwordHash),
    });
  }, 60_000);

  afterAll(async () => {
    const { resetPoolForTesting } = await import("@/lib/db");
    const { resetOwnerProofPoolForTesting } = await import("@/lib/owner-proof-runtime");
    await resetOwnerProofPoolForTesting();
    await resetPoolForTesting();
    if (proofServer) await proofServer.stop();
    if (appServer) await appServer.stop();

    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }, 30_000);

  it("(a) links the bound Owner account to an active doctor profile under the same login and password with strict same-session schedule isolation", async () => {
    const { GET: getOwnerIdentity, POST: postOwnerIdentity } = await import(
      "@/app/api/settings/owner-identity/route"
    );
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { GET: getMe } = await import("@/app/api/auth/me/route");
    const { GET: getMine } = await import("@/app/api/appointments/mine/route");
    const { clinicalCapabilityOf } = await import("@/lib/clinical-identity");
    const { getPool, findUserByUsername } = await import("@/lib/db");
    const { verifyPassword } = await import("@/lib/auth");

    const { rows: [docA] } = await getPool().query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('د. عقلان الكامل', 'doctor', TRUE) RETURNING id",
    );
    const { rows: [docB] } = await getPool().query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('د. سارة أحمد', 'doctor', TRUE) RETURNING id",
    );
    const { rows: [inactiveDoc] } = await getPool().query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('د. غير نشط', 'doctor', FALSE) RETURNING id",
    );
    const { rows: [patA] } = await getPool().query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-DOC-A', 'مريض د. عقلان الحصري', '777000101') RETURNING id",
    );
    const { rows: [patB] } = await getPool().query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-DOC-B', 'مريض طبيب آخر', '777000102') RETURNING id",
    );
    const { rows: [patUnassigned] } = await getPool().query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-DOC-NONE', 'مريض غير معين', '777000103') RETURNING id",
    );
    await getPool().query(
      `INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, note, status)
       VALUES
         ($1, $2, (NOW() AT TIME ZONE 'Asia/Aden')::date, '09:00', 'جلسة تقويم المالك', 'booked'),
         ($3, $4, (NOW() AT TIME ZONE 'Asia/Aden')::date, '10:00', 'جلسة طبيب آخر', 'booked'),
         ($5, NULL, (NOW() AT TIME ZONE 'Asia/Aden')::date, '11:00', 'موعد بلا طبيب', 'booked')`,
      [patA.id, docA.id, patB.id, docB.id, patUnassigned.id],
    );

    const usersBefore = Number(
      (await getPool().query<{ c: string }>("SELECT COUNT(*)::text AS c FROM users")).rows[0].c,
    );

    await withSessionToken(ownerToken, async () => {
      // Before binding & before clinician link: not owner, no clinical capability
      const meBefore = await (await getMe()).json();
      expect(meBefore.isOwner).toBe(false);
      expect(meBefore.clinicalCapability).toBe(false);
      expect(meBefore.doctorPartyId).toBeNull();

      const mineBefore = await getMine(new Request("http://127.0.0.1/api/appointments/mine"));
      expect(mineBefore.status).toBe(403);

      // Inspect target descriptor and redeem one-time owner enrollment code
      const statusRes = await getOwnerIdentity();
      expect(statusRes.status).toBe(200);
      const statusJson = await statusRes.json();
      expect(statusJson.state).toBe("unbound");
      const descriptor = String(statusJson.enrollmentTarget.descriptor);

      const code = await runIssuerCli(["issue", "--target", descriptor, "--ttl", "60", "--code-only"]);
      const redeemRes = await postOwnerIdentity(
        jsonRequest("http://127.0.0.1/api/settings/owner-identity", "POST", { code }),
      );
      expect(redeemRes.status).toBe(200);
      const redeemedJson = await redeemRes.json();
      expect(redeemedJson.state).toBe("bound_self");

      // Inactive doctor party must be rejected cleanly (404) without changing users.party_id
      const inactiveLinkRes = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: inactiveDoc.id,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(inactiveLinkRes.status).toBe(404);
      expect((await findUserByUsername("dr.aqlan"))?.partyId ?? null).toBeNull();

      // Link active doctor profile to the bound Owner via /api/users/[id]
      const linkRes = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: docA.id,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(linkRes.status).toBe(200);
      const linkedUser = await linkRes.json();
      expect(linkedUser.partyId).toBe(docA.id);
      expect(linkedUser.partyName).toBe("د. عقلان الكامل");

      // Same session token (no re-login, no second account, no second password) now acts as both Owner and Clinician!
      const meAfter = await (await getMe()).json();
      expect(meAfter.isOwner).toBe(true);
      expect(meAfter.ownerBindingState).toBe("bound_self");
      expect(meAfter.doctorPartyId).toBe(docA.id);
      expect(meAfter.clinicalCapability).toBe(true);

      const cap = clinicalCapabilityOf({ role: "admin", doctorPartyId: docA.id });
      expect(cap.ok).toBe(true);
      expect(cap.partyId).toBe(docA.id);

      const mineAfter = await getMine(new Request("http://127.0.0.1/api/appointments/mine"));
      expect(mineAfter.status).toBe(200);
      const minePayload = await mineAfter.json();
      expect(Array.isArray(minePayload.appointments)).toBe(true);
      const mineNames = (minePayload.appointments as Array<{ patientName: string }>).map((a) => a.patientName);
      expect(mineNames).toEqual(["مريض د. عقلان الحصري"]);
      expect(mineNames).not.toContain("مريض طبيب آخر");
      expect(mineNames).not.toContain("مريض غير معين");
    });

    // Confirm zero extra user accounts created and original password unchanged
    const usersAfter = Number(
      (await getPool().query<{ c: string }>("SELECT COUNT(*)::text AS c FROM users")).rows[0].c,
    );
    expect(usersAfter).toBe(usersBefore);
    const liveOwner = (await findUserByUsername("dr.aqlan"))!;
    expect(liveOwner.role).toBe("admin");
    expect(liveOwner.partyId).toBe(docA.id);
    expect(await verifyPassword("DrAqlan#Pass1234", liveOwner.passwordHash)).toBe(true);
  });

  it("(b) blocks any other admin from disabling the Owner account, altering its clinician link/role/password/permissions, or granting mistaken-invoice cancellation", async () => {
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { PATCH: patchStaff } = await import("@/app/api/hr/staff/[id]/route");
    const { findUserByUsername, getPool } = await import("@/lib/db");

    const ownerBefore = (await findUserByUsername("dr.aqlan"))!;
    const staffRow = await getPool().query<{ id: number }>(
      "INSERT INTO hr_staff (full_name, user_id, created_by) VALUES ('د. عقلان الكامل', $1, 'dr.aqlan') RETURNING id",
      [ownerUserId],
    );
    const ownerStaffId = staffRow.rows[0].id;

    const deniedCountBefore = Number(
      (
        await getPool().query<{ c: string }>(
          "SELECT COUNT(*)::text AS c FROM audit_log WHERE action = 'user.protected_owner.denied'",
        )
      ).rows[0].c,
    );

    await withSessionToken(otherAdminToken, async () => {
      // 1. Disable Owner
      const resDisable = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", { isActive: false }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(resDisable.status).toBe(403);

      // 2. Demote Owner role
      const resDemote = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", { role: "reception" }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(resDemote.status).toBe(403);

      // 3. Reset Owner password
      const resPassword = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          password: "OtherAdminTakeover#99",
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(resPassword.status).toBe(403);

      // 4. Unlink Owner's doctor profile via /api/users/[id]
      const resUnlink = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: null,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(resUnlink.status).toBe(403);

      // 5. Modify Owner's permissions
      const resOwnerPerms = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          permissions: { canCancelMistakenInvoices: true },
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(resOwnerPerms.status).toBe(403);

      // 6. Unlink Owner via /api/hr/staff/[id]
      const resHrUnlink = await patchStaff(
        jsonRequest(`http://127.0.0.1/api/hr/staff/${ownerStaffId}`, "PATCH", {
          action: "unlink_user",
          reason: "محاولة فك ربط حساب المالك من شؤون الموظفين",
        }),
        { params: Promise.resolve({ id: String(ownerStaffId) }) },
      );
      expect(resHrUnlink.status).toBe(403);

      // 7. Attempt by non-owner admin to grant canCancelMistakenInvoices to Receptionist
      const resGrantByOtherAdmin = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
          permissions: {
            canCollectPayments: true,
            canPrintOwnReceipts: true,
            canCancelMistakenInvoices: true,
          },
        }),
        { params: Promise.resolve({ id: String(receptionUserId) }) },
      );
      expect(resGrantByOtherAdmin.status).toBe(403);
    });

    // Also verify even bound Owner himself cannot accidentally disable his own bound account
    await withSessionToken(ownerToken, async () => {
      const selfDisable = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", { isActive: false }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(selfDisable.status).toBe(403);
    });

    const ownerAfter = (await findUserByUsername("dr.aqlan"))!;
    expect(ownerAfter.isActive).toBe(true);
    expect(ownerAfter.role).toBe("admin");
    expect(ownerAfter.partyId).toBe(ownerBefore.partyId);
    expect(ownerAfter.passwordHash).toBe(ownerBefore.passwordHash);

    const receptionAfter = (await findUserByUsername("desk.staff"))!;
    expect(receptionAfter.permissions?.canCancelMistakenInvoices).toBe(false);

    const deniedCountAfter = Number(
      (
        await getPool().query<{ c: string }>(
          "SELECT COUNT(*)::text AS c FROM audit_log WHERE action = 'user.protected_owner.denied'",
        )
      ).rows[0].c,
    );
    expect(deniedCountAfter - deniedCountBefore).toBeGreaterThanOrEqual(7);
  });

  it("(b2) revokes clinical view immediately on unlink in same session while keeping bound Owner protected against other admins", async () => {
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { GET: getMe } = await import("@/app/api/auth/me/route");
    const { GET: getMine } = await import("@/app/api/appointments/mine/route");
    const { findUserByUsername } = await import("@/lib/db");

    const { createSessionToken, sessionCredentialVersion } = await import("@/lib/auth");
    const linkedOwner = (await findUserByUsername("dr.aqlan"))!;
    const ownerLinkedPartyId = linkedOwner.partyId;
    expect(ownerLinkedPartyId).toBeGreaterThan(0);
    // Match the claim issued when the existing, already-linked Owner signs in.
    // This token remains unchanged during unlink; live state must take precedence.
    const linkedLoginToken = createSessionToken({
      userId: linkedOwner.id, username: linkedOwner.username, role: "admin",
      expiresAt: Date.now() + 60_000, partyId: ownerLinkedPartyId,
      credentialVersion: sessionCredentialVersion(linkedOwner.passwordHash),
    });
    await withSessionToken(linkedLoginToken, async () => {
      const endpoint = `http://127.0.0.1/api/users/${ownerUserId}`;
      for (const invalid of [
        {}, { partyId: "" }, { partyId: String(ownerLinkedPartyId) },
        { partyId: 0 }, { partyId: -1 }, { partyId: 1.5 },
        { partyId: Number.MAX_SAFE_INTEGER + 1 }, { partyId: true }, { partyId: {} }, { partyId: [] },
      ]) {
        const denied = await patchUser(
          jsonRequest(endpoint, "PATCH", { action: "link_doctor", ...invalid }),
          { params: Promise.resolve({ id: String(ownerUserId) }) },
        );
        expect(denied.status).toBe(400);
        expect((await findUserByUsername("dr.aqlan"))!.partyId).toBe(ownerLinkedPartyId);
      }
      expect((await getMine(new Request("http://127.0.0.1/api/appointments/mine"))).status).toBe(200);
      const unlinkRes = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: null,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(unlinkRes.status).toBe(200);

      const meUnlinked = await (await getMe()).json();
      expect(meUnlinked.isOwner).toBe(true);
      expect(meUnlinked.doctorPartyId).toBeNull();
      expect(meUnlinked.clinicalCapability).toBe(false);

      const mineUnlinked = await getMine(new Request("http://127.0.0.1/api/appointments/mine"));
      expect(mineUnlinked.status).toBe(403);
    });

    await withSessionToken(otherAdminToken, async () => {
      const disableUnlinked = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", { isActive: false }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(disableUnlinked.status).toBe(403);

      const linkByOtherAdmin = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: ownerLinkedPartyId,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(linkByOtherAdmin.status).toBe(403);
    });

    // Re-link so later outage check verifies link_doctor fails closed too
    await withSessionToken(ownerToken, async () => {
      const relink = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
          action: "link_doctor",
          partyId: ownerLinkedPartyId,
        }),
        { params: Promise.resolve({ id: String(ownerUserId) }) },
      );
      expect(relink.status).toBe(200);
    });
  });

  it("(c) fails closed (503) on user/permission mutations when owner_proof DB is unreachable while keeping ordinary login working", async () => {
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { GET: getMe } = await import("@/app/api/auth/me/route");
    const { findUserByUsername } = await import("@/lib/db");
    const { verifyPassword } = await import("@/lib/auth");
    const { resetOwnerProofPoolForTesting } = await import("@/lib/owner-proof-runtime");

    // Reserve and immediately close a loopback port to guarantee instant ECONNREFUSED
    const deadPort = await new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const addr = s.address();
        const p = typeof addr === "object" && addr ? addr.port : 0;
        s.close(() => resolve(p));
      });
      s.on("error", reject);
    });

    process.env.OWNER_PROOF_REDEEMER_URL = `postgresql://proof_redeemer:dead@127.0.0.1:${deadPort}/dead?sslmode=disable`;
    await resetOwnerProofPoolForTesting();

    try {
      await withSessionToken(ownerToken, async () => {
        const mutRes = await patchUser(
          jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
            permissions: { canCancelMistakenInvoices: true },
          }),
          { params: Promise.resolve({ id: String(receptionUserId) }) },
        );
        expect(mutRes.status).toBe(503);

        const linkRes = await patchUser(
          jsonRequest(`http://127.0.0.1/api/users/${ownerUserId}`, "PATCH", {
            action: "link_doctor",
            partyId: null,
          }),
          { params: Promise.resolve({ id: String(ownerUserId) }) },
        );
        expect(linkRes.status).toBe(503);

        // Ordinary session & login check still succeed cleanly
        const meRes = await getMe();
        expect(meRes.status).toBe(200);
        const meJson = await meRes.json();
        expect(meJson.isOwner).toBe(false);
        expect(meJson.ownerBindingState).toBe("unreachable");
      });

      const userForLogin = await findUserByUsername("dr.aqlan");
      expect(userForLogin).not.toBeNull();
      expect(await verifyPassword("DrAqlan#Pass1234", userForLogin!.passwordHash)).toBe(true);
    } finally {
      process.env.OWNER_PROOF_REDEEMER_URL = provisionedRedeemerUrl;
      await resetOwnerProofPoolForTesting();
    }
  });

  it("(d) enforces live grant & revoke of canCancelMistakenInvoices in the SAME Receptionist session with mandatory reason, preserved records, and atomic audit", async () => {
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { GET: getInvoiceRoute, PATCH: patchInvoiceRoute } = await import(
      "@/app/api/invoices/[id]/route"
    );
    const { GET: getPatientLedger } = await import("@/app/api/patients/[id]/ledger/route");
    const { getPool } = await import("@/lib/db");

    const { rows: [pRow] } = await getPool().query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name, phone) VALUES ('B2-PAT-SESSION', 'مريض اختبار الجلسة', '777100200') RETURNING id",
    );
    const patientId = pRow.id;

    const createMistakenOpenInvoice = async (invNo: string, amountMinor: number) => {
      const { rows: [inv] } = await getPool().query<{ id: number }>(
        `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency, status, created_at)
         VALUES ($1, $2, $3, 0, 'YER', 'open', '2026-06-10T10:00:00Z') RETURNING id`,
        [invNo, patientId, amountMinor],
      );
      await getPool().query(
        `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price_minor, total_minor)
         VALUES ($1, 'فحص أولي مسجل بالخطأ', 1, $2, $2)`,
        [inv.id, amountMinor],
      );
      return inv.id;
    };

    const inv1 = await createMistakenOpenInvoice("B2-INV-OPEN-1", 25_000);
    const inv2 = await createMistakenOpenInvoice("B2-INV-OPEN-2", 15_000);

    // 1. Before grant: Receptionist (and even ungranted Admin) gets 403
    await withSessionToken(receptionToken, async () => {
      const ledgerBefore = await (
        await getPatientLedger(
          new Request(`http://127.0.0.1/api/patients/${patientId}/ledger?view=account`),
          { params: Promise.resolve({ id: String(patientId) }) },
        )
      ).json();
      expect(ledgerBefore.canCancelMistakenInvoices).toBe(false);
      expect(ledgerBefore.balances.YER.dueMinor).toBe(40_000);

      const revDenied = await getInvoiceRoute(
        new Request(`http://127.0.0.1/api/invoices/${inv1}?view=cancellation`),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(revDenied.status).toBe(403);

      const cancelDenied = await patchInvoiceRoute(
        jsonRequest(`http://127.0.0.1/api/invoices/${inv1}`, "PATCH", {
          status: "cancelled",
          reason: "محاولة قبل منح الصلاحية",
          confirmed: true,
        }),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(cancelDenied.status).toBe(403);
    });

    // Also verify default false for other.admin (role=admin does NOT automatically grant cancellation)
    await withSessionToken(otherAdminToken, async () => {
      const adminDenied = await patchInvoiceRoute(
        jsonRequest(`http://127.0.0.1/api/invoices/${inv1}`, "PATCH", {
          status: "cancelled",
          reason: "مدير بلا إذن إلغاء الفاتورة",
          confirmed: true,
        }),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(adminDenied.status).toBe(403);
    });

    // 2. Verified Owner grants canCancelMistakenInvoices to Receptionist from Settings
    await withSessionToken(ownerToken, async () => {
      const revision = await receptionistRevision(receptionUserId);
      const db = await import("@/lib/db");
      const precondition = await db.readReceptionPermissionsPrecondition(receptionUserId, revision);
      expect(precondition).not.toBeNull();
      const grantRes = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
          receptionPermissionRevision: revision,
          permissions: {
            canCollectPayments: true,
            canPrintOwnReceipts: true,
            canCancelMistakenInvoices: true,
          },
        }),
        { params: Promise.resolve({ id: String(receptionUserId) }) },
      );
      expect(grantRes.status).toBe(200);
      const stale = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
          receptionPermissionRevision: revision,
          permissions: { canCollectPayments: true, canPrintOwnReceipts: true, canCancelMistakenInvoices: false },
        }),
        { params: Promise.resolve({ id: String(receptionUserId) }) },
      );
      expect(stale.status).toBe(409);
      expect(await db.updateUser(receptionUserId, {
        permissions: { ...((await db.listUsers()).find((u) => u.id === receptionUserId)!.permissions!), canCancelMistakenInvoices: false },
        receptionPermissionsPrecondition: precondition!,
      })).toBeNull();
    });

    // 3. In the EXACT SAME Receptionist session (no re-login!):
    await withSessionToken(receptionToken, async () => {
      const ledgerGranted = await (
        await getPatientLedger(
          new Request(`http://127.0.0.1/api/patients/${patientId}/ledger?view=account`),
          { params: Promise.resolve({ id: String(patientId) }) },
        )
      ).json();
      expect(ledgerGranted.canCancelMistakenInvoices).toBe(true);

      const reviewRes = await getInvoiceRoute(
        new Request(`http://127.0.0.1/api/invoices/${inv1}?view=cancellation`),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(reviewRes.status).toBe(200);
      const reviewJson = await reviewRes.json();
      expect(reviewJson.canCancel).toBe(true);
      expect(reviewJson.guidance).toBeNull();

      // Mandatory reason check (< 3 chars rejected with 400)
      const shortReasonRes = await patchInvoiceRoute(
        jsonRequest(`http://127.0.0.1/api/invoices/${inv1}`, "PATCH", {
          status: "cancelled",
          reason: "خ",
          confirmed: true,
        }),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(shortReasonRes.status).toBe(400);

      // Valid cancellation with mandatory reason
      const cancelRes = await patchInvoiceRoute(
        jsonRequest(`http://127.0.0.1/api/invoices/${inv1}`, "PATCH", {
          status: "cancelled",
          reason: "صدرت الفاتورة بالخطأ لمريض آخر قبل أي سداد",
          confirmed: true,
        }),
        { params: Promise.resolve({ id: String(inv1) }) },
      );
      expect(cancelRes.status).toBe(200);
      const cancelJson = await cancelRes.json();
      expect(cancelJson).toMatchObject({
        id: inv1,
        invoiceNumber: "B2-INV-OPEN-1",
        status: "cancelled",
        cancellation: {
          reason: "صدرت الفاتورة بالخطأ لمريض آخر قبل أي سداد",
          impactMinor: -25_000,
          currency: "YER",
        },
      });

      // Patient balance immediately reflects -25,000 (from 40,000 down to 15,000)
      const ledgerAfterCancel = await (
        await getPatientLedger(
          new Request(`http://127.0.0.1/api/patients/${patientId}/ledger?view=account`),
          { params: Promise.resolve({ id: String(patientId) }) },
        )
      ).json();
      expect(ledgerAfterCancel.balances.YER.dueMinor).toBe(15_000);
    });

    // Verify original invoice & line items were NOT deleted and atomic audit row exists
    const { rows: [dbInv1] } = await getPool().query<{
      invoice_number: string;
      status: string;
      item_count: string;
    }>(
      `SELECT i.invoice_number, i.status,
              (SELECT COUNT(*)::text FROM invoice_items t WHERE t.invoice_id = i.id) AS item_count
         FROM invoices i WHERE i.id = $1`,
      [inv1],
    );
    expect(dbInv1).toEqual({
      invoice_number: "B2-INV-OPEN-1",
      status: "cancelled",
      item_count: "1",
    });

    const { rows: auditRows } = await getPool().query<{
      actor: string;
      details: Record<string, unknown>;
    }>(
      `SELECT actor, details FROM audit_log
        WHERE action = 'invoice.cancel' AND entity = 'invoice' AND entity_id = $1`,
      [String(inv1)],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].actor).toBe("desk.staff");
    expect(auditRows[0].details).toMatchObject({
      السبب: "صدرت الفاتورة بالخطأ لمريض آخر قبل أي سداد",
      رقم_الفاتورة: "B2-INV-OPEN-1",
      من: "open",
      إلى: "cancelled",
      التغير_في_المستحق: -25_000,
    });

    // 4. Verified Owner revokes canCancelMistakenInvoices in Settings
    await withSessionToken(ownerToken, async () => {
      const revokeRes = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
          receptionPermissionRevision: await receptionistRevision(receptionUserId),
          permissions: {
            canCollectPayments: true,
            canPrintOwnReceipts: true,
            canCancelMistakenInvoices: false,
          },
        }),
        { params: Promise.resolve({ id: String(receptionUserId) }) },
      );
      expect(revokeRes.status).toBe(200);
    });

    // 5. In the EXACT SAME Receptionist session: immediate next review & cancel are 403!
    await withSessionToken(receptionToken, async () => {
      const ledgerRevoked = await (
        await getPatientLedger(
          new Request(`http://127.0.0.1/api/patients/${patientId}/ledger?view=account`),
          { params: Promise.resolve({ id: String(patientId) }) },
        )
      ).json();
      expect(ledgerRevoked.canCancelMistakenInvoices).toBe(false);

      const revAfterRevoke = await getInvoiceRoute(
        new Request(`http://127.0.0.1/api/invoices/${inv2}?view=cancellation`),
        { params: Promise.resolve({ id: String(inv2) }) },
      );
      expect(revAfterRevoke.status).toBe(403);

      const cancelAfterRevoke = await patchInvoiceRoute(
        jsonRequest(`http://127.0.0.1/api/invoices/${inv2}`, "PATCH", {
          status: "cancelled",
          reason: "محاولة بعد سحب الصلاحية في نفس الجلسة",
          confirmed: true,
        }),
        { params: Promise.resolve({ id: String(inv2) }) },
      );
      expect(cancelAfterRevoke.status).toBe(403);
    });

    const { rows: [dbInv2] } = await getPool().query<{ status: string }>(
      "SELECT status FROM invoices WHERE id = $1",
      [inv2],
    );
    expect(dbInv2.status).toBe("open");
  });

  it("(e) refuses ordinary cancellation (409) for paid, cash-covered, plan/installment/visit/lab/journal/commission-linked, and locked-period invoices with ZERO balance change", async () => {
    const { PATCH: patchUser } = await import("@/app/api/users/[id]/route");
    const { GET: getInvoiceRoute, PATCH: patchInvoiceRoute } = await import(
      "@/app/api/invoices/[id]/route"
    );
    const { getPool } = await import("@/lib/db");
    const { readReceptionPatientAccount } = await import("@/lib/reception-patient-account");

    // Grant Receptionist cancellation permission for testing business-rule refusals
    await withSessionToken(ownerToken, async () => {
      const res = await patchUser(
        jsonRequest(`http://127.0.0.1/api/users/${receptionUserId}`, "PATCH", {
          receptionPermissionRevision: await receptionistRevision(receptionUserId),
          permissions: {
            canCollectPayments: true,
            canPrintOwnReceipts: true,
            canCancelMistakenInvoices: true,
          },
        }),
        { params: Promise.resolve({ id: String(receptionUserId) }) },
      );
      expect(res.status).toBe(200);
    });

    const pool = getPool();
    const { rows: [shiftRow] } = await pool.query<{ id: number }>(
      "INSERT INTO cashier_shifts (opened_by, status) VALUES ('desk.staff', 'open') RETURNING id",
    );
    const shiftId = shiftRow.id;

    const newPatient = async (code: string) =>
      (
        await pool.query<{ id: number }>(
          "INSERT INTO patients (patient_number, full_name) VALUES ($1, $2) RETURNING id",
          [code, `مريض حماية ${code}`],
        )
      ).rows[0].id;

    const newInvoice = async (
      patientId: number,
      invNo: string,
      opts: { status?: string; createdAt?: string; planId?: number | null; doctorId?: number | null } = {},
    ) => {
      const { rows: [inv] } = await pool.query<{ id: number }>(
        `INSERT INTO invoices (invoice_number, patient_id, plan_id, total_minor, discount_minor, base_currency, status, created_at)
         VALUES ($1, $2, $3, 20000, 0, 'YER', $4, $5) RETURNING id`,
        [
          invNo,
          patientId,
          opts.planId ?? null,
          opts.status ?? "open",
          opts.createdAt ?? "2026-06-15T10:00:00Z",
        ],
      );
      await pool.query(
        `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price_minor, total_minor, doctor_id)
         VALUES ($1, 'خدمة علاجية', 1, 20000, 20000, $2)`,
        [inv.id, opts.doctorId ?? null],
      );
      return inv.id;
    };

    // 1. Paid invoice (status = 'paid')
    const pPaid = await newPatient("B2-PROT-PAID");
    const invPaid = await newInvoice(pPaid, "B2-INV-PAID", { status: "paid" });

    // 2. Open invoice with direct receipt (payments.invoice_id)
    const pDirectCash = await newPatient("B2-PROT-DIRECT");
    const invDirectCash = await newInvoice(pDirectCash, "B2-INV-DIRECT");
    await pool.query(
      `INSERT INTO payments (receipt_number, patient_id, invoice_id, shift_id, kind, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, method, created_at)
       VALUES ('B2-RCP-DIRECT', $1, $2, $3, 'payment', 5000, 'YER', 1, 5000, 'YER', 'cash', '2026-06-15T11:00:00Z')`,
      [pDirectCash, invDirectCash, shiftId],
    );

    // 3. Open invoice covered by unallocated general account payment (cancellationHasAllocatedCash)
    const pAllocCash = await newPatient("B2-PROT-ALLOC");
    const invAllocCash = await newInvoice(pAllocCash, "B2-INV-ALLOC");
    await pool.query(
      `INSERT INTO payments (receipt_number, patient_id, invoice_id, shift_id, kind, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, method, created_at)
       VALUES ('B2-RCP-GENERAL', $1, NULL, $2, 'payment', 8000, 'YER', 1, 8000, 'YER', 'cash', '2026-06-15T11:30:00Z')`,
      [pAllocCash, shiftId],
    );

    // 4. Plan / financial agreement linked invoice
    const pPlan = await newPatient("B2-PROT-PLAN");
    const { rows: [planRow] } = await pool.query<{ id: number }>(
      `INSERT INTO treatment_plans (patient_id, title, total_minor, base_currency, status, created_by)
       VALUES ($1, 'خطة علاجية مرتبطة', 20000, 'YER', 'active', 'dr.aqlan') RETURNING id`,
      [pPlan],
    );
    const invPlan = await newInvoice(pPlan, "B2-INV-PLAN", { planId: planRow.id });

    // 5. Debt repayment installment arrangement linked invoice
    const pInst = await newPatient("B2-PROT-INST");
    const invInst = await newInvoice(pInst, "B2-INV-INST");
    const { rows: [arrRow] } = await pool.query<{ id: number }>(
      `INSERT INTO debt_repayment_arrangements (patient_id, currency, invoice_id, created_by)
       VALUES ($1, 'YER', $2, 'dr.aqlan') RETURNING id`,
      [pInst, invInst],
    );
    await pool.query(
      `INSERT INTO debt_repayment_revisions (
         arrangement_id, version, status, principal_minor, settled_snapshot_minor,
         source_snapshot, terms, reason, idempotency_key, request_hash, created_by
       ) VALUES (
         $1, 1, 'active', 20000, 0, '{}'::jsonb,
         '{"mode":"installments","installments":[{"dueDate":"2026-07-01","amountMinor":10000,"kind":"installment"},{"dueDate":"2026-08-01","amountMinor":10000,"kind":"installment"}]}'::jsonb,
         'جدولة سداد فاتورة الاختبار', 'b2-debt-rev-0001', repeat('a', 64), 'dr.aqlan'
       )`,
      [arrRow.id],
    );

    // 6a. Visit + lab order linked invoice
    const pClinicalLab = await newPatient("B2-PROT-CLINLAB");
    const invClinicalLab = await newInvoice(pClinicalLab, "B2-INV-CLINLAB");
    const { rows: [visitRow] } = await pool.query<{ id: number }>(
      `INSERT INTO visits (patient_name, patient_id, invoice_id, status)
       VALUES ('مريض سريري', $1, $2, 'finished') RETURNING id`,
      [pClinicalLab, invClinicalLab],
    );
    await pool.query(
      `INSERT INTO lab_orders (patient_id, visit_id, lab_name, work_type, due_date)
       VALUES ($1, $2, 'مختبر الدقة', 'تاج زيركون', '2026-06-25')`,
      [pClinicalLab, visitRow.id],
    );

    // 6b. Manual journal entry referencing invoice_number
    const pJournal = await newPatient("B2-PROT-JRNL");
    const invJournal = await newInvoice(pJournal, "B2-INV-JRNL-901");
    const { rows: [jmRow] } = await pool.query<{ id: number }>(
      `INSERT INTO journal_manual (entry_date, description, created_by)
       VALUES ('2026-06-16', 'تسوية محاسبية مرتبطة بالفاتورة B2-INV-JRNL-901', 'dr.aqlan') RETURNING id`,
    );
    await pool.query(
      `INSERT INTO journal_manual_lines (entry_id, account_code, amount_minor, side)
       VALUES ($1, '1100', 20000, 'debit'), ($1, '4100', 20000, 'credit')`,
      [jmRow.id],
    );

    // 7. Approved doctor commission claim (cancellationTouchesApprovedPay)
    const pComm = await newPatient("B2-PROT-COMM");
    const { rows: [commDoc] } = await pool.query<{ id: number }>(
      "INSERT INTO parties (name, kind) VALUES ('د. عمولة معتمدة', 'doctor') RETURNING id",
    );
    const invComm = await newInvoice(pComm, "B2-INV-COMM", {
      createdAt: "2026-06-10T09:00:00Z",
      doctorId: commDoc.id,
    });
    await pool.query(
      `INSERT INTO payables (party_id, category, description, amount_minor, currency, base_amount_minor, base_currency, created_at)
       VALUES ($1, 'commission', 'عمولة معتمدة للطبيب', 6000, 'YER', 6000, 'YER', '2026-06-12T10:00:00Z')`,
      [commDoc.id],
    );

    // 8. Locked accounting period (finance.locked_before)
    const pLocked = await newPatient("B2-PROT-LOCKED");
    const invLocked = await newInvoice(pLocked, "B2-INV-LOCKED", {
      createdAt: "2026-04-10T10:00:00Z",
    });
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('finance.locked_before', '2026-05-01')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    );

    const protectedCases = [
      { label: "paid", patientId: pPaid, invoiceId: invPaid },
      { label: "direct-receipt", patientId: pDirectCash, invoiceId: invDirectCash },
      { label: "allocated-cash", patientId: pAllocCash, invoiceId: invAllocCash },
      { label: "plan-agreement", patientId: pPlan, invoiceId: invPlan },
      { label: "installments", patientId: pInst, invoiceId: invInst },
      { label: "clinical-and-lab", patientId: pClinicalLab, invoiceId: invClinicalLab },
      { label: "manual-journal", patientId: pJournal, invoiceId: invJournal },
      { label: "approved-commission", patientId: pComm, invoiceId: invComm },
      { label: "locked-period", patientId: pLocked, invoiceId: invLocked },
    ];

    const snapshotBalances = async (pid: number) => {
      const acc = await readReceptionPatientAccount(pid, "desk.staff", true);
      return acc.invoiceWorkspace!.balances;
    };

    const snapshotCounts = async () => {
      const { rows: [c] } = await pool.query<{
        inv: string;
        items: string;
        pay: string;
        jm: string;
        jml: string;
      }>(
        `SELECT
           (SELECT COUNT(*)::text FROM invoices) AS inv,
           (SELECT COUNT(*)::text FROM invoice_items) AS items,
           (SELECT COUNT(*)::text FROM payments) AS pay,
           (SELECT COUNT(*)::text FROM journal_manual) AS jm,
           (SELECT COUNT(*)::text FROM journal_manual_lines) AS jml`,
      );
      return c;
    };

    const countsBefore = await snapshotCounts();

    await withSessionToken(receptionToken, async () => {
      for (const item of protectedCases) {
        const balanceBefore = await snapshotBalances(item.patientId);

        const reviewRes = await getInvoiceRoute(
          new Request(`http://127.0.0.1/api/invoices/${item.invoiceId}?view=cancellation`),
          { params: Promise.resolve({ id: String(item.invoiceId) }) },
        );
        expect(reviewRes.status, `review HTTP status for ${item.label}`).toBe(200);
        const reviewJson = await reviewRes.json();
        expect(reviewJson.canCancel, `canCancel false for ${item.label}`).toBe(false);
        expect(typeof reviewJson.guidance, `guidance string for ${item.label}`).toBe("string");

        const cancelRes = await patchInvoiceRoute(
          jsonRequest(`http://127.0.0.1/api/invoices/${item.invoiceId}`, "PATCH", {
            status: "cancelled",
            reason: `محاولة إلغاء فاتورة محمية (${item.label})`,
            confirmed: true,
          }),
          { params: Promise.resolve({ id: String(item.invoiceId) }) },
        );
        expect(cancelRes.status, `409 refusal for ${item.label}`).toBe(409);

        const balanceAfter = await snapshotBalances(item.patientId);
        expect(balanceAfter, `zero balance change for ${item.label}`).toEqual(balanceBefore);
      }
    });

    const countsAfter = await snapshotCounts();
    expect(countsAfter).toEqual(countsBefore);
  });

  it("(f) preserves Reception privacy boundaries: sees authorized patient balance while denied clinic totals and clinical records", async () => {
    const { GET: getPatientRoute } = await import("@/app/api/patients/[id]/route");
    const { GET: getPatientLedger } = await import("@/app/api/patients/[id]/ledger/route");
    const { GET: getPrescriptions } = await import(
      "@/app/api/patients/[id]/prescriptions/route"
    );
    const { GET: getReports } = await import("@/app/api/reports/route");
    const { GET: getDailyClinic } = await import("@/app/api/reports/daily-clinic/route");
    const { GET: getFinanceReport } = await import("@/app/api/finance/report/route");
    const { GET: getAccounting } = await import("@/app/api/accounting/route");
    const { getPool } = await import("@/lib/db");

    const { rows: [pat] } = await getPool().query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name, medical_alert) VALUES ('B2-PAT-PRIV', 'مريض خصوصية الاستقبال', 'ملاحظة سريرية خاصة بالطبيب') RETURNING id",
    );
    await getPool().query(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency, status, created_at)
       VALUES ('B2-INV-PRIV', $1, 12000, 0, 'YER', 'open', '2026-06-20T10:00:00Z')`,
      [pat.id],
    );

    await withSessionToken(receptionToken, async () => {
      // Allowed: individual patient balance & reception-money projection
      const recMoneyRes = await getPatientRoute(
        new Request(`http://127.0.0.1/api/patients/${pat.id}?projection=reception-money`),
        { params: Promise.resolve({ id: String(pat.id) }) },
      );
      expect(recMoneyRes.status).toBe(200);
      const recMoneyJson = await recMoneyRes.json();
      expect(recMoneyJson.balances.find((b: { currency: string }) => b.currency === "YER").dueMinor).toBe(
        12_000,
      );
      expect(JSON.stringify(recMoneyJson)).not.toContain("ملاحظة سريرية خاصة بالطبيب");

      const ledgerRes = await getPatientLedger(
        new Request(`http://127.0.0.1/api/patients/${pat.id}/ledger?view=account`),
        { params: Promise.resolve({ id: String(pat.id) }) },
      );
      expect(ledgerRes.status).toBe(200);

      // Denied (403): Clinic financial totals & general accounting
      expect(
        (await getReports(new Request("http://127.0.0.1/api/reports?report=daily"))).status,
      ).toBe(403);
      expect(
        (await getDailyClinic(new Request("http://127.0.0.1/api/reports/daily-clinic"))).status,
      ).toBe(403);
      expect(
        (await getFinanceReport(new Request("http://127.0.0.1/api/finance/report"))).status,
      ).toBe(403);
      expect(
        (await getAccounting(new Request("http://127.0.0.1/api/accounting"))).status,
      ).toBe(403);

      // Denied (403): Clinical patient file (unprojected) & clinical prescriptions
      expect(
        (
          await getPatientRoute(new Request(`http://127.0.0.1/api/patients/${pat.id}`), {
            params: Promise.resolve({ id: String(pat.id) }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await getPrescriptions(
            new Request(`http://127.0.0.1/api/patients/${pat.id}/prescriptions`),
            { params: Promise.resolve({ id: String(pat.id) }) },
          )
        ).status,
      ).toBe(403);
    });
  });
});
