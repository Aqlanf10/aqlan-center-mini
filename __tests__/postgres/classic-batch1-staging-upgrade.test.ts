import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadMigrationFiles } from "../../lib/migration-files";
import { migrate } from "../../lib/migrations";
import { validatePostgresTestTarget } from "./_safe-target";

let admin: Client;
let tempDb: { name: string; oid: string; owner: string } | undefined;
let tempUrl = "";

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env);
  admin = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await admin.connect();
  const name = `aqlan_batch1_upgrade_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  const { rows: [identity] } = await admin.query<{ name: string; oid: string; owner: string }>(
    "SELECT datname AS name, oid::text, datdba::text AS owner FROM pg_database WHERE datname=$1",
    [name],
  );
  if (!identity || identity.name !== name) {
    throw new Error("Isolated batch1 upgrade database unavailable.");
  }
  tempDb = identity;
  const url = new URL(target.testUrl);
  url.pathname = `/${name}`;
  tempUrl = url.toString();
});

afterAll(async () => {
  try {
    if (tempDb && admin) {
      const { rows: [row] } = await admin.query<{ name: string; oid: string; owner: string }>(
        "SELECT datname AS name, oid::text, datdba::text AS owner FROM pg_database WHERE datname=$1",
        [tempDb.name],
      );
      if (
        !row ||
        !/^aqlan_batch1_upgrade_[a-f0-9]{32}$/.test(tempDb.name) ||
        row.name !== tempDb.name ||
        row.oid !== tempDb.oid ||
        row.owner !== tempDb.owner
      ) {
        throw new Error("Batch1 upgrade fixture identity changed, cleanup refused.");
      }
      await admin.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid <> pg_backend_pid()",
        [tempDb.name],
      );
      await admin.query(`DROP DATABASE "${tempDb.name}"`);
    }
  } finally {
    await admin?.end();
  }
});

it("upgrades a Staging 0148 schema to 0150 idempotently, preserves legacy prescriptions & snapshots doctor names, and deduplicates radiology requests", async () => {
  const client = new Client({ connectionString: tempUrl, ssl: false });
  await client.connect();
  try {
    const pool = {
      query: (sql: string, values?: unknown[]) => client.query(sql, values),
      connect: async () => ({
        query: (sql: string, values?: unknown[]) => client.query(sql, values),
        release: () => {},
      }),
    } as never;

    const allFiles = await loadMigrationFiles();
    const stagingFiles = allFiles.filter((file) => Number(file.version) <= 148);
    expect(stagingFiles.at(-1)?.version).toBe("0148");

    // 1. Reproduce Staging 0148 schema
    await migrate(pool, { apply: true, files: stagingFiles });
    const hasColBefore = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='prescriptions' AND column_name='prescribing_doctor_name'
       ) AS exists`,
    );
    expect(hasColBefore.rows[0].exists).toBe(false);

    // 2. Seed synthetic patient, active doctor party, and pre-0149 prescription
    const patient = (await client.query<{ id: number }>(
      "INSERT INTO patients (patient_number, full_name) VALUES ('P-UPG-001', 'مريض ترقية اصطناعي') RETURNING id",
    )).rows[0];
    const doctor = (await client.query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('د. سارة الأصلية', 'doctor', true) RETURNING id",
    )).rows[0];
    const legacyItems = JSON.stringify([
      { name: "Amoxicillin 500mg", dose: "1 tab", freq: "TID", duration: "5 days", qty: "15" },
    ]);
    const legacyRx = (await client.query<{ id: number }>(
      `INSERT INTO prescriptions (patient_id, diagnosis, notes, instructions_lang, items, created_by, doctor_party_id)
       VALUES ($1, 'تشخيص قديم قبل الترقية', 'ملاحظة قديمة', 'ar', $2::jsonb, 'synthetic_doc', $3)
       RETURNING id`,
      [patient.id, legacyItems, doctor.id],
    )).rows[0];

    // 3. Upgrade 0148 -> 0170
    const upgraded = await migrate(pool, { apply: true, files: allFiles });
    expect(upgraded.appliedVersions).toEqual(["0149", "0150", "0151", "0152", "0153", "0154", "0155", "0156", "0157", "0158", "0159", "0160", "0161", "0162", "0163", "0164", "0165", "0166", "0167", "0168", "0169", "0170", "0171", "0172", "0173", "0174", "0175", "0176", "0177", "0178"]);

    // 4. Re-run migrate -> idempotent no-op
    const rerun = await migrate(pool, { apply: true, files: allFiles });
    expect(rerun.appliedVersions).toEqual([]);

    // 5. Legacy pre-0149 prescription survives with NULL snapshot (no guessed backfill)
    const legacyAfter = (await client.query<{
      diagnosis: string;
      items: unknown[];
      doctor_party_id: number;
      prescribing_doctor_name: string | null;
    }>(
      "SELECT diagnosis, items, doctor_party_id, prescribing_doctor_name FROM prescriptions WHERE id=$1",
      [legacyRx.id],
    )).rows[0];
    expect(legacyAfter).toEqual({
      diagnosis: "تشخيص قديم قبل الترقية",
      items: JSON.parse(legacyItems),
      doctor_party_id: doctor.id,
      prescribing_doctor_name: null,
    });

    // 6. Post-0149 prescription snapshots doctor name and survives party rename
    const snapRx = (await client.query<{ id: number; prescribing_doctor_name: string | null }>(
      `INSERT INTO prescriptions
         (patient_id, diagnosis, notes, instructions_lang, items, created_by, doctor_party_id, prescribing_doctor_name)
       VALUES ($1, 'تشخيص بعد الترقية', '', 'ar', $2::jsonb, 'synthetic_doc', $3,
         (SELECT NULLIF(btrim(name), '') FROM parties WHERE id = $3::int AND kind = 'doctor'))
       RETURNING id, prescribing_doctor_name`,
      [patient.id, legacyItems, doctor.id],
    )).rows[0];
    expect(snapRx.prescribing_doctor_name).toBe("د. سارة الأصلية");

    await client.query("UPDATE parties SET name='د. سارة بعد التعديل' WHERE id=$1", [doctor.id]);
    const snapAfterRename = (await client.query<{ prescribing_doctor_name: string | null }>(
      "SELECT prescribing_doctor_name FROM prescriptions WHERE id=$1",
      [snapRx.id],
    )).rows[0];
    expect(snapAfterRename.prescribing_doctor_name).toBe("د. سارة الأصلية");

    // 7. Radiology request deduplication on (patient_id, created_by, request_key)
    const requestKey = randomUUID();
    const first = (await client.query<{ id: number; doctor_name: string }>(
      `INSERT INTO radiology_requests
         (patient_id, doctor_party_id, doctor_name, center_name, requested_study, created_by, request_key)
       SELECT $1, id, btrim(name), $3, $4, $5, $6::uuid FROM parties
       WHERE id=$2 AND kind='doctor' AND is_active AND btrim(name)<>''
       ON CONFLICT (patient_id, created_by, request_key) DO NOTHING
       RETURNING id, doctor_name`,
      [patient.id, doctor.id, "مركز الأشعة التجريبي", "CBCT Upper Arch", "synthetic_doc", requestKey],
    )).rows;
    expect(first).toHaveLength(1);
    expect(first[0].doctor_name).toBe("د. سارة بعد التعديل");

    // Duplicate insert with same key must insert 0 rows
    const dup = await client.query(
      `INSERT INTO radiology_requests
         (patient_id, doctor_party_id, doctor_name, center_name, requested_study, created_by, request_key)
       VALUES ($1, $2, 'د. سارة بعد التعديل', 'مركز الأشعة التجريبي', 'CBCT Upper Arch', 'synthetic_doc', $3::uuid)
       ON CONFLICT (patient_id, created_by, request_key) DO NOTHING
       RETURNING id`,
      [patient.id, doctor.id, requestKey],
    );
    expect(dup.rows).toEqual([]);

    const countRow = (await client.query<{ n: string }>(
      "SELECT COUNT(*)::text AS n FROM radiology_requests WHERE patient_id=$1 AND request_key=$2::uuid",
      [patient.id, requestKey],
    )).rows[0];
    expect(countRow.n).toBe("1");

    // Exact replay matches original row; mismatched study returns 0 rows
    const exactReplay = (await client.query<{ id: number }>(
      `SELECT id FROM radiology_requests
       WHERE patient_id=$1 AND created_by=$2 AND request_key=$3::uuid
         AND doctor_party_id=$4 AND center_name=$5 AND requested_study=$6`,
      [patient.id, "synthetic_doc", requestKey, doctor.id, "مركز الأشعة التجريبي", "CBCT Upper Arch"],
    )).rows;
    expect(exactReplay).toEqual([{ id: first[0].id }]);

    const conflictReplay = (await client.query<{ id: number }>(
      `SELECT id FROM radiology_requests
       WHERE patient_id=$1 AND created_by=$2 AND request_key=$3::uuid
         AND doctor_party_id=$4 AND center_name=$5 AND requested_study=$6`,
      [patient.id, "synthetic_doc", requestKey, doctor.id, "مركز الأشعة التجريبي", "OPG Different Study"],
    )).rows;
    expect(conflictReplay).toEqual([]);
  } finally {
    await client.end();
  }
}, 120_000);
