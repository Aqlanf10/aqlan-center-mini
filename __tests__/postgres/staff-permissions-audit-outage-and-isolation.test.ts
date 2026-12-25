import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureSchema, getPool, insertAuditRow, resetPoolForTesting } from "../../lib/db";
import { withTransaction } from "../../lib/transactions";
import {
  applyStaffRoleGrantPatch,
  staffRolePermissionsView,
  type StaffRoleAuthorityRow,
} from "../../lib/staff-role-permissions-revision";
import { applyReceptionGrantPatch, receptionPermissionsView } from "../../lib/reception-permissions-revision";
import { RECEPTION_EDITOR_KEYS } from "../../lib/reception-permissions-catalog";
import { ROLE_PERMISSION_SPECS } from "../../lib/staff-role-permissions-catalog";
import { STAFF_REVOCATION_KEYS_EXTENSION_SQL } from "../../lib/staff-revocation-keys-extension-schema";
import { STAFF_REVOCATION_GOVERNANCE_KEYS_SQL, STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION } from "../../lib/staff-revocation-governance-keys-schema";
import { hasLiveStaffRolePermission } from "../../lib/staff-role-permissions-server";
import {
  StaffAuditUnavailable,
  auditStaffPermissionWrite,
  deliverStaffRevocations,
} from "../../lib/staff-revocation-delivery";
import { validatePostgresTestTarget } from "./_safe-target";

let client: Client;
let owned: { name: string; oid: string; owner: string } | undefined;
const envKeys = ["DATABASE_URL", "SKIP_SEED", "DB_POOL_MAX"] as const;
const env = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env);
  client = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await client.connect();
  const name = `aqlan_staff_perm_final_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await client.query(
    "SELECT datname AS name, oid::text, datdba::text AS owner FROM pg_database WHERE datname=$1",
    [name],
  );
  if (!identity || identity.name !== name) throw new Error("Isolated staff permission database unavailable.");
  owned = identity;
  const url = new URL(target.testUrl);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
  process.env.SKIP_SEED = "true";
  process.env.DB_POOL_MAX = "6";
  await resetPoolForTesting();
  await ensureSchema();
});

afterAll(async () => {
  try {
    await resetPoolForTesting();
    if (owned && client) {
      const { rows: [row] } = await client.query(
        "SELECT datname AS name, oid::text, datdba::text AS owner FROM pg_database WHERE datname=$1",
        [owned.name],
      );
      if (
        !row ||
        !/^aqlan_staff_perm_final_[a-f0-9]{32}$/.test(owned.name) ||
        row.name !== owned.name ||
        row.oid !== owned.oid ||
        row.owner !== owned.owner
      ) {
        throw new Error("Staff permission fixture identity changed, cleanup refused.");
      }
      await client.query(`DROP DATABASE "${owned.name}"`);
    }
  } finally {
    await client?.end();
    for (const key of envKeys) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  }
});

async function createUser(role: "admin" | "doctor" | "reception", permissions: string | null = null) {
  const username = `syn_${role}_${randomUUID().slice(0, 8)}`;
  const { rows: [row] } = await getPool().query<StaffRoleAuthorityRow & { username: string }>(
    `INSERT INTO users(username, display_name, password_hash, role, is_active, permissions)
     VALUES ($1, $2, 'synthetic-no-login', $3, true, $4)
     RETURNING id, username, role, is_active, permissions`,
    [username, `حساب اصطناعي ${username}`, role, permissions],
  );
  return row;
}

async function applyRoleGrantWrite(
  actor: { id: number; username: string; role: string },
  targetId: number,
  expectedRevision: string,
  changes: Record<string, boolean>,
  reason: string,
) {
  return withTransaction(getPool(), async (tx) => {
    const { rows: [row] } = await tx.query<StaffRoleAuthorityRow>(
      "SELECT id, role, is_active, permissions FROM users WHERE id=$1 FOR UPDATE",
      [targetId],
    );
    const result = applyStaffRoleGrantPatch(row, expectedRevision, changes);
    if (result.kind !== "changed") return { kind: result.kind, result };
    await tx.query(
      "UPDATE users SET permissions=$2 WHERE id=$1 AND role=$3 AND is_active",
      [targetId, result.saved, row.role],
    );
    const pureRevocation = result.granted.length === 0 && result.revoked.length > 0;
    const outcome = await auditStaffPermissionWrite(
      tx,
      targetId,
      async () => {
        await insertAuditRow(tx, {
          action: "user.role-permissions.update",
          entity: "user",
          entityId: targetId,
          actor: actor.username,
          actorRole: actor.role,
          details: {
            targetRole: row.role,
            reason,
            changes: Object.fromEntries(result.modified.map((k) => [k, result.view.grants[k]])),
          },
        });
      },
      pureRevocation
        ? async () => ({
            targetRole: result.role,
            actorId: actor.id,
            role: actor.role,
            keys: result.revoked,
            reason,
          })
        : undefined,
    );
    return { kind: "changed" as const, outcome, result };
  });
}

async function applyReceptionGrantWrite(
  actor: { id: number; username: string; role: string },
  targetId: number,
  expectedRevision: string,
  changes: Record<string, boolean>,
  reason: string,
) {
  return withTransaction(getPool(), async tx => {
    const { rows: [row] } = await tx.query<StaffRoleAuthorityRow>(
      "SELECT id,role,is_active,permissions FROM users WHERE id=$1 FOR UPDATE", [targetId]);
    const result = applyReceptionGrantPatch(row, expectedRevision, changes);
    if (result.kind !== "changed") return { kind: result.kind, result };
    await tx.query("UPDATE users SET permissions=$2 WHERE id=$1 AND role='reception' AND is_active", [targetId, result.saved]);
    const pureRevocation = !result.granted.length && result.revoked.length > 0;
    const outcome = await auditStaffPermissionWrite(tx, targetId, async () => {
      await insertAuditRow(tx, {
        action: "user.finance-permissions.update", entity: "user", entityId: targetId,
        actor: actor.username, actorRole: actor.role,
        details: { targetRole: "reception", reason, changes: Object.fromEntries(result.modified.map(key => [key, result.view.grants[key]])) },
      });
    }, pureRevocation ? async () => ({
      targetRole: "reception", actorId: actor.id, role: actor.role, keys: result.revoked, reason,
    }) : undefined);
    return { kind: "changed" as const, outcome, result };
  });
}

describe("Staff permissions 0170 keys, per-account isolation, and audit-outage atomicity (PostgreSQL 18)", () => {
  it("isolates grants and revocations per account within the same role and reports explicit origins", async () => {
    const owner = await createUser("admin");
    const adminA = await createUser("admin");
    const adminB = await createUser("admin");
    const docA = await createUser("doctor");
    const docB = await createUser("doctor");

    const viewA = staffRolePermissionsView(adminA)!;
    expect(viewA.origins.canCorrectInvoices).toBe("inherited");
    expect(viewA.origins.canApproveProcurement).toBe("inherited");

    // Revoke newly separated controls on adminA only
    const res = await applyRoleGrantWrite(
      owner,
      adminA.id,
      viewA.revision,
      { canCorrectInvoices: false, canApproveProcurement: false, canDisburseHrPayroll: false },
      "تقييد حساب المدير الأول فقط",
    );
    expect(res.kind).toBe("changed");
    if (res.kind === "changed") {
      expect(res.outcome).toBe("recorded");
      expect(res.result.view.origins.canCorrectInvoices).toBe("explicit_deny");
      expect(res.result.view.origins.canApproveProcurement).toBe("explicit_deny");
    }

    // adminA denied; sibling adminB unaffected
    expect(await hasLiveStaffRolePermission({ userId: adminA.id, username: adminA.username, role: "admin" }, "canCorrectInvoices")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: adminA.id, username: adminA.username, role: "admin" }, "canApproveProcurement")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: adminA.id, username: adminA.username, role: "admin" }, "canDisburseHrPayroll")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: adminB.id, username: adminB.username, role: "admin" }, "canCorrectInvoices")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: adminB.id, username: adminB.username, role: "admin" }, "canApproveProcurement")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: adminB.id, username: adminB.username, role: "admin" }, "canDisburseHrPayroll")).toBe(true);

    // Doctor per-account isolation for canManageRadiologyRequests & canViewAllPatients
    const docViewA = staffRolePermissionsView(docA)!;
    const docRes = await applyRoleGrantWrite(
      owner,
      docA.id,
      docViewA.revision,
      { canManageRadiologyRequests: false, canViewAllPatients: true },
      "تخصيص صلاحيات الطبيب الأول",
    );
    expect(docRes.kind).toBe("changed");
    if (docRes.kind === "changed") {
      expect(docRes.result.view.origins.canManageRadiologyRequests).toBe("explicit_deny");
      expect(docRes.result.view.origins.canViewAllPatients).toBe("explicit_grant");
    }
    expect(await hasLiveStaffRolePermission({ userId: docA.id, username: docA.username, role: "doctor" }, "canManageRadiologyRequests")).toBe(false);
    expect(await hasLiveStaffRolePermission({ userId: docA.id, username: docA.username, role: "doctor" }, "canViewAllPatients")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: docB.id, username: docB.username, role: "doctor" }, "canManageRadiologyRequests")).toBe(true);
    expect(await hasLiveStaffRolePermission({ userId: docB.id, username: docB.username, role: "doctor" }, "canViewAllPatients")).toBe(false);
  });

  it("during audit outage: blocks grants, allows emergency revocation of 0170 keys with durable proof, and leaves zero partial mutation if proof fails", async () => {
    const owner = await createUser("admin");
    const adminTarget = await createUser("admin");
    const docTarget = await createUser("doctor");

    const locker = new Client({ connectionString: process.env.DATABASE_URL, ssl: false });
    await locker.connect();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");

      // 1) Grant during audit outage MUST fail closed and leave DB unchanged
      const docBefore = staffRolePermissionsView(docTarget)!;
      await expect(
        applyRoleGrantWrite(owner, docTarget.id, docBefore.revision, { canViewAllPatients: true }, "منح أثناء عطل التدقيق"),
      ).rejects.toThrow(StaffAuditUnavailable);

      const { rows: [docAfterFailedGrant] } = await getPool().query<StaffRoleAuthorityRow>(
        "SELECT id, role, is_active, permissions FROM users WHERE id=$1",
        [docTarget.id],
      );
      expect(docAfterFailedGrant.permissions).toBe(docTarget.permissions);

      // 2) Emergency revocation of newly added 0170 keys MUST succeed atomically with durable proof
      const adminBefore = staffRolePermissionsView(adminTarget)!;
      const emergencyRes = await applyRoleGrantWrite(
        owner,
        adminTarget.id,
        adminBefore.revision,
        {
          canCorrectInvoices: false,
          canApproveProcurement: false,
          canExportAppointments: false,
          canManageSupplierFinance: false,
          canApproveHrLeaves: false,
          canDisburseHrPayroll: false,
        },
        "سحب عاجل أثناء توقف التدقيق",
      );
      expect(emergencyRes.kind).toBe("changed");
      if (emergencyRes.kind === "changed") {
        expect(emergencyRes.outcome).toBe("pending");
      }

      const { rows: evidenceRows } = await getPool().query<{ revoked: string[] }>(
        "SELECT revoked FROM staff_revocation_evidence WHERE target_id=$1",
        [adminTarget.id],
      );
      expect(evidenceRows).toHaveLength(1);
      expect(evidenceRows[0].revoked).toEqual(
        expect.arrayContaining([
          "canCorrectInvoices",
          "canApproveProcurement",
          "canExportAppointments",
          "canManageSupplierFinance",
          "canApproveHrLeaves",
          "canDisburseHrPayroll",
        ]),
      );

      // 3) If proof storage ALSO fails during audit outage -> ZERO partial mutation (full rollback)
      await locker.query("LOCK TABLE staff_revocation_evidence IN ACCESS EXCLUSIVE MODE");
      const { rows: [adminMid] } = await getPool().query<StaffRoleAuthorityRow>(
        "SELECT id, role, is_active, permissions FROM users WHERE id=$1",
        [adminTarget.id],
      );
      const midView = staffRolePermissionsView(adminMid)!;
      await expect(
        applyRoleGrantWrite(
          owner,
          adminTarget.id,
          midView.revision,
          { canManageHrContracts: false },
          "سحب عاجل أثناء تعطل مخزن الإثبات",
        ),
      ).rejects.toThrow();

      const { rows: [adminAfterProofFailure] } = await getPool().query<StaffRoleAuthorityRow>(
        "SELECT id, role, is_active, permissions FROM users WHERE id=$1",
        [adminTarget.id],
      );
      // Permissions must remain byte-for-byte identical to before the failed proof attempt!
      expect(adminAfterProofFailure.permissions).toBe(adminMid.permissions);
      expect(
        await hasLiveStaffRolePermission({ userId: adminTarget.id, username: adminTarget.username, role: "admin" }, "canManageHrContracts"),
      ).toBe(true);

      await locker.query("ROLLBACK");

      // 4) Once audit recovers, durable proof drains into audit_log + staff_revocation_receipts
      const drained = await deliverStaffRevocations(getPool(), adminTarget.id);
      expect(drained).toBe(1);

      const { rows: receipts } = await getPool().query<{ evidence_id: string; audit_id: string }>(
        `SELECT r.evidence_id::text, r.audit_id::text
           FROM staff_revocation_receipts r
           JOIN staff_revocation_evidence e ON e.id = r.evidence_id
          WHERE e.target_id = $1`,
        [adminTarget.id],
      );
      expect(receipts).toHaveLength(1);
    } finally {
      await locker.query("ROLLBACK").catch(() => {});
      await locker.end();
    }
  });
  it("0174 permits every new role-eligible key in emergency evidence, denies outage grants, then re-grants with immutable receipts", async () => {
    const migration = await getPool().query("SELECT version,name,checksum,adopted FROM schema_migrations WHERE version='0174'");
    expect(migration.rows).toEqual([{
      version: "0174", name: STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION.name,
      checksum: STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION.checksum, adopted: false,
    }]);
    const extract = (sql: string) => [...sql.matchAll(/'([A-Za-z]+)'/g)].map(match => match[1]);
    const previous = new Set(extract(STAFF_REVOCATION_KEYS_EXTENSION_SQL));
    const newlyAllowed = extract(STAFF_REVOCATION_GOVERNANCE_KEYS_SQL).filter(key => !previous.has(key));
    expect(newlyAllowed).toHaveLength(16);
    const owner = await createUser("admin");
    const targets = await Promise.all((["admin", "doctor", "reception"] as const).map(async role => {
      const roleKeys = role === "reception" ? RECEPTION_EDITOR_KEYS : ROLE_PERMISSION_SPECS[role].map(spec => spec.key);
      const keys = newlyAllowed.filter(key => (roleKeys as readonly string[]).includes(key));
      const grants = Object.fromEntries(keys.map(key => [key, true]));
      return { role, keys, target: await createUser(role, JSON.stringify(grants)), grants,
        revoked: Object.fromEntries(keys.map(key => [key, false])) };
    }));
    expect(new Set(targets.flatMap(target => target.keys))).toEqual(new Set(newlyAllowed));
    const write = (role: string) => role === "reception" ? applyReceptionGrantWrite : applyRoleGrantWrite;
    const read = async (id: number) => (await getPool().query<StaffRoleAuthorityRow>(
      "SELECT id, role, is_active, permissions FROM users WHERE id=$1", [id])).rows[0];
    const view = (row: StaffRoleAuthorityRow) => row.role === "reception"
      ? receptionPermissionsView(row)! : staffRolePermissionsView(row)!;
    const locker = new Client({ connectionString: process.env.DATABASE_URL, ssl: false });
    await locker.connect();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");
      for (const target of targets) {
        const result = await write(target.role)(owner, target.target.id, view(target.target).revision, target.revoked, "synthetic 0174 emergency");
        expect(result).toMatchObject({ kind: "changed", outcome: "pending" });
        const current = await read(target.target.id);
        for (const key of target.keys) expect((view(current).grants as Record<string, boolean>)[key]).toBe(false);
        await expect(write(target.role)(owner, target.target.id, view(current).revision, target.grants, "synthetic refused grant")).rejects.toThrow(StaffAuditUnavailable);
        expect((await read(target.target.id)).permissions).toBe(current.permissions);
      }
      await locker.query("ROLLBACK");
      for (const target of targets) {
        expect(await deliverStaffRevocations(getPool(), target.target.id)).toBe(1);
        const before = await getPool().query(
          "SELECT e.*, r.audit_id::text,r.delivered_at FROM staff_revocation_evidence e JOIN staff_revocation_receipts r ON r.evidence_id=e.id WHERE e.target_id=$1", [target.target.id]);
        expect(before.rows).toHaveLength(1);
        expect(new Set(before.rows[0].revoked)).toEqual(new Set(target.keys));
        const current = await read(target.target.id);
        const restored = await write(target.role)(owner, target.target.id, view(current).revision, target.grants, "synthetic 0174 restored");
        expect(restored).toMatchObject({ kind: "changed", outcome: "recorded" });
        const restoredRow = await read(target.target.id);
        for (const key of target.keys) {
          expect((view(restoredRow).grants as Record<string, boolean>)[key]).toBe(true);
        }
        const after = await getPool().query(
          "SELECT e.*, r.audit_id::text,r.delivered_at FROM staff_revocation_evidence e JOIN staff_revocation_receipts r ON r.evidence_id=e.id WHERE e.target_id=$1", [target.target.id]);
        expect(after.rows).toEqual(before.rows);
      }
      const invalid = async (keys: (string | null)[]) => getPool().query(
        "INSERT INTO staff_revocation_evidence(target_id,target_role,actor_id,actor_role,revoked,reason) VALUES ($1,'admin',$2,'admin',$3::text[],'synthetic invalid')",
        [targets[0].target.id, owner.id, keys]);
      for (const keys of [[], ["notADelegableGrant"], ["canUseMessages", null], Array(121).fill("canUseMessages")]) {
        await expect(invalid(keys)).rejects.toMatchObject({ code: "23514" });
      }
      for (const table of ["staff_revocation_evidence", "staff_revocation_receipts"]) {
        await expect(getPool().query(`UPDATE ${table} SET ${table.endsWith("evidence") ? "reason=reason" : "audit_id=audit_id"}`)).rejects.toThrow("append only");
        await expect(getPool().query(`DELETE FROM ${table}`)).rejects.toThrow("append only");
        // TRUNCATE ... CASCADE is still confined to the synthetic fixture; both
        // original statement-level immutable triggers must refuse it.
        await expect(getPool().query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow("append only");
      }
    } finally {
      await locker.query("ROLLBACK").catch(() => {});
      await locker.end();
    }
  });

});
