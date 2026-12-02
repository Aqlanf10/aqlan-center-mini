import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as db from "../../lib/db";
import { fullBackupBlocks } from "../../lib/fullBackup";
import { stagedRestore } from "../../lib/restore/staging";
import { migrate } from "../../lib/migrations";
import { withTransaction } from "../../lib/transactions";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_COMMAND_LIFECYCLE_SQL } from "../../lib/inventory-domain/command-lifecycle-schema-proposal";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import { INVENTORY_SUPPLIER_NUMBER_SQL } from "../../lib/inventory-domain/supplier-number-schema-proposal";
import { INVENTORY_SUPPLIER_TRANSPORT_SQL } from "../../lib/inventory-domain/supplier-transport-schema-proposal";
import { requireInventoryAction, type InventoryActor } from "../../lib/inventory-domain/procurement-store";
import { ProtectedInventoryHistoryError } from "../../lib/inventory-domain/reset-protection";
import { createSupplierTransport } from "../../lib/inventory-domain/supplier-transport";
import { supplierInvoiceDigest } from "../../lib/inventory-domain/supplier-finance";
import { SUPPLIER_PROTOCOL, type SupplierAdmissionResult, type SupplierAuthorityClaims, type SupplierIntent } from "../../lib/inventory-supplier-protocol";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { createSyntheticSupplierInvoice, prepareSyntheticSupplierCatalog } from "./_supplier-domain-fixture";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

let databases: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let directory: string;
const proposals = [INVENTORY_PROCUREMENT_SQL, INVENTORY_SUPPLIER_FINANCE_SQL, INVENTORY_COMMAND_LIFECYCLE_SQL,
  INVENTORY_SUPPLIER_TRANSPORT_SQL, INVENTORY_SUPPLIER_NUMBER_SQL];

beforeAll(async () => {
  databases = await openBackupTimestampFixture(process.env);
  vi.stubEnv("DATABASE_URL", databases.source.options.connectionString!);
  vi.stubEnv("SKIP_SEED", "true");
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
  await db.ensureSchema();
  for (const target of [databases.sqlTarget, databases.archiveTarget]) await migrate(target, { apply: true });
  for (const pool of [databases.source, databases.sqlTarget, databases.archiveTarget]) {
    for (const proposal of proposals) await pool.query(proposal);
  }
  directory = await mkdtemp(join(tmpdir(), "supplier-command-restore-"));
});

afterAll(async () => {
  try { await db.resetPoolForTesting(); }
  finally {
    vi.unstubAllEnvs();
    try { await databases?.close(); }
    finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  }
});

const claims = (): SupplierAuthorityClaims => ({
  realmId: randomUUID(), subjectId: randomUUID(), executionEpochId: randomUUID(),
});

function transport(pool: Pool, actor: InventoryActor, identity: SupplierAuthorityClaims) {
  // Only this synthetic test provides a durable identity. Production Stage staff
  // have no installed durable inventory realm or supplier transport endpoint.
  return createSupplierTransport({
    run: (action, work) => withTransaction(pool, async client => {
      await requireInventoryAction(client, actor, action, actor.role === "admin");
      return work(client, actor, identity);
    }),
  });
}

function admitted(result: SupplierAdmissionResult) {
  if ("status" in result) throw new Error("Expected a new supplier admission");
  return result;
}

async function history(pool: Pool) {
  const tables = ["inventory_supplier_intents", "inventory_supplier_intent_rejections", "inventory_command_bindings",
    "inventory_command_retirements", "inventory_operations", "supplier_invoice_number_claims", "supplier_invoice_revisions",
    "supplier_invoice_postings", "supplier_invoice_payable_links", "supplier_invoice_cancellations", "payable_adjustments",
    "payables", "expenses", "inventory_movements", "audit_log"];
  const snapshot: Record<string, unknown[]> = {};
  for (const table of tables) {
    const expression = table === "inventory_command_bindings" ? "to_jsonb(t)-'created_xid'" : "to_jsonb(t)";
    snapshot[table] = (await pool.query(`SELECT ${expression} AS record FROM public.${table} t ORDER BY (${expression})::text`)).rows;
  }
  return snapshot;
}

async function exportSql() {
  const client = await databases.source.connect();
  try {
    let sql = "";
    for await (const block of db.backupSqlLines(client)) sql += block;
    return sql;
  } finally { client.release(); }
}

it("restores actual postings, immutable number claims and all command outcomes under a new authority", async () => {
  const {source, sqlTarget} = databases;
  const catalog = await prepareSyntheticSupplierCatalog();
  const invoice = await createSyntheticSupplierInvoice(catalog);
  const identity = claims();
  const old = transport(source, catalog.admin, identity);
  const intent: SupplierIntent = {
    protocol: SUPPLIER_PROTOCOL, authority: identity, nonce: randomUUID(), action: "post",
    input: {invoiceId: invoice.id, expectedVersion: invoice.version, expectedDigest: supplierInvoiceDigest(invoice), reason: "Synthetic restore proof"},
  };
  await expect(createSupplierTransport().admit(intent)).rejects.toMatchObject({code:"supplier_canonical_identity_required"});
  const completed = admitted(await old.admit(intent));
  const posted = await old.execute(completed);
  expect(posted).toMatchObject({status:"committed", result:{status:"posted"}});
  const unnumbered = await createSyntheticSupplierInvoice(catalog, "USD", false, true);
  const numbered = {...unnumbered, version:2, invoiceNumber:"  ａｂＣ　12  ", missingNumberReason:null};
  const revision: SupplierIntent = {
    ...intent, action:"revise", nonce:randomUUID(),
    input:{...intent.input, invoiceId:unnumbered.id, expectedDigest:supplierInvoiceDigest(unnumbered), document:numbered},
  };
  const revised = admitted(await old.admit(revision));
  expect(await old.execute(revised)).toMatchObject({status:"committed",result:{status:"matched",version:2,payableEffects:0}});
  expect(await old.execute(revised)).toMatchObject({result:{replayed:true,version:2}});
  const second: SupplierIntent = {
    ...intent, nonce:randomUUID(),
    input:{...intent.input,invoiceId:numbered.id,expectedVersion:2,expectedDigest:supplierInvoiceDigest(numbered)},
  };
  await old.execute(admitted(await old.admit(second)));
  const cancelled = await old.execute(admitted(await old.admit({...second,nonce:randomUUID(),action:"cancel"})));
  expect(cancelled).toMatchObject({status:"committed",result:{status:"cancelled",adjustmentEffects:1}});
  const numberedClaim = (await source.query(
    `SELECT c.first_version, c.duplicate_key, c.document=r.document AS same_document, c.created_at=r.created_at AS same_time
       FROM supplier_invoice_number_claims c JOIN supplier_invoice_revisions r
         ON r.invoice_id=c.invoice_id AND r.version=c.first_version WHERE c.invoice_id=$1`, [numbered.id],
  )).rows[0];
  expect(numberedClaim).toMatchObject({first_version:2,same_document:true,same_time:true});
  expect(numberedClaim.duplicate_key).toContain("ABC 12");
  const pendingIntent = {...intent, nonce:randomUUID(), action:"cancel" as const};
  const pending = admitted(await old.admit(pendingIntent));
  expect(await old.admit(pendingIntent)).toEqual(pending);
  const competing = {...pendingIntent, nonce:randomUUID()};
  const refusal = await old.admit(competing);
  expect(refusal).toMatchObject({status:"rejected", code:"supplier_invoice_intent_pending"});
  expect(await old.admit(competing)).toEqual(refusal);
  const retired = admitted(await old.admit({...intent, nonce:randomUUID(), input:{...intent.input, invoiceId:randomUUID()}}));
  expect(await old.execute(retired, "Synthetic request withdrawn")).toMatchObject({status:"retired"});

  const backupCallback = vi.fn();
  await expect(db.resetClinicData({actor:catalog.admin.username, actorRole:"admin"}, backupCallback))
    .rejects.toBeInstanceOf(ProtectedInventoryHistoryError);
  expect(backupCallback).not.toHaveBeenCalled();
  const sourceHistory = await history(source);
  expect(sourceHistory.supplier_invoice_number_claims).toHaveLength(2);
  expect(sourceHistory.supplier_invoice_cancellations).toHaveLength(1);
  expect(sourceHistory.payable_adjustments).toHaveLength(1);
  expect(sourceHistory.payables).toHaveLength(2);
  expect(sourceHistory.inventory_command_bindings).toHaveLength(6);
  const sql = await exportSql();
  expect(sql).not.toContain("INSERT INTO supplier_invoice_number_claims");
  expect(sql).not.toMatch(/INSERT INTO inventory_command_bindings \([^)]*created_xid/);
  const file = join(directory,"supplier.sql");
  await writeFile(file,sql);
  await promisify(execFile)(process.execPath,["scripts/restore.mjs",file],{
    env:{...process.env,DATABASE_URL:sqlTarget.options.connectionString!,SKIP_SEED:"true"},
  });
  expect(await history(sqlTarget)).toEqual(sourceHistory);

  const archiveSource = await source.connect();
  const archivePath = join(directory, "supplier.tar.gz");
  try {
    const blocks: Uint8Array[] = [];
    for await (const block of fullBackupBlocks({
      source: archiveSource,
      readDocument: async () => { throw new Error("Unexpected document in isolated supplier fixture"); },
    })) blocks.push(block);
    await writeFile(archivePath, gzipSync(Buffer.concat(blocks)));
  } finally { archiveSource.release(); }
  const options = {archivePath, targetUrl:databases.archiveTarget.options.connectionString!, stagingDir:join(directory,"docs")};
  // A target with only the explicit proposals is still nonempty under the
  // production restore policy. Only this owned, data-empty drill opts in.
  expect((await stagedRestore(options)).ok).toBe(false);
  expect((await history(databases.archiveTarget)).inventory_command_bindings).toEqual([]);
  const restored = await stagedRestore({...options, allowNonEmptyTarget:true});
  expect(restored.errors).toEqual([]);
  expect(restored.ok).toBe(true);
  expect(restored.verification.migrationConsistent).toBe(true);
  expect(await history(databases.archiveTarget)).toEqual(sourceHistory);

  const originalXids = (await source.query("SELECT DISTINCT created_xid::text FROM inventory_command_bindings")).rows;
  const restoredXids = (await sqlTarget.query("SELECT DISTINCT created_xid::text FROM inventory_command_bindings")).rows;
  expect(originalXids).toHaveLength(6);
  expect(restoredXids).toHaveLength(1);
  expect(originalXids).not.toContainEqual(restoredXids[0]);

  const newIdentity = claims();
  const current = transport(sqlTarget, catalog.admin, newIdentity);
  const later = transport(sqlTarget, catalog.admin, {...identity,executionEpochId:randomUUID()});
  for (const method of [() => current.execute(completed), () => current.execute(pending),
    () => current.execute(pending, "Synthetic disputed source"), () => later.execute(pending),
    () => later.execute(pending, "Synthetic expired session")]) {
    await expect(method()).rejects.toMatchObject({code:"supplier_saved_authority_mismatch"});
  }
  expect(await later.execute(completed)).toEqual({...posted, result:{...posted.result, replayed:true}});
  expect(await later.execute(retired)).toMatchObject({status:"retired", reason:"Synthetic request withdrawn"});
  expect(await history(sqlTarget)).toEqual(sourceHistory);
  const newAttempt = {...pendingIntent,nonce:randomUUID(),authority:newIdentity};
  const blocked = await current.admit(newAttempt);
  expect(blocked).toMatchObject({status:"rejected",code:"supplier_invoice_intent_pending"});
  expect(await current.admit(newAttempt)).toEqual(blocked);
  const independent = admitted(await current.admit({...newAttempt,nonce:randomUUID(),
    input:{...newAttempt.input,invoiceId:randomUUID()}}));
  expect(independent.envelope.authority).toEqual(newIdentity);
  expect((await history(sqlTarget)).payables).toEqual(sourceHistory.payables);
});

it.each(["missing", "drifting"] as const)("refuses a %s supplier number projection before emitting archive data", async fault => {
  const client = await databases.source.connect();
  try {
    await client.query("BEGIN");
    await client.query("ALTER VIEW inventory_supplier_number_sources RENAME TO saved_supplier_number_sources");
    if (fault === "drifting") {
      await client.query("CREATE VIEW inventory_supplier_number_sources AS SELECT * FROM saved_supplier_number_sources WHERE false");
    }
    await expect(db.backupSnapshotSqlLines(client).next()).rejects.toThrow(
      fault === "missing" ? "supplier_number_reconstruction_unavailable" : "supplier_number_reconstruction_drift",
    );
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

it("refuses a partial or row-filtered command history before archive output", async () => {
  const client = await databases.source.connect();
  const role = "supplier_test_" + randomUUID().replaceAll("-", "");
  try {
    await client.query("BEGIN");
    await client.query(`CREATE ROLE ${role} NOLOGIN`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
    await client.query(`REVOKE SELECT ON inventory_command_bindings FROM ${role}`);
    await client.query(`SET LOCAL ROLE ${role}`);
    await expect(db.backupSnapshotSqlLines(client).next()).rejects.toThrow("Inventory command and source history must be fully exportable");
    await client.query("RESET ROLE");
    await client.query(`GRANT SELECT ON inventory_command_bindings TO ${role}`);
    await client.query("ALTER TABLE inventory_supplier_intent_rejections ENABLE ROW LEVEL SECURITY");
    await client.query(`SET LOCAL ROLE ${role}`);
    await expect(db.backupSnapshotSqlLines(client).next()).rejects.toThrow("Inventory command and source history must be fully exportable");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
