import { OWNER_USER_TRASH_GUARD_MIGRATION } from "../../lib/owner-user-trash-schema";
import { STAFF_SESSION_LOGOUT_REVOCATIONS_MIGRATION } from "../../lib/staff-session-logout-schema";
import { DOCTOR_REVOCATION_SQL } from "../../lib/doctor-revocation-schema";
import { FULL_BACKUP_GRANT_MIGRATION } from "../../lib/full-backup-grant-schema";
import { LEGACY_INVENTORY_EXPIRY_MIGRATION } from "../../lib/legacy-inventory-expiry-schema";
import { STAFF_REVOCATION_SQL } from "../../lib/staff-revocation-schema";
import { PRESCRIPTION_DOCTOR_SNAPSHOT_SQL, RADIOLOGY_REQUESTS_SQL } from "../../lib/clinical-issuance-schema";
import { INVOICE_ADVANCE_ALLOCATIONS_SQL } from "../../lib/invoice-advance-allocation-schema";
import { PARITY_BATCH2_RUNTIME_MIGRATIONS } from "../../lib/parity-batch2-schemas";
import { INVENTORY_PARITY_RUNTIME_MIGRATIONS } from "../../lib/inventory-parity-schemas";
import { ORTHO_PRIVACY_PERMISSIONS_MIGRATION } from "../../lib/ortho-privacy-schema";
import { ORTHO_ADVANCED_WORKSPACE_MIGRATION } from "../../lib/ortho-advanced-workspace-schema";
import { OWNER_CLINICIAN_BINDING_MIGRATION } from "../../lib/owner-clinician-binding-schema";
import { ORTHO_CEPH_SINGLE_CLINICIAN_MIGRATION } from "../../lib/ortho-ceph-single-clinician-schema";
import { PATIENT_PORTAL_POLICIES_SQL, PATIENT_PORTAL_SECURITY_SQL } from "../../lib/patient-portal-security-schema";
import { STAFF_REVOCATION_KEYS_EXTENSION_MIGRATION } from "../../lib/staff-revocation-keys-extension-schema";
import { STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION } from "../../lib/staff-revocation-governance-keys-schema";
import { INVOICED_SERVICE_CATEGORY_GUARD_SQL } from "../../lib/invoiced-service-category-guard";
import { DOCUMENT_PHOTO_APPEARANCE_SQL } from "../../lib/document-photo-appearance-schema";
import { LAB_SHADE_SPECIFICATION_SQL } from "../../lib/lab-shade-schema";
import { ORTHO_WORKSPACE_SQL } from "../../lib/ortho-workspace-schema";
import { AGREEMENT_REMINDER_GUARD_SQL } from "../../lib/agreement-reminder-guard-schema";
import { AGREEMENT_RECONCILIATION_SQL } from "../../lib/agreement-reconciliation-schema";
import { PATIENT_APPOINTMENT_HISTORY_SQL } from "../../lib/patient-appointment-history-schema";
import {APPROVED_AGREEMENT_SQL} from "../../lib/approved-agreement-schema";
import { INVENTORY_PURCHASE_RECEIPTS_SQL } from "../../lib/inventory-purchase-schema";
import { COLLECTION_ATTEMPT_RETIREMENT_SQL } from "../../lib/collection-attempt-schema";
import { UNPAID_CURRENCY_TRANSITION_SQL } from "../../lib/unpaid-currency-schema";
import { AGREEMENT_DELTA_SQL } from "../../lib/agreement-delta-schema";
import {INVOICE_CURRENCY_MIGRATION} from "../../lib/invoice-currency-runtime";
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { openBackupTimestampFixture } from './_backup-timestamp-fixture';
import { applyRuntimeMigrationFiles, loadMigrationFiles, migrate } from '../../lib/migrations';
import bundled from '../../lib/hr-temporal-schema.generated.json';
import ortho from '../../lib/ortho-assessment-runtime.generated.json';

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let db: typeof import('../../lib/db');
const originalUrl = process.env.DATABASE_URL, originalSeed = process.env.SKIP_SEED;
beforeAll(async () => {
  fixture = await openBackupTimestampFixture({ ...process.env });
  process.env.DATABASE_URL = fixture.source.options.connectionString!;
  process.env.SKIP_SEED = 'true';
  db = await import('../../lib/db');
  await db.resetPoolForTesting(); await db.ensureSchema();
});
afterAll(async () => {
  try { await db?.resetPoolForTesting(); } finally {
    if (originalUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = originalUrl;
    if (originalSeed === undefined) delete process.env.SKIP_SEED; else process.env.SKIP_SEED = originalSeed;
    await fixture?.close();
  }
});
it('runtime registers exact additive contracts without fabricating facts, receipts, or old migration ownership', async () => {
  const files = await loadMigrationFiles();
  const approved = files.find(file => file.version === "0064")!;
  const workspace = files.find(file => file.version === "0140")!;
  expect(workspace.checksum).toBe("d06faa7a4790b2604b986bad3dc0aa04089be0080ebf5ea81b190a876f2fa9b7");
  expect(workspace.sql).toBe(ORTHO_WORKSPACE_SQL);
  const categoryGuard = files.find(file => file.version === "0145")!;
  expect(categoryGuard.checksum).toBe("ffa00d54e2622284bbf8793e51c16f7f5d675426724a78dc7352442251b3835d");
  expect(categoryGuard.sql).toBe(INVOICED_SERVICE_CATEGORY_GUARD_SQL);
  expect(files.find(file => file.version === "0147")?.sql).toBe(DOCTOR_REVOCATION_SQL);
  expect(files.find(file => file.version === "0148")?.sql).toBe(STAFF_REVOCATION_SQL);
  expect(files.find(file => file.version === "0149")?.sql).toBe(PRESCRIPTION_DOCTOR_SNAPSHOT_SQL);
  expect(files.find(file => file.version === "0150")?.sql).toBe(RADIOLOGY_REQUESTS_SQL);
  expect(files.find(file => file.version === "0151")?.sql).toBe(INVOICE_ADVANCE_ALLOCATIONS_SQL);
  for (const entry of PARITY_BATCH2_RUNTIME_MIGRATIONS) {
    expect(files.find(file => file.version === entry.version)?.sql).toBe(entry.sql);
  }
  for (const entry of INVENTORY_PARITY_RUNTIME_MIGRATIONS) {
    expect(files.find(file => file.version === entry.version)?.sql).toBe(entry.sql);
  }
  const finalParityMigrations = [
    ORTHO_PRIVACY_PERMISSIONS_MIGRATION,
    ORTHO_ADVANCED_WORKSPACE_MIGRATION,
    OWNER_CLINICIAN_BINDING_MIGRATION,
    STAFF_REVOCATION_KEYS_EXTENSION_MIGRATION,
    ORTHO_CEPH_SINGLE_CLINICIAN_MIGRATION,
  ];
  for (const entry of finalParityMigrations) {
    expect(files.find(file => file.version === entry.version)?.sql).toBe(entry.sql);
  }
  expect(files.find(file => file.version === "0172")?.sql).toBe(PATIENT_PORTAL_SECURITY_SQL);
  expect(files.find(file => file.version === "0173")?.sql).toBe(PATIENT_PORTAL_POLICIES_SQL);
  expect(files.find(file => file.version === "0174")).toEqual(STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION);
  expect(files.find(file => file.version === "0175")).toEqual(STAFF_SESSION_LOGOUT_REVOCATIONS_MIGRATION);
  expect(files.find(file => file.version === "0176")).toEqual(OWNER_USER_TRASH_GUARD_MIGRATION);
  expect(files.find(file => file.version === "0177")).toEqual(FULL_BACKUP_GRANT_MIGRATION);
  expect(files.find(file => file.version === "0178")).toEqual(LEGACY_INVENTORY_EXPIRY_MIGRATION);
  const appearance = files.find(file => file.version === "0146")!;
  expect(appearance.sql).toBe(DOCUMENT_PHOTO_APPEARANCE_SQL);
  expect(approved).toMatchObject({name:"approved_agreement_principal",filename:"0064_approved_agreement_principal.sql",checksum:"aefc040a29c8b887a8eeca073103ce4268a8851b89e0025b406941e48f247655"});
  expect(approved.sql).toBe(APPROVED_AGREEMENT_SQL);
  const registered = (await fixture.source.query('SELECT version,name,checksum,adopted FROM schema_migrations ORDER BY version')).rows;
  expect(registered).toEqual([...ortho, ...bundled,INVOICE_CURRENCY_MIGRATION,{version:"0064",name:"approved_agreement_principal",checksum:createHash("sha256").update(APPROVED_AGREEMENT_SQL).digest("hex")},
    { version: "0065", name: "inventory_purchase_receipts", checksum: createHash("sha256").update(INVENTORY_PURCHASE_RECEIPTS_SQL).digest("hex") },
    { version: "0066", name: "agreement_delta_amendments", checksum: createHash("sha256").update(AGREEMENT_DELTA_SQL).digest("hex") },
    { version: "0067", name: "patient_appointment_history_index", checksum: createHash("sha256").update(PATIENT_APPOINTMENT_HISTORY_SQL).digest("hex") },
    { version: "0068", name: "collection_attempt_retirements", checksum: createHash("sha256").update(COLLECTION_ATTEMPT_RETIREMENT_SQL).digest("hex") },
    { version: "0069", name: "unpaid_currency_transitions", checksum: createHash("sha256").update(UNPAID_CURRENCY_TRANSITION_SQL).digest("hex") },
    { version: "0078", name: "agreement_reconciliation", checksum: createHash("sha256").update(AGREEMENT_RECONCILIATION_SQL).digest("hex") },
    { version: "0087", name: "agreement_reminder_metadata", checksum: createHash("sha256").update(AGREEMENT_REMINDER_GUARD_SQL).digest("hex") },
    { version: "0089", name: "lab_shade_specification", checksum: createHash("sha256").update(LAB_SHADE_SPECIFICATION_SQL).digest("hex") },
    { version: "0140", name: "ortho_clinical_workspaces", checksum: createHash("sha256").update(ORTHO_WORKSPACE_SQL).digest("hex") },
    { version: "0145", name: "invoiced_service_category_guard", checksum: createHash("sha256").update(INVOICED_SERVICE_CATEGORY_GUARD_SQL).digest("hex") },
    { version: "0146", name: "document_photo_appearance", checksum: createHash("sha256").update(DOCUMENT_PHOTO_APPEARANCE_SQL).digest("hex") },
    { version: "0147", name: "doctor_revocation_evidence", checksum: createHash("sha256").update(DOCTOR_REVOCATION_SQL).digest("hex") },
    { version: "0148", name: "staff_revocation_evidence", checksum: createHash("sha256").update(STAFF_REVOCATION_SQL).digest("hex") },
    { version: "0149", name: "prescription_doctor_snapshot", checksum: createHash("sha256").update(PRESCRIPTION_DOCTOR_SNAPSHOT_SQL).digest("hex") },
    { version: "0150", name: "radiology_requests", checksum: createHash("sha256").update(RADIOLOGY_REQUESTS_SQL).digest("hex") },
    { version: "0151", name: "invoice_advance_allocations", checksum: createHash("sha256").update(INVOICE_ADVANCE_ALLOCATIONS_SQL).digest("hex") },
    ...PARITY_BATCH2_RUNTIME_MIGRATIONS.map(({ version, name, checksum }) => ({ version, name, checksum })),
    ...INVENTORY_PARITY_RUNTIME_MIGRATIONS.map(({ version, name, checksum }) => ({ version, name, checksum })),
    ...finalParityMigrations.map(({ version, name, checksum }) => ({ version, name, checksum })),
    { version: "0172", name: "patient_portal_security", checksum: createHash("sha256").update(PATIENT_PORTAL_SECURITY_SQL).digest("hex") },
    { version: "0173", name: "patient_portal_policies_and_announcements", checksum: createHash("sha256").update(PATIENT_PORTAL_POLICIES_SQL).digest("hex") },
    STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION,
    STAFF_SESSION_LOGOUT_REVOCATIONS_MIGRATION,
    OWNER_USER_TRASH_GUARD_MIGRATION,
    FULL_BACKUP_GRANT_MIGRATION,
    LEGACY_INVENTORY_EXPIRY_MIGRATION,
  ].map(file => ({ version: file.version, name: file.name, checksum: file.checksum, adopted: false })));
  for (const table of ['doctor_revocation_evidence', 'doctor_revocation_receipts', 'staff_revocation_evidence', 'staff_revocation_receipts', 'radiology_requests', 'hr_effective_streams', 'hr_effective_revisions', 'hr_temporal_write_receipts', 'hr_staff', 'hr_settings', 'inventory_purchase_receipts', 'ortho_clinical_workspaces', 'ortho_clinical_workspace_revisions', 'supplier_invoices', 'supplier_invoice_number_claims', 'supplier_po_advances', 'inventory_opening_import_batches']) {
    expect((await fixture.source.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0);
  }
  expect(await applyRuntimeMigrationFiles(fixture.source, bundled)).toEqual([]);
  expect(await applyRuntimeMigrationFiles(fixture.source, bundled)).toEqual([]);
});
it('runtime and full migrator serialize on one lock across actual gaps, with one record per version', async () => {
  const files = await loadMigrationFiles();
  await migrate(fixture.sqlTarget, { apply: true, files: files.filter(file => file.version < '0056') });
  // Separate pools/connections, so an application-local lock cannot satisfy this invariant.
  const { Pool } = await import('pg');
  const competitor = new Pool({ connectionString: fixture.sqlTarget.options.connectionString!, ssl: false });
  try {
    await Promise.all([applyRuntimeMigrationFiles(fixture.sqlTarget, bundled), migrate(competitor, { apply: true, files })]);
    const registered = (await fixture.sqlTarget.query('SELECT version,checksum FROM schema_migrations ORDER BY version')).rows;
    expect(registered).toEqual(files.map(file => ({ version: file.version, checksum: file.checksum })));
    expect((await migrate(competitor, { apply: true, files })).appliedVersions).toEqual([]);
    expect(await applyRuntimeMigrationFiles(fixture.sqlTarget, bundled)).toEqual([]);
  } finally { await competitor.end(); }
});
it('rejects an older or corrupted0057 registry before changing any other extension', async () => {
  const bad = 'd0586f05f3421d40243cff642edb7f02e38ab2aacc640c0492d6bb5c0395c3b9';
  await fixture.source.query("UPDATE schema_migrations SET checksum=$1 WHERE version='0057'", [bad]);
  const before = (await fixture.source.query('SELECT to_jsonb(t)::text AS row FROM schema_migrations t ORDER BY version')).rows;
  try {
    await expect(applyRuntimeMigrationFiles(fixture.source, bundled)).rejects.toThrow('RUNTIME_MIGRATION_REGISTRY_MISMATCH: 0057');
    expect((await fixture.source.query('SELECT to_jsonb(t)::text AS row FROM schema_migrations t ORDER BY version')).rows).toEqual(before);
  } finally { await fixture.source.query("UPDATE schema_migrations SET checksum=$1 WHERE version='0057'", [bundled[1].checksum]); }
});
it('rolls back failed0058 DDL and its registry row, then retries the exact allocated source successfully', async () => {
  const files = await loadMigrationFiles();
  await migrate(fixture.archiveTarget, { apply: true, files: files.filter(file => file.version < '0058') });
  const sql = bundled[2].sql + '\nSELECT 1 / 0;\n';
  const failing = { ...bundled[2], sql, checksum: createHash('sha256').update(sql).digest('hex') };
  await expect(applyRuntimeMigrationFiles(fixture.archiveTarget, [failing])).rejects.toThrow('division by zero');
  expect((await fixture.archiveTarget.query("SELECT to_regclass('public.hr_temporal_write_receipts') AS name")).rows[0].name).toBeNull();
  expect((await fixture.archiveTarget.query("SELECT version FROM schema_migrations WHERE version='0058'")).rows).toEqual([]);
  expect(await applyRuntimeMigrationFiles(fixture.archiveTarget, bundled)).toEqual(['0058']);
  expect((await fixture.archiveTarget.query("SELECT checksum FROM schema_migrations WHERE version='0058'")).rows[0].checksum).toBe(bundled[2].checksum);
});
