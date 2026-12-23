import { randomUUID } from "node:crypto";
import { payableAmountSql, payableSettledTotalSql, type DbClient } from "../db";
import type { InvoiceMatchPlan, SupplierInvoiceRevision } from "./procurement";
import { writeInventoryAudit, type InventoryActor } from "./procurement-store";
import { decimalRatio, InventoryDomainError, invariant, quantityAtoms } from "./quantities";

// Mirrored verbatim from custody-store.ts (which does not export these helpers in this worktree).
const LOT_LOCATION_BALANCES_SQL = `SELECT lot_id,location_id,SUM(delta)::text AS qty FROM (
 SELECT a.lot_id,a.location_id,CASE WHEN m.kind='out' OR(m.kind='adjust' AND m.qty<0) THEN -a.qty ELSE a.qty END AS delta
 FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id
 UNION ALL SELECT l.lot_id,t.from_location_id,-l.qty FROM inventory_transfer_lines l JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.transit_location_id,l.qty FROM inventory_transfer_lines l JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.transit_location_id,-(a.accepted_qty+a.returned_qty) FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.to_location_id,a.accepted_qty FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT l.lot_id,t.from_location_id,a.returned_qty FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id JOIN inventory_transfers t ON t.id=l.transfer_id
 UNION ALL SELECT u.lot_id,u.location_id,-u.qty FROM custody_usage_events u WHERE u.kind='returned_to_store'
 UNION ALL SELECT u.lot_id,u.store_location_id,u.qty FROM custody_usage_events u WHERE u.kind='returned_to_store' AND u.store_location_id IS NOT NULL
) allocations GROUP BY lot_id,location_id`;

function ledgerReconciled(row: {
  global_qty: string;
  allocated_qty: string;
  source_allocations_complete: boolean;
}): boolean {
  try {
    return (
      row.source_allocations_complete &&
      (row.global_qty === row.allocated_qty ||
        decimalRatio(row.global_qty).numerator * decimalRatio(row.allocated_qty).denominator ===
          decimalRatio(row.allocated_qty).numerator * decimalRatio(row.global_qty).denominator)
    );
  } catch {
    return false;
  }
}

async function verifyLedgerReconciliation(client: DbClient, itemIds: number[]) {
  const r = await client.query<{
    id: number;
    global_qty: string;
    allocated_qty: string;
    source_allocations_complete: boolean;
  }>(
    `SELECT i.id,
      COALESCE((SELECT SUM(CASE m.kind WHEN 'out' THEN -m.qty ELSE m.qty END) FROM inventory_movements m WHERE m.item_id=i.id),0)::text AS global_qty,
      COALESCE((SELECT SUM(CASE WHEN m.kind='out' OR(m.kind='adjust' AND m.qty<0) THEN -a.qty ELSE a.qty END) FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id WHERE m.item_id=i.id),0)::text AS allocated_qty,
      NOT EXISTS (
        SELECT 1 FROM inventory_movements m WHERE m.item_id=i.id AND (
          ABS(m.qty) <> COALESCE((SELECT SUM(a.qty) FROM inventory_movement_allocations a WHERE a.movement_id=m.id),0)
          OR EXISTS (SELECT 1 FROM inventory_movement_allocations a JOIN stock_lots l ON l.id=a.lot_id WHERE a.movement_id=m.id AND l.item_id<>m.item_id)
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM inventory_movement_allocations a
        JOIN stock_lots l ON l.id=a.lot_id JOIN inventory_movements m ON m.id=a.movement_id
        WHERE l.item_id=i.id AND m.item_id<>l.item_id
      ) AS source_allocations_complete
      FROM inventory_items i
      WHERE i.id=ANY($1::int[])
      ORDER BY i.id`,
    [itemIds],
  );
  invariant(
    r.rows.every(ledgerReconciled),
    "legacy_allocation_incomplete",
    "Clinic movements are not fully allocated to lots/locations; reconcile before transfer",
  );
}

export interface SupplierReturnInput {
  readonly invoiceLineId: string;
  readonly receiptLineId: string;
  readonly quantity: string;
  readonly creditNote: string;
  readonly creditMinor: number;
}

export function validSupplierReturn(
  input: SupplierReturnInput | undefined,
): input is SupplierReturnInput {
  return (
    Boolean(input) &&
    [input!.invoiceLineId, input!.receiptLineId, input!.creditNote].every(
      (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 100,
    ) &&
    typeof input!.quantity === "string" &&
    /^[0-9]{1,9}(?:\.[0-9]{1,3})?$/.test(input!.quantity) &&
    Number(input!.quantity) > 0 &&
    Number.isSafeInteger(input!.creditMinor) &&
    input!.creditMinor > 0
  );
}

/**
 * Computes the exact cumulative net merchandise credit for a partial supplier return.
 * Freight stays on the purchase; discount is allocated proportionally using floor rounding
 * so cumulative partial returns can never exceed the net merchandise value.
 */
export function expectedSupplierReturnCreditMinor(input: {
  readonly lineTotalMinor: number;
  readonly lineDiscountMinor: number;
  readonly totalBaseQty: string;
  readonly priorReturnedBaseQty: string;
  readonly returnedBaseQty: string;
}): number {
  invariant(
    Number.isSafeInteger(input.lineTotalMinor) && input.lineTotalMinor >= 0,
    "invalid_money",
    "Line total must be a non-negative safe integer",
  );
  invariant(
    Number.isSafeInteger(input.lineDiscountMinor) && input.lineDiscountMinor >= 0,
    "invalid_money",
    "Line discount must be a non-negative safe integer",
  );
  invariant(
    input.lineTotalMinor >= input.lineDiscountMinor,
    "invalid_money",
    "Discount cannot exceed line total",
  );
  const totalQty = quantityAtoms(input.totalBaseQty, 3, false);
  const priorQty = quantityAtoms(input.priorReturnedBaseQty, 3, true);
  const qty = quantityAtoms(input.returnedBaseQty, 3, false);
  invariant(priorQty + qty <= totalQty, "return_exceeds_receipt", "Returned quantity exceeds invoiced line quantity");
  const net = BigInt(input.lineTotalMinor - input.lineDiscountMinor);
  const credit = (net * (priorQty + qty)) / totalQty - (net * priorQty) / totalQty;
  invariant(credit >= 0n && credit <= BigInt(Number.MAX_SAFE_INTEGER), "money_overflow", "Credit exceeds safe integer");
  return Number(credit);
}

export async function recordSupplierReturn(
  client: DbClient,
  actor: InventoryActor,
  document: SupplierInvoiceRevision,
  plan: InvoiceMatchPlan,
  payableId: number,
  input: SupplierReturnInput,
  reason: string,
) {
  invariant(
    validSupplierReturn(input),
    "invalid_document",
    "A source receipt, quantity, supplier credit number and amount are required",
  );
  const qty = quantityAtoms(input.quantity);
  const matched = plan.lines.find((l) => l.invoiceLineId === input.invoiceLineId);
  const line = document.lines.find((l) => l.id === input.invoiceLineId);
  invariant(
    plan.status === "matched" && line && matched && matched.lineTotalMinor !== null,
    "invoice_source_mismatch",
    "Return requires the posted matched invoice line",
  );
  const allocated = line.receiptAllocations
    .filter((a) => a.receiptLineId === input.receiptLineId)
    .reduce((sum, a) => sum + quantityAtoms(a.baseQuantity), 0n);

  await client.query("SELECT id FROM parties WHERE id=$1 FOR UPDATE", [document.supplierPartyId]);
  const existingNote = await client.query<{ id: string }>(
    "SELECT id FROM supplier_invoice_returns WHERE supplier_id=$1 AND upper(btrim(credit_note))=upper(btrim($2)) LIMIT 1",
    [document.supplierPartyId, input.creditNote],
  );
  invariant(
    existingNote.rows.length === 0,
    "duplicate_credit_note",
    "This supplier credit note number was already recorded",
  );
  const {
    rows: [debt],
  } = await client.query<{ id: number; open: string }>(
    `SELECT id,(${payableAmountSql("p")}-${payableSettledTotalSql("p")})::text AS open
     FROM payables p WHERE id=$1 AND party_id=$2 AND currency=$3 FOR UPDATE`,
    [payableId, document.supplierPartyId, document.currency],
  );
  invariant(
    debt && BigInt(debt.open) >= BigInt(input.creditMinor),
    "credit_exceeds_outstanding",
    "Credit above the outstanding payable needs a separate supplier receivable",
  );

  const {
    rows: [prior],
  } = await client.query<{ all_qty: string; from_receipt: string }>(
    `SELECT coalesce(sum(base_qty),0)::text AS all_qty,
     coalesce(sum(base_qty) FILTER (WHERE receipt_line_id=$3),0)::text AS from_receipt
     FROM supplier_invoice_returns WHERE invoice_id=$1 AND invoice_line_id=$2`,
    [document.id, line.id, input.receiptLineId],
  );
  invariant(
    qty + quantityAtoms(prior.from_receipt, 3, true) <= allocated,
    "return_exceeds_receipt",
    "Returned quantity exceeds matched receipt",
  );

  const totalQty = quantityAtoms(matched.baseQuantity);
  const priorQty = quantityAtoms(prior.all_qty, 3, true);
  const net = BigInt(
    matched.lineTotalMinor -
      (plan.charges.find((c) => c.invoiceLineId === line.id)?.discountMinor ?? 0),
  );
  // Allocate the actual net merchandise price cumulatively; freight stays on the purchase.
  const credit = (net * (priorQty + qty)) / totalQty - (net * priorQty) / totalQty;
  invariant(
    credit === BigInt(input.creditMinor),
    "credit_mismatch",
    "The credit note must match the matched merchandise quantity and price",
  );

  const {
    rows: [lot],
  } = await client.query<{ id: string; item_id: number; location_id: string }>(
    `SELECT lot.id,lot.item_id,lot.location_id FROM stock_lots lot
     JOIN goods_receipt_lines g ON g.id=lot.receipt_line_id
     WHERE g.id=$1 AND g.disposition='accepted' AND lot.status='accepted'`,
    [input.receiptLineId],
  );
  invariant(lot, "invoice_source_mismatch", "Accepted receipt lot required");

  await client.query("SELECT id FROM inventory_items WHERE id=$1 FOR UPDATE", [lot.item_id]);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `custody.lot_loc:${lot.location_id}:${lot.id}`,
  ]);
  await verifyLedgerReconciliation(client, [lot.item_id]);

  const {
    rows: [balance],
  } = await client.query<{ qty: string }>(
    `SELECT qty FROM (${LOT_LOCATION_BALANCES_SQL}) b WHERE lot_id=$1 AND location_id=$2`,
    [lot.id, lot.location_id],
  );
  invariant(
    balance && quantityAtoms(balance.qty, 3, true) >= qty,
    "insufficient_stock",
    "The source lot no longer holds the requested quantity",
  );

  const {
    rows: [movement],
  } = await client.query<{ id: number }>(
    "INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by,is_return) VALUES($1,'out',$2,$3,$4,true) RETURNING id",
    [lot.item_id, input.quantity, reason, actor.username],
  );
  await client.query(
    "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), movement.id, lot.id, lot.location_id, input.quantity],
  );
  const {
    rows: [adjustment],
  } = await client.query<{ id: number }>(
    "INSERT INTO payable_adjustments(payable_id,delta_minor,reason,created_by) VALUES($1,-$2::bigint,$3,$4) RETURNING id",
    [payableId, input.creditMinor, reason, actor.username],
  );
  try {
    await client.query(
      `INSERT INTO supplier_invoice_returns(id,invoice_id,invoice_line_id,receipt_line_id,lot_id,supplier_id,credit_note,base_qty,movement_id,adjustment_id,credit_minor,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        randomUUID(),
        document.id,
        line.id,
        input.receiptLineId,
        lot.id,
        document.supplierPartyId,
        input.creditNote.trim(),
        input.quantity,
        movement.id,
        adjustment.id,
        input.creditMinor,
        actor.userId,
      ],
    );
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505" &&
      "constraint" in error &&
      error.constraint === "supplier_return_note_unique"
    ) {
      throw new InventoryDomainError(
        "duplicate_credit_note",
        "This supplier credit note number was already recorded",
      );
    }
    throw error;
  }
  await writeInventoryAudit(client, actor, "supplier_invoice", document.id, "partial_return", {
    ...input,
    reason,
    movementId: movement.id,
    adjustmentId: adjustment.id,
  });
  return {
    invoiceId: document.id,
    payableId,
    movementId: movement.id,
    adjustmentId: adjustment.id,
    status: "returned" as const,
    creditMinor: input.creditMinor,
    stockEffects: 1,
    cashEffects: 0,
  };
}
