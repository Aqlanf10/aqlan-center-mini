import { randomUUID } from "node:crypto";
import type { SessionPayload } from "../auth";
import type { DbClient } from "../db";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import { clinicDateString } from "../schedule";
import { requireInventoryAction, writeInventoryAudit } from "./procurement-store";
import { payloadIdentity } from "./procurement";
import {
  balances,
  basePrecision,
  eligible,
  locationCapacity,
  locations,
  lots,
  verifyLedgerReconciliation,
} from "./stock-evidence";
import { lockStockResetFence, stockSchemaReady, stockUuid } from "./stock-issue";
import { invariant, quantityAtoms, quantityText } from "./quantities";
import { inventoryValuation } from "./valuation";
import type { MovementKind } from "../inventory";
import { requireInventoryIntegration } from "./rollout";

interface ComponentInput {
  itemId: number;
  unitVersion: number;
  quantity: string;
  valueMinor: number;
  lotCode: string;
  expiryDate: string;
}
export interface StockKitInput {
  command: "package.open" | "kit.decompose";
  id: string;
  lotId: string;
  locationId: string;
  quantity: string;
  packageRef: string;
  reason: string;
  components?: ComponentInput[];
}

export async function recordStockKit(
  client: DbClient,
  session: SessionPayload,
  itemId: number,
  input: StockKitInput,
) {
  requireInventoryIntegration();
  invariant(await stockSchemaReady(client), "schema_not_ready", "لم تعتمد جداول الحركات المتتبعة.");
  await lockStockResetFence(client);
  const actor = { ...session, session };
  await requireInventoryAction(
    client,
    actor,
    input.command === "package.open" ? "inventory.stock.issue" : "inventory.stock.decompose",
    input.command === "package.open"
      ? ["admin", "doctor", "reception"].includes(session.role)
      : session.role === "admin",
  );
  if (input.command === "kit.decompose")
    await requireInventoryAction(client, actor, "inventory.costs.view", session.role === "admin");
  invariant(
    stockUuid(input.id) &&
      stockUuid(input.lotId) &&
      typeof input.packageRef === "string" &&
      input.packageRef.trim().length > 0 &&
      input.packageRef.length <= 120 &&
      typeof input.reason === "string" &&
      input.reason.trim().length > 0 &&
      input.reason.length <= 1200,
    "invalid_package",
    "أدخل مرجع العبوة والسبب والدفعة.",
  );
  const components = input.command === "kit.decompose" ? input.components : [];
  invariant(
    Array.isArray(components) &&
      components.length <= 60 &&
      (input.command === "package.open" || components.length >= 2),
    "unknown_kit_contents",
    "سجّل مكونات الطقم الفعلية وكمياتها وقيمها.",
  );
  for (const row of components)
    invariant(
      row &&
        Number.isSafeInteger(row.itemId) &&
        row.itemId > 0 &&
        row.itemId !== itemId &&
        Number.isSafeInteger(row.unitVersion) &&
        row.unitVersion > 0 &&
        Number.isSafeInteger(row.valueMinor) &&
        row.valueMinor >= 0 &&
        typeof row.lotCode === "string" &&
        row.lotCode.trim().length > 0 &&
        row.lotCode.length <= 120 &&
        typeof row.expiryDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.expiryDate),
      "unknown_kit_contents",
      "بيانات دفعة المكوّن أو قيمته غير مكتملة.",
    );
  const ids = [itemId, ...components.map((row) => row.itemId)].sort((a, b) => a - b);
  invariant(new Set(ids).size === ids.length, "duplicate_component", "اجمع الكمية لكل مقاس وصنف قبل تفكيك الطقم.");
  const locked = await client.query(
    "SELECT id FROM inventory_items WHERE id=ANY($1::int[]) AND is_active ORDER BY id FOR UPDATE",
    [ids],
  );
  invariant(locked.rows.length === ids.length, "item_unavailable", "إحدى مواد المستند غير متاحة.");
  const scope = await (await import("./stock-branches")).branchLocationScope(client, session, "issue");
  const place =
    scope === null
      ? (await locations(client, [input.locationId]))[0]
      : (
          await client.query<{ id: string; kind: string; is_active: boolean }>(
            "SELECT id,kind,is_active FROM inventory_locations WHERE id=$1 AND id=ANY($2::text[]) FOR SHARE",
            [input.locationId, scope],
          )
        ).rows[0];
  const lot = (await lots(client, [input.lotId]))[0];
  invariant(
    place?.is_active && place.kind === "store" && lot?.item_id === itemId,
    "lot_mismatch",
    "الدفعة أو مخزن المصدر غير صحيح.",
  );
  const atoms = quantityAtoms(input.quantity, basePrecision(lot)),
    qty = quantityText(atoms);
  const open = (
    await client.query<{
      opening_qty: string;
      lot_id: string;
      location_id: string;
      package_ref: string;
      reason: string;
      actor_id: number;
    }>("SELECT * FROM inventory_package_openings WHERE id=$1 FOR SHARE", [input.id])
  ).rows[0];
  if (open)
    invariant(
      open.lot_id === lot.id &&
        open.location_id === place.id &&
        open.package_ref === input.packageRef &&
        quantityAtoms(open.opening_qty) === atoms,
      "package_identity_conflict",
      "مستند فتح العبوة مرتبط بكمية أو دفعة أخرى.",
    );
  if (input.command === "package.open" && open) {
    invariant(
      open.actor_id === actor.userId && open.reason === input.reason,
      "package_identity_conflict",
      "مستند فتح العبوة مستخدم.",
    );
    return { id: input.id, stockMovementCount: 0 };
  }
  const prior = (
    await client.query<{ document: unknown; output_ids: number[]; source_movement_id: number }>(
      "SELECT document,output_ids,source_movement_id FROM inventory_kit_decompositions WHERE opening_id=$1",
      [input.id],
    )
  ).rows[0];
  if (prior) {
    invariant(
      payloadIdentity(prior.document) === payloadIdentity(input),
      "kit_already_decomposed",
      "سبق تفكيك هذه العبوة ببيانات أخرى.",
    );
    return { id: input.id, sourceMovementId: prior.source_movement_id, outputs: prior.output_ids };
  }
  await verifyLedgerReconciliation(client, ids);
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const capacity = locationCapacity(lot, place.id, await balances(client));
  invariant(
    eligible(lot, today) && capacity.available >= atoms,
    "package_unavailable",
    "الدفعة موقوفة أو الكمية المتاحة لا تكفي.",
  );
  if (input.command === "package.open") {
    const repeated = await client.query(
      "SELECT 1 FROM inventory_package_openings WHERE lot_id=$1 AND package_ref=$2",
      [lot.id, input.packageRef],
    );
    invariant(!repeated.rowCount, "package_already_open", "تم فتح هذه العبوة سابقاً.");
    await client.query(
      "INSERT INTO inventory_package_openings(id,lot_id,location_id,package_ref,opening_qty,reason,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [input.id, lot.id, place.id, input.packageRef, qty, input.reason, session.userId],
    );
    await writeInventoryAudit(client, actor, "inventory_package", input.id, "open", {
      itemId,
      lotId: lot.id,
      quantity: qty,
      reason: input.reason,
    });
    return { id: input.id, stockMovementCount: 0 };
  }
  invariant(open, "package_not_open", "سجّل فتح نفس العبوة قبل تفكيكها.");
  await requireInventoryAction(client, actor, "inventory.costs.view", session.role === "admin");
  const history = await client.query<{
    kind: MovementKind;
    qty: string;
    unit_cost_minor: string | null;
    is_return: boolean;
  }>(
    "SELECT kind,qty::text,unit_cost_minor::text,is_return FROM inventory_movements WHERE item_id=$1 ORDER BY id",
    [itemId],
  );
  const costed = history.rows.map((row) => ({
    kind: row.kind,
    qty: Number(row.qty),
    unitCostMinor: row.unit_cost_minor == null ? null : Number(row.unit_cost_minor),
    isReturn: row.is_return,
  }));
  const before = inventoryValuation(costed);
  const after = inventoryValuation([
    ...costed,
    { kind: "out", qty: Number(qty), unitCostMinor: null, isReturn: false },
  ]);
  invariant(
    before.costStatus === "known" &&
      after.costStatus === "known" &&
      before.valueMinor != null &&
      after.valueMinor != null,
    "kit_value_unproven",
    "قيمة المخزون الأصلية تحتاج تسوية موثقة قبل تفكيك الطقم.",
  );
  const issueValue = before.valueMinor - after.valueMinor;
  invariant(
    components.reduce((sum, row) => sum + BigInt(row.valueMinor), 0n) === BigInt(issueValue),
    "kit_value_mismatch",
    "يجب أن يساوي مجموع قيم المكونات قيمة الطقم في المخزون.",
  );
  const validated = [];
  for (const row of components) {
    const version = (
      await client.query<{ base_unit: string; base_precision: number; unit: string }>(
        "SELECT u.base_unit,u.base_precision,i.unit FROM inventory_item_unit_versions u JOIN inventory_items i ON i.id=u.item_id WHERE u.item_id=$1 AND u.version=$2",
        [row.itemId, row.unitVersion],
      )
    ).rows[0];
    invariant(
      version && version.unit === version.base_unit,
      "unit_precision_unconfirmed",
      "ثبّت تعريف الوحدة المستخدمة لكل مكوّن.",
    );
    const amount = quantityAtoms(row.quantity, version.base_precision),
      minor = BigInt(row.valueMinor) * 1000n;
    invariant(
      minor % amount === 0n && minor / amount <= BigInt(Number.MAX_SAFE_INTEGER),
      "component_fractional_valuation",
      "لا يمكن إثبات قيمة المكوّن في دفتر المتوسط الحالي بهذه الدقة. راجع توزيع القيمة دون تقريب.",
    );
    const parsed = new Date(row.expiryDate + "T00:00:00Z");
    invariant(
      Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().startsWith(row.expiryDate) &&
        row.expiryDate >= today &&
        (!lot.expiry_date || row.expiryDate <= lot.expiry_date),
      "invalid_component_expiry",
      "تحقق من صلاحية المكوّن وصلاحية دفعة المصدر.",
    );
    validated.push({
      row,
      quantity: quantityText(amount),
      unitCost: Number(minor / amount),
      unit: version.unit,
      precision: version.base_precision,
    });
  }
  const sourceMovement = (
    await client.query<{ id: number }>(
      "INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by) VALUES($1,'out',$2,$3,$4) RETURNING id",
      [itemId, qty, "تفكيك طقم " + input.packageRef, session.username],
    )
  ).rows[0].id;
  await client.query(
    "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), sourceMovement, lot.id, place.id, qty],
  );
  const outputs: number[] = [];
  for (const { row, quantity, unitCost, unit, precision } of validated) {
    const id = randomUUID(),
      componentId = randomUUID();
    const incoming = (
      await client.query<{ id: number }>(
        "INSERT INTO inventory_movements(item_id,kind,qty,unit_cost_minor,expiry_date,reason,created_by) VALUES($1,'in',$2,$3,$4,$5,$6) RETURNING id",
        [row.itemId, quantity, unitCost, row.expiryDate, "مكوّن الطقم " + input.packageRef, session.username],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO inventory_kit_components(id,opening_id,source_movement_id,output_movement_id,item_id,quantity,value_minor) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [componentId, input.id, sourceMovement, incoming, row.itemId, quantity, row.valueMinor],
    );
    await client.query(
      `INSERT INTO stock_lots(id,kit_component_id,item_id,location_id,movement_id,lot_code,expiry_date,status,cost_status,cost_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,'accepted','known',$8)`,
      [
        id,
        componentId,
        row.itemId,
        place.id,
        incoming,
        row.lotCode,
        row.expiryDate,
        JSON.stringify({
          source: "kit_decomposition",
          sourceLotId: lot.id,
          sourceMovementId: sourceMovement,
          componentId,
          requiresExpiry: true,
          currency: "YER",
          unitCostMinor: unitCost,
          valueMinor: row.valueMinor,
          conversion: {
            itemId: row.itemId,
            version: row.unitVersion,
            enteredUnit: unit,
            baseUnit: unit,
            baseUnitsPerEnteredUnit: "1",
            basePrecision: precision,
            enteredPrecision: precision,
          },
        }),
      ],
    );
    await client.query(
      "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), incoming, id, place.id, quantity],
    );
    outputs.push(incoming);
  }
  await client.query(
    "INSERT INTO inventory_kit_decompositions(opening_id,source_movement_id,source_value_minor,output_ids,actor_id,document) VALUES($1,$2,$3,$4,$5,$6)",
    [input.id, sourceMovement, issueValue, outputs, session.userId, JSON.stringify(input)],
  );
  await writeInventoryAudit(client, actor, "inventory_kit", input.id, "decompose", {
    itemId,
    lotId: lot.id,
    sourceMovement,
    outputs,
  });
  return { id: input.id, sourceMovementId: sourceMovement, outputs };
}
