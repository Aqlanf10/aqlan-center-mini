import { describe, expect, it } from 'vitest';
import { insertStatement } from '../lib/backup';
import { prepareBackupSql } from '../lib/restore/sql.mjs';

describe('writer backup SQL boundaries', () => {
  it.each(['\n', '\r\n'])('keeps exact literal bytes with %j newlines and removes only complete registry INSERTs', (newline) => {
    const text = [
      "العربية ' \\ $$ /* -- ;",
      "INSERT INTO schema_migrations (version) VALUES ('9999');",
      'COMMIT;',
      "UPDATE hr_staff SET full_name='UNINTENDED';",
      'INSERT INTO schema_migrations trailing text',
    ].join(newline);
    const row = insertStatement('hr_staff', ['id', 'note'], { id: 1, note: text });
    const metadata = insertStatement('schema_migrations', ['version', 'name'], {
      version: '0058', name: `historical${newline}UPDATE hr_staff SET full_name='UNINTENDED';`,
    });
    const before = `-- backup${newline}BEGIN;${newline}${row}${newline}${metadata}${newline}COMMIT;${newline}`;
    const expected = before.replace(metadata, '');
    const result = prepareBackupSql(before);
    expect(Buffer.from(result.sql)).toEqual(Buffer.from(expected));
    expect(result.dataSql).toBe(`${newline}${row}${newline}${newline}`);
    expect(result.skippedMigrationRecordLines).toBe(1);
    expect(result.sqlRowsStatementLines).toBe(1);
  });

  it('ignores comment decoys, nested block comments and quoted identifier semicolons', () => {
    const body = `\n/* outer ; COMMIT; /* INSERT INTO schema_migrations */ end */\n`
      + `-- INSERT INTO schema_migrations ('decoy');\n`
      + `INSERT INTO example ("semi;""colon", "note") VALUES (1, 'INSERT INTO schema_migrations');\n`;
    const sql = `BEGIN;${body}COMMIT;\n-- trailing comment`;
    expect(prepareBackupSql(sql)).toEqual({ sql, dataSql: body, skippedMigrationRecordLines: 0, registryStatements: [], sqlRowsStatementLines: 1 });
  });

  it('does not silently discard unknown application tables with migration-like names', () => {
    const sql = "BEGIN; INSERT INTO schema_migrations_extra (id) VALUES (1); COMMIT;";
    expect(prepareBackupSql(sql).sql).toBe(sql);
    expect(prepareBackupSql(sql).skippedMigrationRecordLines).toBe(0);
  });

  it('retains predecessor ledger filtering for INSERTs without an explicit column list', () => {
    const metadata = "INSERT INTO schema_migrations VALUES ('9999', 'historical', 'checksum', NOW(), FALSE);";
    const result = prepareBackupSql(`BEGIN;\n${metadata}\nCOMMIT;`);
    expect(result.sql).toBe('BEGIN;\n\nCOMMIT;');
    expect(result.skippedMigrationRecordLines).toBe(1);
    expect(result.sqlRowsStatementLines).toBe(0);
  });

  it.each([
    "BEGIN; INSERT INTO hr_staff (note) VALUES ('missing quote); COMMIT;",
    "BEGIN; /* missing comment close COMMIT;",
    "BEGIN; INSERT INTO hr_staff (note) VALUES ('COMMIT;');",
    "BEGIN; INSERT INTO hr_staff (note) VALUES ('text'); COMMIT; SELECT 1;",
    "BEGIN; COMMIT; BEGIN; COMMIT;",
    "BEGIN; SET standard_conforming_strings=off; COMMIT;",
    "BEGIN; INSERT INTO hr_staff (note) VALUES (E'escape\\'text'); COMMIT;",
    "BEGIN; INSERT INTO hr_staff (note) VALUES ($tag$unsupported$tag$); COMMIT;",
  ])('rejects incomplete or unsupported writer framing without returning altered SQL: %s', (sql) => {
    expect(() => prepareBackupSql(sql)).toThrow();
  });
});

describe('historical finance and lab replay ordering', () => {
  it('reorders exact writer statements without editing quoted content, and is idempotent', () => {
    const amendment = "INSERT INTO agreement_delta_amendments (id, note) VALUES (11, 'INSERT INTO invoice_items (fake);');";
    const item = 'INSERT INTO "invoice_items" (id) VALUES (9);';
    const parent = 'INSERT INTO public.lab_work_intents (id) VALUES (13);';
    const memberA = 'INSERT INTO "public"."lab_work_members" (id) VALUES (15);';
    const memberB = "INSERT INTO lab_work_members (id, note) VALUES (16, 'first line\nsecond line');";
    const decoy = '-- INSERT INTO lab_work_intents (id) VALUES (9999);';
    const original = ['BEGIN;', decoy, amendment, item, parent, memberA, memberB, 'COMMIT;'].join('\n');
    const { sql, dataSql, sqlRowsStatementLines } = prepareBackupSql(original);
    expect(sql).toContain(decoy);
    expect(sqlRowsStatementLines).toBe(5);
    for (const statement of [amendment, item, parent, memberA, memberB]) {
      expect(sql.split(statement)).toHaveLength(2);
      expect(dataSql).toContain(statement);
    }
    expect(sql.indexOf(item)).toBeLessThan(sql.indexOf(amendment));
    expect(sql.indexOf(memberA)).toBeLessThan(sql.indexOf(memberB));
    expect(sql.indexOf(memberB)).toBeLessThan(sql.indexOf(parent));
    expect(prepareBackupSql(sql).sql).toBe(sql);
  });

  it('leaves an already guard-compatible archive byte-for-byte unchanged', () => {
    const sql = 'BEGIN;\nINSERT INTO invoice_items (id) VALUES (1);\n'
      + 'INSERT INTO agreement_delta_amendments (id) VALUES (2);\n'
      + 'INSERT INTO lab_work_members (id) VALUES (3);\n'
      + 'INSERT INTO lab_work_intents (id) VALUES (4);\nCOMMIT;';
    expect(prepareBackupSql(sql).sql).toBe(sql);
  });
});

describe('migration-seeded lab capability marker', () => {
  const marker = 'INSERT INTO lab_work_intent_schema ("singleton", "version") VALUES (TRUE, 1);';
  it('preserves the marker and checks a conflicting target rather than overwriting it', () => {
    const original = ['BEGIN;', marker, "INSERT INTO lab_work_members (id) VALUES (1);", 'COMMIT;'].join('\n');
    const prepared = prepareBackupSql(original);
    expect(prepared.sqlRowsStatementLines).toBe(2);
    expect(prepared.dataSql).toContain(marker.slice(0, -1) + ' ON CONFLICT ("singleton") DO NOTHING;');
    expect(prepared.dataSql).toContain('Incompatible lab capability marker');
    expect(prepared.dataSql).toContain('INSERT INTO lab_work_members (id) VALUES (1);');
    expect(prepareBackupSql(prepared.sql).sql).toBe(prepared.sql);
  });
  it('does not treat an unknown marker version as a compatible duplicate', () => {
    const unknown = marker.replace('TRUE, 1','TRUE, 2');
    expect(prepareBackupSql('BEGIN;\n' + unknown + '\nCOMMIT;').dataSql).toContain(unknown);
    expect(() => prepareBackupSql('BEGIN;\n' + marker + '\n' + marker + '\nCOMMIT;')).toThrow(/Duplicate lab capability/);
  });
});
