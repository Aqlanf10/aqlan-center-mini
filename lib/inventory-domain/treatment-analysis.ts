import type { DbClient } from "../db";
import type { Currency } from "../money";
import { approvedAgreementPosition } from "../approved-agreements";
import { readInvoiceSettlementPosition } from "../invoice-settlement-position";
import { type InventoryPrincipal } from "./principal";
import { readSettlementLotCost } from "./patient-consumption-cost";
import { invariant, quantityAtoms, unitConversionSnapshot } from "./quantities";
import {
  allocateOverhead,
  priceSimulation,
  proportionalCostMinor,
  treatmentFinancialSnapshot,
  type Money,
} from "./treatment-cost";
import {
  payloadIdentity,
  type IssuedPurchaseOrder,
  type UnitPrice,
} from "./procurement";

const safe = (n: bigint) => {
  const v = Number(n);
  invariant(Number.isSafeInteger(v), "amount_overflow", "Unsafe amount");
  return v;
};
export async function lotValuationReview(
  c: DbClient,
  principal: InventoryPrincipal,
  lotId: string,
  replacementLotId?: string,
) {
  const {
    rows: [lot],
  } = await c.query<{
    item_id: number;
    movement_id: number;
    cost_snapshot: {
      source: string;
      price: UnitPrice;
      currency: Currency;
      conversion: Parameters<typeof unitConversionSnapshot>[0];
    };
    qty: string;
    order_id: string;
    order_version: number;
    order_line_id: string;
    received: Date;
  }>(
    `SELECT l.item_id,l.movement_id,l.cost_snapshot,g.base_qty::text qty,
      g.order_id,(g.document->>'orderVersion')::int order_version,g.order_line_id,r.created_at received FROM stock_lots l
      JOIN goods_receipt_lines g ON g.id=l.receipt_line_id JOIN goods_receipts r ON r.id=g.receipt_id WHERE l.id=$1`,
    [lotId],
  );
  invariant(
    lot,
    "lot_evidence_missing",
    "Select a lot traced to an accepted receipt",
  );
  const { rows: orders } = await c.query<{ document: IssuedPurchaseOrder }>(
    `SELECT document FROM purchase_orders WHERE id=$1 AND (document->>'version')::int=$2 UNION ALL
    SELECT result->'order' FROM inventory_operations WHERE scope='order.amend' AND result->>'id'=$1::text AND (result->>'version')::int=$2`,
    [lot.order_id, lot.order_version],
  );
  const source =
    orders.length === 1
      ? orders[0].document.lines.find((l) => l.id === lot.order_line_id)
      : null;
  invariant(
    source?.itemId === lot.item_id &&
      lot.cost_snapshot.source === "approved_order_quote" &&
      payloadIdentity(source.price) ===
        payloadIdentity(lot.cost_snapshot.price) &&
      payloadIdentity(source.conversion) ===
        payloadIdentity(lot.cost_snapshot.conversion),
    "quote_source_unproven",
    "Original order revision and conversion are required",
  );
  const atoms = safe(quantityAtoms(lot.qty)),
    unitAtoms = safe(quantityAtoms(source.conversion.baseUnitsPerEnteredUnit));
  const movements = (
    await c.query<{
      id: number;
      kind: string;
      is_return: boolean;
      qty: string;
      allocated: string;
      all_allocations: string;
      item_id: number;
    }>(
      `SELECT m.id,m.kind,m.is_return,m.qty::text,
    a.qty::text allocated,(SELECT sum(b.qty)::text FROM inventory_movement_allocations b WHERE b.movement_id=m.id) all_allocations,m.item_id
    FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id WHERE a.lot_id=$1 ORDER BY m.created_at,m.id`,
      [lotId],
    )
  ).rows;
  let left = 0n;
  for (const m of movements) {
    invariant(
      m.item_id === lot.item_id &&
        quantityAtoms(m.qty.replace(/^-/, "")) ===
          quantityAtoms(m.all_allocations),
      "movement_source_mismatch",
      "Lot allocation mismatch",
    );
    const units = quantityAtoms(m.allocated);
    left += m.kind === "out" || m.qty.startsWith("-") ? -units : units;
  }
  invariant(
    left >= 0n && left <= BigInt(atoms),
    "lot_balance_mismatch",
    "Lot balance requires reconciliation",
  );
  const captured = (
    await c.query<{ at: Date }>("SELECT transaction_timestamp() at")
  ).rows[0].at.toISOString();
  const final = await readSettlementLotCost(c, lotId, principal, captured);
  const currency = orders[0].document.currency;
  const split = (total: number | null) => {
    if (total === null)
      return { totalMinor: null, remainingMinor: null, issuedMinor: null };
    const remainingMinor = proportionalCostMinor(total, Number(left), atoms);
    return {
      totalMinor: total,
      remainingMinor,
      issuedMinor: total - remainingMinor,
    };
  };
  const receipt = split(
    source.price.state === "missing"
      ? null
      : proportionalCostMinor(source.price.unitPriceMinor, atoms, unitAtoms),
  );
  const billed = split(
    final.native?.state === "known" && final.native.currency === currency
      ? proportionalCostMinor(
          final.native.amountMinor,
          atoms,
          final.native.pricedQuantityAtoms,
        )
      : null,
  );
  let replacement = null;
  if (replacementLotId) {
    const candidate = (
      await c.query<{ item_id: number }>(
        "SELECT item_id FROM stock_lots WHERE id=$1",
        [replacementLotId],
      )
    ).rows[0];
    invariant(
      candidate?.item_id === lot.item_id && replacementLotId !== lotId,
      "replacement_mismatch",
      "Replacement must be a distinct quote for the same item",
    );
    const quote = await readSettlementLotCost(
      c,
      replacementLotId,
      principal,
      captured,
    );
    replacement = {
      lotId: replacementLotId,
      native: quote.native,
      base: quote.base,
      invoiceIds: quote.invoiceIds,
    };
  }
  return {
    lotId,
    itemId: lot.item_id,
    orderId: lot.order_id,
    orderVersion: lot.order_version,
    receiptAt: lot.received.toISOString(),
    captured,
    currency,
    receivedAtoms: atoms,
    remainingAtoms: Number(left),
    issuedAtoms: atoms - Number(left),
    movementIds: [...new Set(movements.map((m) => m.id))],
    receipt,
    billed,
    invoiceIds: final.invoiceIds,
    invoiceBase: final.base,
    invoiceNative: final.native,
    variance:
      receipt.totalMinor === null || billed.totalMinor === null
        ? null
        : {
            totalMinor: billed.totalMinor - receipt.totalMinor,
            remainingMinor: billed.remainingMinor! - receipt.remainingMinor!,
            issuedMinor: billed.issuedMinor! - receipt.issuedMinor!,
          },
    replacement,
  };
}

export interface PeriodOverhead {
  expenseIds: number[];
  capacityUnits: number;
  targets: { id: string; units: number }[];
  starts: string;
  ends: string;
  currency: Currency;
  approvedPolicyRef: string;
}
/** Chart-classified overhead costs in the selected window. A native expense can back only one frozen
 * allocation, even when several cases share the same capacity or one stays unfinished. */
export async function nativeOverhead(c: DbClient, policy: PeriodOverhead) {
  invariant(
    policy.expenseIds.length > 0 &&
      policy.expenseIds.length <= 200 &&
      policy.targets.length <= 200 &&
      new Set(policy.expenseIds).size === policy.expenseIds.length &&
      typeof policy.approvedPolicyRef === "string" &&
      policy.approvedPolicyRef.trim().length >= 3 &&
      /^\d{4}-\d\d-\d\d$/.test(policy.starts) &&
      policy.ends > policy.starts,
    "invalid_overhead_policy",
    "An approved period, sources and capacity policy are required",
  );
  const { rows } = await c.query<{
    id: number;
    account: string;
    amount_minor: string;
    currency: Currency;
  }>(
    `SELECT e.id,e.currency,e.amount_minor::text,
    ec.account_code AS account FROM expenses e JOIN expense_categories ec ON ec.key=e.category
    WHERE e.id=ANY($1::int[]) AND e.currency=$2 AND e.created_at>=($3::date::timestamp AT TIME ZONE 'UTC') AND e.created_at<($4::date::timestamp AT TIME ZONE 'UTC')
    AND e.payable_id IS NULL AND e.party_id IS NULL AND ec.is_system
    AND (e.category,ec.account_code) IN (('rent','5501'),('electricity','5502'),('internet','5503'),('facility_maintenance','5504'),('maintenance','5601'))
    AND NOT EXISTS(SELECT 1 FROM expense_payable_allocations a WHERE a.expense_id=e.id) ORDER BY e.id`,
    [policy.expenseIds, policy.currency, policy.starts, policy.ends],
  );
  invariant(
    rows.length === policy.expenseIds.length &&
      rows.every((e) => /^(55|56)\d\d$/.test(e.account)),
    "overhead_source_unproven",
    "Use identified operating overhead, without capital purchases or direct wages",
  );
  return {
    policy,
    sources: rows,
    allocation: allocateOverhead({
      currency: policy.currency,
      capacityUnits: policy.capacityUnits,
      sources: rows.map((e) => ({
        id: String(e.id),
        amountMinor: Number(e.amount_minor),
        currency: e.currency,
        kind: "overhead",
      })),
      targets: policy.targets,
    }),
  };
}
export async function caseEconomics(
  c: DbClient,
  patientId: number,
  caseId: number,
  at: string,
) {
  const {
    rows: [plan],
  } = await c.query<{
    id: number;
    base_currency: Currency;
    total_minor: string;
  }>(
    "SELECT id,base_currency,total_minor::text FROM treatment_plans WHERE id=$1 AND patient_id=$2",
    [caseId, patientId],
  );
  invariant(
    plan,
    "case_not_found",
    "Selected case does not belong to this patient",
  );
  const position = await approvedAgreementPosition(caseId, at.slice(0, 10), c);
  if (!position?.available)
    return {
      caseId,
      currency: plan.base_currency,
      agreementMinor: null,
      billedMinor: null,
      collectedMinor: null,
      remainingMinor: null,
      invoiceIds: [],
    };
  const ids = [
    ...new Set([
      ...(position.invoiceId ? [position.invoiceId] : []),
      ...(position.deltaInvoiceIds ?? []),
    ]),
  ];
  let billed = 0n;
  for (const id of ids) {
    const i = await readInvoiceSettlementPosition(c, {
      patientId,
      invoiceId: id,
      currency: position.currency,
    });
    invariant(
      i.available,
      "case_source_unavailable",
      "Invoice lineage requires reconciliation",
    );
    billed += BigInt(i.principalMinor);
  }
  return {
    caseId,
    currency: position.currency,
    agreementMinor: position.totalMinor,
    billedMinor: ids.length ? safe(billed) : null,
    collectedMinor: position.paidMinor,
    remainingMinor: position.remainingMinor,
    invoiceIds: ids,
  };
}
export interface PriceModel {
  fixedCost: Money;
  netPrice: Money;
  targetMarginBp: number;
  commission: Parameters<typeof priceSimulation>[0]["commission"];
  quoteRef: string;
  quoteDate: string;
}
export function datedPriceModel(model: PriceModel) {
  invariant(
    typeof model.quoteRef === "string" &&
      model.quoteRef.trim().length >= 3 &&
      /^\d{4}-\d\d-\d\d$/.test(model.quoteDate),
    "invalid_quote",
    "Simulation requires a dated, identifiable quote",
  );
  return {
    quoteRef: model.quoteRef,
    quoteDate: model.quoteDate,
    ...priceSimulation(model),
  };
}

export interface CaseForecast {
  patientId: number;
  caseId: number;
  currency: Currency;
  stagePolicyRef: string;
  completedItemIds: number[];
  costToDateMinor: number;
  remainingCostMinor: number | null;
  costEstimateRef: string;
  asOf: string;
}
/** A dated managerial forecast. Sources explicitly distinguish a modeled completion
 * cost from the native agreement, paid receipts and completed frozen-price stages. */
export async function nativeCaseForecast(c: DbClient, input: CaseForecast) {
  invariant(
    typeof input.stagePolicyRef === "string" &&
      input.stagePolicyRef.trim().length >= 3 &&
      typeof input.costEstimateRef === "string" &&
      input.costEstimateRef.trim().length >= 3 &&
      /^\d{4}-\d\d-\d\d$/.test(input.asOf) &&
      Array.isArray(input.completedItemIds) &&
      input.completedItemIds.length <= 200 &&
      new Set(input.completedItemIds).size === input.completedItemIds.length,
    "invalid_case_policy",
    "A dated cost estimate and an authorized stage allocation are required",
  );
  const captured = (
    await c.query<{ day: string }>(
      "SELECT (now() AT TIME ZONE 'Asia/Aden')::date::text AS day",
    )
  ).rows[0].day;
  invariant(
    input.asOf === captured,
    "forecast_date_mismatch",
    "Current balances support a forecast dated today",
  );
  const financial = await caseEconomics(
    c,
    input.patientId,
    input.caseId,
    input.asOf,
  );
  invariant(
    financial.agreementMinor !== null &&
      financial.billedMinor !== null &&
      financial.collectedMinor !== null &&
      financial.currency === input.currency,
    "case_source_unavailable",
    "An available, invoice-backed agreement and its currency are required",
  );
  const { rows: stages } = await c.query<{
    id: number;
    unit_price_minor: string;
    quantity: number;
    done_at: Date;
  }>(
    `SELECT id,unit_price_minor::text,quantity,done_at FROM plan_items WHERE plan_id=$1 AND id=ANY($2::int[]) AND status='done' AND done_at IS NOT NULL
    AND done_at< (($3::date+1)::timestamp AT TIME ZONE 'UTC') ORDER BY id`,
    [input.caseId, input.completedItemIds, input.asOf],
  );
  invariant(
    stages.length === input.completedItemIds.length,
    "incomplete_stage",
    "Only completed stages of the exact case can support allocation",
  );
  const money = (amountMinor: number) => ({
    currency: input.currency,
    amountMinor,
  });
  const result = treatmentFinancialSnapshot({
    agreement: money(financial.agreementMinor),
    billed: money(financial.billedMinor),
    collected: money(financial.collectedMinor),
    costToDate: money(input.costToDateMinor),
    expectedCompletionCost:
      input.remainingCostMinor === null
        ? null
        : money(input.remainingCostMinor),
    allocationPolicyId: input.stagePolicyRef,
    revenueAllocations: stages.map((s) => ({
      id: String(s.id),
      amount: money(safe(BigInt(s.unit_price_minor) * BigInt(s.quantity))),
    })),
  });
  return {
    financial,
    assumptions: input,
    stages: stages.map((s) => ({
      id: s.id,
      quantity: s.quantity,
      unitPriceMinor: Number(s.unit_price_minor),
      completedAt: s.done_at.toISOString(),
    })),
    result,
  };
}
