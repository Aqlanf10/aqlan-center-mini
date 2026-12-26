import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import { fullBackupBlocks } from "../../lib/fullBackup";
import { stagedRestore } from "../../lib/restore/staging";
import { documentEntryName, parseTarBytes } from "../../lib/restore/archive";
import { validateBackupArchive } from "../../lib/restore/validate";
import { storageKeyOf } from "../helpers/backup-blocks";
import { tarGzBytes } from "../helpers/backup-tar";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let directory: string;
let archive: ReturnType<typeof parseTarBytes>;
const sourceFiles = new Map<string, Buffer>();
function syntheticFile(label: string) {
  const bytes = Buffer.from(label);
  const key = storageKeyOf(label);
  const sha = createHash("sha256").update(bytes).digest("hex");
  sourceFiles.set(key, bytes);
  return { key, sha, bytes };
}
const xray = syntheticFile("PG18-SYNTHETIC-XRAY-CONTENT");
const receipt = syntheticFile("PG18-SYNTHETIC-EXPENSE-ATTACHMENT");
beforeAll(async () => {
  fixture = await openBackupTimestampFixture(process.env);
  directory = await mkdtemp(path.join(process.cwd(), ".restore-reference-test-"));
  await migrate(fixture.source, { apply: true, files: await loadMigrationFiles() });
  const { rows: [patient] } = await fixture.source.query(
    "INSERT INTO patients (patient_number,full_name) VALUES ('DOC-REF-001','Synthetic Reference') RETURNING id",
  );
  // Two records can share one physical original.
  for (const title of ["Synthetic X-ray", "Duplicate original"]) {
    await fixture.source.query(
      "INSERT INTO patient_documents (patient_id,kind,title,mime_type,size_bytes,sha256,storage_key,uploaded_by) VALUES ($1,'xray',$2,'image/png',$3,$4,$5,'synthetic')",
      [patient.id, title, xray.bytes.length, xray.sha, xray.key],
    );
  }
  const { rows: [shift] } = await fixture.source.query(
    "INSERT INTO cashier_shifts (opened_by) VALUES ('synthetic') RETURNING id",
  );
  const { rows: [expense] } = await fixture.source.query(
    "INSERT INTO expenses (voucher_number,category,shift_id,amount_minor,currency,base_amount_minor) VALUES ('DOC-REF-PV','office',$1,1000,'YER',1000) RETURNING id",
    [shift.id],
  );
  await fixture.source.query(
    "INSERT INTO expense_attachments (expense_id,title,mime_type,size_bytes,sha256,storage_key,uploaded_by) VALUES ($1,'Synthetic receipt','image/png',$2,$3,$4,'synthetic')",
    [expense.id, receipt.bytes.length, receipt.sha, receipt.key],
  );
  const client = await fixture.source.connect();
  try {
    const blocks: Buffer[] = [];
    for await (const block of fullBackupBlocks({ source: client, readDocument: async key => sourceFiles.get(key) ?? null })) {
      blocks.push(Buffer.from(block));
    }
    const tar = Buffer.concat(blocks);
    archive = parseTarBytes(tar);
    await writeFile(path.join(directory, "complete.tar.gz"), gzipSync(tar));
  } finally { client.release(); }
}, 300_000);

afterAll(async () => {
  try { await fixture?.close(); }
  finally { if (directory) await rm(directory, { recursive: true, force: true }); }
});

it("restores the two distinct original files including duplicated physical references", async () => {
  const stage = path.join(directory, "complete-stage");
  const result = await stagedRestore({
    archivePath: path.join(directory, "complete.tar.gz"),
    targetUrl: fixture.archiveTarget.options.connectionString!,
    stagingDir: stage,
  });
  expect(result).toMatchObject({ ok: true, documentsVerified: 2, readyForCutover: false });
  expect(await readFile(path.join(stage, xray.key))).toEqual(xray.bytes);
  expect(await readFile(path.join(stage, receipt.key))).toEqual(receipt.bytes);
  expect((await fixture.archiveTarget.query("SELECT COUNT(*)::int AS n FROM patient_documents")).rows[0].n).toBe(2);
  expect((await fixture.archiveTarget.query("SELECT COUNT(*)::int AS n FROM expense_attachments")).rows[0].n).toBe(1);
});

it.each([
  { label: "missing patient original", key: xray.key, mismatch: false },
  { label: "missing expense attachment", key: receipt.key, mismatch: false },
  { label: "manifest and file agree but conflict with SQL", key: xray.key, mismatch: true },
])("rejects a self-consistent but incomplete archive: $label", async ({ label, key, mismatch }) => {
  const isolated = await openBackupTimestampFixture(process.env);
  try {
    const manifest = JSON.parse(Buffer.from(archive.entries.get("manifest.json")!.data).toString("utf8"));
    const substituted = Buffer.from("different synthetic bytes");
    if (mismatch) {
      manifest.documents = manifest.documents.map((doc: { storageKey: string; sha256: string; sizeBytes: number }) =>
        doc.storageKey === key ? { ...doc, sha256: createHash("sha256").update(substituted).digest("hex"), sizeBytes: substituted.length } : doc);
    } else {
      manifest.documents = manifest.documents.filter((doc: { storageKey: string }) => doc.storageKey !== key);
    }
    manifest.documentCount = manifest.documents.length;
    manifest.documentsBytes = manifest.documents.reduce((total: number, doc: { sizeBytes: number }) => total + doc.sizeBytes, 0);
    const fileName = documentEntryName(key);
    const entries = archive.order.filter(name => mismatch || name !== fileName)
      .map(name => ({ name, data: name === "manifest.json" ? Buffer.from(JSON.stringify(manifest))
        : mismatch && name === fileName ? substituted : archive.entries.get(name)!.data }));
    const targetStage = path.join(directory, label + "-stage");
    // The manifest's own integrity checks pass: the missing bytes are no longer
    // declared, or the replacement's own hash/size are valid. Only SQL cross-check catches it.
    const { tarBytes } = await import("../helpers/backup-tar");
    expect(validateBackupArchive(parseTarBytes(tarBytes(entries)), { documentsDir: targetStage }).ok).toBe(true);
    const targetArchive = path.join(directory, label + ".tar.gz");
    await writeFile(targetArchive, tarGzBytes(entries));
    const result = await stagedRestore({
      archivePath: targetArchive, targetUrl: isolated.archiveTarget.options.connectionString!, stagingDir: targetStage,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("مرفقات قاعدة البيانات");
    expect(result.documentsRestored).toBe(0);
    expect(result.readyForCutover).toBe(false);
    expect(await isolated.archiveTarget.query("SELECT COUNT(*)::int AS n FROM patients")).toMatchObject({ rows: [{ n: 0 }] });
    expect(await isolated.archiveTarget.query("SELECT COUNT(*)::int AS n FROM expense_attachments")).toMatchObject({ rows: [{ n: 0 }] });
    await expect(stat(targetStage)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await isolated.close(); }
});
