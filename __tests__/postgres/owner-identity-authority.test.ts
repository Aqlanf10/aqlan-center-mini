import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client, Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validatePostgresTestTarget } from "./_safe-target";

const target = validatePostgresTestTarget(process.env, {
  allowDatabaseUrlFallback: true,
});
const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
const authorityDbName = `owner_proof_pg18_${suffix}`;
const issuerRole = `proof_ci_issuer_${suffix}`;
const redeemerRole = `proof_ci_redeemer_${suffix}`;
const issuerPassword = randomBytes(24).toString("hex");
const redeemerPassword = randomBytes(24).toString("hex");

let adminUrl: URL;
let authoritySuperPool: Pool;
let issuerPool: Pool;
let redeemerPool: Pool;
let createdDb = false;
let createdGroupRoles: string[] = [];

type Queryable = Pool | PoolClient;
interface IdentityTuple {
  clinic: string;
  environment: string;
  accountId: number;
  credentialVersion: string;
}

function makeSubject(): IdentityTuple {
  return {
    clinic: `clinic-${randomUUID().slice(0, 12)}`,
    environment: "staging-rehearsal",
    accountId: 42,
    credentialVersion: createHash("sha256")
      .update(randomBytes(16))
      .digest("base64url"),
  };
}

function makeCode() {
  const raw = randomBytes(32);
  return {
    raw,
    digest: createHash("sha256").update(raw).digest(),
  };
}

async function issueCode(s: IdentityTuple, digest: Buffer, ttl = 60): Promise<boolean> {
  const { rows: [row] } = await issuerPool.query<{ ok: boolean }>(
    "SELECT owner_proof.issue($1, $2, $3, $4, $5, $6) AS ok",
    [s.clinic, s.environment, s.accountId, s.credentialVersion, digest, ttl],
  );
  return row.ok;
}

async function redeemCode(
  s: IdentityTuple,
  raw: Buffer,
  conn: Queryable = redeemerPool,
): Promise<boolean> {
  const { rows: [row] } = await conn.query<{ ok: boolean }>(
    "SELECT owner_proof.redeem($1, $2, $3, $4, $5) AS ok",
    [s.clinic, s.environment, s.accountId, s.credentialVersion, raw],
  );
  return row.ok;
}

async function currentBinding(s: IdentityTuple): Promise<string | null> {
  const { rows: [row] } = await redeemerPool.query<{ version: string | null }>(
    "SELECT owner_proof.current_binding($1, $2, $3, $4)::text AS version",
    [s.clinic, s.environment, s.accountId, s.credentialVersion],
  );
  return row.version;
}

async function boundAccount(clinic: string, environment: string) {
  const { rows } = await redeemerPool.query<{
    owner_account_id: number;
    binding_version: string;
  }>(
    "SELECT owner_account_id, binding_version::text FROM owner_proof.bound_owner_account($1, $2)",
    [clinic, environment],
  );
  return rows[0] ?? null;
}

async function revokeScope(clinic: string, environment: string): Promise<boolean> {
  const { rows: [row] } = await issuerPool.query<{ ok: boolean }>(
    "SELECT owner_proof.revoke_binding($1, $2) AS ok",
    [clinic, environment],
  );
  return row.ok;
}

async function readAuditRows(clinic: string, environment: string) {
  const { rows } = await authoritySuperPool.query(
    "SELECT * FROM owner_proof.audit WHERE clinic = $1 AND environment = $2 ORDER BY id",
    [clinic, environment],
  );
  return rows;
}

beforeAll(async () => {
  adminUrl = new URL(target.testUrl.toString());
  const maintenanceClient = new Client({
    connectionString: adminUrl.toString(),
    ssl: false,
  });
  await maintenanceClient.connect();
  try {
    const { rows: existingRoles } = await maintenanceClient.query<{ rolname: string }>(
      "SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('proof_issuer', 'proof_redeemer', 'proof_custodian')",
    );
    const existingSet = new Set(existingRoles.map((r) => r.rolname));
    createdGroupRoles = [
      "proof_issuer",
      "proof_redeemer",
      "proof_custodian",
    ].filter((r) => !existingSet.has(r));

    await maintenanceClient.query(`CREATE DATABASE ${authorityDbName}`);
    createdDb = true;
  } finally {
    await maintenanceClient.end();
  }

  const authorityUrl = new URL(adminUrl.toString());
  authorityUrl.pathname = `/${authorityDbName}`;

  authoritySuperPool = new Pool({
    connectionString: authorityUrl.toString(),
    ssl: false,
    max: 4,
  });

  const schemaSql = await readFile(
    resolve(process.cwd(), "schema/owner-proof-authority.sql"),
    "utf8",
  );
  await authoritySuperPool.query(schemaSql);

  await authoritySuperPool.query(
    `CREATE ROLE ${issuerRole} LOGIN PASSWORD '${issuerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_issuer`,
  );
  await authoritySuperPool.query(
    `CREATE ROLE ${redeemerRole} LOGIN PASSWORD '${redeemerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_redeemer`,
  );

  const issuerUrl = new URL(authorityUrl.toString());
  issuerUrl.username = issuerRole;
  issuerUrl.password = issuerPassword;

  const redeemerUrl = new URL(authorityUrl.toString());
  redeemerUrl.username = redeemerRole;
  redeemerUrl.password = redeemerPassword;

  issuerPool = new Pool({ connectionString: issuerUrl.toString(), ssl: false, max: 4 });
  redeemerPool = new Pool({ connectionString: redeemerUrl.toString(), ssl: false, max: 4 });
}, 60_000);

afterAll(async () => {
  await Promise.all([
    issuerPool?.end().catch(() => {}),
    redeemerPool?.end().catch(() => {}),
  ]);
  if (authoritySuperPool) {
    await authoritySuperPool
      .query("DROP SCHEMA IF EXISTS owner_proof CASCADE")
      .catch(() => {});
    await authoritySuperPool.end().catch(() => {});
  }
  const cleanupClient = new Client({
    connectionString: adminUrl.toString(),
    ssl: false,
  });
  await cleanupClient.connect();
  try {
    if (createdDb) {
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${authorityDbName} WITH (FORCE)`);
    }
    await cleanupClient.query(`DROP ROLE IF EXISTS ${issuerRole}, ${redeemerRole}`);
    if (createdGroupRoles.length > 0) {
      await cleanupClient
        .query(`DROP ROLE IF EXISTS ${createdGroupRoles.join(", ")}`)
        .catch(() => {});
    }
  } finally {
    await cleanupClient.end();
  }
}, 60_000);

describe("independent owner_proof PostgreSQL 18 authority", () => {
  it("enforces strict role separation between proof_issuer and proof_redeemer and denies direct table access", async () => {
    const s = makeSubject();
    const ticket = makeCode();

    for (const [pool, expectedLogin, forbiddenGroup] of [
      [issuerPool, issuerRole, "proof_redeemer"],
      [redeemerPool, redeemerRole, "proof_issuer"],
    ] as const) {
      const { rows: [session] } = await pool.query(
        `SELECT session_user AS login,
                pg_has_role(session_user, $1, 'MEMBER') AS crossover,
                pg_has_role(session_user, 'proof_custodian', 'MEMBER') AS custodian`,
        [forbiddenGroup],
      );
      expect(session).toEqual({
        login: expectedLogin,
        crossover: false,
        custodian: false,
      });

      for (const table of ["scopes", "used_digests", "audit"]) {
        await expect(
          pool.query(`SELECT 1 FROM owner_proof.${table} LIMIT 0`),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(
          pool.query(`DELETE FROM owner_proof.${table} WHERE false`),
        ).rejects.toMatchObject({ code: "42501" });
      }
    }

    await expect(
      redeemerPool.query("SELECT owner_proof.issue($1, $2, $3, $4, $5, $6)", [
        s.clinic,
        s.environment,
        s.accountId,
        s.credentialVersion,
        ticket.digest,
        60,
      ]),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      redeemerPool.query("SELECT owner_proof.revoke_binding($1, $2)", [
        s.clinic,
        s.environment,
      ]),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      issuerPool.query("SELECT owner_proof.current_binding($1, $2, $3, $4)", [
        s.clinic,
        s.environment,
        s.accountId,
        s.credentialVersion,
      ]),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(redeemCode(s, ticket.raw, issuerPool)).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("binds code to clinic, environment, account_id, and credential_version without leaking secrets in audit", async () => {
    const s = makeSubject();
    const ticket = makeCode();
    expect(await issueCode(s, ticket.digest, 60)).toBe(true);

    // Mismatched clinic, environment, account, or credential_version are rejected without consuming the genuine code.
    for (const wrong of [
      { ...s, clinic: `${s.clinic}-other` },
      { ...s, environment: "production-other" },
      { ...s, accountId: s.accountId + 1 },
      { ...s, credentialVersion: "rotated-credential-version" },
    ]) {
      expect(await redeemCode(wrong, ticket.raw)).toBe(false);
    }
    expect(await redeemCode(s, ticket.digest)).toBe(false);
    expect(await redeemCode(s, makeCode().raw)).toBe(false);
    expect(await currentBinding(s)).toBeNull();
    expect(await boundAccount(s.clinic, s.environment)).toBeNull();

    // Genuine owner redemption succeeds once.
    expect(await redeemCode(s, ticket.raw)).toBe(true);
    expect(await currentBinding(s)).toBe("1");
    expect(await boundAccount(s.clinic, s.environment)).toEqual({
      owner_account_id: s.accountId,
      binding_version: "1",
    });
    expect(await redeemCode(s, ticket.raw)).toBe(false);

    const auditRows = await readAuditRows(s.clinic, s.environment);
    expect(
      auditRows.map((row) => [row.event, row.account_id, row.actor_principal]),
    ).toEqual([
      ["issue", s.accountId, issuerRole],
      ["redeem", s.accountId, redeemerRole],
    ]);

    const serializedAudit = JSON.stringify(auditRows);
    for (const secret of [
      ticket.raw.toString("hex"),
      ticket.raw.toString("base64url"),
      ticket.digest.toString("hex"),
      ticket.digest.toString("base64url"),
      s.credentialVersion,
    ]) {
      expect(serializedAudit.includes(secret)).toBe(false);
    }
  });

  it("enforces wall-clock expiry after row-lock waits and serializes concurrent redemptions", async () => {
    // 1. Expiry checked after waiting on a row lock:
    const expiring = makeSubject();
    const expiringCode = makeCode();
    expect(await issueCode(expiring, expiringCode.digest, 0)).toBe(false);
    expect(await issueCode(expiring, expiringCode.digest, 61)).toBe(false);
    expect(await issueCode(expiring, expiringCode.digest, 2)).toBe(true);

    const redeemerClient = await redeemerPool.connect();
    const lockClient = await authoritySuperPool.connect();
    try {
      await redeemerClient.query("BEGIN");
      const { rows: [redeemerSession] } = await redeemerClient.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      await lockClient.query("BEGIN");
      await lockClient.query(
        "SELECT 1 FROM owner_proof.scopes WHERE clinic = $1 AND environment = $2 FOR UPDATE",
        [expiring.clinic, expiring.environment],
      );

      const pendingRedeem = redeemCode(expiring, expiringCode.raw, redeemerClient);
      try {
        await expect
          .poll(
            async () =>
              (
                await lockClient.query<{ blocked: boolean }>(
                  "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
                  [redeemerSession.pid],
                )
              ).rows[0].blocked,
            { timeout: 5000 },
          )
          .toBe(true);
        await lockClient.query(
          `SELECT pg_sleep(greatest(0, extract(epoch FROM expires_at - clock_timestamp()))::float8 + 0.08)
             FROM owner_proof.scopes
            WHERE clinic = $1 AND environment = $2`,
          [expiring.clinic, expiring.environment],
        );
      } finally {
        await lockClient.query("ROLLBACK");
      }

      expect(await pendingRedeem).toBe(false);
      await redeemerClient.query("COMMIT");
    } finally {
      await Promise.all([
        redeemerClient.query("ROLLBACK").catch(() => {}),
        lockClient.query("ROLLBACK").catch(() => {}),
      ]);
      redeemerClient.release();
      lockClient.release();
    }
    expect(await currentBinding(expiring)).toBeNull();

    // 2. Concurrent redemption across two independent connections commits exactly once:
    const concurrent = makeSubject();
    const raceCode = makeCode();
    expect(await issueCode(concurrent, raceCode.digest, 60)).toBe(true);

    const c1 = await redeemerPool.connect();
    const c2 = await redeemerPool.connect();
    try {
      const [r1, r2] = await Promise.all([
        redeemCode(concurrent, raceCode.raw, c1),
        redeemCode(concurrent, raceCode.raw, c2),
      ]);
      expect([r1, r2].sort()).toEqual([false, true]);
      expect(await currentBinding(concurrent)).toBe("1");
      expect(
        (await readAuditRows(concurrent.clinic, concurrent.environment)).map(
          (row) => row.event,
        ),
      ).toEqual(["issue", "redeem"]);
    } finally {
      c1.release();
      c2.release();
    }
  });

  it("retires digests permanently and advances binding_version across revocation and credential rotation", async () => {
    const s = makeSubject();
    const first = makeCode();
    const second = makeCode();
    expect(await issueCode(s, first.digest, 60)).toBe(true);
    expect(await redeemCode(s, first.raw)).toBe(true);
    expect(await currentBinding(s)).toBe("1");

    // Cannot issue a new code while an active binding exists.
    expect(await issueCode(s, second.digest, 60)).toBe(false);

    // Revocation immediately clears current_binding and bound_owner_account.
    expect(await revokeScope(s.clinic, s.environment)).toBe(true);
    expect(await currentBinding(s)).toBeNull();
    expect(await boundAccount(s.clinic, s.environment)).toBeNull();

    // Retired digest can never be re-issued.
    expect(await issueCode(s, first.digest, 60)).toBe(false);

    // Re-enrollment with rotated credential version advances binding_version monotonically.
    const rotated = {
      ...s,
      credentialVersion: createHash("sha256")
        .update("rotated-password-hash")
        .digest("base64url"),
    };
    expect(await issueCode(rotated, second.digest, 60)).toBe(true);
    expect(await redeemCode(s, second.raw)).toBe(false);
    expect(await redeemCode(rotated, second.raw)).toBe(true);
    expect(await currentBinding(s)).toBeNull();
    expect(await currentBinding(rotated)).toBe("3");
  });
});
