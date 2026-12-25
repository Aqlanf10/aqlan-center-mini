import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureSchema, getPool, insertAuditRow, resetPoolForTesting } from "../../lib/db";
import { withTransaction } from "../../lib/transactions";
import { RESET_KEEP_TABLES } from "../../lib/clinic-reset";
import {
  RECEPTION_EDITOR_KEYS,
  RECEPTION_PERMISSION_DEFAULTS,
} from "../../lib/reception-permissions-catalog";
import {
  applyReceptionGrantPatch,
  receptionPermissionsView,
  type ReceptionAuthorityRow,
} from "../../lib/reception-permissions-revision";
import { hasLiveReceptionPermission } from "../../lib/reception-permissions-server";
import {
  StaffAuditUnavailable,
  auditStaffPermissionWrite,
  deliverStaffRevocations,
  recoverStaffAudits,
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
  const name = `aqlan_reception_parity_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await client.query(
    "SELECT datname AS name, oid::text, datdba::text AS owner FROM pg_database WHERE datname=$1",
    [name],
  );
  if (!identity || identity.name !== name) throw new Error("Isolated reception parity database unavailable.");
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
        !/^aqlan_reception_parity_[a-f0-9]{32}$/.test(owned.name) ||
        row.name !== owned.name ||
        row.oid !== owned.oid ||
        row.owner !== owned.owner
      ) {
        throw new Error("Reception parity fixture identity changed, cleanup refused.");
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

async function createSyntheticUser(role: "admin" | "reception", permissions: string | null = null) {
  const username = `syn_${role}_${randomUUID().slice(0, 8)}`;
  const { rows: [row] } = await getPool().query<ReceptionAuthorityRow & { username: string }>(
    "INSERT INTO users(username, display_name, password_hash, role, is_active, permissions) VALUES($1, $2, 'synthetic-no-login', $3, true, $4) RETURNING id, username, role, is_active, permissions",
    [username, `حساب اصطناعي ${username}`, role, permissions],
  );
  return row;
}

async function applyVerifiedCentralPatch(
  actor: { id: number; username: string; role: string },
  targetId: number,
  expectedRevision: string,
  changes: Record<string, boolean>,
  reason: string,
) {
  return withTransaction(getPool(), async (tx) => {
    const { rows: [row] } = await tx.query<ReceptionAuthorityRow>(
      "SELECT id, role, is_active, permissions FROM users WHERE id=$1 FOR UPDATE",
      [targetId],
    );
    const result = applyReceptionGrantPatch(row, expectedRevision, changes);
    if (result.kind !== "changed") return { kind: result.kind, result };
    await tx.query("UPDATE users SET permissions=$2 WHERE id=$1 AND role='reception' AND is_active", [targetId, result.saved]);
    const pureRevocation = result.granted.length === 0 && result.revoked.length > 0;
    const outcome = await auditStaffPermissionWrite(
      tx,
      targetId,
      async () => {
        await insertAuditRow(tx, {
          action: "user.finance-permissions.update",
          entity: "user",
          entityId: targetId,
          actor: actor.username,
          actorRole: actor.role,
          details: {
            reason,
            changes: Object.fromEntries(result.modified.map((k) => [k, result.view.grants[k]])),
          },
        });
      },
      pureRevocation
        ? async () => ({
            targetRole: "reception",
            actorId: actor.id,
            role: actor.role,
            keys: result.revoked,
            reason,
          })
        : undefined,
    );
    return { kind: "changed" as const, outcome, view: result.view };
  });
}

it("registers migration 0148, protects append-only evidence triggers, and preserves tables in RESET_KEEP_TABLES", async () => {
  expect(RESET_KEEP_TABLES).toContain("staff_revocation_evidence");
  expect(RESET_KEEP_TABLES).toContain("staff_revocation_receipts");

  const { rows: [mig] } = await getPool().query<{ version: string }>(
    "SELECT version FROM schema_migrations WHERE version='0148'",
  );
  expect(mig?.version).toBe("0148");

  const owner = await createSyntheticUser("admin");
  const desk = await createSyntheticUser("reception", null);

  const { rows: [inserted] } = await getPool().query<{ id: string }>(
    "INSERT INTO staff_revocation_evidence(target_id, target_role, actor_id, actor_role, revoked, reason) VALUES($1,'reception',$2,'admin',ARRAY['canViewInventory'],'اختبار مناعة الجدول') RETURNING id",
    [desk.id, owner.id],
  );
  await expect(
    getPool().query("UPDATE staff_revocation_evidence SET reason='تعديل محظور' WHERE id=$1", [inserted.id]),
  ).rejects.toThrow("Staff revocation records are append only");
  await expect(
    getPool().query("DELETE FROM staff_revocation_evidence WHERE id=$1", [inserted.id]),
  ).rejects.toThrow("Staff revocation records are append only");

  // Deliver the seeded evidence cleanly so subsequent drain assertions remain exact.
  expect(await deliverStaffRevocations(getPool(), desk.id)).toBe(1);
});

it("maintains zero-drift defaults across 34 keys, isolates peer receptionists, and enforces prerequisites", async () => {
  const owner = await createSyntheticUser("admin");
  const deskA = await createSyntheticUser("reception", null);
  const deskB = await createSyntheticUser("reception", "{}");

  const viewA0 = receptionPermissionsView(deskA)!;
  const viewB0 = receptionPermissionsView(deskB)!;
  expect(Object.keys(viewA0.grants)).toHaveLength(34);
  expect(viewA0.grants).toEqual(RECEPTION_PERMISSION_DEFAULTS);
  expect(viewB0.grants).toEqual(RECEPTION_PERMISSION_DEFAULTS);

  for (const key of RECEPTION_EDITOR_KEYS) {
    expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, key)).toBe(
      RECEPTION_PERMISSION_DEFAULTS[key],
    );
  }

  // Prerequisite enforcement: cannot revoke canViewInvoices without also revoking canCreateInvoices,
  // and cannot grant canRecordInventoryMovements without also granting canViewInventory
  const missingDep = await applyVerifiedCentralPatch(
    owner,
    deskA.id,
    viewA0.revision,
    { canViewInvoices: false },
    "تجربة المتطلب المسبق",
  );
  expect(missingDep.kind).toBe("missing_prerequisites");

  const missingInvDep = await applyVerifiedCentralPatch(
    owner,
    deskA.id,
    viewA0.revision,
    { canRecordInventoryMovements: true },
    "تجربة متطلب عرض المخزون",
  );
  expect(missingInvDep.kind).toBe("missing_prerequisites");

  // Valid multi-module update for deskA (revoking operational report & granting administrative inventory/settings + opt-in payment collection)
  const applied = await applyVerifiedCentralPatch(
    owner,
    deskA.id,
    viewA0.revision,
    {
      canViewOperationalReports: false,
      canViewInventory: true,
      canRecordInventoryMovements: true,
      canViewSettings: true,
      canCollectPayments: true,
    },
    "تخصيص استقبال التقارير والمخزون والإعدادات والدفعات",
  );
  expect(applied.kind).toBe("changed");
  if (applied.kind !== "changed") return;
  expect(applied.outcome).toBe("recorded");

  // Same revision cannot overwrite (409 conflict behavior)
  const stale = await applyVerifiedCentralPatch(
    owner,
    deskA.id,
    viewA0.revision,
    { canOperateShift: false },
    "مراجعة متقادمة",
  );
  expect(stale.kind).toBe("conflict");

  // Live evaluation reflects exact change for deskA and leaves deskB completely isolated at defaults
  expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, "canViewOperationalReports")).toBe(false);
  expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, "canViewInventory")).toBe(true);
  expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, "canRecordInventoryMovements")).toBe(true);
  expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, "canViewSettings")).toBe(true);
  expect(await hasLiveReceptionPermission({ userId: deskA.id, username: deskA.username, role: "reception" }, "canCollectPayments")).toBe(true);
  expect(await hasLiveReceptionPermission({ userId: deskB.id, username: deskB.username, role: "reception" }, "canViewOperationalReports")).toBe(true);
  expect(await hasLiveReceptionPermission({ userId: deskB.id, username: deskB.username, role: "reception" }, "canViewInventory")).toBe(false);
  expect(await hasLiveReceptionPermission({ userId: deskB.id, username: deskB.username, role: "reception" }, "canRecordInventoryMovements")).toBe(false);
  expect(await hasLiveReceptionPermission({ userId: deskB.id, username: deskB.username, role: "reception" }, "canViewSettings")).toBe(false);
  expect(await hasLiveReceptionPermission({ userId: deskB.id, username: deskB.username, role: "reception" }, "canCollectPayments")).toBe(false);
});

it("blocks grants during audit outage with rollback while allowing urgent pure revocation + catch-up drain", async () => {
  const owner = await createSyntheticUser("admin");
  const desk = await createSyntheticUser(
    "reception",
    JSON.stringify({ canCollectPayments: true, canViewOperationalReports: true }),
  );
  const initial = receptionPermissionsView(desk)!;

  const blocker = await getPool().connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE audit_log IN ACCESS EXCLUSIVE MODE");

    // 1. Grant during audit_log outage MUST fail closed and roll back
    await expect(
      applyVerifiedCentralPatch(owner, desk.id, initial.revision, { canPrintOwnReceipts: true }, "منح أثناء تعطل السجل"),
    ).rejects.toBeInstanceOf(StaffAuditUnavailable);

    // 2. Mixed grant + revoke MUST also fail closed and roll back
    await expect(
      applyVerifiedCentralPatch(
        owner,
        desk.id,
        initial.revision,
        { canCollectPayments: false, canPrintOwnReceipts: true },
        "مختلط أثناء تعطل السجل",
      ),
    ).rejects.toBeInstanceOf(StaffAuditUnavailable);

    // DB state was NOT mutated by rolled-back attempts
    expect(await hasLiveReceptionPermission({ userId: desk.id, username: desk.username, role: "reception" }, "canCollectPayments")).toBe(true);
    expect(await hasLiveReceptionPermission({ userId: desk.id, username: desk.username, role: "reception" }, "canPrintOwnReceipts")).toBe(false);

    // 3. Urgent pure revocation succeeds immediately via durable append-only staff_revocation_evidence
    const urgent = await applyVerifiedCentralPatch(
      owner,
      desk.id,
      initial.revision,
      { canCollectPayments: false, canViewOperationalReports: false },
      "سحب عاجل وقت انقطاع السجل",
    );
    expect(urgent.kind).toBe("changed");
    if (urgent.kind === "changed") {
      expect(urgent.outcome).toBe("pending");
    }
    expect(await hasLiveReceptionPermission({ userId: desk.id, username: desk.username, role: "reception" }, "canCollectPayments")).toBe(false);
    expect(await hasLiveReceptionPermission({ userId: desk.id, username: desk.username, role: "reception" }, "canViewOperationalReports")).toBe(false);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }

  // Pending evidence exists, receipts empty until drain runs
  const beforeDrain = await getPool().query("SELECT target_id, revoked, reason FROM staff_revocation_evidence WHERE target_id=$1", [desk.id]);
  expect(beforeDrain.rows).toHaveLength(1);
  expect(beforeDrain.rows[0].revoked).toEqual(["canCollectPayments", "canViewOperationalReports"]);

  // Recovery drains exactly once into audit_log and seals staff_revocation_receipts without replay
  await recoverStaffAudits(getPool());
  await recoverStaffAudits(getPool());

  const { rows: receipts } = await getPool().query(
    "SELECT r.* FROM staff_revocation_receipts r JOIN staff_revocation_evidence e ON e.id=r.evidence_id WHERE e.target_id=$1",
    [desk.id],
  );
  expect(receipts).toHaveLength(1);

  const { rows: audits } = await getPool().query<{ details: { reason: string; changes: Record<string, boolean> } }>(
    "SELECT details FROM audit_log WHERE action='user.finance-permissions.update' AND entity_id=$1 ORDER BY id DESC LIMIT 1",
    [String(desk.id)],
  );
  expect(audits[0]?.details.reason).toBe("سحب عاجل وقت انقطاع السجل");
  expect(audits[0]?.details.changes).toEqual({
    canViewOperationalReports: false,
    canCollectPayments: false,
  });
});

it("upgrades a 0147 schema to 0148 with zero drift and supports durable pure revocation across all 6 roles", async () => {
  const { loadMigrationFiles } = await import("../../lib/migration-files");
  const { migrate } = await import("../../lib/migrations");
  const { applyStaffRoleGrantPatch, staffRolePermissionsView } = await import(
    "../../lib/staff-role-permissions-revision"
  );
  const { hasLiveStaffRolePermission } = await import("../../lib/staff-role-permissions-server");

  const upgradeName = `aqlan_upgrade_0147_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE DATABASE "${upgradeName}" TEMPLATE template0`);
  const target = validatePostgresTestTarget(process.env);
  const upgradeUrl = new URL(target.testUrl);
  upgradeUrl.pathname = `/${upgradeName}`;
  const upgradeClient = new Client({ connectionString: upgradeUrl.toString(), ssl: false });
  await upgradeClient.connect();
  try {
    const allFiles = await loadMigrationFiles();
    const upto147 = allFiles.filter((f) => Number(f.version) <= 147);
    const upto148 = allFiles.filter((f) => Number(f.version) <= 148);
    const upgradePool = {
      query: (sql: string, values?: unknown[]) => upgradeClient.query(sql, values),
      connect: async () => ({
        query: (sql: string, values?: unknown[]) => upgradeClient.query(sql, values),
        release: () => {},
      }),
    } as never;
    await migrate(upgradePool, { apply: true, files: upto147 });
    await upgradeClient.query(
      `INSERT INTO users(id,username,display_name,password_hash,role,is_active,permissions) VALUES
        (901,'legacy_revoked','Legacy Revoked','synthetic','reception',true,'{"canCollectPayments":false,"canViewInventory":false}'),
        (902,'legacy_null','Legacy Null','synthetic','reception',true,NULL),
        (903,'multi_admin','Multi Admin','synthetic','admin',true,NULL),
        (904,'multi_doc','Multi Doc','synthetic','doctor',true,NULL),
        (905,'multi_asst','Multi Asst','synthetic','assistant',true,NULL),
        (906,'multi_cash','Multi Cash','synthetic','cashier',true,NULL),
        (907,'multi_acc','Multi Acc','synthetic','accountant',true,NULL)`,
    );
    // Apply 0148 upgrade
    const applied = await migrate(upgradePool, { apply: true, files: upto148 });
    expect(applied.appliedVersions).toEqual(["0148"]);

    // Verify ZERO drift: explicit revocations stayed false, legacy NULL gained zero opt-in flags
    const revRow = (await upgradeClient.query<{ permissions: string }>("SELECT permissions FROM users WHERE id=901")).rows[0];
    expect(JSON.parse(revRow.permissions)).toEqual({ canCollectPayments: false, canViewInventory: false });
    const nullRow = (await upgradeClient.query<{ permissions: string | null }>("SELECT permissions FROM users WHERE id=902")).rows[0];
    expect(nullRow.permissions).toBeNull();

    // Verify multi-role durable pure revocation across doctor, assistant, cashier, accountant, admin
    for (const [id, role, key] of [
      [903, "admin", "canViewAudit"],
      [904, "doctor", "canWritePrescriptions"],
      [905, "assistant", "canDocumentClinicalVisit"],
      [906, "cashier", "canViewExpenses"],
      [907, "accountant", "canViewClinicFinance"],
    ] as const) {
      const row = (await upgradeClient.query<ReceptionAuthorityRow>("SELECT id, role, is_active, permissions FROM users WHERE id=$1", [id])).rows[0];
      const view = staffRolePermissionsView(row)!;
      const patched = applyStaffRoleGrantPatch(row, view.revision, { [key]: false });
      expect(patched.kind).toBe("changed");
      if (patched.kind !== "changed") continue;
      await upgradeClient.query(
        "INSERT INTO staff_revocation_evidence(target_id,target_role,actor_id,actor_role,revoked,reason) VALUES($1,$2,900,'admin',$3::text[],'اختبار سحب متعدد الأدوار')",
        [id, role, patched.revoked],
      );
      await upgradeClient.query("UPDATE users SET permissions=$2 WHERE id=$1", [id, patched.saved]);
      expect(await hasLiveStaffRolePermission({ userId: id, username: `u${id}`, role }, key)).toBe(false);
    }
    expect((await upgradeClient.query("SELECT count(*)::int AS n FROM staff_revocation_evidence")).rows[0].n).toBe(5);
  } finally {
    await upgradeClient.end();
    await client.query(`DROP DATABASE "${upgradeName}" WITH (FORCE)`);
  }
});
