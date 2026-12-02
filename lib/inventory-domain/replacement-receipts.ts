import { randomUUID } from "node:crypto";
import type { DbClient } from "../db";
import { convertQuantity, invariant, quantityAtoms, quantityText } from "./quantities";
import { inventoryOperation, lockedOrder, writeInventoryAudit, type InventoryActor } from "./procurement-store";
import type { IssuedPurchaseOrder, PriorInspectedQuantity, ReceiptPlan, ReceiptRevision } from "./procurement";

export interface ReplacementDecision {
  id: string;
  orderId: string;
  orderVersion: number;
  orderLineId: string;
  originalReceiptLineId: string;
  itemId: number;
  quantity: string;
  reason: string;
  authorizedBy: number;
}

export async function readReplacementDecisions(client: DbClient, orders: string[]) {
  const { rows } = await client.query<{ decision: ReplacementDecision; remaining: string }>(`
    SELECT o.result AS decision, ((o.result->>'quantity')::numeric - COALESCE((
      SELECT SUM(COALESCE((l.document->>'replacementBaseQuantity')::numeric,l.base_qty)) FROM goods_receipt_lines l
      WHERE l.order_id=(o.result->>'orderId')::uuid AND l.document->>'replacementApprovalId'=o.result->>'id'
    ),0))::text AS remaining FROM inventory_operations o
    WHERE o.scope='receipt.replacement.approve' AND o.result->>'orderId'=ANY($1::text[])
    ORDER BY o.created_at,o.operation_key`, [orders]);
  return rows;
}

export function approveReplacement(actor: InventoryActor, key: string, input: {
  orderId: string; orderVersion: number; originalReceiptLineId: string; quantity: string; reason: string;
}) {
  invariant(typeof input.reason === "string" && input.reason.trim().length >= 3 && input.reason.trim().length <= 240,
    "invalid_reason", "Document why the rejected supply must be replaced");
  return inventoryOperation(actor, key, "receipt.replacement.approve", input, true, async client => {
    const order = await lockedOrder(client, input.orderId);
    invariant(order.version === input.orderVersion, "stale_order", "Review the current order first");
    const { rows: [source] } = await client.query<{ order_line_id: string; rejected: string }>(`
      SELECT l.order_line_id,(CASE WHEN l.disposition='rejected' THEN COALESCE((l.document->>'replaceableBaseQuantity')::numeric,l.base_qty) ELSE COALESCE((
        SELECT LEAST(SUM(q.base_qty),l.base_qty-COALESCE((l.document->>'heldForOrderAmendmentBaseQuantity')::numeric,0)) FROM quarantine_dispositions q WHERE q.receipt_line_id=l.id AND q.action='reject_return'
      ),0) END)::text AS rejected FROM goods_receipt_lines l WHERE l.id=$1 AND l.order_id=$2`,
      [input.originalReceiptLineId, order.id]);
    invariant(source && quantityAtoms(source.rejected, 3, true) > 0n, "replacement_source_invalid", "Select a rejected or returned receipt on this order");
    const line = order.lines.find(row => row.id === source.order_line_id);
    invariant(line && line.kind === "stock", "replacement_source_invalid", "Original stock order line is required");
    const decisions = await readReplacementDecisions(client, [order.id]);
    const authorized = decisions.filter(row => row.decision.originalReceiptLineId === input.originalReceiptLineId)
      .reduce((sum, row) => sum + quantityAtoms(row.decision.quantity), 0n);
    const qty = quantityAtoms(input.quantity, line.conversion.basePrecision);
    invariant(qty + authorized <= quantityAtoms(source.rejected), "replacement_overallocated", "Replacement exceeds the original rejected quantity");
    const decision: ReplacementDecision = { id: randomUUID(), orderId: order.id, orderVersion: order.version,
      orderLineId: line.id, itemId: line.itemId, originalReceiptLineId: input.originalReceiptLineId,
      quantity: quantityText(qty), reason: input.reason.trim(), authorizedBy: actor.userId };
    await writeInventoryAudit(client, actor, "inventory_replacement", decision.id, "authorize", { ...decision });
    return decision;
  });
}

/** The receipt writer owns the order lock, including while it consumes the authorized quantity. */
export async function requireReplacementAuthority(client: DbClient, order: IssuedPurchaseOrder, receipt: ReceiptRevision,
  prior: PriorInspectedQuantity[], plan:ReceiptPlan) {
  const approvals = await readReplacementDecisions(client, [order.id]);
  const {rows: sources} = await client.query<{order_line_id:string; outstanding:string}>(`
    SELECT l.order_line_id, GREATEST(0,SUM(CASE WHEN l.disposition='rejected' THEN COALESCE((l.document->>'replaceableBaseQuantity')::numeric,0)
      WHEN l.disposition='quarantined' THEN LEAST(COALESCE((SELECT SUM(q.base_qty) FROM quarantine_dispositions q
        WHERE q.receipt_line_id=l.id AND q.action='reject_return'),0), l.base_qty-COALESCE((l.document->>'heldForOrderAmendmentBaseQuantity')::numeric,0))
      ELSE 0 END - CASE WHEN l.document ? 'replacementApprovalId' THEN COALESCE((l.document->>'replacementBaseQuantity')::numeric,l.base_qty) ELSE 0 END))::text AS outstanding
    FROM goods_receipt_lines l WHERE l.order_id=$1 GROUP BY l.order_line_id`, [order.id]);
  for (const received of receipt.lines) {
    const line = order.lines.find(row => row.id === received.orderLineId);
    invariant(line, "replacement_source_invalid", "The item must be on its approved order");
    const requested = quantityAtoms(convertQuantity(received.arrivedQuantity, line.conversion).baseQuantity);
    const applicable = approvals.filter(row => row.decision.orderLineId === line.id);
    if (received.replacementApprovalId !== undefined && received.replacementApprovalId !== null) {
      const approval = applicable.find(row => row.decision.id === received.replacementApprovalId);
      invariant(approval && approval.decision.itemId === line.itemId && approval.decision.orderVersion <= order.version,
        "replacement_source_invalid", "Replacement must belong to this same item and order line");
      const charged=plan.lines.filter(portion=>portion.orderLineId===line.id)
        .reduce((sum,portion)=>sum+quantityAtoms(portion.replacementBaseQuantity??"0",3,true),0n);
      invariant(charged>0n && charged <= quantityAtoms(approval.remaining, 3, true), "replacement_overallocated", "Replacement authorization is exhausted");
    } else {
      const reserved = applicable.reduce((sum, row) => sum + quantityAtoms(row.remaining, 3, true), 0n);
      const unfulfilled = quantityAtoms(sources.find(row => row.order_line_id === line.id)?.outstanding ?? "0",3,true);
      const pending = reserved > unfulfilled ? reserved : unfulfilled;
      if (!pending) continue;
      const old = prior.find(row => row.orderLineId === line.id);
      const inUse = [old?.acceptedBaseQuantity, old?.quarantinedBaseQuantity, old?.disposedBaseQuantity]
        .reduce<bigint>((sum, value) => sum + quantityAtoms(value ?? "0", 3, true), 0n);
      const ordered = quantityAtoms(convertQuantity(line.quantity, line.conversion).baseQuantity);
      const free = ordered - inUse - pending;
      const remaining = ordered > inUse ? ordered-inUse : 0n;
      const againstOrder = requested > remaining ? remaining : requested;
      invariant(againstOrder <= (free > 0n ? free : 0n), "replacement_required", "Select the replacement decision for reserved quantity");
    }
  }
}
