import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { canManageInventory } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { staffActionAllowed } from "@/lib/staff-action-access";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "سجّل الدخول." }, { status: 401 });
  if (!await staffActionAllowed(session, "inventory.purchase-receipts.view", canManageInventory(session.role))) {
    return NextResponse.json({ message: "لا تملك صلاحية عرض مشتريات المخزون." }, { status: 403 });
  }
  // Purchase keys, actor identities, prices, payables and patient-linked consumption
  // belong to other operations. The immutable committed receipt identifies a purchase.
  const { rows } = await getPool().query(`SELECT m.id AS "movementId", i.name, i.unit, m.qty::text AS quantity,
      m.created_at AS "receivedAt" FROM inventory_purchase_receipts r
    JOIN inventory_movements m ON m.id = r.movement_id JOIN inventory_items i ON i.id = m.item_id
    WHERE r.outcome = 'committed' ORDER BY m.created_at DESC, m.id DESC LIMIT 100`);
  return NextResponse.json({ receipts: rows });
}
