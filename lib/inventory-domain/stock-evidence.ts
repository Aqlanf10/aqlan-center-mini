import type { DbClient } from "../db";
import { invariant, quantityAtoms, decimalRatio } from "./quantities";
import { INVENTORY_CLINIC_SCOPE } from "./procurement-store";

export interface Location {
  id: string;
  label: string;
  kind: "store" | "custody" | "transit";
  doctor_party_id: number | null;
  branch_key: string;
  is_active: boolean;
}
export interface Lot {
  id: string;
  item_id: number;
  name: string;
  category: string;
  unit: string;
  status: string;
  unreleased_qty: string;
  receipt_location_id: string;
  expiry_date: string | null;
  lot_code: string | null;
  cost_status: string;
  cost_snapshot: Record<string, unknown>;
}
const BALANCES_SQL = `SELECT lot_id,location_id,SUM(delta)::text AS qty FROM (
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
export async function balances(client: DbClient) {
  const r = await client.query<{ lot_id: string; location_id: string; qty: string }>(BALANCES_SQL);
  for (const row of r.rows)
    invariant(
      !row.qty.startsWith("-"),
      "allocation_reconciliation_required",
      "A location/lot allocation is negative; reconcile source records before transfer",
    );
  return r.rows;
}
export async function locations(client: DbClient, ids?: string[]) {
  return (
    await client.query<Location>(
      "SELECT id,label,kind,doctor_party_id,branch_key,is_active FROM inventory_locations WHERE branch_key=$1 AND ($2::text[] IS NULL OR id=ANY($2::text[])) ORDER BY id FOR SHARE",
      [INVENTORY_CLINIC_SCOPE, ids ?? null],
    )
  ).rows;
}
export async function lots(client: DbClient, ids?: string[]) {
  const recallSchema = await client.query<{ ready: boolean }>(
    "SELECT to_regclass('public.inventory_lot_recalls') IS NOT NULL AS ready",
  );
  const recallFilter = recallSchema.rows[0]?.ready
    ? "WHEN EXISTS (SELECT 1 FROM inventory_lot_recalls r WHERE r.lot_id=l.id) THEN 'recalled'"
    : "";
  return (
    await client.query<Lot>(
      `SELECT l.id,l.item_id,i.name,i.category,i.unit,
 CASE
  ${recallFilter}
  WHEN l.status='quarantined' AND l.receipt_line_id IS NOT NULL THEN
   CASE
    WHEN COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.receipt_line_id=l.receipt_line_id),0)>=grl.base_qty THEN
     CASE WHEN COALESCE((SELECT SUM(qd.base_qty) FILTER(WHERE qd.action='release') FROM quarantine_dispositions qd WHERE qd.receipt_line_id=l.receipt_line_id),0)>0 THEN 'accepted' ELSE 'recalled' END
    WHEN COALESCE((SELECT SUM(qd.base_qty) FILTER(WHERE qd.action='release') FROM quarantine_dispositions qd WHERE qd.receipt_line_id=l.receipt_line_id),0)>0 THEN 'accepted'
    ELSE 'quarantined'
   END
  ELSE l.status
 END AS status,
 CASE
  WHEN l.status='quarantined' AND l.receipt_line_id IS NOT NULL THEN
   GREATEST(grl.base_qty-COALESCE((SELECT SUM(qd.base_qty) FROM quarantine_dispositions qd WHERE qd.receipt_line_id=l.receipt_line_id),0),0)::text
  ELSE '0'
 END AS unreleased_qty,
 l.location_id AS receipt_location_id,
 l.expiry_date::text,l.lot_code,l.cost_status,l.cost_snapshot
 FROM stock_lots l JOIN inventory_items i ON i.id=l.item_id LEFT JOIN goods_receipt_lines grl ON grl.id=l.receipt_line_id
 WHERE ($1::uuid[] IS NULL OR l.id=ANY($1::uuid[])) ORDER BY l.id`,
      [ids ?? null],
    )
  ).rows;
}
export async function ledgerRows(client: DbClient, itemIds?: number[]) {
  const r = await client.query<{
    id: number;
    name: string;
    unit: string;
    global_qty: string;
    allocated_qty: string;
    source_allocations_complete: boolean;
  }>(
    `SELECT i.id,i.name,i.unit,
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
 WHERE ($1::int[] IS NULL AND (EXISTS (SELECT 1 FROM inventory_movements m WHERE m.item_id=i.id) OR EXISTS (SELECT 1 FROM stock_lots l WHERE l.item_id=i.id)))
    OR i.id=ANY($1::int[])
 ORDER BY i.id`,
    [itemIds ?? null],
  );
  return r.rows;
}
export function reconciled(row: {
  global_qty: string;
  allocated_qty: string;
  source_allocations_complete: boolean;
}) {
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
/** Held inspection quantity remains at its receipt origin until a quarantine
 * disposition retires it. Custody usage/waste/returns cannot spend that reserve. */
export function locationCapacity(
  lot: Lot,
  locationId: string,
  current: readonly { lot_id: string; location_id: string; qty: string }[],
) {
  const at = (id: string) =>
    quantityAtoms(current.find((row) => row.lot_id === lot.id && row.location_id === id)?.qty ?? "0", 3, true);
  const total = at(locationId);
  const reserve = quantityAtoms(lot.unreleased_qty ?? "0", 3, true);
  // Check the receipt origin even when reading/spending another location. A
  // zero/missing origin must not hide held stock that escaped in old data.
  invariant(
    reserve <= at(lot.receipt_location_id),
    "allocation_reconciliation_required",
    "Quarantine reserve exceeds its tracked receipt-origin balance",
  );
  const held = locationId === lot.receipt_location_id ? reserve : 0n;
  return { total, held, available: total - held };
}
export async function verifyLedgerReconciliation(client: DbClient, itemIds: number[]) {
  const rows = await ledgerRows(client, itemIds);
  invariant(
    rows.every(reconciled),
    "legacy_allocation_incomplete",
    "Clinic movements are not fully allocated to lots/locations; reconcile before transfer",
  );
}
export function basePrecision(lot: Lot) {
  const conversion = lot.cost_snapshot.conversion as { basePrecision?: number; baseUnit?: string } | undefined;
  invariant(
    conversion &&
      typeof conversion.basePrecision === "number" &&
      Number.isInteger(conversion.basePrecision) &&
      conversion.basePrecision >= 0 &&
      conversion.basePrecision <= 3 &&
      conversion.baseUnit === lot.unit,
    "unit_precision_unconfirmed",
    "Use the lot's recorded base unit/precision before transferring it",
  );
  return conversion.basePrecision;
}
export function eligible(lot: Lot, today: string) {
  return (
    lot.status === "accepted" &&
    ((lot.expiry_date === null && lot.cost_snapshot.requiresExpiry === false) ||
      (lot.expiry_date !== null && lot.expiry_date >= today))
  );
}
