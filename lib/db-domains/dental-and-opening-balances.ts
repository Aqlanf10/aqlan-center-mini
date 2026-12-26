import { withFinancialReadSnapshot } from "../financial-read-snapshot";
import { withTransaction } from "../transactions";
import { CLINIC_BASE_CURRENCY, formatMoney, patientBalancesByCurrency, requireCurrency, settlePaymentMinor, toCurrencyPaymentLikes, type Currency, type DocumentCurrencyRef, type OpeningByCurrency } from "../money";
import { buildChart, chartSummary, isValidTooth, normalizeSurfaces, type ChartSummary, type ConditionStage, type ToothCondition, type ToothRecord, type ToothState } from "../dental";
import { ensureSchema, getPool, toMinor, dateText, type DbClient, type Invoice, type Payment, type DbPool, usesSharedLocalDatabaseConnection } from "../db";

// ─── مخطط الأسنان ────────────────────────────────────────────────────────────


interface ToothRow {
  id: string; tooth_code: number; condition: string; stage: string;
  surfaces: string | null; note: string | null; visit_id: number | null;
  recorded_by: string; recorded_at: Date;
}

const toToothRecord = (row: ToothRow): ToothRecord => ({
  id: Number(row.id),
  toothCode: row.tooth_code,
  condition: row.condition as ToothCondition,
  stage: row.stage as ConditionStage,
  surfaces: row.surfaces,
  note: row.note,
  visitId: row.visit_id,
  recordedBy: row.recorded_by,
  recordedAt: row.recorded_at.toISOString(),
});

export async function patientChart(patientId: number): Promise<{
  records: ToothRecord[];
  chart: [number, ToothState][];
  summary: ChartSummary;
}> {
  await ensureSchema();
  const { rows } = await getPool().query<ToothRow>(
    `SELECT id, tooth_code, condition, stage, surfaces, note, visit_id, recorded_by, recorded_at
       FROM tooth_conditions WHERE patient_id = $1 ORDER BY recorded_at, id`,
    [patientId],
  );
  const records = rows.map(toToothRecord);
  const chart = buildChart(records);
  return { records, chart: [...chart.entries()], summary: chartSummary(chart) };
}

export class ToothVisitConflict extends Error {
  constructor() {
    super("الزيارة غير موجودة أو لا تخص هذا المريض.");
    this.name = "ToothVisitConflict";
  }
}

/**
 * يثبّت حالة سن.
 *
 * إضافة لا تعديل: لا دالة في البرنامج تحدّث سطرًا في هذا الجدول أو تحذف منه. وتصحيح
 * خطأ يكون بتثبيت الحالة الصحيحة فوقه — فيبقى الخطأ وتصحيحه ظاهرين، وهو ما يجعل
 * السجل السريري قابلًا للتدقيق.
 */
export async function recordToothCondition(input: {
  patientId: number;
  toothCode: number;
  condition: ToothCondition;
  stage: ConditionStage;
  surfaces?: string | null;
  note?: string | null;
  visitId?: number | null;
  recordedBy: string;
}): Promise<ToothRecord | null> {
  if (!isValidTooth(input.toothCode)) return null;
  const visitId = input.visitId ?? null;
  if (visitId !== null && (!Number.isInteger(visitId) || visitId <= 0 || visitId > 2_147_483_647)) {
    throw new ToothVisitConflict();
  }
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    // Match the patient-merge lock order: patient first, then its visit. Keep the
    // patient stable until the chart event is inserted (including standalone events).
    const { rows: patients } = await client.query(
      `SELECT id FROM patients WHERE id = $1 FOR KEY SHARE`, [input.patientId],
    );
    if (!patients[0]) return null;
    if (visitId !== null) {
      // Lock ownership through the insert; a read outside the transaction would
      // permit reassignment between validation and recording. Do not disclose
      // whether a rejected visit is missing, unlinked, or belongs to another patient.
      const { rows: visits } = await client.query(
        `SELECT id FROM visits WHERE id = $1 AND patient_id = $2 FOR SHARE`,
        [visitId, input.patientId],
      );
      if (!visits[0]) throw new ToothVisitConflict();
    }
    const { rows } = await client.query<ToothRow>(
      `INSERT INTO tooth_conditions
         (patient_id, tooth_code, condition, stage, surfaces, note, visit_id, recorded_by)
       VALUES ($1, $2, $3, $4, $5::text, $6::text, $7::int, $8)
       RETURNING id, tooth_code, condition, stage, surfaces, note, visit_id, recorded_by, recorded_at`,
      [
        input.patientId, input.toothCode, input.condition, input.stage,
        normalizeSurfaces(input.surfaces), input.note?.trim() || null,
        visitId, input.recordedBy,
      ],
    );
    return rows[0] ? toToothRecord(rows[0]) : null;
  });
}

// ─── طبعات المستندات ─────────────────────────────────────────────────────────

/** كم مرة طُبع هذا المستند قبل الآن. */
export async function printCount(docType: string, docId: string | number): Promise<number> {
  await ensureSchema();
  const { rows } = await getPool().query<{ n: string }>(
    `SELECT COUNT(*)::int AS n FROM document_prints WHERE doc_type = $1 AND doc_id = $2::text`,
    [docType, String(docId)],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * يسجّل طبعة ويعيد **عدد الطبعات السابقة**.
 *
 * السابقة لا الحالية: الجواب المطلوب هو «هل هذه إعادة طباعة؟»، وهو ما يُعرف من
 * وجود طبعةٍ قبلها لا من وجود هذه.
 */
export async function recordPrint(input: {
  docType: string; docId: string | number; printedBy: string;
}): Promise<number> {
  await ensureSchema();
  const previous = await printCount(input.docType, input.docId);
  await getPool().query(
    `INSERT INTO document_prints (doc_type, doc_id, printed_by) VALUES ($1, $2::text, $3)`,
    [input.docType, String(input.docId), input.printedBy],
  );
  return previous;
}

// ─── الأرصدة الافتتاحية للمرضى ───────────────────────────────────────────────

/**
 * الرصيد الافتتاحي: ما كان على المريض **قبل** تشغيل النظام.
 *
 * بلا هذا يبدأ كل مريض من صفر يوم التشغيل، فتضيع مديونية سنوات كاملة في يوم واحد —
 * وهو أسوأ ما يمكن أن يفعله نظام جديد بعيادة قائمة. والبديل الشائع — فتح «فاتورة
 * سابقة» بقيمة الدَّين — أسوأ: يدخل دينٌ قديم في إيراد هذا الشهر، فتظهر أرباح لم
 * تتحقق وتُحسب عمولات عن عمل قديم دُفعت عمولته أصلًا.
 *
 * فهو هنا **بندٌ مستقل**: يدخل حساب المريض ومديونيته، ويُقيَّد أصلًا افتتاحيًا مقابل
 * حقوق الملكية، ولا يمسّ الإيراد ولا العمولات بشيء.
 */
export interface OpeningBalance {
  patientId: number;
  patientName: string;
  phone: string | null;
  /** (P1-5ب) عملة الرصيد — يبقى بها ولا يُحوَّل (قرار المالك). */
  currency: Currency;
  amountMinor: number;
  asOfDate: string;
  note: string | null;
  createdBy: string | null;
  updatedAt: string;
}

interface OpeningRow {
  patient_id: number; full_name: string; phone: string | null; currency: string;
  amount_minor: string; as_of_date: Date; note: string | null;
  created_by: string | null; updated_at: Date;
}

const toOpeningBalance = (row: OpeningRow): OpeningBalance => ({
  patientId: row.patient_id,
  patientName: row.full_name,
  phone: row.phone,
  currency: requireCurrency(row.currency, "رصيد افتتاحي", row.patient_id),
  amountMinor: toMinor(row.amount_minor),
  asOfDate: dateText(row.as_of_date),
  note: row.note,
  createdBy: row.created_by,
  updatedAt: row.updated_at.toISOString(),
});

const OPENING_SELECT = `SELECT o.patient_id, p.full_name, p.phone, o.currency, o.amount_minor,
                               o.as_of_date, o.note, o.created_by, o.updated_at
                          FROM patient_opening_balances o
                          JOIN patients p ON p.id = o.patient_id`;

/** رصيدٌ افتتاحي بعملةٍ بعينها (الأساس افتراضًا). */
export async function getPatientOpeningBalance(
  patientId: number, currency: Currency = CLINIC_BASE_CURRENCY,
): Promise<OpeningBalance | null> {
  await ensureSchema();
  const { rows } = await getPool().query<OpeningRow>(
    `${OPENING_SELECT} WHERE o.patient_id = $1 AND o.currency = $2`,
    [patientId, currency],
  );
  return rows[0] ? toOpeningBalance(rows[0]) : null;
}

/** (P1-5ب) أرصدة المريض الافتتاحية بكل عملاته — صفٌّ لكل عملة. */
export async function getPatientOpeningBalances(patientId: number, client?: DbClient): Promise<OpeningBalance[]> {
  if (!client) await ensureSchema();
  const { rows } = await (client ?? getPool()).query<OpeningRow>(
    `${OPENING_SELECT} WHERE o.patient_id = $1 ORDER BY o.currency`,
    [patientId],
  );
  return rows.map(toOpeningBalance);
}

/** (P1-5ب) الأرصدة بشكل حساب الأرصدة: مبلغٌ لكل عملة. */
export function openingMinorsOf(openings: readonly OpeningBalance[]): OpeningByCurrency {
  const result: OpeningByCurrency = {};
  for (const opening of openings) result[opening.currency] = (result[opening.currency] ?? 0) + opening.amountMinor;
  return result;
}

/**
 * أرصدة المريض بعملاتها من دفتره — القاعدة الواحدة التي يقرأ بها كشف الحساب والبوابة
 * والملف الطبي المطبوع: فاتورةٌ في دلو عملتها، ودفعةٌ في دلو هدفها، وافتتاحيٌّ في دلو عملته.
 */
export function ledgerBalancesByCurrency(
  patientId: number,
  ledger: { invoices: readonly Invoice[]; payments: readonly Payment[]; openings: readonly OpeningBalance[] },
  planCurrencies: Map<number, DocumentCurrencyRef>,
) {
  return patientBalancesByCurrency(
    ledger.invoices.map((invoice) => ({
      totalMinor: invoice.totalMinor,
      discountMinor: invoice.discountMinor,
      status: invoice.status,
      baseCurrency: invoice.baseCurrency,
    })),
    toCurrencyPaymentLikes(
      patientId,
      ledger.payments.map((payment) => ({
        settlementAllocation: payment.settlementAllocation,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        exchangeRate: payment.exchangeRate,
        baseAmountMinor: payment.baseAmountMinor,
        kind: payment.kind,
        invoiceId: payment.invoiceId,
        planId: payment.planId,
        openingCurrency: payment.openingCurrency,
      })),
      // مستندات الدفتر من المريض نفسه — فالملكية تُطابَق حكمًا.
      new Map(ledger.invoices.map((invoice) => [invoice.id, { patientId, currency: invoice.baseCurrency }])),
      planCurrencies,
    ),
    openingMinorsOf(ledger.openings),
  );
}

export async function listOpeningBalances(): Promise<OpeningBalance[]> {
  await ensureSchema();
  const { rows } = await getPool().query<OpeningRow>(
    `${OPENING_SELECT} ORDER BY o.amount_minor DESC LIMIT 500`,
  );
  return rows.map(toOpeningBalance);
}

/**
 * أرصدة افتتاحية لمجموعة مرضى — للتقارير التي تقرأ مئات الصفوف بلا استعلام لكل صف.
 * (P1-5ب) بعملاتها: مستهلكها (العمولات) يضع كل رصيدٍ سابق أولًا في دلو عملته، فما
 * غطّاه التحصيل منه لا يُنسب لفاتورة ولا عمولة عليه.
 */
export async function openingBalanceAmounts(patientIds: number[],queryRunner?:Pick<DbClient,"query">): Promise<Map<number, OpeningByCurrency>> {
  if (patientIds.length === 0) return new Map();
  await ensureSchema();
  const { rows } = await (queryRunner??getPool()).query<{ patient_id: number; currency: string; amount_minor: string }>(
    `SELECT patient_id, currency, amount_minor FROM patient_opening_balances WHERE patient_id = ANY($1::int[])`,
    [patientIds],
  );
  const result = new Map<number, OpeningByCurrency>();
  for (const row of rows) {
    const entry = result.get(row.patient_id) ?? {};
    entry[requireCurrency(row.currency, "رصيد افتتاحي", row.patient_id)] = toMinor(row.amount_minor);
    result.set(row.patient_id, entry);
  }
  return result;
}

/**
 * إثبات الرصيد الافتتاحي أو تصحيحه.
 *
 * صفٌّ واحد لكل مريض: إعادة الإدخال **تصحيح** لا إضافة، لأن رصيدًا افتتاحيًا يُدخل
 * مرتين بالخطأ يضاعف دَين المريض بصمت — وهو خطأ يقع كثيرًا يوم إدخال البيانات
 * القديمة حين يعمل أكثر من شخص على الملفات نفسها.
 */
/** (P2-5) سطرٌ في سجلّ الرصيد الافتتاحي — لا يُعدَّل ولا يُحذف. */
export interface OpeningBalanceHistoryEntry {
  id: number;
  action: "set" | "clear";
  currency: Currency;
  beforeAmountMinor: number | null;
  beforeAsOfDate: string | null;
  afterAmountMinor: number | null;
  afterAsOfDate: string | null;
  note: string | null;
  reason: string | null;
  actor: string;
  createdAt: string;
}

/** (P2-5) الرصيد الافتتاحي الحالي تحت قفل — «قبل» في التعديل والمسح. */
async function lockedOpeningBalance(client: DbClient, patientId: number, currency: Currency, addOnly = false) {
  // Refuse an existing row without waiting behind a receipt's patient fence.
  // Absence here never authorizes insertion: recheck below after taking the lock.
  if (addOnly && (await client.query(
    "SELECT 1 FROM patient_opening_balances WHERE patient_id = $1 AND currency = $2", [patientId, currency],
  )).rows.length) throw new OpeningBalanceExists();
  // Serialize even an absent currency row, before touching the opening table.
  // Corrections must remain compatible with the patient FK KEY SHARE acquired by
  // a payment that already holds the opening row. Reception keeps its add fence.
  await client.query(`SELECT id FROM patients WHERE id = $1 FOR ${addOnly ? "UPDATE" : "NO KEY UPDATE"}`, [patientId]);
  const { rows } = await client.query<{ amount_minor: string; as_of_date: string }>(
    `SELECT amount_minor::text, as_of_date::text FROM patient_opening_balances
      WHERE patient_id = $1 AND currency = $2${addOnly ? "" : " FOR UPDATE"}`,
    [patientId, currency],
  );
  // Add-only never modifies an existing row, so it must not wait on its payment
  // reader while holding the stronger patient fence; it only needs to refuse it.
  return rows[0] ? { amountMinor: toMinor(rows[0].amount_minor), asOfDate: rows[0].as_of_date } : null;
}

/**
 * إثبات الرصيد الافتتاحي أو تعديله — في معاملةٍ واحدة مع سطر سجلّه (P2-5): الجدول
 * الحالي يبقى مصدر الرصيد للتقارير، والسجلّ يحفظ كل قيمةٍ كانت ومن غيّرها ولماذا.
 */
export class OpeningBalanceExists extends Error {
  constructor() { super("للمريض رصيدٌ سابق بهذه العملة — تعديله للمدير."); }
}

/** The route's checked financial predecessor, not a client-supplied version. */
export type OpeningBalanceExpectation = Pick<OpeningBalance, "amountMinor" | "asOfDate">;

export class OpeningBalanceChanged extends Error {
  constructor() { super("تغيّر الرصيد الافتتاحي. أعد تحميله وراجع التعديل."); }
}

function assertOpeningBalanceExpectation(
  actual: OpeningBalanceExpectation | null,
  expected: OpeningBalanceExpectation | null | undefined,
): void {
  // Existing internal callers may omit the preflight. Explicit null means that
  // the route checked absence; it must never become an implicit correction.
  if (expected === undefined) return;
  if (actual?.amountMinor !== expected?.amountMinor || actual?.asOfDate !== expected?.asOfDate) {
    throw new OpeningBalanceChanged();
  }
}

export interface SetOpeningBalanceInput {
  patientId: number;
  /** (P1-5ب) عملة الرصيد — الأساس إن غابت. */
  currency?: Currency;
  amountMinor: number;
  asOfDate: string;
  note: string | null;
  createdBy: string;
  reason?: string | null;
  /**
   * (DAY1) إضافة فقط — لمن لا يملك التعديل (الاستقبال): رصيدٌ قائم بهذه العملة (ولو أُضيف
   * لحظتها من جهازٍ آخر) يُرفض بـ`OpeningBalanceExists` ولا يُستبدل.
   */
  addOnly?: boolean;
  /** Recheck route reason/period/audit preconditions under the mutation lock. */
  expectedBefore?: OpeningBalanceExpectation | null;
}

/**
 * (INV-LEGACY) قلب المحرّك داخل معاملةٍ قائمة — الأقفال نفسها والسجلّ نفسه؛ يعيد سطر السجلّ الذي كتبه
 * فيُربط به من يحتاج (الاتفاق التاريخي). `setPatientOpeningBalance` هو هذا القلب في معاملته الخاصة.
 */
export async function setPatientOpeningBalanceInTx(
  client: DbClient, input: SetOpeningBalanceInput,
): Promise<{ patientId: number; historyId: number } | null> {
  const currency = input.currency ?? CLINIC_BASE_CURRENCY;
  const before = await lockedOpeningBalance(client, input.patientId, currency, input.addOnly);
  if (before && input.addOnly) throw new OpeningBalanceExists();
  assertOpeningBalanceExpectation(before, input.expectedBefore);
  const { rows } = await client.query<{ patient_id: number }>(
    `INSERT INTO patient_opening_balances
       (patient_id, amount_minor, as_of_date, note, created_by, currency)
     SELECT $1, $2, $3::date, $4, $5, $6
      WHERE EXISTS (SELECT 1 FROM patients WHERE id = $1)
     ON CONFLICT (patient_id, currency) DO UPDATE
        SET amount_minor = EXCLUDED.amount_minor,
            as_of_date   = EXCLUDED.as_of_date,
            note         = EXCLUDED.note,
            created_by   = EXCLUDED.created_by,
            updated_at   = NOW()
      WHERE $7::boolean
     RETURNING patient_id`,
    [input.patientId, input.amountMinor, input.asOfDate, input.note, input.createdBy, currency, before !== null],
  );
  if (!rows[0]) {
    // A legacy import can insert without this writer's patient fence. Never
    // turn a checked-absent row into an unreviewed ON CONFLICT correction.
    const patient = await client.query(`SELECT id FROM patients WHERE id = $1`, [input.patientId]);
    if (patient.rows[0]) throw input.addOnly ? new OpeningBalanceExists() : new OpeningBalanceChanged();
    return null;
  }
  const { rows: [history] } = await client.query<{ id: number }>(
    `INSERT INTO patient_opening_balance_history
       (patient_id, action, before_amount_minor, before_as_of_date, after_amount_minor, after_as_of_date, note, reason, actor, currency)
     VALUES ($1, 'set', $2, $3::date, $4, $5::date, $6, $7, $8, $9)
     RETURNING id`,
    [input.patientId, before?.amountMinor ?? null, before?.asOfDate ?? null, input.amountMinor, input.asOfDate,
      input.note, input.reason ?? null, input.createdBy, currency],
  );
  return { patientId: rows[0].patient_id, historyId: history.id };
}

/**
 * (FIN-INT legacy) A manual correction of a legacy balance never creates a credit or orphans
 * receipts: the corrected principal must still cover the net receipts settled against it,
 * and a balance that any receipt (even a later refunded one) references is not deleted.
 */
export type OpeningCorrectionRefusal = "below_settled" | "receipts_reference_opening";

export class OpeningCorrectionRefused extends Error {
  constructor(readonly code: OpeningCorrectionRefusal, message: string) { super(message); }
}

export interface OpeningCorrectionPreview {
  patientId: number;
  currency: Currency;
  currentAmountMinor: number | null;
  currentAsOfDate: string | null;
  /** Net receipts settled against this balance, in its currency. */
  settledMinor: number;
  receiptCount: number;
  /** null: delete the balance. */
  afterAmountMinor: number | null;
  currentRemainingMinor: number;
  afterRemainingMinor: number;
  allowed: boolean;
  code: OpeningCorrectionRefusal | null;
  message: string | null;
}

async function openingCorrectionPreviewInTx(
  client: DbClient | DbPool, patientId: number, currency: Currency, afterAmountMinor: number | null,
): Promise<OpeningCorrectionPreview> {
  const { rows: [opening] } = await client.query<{ amount_minor: string; as_of_date: string }>(
    `SELECT amount_minor::text, as_of_date::text FROM patient_opening_balances WHERE patient_id = $1 AND currency = $2`,
    [patientId, currency]);
  const { rows: receipts } = await client.query<{ id: number; kind: string; amount_minor: string; base_amount_minor: string; currency: string }>(
    `SELECT id, kind, amount_minor::text, base_amount_minor::text, currency FROM payments
      WHERE patient_id = $1 AND opening_currency = $2 ORDER BY id`, [patientId, currency]);
  let settledMinor = 0;
  for (const receipt of receipts) {
    const minor = settlePaymentMinor({ id: receipt.id, amountMinor: toMinor(receipt.amount_minor),
      baseAmountMinor: toMinor(receipt.base_amount_minor), currency: requireCurrency(receipt.currency, "سند رصيد سابق", receipt.id) }, currency);
    settledMinor += receipt.kind === "refund" ? -minor : minor;
  }
  if (!Number.isSafeInteger(settledMinor)) throw new Error("Invalid opening settlement");
  const current = opening ? toMinor(opening.amount_minor) : null;
  const after = afterAmountMinor ?? 0;
  let code: OpeningCorrectionRefusal | null = null;
  let message: string | null = null;
  if (afterAmountMinor === null && receipts.length > 0) {
    code = "receipts_reference_opening";
    message = `على هذا الرصيد ${receipts.length} سند قبض أو استرداد مثبت؛ لا يُحذف حتى لا تبقى سندات بلا مصدر. صحّح المبلغ بدلًا من الحذف.`;
  } else if (after < settledMinor) {
    code = "below_settled";
    message = `المبلغ المصحّح أقل من المحصّل المثبت على هذا الرصيد (${formatMoney(settledMinor, currency)})؛ لا يُنشأ رصيدٌ دائن بالتعديل. راجع السندات أو سجّل استردادًا صريحًا.`;
  }
  return {
    patientId, currency, currentAmountMinor: current, currentAsOfDate: opening?.as_of_date ?? null,
    settledMinor, receiptCount: receipts.length, afterAmountMinor,
    currentRemainingMinor: Math.max(0, (current ?? 0) - settledMinor), afterRemainingMinor: Math.max(0, after - settledMinor),
    allowed: code === null, code, message,
  };
}

/** Dry run: the same rule the correction applies, from one read-only snapshot. Nothing is written. */
export async function previewOpeningCorrection(
  patientId: number, currency: Currency, afterAmountMinor: number | null,
): Promise<OpeningCorrectionPreview> {
  await ensureSchema();
  // The shared snapshot helper keeps the original error and discards a client whose ROLLBACK failed.
  return withFinancialReadSnapshot(getPool(), (runner) =>
    openingCorrectionPreviewInTx(runner, patientId, currency, afterAmountMinor), usesSharedLocalDatabaseConnection());
}

async function assertOpeningCorrectionAllowedInTx(
  client: DbClient, patientId: number, currency: Currency, afterAmountMinor: number | null,
): Promise<void> {
  // The writer's own locks, taken first: a receipt against this balance waits behind them.
  await lockedOpeningBalance(client, patientId, currency);
  const preview = await openingCorrectionPreviewInTx(client, patientId, currency, afterAmountMinor);
  if (!preview.allowed) throw new OpeningCorrectionRefused(preview.code!, preview.message!);
}

export async function setPatientOpeningBalance(input: SetOpeningBalanceInput): Promise<OpeningBalance | null> {
  await ensureSchema();
  const currency = input.currency ?? CLINIC_BASE_CURRENCY;
  const saved = await withTransaction(getPool(), async (client): Promise<number | null> => {
    if (!input.addOnly) await assertOpeningCorrectionAllowedInTx(client, input.patientId, currency, input.amountMinor);
    return (await setPatientOpeningBalanceInTx(client, input))?.patientId ?? null;
  });
  return saved === null ? null : getPatientOpeningBalance(saved, currency);
}

/** (INV-LEGACY) قلب المسح داخل معاملةٍ قائمة — يعيد سطر السجلّ، أو null إن لم يكن رصيد. */
export async function clearPatientOpeningBalanceInTx(
  client: DbClient,
  patientId: number,
  actor: string,
  reason: string | null,
  currency: Currency,
  expectedBefore?: OpeningBalanceExpectation | null,
): Promise<number | null> {
  const before = await lockedOpeningBalance(client, patientId, currency);
  assertOpeningBalanceExpectation(before, expectedBefore);
  if (!before) return null;
  await client.query(`DELETE FROM patient_opening_balances WHERE patient_id = $1 AND currency = $2`, [patientId, currency]);
  const { rows: [history] } = await client.query<{ id: number }>(
    `INSERT INTO patient_opening_balance_history
       (patient_id, action, before_amount_minor, before_as_of_date, reason, actor, currency)
     VALUES ($1, 'clear', $2, $3::date, $4, $5, $6)
     RETURNING id`,
    [patientId, before.amountMinor, before.asOfDate, reason, actor, currency],
  );
  return history.id;
}

export async function clearPatientOpeningBalance(
  patientId: number,
  actor = "system",
  reason: string | null = null,
  currency: Currency = CLINIC_BASE_CURRENCY,
  expectedBefore?: OpeningBalanceExpectation | null,
): Promise<boolean> {
  await ensureSchema();
  return withTransaction(getPool(), async (client): Promise<boolean> => {
    await assertOpeningCorrectionAllowedInTx(client, patientId, currency, null);
    return (await clearPatientOpeningBalanceInTx(client, patientId, actor, reason, currency, expectedBefore)) !== null;
  });
}

export async function listOpeningBalanceHistory(patientId: number): Promise<OpeningBalanceHistoryEntry[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; action: "set" | "clear"; currency: string; before_amount_minor: string | null; before_as_of_date: string | null;
    after_amount_minor: string | null; after_as_of_date: string | null; note: string | null; reason: string | null;
    actor: string; created_at: Date;
  }>(
    `SELECT id, action, currency, before_amount_minor::text, before_as_of_date::text, after_amount_minor::text,
            after_as_of_date::text, note, reason, actor, created_at
       FROM patient_opening_balance_history WHERE patient_id = $1 ORDER BY id DESC`,
    [patientId],
  );
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    currency: requireCurrency(row.currency, "سجل رصيد افتتاحي", row.id),
    beforeAmountMinor: row.before_amount_minor === null ? null : toMinor(row.before_amount_minor),
    beforeAsOfDate: row.before_as_of_date,
    afterAmountMinor: row.after_amount_minor === null ? null : toMinor(row.after_amount_minor),
    afterAsOfDate: row.after_as_of_date,
    note: row.note,
    reason: row.reason,
    actor: row.actor,
    createdAt: row.created_at.toISOString(),
  }));
}

