import type { SessionPayload } from "../auth";
import type { DbClient } from "../db";
import { expiryState, stockStatus } from "../inventory";
import { balances, lots } from "./stock-evidence";
import { branchLocationScope } from "./stock-branches";
import { quantityAtoms, quantityText } from "./quantities";

export async function branchOverview(client: DbClient, session: SessionPayload, today: string) {
  const scoped = await branchLocationScope(client, session, "read");
  if (scoped === null) return null;
  const ids = new Set(scoped);
  const current = (await balances(client)).filter((row) => ids.has(row.location_id) && Number(row.qty) > 0);
  const lotRows = await lots(client, [...new Set(current.map((row) => row.lot_id))]);
  const lotsById = new Map(lotRows.map((lot) => [lot.id, lot]));
  const quantities = new Map<number, bigint>();
  const expired: { itemId: number; itemName: string; batchId: number; expiryDate: string; remaining: number }[] =
      [],
    soon: typeof expired = [];
  const refs = await client.query<{ id: string; movement_id: number }>(
    "SELECT id,movement_id FROM stock_lots WHERE id=ANY($1::uuid[])",
    [lotRows.map((row) => row.id)],
  );
  const movement = new Map(refs.rows.map((row) => [row.id, row.movement_id]));
  const totalsByLot = new Map<string, bigint>();
  for (const row of current)
    totalsByLot.set(row.lot_id, (totalsByLot.get(row.lot_id) ?? 0n) + quantityAtoms(row.qty));
  for (const [id, qty] of totalsByLot) {
    const lot = lotsById.get(id)!;
    quantities.set(lot.item_id, (quantities.get(lot.item_id) ?? 0n) + qty);
    if (lot.expiry_date) {
      const state = expiryState(lot.expiry_date, today);
      const alert = {
        itemId: lot.item_id,
        itemName: lot.name,
        batchId: movement.get(id)!,
        expiryDate: lot.expiry_date,
        remaining: Number(quantityText(qty)),
      };
      if (state === "expired") expired.push(alert);
      if (state === "soon") soon.push(alert);
    }
  }
  const source = await client.query<{
    id: number;
    name: string;
    category: string;
    unit: string;
    min_level: string;
    is_active: boolean;
    note: string | null;
    created_by: string;
    created_at: Date;
  }>(
    "SELECT id,name,category,unit,min_level,is_active,note,created_by,created_at FROM inventory_items ORDER BY is_active DESC,name,id",
  );
  const items = source.rows.map((row) => {
    const balance = Number(quantityText(quantities.get(row.id) ?? 0n)),
      minLevel = Number(row.min_level);
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      unit: row.unit,
      minLevel,
      isActive: row.is_active,
      note: row.note,
      createdBy: row.created_by,
      createdAt: row.created_at,
      balance,
      status: stockStatus(balance, minLevel),
    };
  });
  return {
    items,
    alerts: {
      lowItems: items
        .filter((row) => row.isActive && row.status !== "ok")
        .map(({ id, name, balance, minLevel, status }) => ({ id, name, balance, minLevel, status })),
      expired,
      soon,
    },
  };
}

export async function branchItemDetail(client: DbClient, session: SessionPayload, itemId: number, today: string) {
  const overview = await branchOverview(client, session, today);
  if (!overview) return null;
  const item = overview.items.find((row) => row.id === itemId);
  if (!item) return { item: null };
  const scope = await branchLocationScope(client, session, "read");
  if (!scope) return null;
  const positions = (await balances(client)).filter((row) => scope.includes(row.location_id));
  const qty = new Map<string, bigint>();
  for (const row of positions) qty.set(row.lot_id, (qty.get(row.lot_id) ?? 0n) + quantityAtoms(row.qty, 3, true));
  const selected = await client.query<{
    id: string;
    movement_id: number;
    expiry_date: string | null;
    incoming: string;
  }>(
    `
    SELECT l.id,l.movement_id,l.expiry_date::text,
     (COALESCE((SELECT SUM(a.qty) FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id
       WHERE a.lot_id=l.id AND a.location_id=ANY($2::text[]) AND (m.kind='in' OR m.kind='adjust' AND m.qty>0)),0)
      + COALESCE((SELECT SUM(a.accepted_qty) FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines tl ON tl.id=a.transfer_line_id
        JOIN inventory_transfers t ON t.id=tl.transfer_id WHERE tl.lot_id=l.id AND t.to_location_id=ANY($2::text[])),0)
      + COALESCE((SELECT SUM(a.returned_qty) FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines tl ON tl.id=a.transfer_line_id
        JOIN inventory_transfers t ON t.id=tl.transfer_id WHERE tl.lot_id=l.id AND t.from_location_id=ANY($2::text[])),0)
      + COALESCE((SELECT SUM(u.qty) FROM custody_usage_events u WHERE u.lot_id=l.id AND u.kind='returned_to_store' AND u.store_location_id=ANY($2::text[])),0)
      + COALESCE((SELECT SUM(tl.qty) FROM inventory_transfer_lines tl JOIN inventory_transfers t ON t.id=tl.transfer_id
        WHERE tl.lot_id=l.id AND t.transit_location_id=ANY($2::text[])),0))::text AS incoming
    FROM stock_lots l WHERE l.item_id=$1 AND l.id=ANY($3::uuid[]) ORDER BY expiry_date NULLS LAST,movement_id`,
    [itemId, scope, [...qty.keys()]],
  );
  const movements = (
    await client.query<{
      id: number;
      itemId: number;
      kind: "in" | "out" | "adjust";
      qty: number;
      expiryDate: string | null;
      reason: string | null;
      visitId: number | null;
      createdBy: string;
      createdAt: Date;
      isReturn: boolean;
    }>(
      `
    SELECT m.id,m.item_id AS "itemId",m.kind, (SUM(a.qty)*CASE WHEN m.kind='adjust' AND m.qty<0 THEN -1 ELSE 1 END)::float8 AS qty,
     m.expiry_date::text AS "expiryDate",m.reason,m.visit_id AS "visitId",m.created_by AS "createdBy",m.created_at AS "createdAt",m.is_return AS "isReturn"
    FROM inventory_movements m JOIN inventory_movement_allocations a ON a.movement_id=m.id WHERE m.item_id=$1 AND a.location_id=ANY($2::text[])
    GROUP BY m.id ORDER BY m.id DESC LIMIT 200`,
      [itemId, scope],
    )
  ).rows;
  return {
    item,
    movements,
    batches: {
      batches: selected.rows.map((row) => ({
        id: row.movement_id,
        expiryDate: row.expiry_date,
        inQty: Number(row.incoming),
        remaining: Number(quantityText(qty.get(row.id) ?? 0n)),
      })),
      adjustTotal: 0,
    },
    scopedLocations: true,
  };
}
