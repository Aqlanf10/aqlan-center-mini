import { expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openBackupTimestampFixture } from './_backup-timestamp-fixture';
import { loadStageRecoveryMigrations } from '../../lib/restore/stage-recovery-profile';
import { defaultMigrationsDir } from '../../lib/migration-files';
import { migrate } from '../../lib/migrations';
import { fullBackupBlocks } from '../../lib/fullBackup';

vi.mock('next/headers', () => ({headers:async()=>new Headers(),cookies:async()=>({get:()=>undefined})}));

it('runs the restore-full CLI on a fresh target with the pinned historical schema and a real archive attachment',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'stage-legacy-recovery-'));
  // The dedicated hosted fixture listens on the runner's own loopback.
  // A published Docker bridge port can look local to the client while the DB
  // correctly observes its container address instead of physical loopback.
  const dedicated=process.env.STAGE_RECOVERY_TEST_DATABASE_URL;
  if (process.env.GITHUB_ACTIONS==='true' && !dedicated) throw new Error('Missing dedicated loopback recovery test fixture');
  const fixture=await openBackupTimestampFixture({
    ...process.env,
    ...(dedicated ? { TEST_DATABASE_URL: dedicated } : {}),
  },'stage-recovery');
  const bytes=Buffer.from('Synthetic recovery document\n');
  const docHash=createHash('sha256').update(bytes).digest('hex');
  const storageKey='synthetic-recovery.txt';
  try {
    const manifest=JSON.parse(await readFile(join(defaultMigrationsDir(),'stage-recovery/manifest.json'),'utf8')) as Record<string,string>;
    const registry=Object.entries(manifest).map(([f,h])=>`INSERT INTO schema_migrations ("version", "name", "checksum", "applied_at", "adopted") VALUES ('${f.slice(0,4)}', '${f.slice(5,-4)}', '${h}', '2026-12-02T03:30:00.000Z', FALSE);`);
    const files=await loadStageRecoveryMigrations(registry);
    await migrate(fixture.source,{apply:true,files});
    await fixture.source.query(`INSERT INTO patients (id,patient_number,full_name) VALUES (840,'P-07004','Synthetic patient');
      INSERT INTO retired_patient_numbers (patient_number,patient_id) VALUES ('P-07429',840)`);
    await fixture.source.query(`INSERT INTO patient_documents (patient_id,title,mime_type,size_bytes,sha256,storage_key,uploaded_by)
      VALUES (840,'Synthetic file','text/plain',$1,$2,$3,'fixture')`,[bytes.length,docHash,storageKey]);
    const src=await fixture.source.connect();
    const archivePath=join(directory,'stage-legacy.tar.gz');
    try {
      const archive: Uint8Array[]=[];
      for await(const block of fullBackupBlocks({source:src,readDocument:async key=>key===storageKey?bytes:null})) archive.push(block);
      await writeFile(archivePath,gzipSync(Buffer.concat(archive)));
    } finally {src.release();}
    const url=new URL(fixture.archiveTarget.options.connectionString!); url.search='';
    const stagingDir=join(directory,'documents');
    const { stdout } = await promisify(execFile)(
      process.execPath, ['--import', 'tsx', 'scripts/restore-full.ts', archivePath, '--stage-legacy-profile'],
      { env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test',
        DATABASE_ENVIRONMENT: 'staging', DATABASE_URL: url.toString(), DOCUMENTS_DIR: stagingDir } },
    );
    expect(stdout).toContain('مستندات: 1 مستعادًا و1 متحققًا منه بعد الكتابة');
    expect(stdout).toContain('واستُبعدت 101 سطر تسجيل هجرات');
    expect(stdout).toContain('فحص حرج=سليم');
    const { rows: [migrations] } = await fixture.archiveTarget.query('SELECT count(*)::int AS count FROM schema_migrations');
    expect(migrations.count).toBe(101);
    expect(await readFile(join(stagingDir,storageKey))).toEqual(bytes);
    expect((await fixture.archiveTarget.query('SELECT patient_number FROM patients WHERE id=840')).rows).toEqual([{patient_number:'P-07004'}]);
    expect((await fixture.archiveTarget.query('SELECT patient_number FROM retired_patient_numbers WHERE patient_id=840')).rows).toEqual([{patient_number:'P-07429'}]);
    expect((await fixture.archiveTarget.query('SELECT singleton,version FROM lab_work_intent_schema')).rows).toEqual([{singleton:true,version:1}]);
  } finally {try {await fixture.close();} finally {await rm(directory,{recursive:true,force:true});}}
});
