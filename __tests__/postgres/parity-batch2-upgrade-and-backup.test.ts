import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadMigrationFiles } from "../../lib/migration-files";
import { migrate } from "../../lib/migrations";
import { prepareBackupSql } from "../../lib/restore/sql.mjs";
import { assertRealPostgresUrl, createIsolatedDatabase, adminClient } from "./_setup";
import { validatePostgresTestTarget } from "./_safe-target";

assertRealPostgresUrl();

let admin: Client;
let tempDbName = "";
let tempUrl = "";

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env);
  admin = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await admin.connect();
  tempDbName = `aqlan_parity_b2_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE DATABASE "${tempDbName}" TEMPLATE template0`);
  const url = new URL(target.testUrl);
  url.pathname = `/${tempDbName}`;
  tempUrl = url.toString();
}, 180_000);

afterAll(async () => {
  try {
    if (tempDbName && admin) {
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid <> pg_backend_pid()",
        [tempDbName],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
    }
  } finally {
    await admin?.end();
  }
});

it("upgrades 0148 to seeded Staging 0150 then 0166 idempotently and round-trips new tables through SQL backup/restore", async () => {
  const pool = new Pool({ connectionString: tempUrl, ssl: false });
  const restoreDbName = `aqlan_parity_b2_restore_${randomUUID().replaceAll("-", "")}`;
  let restorePool: Pool | undefined;
  try {
    const files = await loadMigrationFiles();
    const stagingFiles = files.filter((file) => Number(file.version) <= 148);
    expect(stagingFiles.at(-1)?.version).toBe("0148");

    await migrate(pool, { apply: true, files: stagingFiles });
    const deployedFiles = files.filter((file) => Number(file.version) <= 150);
    expect((await migrate(pool, { apply: true, files: deployedFiles })).appliedVersions).toEqual(["0149", "0150"]);

    // Seed representative pre-upgrade data on the exact current Staging migration boundary.
    const { rows: [user] } = await pool.query<{ id: number }>(
      "INSERT INTO users(username, display_name, password_hash, role, is_active) VALUES('pb2-admin', 'PB2 Admin', 'hash', 'admin', TRUE) RETURNING id",
    );
    const { rows: [patient] } = await pool.query<{ id: number }>(
      "INSERT INTO patients(patient_number, full_name) VALUES('PB2-001', 'Synthetic Parity Patient') RETURNING id",
    );
    const { rows: [shift] } = await pool.query<{ id: number }>(
      "INSERT INTO cashier_shifts(opened_by, opening_yer, opening_sar, opening_usd, status) VALUES('pb2-admin', 0, 0, 0, 'open') RETURNING id",
    );
    const { rows: [pay] } = await pool.query<{ id: number }>(
      `INSERT INTO payments(receipt_number, patient_id, shift_id, kind, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, method, created_by)
       VALUES('PB2-R1', $1, $2, 'payment', 5000, 'YER', 1, 5000, 'YER', 'cash', 'pb2-admin') RETURNING id`,
      [patient.id, shift.id],
    );
    const { rows: [inv] } = await pool.query<{ id: number }>(
      `INSERT INTO invoices(invoice_number, patient_id, total_minor, discount_minor, base_currency, status, created_by)
       VALUES('PB2-INV1', $1, 5000, 0, 'YER', 'paid', 'pb2-admin') RETURNING id`,
      [patient.id],
    );
    const upgraded = await migrate(pool, { apply: true, files });
    expect(upgraded.appliedVersions).toEqual([
      "0151", "0152", "0153", "0154", "0155", "0156", "0157", "0158", "0159", "0160", "0161", "0162", "0163", "0164", "0165", "0166", "0167", "0168", "0169", "0170", "0171", "0172", "0173", "0174", "0175", "0176", "0177", "0178",
    ]);

    // Idempotent re-run applies nothing
    expect((await migrate(pool, { apply: true, files })).appliedVersions).toEqual([]);

    expect((await pool.query("SELECT patient_number, full_name FROM patients WHERE id = $1", [patient.id])).rows)
      .toEqual([{ patient_number: "PB2-001", full_name: "Synthetic Parity Patient" }]);
    expect((await pool.query("SELECT receipt_number, currency FROM payments WHERE id = $1", [pay.id])).rows)
      .toEqual([{ receipt_number: "PB2-R1", currency: "YER" }]);
    expect((await pool.query("SELECT invoice_number, status FROM invoices WHERE id = $1", [inv.id])).rows)
      .toEqual([{ invoice_number: "PB2-INV1", status: "paid" }]);

    await pool.query(
      `INSERT INTO invoice_advance_allocations(patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES($1, $2, $3, 'YER', 5000, 'pb2-admin')`,
      [patient.id, inv.id, pay.id],
    );
    await pool.query(
      `INSERT INTO insurance_companies(name, code, default_currency, default_coverage_percent, receivable_account_code, settlement_asset_account_code, created_by)
       VALUES('شركة تأمين اصطناعية', 'SYN-INS', 'YER', 80, '1202', '1111', 'pb2-admin')`,
    );
    const { rows: [lab] } = await pool.query<{ id: number }>(
      "INSERT INTO parties(name, kind) VALUES('معمل اصطناعي', 'lab') RETURNING id",
    );
    await pool.query(
      "INSERT INTO lab_agreements(party_id, work_turnaround_days, remake_warranty_days, statement_cadence) VALUES($1, 7, 30, 'weekly')",
      [lab.id],
    );
    await pool.query(
      "INSERT INTO user_access_suspensions(user_id, reason, suspended_by_user_id, suspended_by) VALUES($1, 'Synthetic suspension test', $1, 'pb2-admin')",
      [user.id],
    );

    const dbMod = await import("../../lib/db");
    const chunks: string[] = [];
    for await (const line of dbMod.backupSnapshotSqlLines(pool)) chunks.push(line);
    const sql = chunks.join("");

    const restoreUrl = await createIsolatedDatabase(restoreDbName);
    restorePool = new Pool({ connectionString: restoreUrl, ssl: false });
    await migrate(restorePool, { apply: true, files });
    await restorePool.query(prepareBackupSql(sql).sql);

    expect((await restorePool.query("SELECT allocated_minor::text FROM invoice_advance_allocations")).rows).toEqual([{ allocated_minor: "5000" }]);
    expect((await restorePool.query("SELECT code, default_coverage_percent FROM insurance_companies")).rows).toEqual([{ code: "SYN-INS", default_coverage_percent: 80 }]);
    expect((await restorePool.query("SELECT statement_cadence, remake_warranty_days FROM lab_agreements")).rows).toEqual([{ statement_cadence: "weekly", remake_warranty_days: 30 }]);
    expect((await restorePool.query("SELECT reason FROM user_access_suspensions")).rows).toEqual([{ reason: "Synthetic suspension test" }]);
  } finally {
    await pool.end();
    await restorePool?.end();
    const dropAdmin = adminClient("postgres");
    await dropAdmin.connect();
    try {
      await dropAdmin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid <> pg_backend_pid()",
        [restoreDbName],
      );
      await dropAdmin.query(`DROP DATABASE IF EXISTS "${restoreDbName}"`);
    } finally {
      await dropAdmin.end();
    }
  }
}, 180_000);
