import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { checksumOf, defaultMigrationsDir, loadMigrationFiles, type MigrationFile } from '../migration-files';

const BASENAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const REGISTRY = /^INSERT INTO schema_migrations \("version", "name", "checksum", "applied_at", "adopted"\) VALUES \('(\d{4})', '([a-z0-9_]+)', '([0-9a-f]{64})', '[0-9T:.+Z-]+', (?:TRUE|FALSE)\);$/;
const SAFE_DB = /^\/aqlan_stage_recovery_[a-z0-9_]{8,35}$/;

export function assertStageRecoveryTarget(url: string, allowNonEmpty: boolean): void {
  const target = new URL(url);
  // No routing parameters, service names, socket paths, or DNS-dependent localhost.
  const host = target.hostname;
  if (allowNonEmpty || !['postgres:', 'postgresql:'].includes(target.protocol) ||
      host !== '127.0.0.1' || isIP(host) !== 4 || !SAFE_DB.test(target.pathname) ||
      !target.port || !target.username || target.search || target.hash) {
    throw new Error('STAGE_RECOVERY_REQUIRES_DISPOSABLE_LOOPBACK_TARGET');
  }
}

export async function loadStageRecoveryMigrations(
  registry: readonly string[], migrationsDir = defaultMigrationsDir(),
): Promise<MigrationFile[]> {
  const seen = new Map<string, [string, string]>();
  for (const statement of registry) {
    const match = REGISTRY.exec(statement);
    if (!match || seen.has(match[1])) throw new Error('STAGE_RECOVERY_INVALID_ARCHIVE_REGISTRY');
    seen.set(match[1], [match[2], match[3]]);
  }
  const profile = path.join(migrationsDir, 'stage-recovery');
  const raw = JSON.parse(await readFile(path.join(profile, 'manifest.json'), 'utf8')) as Record<string, string>;
  const expected = Object.keys(raw).sort();
  const actual = (await readdir(profile)).filter(v => v !== 'manifest.json').sort();
  if (expected.length !== 33 || expected.join('\n') !== actual.join('\n')) {
    throw new Error('STAGE_RECOVERY_PROFILE_FILE_SET_MISMATCH');
  }
  const base = await loadMigrationFiles(migrationsDir);
  const all = new Map(base.map(f => [f.version, f]));
  for (const filename of expected) {
    const parts = BASENAME.exec(filename);
    if (!parts) throw new Error('STAGE_RECOVERY_INVALID_PROFILE_FILENAME');
    const [, version, name] = parts;
    if (all.has(version)) throw new Error('STAGE_RECOVERY_DUPLICATE_MIGRATION_VERSION');
    const sql = await readFile(path.join(profile, filename), 'utf8');
    const checksum = checksumOf(sql);
    const archived = seen.get(version);
    if (checksum !== raw[filename] || !archived || archived[0] !== name || archived[1] !== checksum) {
      throw new Error('STAGE_RECOVERY_PROFILE_PROVENANCE_MISMATCH');
    }
    all.set(version, {version, name, filename, sql, checksum});
  }
  for (const [version, [name, checksum]] of seen) {
    const file = all.get(version);
    if (!file || file.name !== name || file.checksum !== checksum) {
      throw new Error('STAGE_RECOVERY_UNRECOGNIZED_ARCHIVE_MIGRATION');
    }
  }
  return [...all.values()].sort((a,b) => a.version.localeCompare(b.version));
}
