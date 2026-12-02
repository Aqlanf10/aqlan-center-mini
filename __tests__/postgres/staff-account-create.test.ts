import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createSessionToken, sessionCredentialVersion } from "../../lib/auth";
import { evaluateOwnerAuthorityForSession, resetOwnerProofPoolForTesting } from "../../lib/owner-proof-runtime";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { bindTestStaffOwner } from "./_staff-owner-proof";

const jar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: jar.token }) }),
  headers: async () => new Headers(),
}));

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let db: typeof import("../../lib/db");
let post: typeof import("../../app/api/users/route").POST;
let owner: { id: number; username: string };
let admin: typeof owner;
let credential: string;

beforeAll(async () => {
  fixture = await openBackupTimestampFixture({ ...process.env });
  vi.stubEnv("DATABASE_URL", fixture.source.options.connectionString!);
  vi.stubEnv("DB_POOL_MAX", "5");
  vi.stubEnv("SKIP_SEED", "true");
  vi.stubEnv("SESSION_SECRET", "synthetic-create-staff-authorization-key");
  db = await import("../../lib/db");
  await db.resetPoolForTesting();
  await db.ensureSchema();
  post = (await import("../../app/api/users/route")).POST;
  const result = await fixture.source.query(`INSERT INTO users(username,display_name,password_hash,role) VALUES
    ('create-owner','Creation owner','synthetic','admin'),('create-admin','Other admin','synthetic','admin')
    RETURNING id,username`);
  [owner, admin] = result.rows;
  credential = sessionCredentialVersion("synthetic");
  bindTestStaffOwner(owner.id, credential);
});

afterAll(async () => {
  try {
    await resetOwnerProofPoolForTesting();
    await db?.resetPoolForTesting();
    await fixture?.close();
  } finally { vi.unstubAllEnvs(); }
});

function create(actor: typeof owner, username: string) {
  jar.token = createSessionToken({ userId: actor.id, username: actor.username, role: "admin",
    credentialVersion: credential, expiresAt: Date.now() + 3600000 });
  return post(new Request("http://localhost/api/users", { method: "POST", body: JSON.stringify({
    username, displayName: username, password: "synthetic-password", role: "doctor",
    permissions: { canCancelMistakenInvoices: true },
  }) }));
}

async function state(username: string) {
  return (await db.getPool().query(`SELECT
    (SELECT count(*)::int FROM users WHERE username=$1) AS users,
    (SELECT count(*)::int FROM parties WHERE name=$1 AND kind='doctor') AS parties,
    (SELECT count(*)::int FROM audit_log WHERE action='user.create' AND details->>'الاسم'=$1) AS audits`, [username])).rows[0];
}

it("requires the independent credential and clinic-scope reads to attest the same binding generation", async () => {
  bindTestStaffOwner(owner.id, credential, "1", "2");
  try {
    const proof = await evaluateOwnerAuthorityForSession({ userId: owner.id, username: owner.username,
      role: "admin", credentialVersion: credential, expiresAt: Date.now() + 3600000 });
    expect(proof.isVerifiedOwner).toBe(false);
    expect(proof.authorizationFingerprint).toBeNull();
    expect(proof.trustedOwnerContext).toBeNull();
  } finally { bindTestStaffOwner(owner.id, credential); }
});

it("commits exactly one linked account, canonical grant and audit for the verified owner", async () => {
  const username = "new-granted-staff";
  expect((await create(admin, username)).status).toBe(403);
  expect(await state(username)).toEqual({ users: 0, parties: 0, audits: 0 });
  const allowed = await create(owner, username);
  expect(allowed.status, await allowed.clone().text()).toBe(201);
  const { id } = await allowed.json();
  expect(await state(username)).toEqual({ users: 1, parties: 1, audits: 1 });
  expect((await db.getPool().query(`SELECT u.permissions::jsonb AS permissions, a.actor, a.details FROM users u
    JOIN audit_log a ON a.entity_id=u.id::text AND a.action='user.create'
    JOIN parties p ON p.id=u.party_id AND p.name=u.display_name WHERE u.id=$1`, [id])).rows)
    .toMatchObject([{ permissions: { canCancelMistakenInvoices: true }, actor: owner.username,
      details: { إلغاء_فاتورة_بالخطأ: true } }]);
});

it("rolls back the account, grant and clinician party if the mandatory audit fails", async () => {
  const username = "audit-failed-staff";
  await fixture.source.query("ALTER TABLE audit_log ADD CONSTRAINT reject_create CHECK(action <> 'user.create') NOT VALID");
  try {
    expect((await create(owner, username)).status).toBe(500);
  } finally {
    await fixture.source.query("ALTER TABLE audit_log DROP CONSTRAINT reject_create");
  }
  expect(await state(username)).toEqual({ users: 0, parties: 0, audits: 0 });
});

it.each([
  { change: "binding rotation", code: "stale-revision", status: 409 },
  { change: "session expiry", code: "session-expired", status: 401 },
])("rolls back a granted account following $change during the audit", async ({ change, code, status }) => {
  const username = change === "binding rotation" ? "rotated-owner-staff" : "expired-owner-staff";
  const gate = await fixture.source.connect();
  const lock = 861950;
  try {
    await gate.query(`CREATE OR REPLACE FUNCTION wait_staff_create_audit() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_advisory_xact_lock(${lock}); RETURN NEW; END $$;
      CREATE TRIGGER wait_staff_create_audit BEFORE INSERT ON audit_log FOR EACH ROW
      WHEN (NEW.action='user.create') EXECUTE FUNCTION wait_staff_create_audit()`);
    await gate.query("SELECT pg_advisory_lock($1)", [lock]);
    const { pid } = (await gate.query("SELECT pg_backend_pid() AS pid")).rows[0];
    const pending = create(owner, username);
    await expect.poll(async () => (await db.getPool().query(
      "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])).rows[0].waiting, { timeout: 10000 }).toBe(true);
    if (change === "binding rotation") bindTestStaffOwner(owner.id, credential, "2");
    else vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
    await gate.query("SELECT pg_advisory_unlock($1)", [lock]);
    const result = await pending;
    expect(result.status).toBe(status);
    expect(await result.json()).toMatchObject({ code });
  } finally {
    vi.restoreAllMocks();
    await gate.query("SELECT pg_advisory_unlock_all()");
    await gate.query("DROP TRIGGER IF EXISTS wait_staff_create_audit ON audit_log");
    gate.release();
    bindTestStaffOwner(owner.id, credential);
  }
  expect(await state(username)).toEqual({ users: 0, parties: 0, audits: 0 });
});
