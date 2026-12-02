import { bindTestStaffOwner } from "./_staff-owner-proof";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
vi.mock("server-only", () => ({}));

let db: typeof import("../../lib/db");
let access: typeof import("../../lib/staff-access-store");
let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let owner: SessionPayload, otherAdmin: SessionPayload, employee: SessionPayload, manager: SessionPayload;

const action = "inventory.references.view";
const create = "inventory.items.create";

beforeAll(async () => {
  fixture = await openBackupTimestampFixture({ ...process.env });
  vi.stubEnv("DATABASE_URL", fixture.source.options.connectionString!);
  vi.stubEnv("DB_POOL_MAX", "6");
  vi.stubEnv("SESSION_SECRET", "synthetic-staff-access-account-policy-signing-key");
  db = await import("../../lib/db");
  access = await import("../../lib/staff-access-store");
  await db.resetPoolForTesting();
  // Policy storage against existing accounts, including the exact additive migration the release runs.
  await fixture.source
    .query(`CREATE TABLE users(id serial PRIMARY KEY, username text, role text, display_name text, password_hash text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), is_active boolean NOT NULL DEFAULT true, permissions text, party_id int);
    CREATE TABLE audit_log(action text,entity text,entity_id text,summary text,details jsonb,actor text,actor_role text,source_ip text,user_agent text);`);
  await fixture.source.query(await readFile("migrations/0146_staff_access.sql", "utf8"));
  const { rows } = await fixture.source.query(`INSERT INTO users(username, role, display_name, password_hash) VALUES
    ('first-admin','admin','First admin','synthetic'),('owner-account','admin','Verified account','synthetic'),
    ('employee-a','assistant','Employee A','synthetic'),('manager-a','assistant','Manager A','synthetic') RETURNING *`);
  [otherAdmin, owner, employee, manager] = rows.map((row) => ({
    userId: row.id,
    username: row.username,
    role: row.role,
    credentialVersion: sessionCredentialVersion(row.password_hash),
    expiresAt: Date.now() + 3600000,
  }));
  bindTestStaffOwner(owner.userId, owner.credentialVersion!);
});
afterAll(async () => {
  try {
    await db?.resetPoolForTesting();
    await fixture?.close();
  } finally {
    vi.unstubAllEnvs();
  }
});
const edit = async (
  actor: SessionPayload,
  target: SessionPayload,
  grants: Record<string, boolean | null>,
  delegable?: string[],
) => {
  const { revision } = await access.staffAccessTarget(actor, target.userId);
  return access.updateStaffAccess(actor, target.userId, {
    reason: "Synthetic permission review", expectedRevision: revision,
    grants,
    ...(delegable && { delegable }),
  });
};

it("recognizes only the provisioned account, preserves old rights and refuses unknown additions and implicit dependencies", async () => {
  expect(await access.staffAccessAvailability(otherAdmin)).toEqual({
    available: false,
    ownerVerified: true,
    isOwner: false,
  });
  expect(await access.readStaffActionOverride(employee, action)).toBeUndefined();
  await expect(edit(owner, employee, { [create]: true })).rejects.toMatchObject({ code: "missing-prerequisite" });
  await expect(edit(owner, employee, { "not-a-capability": true })).rejects.toMatchObject({ code: "invalid-edit" });
  await expect(edit(owner, owner, { [action]: false })).rejects.toMatchObject({ code: "protected-owner" });
  expect((await fixture.source.query("SELECT count(*)::int AS total FROM audit_log")).rows[0].total).toBe(0);
});
it("locks changes atomically and rejects stale writers without duplicating the audit entry", async () => {
  const { revision } = await access.staffAccessTarget(owner, employee.userId);
  const result = await Promise.allSettled(
    [true, false].map((enabled) =>
      access.updateStaffAccess(owner, employee.userId, { reason: "Synthetic permission review", expectedRevision: revision, grants: { [action]: enabled } }),
    ),
  );
  expect(result.filter((value) => value.status === "fulfilled")).toHaveLength(1);
  expect(result.find((value) => value.status === "rejected")).toMatchObject({ reason: { code: "stale-revision" } });
  expect((await fixture.source.query("SELECT * FROM audit_log")).rows).toHaveLength(1);
  const current = await access.staffAccessTarget(owner, employee.userId);
  expect(await access.readStaffActionOverride(employee, action)).toBe(current.grants[action]);
  await edit(owner, employee, { [action]: null });
  expect(await access.readStaffActionOverride(employee, action)).toBeUndefined();
});
it("limits delegated writers by held actions and mandate, prevents self/peer management and revokes without re-login", async () => {
  await edit(owner, manager, { [action]: true }, [action]);
  expect((await access.staffAccessAvailability(manager)).available).toBe(true);
  await expect(edit(manager, manager, { [action]: false })).rejects.toMatchObject({ code: "self-edit" });
  await expect(edit(manager, otherAdmin, { [action]: false })).rejects.toMatchObject({ code: "delegation-bound" });
  await expect(edit(manager, employee, { [create]: true })).rejects.toMatchObject({ code: "delegation-bound" });
  await expect(edit(manager, employee, { [action]: true }, [action])).rejects.toMatchObject({ code: "delegation-bound" });
  await edit(manager, employee, { [action]: true });
  expect(await access.readStaffActionOverride(employee, action)).toBe(true);
  await edit(owner, manager, { [action]: false }, []);
  expect((await access.staffAccessAvailability(manager)).available).toBe(false);
  await expect(access.staffAccessTarget(manager, employee.userId)).rejects.toMatchObject({ code: "forbidden" });
});
it("rechecks the actor after a blocked lock and rolls back both policy and audit when audit fails", async () => {
  const { revision } = await access.staffAccessTarget(owner, employee.userId);
  const original = await fixture.source.query("SELECT staff_access FROM users WHERE id=$1", [employee.userId]);
  const blocker = await fixture.source.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [employee.userId]);
    const {
      rows: [{ pid }],
    } = await blocker.query("SELECT pg_backend_pid() AS pid");
    const pending = access.updateStaffAccess(owner, employee.userId, {
      reason: "Synthetic permission review", expectedRevision: revision,
      grants: { [action]: false },
    });
    const check = expect(pending).rejects.toMatchObject({ code: "session-expired" });
    await expect
      .poll(
        async () =>
          (
            await db
              .getPool()
              .query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])
          ).rows[0].waiting,
      )
      .toBe(true);
    await blocker.query("UPDATE users SET password_hash='rotated' WHERE id=$1", [owner.userId]);
    await blocker.query("COMMIT");
    await check;
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await fixture.source.query("UPDATE users SET password_hash='synthetic' WHERE id=$1", [owner.userId]);
  await fixture.source.query(
    "ALTER TABLE audit_log ADD CONSTRAINT reject_edits CHECK(action <> 'staff.access.update') NOT VALID",
  );
  try {
    await expect(edit(owner, employee, { [action]: false })).rejects.toThrow();
  } finally {
    await fixture.source.query("ALTER TABLE audit_log DROP CONSTRAINT reject_edits");
  }
  expect((await fixture.source.query("SELECT staff_access FROM users WHERE id=$1", [employee.userId])).rows).toEqual(
    original.rows,
  );
});
it("rolls back a grant and its audit if the independent owner generation changes while audit is waiting", async () => {
  const before = await access.staffAccessTarget(owner, employee.userId);
  const count = async () => Number((await db.getPool().query("SELECT count(*) AS n FROM audit_log")).rows[0].n);
  const originalCount = await count();
  const gate = await fixture.source.connect();
  const lock = 861944;
  try {
    await gate.query(`CREATE FUNCTION synthetic_wait_audit() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_advisory_xact_lock(${lock}); RETURN NEW; END $$;
      CREATE TRIGGER synthetic_wait_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_wait_audit()`);
    await gate.query("SELECT pg_advisory_lock($1)", [lock]);
    const gatePid = (await gate.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const pending = access.updateStaffAccess(owner, employee.userId, {
      reason: "Synthetic rotation", expectedRevision: before.revision, grants: { [action]: !before.grants[action] },
    });
    const rejected = expect(pending).rejects.toMatchObject({ code: "stale-revision" });
    await expect.poll(async () => (await db.getPool().query(
      "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [gatePid])).rows[0].waiting).toBe(true);
    bindTestStaffOwner(owner.userId, owner.credentialVersion!, "2");
    await gate.query("SELECT pg_advisory_unlock($1)", [lock]);
    await rejected;
  } finally {
    bindTestStaffOwner(owner.userId, owner.credentialVersion!);
    await gate.query("SELECT pg_advisory_unlock_all()");
    await gate.query("DROP TRIGGER IF EXISTS synthetic_wait_audit ON audit_log");
    gate.release();
  }
  expect((await access.staffAccessTarget(owner, employee.userId)).revision).toBe(before.revision);
  expect(await count()).toBe(originalCount);
});
it("reserves cancellation for the verified owner and their explicit per-account grants", async () => {
  const cancel = "finance.invoices.cancel";
  expect(await access.readStaffActionOverride(owner, cancel)).toBe(true);
  expect(await access.readStaffActionOverride(otherAdmin, cancel)).toBe(false);
  expect(await access.readStaffActionOverride(employee, cancel)).toBe(false);
  await expect(edit(owner, otherAdmin, { [cancel]: true }, [cancel])).rejects.toMatchObject({ code: "delegation-bound" });
  await edit(owner, otherAdmin, { [cancel]: true });
  expect(await access.readStaffActionOverride(otherAdmin, cancel)).toBe(true);
  bindTestStaffOwner(owner.userId, "rotated");
  try {
    expect(await access.readStaffActionOverride(owner, cancel)).toBe(false);
    expect(await access.readStaffActionOverride(otherAdmin, cancel)).toBe(true);
  } finally {
    bindTestStaffOwner(owner.userId, owner.credentialVersion!);
  }
  await edit(owner, otherAdmin, { [cancel]: null });
  expect(await access.readStaffActionOverride(otherAdmin, cancel)).toBe(false);
});
it("pins the existing credential for self-password and closes alternate protected account writers", async () => {
  const client = await db.getPool().connect();
  try {
    await client.query("BEGIN");
    await expect(access.guardOwnPasswordChange(client, owner, "synthetic")).resolves.toBeUndefined();
    await expect(access.guardOwnPasswordChange(client, owner, "stale")).rejects.toMatchObject({ code: "session-expired" });
    for (const patch of [{ isActive: false }, { passwordHash: "replacement" }, { role: "assistant" }, {}]) {
      await expect(access.guardLegacyAccountWrite(client, otherAdmin, owner.userId, "update", patch)).rejects.toMatchObject({
        code: "protected-owner",
      });
    }
    await expect(access.guardLegacyAccountWrite(client, otherAdmin, null, "create")).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(access.guardLegacyAccountWrite(client, otherAdmin, employee.userId, "link")).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      access.guardLegacyAccountWrite(client, otherAdmin, employee.userId, "update", { role: "assistant", isActive: true }),
    ).resolves.toBeUndefined();
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
it("hides disabled purchases, preserves stored grants, and restores them only when the feature is enabled", async () => {
  const key = "inventory.requests.view";
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
  await edit(owner, employee, { [key]: true });
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "false");
  try {
    const hidden = await access.staffAccessTarget(owner, employee.userId);
    expect(hidden.actions.map(item => item.key)).not.toContain(key);
    expect(hidden.delegable).not.toContain(key);
    expect(hidden.actions.map(item => item.key)).toContain("inventory.costs.view");
    expect(await access.readStaffActionOverride(employee, key)).toBe(false);
    await expect(edit(owner, employee, { [key]: false })).rejects.toMatchObject({ code: "delegation-bound" });
    await edit(owner, employee, { [action]: false }, []);
    const data = (await fixture.source.query("SELECT staff_access FROM users WHERE id=$1", [employee.userId])).rows[0].staff_access;
    expect(data.overrides[key]).toBe(true);
    vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
    expect(await access.readStaffActionOverride(employee, key)).toBe(true);
    await edit(owner, employee, { [key]: null, [action]: true });
  } finally {
    vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "false");
  }
});
it("requires a current account revision and prevents a second writer from changing canonical actions", async () => {
  const { legacyPermissionRevision } = await import("../../lib/staff-access-legacy-revision");
  const { rows: [subject] } = await fixture.source.query("INSERT INTO users(username,display_name,role,password_hash,permissions) VALUES('reception-cas','Reception','reception','test',$1) RETURNING *", [JSON.stringify({ canCollectPayments: false, futureFlag: "keep" })]);
  const revision = legacyPermissionRevision(subject);
  await edit(owner, { ...employee, userId: subject.id }, { "finance.invoices.cancel": true });
  const fresh = (await fixture.source.query("SELECT * FROM users WHERE id=$1", [subject.id])).rows[0];
  expect(JSON.parse(fresh.permissions)).toEqual({ canCollectPayments: false, futureFlag: "keep", canCancelMistakenInvoices: true });
  expect(fresh.staff_access.overrides).not.toHaveProperty("finance.invoices.cancel");
  const client = await db.getPool().connect();
  try {
    await client.query("BEGIN");
    for (const expected of [undefined, revision]) {
      await expect(access.guardLegacyAccountWrite(client, owner, subject.id, "update",
        { permissions: { canUseAiChat: true } }, expected)).rejects.toMatchObject({ code: "stale-revision" });
    }
    const current = legacyPermissionRevision(fresh);
    await expect(access.guardLegacyAccountWrite(client, owner, subject.id, "update", { permissions: { canCancelMistakenInvoices: false } }, current))
      .rejects.toMatchObject({ code: "managed-target" });
    const patch = { permissions: { canUseAiChat: true } };
    await access.guardLegacyAccountWrite(client, owner, subject.id, "update", patch, current);
    expect(patch.permissions).toEqual({ ...JSON.parse(fresh.permissions), canUseAiChat: true });
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
it("fails closed on mismatched owner binding, reserved ID and malformed documents", async () => {
  bindTestStaffOwner(owner.userId, "rotated");
  try {
    expect(await access.readStaffActionOverride(employee, action)).toBe(false);
    expect(await access.staffAccessDirectory(otherAdmin, "", 0)).toEqual({ ownerVerified: false, total: 0, users: [] });
    const client = await db.getPool().connect();
    try {
      await client.query("BEGIN");
      await expect(
        access.guardLegacyAccountWrite(client, otherAdmin, owner.userId, "update", { passwordHash: "replacement" }),
      ).rejects.toMatchObject({ code: "protected-owner" });
      await expect(access.guardLegacyAccountWrite(client, otherAdmin, employee.userId, "link")).rejects.toMatchObject({
        code: "owner-unverified",
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  } finally {
    bindTestStaffOwner(owner.userId, owner.credentialVersion!);
  }
  await fixture.source.query("UPDATE users SET staff_access='{}' WHERE id=$1", [employee.userId]);
  expect(await access.readStaffActionOverride(employee, action)).toBe(false);
});
