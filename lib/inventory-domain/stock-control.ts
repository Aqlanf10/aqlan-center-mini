import { createHash, randomUUID } from "node:crypto";
import type { DbClient } from "../db";
import type { SessionPayload } from "../auth";
import { canAccessPatient } from "../patient-access";
import {
  inventoryAllowed,
  requireInventoryActor,
  requireInventoryAction,
  writeInventoryAudit,
} from "./procurement-store";
import { invariant, quantityAtoms, quantityText } from "./quantities";
import { requireInventoryIntegration } from "./rollout";
import { lockStockResetFence, stockSchemaReady, stockUuid } from "./stock-issue";
import {
  balances,
  basePrecision,
  locationCapacity,
  locations,
  lots,
  verifyLedgerReconciliation,
} from "./stock-evidence";

export interface StockControlInput {
  command: "count.open" | "count.finish" | "recall" | "waste.approve" | "waste.execute";
  id?: string;
  lotId: string;
  locationId: string;
  quantity?: string;
  reason?: string;
}
const controls = ["count.open", "count.finish", "recall", "waste.approve", "waste.execute"];

async function countVersion(client: DbClient, lotId: string, locationId: string) {
  // Includes both arrivals and departures even if two opposite movements net to zero.
  const evidence = await client.query<{ kind: string; id: string }>(
    `
    SELECT 'movement' AS kind,id::text FROM inventory_movement_allocations WHERE lot_id=$1 AND location_id=$2
    UNION ALL SELECT 'dispatch',l.id::text FROM inventory_transfer_lines l JOIN inventory_transfers t ON t.id=l.transfer_id
      WHERE l.lot_id=$1 AND $2 IN (t.from_location_id,t.transit_location_id)
    UNION ALL SELECT 'ack',a.acknowledgement_id::text||':'||a.transfer_line_id::text FROM inventory_transfer_ack_lines a JOIN inventory_transfer_lines l ON l.id=a.transfer_line_id
      JOIN inventory_transfers t ON t.id=l.transfer_id WHERE l.lot_id=$1 AND $2 IN(t.to_location_id,t.from_location_id,t.transit_location_id)
    UNION ALL SELECT 'return',id::text FROM custody_usage_events WHERE lot_id=$1 AND kind='returned_to_store' AND $2 IN(location_id,store_location_id)
    UNION ALL SELECT 'recall',lot_id::text FROM inventory_lot_recalls WHERE lot_id=$1
    ORDER BY 1,2`,
    [lotId, locationId],
  );
  return createHash("sha256").update(JSON.stringify(evidence.rows)).digest("hex");
}

export async function controlStock(
  client: DbClient,
  session: SessionPayload,
  itemId: number,
  input: StockControlInput,
) {
  requireInventoryIntegration();
  invariant(await stockSchemaReady(client), "schema_not_ready", "لم تعتمد جداول حركة المخزون بعد.");
  invariant(
    controls.includes(input.command) && stockUuid(input.lotId) && typeof input.locationId === "string",
    "invalid_command",
    "أدخل بيانات الدفعة والمخزن الصحيحة.",
  );
  await lockStockResetFence(client);
  const actor = { ...session, session };
  const action =
    input.command === "recall"
      ? "inventory.stock.recall"
      : input.command === "waste.approve"
        ? "inventory.custody.approve-waste"
        : input.command === "waste.execute"
          ? "inventory.stock.issue"
          : "inventory.stock.count";
  await requireInventoryAction(
    client,
    actor,
    action,
    input.command === "waste.execute"
      ? ["admin", "reception", "doctor"].includes(session.role)
      : session.role === "admin",
  );
  const item = await client.query("SELECT id FROM inventory_items WHERE id=$1 AND is_active FOR UPDATE", [itemId]);
  invariant(item.rowCount, "item_unavailable", "المادة موقوفة أو غير موجودة.");
  const allowed = await (await import("./stock-branches")).branchLocationScope(client, session, "issue");
  const place =
    allowed === null
      ? (await locations(client, [input.locationId]))[0]
      : (
          await client.query<{ id: string; kind: string; is_active: boolean }>(
            "SELECT id,kind,is_active FROM inventory_locations WHERE id=$1 AND id=ANY($2::text[]) FOR SHARE",
            [input.locationId, allowed],
          )
        ).rows[0];
  invariant(place?.is_active && place.kind === "store", "location_forbidden", "اختر مخزناً نشطاً.");
  const lot = (await lots(client, [input.lotId]))[0];
  invariant(lot?.item_id === itemId, "lot_mismatch", "الدفعة لا تخص هذه المادة.");
  const current = await balances(client);
  if (allowed !== null) {
    invariant(
      current.some((row) => row.lot_id === lot.id && row.location_id === place.id),
      "branch_scope_forbidden",
      "لا يوجد دليل للدفعة في مخزن الفرع المحدد.",
    );
    if (input.command === "recall")
      invariant(
        await inventoryAllowed(client, actor, "inventory.stock.aggregate", session.role === "admin"),
        "branch_scope_forbidden",
        "الاستدعاء الشامل لمواقع دفعة مشتركة يحتاج صلاحية تجميع الفروع.",
      );
  }
  const capacity = locationCapacity(lot, place.id, current);
  const precision = basePrecision(lot);
  await verifyLedgerReconciliation(client, [itemId]);
  if (input.command !== "count.open")
    invariant(
      typeof input.reason === "string" && input.reason.trim().length > 0 && input.reason.length <= 1200,
      "reason_required",
      "أدخل السبب الموثق.",
    );
  if (input.command === "recall") {
    const before = (
      await client.query<{ reason: string; actor_id: number }>(
        "SELECT reason,actor_id FROM inventory_lot_recalls WHERE lot_id=$1",
        [lot.id],
      )
    ).rows[0];
    if (before) {
      invariant(
        before.reason === input.reason && before.actor_id === session.userId,
        "already_recalled",
        "تم استدعاء الدفعة سابقاً.",
      );
      return { lotId: lot.id, status: "recalled" };
    }
    const descendants = await client.query<{ id: string; item_id: number }>(
      `WITH RECURSIVE affected(id,item_id) AS (
      SELECT id,item_id FROM stock_lots WHERE id=$1 UNION
      SELECT child.id,child.item_id FROM affected a JOIN inventory_package_openings o ON o.lot_id=a.id
      JOIN inventory_kit_components k ON k.opening_id=o.id JOIN stock_lots child ON child.kit_component_id=k.id
    ) SELECT * FROM affected ORDER BY item_id,id`,
      [lot.id],
    );
    const children = [...new Set(descendants.rows.map((row) => row.item_id))];
    await client.query("SELECT id FROM inventory_items WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE NOWAIT", [
      children,
    ]);
    // A component may have been decomposed while its parent was being acquired.
    // All participating item locks are held or the command retries in a fresh transaction.
    const newChildren = await client.query(
      `SELECT 1 FROM inventory_package_openings o JOIN inventory_kit_components k ON k.opening_id=o.id
      JOIN stock_lots l ON l.kit_component_id=k.id WHERE o.lot_id=ANY($1::uuid[]) AND NOT l.id=ANY($1::uuid[]) LIMIT 1`,
      [descendants.rows.map((row) => row.id)],
    );
    invariant(!newChildren.rowCount, "stale_recall", "تغيّرت مكونات الدفعة. أعد تنفيذ الاستدعاء.");
    for (const descendant of descendants.rows)
      await client.query(
        "INSERT INTO inventory_lot_recalls(lot_id,reason,actor_id,source_lot_id) VALUES($1,$2,$3,$4) ON CONFLICT(lot_id) DO NOTHING",
        [descendant.id, input.reason, session.userId, lot.id],
      );
    await writeInventoryAudit(client, actor, "inventory_lot", lot.id, "recall", {
      lotId: lot.id,
      itemId,
      reason: input.reason,
    });
    return { lotId: lot.id, status: "recalled" };
  }
  invariant(stockUuid(input.id), "invalid_document_id", "يلزم معرف مستند صالح.");
  if (input.command === "count.open") {
    const prior = (
      await client.query<{ lot_id: string; location_id: string; actor_id: number; baseline: string }>(
        "SELECT * FROM inventory_store_counts WHERE id=$1",
        [input.id],
      )
    ).rows[0];
    if (prior) {
      invariant(
        prior.lot_id === lot.id && prior.location_id === place.id && prior.actor_id === session.userId,
        "count_conflict",
        "مستند الجرد مستخدم.",
      );
      return { id: input.id, baseline: prior.baseline };
    }
    const baseline = quantityText(capacity.total);
    const version = await countVersion(client, lot.id, place.id);
    await client.query(
      "INSERT INTO inventory_store_counts(id,lot_id,location_id,baseline,evidence_version,actor_id) VALUES($1,$2,$3,$4,$5,$6)",
      [input.id, lot.id, place.id, baseline, version, session.userId],
    );
    await writeInventoryAudit(client, actor, "inventory_store_count", input.id, "count_open", {
      lotId: lot.id,
      locationId: place.id,
      baseline,
    });
    return { id: input.id, baseline };
  }
  const atoms = quantityAtoms(input.quantity, precision, input.command === "count.finish");
  const qty = quantityText(atoms);
  if (input.command === "waste.approve") {
    const existing = (
      await client.query<{
        lot_id: string;
        location_id: string;
        qty: string;
        reason: string;
        approved_by: number;
      }>("SELECT * FROM inventory_store_waste_approvals WHERE id=$1", [input.id])
    ).rows[0];
    if (existing) {
      invariant(
        existing.lot_id === lot.id &&
          existing.location_id === place.id &&
          quantityAtoms(existing.qty) === atoms &&
          existing.approved_by === actor.userId &&
          existing.reason === input.reason,
        "waste_conflict",
        "استخدم معرف اعتماد مستقل.",
      );
      return { id: input.id, status: "approved" };
    }
    invariant(
      atoms <= capacity.available,
      "insufficient_location_stock",
      "الكمية أكبر من المتاح في الدفعة المحددة.",
    );
    await client.query(
      "INSERT INTO inventory_store_waste_approvals(id,lot_id,location_id,qty,reason,approved_by) VALUES($1,$2,$3,$4,$5,$6)",
      [input.id, lot.id, place.id, qty, input.reason, actor.userId],
    );
    await writeInventoryAudit(client, actor, "inventory_store_waste", input.id, "approve", {
      lotId: lot.id,
      locationId: place.id,
      quantity: qty,
      reason: input.reason,
    });
    return { id: input.id, status: "approved" };
  }
  let delta: bigint;
  if (input.command === "waste.execute") {
    const approval = (
      await client.query<{
        lot_id: string;
        location_id: string;
        qty: string;
        approved_by: number;
        role: string;
        username: string;
      }>(
        "SELECT a.*,u.role,u.username FROM inventory_store_waste_approvals a JOIN users u ON u.id=a.approved_by AND u.is_active WHERE a.id=$1 FOR SHARE OF u",
        [input.id],
      )
    ).rows[0];
    invariant(
      approval &&
        approval.lot_id === lot.id &&
        approval.location_id === place.id &&
        quantityAtoms(approval.qty) === atoms &&
        approval.approved_by !== session.userId,
      "invalid_waste_approval",
      "يلزم اعتماد مستقل لنفس الدفعة والمخزن والكمية.",
    );
    await requireInventoryAction(
      client,
      { userId: approval.approved_by, role: approval.role, username: approval.username },
      "inventory.custody.approve-waste",
      approval.role === "admin",
    );
    const prior = (
      await client.query<{ movement_id: number; actor_id: number; reason: string }>(
        "SELECT * FROM inventory_store_waste_results WHERE approval_id=$1",
        [input.id],
      )
    ).rows[0];
    if (prior) {
      invariant(
        prior.actor_id === actor.userId && prior.reason === input.reason,
        "waste_conflict",
        "تم تنفيذ الاعتماد سابقاً.",
      );
      return { id: input.id, movementId: prior.movement_id };
    }
    invariant(
      atoms <= capacity.available,
      "insufficient_location_stock",
      "المتوفر في هذه الدفعة لا يكفي للإتلاف.",
    );
    delta = -atoms;
  } else {
    const count = (
      await client.query<{ lot_id: string; location_id: string; evidence_version: string }>(
        "SELECT * FROM inventory_store_counts WHERE id=$1",
        [input.id],
      )
    ).rows[0];
    invariant(
      count && count.lot_id === lot.id && count.location_id === place.id,
      "count_mismatch",
      "سجل الجرد لا يخص الدفعة والموقع.",
    );
    const prior = (
      await client.query<{ counted: string; reason: string; movement_id: number | null; actor_id: number }>(
        "SELECT * FROM inventory_store_count_results WHERE count_id=$1",
        [input.id],
      )
    ).rows[0];
    if (prior) {
      invariant(
        prior.actor_id === actor.userId &&
          quantityAtoms(prior.counted, precision, true) === atoms &&
          prior.reason === input.reason,
        "count_conflict",
        "تم إنهاء الجرد بقيمة أخرى.",
      );
      return { id: input.id, movementId: prior.movement_id };
    }
    invariant(
      count.evidence_version === (await countVersion(client, lot.id, place.id)),
      "stale_count",
      "حدثت حركة أثناء العد. ابدأ جرداً جديداً قبل تثبيت الفرق.",
    );
    invariant(atoms >= capacity.held, "quarantine_reserve", "لا يمكن تغيير كمية محجورة عن طريق تسوية الجرد.");
    delta = atoms - capacity.total;
  }
  let movementId: number | null = null;
  if (delta !== 0n) {
    const absolute = quantityText(delta < 0n ? -delta : delta);
    const waste = input.command === "waste.execute";
    const signed = delta < 0n && !waste ? "-" + absolute : absolute;
    const movement = await client.query<{ id: number }>(
      "INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id",
      [itemId, waste ? "out" : "adjust", signed, input.reason, session.username],
    );
    movementId = movement.rows[0].id;
    await client.query(
      "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), movementId, lot.id, place.id, absolute],
    );
  }
  if (input.command === "waste.execute")
    await client.query(
      "INSERT INTO inventory_store_waste_results(approval_id,movement_id,actor_id,reason) VALUES($1,$2,$3,$4)",
      [input.id, movementId, actor.userId, input.reason],
    );
  else
    await client.query(
      "INSERT INTO inventory_store_count_results(count_id,counted,reason,movement_id,actor_id) VALUES($1,$2,$3,$4,$5)",
      [input.id, qty, input.reason, movementId, actor.userId],
    );
  await writeInventoryAudit(client, actor, "inventory_stock_control", input.id, input.command, {
    lotId: lot.id,
    locationId: place.id,
    quantity: qty,
    reason: input.reason,
    movementId,
  });
  return { id: input.id, movementId };
}

export async function readStockControl(client: DbClient, session: SessionPayload, itemId: number) {
  requireInventoryIntegration();
  invariant(await stockSchemaReady(client), "schema_not_ready", "لم تعتمد جداول حركة المخزون بعد.");
  const actor = { ...session, session };
  await requireInventoryActor(client, actor);
  const canTrace = await inventoryAllowed(client, actor, "inventory.stock.recall", session.role === "admin");
  const canDecompose =
    (await inventoryAllowed(client, actor, "inventory.stock.decompose", session.role === "admin")) &&
    (await inventoryAllowed(client, actor, "inventory.costs.view", session.role === "admin"));
  const canCount = await inventoryAllowed(client, actor, "inventory.stock.count", session.role === "admin");
  const canApproveWaste = await inventoryAllowed(
    client,
    actor,
    "inventory.custody.approve-waste",
    session.role === "admin",
  );
  const canIssue = await inventoryAllowed(
    client,
    actor,
    "inventory.stock.issue",
    ["admin", "doctor", "reception"].includes(session.role),
  );
  invariant(
    canTrace || canCount || canApproveWaste || canIssue,
    "operation_forbidden",
    "لا تملك صلاحية عرض دفعات المادة.",
  );

  const stock = await client.query<{
    id: string;
    lot_code: string | null;
    expiry_date: string | null;
    recalled: boolean;
    legacy: boolean;
  }>(
    `SELECT l.id,l.lot_code,l.expiry_date::text,r.lot_id IS NOT NULL AS recalled,l.receipt_line_id IS NULL AND l.kit_component_id IS NULL AS legacy
       FROM stock_lots l LEFT JOIN inventory_lot_recalls r ON r.lot_id=l.id WHERE l.item_id=$1 ORDER BY l.movement_id`,
    [itemId],
  );
  const trace = await client.query<{
    lot_id: string;
    movement_id: number;
    location_id: string;
    qty: string;
    kind: string;
    patient_id: number | null;
    visit_id: number | null;
  }>(
    `SELECT a.lot_id,a.movement_id,a.location_id,a.qty::text,m.kind,COALESCE(m.patient_id,CASE WHEN u.patient_id ~ '^[0-9]{1,9}$' THEN u.patient_id::int END) AS patient_id,
       COALESCE(m.visit_id,CASE WHEN u.visit_id ~ '^[0-9]{1,9}$' THEN u.visit_id::int END) AS visit_id
       FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id
       LEFT JOIN custody_usage_events u ON u.movement_id=m.id WHERE m.item_id=$1 ORDER BY m.id,a.lot_id`,
    [itemId],
  );
  const events = [];
  for (const row of canTrace ? trace.rows : []) {
    const clinical =
      row.patient_id != null && (await canAccessPatient(session, row.patient_id, undefined, client));
    events.push({
      ...row,
      patient_id: clinical ? row.patient_id : null,
      visit_id: clinical ? row.visit_id : null,
    });
  }
  const current = await balances(client);
  const scoped = await (await import("./stock-branches")).branchLocationScope(client, session, "read");
  const branchTables = await (await import("./stock-branches")).branchSchemaPresent(client);
  const knownBranch = branchTables ? " OR branch_key IN (SELECT branch_key FROM inventory_branch_sites)" : "";
  const places =
    scoped === null
      ? (
          await client.query<{ id: string; label: string }>(
            `SELECT id,label FROM inventory_locations WHERE is_active AND kind='store' AND (branch_key='clinic'${knownBranch}) ORDER BY id`,
          )
        ).rows
      : (
          await client.query<{ id: string; label: string }>(
            "SELECT id,label FROM inventory_locations WHERE is_active AND kind='store' AND id=ANY($1::text[]) ORDER BY id",
            [scoped],
          )
        ).rows;
  const visibleLots = new Set(stock.rows.map((row) => row.id));
  const incomplete = (
    await client.query(
      "SELECT 1 FROM inventory_movements m WHERE m.item_id=$1 AND abs(m.qty)<>(SELECT coalesce(sum(qty),0) FROM inventory_movement_allocations WHERE movement_id=m.id) LIMIT 1",
      [itemId],
    )
  ).rowCount;
  const storeIds = new Set(places.map((place) => place.id));
  const visible =
    scoped === null
      ? stock.rows
      : stock.rows.filter((lot) => current.some((row) => row.lot_id === lot.id && storeIds.has(row.location_id)));
  const scopedEvents = scoped === null ? events : events.filter((row) => storeIds.has(row.location_id));
  return {
    canTrace,
    canDecompose,
    canCount,
    canApproveWaste,
    canIssue,
    lots: visible,
    locations: places.map((place) => ({ id: place.id, label: place.label })),
    balances: current.filter((row) => visibleLots.has(row.lot_id) && storeIds.has(row.location_id)),
    movements: scopedEvents,
    historicalTraceIncomplete: (scoped === null && !!incomplete) || visible.some((lot) => lot.legacy),
  };
}
