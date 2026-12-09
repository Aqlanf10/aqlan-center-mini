// Offline-only schema rehearsal; does not accept a database URL or run migrations on a service.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtureDir = path.join(root, "docs/handoffs/mini-port-schema");
const sqlNames = /^(\d{4})_[a-z0-9_]+\.sql$/;
const explicitlyExcluded = new Set(["0080", "0103", "0104"]);
async function sqlFiles(base) {
  return (await readdir(base)).filter(name => sqlNames.test(name)).map(name => ({ base, name }));
}
async function apply(db, file) {
  const sql = await readFile(path.join(file.base, file.name), "utf8");
  await db.transaction(tx => tx.exec(sql));
}
async function numberingState(db) {
  const defs = await db.query(`
    SELECT p.proname, pg_catalog.pg_get_functiondef(p.oid) AS body
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname LIKE 'aqlan%patient%number%'
     ORDER BY p.proname, p.oid`);
  const sequence = await db.query("SELECT last_value::text, is_called FROM patient_number_seq");
  const files = await db.query("SELECT patient_number, patient_number_version::text FROM patients ORDER BY id");
  const policy = await db.query("SELECT minimum_next::text, version::text FROM patient_numbering_policy ORDER BY singleton");
  const retired = await db.query("SELECT patient_number, patient_id::text FROM retired_patient_numbers ORDER BY patient_number");
  return { definitions: defs.rows, sequence: sequence.rows, files: files.rows, policy: policy.rows, retired: retired.rows };
}
async function main() {
  assert.equal(process.argv.length, 2, "No external database may be provided");
  const db = new PGlite();
  try {
    const m = path.join(root, "migrations");
    const existing = [...await sqlFiles(m), ...await sqlFiles(path.join(m, "stage-recovery"))]
      .sort((a,b) => a.name.localeCompare(b.name));
    const candidate = (await sqlFiles(fixtureDir)).sort((a,b)=>a.name.localeCompare(b.name));
    assert.equal(candidate.length, 15);
    assert.ok(candidate.every(f => !explicitlyExcluded.has(f.name.slice(0,4))));
    for (const f of existing) await apply(db, f);
    await db.exec(`
      INSERT INTO patients (patient_number,full_name) VALUES ('P-08040','Synthetic Mini record');
      INSERT INTO patient_numbering_policy (singleton,minimum_next,version) VALUES (true,8050,4);
      INSERT INTO retired_patient_numbers (patient_number,patient_id) VALUES ('P-08039',90001);
      SELECT setval('patient_number_seq',8045,true);
    `);
    const before = await numberingState(db);
    assert.ok(before.definitions.length > 0);
    for (const f of candidate) await apply(db, f);
    assert.deepEqual(await numberingState(db), before, "Mini numbering definition or data changed");
    const required = ["staff_owner_bindings", "staff_access_profiles", "staff_owner_setup_tokens",
      "hr_staff_account_links", "hr_staff_party_links", "hr_identity_events",
      "inventory_command_bindings", "supplier_invoice_returns", "ortho_permission_rules"];
    const tables = new Set((await db.query("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename));
    assert.ok(required.every(name => tables.has(name)), "A proposed governance/storage table is missing");
    assert.equal((await db.query("SELECT aqlan_patient_number_next()::text AS next")).rows[0].next, "8050");
    console.log(JSON.stringify({ miniSqlFiles: existing.length, isolatedCandidateSqlFiles: candidate.length, requiredTables: required.length, numberingUnchanged: true }));
  } finally { await db.close(); }
}
main().catch(e => { console.error(e.message); process.exitCode=1; });
