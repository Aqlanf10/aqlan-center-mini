export function patientNumberRestoreGuard(sourceHasPolicy) {
  const check = [
    "LOCK TABLE public.patients, public.patient_numbering_policy IN ACCESS EXCLUSIVE MODE;",
    "  IF EXISTS (SELECT 1 FROM public.patients) OR EXISTS (SELECT 1 FROM public.patient_numbering_policy) THEN",
    "    RAISE EXCEPTION ''Patient numbering restore requires an empty target'' USING ERRCODE = ''55000'';",
    "  END IF;",
  ].join("\n");
  return sourceHasPolicy
    ? `DO 'BEGIN\n  ${check}\nEND;';`
    : `DO 'BEGIN\n  IF pg_catalog.to_regclass(''public.patient_numbering_policy'') IS NOT NULL THEN\n  ${check}\n  END IF;\nEND;';`;
}

// A managed archive can contain an empty policy table, or an active floor
// accepted by the ordinary schema. Preserve its independent-reservation
// requirement in the replay itself, before the first archived row or cursor.
export const managedPatientNumberRestoreGuard = `DO 'BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_constraint
    WHERE conrelid = pg_catalog.to_regclass(''public.patient_numbering_policy'')
      AND conname = ''patient_numbering_managed_first_range'' AND contype = ''c'' AND convalidated) THEN
    RAISE EXCEPTION ''Managed patient numbering archive requires the managed restore schema'' USING ERRCODE = ''55000'';
  END IF;
END;';`;

/**
 * Locate statements in the SQL emitted by backupSnapshotSqlLines. This is a
 * boundary reader, not an executor or a validator for untrusted arbitrary SQL.
 * The writer uses standard strings (doubled quotes; literal backslashes).
 * Preserve application bytes, including newlines, and remove only complete
 * registry INSERTs. Unsupported quoting fails closed instead of guessing.
 */
export function prepareBackupSql(sql) {
  const statements = [];
  let start = -1;
  let quote = '';
  let blockDepth = 0;
  let lineComment = false;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i], next = sql[i + 1];
    if (lineComment) {
      if (char === '\n' || char === '\r') lineComment = false;
      continue;
    }
    if (blockDepth) {
      if (char === '/' && next === '*') { blockDepth += 1; i += 1; }
      else if (char === '*' && next === '/') { blockDepth -= 1; i += 1; }
      continue;
    }
    if (quote) {
      if (char === quote) {
        if (next === quote) i += 1;
        else quote = '';
      }
      continue;
    }
    if (char === '-' && next === '-') { lineComment = true; i += 1; continue; }
    if (char === '/' && next === '*') { blockDepth = 1; i += 1; continue; }
    if (/\s/.test(char)) continue;
    if (start < 0) start = i;
    if (char === "'" || char === '"') {
      if (char === "'" && /(?:^|[^\w$])[eE]$|[uU]&$/.test(sql.slice(Math.max(start, i - 3), i))) {
        throw new Error('Unsupported escape string in backup SQL.');
      }
      quote = char;
    } else if (char === '$' && /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.test(sql.slice(i))) {
      throw new Error('Unsupported dollar quote in backup SQL.');
    } else if (char === ';') {
      statements.push({ start, end: i + 1, text: sql.slice(start, i + 1) });
      start = -1;
    }
  }
  if (quote || blockDepth || start >= 0) throw new Error('Incomplete statement in backup SQL.');
  const opening = statements[0], closing = statements.at(-1);
  if (statements.length < 2 || !/^BEGIN\s*;$/i.test(opening.text) || !/^COMMIT\s*;$/i.test(closing.text)) {
    throw new Error('ملف SQL لا يحوي إطار معاملة الاستعادة المتوقع.');
  }
  let skippedMigrationRecordLines = 0;
  let sqlRowsStatementLines = 0;
  const edits = [];
  const byTable = new Map();
  const registryStatements = [];
  for (const statement of statements.slice(1, -1)) {
    // No interior transaction control or string-mode changes in a writer backup.
    // A COMMIT line inside a literal is part of its INSERT, never a statement here.
    if (/^(?:BEGIN|COMMIT|END|ROLLBACK|START|SAVEPOINT|RELEASE|PREPARE|SET|RESET)\b/i.test(statement.text)) {
      throw new Error('Unsupported transaction/session command in backup SQL.');
    }
    if (/^INSERT INTO schema_migrations(?:\s|\()/.test(statement.text)) {
      edits.push({ start: statement.start, end: statement.end, text: '' });
      skippedMigrationRecordLines += 1;
      registryStatements.push(statement.text);
    } else if (/^INSERT INTO\s/.test(statement.text)) {
      sqlRowsStatementLines += 1;
      const match = /^INSERT INTO\s+(?:(?:public|"public")\.)?(?:"([a-z_]+)"|([a-z_]+))\s*\(/.exec(statement.text);
      if (match) {
        const table = match[1] ?? match[2];
        if (!byTable.has(table)) byTable.set(table, []);
        byTable.get(table).push(statement);
      }
    }
  }
  // Migration 0074 seeds this one capability marker, not a business row.
  // Restore to both a fresh migrated target and a schema-only target without
  // dropping the marker or treating conflicts in unrelated rows as success.
  const labMarker = byTable.get('lab_work_intent_schema') ?? [];
  if (labMarker.length > 1) throw new Error('Duplicate lab capability marker in backup SQL.');
  if (labMarker.length === 1) {
    const row = labMarker[0];
    const knownMarker = /^INSERT INTO lab_work_intent_schema \("singleton", "version"\) VALUES \(TRUE, 1\);$/;
    if (knownMarker.test(row.text)) {
      const check = "DO 'BEGIN IF EXISTS (SELECT 1 FROM public.lab_work_intent_schema WHERE singleton IS DISTINCT FROM TRUE OR version IS DISTINCT FROM 1) THEN RAISE EXCEPTION ''Incompatible lab capability marker'' USING ERRCODE = ''55000''; END IF; END;';";
      edits.push({
        start: row.start,
        end: row.end,
        text: row.text.slice(0, -1) + ' ON CONFLICT ("singleton") DO NOTHING;\n' + check,
      });
    }
  }
  // Replay original invoice lines before the amendment that sealed them.
  // Historical lab members are intentionally admitted before their parent;
  // the archive replay forces the existing deferred graph/FK checks to run.
  // Statements move verbatim, never text found inside values or comments.
  function relocate(rows, at) {
    for (const row of rows) edits.push({ start: row.start, end: row.end, text: '' });
    edits.push({ start: at, end: at, text: '\n' + rows.map((row) => row.text).join('\n') + '\n' });
  }
  const amendments = byTable.get('agreement_delta_amendments') ?? [];
  const lastInvoiceItem = byTable.get('invoice_items')?.at(-1);
  if (lastInvoiceItem && amendments.some((row) => row.start < lastInvoiceItem.end)) {
    relocate(amendments, lastInvoiceItem.end);
  }
  const members = byTable.get('lab_work_members') ?? [];
  const firstLabIntent = byTable.get('lab_work_intents')?.[0];
  if (firstLabIntent && members.some((row) => row.start > firstLabIntent.start)) {
    relocate(members, firstLabIntent.start);
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  function preservingSlice(from, to) {
    const parts = [];
    let cursor = from;
    for (const edit of edits) {
      parts.push(sql.slice(cursor, edit.start));
      parts.push(edit.text);
      cursor = edit.end;
    }
    parts.push(sql.slice(cursor, to));
    return parts.join('');
  }
  return {
    sql: preservingSlice(0, sql.length),
    dataSql: preservingSlice(opening.end, closing.start),
    // Retain the public result field names; counts now mean real INSERTs.
    skippedMigrationRecordLines,
    registryStatements,
    sqlRowsStatementLines,
  };
}
