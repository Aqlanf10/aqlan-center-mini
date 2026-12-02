import type { SessionPayload } from "../auth";
import type { DbClient } from "../db";
import type { InventoryPrincipal } from "./principal";
import { canAccessPatient } from "../patient-access";
import type { CostSnapshot } from "./treatment-cost";
import { proportionalCostMinor } from "./treatment-cost";
import { requireInventoryAction } from "./procurement-store";
import { invariant, quantityAtoms } from "./quantities";
import { requireInventoryIntegration } from "./rollout";

type ValuationReader = (
  client: DbClient,
  lotId: string,
  principal: InventoryPrincipal | null,
  at: string,
) => Promise<{
  native: CostSnapshot | null;
  base: CostSnapshot;
  invoiceIds: string[];
  reason: string | null;
}>;
export async function stockIssueValue(
  client: DbClient,
  session: SessionPayload,
  itemId: number,
  movementId: number,
  readValue: ValuationReader,
  principal: InventoryPrincipal | null = null,
  readMode?: "snapshot",
) {
  requireInventoryIntegration();
  if (readMode === "snapshot") {
    const { readStaffActionOverride } = await import("../staff-access-store");
    invariant(
      (await readStaffActionOverride(session, "inventory.costs.view", client, "snapshot")) ??
        session.role === "admin",
      "operation_forbidden",
      "تحتاج صلاحية عرض تكلفة المخزون.",
    );
  } else
    await requireInventoryAction(
      client,
      { ...session, session },
      "inventory.costs.view",
      session.role === "admin",
    );
  if (principal)
    invariant(
      principal.actorUserId === session.userId && principal.username === session.username,
      "actor_forbidden",
      "تعذّر التحقق من هوية قارئ قيمة الصرف.",
    );
  const issue = (
    await client.query<{
      quantity_state: "estimated" | "confirmed";
      patient_id: number | null;
      qty: string;
      created_at: Date;
      location_id: string;
    }>(
      "SELECT CASE WHEN c.movement_id IS NOT NULL THEN 'confirmed' ELSE i.quantity_state END AS quantity_state,i.location_id,i.patient_id,i.qty::text,m.created_at FROM inventory_stock_issues i JOIN inventory_movements m ON m.id=i.movement_id AND m.item_id=i.item_id LEFT JOIN inventory_stock_confirmations c ON c.movement_id=i.movement_id WHERE i.movement_id=$1 AND i.item_id=$2",
      [movementId, itemId],
    )
  ).rows[0];
  invariant(issue, "not_found", "لم توجد حركة صرف متتبعة بهذه البيانات.");
  const scope = await (await import("./stock-branches")).branchLocationScope(client, session, "read", readMode);
  invariant(
    scope === null || scope.includes(issue.location_id),
    "branch_scope_forbidden",
    "قيمة الصرف خارج نطاق الفرع.",
  );
  if (issue.patient_id)
    invariant(
      await canAccessPatient(session, issue.patient_id, undefined, client, readMode),
      "clinical_context_forbidden",
      "لا تملك صلاحية ملف المريض.",
    );
  const lines = await client.query<{ lot_id: string; qty: string }>(
    "SELECT lot_id,qty::text FROM inventory_movement_allocations WHERE movement_id=$1 ORDER BY lot_id",
    [movementId],
  );
  invariant(
    lines.rows.reduce((sum, row) => sum + quantityAtoms(row.qty), 0n) === quantityAtoms(issue.qty),
    "allocation_reconciliation_required",
    "حركة الصرف تحتاج مطابقة تخصيص دفعاتها.",
  );
  const result = [];
  for (const line of lines.rows) {
    const value = await readValue(client, line.lot_id, principal, issue.created_at.toISOString());
    const extend = (basis: CostSnapshot | null) =>
      !basis
        ? null
        : basis.state === "missing"
          ? { state: basis.state, currency: basis.currency, amountMinor: null, reason: basis.reason }
          : {
              state: basis.state,
              currency: basis.currency,
              amountMinor: proportionalCostMinor(
                basis.amountMinor,
                Number(quantityAtoms(line.qty)),
                basis.pricedQuantityAtoms,
              ),
              sourceId: basis.sourceId,
              pricedQuantityAtoms: basis.pricedQuantityAtoms,
              sourceAmountMinor: basis.amountMinor,
            };
    result.push({
      lotId: line.lot_id,
      quantity: line.qty,
      native: extend(value.native),
      base: extend(value.base),
      invoiceIds: value.invoiceIds,
    });
  }
  return { movementId, itemId, quantity: issue.qty, quantityState: issue.quantity_state, allocations: result };
}
