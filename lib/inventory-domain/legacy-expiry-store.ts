import type { DbClient } from "../db";
import { clinicDateString } from "../schedule";
import { resolveClinicZone } from "../clinicZone";
import {
  planLegacyIssue, projectLegacyStock, unavailableLegacyInventory,
  type BatchLike, type BatchResult, type LegacyInventoryAvailability,
} from "../inventory";
import { legacyInventoryGuardEnabled } from "./legacy-write-guard";

type LegacyInventoryReader = Pick<DbClient, "query">;

function inventoryClinicClock() {
  const issuedAt = new Date();
  const clinicZone = resolveClinicZone(process.env.CLINIC_TIME_ZONE);
  return { issuedAt, clinicZone, issuedOn: clinicDateString(issuedAt, clinicZone) };
}

export function inventoryClinicDay(): string {
  return inventoryClinicClock().issuedOn;
}

interface MovementRow {
  id: number;
  item_id: number;
  kind: BatchLike["kind"];
  qty: string;
  expiry_date: string | null;
  created_at: Date;
  legacy_issue_allocation: unknown;
}

export async function getLegacyInventoryHistory(client: LegacyInventoryReader, itemIds: number[]): Promise<Map<number, BatchLike[]>> {
  if (itemIds.length === 0) return new Map();
  const { rows } = await client.query<MovementRow>(
    `SELECT id,item_id,kind,qty::text,expiry_date::text,created_at,legacy_issue_allocation
       FROM inventory_movements WHERE item_id=ANY($1::int[]) ORDER BY item_id,id`, [itemIds],
  );
  const history = new Map<number, BatchLike[]>();
  for (const row of rows) {
    const list = history.get(row.item_id) ?? [];
    list.push({
      id: row.id, kind: row.kind, qty: Number(row.qty), expiryDate: row.expiry_date,
      createdAt: row.created_at.toISOString(), legacyIssueAllocation: row.legacy_issue_allocation,
    });
    history.set(row.item_id, list);
  }
  return history;
}

/** Canonical availability is location/lot and reserve-aware, not reconstructible
 * from legacy clinic-wide totals. Even if its activation flag is later switched
 * off, an existing tracked item may not fall back to unsafe ordinary issues.
 * An old installation without the proposal table and with the gate off has no
 * canonical tracked items; this preserves the untracked compatibility boundary. */
export async function trackedInventoryItemIds(client: LegacyInventoryReader, itemIds: number[]): Promise<Set<number>> {
  if (itemIds.length === 0) return new Set();
  const { rows: schema } = await client.query<{ ready: boolean }>("SELECT to_regclass('public.stock_lots') IS NOT NULL AS ready");
  if (!schema[0]?.ready) {
    if (legacyInventoryGuardEnabled()) throw new Error("inventory_schema_not_ready");
    return new Set();
  }
  const { rows } = await client.query<{ item_id: number }>(
    "SELECT DISTINCT item_id FROM stock_lots WHERE item_id=ANY($1::int[])", [itemIds],
  );
  return new Set(rows.map(row => row.item_id));
}

/** Read only existing server-owned expiry policies, never a client-supplied
 * requiresExpiry field. Most old legacy items have no such policy by design;
 * canonical purchase documents/amendments can explicitly require expiry even
 * before an item has its first allocated lot. If the tables aren't installed
 * on an older gate-off schema, no such policy exists there. */
export async function explicitLegacyExpiryRequiredIds(client: LegacyInventoryReader, itemIds: number[]): Promise<Set<number>> {
  if (itemIds.length === 0) return new Set();
  const { rows } = await client.query<{ orders_ready: boolean; operations_ready: boolean }>(
    "SELECT to_regclass('public.purchase_orders') IS NOT NULL AS orders_ready, to_regclass('public.inventory_operations') IS NOT NULL AS operations_ready",
  );
  if (legacyInventoryGuardEnabled() && (!rows[0]?.orders_ready || !rows[0]?.operations_ready)) throw new Error("inventory_schema_not_ready");
  const required = new Set<number>();
  if (rows[0]?.orders_ready) {
    const { rows: policy } = await client.query<{ item_id: number }>(
      `SELECT DISTINCT (line->>'itemId')::int AS item_id
         FROM purchase_orders po CROSS JOIN LATERAL jsonb_array_elements(po.document->'lines') line
        WHERE (line->>'itemId')::int = ANY($1::int[]) AND line->>'kind' = 'stock'
          AND COALESCE((line->>'requiresExpiry')::boolean, TRUE)`, [itemIds],
    );
    for (const record of policy) required.add(record.item_id);
  }
  if (rows[0]?.operations_ready) {
    const { rows: policy } = await client.query<{ item_id: number }>(
      `SELECT DISTINCT (line->>'itemId')::int AS item_id
         FROM inventory_operations op CROSS JOIN LATERAL jsonb_array_elements(op.result->'order'->'lines') line
        WHERE op.scope = 'order.amend' AND (line->>'itemId')::int = ANY($1::int[])
          AND line->>'kind' = 'stock' AND COALESCE((line->>'requiresExpiry')::boolean, TRUE)`, [itemIds],
    );
    for (const record of policy) required.add(record.item_id);
  }
  return required;
}

export interface LegacyStockProjection extends BatchResult {
  availability: LegacyInventoryAvailability;
}

/** Inventory history and accounting total must come from one read snapshot. If
 * malformed witness or inconsistent balance is found, show total but no usable
 * amount. Never fall back to an optimistic accounting balance on an error. */
export function legacyStockProjection(history: BatchLike[], total: number, today: string, tracked: boolean, requiresExpiry = false): LegacyStockProjection {
  try {
    const projection = projectLegacyStock(history, today, requiresExpiry);
    const exactBalance = Number.isFinite(total) && projection.total === total;
    return {
      batches: projection.batches, adjustTotal: projection.adjustTotal,
      availability: tracked ? unavailableLegacyInventory(today, "tracked")
        : exactBalance ? projection.availability : unavailableLegacyInventory(today, "unverified"),
    };
  } catch {
    // Do not fabricate detailed lot attribution when the ledger cannot replay.
    return { batches: [], adjustTotal: total, availability: unavailableLegacyInventory(today, tracked ? "tracked" : "unverified") };
  }
}

/** Caller must own the stock item row lock and transaction. The exact movement
 * history is read after that lock; another writer cannot reserve the same units. */
export async function planLockedLegacyStockIssue(client: LegacyInventoryReader, itemId: number, total: number, quantity: string) {
  const tracked = await trackedInventoryItemIds(client, [itemId]);
  if (tracked.has(itemId)) return { ok: false as const, tracked: true, available: null };
  const history = (await getLegacyInventoryHistory(client, [itemId])).get(itemId) ?? [];
  const policy = await explicitLegacyExpiryRequiredIds(client, [itemId]);
  const { issuedAt, issuedOn, clinicZone } = inventoryClinicClock();
  try {
    const planned = planLegacyIssue(history, issuedOn, quantity, total, clinicZone, policy.has(itemId));
    return planned.ok ? { ...planned, issuedAt } : { ...planned, tracked: false };
  } catch {
    return { ok: false as const, tracked: false, available: null };
  }
}
