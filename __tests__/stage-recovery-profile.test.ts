import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertStageRecoveryTarget, loadStageRecoveryMigrations } from '../lib/restore/stage-recovery-profile';
import { defaultMigrationsDir, loadMigrationFiles } from '../lib/migration-files';
import { prepareBackupSql } from '../lib/restore/sql.mjs';

const dir=defaultMigrationsDir();
const registry=async()=>Object.entries(JSON.parse(await readFile(path.join(dir,'stage-recovery/manifest.json'),'utf8')) as Record<string,string>)
  .map(([filename,hash])=>`INSERT INTO schema_migrations ("version", "name", "checksum", "applied_at", "adopted") VALUES ('${filename.slice(0,4)}', '${filename.slice(5,-4)}', '${hash}', '2026-12-02T03:30:00.000Z', FALSE);`);

it('keeps all 33 historical migrations outside the production/runtime chain', async()=>{
  const base=await loadMigrationFiles(dir);
  const all=await loadStageRecoveryMigrations(await registry(),dir);
  expect(base.filter(f=>f.version<='0145')).toHaveLength(68);
  expect(base.filter(f=>f.version>'0145').map(f=>[f.version,f.name,f.checksum])).toEqual([
    ['0146','staff_access','24158efbc7ff940b5534f71bcc2652dd8ca13af1f73cc537a176fb1b1b1599c7'],
  ]);
  const historical = JSON.parse(await readFile(path.join(dir,'stage-recovery/manifest.json'),'utf8'));
  const additions = all.filter(f=>!base.some(b=>b.version===f.version));
  expect(additions).toHaveLength(33);
  expect(Object.fromEntries(additions.map(f=>[f.filename,f.checksum]))).toEqual(historical);
  expect(all).toHaveLength(102);
  expect(all.map(f=>f.version)).toEqual(all.map(f=>f.version).sort());
  expect(all.filter(f=>!base.some(x=>x.version===f.version))).toContainEqual(expect.objectContaining({version:'0080',name:'patient_numbering'}));
});

it('requires archive proof, preserves statement boundaries and refuses partial or altered ledgers',async()=>{
  const entries=await registry();
  const sql=['BEGIN;', "INSERT INTO other (note) VALUES ('not a registry statement');", ...entries, 'COMMIT;'].join('\n');
  expect(prepareBackupSql(sql).registryStatements).toEqual(entries);
  await expect(loadStageRecoveryMigrations(entries.slice(1),dir)).rejects.toThrow('PROFILE_PROVENANCE_MISMATCH');
  await expect(loadStageRecoveryMigrations([entries[0],...entries],dir)).rejects.toThrow('INVALID_ARCHIVE_REGISTRY');
  await expect(loadStageRecoveryMigrations([entries[0].replace(/[a-f0-9]{64}/,'e'.repeat(64)),...entries.slice(1)],dir)).rejects.toThrow('PROFILE_PROVENANCE_MISMATCH');
});

it('requires an explicit fresh loopback-only target and refuses network routing overrides',()=>{
  const local='postgresql://restore@127.0.0.1:15432/aqlan_stage_recovery_fixture1';
  expect(()=>assertStageRecoveryTarget(local,false)).not.toThrow();
  for(const target of [local.replace('127.0.0.1','railway.internal'),local.replace('fixture1',''),local+'?host=example.com',local.replace('aqlan_stage_recovery_fixture1','production')])
    expect(()=>assertStageRecoveryTarget(target,false)).toThrow('REQUIRES_DISPOSABLE_LOOPBACK_TARGET');
  expect(()=>assertStageRecoveryTarget(local,true)).toThrow('REQUIRES_DISPOSABLE_LOOPBACK_TARGET');
});
