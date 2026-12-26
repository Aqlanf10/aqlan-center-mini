import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createIsolatedDatabase, adminClient } from "./_setup";
import { ROLES } from "../../lib/roles";
import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";

const state = vi.hoisted(() => ({ session: null as SessionPayload | null, ownerId: 0 }));
vi.mock("@/lib/session", () => ({ requireSession: async () => state.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: async (session: SessionPayload | null) => ({
    proofState: "active", boundOwnerUserId: state.ownerId, bindingGeneration: "1",
    scope: { clinic: "qa-mini", environment: "test" },
    isVerifiedOwner: !!session && session.userId === state.ownerId,
    state: session?.userId === state.ownerId ? "bound_self" : "bound_other",
    authorizationFingerprint: session?.userId === state.ownerId ? "synthetic-owner-proof" : null,
    account: session ? { id: session.userId, role: session.role, credentialVersion: session.credentialVersion } : null,
  }),
}));

const name = `aqlan_full_backup_grant_${randomUUID().replaceAll("-", "")}`;
let db: typeof import("../../lib/db");
let api: typeof import("../../app/api/staff-access/[id]/backup-download/route");
let authority: typeof import("../../lib/full-backup-grant");
const ownerSession = () => ({
  userId: state.ownerId, role: "admin", username: "synthetic_owner",
  expiresAt: Date.now() + 100_000, credentialVersion: sessionCredentialVersion("owner-synthetic-hash"),
});
const target = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
async function update(id: number, revision: string, granted: boolean) {
  return api.PATCH(new Request("https://synthetic.invalid/api/staff-access/2/backup-download", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision, granted, reason: "synthetic audit exercise" }),
  }), target(id));
}
beforeAll(async () => {
  process.env.DATABASE_URL = await createIsolatedDatabase(name);
  process.env.SESSION_SECRET = "synthetic-full-backup-grant-test-credential-secret";
  process.env.SKIP_SEED = "true";
  db = await import("../../lib/db");
  api = await import("../../app/api/staff-access/[id]/backup-download/route");
  authority = await import("../../lib/full-backup-grant");
  await db.resetPoolForTesting();
  await db.ensureSchema();
  const { rows } = await db.getPool().query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES ('synthetic_owner','Owner','owner-synthetic-hash','admin',true) RETURNING id");
  state.ownerId = rows[0].id;
}, 240000);
afterAll(async () => {
  await db?.resetPoolForTesting();
  const admin = adminClient("postgres");
  await admin.connect();
  try {
    if (!/^aqlan_full_backup_grant_[a-f0-9]{32}$/.test(name)) throw Error("Unsafe synthetic cleanup");
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally { await admin.end(); }
});

describe("0177 explicit grant, atomic owner-only writes and non-resurrection", () => {
  it.each(ROLES)("owner may grant/revoke %s, while self or delegated admin cannot grant", async role => {
    const username = "synthetic_" + role + "_" + randomUUID().slice(0,8);
    const { rows: [row] } = await db.getPool().query(
      "INSERT INTO users(username,display_name,password_hash,role,is_active,permissions) VALUES ($1,$1,'synthetic-hash',$2,true,$3) RETURNING id,full_backup_download_grant",
      [username, role, JSON.stringify({ canExportData: true, canManageUsers: true })],
    );
    expect(row.full_backup_download_grant).toBeNull();
    const staff: SessionPayload = { userId: row.id, username, role, expiresAt: Date.now()+10000,
      credentialVersion: sessionCredentialVersion("synthetic-hash") };
    state.session = staff;
    expect(await authority.fullBackupDownloadDecision(staff)).toBe(403);
    expect((await update(row.id, "0".repeat(64), true)).status).toBe(403);
    state.session = ownerSession();
    const get = await api.GET(new Request("https://synthetic.invalid"), target(row.id));
    expect(get.status).toBe(200);
    const initial = await get.json();
    expect(initial.granted).toBe(false);
    const yes = await update(row.id, initial.revision, true);
    expect(yes.status).toBe(200);
    const granted = await yes.json();
    expect(granted.granted).toBe(true);
    expect(await authority.fullBackupDownloadDecision(staff)).toBe(200);
    expect((await update(row.id, initial.revision, false)).status).toBe(409);
    state.session = staff;
    expect((await update(row.id, granted.revision, true)).status).toBe(403);
    state.session = ownerSession();
    const no = await update(row.id, granted.revision, false);
    expect(no.status).toBe(200);
    expect(await authority.fullBackupDownloadDecision(staff)).toBe(403);
    const changes = await db.getPool().query("SELECT details->'changes' AS changes FROM audit_log WHERE action='user.full-backup-permission.update' AND entity_id=$1 ORDER BY id",[String(row.id)]);
    expect(changes.rows).toEqual([{changes:{canDownloadFullBackup:true}},{changes:{canDownloadFullBackup:false}}]);
  });

  it("clears an existing grant after disabling/reactivating and never serializes a live grant in backup", async () => {
    const { rows:[row] } = await db.getPool().query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES ('synthetic_reactivation','synthetic','synthetic-hash','assistant',true) RETURNING id");
    state.session = ownerSession();
    let view = await (await api.GET(new Request("https://synthetic.invalid"), target(row.id))).json();
    expect((await update(row.id, view.revision, true)).status).toBe(200);
    const staff = { userId:row.id, username:"synthetic_reactivation", role:"assistant", expiresAt:Date.now()+10000, credentialVersion:sessionCredentialVersion("synthetic-hash") };
    expect(await authority.fullBackupDownloadDecision(staff)).toBe(200);
    // Direct snapshot includes the audit history and null execution authority; no grant resurrects on restore.
    const chunks = [];
    for await (const line of db.backupSqlLines()) if (line.startsWith('INSERT INTO users (') && line.includes("synthetic_reactivation")) chunks.push(line);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).not.toContain('"generation"');
    expect(chunks[0]).toContain('"full_backup_download_grant"');
    expect(chunks[0]).toMatch(/, NULL\);\n$/);
    await db.getPool().query("UPDATE users SET is_active=false WHERE id=$1", [row.id]);
    await db.getPool().query("UPDATE users SET is_active=true WHERE id=$1", [row.id]);
    expect(await authority.fullBackupDownloadDecision(staff)).toBe(403);
    view = await (await api.GET(new Request("https://synthetic.invalid"), target(row.id))).json();
    expect(view.granted).toBe(false);
  }, 240000);
  it("blocks grants during audit outage, records durable revocation and drains it after recovery", async () => {
    const { rows:[row] } = await db.getPool().query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES ('synthetic_outage','synthetic','synthetic-hash','reception',true) RETURNING id");
    state.session = ownerSession();
    const endpoint = new Request("https://synthetic.invalid");
    let grant = await (await api.GET(endpoint, target(row.id))).json();
    expect((await update(row.id, grant.revision, true)).status).toBe(200);
    grant = await (await api.GET(endpoint, target(row.id))).json();
    const locker = await db.getPool().connect();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");
      const revoked = await update(row.id, grant.revision, false);
      expect(revoked.status).toBe(200);
      expect((await revoked.json()).auditPending).toBe(true);
      const evidence = await db.getPool().query("SELECT revoked FROM staff_revocation_evidence WHERE target_id=$1", [row.id]);
      expect(evidence.rows).toEqual([{revoked:["canDownloadFullBackup"]}]);
      const current = await (await api.GET(endpoint, target(row.id))).json();
      expect(current.granted).toBe(false);
      expect((await update(row.id, current.revision, true)).status).toBe(503);
    } finally { await locker.query("ROLLBACK"); locker.release(); }
    const { deliverStaffRevocations } = await import("../../lib/staff-revocation-delivery");
    expect(await deliverStaffRevocations(db.getPool(), row.id)).toBe(1);
    const recovered = await db.getPool().query("SELECT details->'changes' AS changes FROM audit_log WHERE action='user.full-backup-permission.update' AND entity_id=$1 ORDER BY id", [String(row.id)]);
    expect(recovered.rows).toEqual([{changes:{canDownloadFullBackup:true}},{changes:{canDownloadFullBackup:false}}]);
  });

});
