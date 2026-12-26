import { patientNumberBackupSql } from "../patient-number-backup-sql";
import { managedPatientNumberRestoreGuard, patientNumberRestoreGuard } from "../restore/sql.mjs";
import { rateFromSettings } from "../settings";
import { CLINIC_BASE_CURRENCY, requireCurrency, type Currency } from "../money";
import { foreignCurrencies, translatePosition, type FxTranslation } from "../fx";
import { BANK_ACCOUNT, CASH_ACCOUNT, CURRENCY_CLEARING_ACCOUNT, trialBalance } from "../accounting";
import { backupSelectColumns, insertStatement, insertionOrder, sequenceResets } from "../backup";
import { ensureSchema, getPool, type DbClient, getSettings, journalEntries, dateText, toMinor, isPeriodLocked } from "../db";

// ─── النسخة الاحتياطية الكاملة ───────────────────────────────────────────────


/**
 * يبني ملف النسخة الاحتياطية سطرًا سطرًا.
 *
 * بيانات فقط بلا مخطط: البرنامج ينشئ جداوله بنفسه عند أول تشغيل، فالاستعادة قاعدةٌ
 * فارغة يفتحها البرنامج ثم يُشغَّل عليها هذا الملف.
 *
 * وليس فيه `TRUNCATE` ولا `DROP` عمدًا. ملفٌّ يمسح قبل أن يكتب يبدو أذكى، لكنه يعني
 * أن نقرة خاطئة على قاعدة تعمل تمحو يوم عمل كامل. فالاستعادة فوق بيانات موجودة
 * **تفشل** باصطدام المفاتيح — وهو الفشل الصحيح.
 */
export interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

export async function* backupSqlLines(source?: Queryable): AsyncGenerator<string> {
  // المصدر الصريح اتصال مخصص مثل pg.Client، وليس pool.
  if (!source) await ensureSchema();
  const client = source ?? await getPool().connect();
  let completed = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    yield* backupSnapshotSqlLines(client);
    await client.query("COMMIT");
    completed = true;
  } finally {
    if (!completed) await client.query("ROLLBACK").catch(() => {});
    if (!source) (client as DbClient).release();
  }
}

/**
 * سطور لقطة SQL الخام من مصدرٍ مُمرَّر — بلا إدارة معاملة ولا ensureSchema:
 * من يفتح المعاملة ويُغلقها هو المستدعي (fullBackupBlocks بمساره اللقطي
 * الموحّد، أو اختبارات التحقق). هذه الوحيدة تُصدَّر لأن بناء database.sql
 * وقراءة metadata المستندات يجب أن يجريا **داخل معاملة REPEATABLE READ READ
 * ONLY واحدة** — والترتيب لا يتحقق إن كانت الإدارة هنا مبعثرة.
 */
export async function* backupSnapshotSqlLines(pool: Queryable): AsyncGenerator<string> {

  const { rows: tableRows } = (await pool.query(
    `SELECT table_name::text AS table_name, false AS uncaptured_patients
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     UNION ALL
     SELECT NULL::text, true
     WHERE EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relname='patients'
     ) AND NOT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = 'patients'
     )
     ORDER BY table_name`,
  )) as { rows: { table_name: string | null; uncaptured_patients?: boolean }[] };
  const tables = tableRows.map((row) => {
    // information_schema is visibility-filtered; an existing public relation
    // cannot masquerade as a deliberately patient-less export.
    if (row.uncaptured_patients || row.table_name === null) throw new Error("Public patients table is not exportable");
    return row.table_name;
  });

  const { rows: hiddenNumberingState } = await pool.query(
    `SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND c.relname IN ('patient_numbering_policy', 'patient_number_retirements', 'audit_log')
       AND NOT EXISTS (
         SELECT 1 FROM information_schema.tables t
         WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name = c.relname
       )`,
  );
  if (hiddenNumberingState.length) throw new Error("Patient numbering policy, patients and audit must be fully exportable");
  const { rows: managedNumbering } = await pool.query(
    `SELECT 1 WHERE pg_catalog.to_regnamespace('numbering_bridge') IS NOT NULL
      OR EXISTS (SELECT FROM pg_catalog.pg_constraint
        WHERE conrelid = pg_catalog.to_regclass('public.patient_numbering_policy')
          AND conname = 'patient_numbering_managed_first_range')`,
  );
  if (managedNumbering.length && !tables.includes("patient_numbering_policy")) {
    throw new Error("Managed patient numbering policy must be exportable");
  }

  // Supplier number claims are reconstructed, not copied. Reject a snapshot
  // before emitting any SQL if reconstruction would change the claim history.
  if (tables.includes("supplier_invoice_number_claims")) {
    const { rows } = await pool.query(`
      WITH claims AS (
        SELECT duplicate_key, invoice_id, first_version, document, created_by, created_at
        FROM supplier_invoice_number_claims
      ), sources AS (
        SELECT duplicate_key, invoice_id, first_version, document, created_by, created_at
        FROM inventory_supplier_number_sources
      )
      SELECT EXISTS (
        (SELECT * FROM claims EXCEPT ALL SELECT * FROM sources)
        UNION ALL
        (SELECT * FROM sources EXCEPT ALL SELECT * FROM claims)
      ) AS drift
    `);
    if (rows[0]?.drift !== false) throw new Error("supplier_number_reconstruction_drift");
  }

  // الترتيب من مفاتيح القاعدة نفسها لا من قائمة مكتوبة بيد: قائمةٌ يدوية تنسى جدولًا
  // يُضاف غدًا، فتفشل الاستعادة بخطأ مفتاح أجنبي في أسوأ لحظة.
  const { rows: fkRows } = (await pool.query(
    `SELECT tc.table_name AS child, ccu.table_name AS parent
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`,
  )) as { rows: { child: string; parent: string }[] };
  const dependsOn = new Map(tables.map((table) => [table, new Set<string>()]));
  // Historical numbers are inserted verbatim into a fresh target; installing the
  // active policy first would cause its allocation guard to reject those rows.
  dependsOn.get("patient_numbering_policy")?.add("patients");
  for (const row of fkRows) {
    // A patient's optional photo points back to a document owned by that patient.
    // Restore patients first with this one column null, then restore the link below.
    if (row.child === "patients" && row.parent === "patient_documents") continue;
    // Completed plan items link back to visits that themselves depend on plans/items.
    if (row.child === "plan_items" && row.parent === "visits") continue;
    // A family may name a patient as guarantor while the patient belongs to that family.
    // Insert the family without the guarantor, then restore that link after all patients.
    if (row.child === "patient_families" && row.parent === "patients") continue;
    dependsOn.get(row.child)?.add(row.parent);
  }
  // Restore historical receipts before their allocation document. Otherwise
  // the refund-follow trigger would generate events already present in backup.
  if(dependsOn.has("invoice_settlement_reclassifications"))
    dependsOn.get("invoice_settlement_reclassifications")!.add("payments");
  //0060 seals a complete clinical snapshot on revision INSERT. These trigger
  // dependencies are additional to declared foreign keys and must survive restore.
  if(dependsOn.has("legacy_treatment_document_revisions")) {
    dependsOn.get("legacy_treatment_document_revisions")!.add("legacy_treatment_agreements");
    dependsOn.get("legacy_treatment_document_revisions")!.add("legacy_treatment_coverage_snapshots");
  }
  if(dependsOn.has("debt_repayment_arrangements"))
    dependsOn.get("debt_repayment_arrangements")!.add("patient_opening_balance_history");
  for (const dependency of ["plan_items", "plan_installments", "invoice_items", "patient_opening_balances"])
    dependsOn.get("approved_agreement_principals")?.add(dependency);
  // Reconciliation guards freeze these sources after the event header is restored.
  for (const dependency of ["plan_items", "plan_installments", "invoice_items"])
    dependsOn.get("agreement_reconciliations")?.add(dependency);
  // Immutable supplier invoices must replay all accepted revisions before the
  // payable link seals them; deferred posting guards validate both together.
  if (dependsOn.has("supplier_invoice_revisions"))
    dependsOn.get("supplier_invoice_payable_links")?.add("supplier_invoice_revisions");
  const ordered = insertionOrder(
    tables.map((table) => ({ table, dependsOn: [...(dependsOn.get(table) ?? [])] })),
  );

  yield `-- نسخة احتياطية — انسياب العيادة\n`;
  yield `-- أُخذت: ${new Date().toISOString()}\n`;
  yield `-- الاستعادة: على قاعدة فارغة فتحها البرنامج مرة واحدة فأنشأ جداولها.\n`;
  yield `BEGIN;\n`;
  if (tables.includes("patients")) {
    // Also protects SQL downloads replayed directly in psql. Take locks before
    // checking emptiness so a concurrent registration cannot interleave.
    yield `${patientNumberRestoreGuard(tables.includes("patient_numbering_policy"))}\n`;
    if (managedNumbering.length) yield `${managedPatientNumberRestoreGuard}\n`;
  }

  // العدّادات تُعاد فقط لجداول لها عمود `id`. الجداول ذات المفتاح الطبيعي —
  // الإعدادات بمفتاحها النصّي، والأرصدة الافتتاحية برقم المريض — لا عدّاد لها،
  // وتوليد جملة تشير إلى `id` فيها يُفشل ملف النسخة كله عند أول سطر استعادة.
  const withSerialId: string[] = [];
  const patientPhotoLinks: { patientId: number; documentId: number }[] = [];
  const familyGuarantorLinks: { familyId: number; patientId: number }[] = [];
  const planVisitLinks: { itemId: number; visitId: number }[] = [];

  for (const table of ordered) {
    if (table === "supplier_invoice_number_claims") {
      yield `\n-- supplier_invoice_number_claims: verified exact reconstruction from immutable invoice sources\n`;
      continue;
    }
    const { rows: columnRows } = (await pool.query(
      `SELECT column_name, data_type, column_default, is_identity FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position`,
      [table],
    )) as { rows: { column_name: string; data_type: string; column_default: string | null; is_identity: string }[] };
    const columns = columnRows.map((row) => row.column_name);
    if (columns.length === 0) continue;
    /* (P1.14) التسلسل واعٍ بأنواع الأعمدة: jsonb يُكتب JSON، وARRAY literal
       مصفوفة — القيمة وحدها لا تكفي للتمييز (pg يفكّ الاثنين إلى قيم JS).
       والعدّاد يُعاد فقط لعمود id عدديّ فعلي بnextval — مفتاح TEXT وإن اسمه id
       (ai_providers) كان يُفشل COALESCE بنوعين لا يجتمعان. */
    const columnType = new Map(columnRows.map((row) => [row.column_name, row.data_type]));
    const idColumn = columnRows.find((row) => row.column_name === "id");
    if (idColumn
        && ["smallint", "integer", "bigint"].includes(idColumn.data_type)
        && ((idColumn.column_default ?? "").startsWith("nextval") || idColumn.is_identity === "YES")) {
      withSerialId.push(table);
    }

    const identityInsert = columnRows.some(row => row.is_identity === "YES");
    // Immutable revisions must restore in stream order, never physical heap order.
    const restoreOrder = table === "debt_repayment_revisions" ? " ORDER BY arrangement_id, version"
      : table === "legacy_treatment_document_revisions" ? " ORDER BY document_id, version"
      : table === "ortho_followup_coverage_revisions" ? " ORDER BY ortho_case_id, version"
      : table === "invoice_archive_events" ? " ORDER BY invoice_id, version"
      : table === "supplier_invoice_revisions" ? " ORDER BY invoice_id, version"
      : table === "hr_effective_revisions" ? " ORDER BY stream_id, revision" : "";
    const { rows } = await pool.query(`SELECT ${backupSelectColumns(columnRows)} FROM "${table}"${restoreOrder}`);
    yield `\n-- ${table} (${rows.length})\n`;
    for (const row of rows) {
      if (table === "plan_items" && typeof row.id === "number" && typeof row.visit_id === "number") {
        planVisitLinks.push({itemId:row.id,visitId:row.visit_id});
        yield `${insertStatement(table, columns, {...row,visit_id:null}, columnType, identityInsert)}\n`;
      } else if (table === "patient_families" && typeof row.id === "number" && typeof row.guarantor_patient_id === "number") {
        familyGuarantorLinks.push({ familyId: row.id, patientId: row.guarantor_patient_id });
        yield `${insertStatement(table, columns, { ...row, guarantor_patient_id: null }, columnType, identityInsert)}\n`;
      } else if (table === "users" && columns.includes("full_backup_download_grant")) {
        // Delegated export authority must never resurrect from an older backup.
        // Preserve its immutable audit history; require a fresh owner grant after restore.
        yield `${insertStatement(table, columns, { ...row, full_backup_download_grant: null }, columnType, identityInsert)}\n`;
      } else if (table === "patients" && typeof row.id === "number" && typeof row.photo_document_id === "number") {
        patientPhotoLinks.push({ patientId: row.id, documentId: row.photo_document_id });
        yield `${insertStatement(table, columns, { ...row, photo_document_id: null }, columnType, identityInsert)}\n`;
      } else {
        yield `${insertStatement(table, columns, row, columnType, identityInsert)}\n`;
      }
    }
  }

  yield `\n`;
  for (const link of planVisitLinks) yield `UPDATE plan_items SET visit_id = ${link.visitId} WHERE id = ${link.itemId};\n`;
  for (const link of patientPhotoLinks) {
    yield `UPDATE patients SET photo_document_id = ${link.documentId} WHERE id = ${link.patientId};\n`;
  }
  for (const link of familyGuarantorLinks) {
    yield `UPDATE patient_families SET guarantor_patient_id = ${link.patientId} WHERE id = ${link.familyId};\n`;
  }
  for (const reset of sequenceResets(withSerialId)) yield `${reset}\n`;
  // Only genuinely patient-less exports omit fixed-P state. In a patient
  // export an absent, unreadable or malformed public cursor is a hard failure.
  if (tables.includes("patients")) {
    // Standalone numbering isn't an id-owned serial. Capture it last:
    // sequence state is non-MVCC, even inside this row snapshot. A later
    // observation can safely leave a gap; no backup can cover writes after it.
    const { rows: patientNumberState } = await pool.query(
      `SELECT p.last_value::text, p.is_called FROM public.patient_number_seq p
       WHERE EXISTS (
         SELECT 1 FROM pg_catalog.pg_sequence s
         WHERE s.seqrelid=pg_catalog.to_regclass('public.patient_number_seq')
       )`,
    );
    if (patientNumberState.length !== 1) throw new Error("Patient-number sequence snapshot unavailable");
    yield `${patientNumberBackupSql(patientNumberState[0].last_value, patientNumberState[0].is_called)}\n`;
  }
  const docSequences = [
    ["invoices", "invoice_number_seq"],
    ["payments", "receipt_number_seq"],
    ["expenses", "voucher_number_seq"],
    ["insurance_payments", "insurance_receipt_number_seq"],
  ] as const;
  for (const [tableName, seqName] of docSequences) {
    if (!tables.includes(tableName)) continue;
    const { rows: existsRows } = await pool.query(
      "SELECT pg_catalog.to_regclass($1) IS NOT NULL AS present",
      [`public.${seqName}`],
    );
    if (!existsRows[0]?.present) continue;
    const { rows: seqState } = await pool.query(
      `SELECT last_value::text, is_called FROM public.${seqName}`,
    );
    const state = seqState[0] as { last_value: string | null; is_called: boolean } | undefined;
    if (state && state.last_value !== null && /^[1-9][0-9]*$/.test(String(state.last_value))) {
      const val = String(state.last_value);
      const called = state.is_called === true;
      if (called || BigInt(val) > 1n) {
        yield `SELECT setval('public.${seqName}', GREATEST((SELECT last_value FROM public.${seqName}), ${val}::bigint), ${called ? "TRUE" : "FALSE"});\n`;
      }
    }
  }
  yield `COMMIT;\n`;
}

// ─── إعادة تقييم العملات الأجنبية ────────────────────────────────────────────

export interface FxReport {
  asOf: string;
  baseCurrency: Currency;
  /** (TD-REG-028) الدفاتر بعملاتها الأصلية: هذا عرض ترجمةٍ للعلم لا يُرحَّل. */
  mode: "translation_only";
  positions: FxTranslation[];
  /** قيود «إعادة التقييم» المرحَّلة قبل الدفتر الأصلي — باقيةٌ كما سُجّلت (أسطرٌ يمنية). */
  historicalRevaluations: { entryId: number; date: string; description: string; lines: { accountCode: string; currency: Currency; amountMinor: number; side: "debit" | "credit" }[] }[];
}

/**
 * (TD-REG-028) مركز كل عملة أجنبية — **عرض ترجمة للعلم**.
 *
 * الدفاتر بعملاتها الأصلية، فما نملكه من كل عملة يُقرأ من الدفتر نفسه (الصندوق + البنك بتلك
 * العملة) بوحداته هو، ومعه مركز مقاصة التحويل (1901) بها. والترجمة إلى الأساس بسعر الإعدادات
 * المذكور تُعرض للعلم ولا تُرحَّل — فلا فرق يُقيَّد ولا ربح يُخترع. وإن لم يُضبط السعر لا ترجمة.
 *
 * وقيود «إعادة التقييم» التي رُحّلت في الدفتر الأساسي القديم تُسرد كما هي: لم تُحذف ولم تُعدَّل،
 * ويستطيع المحاسب عكسها بقيدٍ يدوي مسبَّب إن رأى ذلك.
 */
export async function fxReport(asOf: string): Promise<FxReport> {
  await ensureSchema();
  const settings = await getSettings();
  // (TD-05) الأساس دستوري من الكود لا من الإعدادات — والإعدادات تبقى لأسعار الصرف.
  const baseCurrency: Currency = CLINIC_BASE_CURRENCY;

  const [entries, { rows: historical }] = await Promise.all([
    journalEntries(FX_EPOCH, asOf),
    getPool().query<{ id: number; entry_date: Date; description: string; account_code: string; currency: string; amount_minor: string; side: string }>(
      `SELECT m.id, m.entry_date, m.description, l.account_code, l.currency, l.amount_minor, l.side
         FROM journal_manual m JOIN journal_manual_lines l ON l.entry_id = m.id
        WHERE m.description LIKE 'إعادة تقييم %' AND m.entry_date <= $1::date
        ORDER BY m.id, l.id`,
      [asOf],
    ),
  ]);

  const balances = trialBalance(entries);
  const native = (code: string, currency: Currency) =>
    balances.find((row) => row.code === code && row.currency === currency)?.balanceMinor ?? 0;

  const positions = foreignCurrencies(baseCurrency).map((currency) => translatePosition({
    currency,
    base: baseCurrency,
    /* (P1-3) النقد والتحويلات معًا — كلاهما بوحدات العملة نفسها في الدفتر الأصلي. */
    cashMinor: native(CASH_ACCOUNT[currency], currency) + native(BANK_ACCOUNT[currency], currency),
    clearingMinor: native(CURRENCY_CLEARING_ACCOUNT, currency),
    rate: rateFromSettings(settings, currency, baseCurrency),
  }));

  const byEntry = new Map<number, FxReport["historicalRevaluations"][number]>();
  for (const row of historical) {
    const entry = byEntry.get(row.id) ?? { entryId: row.id, date: dateText(row.entry_date), description: row.description, lines: [] };
    entry.lines.push({
      accountCode: row.account_code,
      currency: requireCurrency(row.currency, "سطر إعادة تقييم", row.id),
      amountMinor: toMinor(row.amount_minor),
      side: row.side === "credit" ? "credit" : "debit",
    });
    byEntry.set(row.id, entry);
  }

  return { asOf, baseCurrency, mode: "translation_only", positions, historicalRevaluations: [...byEntry.values()] };
}

/** أول يوم تُقرأ منه الدفاتر لحساب رصيد الصندوق — قبل أي حركة ممكنة. */
const FX_EPOCH = "2000-01-01";

/**
 * (TD-REG-028) ترحيل «إعادة التقييم» متوقف بقرارٍ موثَّق — لا محذوفٌ بصمت.
 *
 * الدفاتر بعملاتها الأصلية: صندوق الريال السعودي بالريال السعودي، فلا فرق سعرٍ فيه يُقيَّد.
 * وقيدٌ يمني على صندوقٍ سعودي هو بالضبط الخلط الذي أُغلق. يُعاد السبب صريحًا للمسار (409)،
 * وتبقى الترجمة معروضةً للعلم في fxReport. (docs/MULTI_CURRENCY_LEDGER_DESIGN.md §7)
 */
export async function postRevaluation(input: {
  currency: Currency;
  asOf: string;
  createdBy: string;
}): Promise<{ entryId: number | null; reason: "locked" | "native_ledger" }> {
  if (await isPeriodLocked(input.asOf)) return { entryId: null, reason: "locked" };
  return { entryId: null, reason: "native_ledger" };
}

// ─── سجل التدقيق ─────────────────────────────────────────────────────────────


/**
 * يكتب سطرًا في سجل التدقيق.
 *
 * **لا يرمي أبدًا.** وهذا قرارٌ مقصود: فشلُ الكتابة في السجل يجب ألّا يُسقط قبضَ
 * مبلغ من مريض واقف. سجلٌّ ناقص سطرًا أهون من صندوق لا يقبض — والعكس يجعل التدقيق
 * نفسه سببًا لتعطيل العيادة.
 *
 * ويُستدعى **بعد** نجاح العملية لا قبلها: تسجيلُ ما لم يقع أسوأ من عدم تسجيل ما وقع.
 */
