import { CURRENCIES, CLINIC_BASE_CURRENCY, formatMoney, isCurrency, parseAmount, requireCurrency, toBaseAmount, type Currency } from "../money";
import { partyStatementTotals, type PartyCurrencyTotals } from "../party-statement";
import { toMinor, dateText, type DbClient, ensureSchema, getPool, type DbPool, partyBucketEntriesSql, type Expense, listPartyExpenses, insertAuditRow, getSettingsInTransaction } from "../db";
import { payableSettledTotalSql, payableAmountSql, payableBaseAmountSql, partyAdvancesBaseSql } from "./payable-sql";

// ─── الالتزامات وحسابات الجهات ───────────────────────────────────────────────

export interface Payable {
  id: number;
  partyId: number;
  partyName: string;
  category: string;
  description: string;
  amountMinor: number;
  currency: Currency;
  exchangeRate: number;
  baseAmountMinor: number;
  labOrderId: number | null;
  dueDate: string | null;
  createdAt: string;
  /** (P0-2) ما سُدّد منه بعملته — مجموع لقطات التسوية المحفوظة في السندات (بعد الإبطالات). */
  settledMinor: number;
  /** (P0-2) المتبقي عليه بعملته — لا يتحرّك بتغيّر سعر الصرف لاحقًا. */
  remainingMinor: number;
  /** (FIA-1) تشغيليٌّ (فاتورة مورد/عمل مختبر) أم رصيدٌ افتتاحي سابق لبدء النظام. */
  sourceType: "operational" | "opening";
  /** (FIA-1) المبلغ كما أُدخل أول مرة — قبل التصحيحات (amountMinor هو الفعلي بعدها). */
  originalAmountMinor: number;
  /** (FIA-1) للرصيد الافتتاحي: «حتى تاريخ» ومرجعه وسبب إدخاله. */
  asOfDate: string | null;
  reference: string | null;
  openingReason: string | null;
}

interface PayableRow {
  id: number; party_id: number; party_name: string; category: string; description: string;
  amount_minor: string; currency: string; exchange_rate: string; base_amount_minor: string;
  lab_order_id: number | null; due_date: Date | null; created_at: Date; settled_minor: string;
  effective_minor: string; source_type: string; as_of_date: Date | null; reference: string | null;
  opening_reason: string | null;
}

const toPayable = (row: PayableRow): Payable => ({
  id: row.id,
  partyId: row.party_id,
  partyName: row.party_name,
  category: row.category,
  description: row.description,
  amountMinor: toMinor(row.effective_minor),
  currency: row.currency as Currency,
  exchangeRate: Number(row.exchange_rate),
  baseAmountMinor: toMinor(row.base_amount_minor),
  labOrderId: row.lab_order_id,
  dueDate: row.due_date ? dateText(row.due_date) : null,
  createdAt: row.created_at.toISOString(),
  settledMinor: toMinor(row.settled_minor),
  remainingMinor: toMinor(row.effective_minor) - toMinor(row.settled_minor),
  sourceType: row.source_type === "opening" ? "opening" : "operational",
  originalAmountMinor: toMinor(row.amount_minor),
  asOfDate: row.as_of_date ? dateText(row.as_of_date) : null,
  reference: row.reference,
  openingReason: row.opening_reason,
});

const PAYABLE_SELECT = `
  SELECT b.id, b.party_id, t.name AS party_name, b.category, b.description, b.amount_minor,
         b.currency, b.exchange_rate, b.base_amount_minor, b.lab_order_id, b.due_date, b.created_at,
         ${payableSettledTotalSql("b")}::text AS settled_minor,
         ${payableAmountSql("b")}::text AS effective_minor,
         b.source_type, b.as_of_date, b.reference, b.opening_reason
    FROM payables b JOIN parties t ON t.id = b.party_id`;

export async function createPayableInTransaction(
  client: DbClient,
  input: {
    partyId: number;
    category: string;
    description: string;
    amountMinor: number;
    currency: Currency;
    baseCurrency: Currency;
    exchangeRate: number;
    labOrderId: number | null;
    dueDate: string | null;
    createdBy: string;
  },
): Promise<Payable | null> {
  const baseAmount = toBaseAmount(
    input.amountMinor, input.currency, input.baseCurrency, input.exchangeRate,
  );
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO payables (party_id, category, description, amount_minor, currency,
                           exchange_rate, base_amount_minor, base_currency, lab_order_id, due_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::int, $10::date, $11)
     ON CONFLICT (lab_order_id) WHERE lab_order_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.partyId, input.category, input.description, input.amountMinor, input.currency,
      input.exchangeRate, baseAmount, input.baseCurrency, input.labOrderId, input.dueDate, input.createdBy,
    ],
  );
  if (!rows[0]) return null;
  const { rows: full } = await client.query<PayableRow>(`${PAYABLE_SELECT} WHERE b.id = $1`, [rows[0].id]);
  return full[0] ? toPayable(full[0]) : null;
}

export async function createPayable(input: {
  partyId: number;
  category: string;
  description: string;
  amountMinor: number;
  currency: Currency;
  baseCurrency: Currency;
  exchangeRate: number;
  labOrderId: number | null;
  dueDate: string | null;
  createdBy: string;
}): Promise<Payable | null> {
  await ensureSchema();
  const baseAmount = toBaseAmount(
    input.amountMinor, input.currency, input.baseCurrency, input.exchangeRate,
  );
  const { rows } = await getPool().query<{ id: number }>(
    `INSERT INTO payables (party_id, category, description, amount_minor, currency,
                           exchange_rate, base_amount_minor, base_currency, lab_order_id, due_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::int, $10::date, $11)
     ON CONFLICT (lab_order_id) WHERE lab_order_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.partyId, input.category, input.description, input.amountMinor, input.currency,
      input.exchangeRate, baseAmount, input.baseCurrency, input.labOrderId, input.dueDate, input.createdBy,
    ],
  );
  if (!rows[0]) return null;
  const { rows: full } = await getPool().query<PayableRow>(`${PAYABLE_SELECT} WHERE b.id = $1`, [rows[0].id]);
  return full[0] ? toPayable(full[0]) : null;
}

export interface PartyBalance {
  partyId: number;
  partyName: string;
  kind: string;
  owedMinor: number;
  paidMinor: number;
  dueMinor: number;
}

/**
 * ما على العيادة لكل جهة.
 *
 * الوجه الآخر لمديونية المرضى: أن تعرف كم عليك كما تعرف كم لك. عيادة تعرف مديونية
 * مرضاها ولا تعرف ما عليها للمختبرات تحسب نفسها رابحة وهي مدينة.
 *
 * والمقارنة بالعملة الأساسية: الالتزام قد يكون بالدولار والسداد بالريال، وكلاهما
 * محفوظ بسعر يومه — فالطرح بالمكافئ الأساسي هو الوحيد الذي يعطي رقمًا صحيحًا.
 */
export async function partyBalances(): Promise<PartyBalance[]> {
  await ensureSchema();
  // الأطباء مستثنون: مستحقهم لا يأتي من التزامات مسجّلة بل يُحسب من نسبتهم على
  // المحصّل، وهو حسابٌ بمدى تاريخي مكانه تقرير العمولات. إدراجهم هنا كان يُظهر
  // «دُفع زيادة» لطبيب مستحقُّه محسوب في مكان آخر — رقمٌ صحيح حسابيًا وكاذب معنى.
  const { rows } = await getPool().query<{
    id: number; name: string; kind: string; owed: string; paid: string;
  }>(
    `SELECT t.id, t.name, t.kind,
            (COALESCE((SELECT SUM(${payableBaseAmountSql("b")}) FROM payables b WHERE b.party_id = t.id), 0)
              - ${partyAdvancesBaseSql("t.id")}) AS owed,
            COALESCE((SELECT SUM(base_amount_minor) FROM expenses WHERE party_id = t.id), 0) AS paid
       FROM parties t
      WHERE t.kind <> 'doctor'
      ORDER BY t.kind, t.name`,
  );
  return rows.map((row) => ({
    partyId: row.id,
    partyName: row.name,
    kind: row.kind,
    owedMinor: toMinor(row.owed),
    paidMinor: toMinor(row.paid),
    dueMinor: toMinor(row.owed) - toMinor(row.paid),
  }));
}

/**
 * (FIA-1) ما على العيادة للمعامل والموردين لكل عملة — مجموع أرصدة الجهات القانونية (partyBuckets:
 * التزامات فعلية − المسدَّد بلقطاته − المدفوع بلا ربط − الأرصدة المقدَّمة السابقة) بعملة كل التزام.
 * الرقم نفسه الذي يظهر في كشوف الجهات — لا مكافئ ولا مزج بين العملات.
 */
export async function payablesByCurrency(): Promise<{ currency: Currency; dueMinor: number }[]> {
  const totals = new Map<Currency, number>();
  for (const row of await partyDueByCurrency()) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.dueMinor);
  }
  return CURRENCIES.filter((currency) => (totals.get(currency) ?? 0) !== 0)
    .map((currency) => ({ currency, dueMinor: totals.get(currency) ?? 0 }));
}

/**
 * (TD-REG-028) مستحق كل مختبر ومورّد **لكل عملة** — صفٌّ لكل (جهة، عملة) من الأرصدة القانونية
 * نفسها (partyBuckets). يخدم تفصيل الجهات في غرفة القيادة بدل رقمٍ أساسيٍّ يصافي مكافئاتٍ بأسعار
 * أيامٍ مختلفة (F-08).
 */
export async function partyDueByCurrency(): Promise<{ partyId: number; name: string; kind: string; currency: Currency; dueMinor: number }[]> {
  await ensureSchema();
  return loadPartyDueByCurrency(getPool());
}

/** One current native-balance read, including inactive parties. The injected
 * query runner lets PostgreSQL fixtures verify this exact projection without
 * initializing or writing application tables. */
export async function loadPartyDueByCurrency(runner: Pick<DbPool, "query">): Promise<{
  partyId: number; name: string; kind: string; currency: Currency; dueMinor: number;
}[]> {
  return (await loadPartyNativeBalanceSnapshot(runner)).balancesByCurrency;
}

export interface PartyNativeBalanceSnapshot {
  partyIdentities: { id: number; name: string; kind: string }[];
  balancesByCurrency: { partyId: number; name: string; kind: string; currency: Currency; dueMinor: number }[];
}

export async function partyNativeBalanceSnapshot(): Promise<PartyNativeBalanceSnapshot> {
  await ensureSchema();
  return loadPartyNativeBalanceSnapshot(getPool());
}

/** Complete identity coverage and balances share one database snapshot. A
 * catalogue loaded separately may only interpret an absent bucket as zero
 * after matching this complete identity set, including no-activity parties. */
export async function loadPartyNativeBalanceSnapshot(runner: Pick<DbPool, "query">): Promise<PartyNativeBalanceSnapshot> {
  const { rows } = await runner.query<{
    id: number; name: string; kind: string; balance_party_id: number | null; currency: string | null; net: string | null;
  }>(
    `WITH party_scope AS (SELECT id, name, kind FROM parties WHERE kind IN ('lab', 'supplier')),
          balances AS (SELECT party_id, currency, SUM(net)::text AS net
                        FROM (${partyBucketEntriesSql()}) x GROUP BY party_id, currency)
     SELECT p.id, p.name, p.kind, b.party_id AS balance_party_id, b.currency, b.net
       FROM party_scope p LEFT JOIN balances b ON b.party_id = p.id
      ORDER BY p.kind, p.name, p.id, CASE b.currency WHEN 'YER' THEN 0 WHEN 'SAR' THEN 1 WHEN 'USD' THEN 2 ELSE 3 END`);
  const identities = new Map<number, PartyNativeBalanceSnapshot["partyIdentities"][number]>();
  const balancesByCurrency: PartyNativeBalanceSnapshot["balancesByCurrency"] = [];
  for (const row of rows) {
    identities.set(row.id, { id: row.id, name: row.name, kind: row.kind });
    // No-activity identity, distinguished from an invalid real currency bucket.
    if (row.balance_party_id === null) continue;
    // Validate even zero-net buckets before omitting them, as partyBuckets did.
    const currency = requireCurrency(row.currency, "رصيد جهة", `#${row.id}`);
    const dueMinor = toMinor(row.net);
    if (dueMinor !== 0) balancesByCurrency.push({ partyId: row.id, name: row.name, kind: row.kind, currency, dueMinor });
  }
  return { partyIdentities: [...identities.values()], balancesByCurrency };
}

/**
 * كشف حساب جهة: التزاماتها وما دُفع لها — كاملًا بلا سقف.
 *
 * كان الكشف يقصّ آخر ٢٠٠ سطر ثم تُجمع الإجماليات من المقصوص، فيُظهر لمورّدٍ
 * قديمٍ رصيدًا خاطئًا بصمت. الجهة الواحدة حجمها محدود، والكشف ورقةٌ تُسلَّم
 * للمورّد: إمّا كاملٌ أو لا شيء. والإجماليات لكل عملةٍ من القائمة نفسها.
 */
export async function partyStatement(partyId: number): Promise<{
  payables: Payable[]; expenses: (Expense & { allocatedPaidMinor: number; payableExists: boolean })[]; advances: PartyOpeningAdvance[]; totals: PartyCurrencyTotals[];
}> {
  await ensureSchema();
  const [{ rows }, expenses, advances] = await Promise.all([
    getPool().query<PayableRow>(
      `${PAYABLE_SELECT} WHERE b.party_id = $1 ORDER BY b.created_at DESC, b.id DESC`, [partyId],
    ),
    listPartyExpenses(partyId),
    listPartyAdvances(partyId),
  ]);
  const payables = rows.map(toPayable);
  const activeAdvances = advances.filter((advance) => advance.voidedAt === null);
  return { payables, expenses, advances, totals: partyStatementTotals(payables, expenses, activeAdvances) };
}

// ─── (FIA-1) الأرصدة الافتتاحية للجهات: ديون المعامل والموردين السابقة لبدء النظام ─────

/**
 * الدَّين السابق على المركز لمختبرٍ أو مورّد — التزامٌ افتتاحي لا مصروفُ فترة.
 *
 * يُكتب في `payables` نفسها بعلامة `source_type = 'opening'`: فيُسدَّد بسند الصرف نفسه (لقطة
 * التسوية وحارس الزيادة والإبطال)، ويظهر في كشف الجهة وتقرير الذمم وأعمارها — ولا يدخل
 * المصروفات ولا المشتريات: قيده مدين «رأس المال والأرصدة الافتتاحية» دائن الذمم، وسداده مدين
 * الذمم دائن الصندوق. لا فاتورة وهمية ولا شراء وهمي ولا أمر مختبر وهمي.
 */
export interface PartyOpeningPayableInput {
  partyId: number;
  currency: Currency;
  amountMinor: number;
  exchangeRate: number;
  asOfDate: string;
  dueDate: string | null;
  reference: string | null;
  note: string | null;
  reason: string;
  actor: string;
  actorRole: string | null;
}

export interface PartyOpeningAdvance {
  id: number;
  partyId: number;
  partyName: string;
  partyKind: string;
  currency: Currency;
  amountMinor: number;
  asOfDate: string;
  reference: string | null;
  note: string | null;
  reason: string;
  createdBy: string;
  createdAt: string;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
}

export interface PayableAdjustment {
  id: number;
  payableId: number;
  deltaMinor: number;
  reason: string;
  createdBy: string;
  createdAt: string;
}

type PartyOpeningResult<T> = { ok: true; value: T } | { ok: false; message: string; status: number };

const OPENING_PARTY_KINDS = new Set(["lab", "supplier"]);

async function lockOpeningParty(client: DbClient, partyId: number) {
  const { rows } = await client.query<{ id: number; name: string; kind: string }>(
    `SELECT id, name, kind FROM parties WHERE id = $1 FOR UPDATE`, [partyId],
  );
  return rows[0] ?? null;
}

export async function createPartyOpeningPayable(input: PartyOpeningPayableInput): Promise<PartyOpeningResult<Payable>> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const party = await lockOpeningParty(client, input.partyId);
    if (!party || !OPENING_PARTY_KINDS.has(party.kind)) {
      await client.query("ROLLBACK");
      return { ok: false, message: "اختر مختبرًا أو مورّدًا مسجَّلًا.", status: 400 };
    }
    /* حارس الإدخال المكرر: الرصيد نفسه (الجهة والعملة والمبلغ والتاريخ والمرجع) لا يُدخل مرتين
       بنقرةٍ مزدوجة أو إعادة إرسال — تحت قفل الجهة فلا يتسابق طلبان. */
    const { rows: dup } = await client.query<{ id: number }>(
      `SELECT id FROM payables
        WHERE party_id = $1 AND source_type = 'opening' AND currency = $2 AND amount_minor = $3
          AND as_of_date = $4::date AND COALESCE(reference, '') = COALESCE($5::text, '')`,
      [input.partyId, input.currency, input.amountMinor, input.asOfDate, input.reference],
    );
    if (dup[0]) {
      await client.query("ROLLBACK");
      return { ok: false, message: "هذا الرصيد السابق مُدخلٌ من قبل لهذه الجهة (نفس المبلغ والعملة والتاريخ والمرجع).", status: 409 };
    }
    const baseAmount = toBaseAmount(input.amountMinor, input.currency, CLINIC_BASE_CURRENCY, input.exchangeRate);
    const description = `رصيد سابق حتى ${input.asOfDate}${input.reference ? ` — ${input.reference}` : ""}${input.note ? ` — ${input.note}` : ""}`.slice(0, 300);
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO payables (party_id, category, description, amount_minor, currency, exchange_rate,
                             base_amount_minor, base_currency, due_date, created_by,
                             source_type, as_of_date, reference, opening_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, 'opening', $11::date, $12::text, $13)
       RETURNING id`,
      [
        input.partyId, party.kind, description, input.amountMinor, input.currency, input.exchangeRate,
        baseAmount, CLINIC_BASE_CURRENCY, input.dueDate, input.actor,
        input.asOfDate, input.reference, input.reason,
      ],
    );
    await insertAuditRow(client, {
      action: "party_opening.create", entity: "payable", entityId: rows[0].id, entityLabel: party.name,
      details: {
        الجهة: party.name, النوع: party.kind === "lab" ? "مختبر" : "مورد",
        المبلغ: formatMoney(input.amountMinor, input.currency), العملة: input.currency,
        حتى_تاريخ: input.asOfDate, الاستحقاق: input.dueDate ?? "غير معروف",
        المرجع: input.reference ?? "—", السبب: input.reason,
      },
      actor: input.actor, actorRole: input.actorRole,
    });
    await client.query("COMMIT");
    const { rows: full } = await getPool().query<PayableRow>(`${PAYABLE_SELECT} WHERE b.id = $1`, [rows[0].id]);
    return { ok: true, value: toPayable(full[0]) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * تصحيح رصيدٍ افتتاحي لجهة — إلحاقيٌّ لا صامت: فرقٌ موقَّع بسببه وفاعله ووقته، والأصل كما أُدخل.
 * لا يُصحَّح إلى أقل مما سُدّد منه فعلًا (المال الخارج لا يُمحى بتصحيح).
 */
export async function adjustPartyOpeningPayable(input: {
  payableId: number;
  reason: string;
  actor: string;
  actorRole: string | null;
} & (
  | { newAmountMinor: number; amount?: never; expectedCurrency?: never }
  | { amount: string; expectedCurrency?: Currency; newAmountMinor?: never }
)): Promise<PartyOpeningResult<Payable>> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{
      id: number; party_id: number; party_name: string; source_type: string; currency: string;
      effective: string; settled: string; as_of_date: Date;
    }>(
      `SELECT b.id, b.party_id, t.name AS party_name, b.source_type, b.currency, b.as_of_date,
              ${payableAmountSql("b")}::text AS effective, ${payableSettledTotalSql("b")}::text AS settled
         FROM payables b JOIN parties t ON t.id = b.party_id
        WHERE b.id = $1 FOR UPDATE OF b`,
      [input.payableId],
    );
    const row = rows[0];
    if (!row || row.source_type !== "opening") {
      await client.query("ROLLBACK");
      return { ok: false, message: "الرصيد الافتتاحي غير موجود.", status: 404 };
    }
    // This operation changes the journal at the source opening date, not today.
    // Read settings on this transaction: a process cache may predate period close.
    const lockedBefore = (await getSettingsInTransaction(client))["finance.locked_before"]?.trim();
    if (lockedBefore && dateText(row.as_of_date) < lockedBefore) {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, message: "الفترة مقفلة. لا يمكن تعديل رصيد افتتاحي في فترة مقفلة." };
    }
    const currency = requireCurrency(row.currency, "رصيد افتتاحي", `#${row.id}`);
    // Raw HTTP amounts are major units in the locked source currency. A body
    // currency is only an expected identity, never authority for scaling money.
    const rawAmount = "amount" in input;
    if ((rawAmount && "newAmountMinor" in input) || (!rawAmount && "expectedCurrency" in input)
      || (rawAmount && input.expectedCurrency !== undefined && !isCurrency(input.expectedCurrency))) {
      await client.query("ROLLBACK");
      return { ok: false, status: 400, message: "اكتب القيمة الصحيحة للرصيد وعملته." };
    }
    if (rawAmount && input.expectedCurrency !== undefined && input.expectedCurrency !== currency) {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, message: "عملة الطلب لا تطابق عملة الرصيد الافتتاحي. أعد تحميل الرصيد وراجع التصحيح." };
    }
    const newAmountMinor = rawAmount
      ? (typeof input.amount === "string" ? parseAmount(input.amount, currency) : null)
      : input.newAmountMinor;
    if (typeof newAmountMinor !== "number" || !Number.isSafeInteger(newAmountMinor) || newAmountMinor < 0) {
      await client.query("ROLLBACK");
      return { ok: false, status: 400, message: "اكتب القيمة الصحيحة للرصيد." };
    }
    const effective = toMinor(row.effective);
    const settled = toMinor(row.settled);
    if (newAmountMinor < settled) {
      await client.query("ROLLBACK");
      return {
        ok: false, status: 400,
        message: `لا يُصحَّح الرصيد إلى أقل مما سُدّد منه فعلًا (${formatMoney(settled, currency)}).`,
      };
    }
    const delta = newAmountMinor - effective;
    if (delta === 0) {
      await client.query("ROLLBACK");
      return { ok: false, message: "القيمة الجديدة هي نفسها الحالية — لا تصحيح.", status: 400 };
    }
    await client.query(
      `INSERT INTO payable_adjustments (payable_id, delta_minor, reason, created_by) VALUES ($1, $2, $3, $4)`,
      [row.id, delta, input.reason, input.actor],
    );
    await insertAuditRow(client, {
      action: "party_opening.adjust", entity: "payable", entityId: row.id, entityLabel: row.party_name,
      details: {
        الجهة: row.party_name, العملة: currency,
        من: formatMoney(effective, currency), إلى: formatMoney(newAmountMinor, currency),
        الفرق: formatMoney(delta, currency), المسدد: formatMoney(settled, currency), السبب: input.reason,
      },
      actor: input.actor, actorRole: input.actorRole,
    });
    await client.query("COMMIT");
    const { rows: full } = await getPool().query<PayableRow>(`${PAYABLE_SELECT} WHERE b.id = $1`, [row.id]);
    return { ok: true, value: toPayable(full[0]) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

interface AdvanceRow {
  id: number; party_id: number; party_name: string; party_kind: string; currency: string;
  amount_minor: string; as_of_date: Date; reference: string | null; note: string | null; reason: string;
  created_by: string; created_at: Date; voided_at: Date | null; voided_by: string | null; void_reason: string | null;
}

const ADVANCE_SELECT = `
  SELECT o.id, o.party_id, t.name AS party_name, t.kind AS party_kind, o.currency, o.amount_minor,
         o.as_of_date, o.reference, o.note, o.reason, o.created_by, o.created_at,
         o.voided_at, o.voided_by, o.void_reason
    FROM party_opening_advances o JOIN parties t ON t.id = o.party_id`;

const toAdvance = (row: AdvanceRow): PartyOpeningAdvance => ({
  id: row.id,
  partyId: row.party_id,
  partyName: row.party_name,
  partyKind: row.party_kind,
  currency: requireCurrency(row.currency, "رصيد مقدَّم", `#${row.id}`),
  amountMinor: toMinor(row.amount_minor),
  asOfDate: dateText(row.as_of_date),
  reference: row.reference,
  note: row.note,
  reason: row.reason,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
  voidedBy: row.voided_by,
  voidReason: row.void_reason,
});

/**
 * رصيدٌ مقدَّم سابق **لنا** عند الجهة (دفعناه قبل بدء النظام ولم يُستهلك) — ليس التزامًا
 * بإشارة سالبة: جدوله المستقل بمبلغٍ موجب ومعنًى صريح، ويُنقص ما علينا لها بعملته.
 */
export async function createPartyOpeningAdvance(input: {
  partyId: number;
  currency: Currency;
  amountMinor: number;
  exchangeRate: number;
  asOfDate: string;
  reference: string | null;
  note: string | null;
  reason: string;
  actor: string;
  actorRole: string | null;
}): Promise<PartyOpeningResult<PartyOpeningAdvance>> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const party = await lockOpeningParty(client, input.partyId);
    if (!party || !OPENING_PARTY_KINDS.has(party.kind)) {
      await client.query("ROLLBACK");
      return { ok: false, message: "اختر مختبرًا أو مورّدًا مسجَّلًا.", status: 400 };
    }
    const { rows: dup } = await client.query<{ id: number }>(
      `SELECT id FROM party_opening_advances
        WHERE party_id = $1 AND voided_at IS NULL AND currency = $2 AND amount_minor = $3
          AND as_of_date = $4::date AND COALESCE(reference, '') = COALESCE($5::text, '')`,
      [input.partyId, input.currency, input.amountMinor, input.asOfDate, input.reference],
    );
    if (dup[0]) {
      await client.query("ROLLBACK");
      return { ok: false, message: "هذا الرصيد المقدَّم مُدخلٌ من قبل لهذه الجهة.", status: 409 };
    }
    const baseAmount = toBaseAmount(input.amountMinor, input.currency, CLINIC_BASE_CURRENCY, input.exchangeRate);
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO party_opening_advances (party_id, currency, amount_minor, exchange_rate, base_amount_minor,
                                           as_of_date, reference, note, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::text, $8::text, $9, $10) RETURNING id`,
      [input.partyId, input.currency, input.amountMinor, input.exchangeRate, baseAmount,
        input.asOfDate, input.reference, input.note, input.reason, input.actor],
    );
    await insertAuditRow(client, {
      action: "party_advance.create", entity: "party_opening_advance", entityId: rows[0].id, entityLabel: party.name,
      details: {
        الجهة: party.name, المبلغ: formatMoney(input.amountMinor, input.currency), العملة: input.currency,
        حتى_تاريخ: input.asOfDate, المرجع: input.reference ?? "—", السبب: input.reason,
      },
      actor: input.actor, actorRole: input.actorRole,
    });
    await client.query("COMMIT");
    const { rows: full } = await getPool().query<AdvanceRow>(`${ADVANCE_SELECT} WHERE o.id = $1`, [rows[0].id]);
    return { ok: true, value: toAdvance(full[0]) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** إلغاء رصيدٍ مقدَّم سابق أُدخل خطأً — بسببٍ وفاعلٍ ووقت، والسطر يبقى للتاريخ. */
export async function voidPartyOpeningAdvance(input: {
  id: number;
  reason: string;
  actor: string;
  actorRole: string | null;
}): Promise<PartyOpeningResult<PartyOpeningAdvance>> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<AdvanceRow>(`${ADVANCE_SELECT} WHERE o.id = $1 FOR UPDATE OF o`, [input.id]);
    const current = rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return { ok: false, message: "الرصيد المقدَّم غير موجود.", status: 404 };
    }
    if (current.voided_at) {
      await client.query("ROLLBACK");
      return { ok: false, message: "الرصيد المقدَّم ملغى من قبل.", status: 409 };
    }
    // Voiding removes the source-date journal, so protect that date as well.
    const lockedBefore = (await getSettingsInTransaction(client))["finance.locked_before"]?.trim();
    if (lockedBefore && dateText(current.as_of_date) < lockedBefore) {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, message: "الفترة مقفلة. لا يمكن إلغاء رصيد افتتاحي في فترة مقفلة." };
    }
    await client.query(
      `UPDATE party_opening_advances SET voided_at = NOW(), voided_by = $2, void_reason = $3 WHERE id = $1`,
      [input.id, input.actor, input.reason],
    );
    await insertAuditRow(client, {
      action: "party_advance.void", entity: "party_opening_advance", entityId: input.id, entityLabel: current.party_name,
      details: {
        الجهة: current.party_name,
        المبلغ: formatMoney(toMinor(current.amount_minor), current.currency as Currency), السبب: input.reason,
      },
      actor: input.actor, actorRole: input.actorRole,
    });
    await client.query("COMMIT");
    const { rows: full } = await getPool().query<AdvanceRow>(`${ADVANCE_SELECT} WHERE o.id = $1`, [input.id]);
    return { ok: true, value: toAdvance(full[0]) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** كل الأرصدة الافتتاحية للجهات: الديون السابقة (بمسدَّدها ومتبقيها) وتصحيحاتها، والأرصدة المقدَّمة. */
export async function listPartyOpenings(): Promise<{
  payables: Payable[];
  adjustments: PayableAdjustment[];
  advances: PartyOpeningAdvance[];
}> {
  await ensureSchema();
  const pool = getPool();
  const [payables, adjustments, advances] = await Promise.all([
    pool.query<PayableRow>(`${PAYABLE_SELECT} WHERE b.source_type = 'opening' ORDER BY t.name, b.currency, b.id`),
    pool.query<{ id: number; payable_id: number; delta_minor: string; reason: string; created_by: string; created_at: Date }>(
      `SELECT a.id, a.payable_id, a.delta_minor, a.reason, a.created_by, a.created_at
         FROM payable_adjustments a ORDER BY a.id`,
    ),
    pool.query<AdvanceRow>(`${ADVANCE_SELECT} ORDER BY t.name, o.currency, o.id`),
  ]);
  return {
    payables: payables.rows.map(toPayable),
    adjustments: adjustments.rows.map((row) => ({
      id: row.id, payableId: row.payable_id, deltaMinor: toMinor(row.delta_minor), reason: row.reason,
      createdBy: row.created_by, createdAt: row.created_at.toISOString(),
    })),
    advances: advances.rows.map(toAdvance),
  };
}

/** الأرصدة المقدَّمة السابقة لجهةٍ واحدة — لكشف حسابها. */
export async function listPartyAdvances(partyId: number): Promise<PartyOpeningAdvance[]> {
  await ensureSchema();
  const { rows } = await getPool().query<AdvanceRow>(`${ADVANCE_SELECT} WHERE o.party_id = $1 ORDER BY o.id`, [partyId]);
  return rows.map(toAdvance);
}

