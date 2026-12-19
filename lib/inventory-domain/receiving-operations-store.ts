import "server-only";
import { ensureSchema, getPool, type DbClient } from "../db";
import { withTransaction } from "../transactions";
import { randomUUID } from "node:crypto";
import { clinicDateString } from "../schedule";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import {
  INVENTORY_CLINIC_SCOPE,
  inventoryOperation,
  requireInventoryActor,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import {
  buildOperationalReceivingView,
  planOperationalPartialReturn,
  type OperationalReceivingWorkbenchView,
} from "./receiving-operations";
import {
  planInspectedReceipt,
  planQuarantineResolution,
  type InspectedReceiptLine,
  type IssuedPurchaseOrder,
  type PriorInspectedQuantity,
  type QuarantineResolutionAction,
  type ReceiptRevision,
} from "./procurement";
import { InventoryDomainError, invariant, quantityAtoms, quantityText } from "./quantities";
import { requireInventoryIntegration } from "./rollout";

async function ready() {
  requireInventoryIntegration();
  await ensureSchema();
  const { rows } = await getPool().query<{ present: boolean }>(
    "SELECT to_regclass('purchase_orders') IS NOT NULL AND to_regclass('goods_receipt_lines') IS NOT NULL AS present",
  );
  if (!rows[0]?.present) {
    throw new InventoryDomainError(
      "schema_not_ready",
      "Inventory procurement schema awaits coordinated migration",
    );
  }
}

async function lockOrder(client: DbClient, id: string): Promise<IssuedPurchaseOrder> {
  const { rows } = await client.query<{ branch_key: string; document: IssuedPurchaseOrder }>(
    "SELECT branch_key, document FROM purchase_orders WHERE id = $1 FOR UPDATE",
    [id],
  );
  const row = rows[0];
  invariant(row, "not_found", "Purchase order was not found");
  invariant(row.branch_key === INVENTORY_CLINIC_SCOPE, "branch_forbidden", "Order is outside clinic scope");
  const amended = await client.query<{ result: { order: IssuedPurchaseOrder } }>(
    `SELECT result FROM inventory_operations
      WHERE scope = 'order.amend' AND result->>'id' = $1
      ORDER BY (result->>'version')::int DESC, created_at DESC
      LIMIT 1`,
    [id],
  );
  return amended.rows[0]?.result?.order ?? row.document;
}

/**
 * Strictly non-financial operational read of purchase orders, physical receipts,
 * and quarantine statuses. Never exposes prices, currencies, totals, invoices,
 * payables, budgets, or credit note amounts.
 */
export async function readOperationalReceivingWorkbench(
  actor: InventoryActor,
  canRecord: boolean,
  orderOffset = 0,
): Promise<OperationalReceivingWorkbenchView> {
  invariant(Number.isSafeInteger(orderOffset) && orderOffset >= 0 && orderOffset <= 100000, "invalid_page", "Invalid page offset");
  await ready();
  return withTransaction(getPool(), async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await requireInventoryActor(client, actor, false);

    const suppliers = await client.query<{ id: number; name: string }>(
      "SELECT id, name FROM parties WHERE kind = 'supplier' AND is_active ORDER BY name, id",
    );
    const locations = await client.query<{ id: string; label: string; kind: string }>(
      "SELECT id, label, kind FROM inventory_locations WHERE branch_key = $1 AND is_active ORDER BY label, id",
      [INVENTORY_CLINIC_SCOPE],
    );
    const orders = await client.query<{ id: string; document: IssuedPurchaseOrder }>(
      "SELECT id, document FROM purchase_orders WHERE branch_key = $1 ORDER BY created_at DESC, id LIMIT 21 OFFSET $2",
      [INVENTORY_CLINIC_SCOPE, orderOffset],
    );
    const orderIds = orders.rows.slice(0, 20).map((row) => row.id);
    const amendments = orderIds.length
      ? await client.query<{ result: { id: string; version: number; order: IssuedPurchaseOrder } }>(
          "SELECT result FROM inventory_operations WHERE scope = 'order.amend' AND result->>'id' = ANY($1::text[]) ORDER BY (result->>'version')::int ASC, created_at ASC",
          [orderIds],
        )
      : { rows: [] };
    const latestAmendmentByOrderId = new Map<string, IssuedPurchaseOrder>();
    for (const row of amendments.rows) latestAmendmentByOrderId.set(row.result.id, row.result.order);
    const shownOrders = orders.rows.slice(0, 20).map((row) => ({
      id: row.id,
      document: latestAmendmentByOrderId.get(row.id) ?? row.document,
    }));

    const receipts = orderIds.length
      ? (
          await client.query<{ id: string; order_id: string; document: InspectedReceiptLine }>(
            "SELECT id, order_id, document FROM goods_receipt_lines WHERE order_id = ANY($1::uuid[]) ORDER BY receipt_id, id",
            [orderIds],
          )
        ).rows
      : [];

    const hasQuarantineTable = await client.query<{ present: boolean }>(
      "SELECT to_regclass('quarantine_dispositions') IS NOT NULL AS present",
    );
    const quarantineDispositions =
      hasQuarantineTable.rows[0]?.present && orderIds.length
        ? (
            await client.query<{
              id: string;
              receipt_line_id: string;
              order_id: string;
              order_line_id: string;
              action: QuarantineResolutionAction;
              base_qty: string;
              reason: string;
            }>(
              "SELECT id::text, receipt_line_id, order_id::text, order_line_id, action, base_qty::text, reason FROM quarantine_dispositions WHERE order_id = ANY($1::uuid[]) ORDER BY created_at, id",
              [orderIds],
            )
          ).rows
        : [];

    const hasReturnsTable = await client.query<{ present: boolean }>(
      "SELECT to_regclass('supplier_invoice_returns') IS NOT NULL AS present",
    );
    const priorReturnedByReceiptLine: Record<string, string> = {};
    if (hasReturnsTable.rows[0]?.present && receipts.length) {
      const returnRows = await client.query<{ receipt_line_id: string; qty: string }>(
        "SELECT receipt_line_id, COALESCE(SUM(base_qty), 0)::text AS qty FROM supplier_invoice_returns WHERE receipt_line_id = ANY($1::text[]) GROUP BY receipt_line_id",
        [receipts.map((r) => r.id)],
      );
      for (const r of returnRows.rows) priorReturnedByReceiptLine[r.receipt_line_id] = r.qty;
    }

    const itemIds = [...new Set(shownOrders.flatMap((row) => row.document.lines.map((line) => line.itemId)))];
    const names = itemIds.length
      ? await client.query<{ id: number; name: string }>(
          "SELECT id, name FROM inventory_items WHERE id = ANY($1::int[])",
          [itemIds],
        )
      : { rows: [] };

    return buildOperationalReceivingView({
      scope: INVENTORY_CLINIC_SCOPE,
      role: actor.role,
      canRecord,
      suppliers: suppliers.rows,
      locations: locations.rows,
      itemNames: Object.fromEntries(names.rows.map((row) => [row.id, row.name])),
      orders: shownOrders,
      receipts,
      quarantineDispositions,
      priorReturnedByReceiptLine,
      hasMoreOrders: orders.rows.length > 20,
      orderOffset,
    });
  });
}

/**
 * Operational physical receipt posting (allowed to admin or reception with
 * live `canRecordInventoryMovements`). Does NOT accept or return pricing or payables.
 */
export async function postOperationalReceipt(
  actor: InventoryActor,
  operationKey: string,
  receipt: ReceiptRevision,
) {
  invariant(receipt.branchId === INVENTORY_CLINIC_SCOPE, "branch_forbidden", "Outside clinic scope");
  await ready();
  return inventoryOperation(actor, operationKey, "receipt.post.operational", receipt, false, async (client) => {
    const order = await lockOrder(client, receipt.orderId);
    const locationIds = [...new Set(receipt.lines.flatMap((l) => l.portions.map((p) => p.locationId)))];
    const places = await client.query<{ id: string; kind: string; is_active: boolean }>(
      "SELECT id, kind, is_active FROM inventory_locations WHERE branch_key = $1 AND id = ANY($2::text[]) FOR SHARE",
      [INVENTORY_CLINIC_SCOPE, locationIds],
    );
    invariant(
      places.rows.length === locationIds.length && places.rows.every((p) => p.is_active && p.kind === "store"),
      "invalid_location",
      "Receiving requires active clinic store locations",
    );

    const priorRows = await client.query<{
      order_line_id: string;
      accepted: string;
      quarantined: string;
      rejected: string;
      disposed: string;
    }>(
      `SELECT grl.order_line_id,
              (COALESCE(SUM(grl.base_qty) FILTER (WHERE grl.disposition = 'accepted'), 0)
               + COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.order_id = $1 AND qd.order_line_id = grl.order_line_id AND qd.action = 'release'), 0))::text AS accepted,
              (COALESCE(SUM(grl.base_qty) FILTER (WHERE grl.disposition = 'quarantined'), 0)
               - COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.order_id = $1 AND qd.order_line_id = grl.order_line_id), 0))::text AS quarantined,
              (COALESCE(SUM(grl.base_qty) FILTER (WHERE grl.disposition = 'rejected'), 0)
               + COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.order_id = $1 AND qd.order_line_id = grl.order_line_id AND qd.action = 'reject_return'), 0))::text AS rejected,
              COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.order_id = $1 AND qd.order_line_id = grl.order_line_id AND qd.action = 'dispose'), 0)::text AS disposed
         FROM goods_receipt_lines grl
        WHERE grl.order_id = $1
        GROUP BY grl.order_line_id`,
      [order.id],
    );
    const prior: PriorInspectedQuantity[] = priorRows.rows.map((r) => ({
      orderLineId: r.order_line_id,
      acceptedBaseQuantity: r.accepted,
      quarantinedBaseQuantity: r.quarantined,
      rejectedBaseQuantity: r.rejected,
      disposedBaseQuantity: r.disposed,
      disposedExcessBaseQuantity: "0",
    }));

    const currentClinicDate = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    const plan = planInspectedReceipt(order, receipt, prior, currentClinicDate);

    await client.query(
      "INSERT INTO goods_receipts(id, order_id, document, created_by) VALUES ($1, $2, $3::jsonb, $4)",
      [receipt.id, order.id, JSON.stringify(receipt), actor.userId],
    );

    for (const line of plan.lines) {
      await client.query(
        "INSERT INTO goods_receipt_lines(id, receipt_id, order_id, order_line_id, disposition, base_qty, document) VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::jsonb)",
        [line.id, receipt.id, order.id, line.orderLineId, line.disposition, line.baseQuantity, JSON.stringify(line)],
      );
    }

    for (const entry of plan.stockEntries) {
      const line = plan.lines.find((row) => row.id === entry.receiptLineId)!;
      const source = order.lines.find((row) => row.id === line.orderLineId)!;
      const lotId = randomUUID();
      const movement = await client.query<{ id: number }>(
        "INSERT INTO inventory_movements(item_id, kind, qty, expiry_date, reason, created_by, unit_cost_minor, is_return) VALUES ($1, 'in', $2::numeric, $3::date, $4, $5, NULL, FALSE) RETURNING id",
        [entry.itemId, entry.baseQuantity, line.expiryDate, `Inspected receipt ${receipt.id}`, actor.username],
      );
      await client.query(
        "INSERT INTO stock_lots(id, receipt_line_id, item_id, location_id, movement_id, lot_code, expiry_date, status, cost_status, cost_snapshot) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, 'missing', $9::jsonb)",
        [
          lotId,
          line.id,
          line.itemId,
          line.locationId,
          movement.rows[0].id,
          line.lotCode,
          line.expiryDate,
          line.disposition,
          JSON.stringify({
            source: "operational_receipt",
            conversion: line.conversion,
            requiresExpiry: source.requiresExpiry,
            financialValuation: "pending_invoice_adapter",
          }),
        ],
      );
      await client.query(
        "INSERT INTO inventory_movement_allocations(id, movement_id, lot_id, location_id, qty) VALUES ($1, $2, $3, $4, $5::numeric)",
        [randomUUID(), movement.rows[0].id, lotId, line.locationId, entry.baseQuantity],
      );
    }

    await writeInventoryAudit(client, actor, "goods_receipt", receipt.id, "operational_post", {
      orderId: order.id,
      lineCount: plan.lines.length,
      acceptedLines: plan.lines.filter((l) => l.disposition === "accepted").length,
      quarantinedLines: plan.lines.filter((l) => l.disposition === "quarantined").length,
      rejectedLines: plan.lines.filter((l) => l.disposition === "rejected").length,
    });

    return {
      id: receipt.id,
      status: "posted" as const,
      lineCount: plan.lines.length,
      financialEffects: 0,
    };
  });
}

/**
 * Operational quarantine disposition (release / reject_return / dispose) without
 * any pricing, invoice, or payable side effects.
 */
export async function resolveOperationalQuarantine(
  actor: InventoryActor,
  operationKey: string,
  input: {
    id: string;
    orderId: string;
    receiptLineId: string;
    action: QuarantineResolutionAction;
    quantity: string;
    reason: string;
    resolutionDate?: string;
  },
) {
  await ready();
  return inventoryOperation(actor, operationKey, "quarantine.resolve.operational", input, false, async (client) => {
    const order = await lockOrder(client, input.orderId);
    const receiptRow = await client.query<{ id: string; document: InspectedReceiptLine; damaged: boolean | null }>(
      `SELECT grl.id, grl.document, (SELECT (p->>'damaged')::boolean FROM goods_receipts gr CROSS JOIN LATERAL jsonb_array_elements(gr.document->'lines') l CROSS JOIN LATERAL jsonb_array_elements(l->'portions') p WHERE gr.id = grl.receipt_id AND p->>'id' = grl.id LIMIT 1) AS damaged
         FROM goods_receipt_lines grl
        WHERE grl.id = $1 AND grl.order_id = $2
        FOR UPDATE`,
      [input.receiptLineId, input.orderId],
    );
    const row = receiptRow.rows[0];
    invariant(row, "not_found", "Quarantined receipt line was not found");
    const priorRows = await client.query<{ id: string; receipt_line_id: string; order_line_id: string; action: QuarantineResolutionAction; base_qty: string }>(
      "SELECT id::text, receipt_line_id, order_line_id, action, base_qty::text FROM quarantine_dispositions WHERE order_id = $1 ORDER BY created_at, id",
      [order.id],
    );
    const acceptedRows = await client.query<{ base_qty: string }>(
      "SELECT COALESCE(SUM(base_qty), 0)::text AS base_qty FROM goods_receipt_lines WHERE order_id = $1 AND order_line_id = $2 AND disposition = 'accepted'",
      [order.id, row.document.orderLineId],
    );
    const releasedForOrderLine = priorRows.rows
      .filter((p) => p.action === "release" && p.order_line_id === row.document.orderLineId)
      .reduce((sum, p) => sum + quantityAtoms(p.base_qty, 3, true), 0n);
    const orderLineAcceptedBaseQuantity = quantityText(
      quantityAtoms(acceptedRows.rows[0]?.base_qty ?? "0", 3, true) + releasedForOrderLine,
    );
    const currentClinicDate = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    const plan = planQuarantineResolution({
      id: input.id,
      order,
      receiptLine: {
        ...row.document,
        ...(typeof row.damaged === "boolean" ? { damaged: row.damaged } : {}),
      },
      priorResolutions: priorRows.rows.map((p) => ({
        id: p.id,
        receiptLineId: p.receipt_line_id,
        action: p.action,
        baseQuantity: p.base_qty,
      })),
      orderLineAcceptedBaseQuantity,
      action: input.action,
      quantity: input.quantity,
      reason: input.reason,
      resolutionDate: input.resolutionDate ?? currentClinicDate,
      currentDate: currentClinicDate,
    });

    let movementId: number | null = null;
    if (plan.stockCompensation) {
      const lotRows = await client.query<{ id: string }>(
        "SELECT id FROM stock_lots WHERE receipt_line_id = $1 FOR UPDATE",
        [plan.receiptLineId],
      );
      const lot = lotRows.rows[0];
      invariant(lot, "not_found", "Quarantined stock lot was not found");
      const movement = await client.query<{ id: number }>(
        "INSERT INTO inventory_movements(item_id, kind, qty, expiry_date, reason, created_by, unit_cost_minor, is_return) VALUES ($1, 'out', $2::numeric, NULL, $3, $4, NULL, $5) RETURNING id",
        [plan.stockCompensation.itemId, plan.stockCompensation.baseQuantity, plan.stockCompensation.reason, actor.username, plan.stockCompensation.isReturn],
      );
      movementId = movement.rows[0].id;
      await client.query(
        "INSERT INTO inventory_movement_allocations(id, movement_id, lot_id, location_id, qty) VALUES ($1, $2, $3, $4, $5::numeric)",
        [randomUUID(), movementId, lot.id, plan.stockCompensation.locationId, plan.stockCompensation.baseQuantity],
      );
    }

    await client.query(
      "INSERT INTO quarantine_dispositions(id, receipt_line_id, order_id, order_line_id, action, base_qty, movement_id, reason, document, created_by) VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9::jsonb, $10)",
      [plan.id, plan.receiptLineId, plan.orderId, plan.orderLineId, plan.action, plan.baseQuantity, movementId, plan.reason, JSON.stringify(plan), actor.userId],
    );
    await writeInventoryAudit(client, actor, "quarantine_disposition", plan.id, "operational_resolve", {
      orderId: plan.orderId,
      receiptLineId: plan.receiptLineId,
      action: plan.action,
      baseQuantity: plan.baseQuantity,
    });
    return {
      id: plan.id,
      status: "resolved" as const,
      action: plan.action,
      baseQuantity: plan.baseQuantity,
      financialEffects: 0,
    };
  });
}

/**
 * Records a non-financial operational partial return request for finance to match
 * with a supplier credit note later. Does NOT modify payables or expose prices.
 */
export async function submitOperationalPartialReturnRequest(
  actor: InventoryActor,
  operationKey: string,
  input: {
    receiptLineId: string;
    quantity: string;
    reason: string;
  },
) {
  await ready();
  return inventoryOperation(actor, operationKey, "return.request.operational", input, false, async (client) => {
    const row = (
      await client.query<{ id: string; order_id: string; disposition: string; base_qty: string }>(
        "SELECT id, order_id, disposition, base_qty::text FROM goods_receipt_lines WHERE id = $1 FOR SHARE",
        [input.receiptLineId],
      )
    ).rows[0];
    invariant(row, "not_found", "Receipt line was not found");
    const releasedRes = await client.query<{ qty: string }>(
      "SELECT COALESCE(SUM(base_qty), 0)::text AS qty FROM quarantine_dispositions WHERE receipt_line_id = $1 AND action = 'release'",
      [row.id],
    );
    const effectiveAccepted =
      row.disposition === "accepted"
        ? row.base_qty
        : row.disposition === "quarantined"
          ? releasedRes.rows[0]?.qty ?? "0"
          : "0";
    const hasReturnsTable = await client.query<{ present: boolean }>(
      "SELECT to_regclass('supplier_invoice_returns') IS NOT NULL AS present",
    );
    const priorReturned = hasReturnsTable.rows[0]?.present
      ? (
          await client.query<{ qty: string }>(
            "SELECT COALESCE(SUM(base_qty), 0)::text AS qty FROM supplier_invoice_returns WHERE receipt_line_id = $1",
            [row.id],
          )
        ).rows[0]?.qty ?? "0"
      : "0";
    const plan = planOperationalPartialReturn({
      receiptLineId: row.id,
      effectiveAcceptedBaseQty: effectiveAccepted,
      priorReturnedBaseQty: priorReturned,
      requestedBaseQty: input.quantity,
      reason: input.reason,
    });
    await writeInventoryAudit(client, actor, "goods_receipt_line", row.id, "operational_return_request", {
      orderId: row.order_id,
      baseQuantity: plan.baseQuantity,
      reason: input.reason.trim(),
    });
    return {
      id: randomUUID(),
      status: "requested" as const,
      ...plan,
      financialEffects: 0,
    };
  });
}
