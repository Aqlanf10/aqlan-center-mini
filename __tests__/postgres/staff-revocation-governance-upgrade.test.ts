import { expect, it } from "vitest";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import { STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION } from "../../lib/staff-revocation-governance-keys-schema";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";

it("numbered upgrade 0173 to 0174 preserves previous emergency evidence, receipts, immutable triggers and exact ledger", async () => {
  const fixture = await openBackupTimestampFixture(process.env);
  try {
    const pool = fixture.source;
    const files = (await loadMigrationFiles()).filter(file => file.version <= "0174");
    const previous = files.filter(file => file.version < "0174");
    expect(previous.at(-1)?.version).toBe("0173");
    await migrate(pool, { apply: true, files: previous });
    const { rows: [older] } = await pool.query(
      "INSERT INTO staff_revocation_evidence(target_id,target_role,actor_id,actor_role,revoked,reason) VALUES (404,'doctor',101,'admin',ARRAY['canViewPlans'],'synthetic older proof') RETURNING id");
    await pool.query("INSERT INTO staff_revocation_receipts(evidence_id,audit_id) VALUES ($1,99)", [older.id]);
    const before = await pool.query(
      "SELECT e.*,r.audit_id::text,r.delivered_at FROM staff_revocation_evidence e JOIN staff_revocation_receipts r ON r.evidence_id=e.id");
    const ledgerBefore = await pool.query("SELECT version,name,checksum,adopted FROM schema_migrations ORDER BY version");
    await expect(pool.query(
      "INSERT INTO staff_revocation_evidence(target_id,target_role,actor_id,actor_role,revoked,reason) VALUES (404,'doctor',101,'admin',ARRAY['canUseMessages'],'synthetic new proof')"
    )).rejects.toMatchObject({ code: "23514" });

    expect((await migrate(pool, { apply: true, files })).appliedVersions).toEqual(["0174"]);
    expect((await migrate(pool, { apply: true, files })).appliedVersions).toEqual([]);
    const ledgerAfter = await pool.query("SELECT version,name,checksum,adopted FROM schema_migrations ORDER BY version");
    expect(ledgerAfter.rows.slice(0, -1)).toEqual(ledgerBefore.rows);
    expect(ledgerAfter.rows.at(-1)).toEqual({
      version: "0174", name: STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION.name,
      checksum: STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION.checksum, adopted: false,
    });
    expect((await pool.query(
      "SELECT e.*,r.audit_id::text,r.delivered_at FROM staff_revocation_evidence e JOIN staff_revocation_receipts r ON r.evidence_id=e.id"
    )).rows).toEqual(before.rows);
    await expect(pool.query(
      "INSERT INTO staff_revocation_evidence(target_id,target_role,actor_id,actor_role,revoked,reason) VALUES (404,'doctor',101,'admin',ARRAY['canUseMessages'],'synthetic new proof')"
    )).resolves.toMatchObject({ rowCount: 1 });
    await expect(pool.query("DELETE FROM staff_revocation_evidence")).rejects.toThrow("append only");
    await expect(pool.query("DELETE FROM staff_revocation_receipts")).rejects.toThrow("append only");
  } finally {
    await fixture.close();
  }
}, 180_000);
