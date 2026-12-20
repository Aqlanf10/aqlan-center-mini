import { insertAuditRow, type DbClient } from "./db";
import { CLINIC_BASE_CURRENCY, isCurrency, requireCurrency, settlePaymentMinor, type Currency } from "./money";

export class InvoiceAdvanceAllocationError extends Error {
  constructor(message = "تخصيص الدفعة المقدمة يحتاج مراجعة مالية؛ لم تُعدَّل السندات.") {
    super(message);
  }
}

const safeMinor = (value: string | number): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InvoiceAdvanceAllocationError("قيمة المبلغ المخصّص خارج النطاق الآمن.");
  }
  return parsed;
};

export interface AdvanceLiveAllocationRef {
  readonly id: number;
  readonly invoiceId: number;
  readonly allocatedMinor: number;
}

export interface AdvanceEffectiveAllocationResult {
  netAvailableMinor: number;
  unallocatedMinor: number;
  effectiveByAllocationId: Map<number, number>;
  clawbackByAllocationId: Map<number, number>;
}

/**
 * Computes effective (post-refund) advance allocations for a single advance payment.
 * Refunds consume unallocated balance first; any excess is clawed back in LIFO order
 * (highest allocation id first) so earlier invoices remain settled as long as cash covers them.
 */
export function computeAdvanceEffectiveAllocations(input: {
  paymentId: number;
  currency: Currency;
  grossSettledMinor: number;
  refundedMinor: number;
  liveAllocations: readonly AdvanceLiveAllocationRef[];
}): AdvanceEffectiveAllocationResult {
  if (
    !Number.isSafeInteger(input.paymentId) || input.paymentId <= 0
    || !isCurrency(input.currency)
    || !Number.isSafeInteger(input.grossSettledMinor) || input.grossSettledMinor < 0
    || !Number.isSafeInteger(input.refundedMinor) || input.refundedMinor < 0
  ) {
    throw new InvoiceAdvanceAllocationError("بيانات احتساب تسوية المقدم غير صالحة.");
  }

  const ordered = [...input.liveAllocations].sort((a, b) => a.id - b.id);
  let totalLiveAllocatedMinor = 0;
  for (const row of ordered) {
    if (!Number.isSafeInteger(row.id) || row.id <= 0 || !Number.isSafeInteger(row.allocatedMinor) || row.allocatedMinor <= 0) {
      throw new InvoiceAdvanceAllocationError("سجل تخصيص المقدم غير صالح.");
    }
    totalLiveAllocatedMinor += row.allocatedMinor;
    if (!Number.isSafeInteger(totalLiveAllocatedMinor)) {
      throw new InvoiceAdvanceAllocationError("إجمالي تخصيص المقدم خارج النطاق الآمن.");
    }
  }

  const netAvailableMinor = Math.max(0, input.grossSettledMinor - input.refundedMinor);
  let remainingClawback = Math.max(0, totalLiveAllocatedMinor - netAvailableMinor);

  const effectiveByAllocationId = new Map<number, number>();
  const clawbackByAllocationId = new Map<number, number>();

  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const row = ordered[i];
    const clawback = Math.min(row.allocatedMinor, remainingClawback);
    remainingClawback -= clawback;
    clawbackByAllocationId.set(row.id, clawback);
    effectiveByAllocationId.set(row.id, row.allocatedMinor - clawback);
  }

  return {
    netAvailableMinor,
    unallocatedMinor: Math.max(0, netAvailableMinor - totalLiveAllocatedMinor),
    effectiveByAllocationId,
    clawbackByAllocationId,
  };
}

export interface AdvanceCandidateInput {
  readonly paymentId: number;
  readonly planId: number | null;
  readonly availableMinor: number;
}

export interface PlannedAdvanceAllocation {
  readonly paymentId: number;
  readonly allocatedMinor: number;
}

/**
 * Deterministic allocation planner:
 * 1) Plan-earmarked advances linked to one of the invoice's plans (FIFO by paymentId).
 * 2) For the clinic base currency (YER) only, general account advances with planId = null (FIFO by paymentId).
 * Never mixes currencies or borrows another plan's earmarked advance.
 */
export function planAdvanceAllocationsForInvoice(input: {
  invoiceNetMinor: number;
  currency: Currency;
  invoicePlanIds: readonly number[];
  candidates: readonly AdvanceCandidateInput[];
}): { allocations: PlannedAdvanceAllocation[]; totalAllocatedMinor: number } {
  if (!Number.isSafeInteger(input.invoiceNetMinor) || input.invoiceNetMinor < 0 || !isCurrency(input.currency)) {
    throw new InvoiceAdvanceAllocationError("مدخلات تخطيط تخصيص المقدم غير صالحة.");
  }
  if (input.invoiceNetMinor === 0) {
    return { allocations: [], totalAllocatedMinor: 0 };
  }

  const planSet = new Set(input.invoicePlanIds);
  const planScoped: AdvanceCandidateInput[] = [];
  const generalScoped: AdvanceCandidateInput[] = [];

  for (const candidate of input.candidates) {
    if (!Number.isSafeInteger(candidate.paymentId) || candidate.paymentId <= 0) continue;
    if (!Number.isSafeInteger(candidate.availableMinor) || candidate.availableMinor <= 0) continue;
    if (candidate.planId !== null) {
      if (planSet.has(candidate.planId)) planScoped.push(candidate);
    } else if (input.currency === CLINIC_BASE_CURRENCY) {
      generalScoped.push(candidate);
    }
  }

  planScoped.sort((a, b) => a.paymentId - b.paymentId);
  generalScoped.sort((a, b) => a.paymentId - b.paymentId);

  const ordered = [...planScoped, ...generalScoped];
  let remaining = input.invoiceNetMinor;
  let totalAllocatedMinor = 0;
  const allocations: PlannedAdvanceAllocation[] = [];

  for (const candidate of ordered) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, candidate.availableMinor);
    if (take <= 0) continue;
    allocations.push({ paymentId: candidate.paymentId, allocatedMinor: take });
    remaining -= take;
    totalAllocatedMinor += take;
  }

  return { allocations, totalAllocatedMinor };
}

export interface InvoiceAdvanceAllocationSnapshotRow {
  id: number;
  invoiceId: number;
  paymentId: number;
  currency: Currency;
  allocatedMinor: number;
  effectiveMinor: number;
  clawbackMinor: number;
  createdAt: string;
}

export interface InvoiceAdvanceRefundSnapshotRow {
  id: number;
  reversalOfId: number;
  currency: Currency;
  amountMinor: number;
  baseAmountMinor: number;
  settledMinor: number;
  createdAt: string;
}

export interface ReadInvoiceAdvanceAllocationsResult {
  allocations: InvoiceAdvanceAllocationSnapshotRow[];
  refunds: InvoiceAdvanceRefundSnapshotRow[];
  effectiveSettledMinor: number;
  paymentIds: number[];
}

const LIVE_ALLOCATIONS_BY_PAYMENTS_SQL = `
  WITH RECURSIVE live_allocs(alloc_id, cur_inv_id, payment_id, allocated_minor, depth) AS (
    SELECT a.id, a.invoice_id, a.payment_id, a.allocated_minor, 0
      FROM invoice_advance_allocations a
     WHERE a.patient_id = $1
       AND a.payment_id = ANY($2::int[])
    UNION ALL
    SELECT la.alloc_id, ic.corrected_invoice_id, la.payment_id, la.allocated_minor, la.depth + 1
      FROM live_allocs la
      JOIN invoice_corrections ic ON ic.original_invoice_id = la.cur_inv_id
     WHERE la.depth < 200
  )
  SELECT la.alloc_id::text AS id, la.cur_inv_id AS invoice_id, la.payment_id, la.allocated_minor::text
    FROM live_allocs la
    JOIN invoices terminal ON terminal.id = la.cur_inv_id
   WHERE terminal.status <> 'cancelled'
     AND NOT EXISTS (
       SELECT 1 FROM invoice_corrections next_edge
        WHERE next_edge.original_invoice_id = terminal.id
     )
   ORDER BY la.alloc_id
`;

/**
 * Reads advance allocations attached to any invoice in `lineageInvoiceIds` along with
 * any refunds against those advances, computing globally consistent LIFO clawbacks.
 */
export async function readInvoiceAdvanceAllocations(
  client: DbClient,
  target: { patientId: number; currency: Currency; lineageInvoiceIds: readonly number[] },
): Promise<ReadInvoiceAdvanceAllocationsResult> {
  if (target.lineageInvoiceIds.length === 0) {
    return { allocations: [], refunds: [], effectiveSettledMinor: 0, paymentIds: [] };
  }

  const { rows } = await client.query<{
    id: string;
    patient_id: number;
    invoice_id: number;
    payment_id: number;
    currency: string;
    allocated_minor: string;
    created_at: string;
  }>(
    `SELECT id::text, patient_id, invoice_id, payment_id, currency, allocated_minor::text,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
       FROM invoice_advance_allocations
      WHERE invoice_id = ANY($1::int[])
      ORDER BY id`,
    [[...target.lineageInvoiceIds]],
  );

  if (rows.length === 0) {
    return { allocations: [], refunds: [], effectiveSettledMinor: 0, paymentIds: [] };
  }

  for (const row of rows) {
    if (row.patient_id !== target.patientId || row.currency !== target.currency) {
      throw new InvoiceAdvanceAllocationError("ربط تخصيص المقدم لا يطابق المريض أو العملة.");
    }
  }

  const paymentIds = [...new Set(rows.map((row) => row.payment_id))].sort((a, b) => a - b);

  const { rows: payRows } = await client.query<{
    id: number;
    patient_id: number;
    kind: string;
    reversal_of_id: number | null;
    invoice_id: number | null;
    opening_currency: string | null;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
  }>(
    `SELECT id, patient_id, kind, reversal_of_id, invoice_id, opening_currency,
            currency, amount_minor::text, base_amount_minor::text
       FROM payments
      WHERE id = ANY($1::int[])
      ORDER BY id`,
    [paymentIds],
  );

  if (payRows.length !== paymentIds.length) {
    throw new InvoiceAdvanceAllocationError("سند المقدم المرتبط غير موجود.");
  }

  const payById = new Map<number, (typeof payRows)[number]>();
  for (const pay of payRows) {
    if (
      pay.patient_id !== target.patientId
      || pay.kind !== "payment"
      || pay.reversal_of_id !== null
      || pay.invoice_id !== null
      || pay.opening_currency !== null
    ) {
      throw new InvoiceAdvanceAllocationError("سند المقدم المرتبط غير صالح.");
    }
    payById.set(pay.id, pay);
  }

  const { rows: refundRows } = await client.query<{
    id: number;
    patient_id: number;
    reversal_of_id: number;
    kind: string;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
    created_at: string;
  }>(
    `SELECT id, patient_id, reversal_of_id, kind, currency, amount_minor::text, base_amount_minor::text,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
       FROM payments
      WHERE reversal_of_id = ANY($1::int[])
        AND patient_id = $2
        AND kind = 'refund'
      ORDER BY id`,
    [paymentIds, target.patientId],
  );

  const refundTotalByPayment = new Map<number, number>();
  const refunds: InvoiceAdvanceRefundSnapshotRow[] = [];
  for (const refund of refundRows) {
    const currency = requireCurrency(refund.currency, "رد سند مقدم", refund.id);
    const amountMinor = safeMinor(refund.amount_minor);
    const baseAmountMinor = safeMinor(refund.base_amount_minor);
    const settledMinor = settlePaymentMinor(
      { id: refund.id, currency, amountMinor, baseAmountMinor },
      target.currency,
    );
    refundTotalByPayment.set(
      refund.reversal_of_id,
      safeMinor((refundTotalByPayment.get(refund.reversal_of_id) ?? 0) + settledMinor),
    );
    refunds.push({
      id: refund.id,
      reversalOfId: refund.reversal_of_id,
      currency,
      amountMinor,
      baseAmountMinor,
      settledMinor,
      createdAt: refund.created_at,
    });
  }

  const { rows: liveRows } = await client.query<{
    id: string;
    invoice_id: number;
    payment_id: number;
    allocated_minor: string;
  }>(LIVE_ALLOCATIONS_BY_PAYMENTS_SQL, [target.patientId, paymentIds]);

  const liveByPayment = new Map<number, AdvanceLiveAllocationRef[]>();
  const liveAllocIds = new Set<number>();
  for (const live of liveRows) {
    const id = safeMinor(live.id);
    const allocatedMinor = safeMinor(live.allocated_minor);
    liveAllocIds.add(id);
    const bucket = liveByPayment.get(live.payment_id) ?? [];
    bucket.push({ id, invoiceId: live.invoice_id, allocatedMinor });
    liveByPayment.set(live.payment_id, bucket);
  }

  const effectiveByAllocId = new Map<number, number>();
  const clawbackByAllocId = new Map<number, number>();
  for (const paymentId of paymentIds) {
    const pay = payById.get(paymentId)!;
    const payCurrency = requireCurrency(pay.currency, "سند مقدم", pay.id);
    const grossSettledMinor = settlePaymentMinor(
      {
        id: pay.id,
        currency: payCurrency,
        amountMinor: safeMinor(pay.amount_minor),
        baseAmountMinor: safeMinor(pay.base_amount_minor),
      },
      target.currency,
    );
    const computed = computeAdvanceEffectiveAllocations({
      paymentId,
      currency: target.currency,
      grossSettledMinor,
      refundedMinor: refundTotalByPayment.get(paymentId) ?? 0,
      liveAllocations: liveByPayment.get(paymentId) ?? [],
    });
    for (const [allocId, value] of computed.effectiveByAllocationId) {
      effectiveByAllocId.set(allocId, value);
    }
    for (const [allocId, value] of computed.clawbackByAllocationId) {
      clawbackByAllocId.set(allocId, value);
    }
  }

  let effectiveSettledMinor = 0;
  const allocations: InvoiceAdvanceAllocationSnapshotRow[] = rows.map((row) => {
    const id = safeMinor(row.id);
    const allocatedMinor = safeMinor(row.allocated_minor);
    const isLive = liveAllocIds.has(id);
    const effectiveMinor = isLive ? (effectiveByAllocId.get(id) ?? 0) : 0;
    const clawbackMinor = isLive ? (clawbackByAllocId.get(id) ?? 0) : 0;
    effectiveSettledMinor = safeMinor(effectiveSettledMinor + effectiveMinor);
    return {
      id,
      invoiceId: row.invoice_id,
      paymentId: row.payment_id,
      currency: target.currency,
      allocatedMinor,
      effectiveMinor,
      clawbackMinor,
      createdAt: row.created_at,
    };
  });

  return { allocations, refunds, effectiveSettledMinor, paymentIds };
}

/**
 * Allocates eligible unallocated advance payments to a newly written invoice inside the caller's
 * transaction. Caller MUST hold `patients FOR NO KEY UPDATE` and candidate advance `payments FOR UPDATE`
 * (acquired BEFORE `cashier_shifts FOR UPDATE`).
 */
export async function allocateAdvancesToInvoiceInTransaction(
  client: DbClient,
  input: {
    patientId: number;
    invoiceId: number;
    invoiceNumber: string;
    currency: Currency;
    invoiceNetMinor: number;
    actor: string;
    actorRole: string | null;
  },
): Promise<{ allocations: { allocationId: number; paymentId: number; allocatedMinor: number }[]; totalAllocatedMinor: number }> {
  if (input.invoiceNetMinor <= 0) {
    return { allocations: [], totalAllocatedMinor: 0 };
  }

  const { rows: [invRow] } = await client.query<{ plan_id: number | null }>(
    `SELECT plan_id FROM invoices WHERE id = $1 AND patient_id = $2`,
    [input.invoiceId, input.patientId],
  );
  if (!invRow) throw new InvoiceAdvanceAllocationError("الفاتورة غير موجودة أثناء تخصيص المقدم.");

  const { rows: itemPlanRows } = await client.query<{ plan_id: number }>(
    `SELECT DISTINCT pi.plan_id
       FROM invoice_items ii
       JOIN plan_items pi ON pi.id = ii.plan_item_id
      WHERE ii.invoice_id = $1`,
    [input.invoiceId],
  );

  const invoicePlanIds = [...new Set([
    ...(invRow.plan_id !== null ? [invRow.plan_id] : []),
    ...itemPlanRows.map((row) => row.plan_id),
  ])];

  const { rows: candidateRows } = await client.query<{
    id: number;
    plan_id: number | null;
    plan_currency: string | null;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
  }>(
    `SELECT p.id, p.plan_id, tp.base_currency AS plan_currency,
            p.currency, p.amount_minor::text, p.base_amount_minor::text
       FROM payments p
       LEFT JOIN treatment_plans tp ON tp.id = p.plan_id
      WHERE p.patient_id = $1
        AND p.invoice_id IS NULL
        AND p.opening_currency IS NULL
        AND p.kind = 'payment'
        AND p.reversal_of_id IS NULL
      ORDER BY p.id`,
    [input.patientId],
  );

  const scopedRows = candidateRows.filter((row) => {
    if (row.plan_id === null) {
      return input.currency === CLINIC_BASE_CURRENCY;
    }
    return row.plan_currency === input.currency && invoicePlanIds.includes(row.plan_id);
  });

  if (scopedRows.length === 0) {
    return { allocations: [], totalAllocatedMinor: 0 };
  }

  const candidateIds = scopedRows.map((row) => row.id);

  const { rows: refundRows } = await client.query<{
    id: number;
    reversal_of_id: number;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
  }>(
    `SELECT id, reversal_of_id, currency, amount_minor::text, base_amount_minor::text
       FROM payments
      WHERE reversal_of_id = ANY($1::int[])
        AND patient_id = $2
        AND kind = 'refund'
      ORDER BY id`,
    [candidateIds, input.patientId],
  );

  const refundTotalByPayment = new Map<number, number>();
  for (const refund of refundRows) {
    const currency = requireCurrency(refund.currency, "رد سند مقدم", refund.id);
    const settled = settlePaymentMinor(
      {
        id: refund.id,
        currency,
        amountMinor: safeMinor(refund.amount_minor),
        baseAmountMinor: safeMinor(refund.base_amount_minor),
      },
      input.currency,
    );
    refundTotalByPayment.set(
      refund.reversal_of_id,
      safeMinor((refundTotalByPayment.get(refund.reversal_of_id) ?? 0) + settled),
    );
  }

  const { rows: liveRows } = await client.query<{
    id: string;
    invoice_id: number;
    payment_id: number;
    allocated_minor: string;
  }>(LIVE_ALLOCATIONS_BY_PAYMENTS_SQL, [input.patientId, candidateIds]);

  const liveByPayment = new Map<number, AdvanceLiveAllocationRef[]>();
  for (const live of liveRows) {
    const bucket = liveByPayment.get(live.payment_id) ?? [];
    bucket.push({
      id: safeMinor(live.id),
      invoiceId: live.invoice_id,
      allocatedMinor: safeMinor(live.allocated_minor),
    });
    liveByPayment.set(live.payment_id, bucket);
  }

  const candidates: AdvanceCandidateInput[] = scopedRows.map((row) => {
    const payCurrency = requireCurrency(row.currency, "سند مقدم", row.id);
    const grossSettledMinor = settlePaymentMinor(
      {
        id: row.id,
        currency: payCurrency,
        amountMinor: safeMinor(row.amount_minor),
        baseAmountMinor: safeMinor(row.base_amount_minor),
      },
      input.currency,
    );
    const computed = computeAdvanceEffectiveAllocations({
      paymentId: row.id,
      currency: input.currency,
      grossSettledMinor,
      refundedMinor: refundTotalByPayment.get(row.id) ?? 0,
      liveAllocations: liveByPayment.get(row.id) ?? [],
    });
    return {
      paymentId: row.id,
      planId: row.plan_id,
      availableMinor: computed.unallocatedMinor,
    };
  });

  const planned = planAdvanceAllocationsForInvoice({
    invoiceNetMinor: input.invoiceNetMinor,
    currency: input.currency,
    invoicePlanIds,
    candidates,
  });

  if (planned.allocations.length === 0) {
    return { allocations: [], totalAllocatedMinor: 0 };
  }

  const inserted: { allocationId: number; paymentId: number; allocatedMinor: number }[] = [];
  for (const row of planned.allocations) {
    const { rows: [created] } = await client.query<{ id: string }>(
      `INSERT INTO invoice_advance_allocations (patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id::text`,
      [input.patientId, input.invoiceId, row.paymentId, input.currency, row.allocatedMinor, input.actor],
    );
    inserted.push({
      allocationId: safeMinor(created.id),
      paymentId: row.paymentId,
      allocatedMinor: row.allocatedMinor,
    });
  }

  await insertAuditRow(client, {
    action: "invoice.advance_allocate",
    entity: "invoice",
    entityId: input.invoiceId,
    entityLabel: input.invoiceNumber,
    actor: input.actor,
    actorRole: input.actorRole,
    details: {
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      currency: input.currency,
      totalAllocatedMinor: planned.totalAllocatedMinor,
      allocations: inserted,
      cashMovement: 0,
    },
  });

  return { allocations: inserted, totalAllocatedMinor: planned.totalAllocatedMinor };
}

export interface AvailableAdvancesSummary {
  generalYerMinor: number;
  byPlanId: Record<string, { currency: Currency; availableMinor: number }>;
}

/**
 * Read-only summary of unallocated advance balances for a patient, using the exact
 * same refund and live-lineage clawback calculation as transactional allocation.
 */
export async function readAvailableAdvancesForPatient(
  client: DbClient,
  patientId: number,
): Promise<AvailableAdvancesSummary> {
  if (!Number.isSafeInteger(patientId) || patientId <= 0) {
    return { generalYerMinor: 0, byPlanId: {} };
  }

  const { rows: candidateRows } = await client.query<{
    id: number;
    plan_id: number | null;
    plan_currency: string | null;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
  }>(
    `SELECT p.id, p.plan_id, tp.base_currency AS plan_currency,
            p.currency, p.amount_minor::text, p.base_amount_minor::text
       FROM payments p
       LEFT JOIN treatment_plans tp ON tp.id = p.plan_id
      WHERE p.patient_id = $1
        AND p.invoice_id IS NULL
        AND p.opening_currency IS NULL
        AND p.kind = 'payment'
        AND p.reversal_of_id IS NULL
      ORDER BY p.id`,
    [patientId],
  );

  if (candidateRows.length === 0) {
    return { generalYerMinor: 0, byPlanId: {} };
  }

  const candidateIds = candidateRows.map((row) => row.id);
  const { rows: refundRows } = await client.query<{
    id: number;
    reversal_of_id: number;
    currency: string;
    amount_minor: string;
    base_amount_minor: string;
  }>(
    `SELECT id, reversal_of_id, currency, amount_minor::text, base_amount_minor::text
       FROM payments
      WHERE reversal_of_id = ANY($1::int[])
        AND patient_id = $2
        AND kind = 'refund'
      ORDER BY id`,
    [candidateIds, patientId],
  );

  const { rows: liveRows } = await client.query<{
    id: string;
    invoice_id: number;
    payment_id: number;
    allocated_minor: string;
  }>(LIVE_ALLOCATIONS_BY_PAYMENTS_SQL, [patientId, candidateIds]);

  const liveByPayment = new Map<number, AdvanceLiveAllocationRef[]>();
  for (const live of liveRows) {
    const bucket = liveByPayment.get(live.payment_id) ?? [];
    bucket.push({
      id: safeMinor(live.id),
      invoiceId: live.invoice_id,
      allocatedMinor: safeMinor(live.allocated_minor),
    });
    liveByPayment.set(live.payment_id, bucket);
  }

  let generalYerMinor = 0;
  const byPlanId: Record<string, { currency: Currency; availableMinor: number }> = {};

  for (const row of candidateRows) {
    const targetCurrency: Currency = row.plan_id === null
      ? CLINIC_BASE_CURRENCY
      : requireCurrency(row.plan_currency ?? "", "عملة خطة المقدم", row.plan_id);
    const payCurrency = requireCurrency(row.currency, "سند مقدم", row.id);
    const grossSettledMinor = settlePaymentMinor(
      {
        id: row.id,
        currency: payCurrency,
        amountMinor: safeMinor(row.amount_minor),
        baseAmountMinor: safeMinor(row.base_amount_minor),
      },
      targetCurrency,
    );

    let refundedMinor = 0;
    for (const refund of refundRows) {
      if (refund.reversal_of_id !== row.id) continue;
      const refundCurrency = requireCurrency(refund.currency, "رد سند مقدم", refund.id);
      refundedMinor = safeMinor(
        refundedMinor + settlePaymentMinor(
          {
            id: refund.id,
            currency: refundCurrency,
            amountMinor: safeMinor(refund.amount_minor),
            baseAmountMinor: safeMinor(refund.base_amount_minor),
          },
          targetCurrency,
        ),
      );
    }

    const computed = computeAdvanceEffectiveAllocations({
      paymentId: row.id,
      currency: targetCurrency,
      grossSettledMinor,
      refundedMinor,
      liveAllocations: liveByPayment.get(row.id) ?? [],
    });

    if (computed.unallocatedMinor <= 0) continue;
    if (row.plan_id === null) {
      generalYerMinor = safeMinor(generalYerMinor + computed.unallocatedMinor);
    } else {
      const key = String(row.plan_id);
      const prev = byPlanId[key];
      byPlanId[key] = {
        currency: targetCurrency,
        availableMinor: safeMinor((prev?.availableMinor ?? 0) + computed.unallocatedMinor),
      };
    }
  }

  return { generalYerMinor, byPlanId };
}
