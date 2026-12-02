import { randomUUID } from "node:crypto";
import type { SessionPayload } from "../auth";
import { PURCHASE_RESET_FENCE } from "../clinic-reset";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import type { DbClient } from "../db";
import { canAccessPatient } from "../patient-access";
import { clinicDateString } from "../schedule";
import { InventoryTrackingRequired } from "./legacy-write-guard";
import { planValidLotIssue, type LotAvailability } from "./lots";
import { requireInventoryAction, writeInventoryAudit } from "./procurement-store";
import { invariant, quantityAtoms, quantityText } from "./quantities";
import {
  balances,
  basePrecision,
  locationCapacity,
  locations,
  lots,
  verifyLedgerReconciliation,
} from "./stock-evidence";

export interface StockIssueInput {
  itemId: number;
  quantity: string;
  patientId?: number | null;
  visitId?: number | null;
  serviceId?: number | null;
  locationId?: string | null;
  requestId?: string | null;
  reason: string | null;
  additional?: boolean;
  session?: SessionPayload;
  automatic?: boolean;
}
export const stockUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function stockSchemaReady(client: Pick<DbClient, "query">) {
  return (
    (
      await client.query<{ ready: boolean }>(
        "SELECT to_regclass('public.inventory_stock_issues') IS NOT NULL AND to_regclass('public.inventory_transfers') IS NOT NULL AS ready",
      )
    ).rows[0]?.ready === true
  );
}

export interface StockProcedureSource {
  visit_procedure_id: number;
  plan_item_id: number | null;
  plan_id: number | null;
  clinical_case_id: number | null;
  tooth_code: number | null;
  doctor_party_id: number | null;
  qty: string;
}

export async function saveProcedureSources(
  client: DbClient,
  movementId: number,
  rows: readonly StockProcedureSource[],
) {
  for (const row of rows)
    await client.query(
      `INSERT INTO inventory_stock_procedure_sources
    (movement_id,visit_procedure_id,plan_item_id,plan_id,clinical_case_id,doctor_party_id,tooth_code,qty)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        movementId,
        row.visit_procedure_id,
        row.plan_item_id,
        row.plan_id,
        row.clinical_case_id,
        row.doctor_party_id,
        row.tooth_code,
        row.qty,
      ],
    );
}

async function assertProcedureScope(client: DbClient, movementId: number, rows: readonly StockProcedureSource[]) {
  const recorded = await client.query<StockProcedureSource>(
    "SELECT * FROM inventory_stock_procedure_sources WHERE movement_id=$1 ORDER BY visit_procedure_id",
    [movementId],
  );
  const signature = (source: StockProcedureSource) =>
    JSON.stringify([
      source.plan_item_id,
      source.plan_id,
      source.clinical_case_id,
      source.doctor_party_id,
      source.tooth_code,
      quantityText(quantityAtoms(source.qty)),
    ]);
  invariant(
    JSON.stringify(recorded.rows.map(signature).sort()) === JSON.stringify(rows.map(signature).sort()),
    "clinical_source_changed",
    "تغيّر مصدر مادة الإجراء أو الطبيب أو السن بعد توثيق الصرف. راجع الحركة الأصلية.",
  );
}

export async function serviceEvidence(client: DbClient, input: StockIssueInput) {
  if (!input.visitId) {
    invariant(!input.serviceId, "clinical_context_mismatch", "اختر زيارة الإجراء قبل تأكيد استهلاكه.");
    return null;
  }
  const visit = (
    await client.query<{ patient_id: number | null }>(
      "SELECT patient_id FROM visits WHERE id=$1 FOR SHARE NOWAIT",
      [input.visitId],
    )
  ).rows[0];
  invariant(
    visit && visit.patient_id === (input.patientId ?? null),
    "clinical_context_mismatch",
    "تغير ارتباط الزيارة بالمريض.",
  );
  if (!input.serviceId) {
    const mapped = await client.query(
      "SELECT 1 FROM visit_procedures p JOIN service_materials m ON m.service_id=p.service_id WHERE p.visit_id=$1 AND m.item_id=$2 LIMIT 1",
      [input.visitId, input.itemId],
    );
    invariant(
      !mapped.rowCount || input.additional === true,
      "clinical_source_required",
      "حدّد تأكيد مادة الإجراء أو اختر صراحة صرف كمية إضافية.",
    );
    return null;
  }
  const rows = await client.query<
    StockProcedureSource & { plan_patient: number | null; case_patient: number | null }
  >(
    `SELECT p.id AS visit_procedure_id,p.plan_item_id,i.plan_id,
    i.case_id AS clinical_case_id, t.patient_id AS plan_patient,cc.patient_id AS case_patient,p.tooth_code,
    COALESCE(p.doctor_id,v.doctor_id) AS doctor_party_id,
    ((CASE WHEN p.plan_item_id IS NOT NULL THEN 1 ELSE p.quantity END)*m.qty_per_unit)::text AS qty
    FROM visit_procedures p JOIN visits v ON v.id=p.visit_id JOIN service_materials m ON p.service_id=m.service_id
    LEFT JOIN plan_items i ON i.id=p.plan_item_id LEFT JOIN treatment_plans t ON t.id=i.plan_id LEFT JOIN clinical_cases cc ON cc.id=i.case_id
    WHERE p.visit_id=$1 AND p.service_id=$2 AND m.item_id=$3 ORDER BY p.id`,
    [input.visitId, input.serviceId, input.itemId],
  );
  invariant(
    input.patientId &&
      rows.rows.length > 0 &&
      rows.rows.every(
        (row) =>
          (!row.plan_item_id || row.plan_patient === input.patientId) &&
          (!row.clinical_case_id || row.case_patient === input.patientId),
      ),
    "clinical_context_mismatch",
    "خطة أو حالة الإجراء لا تخص المريض المثبت للزيارة.",
  );
  invariant(
    rows.rows.reduce((sum, row) => sum + quantityAtoms(row.qty), 0n) === quantityAtoms(input.quantity),
    "clinical_quantity_changed",
    "كمية مادة الإجراء لا تطابق الربط الفعلي للزيارة.",
  );
  const doctors = new Set(rows.rows.map((row) => row.doctor_party_id));
  return { doctor_party_id: doctors.size === 1 ? rows.rows[0].doctor_party_id : null, rows: rows.rows };
}

export function stockSourceKey(input: Pick<StockIssueInput, "visitId" | "serviceId" | "itemId" | "requestId">) {
  if (input.serviceId && input.visitId)
    return `visit:${input.visitId}:service:${input.serviceId}:item:${input.itemId}`;
  invariant(
    stockUuid(input.requestId),
    "issue_identity_required",
    "يلزم مفتاح ثابت لحركة الصرف. حدّث الشاشة وأعد المحاولة.",
  );
  return `manual:${input.requestId.toLowerCase()}`;
}

export async function lockStockResetFence(client: DbClient) {
  // Clinical signing may already hold a visit and an item. Never wait there
  // for an exclusive reset that needs those same rows.
  const lock = await client.query<{ acquired: boolean }>(
    "SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1,0)) AS acquired",
    [PURCHASE_RESET_FENCE],
  );
  invariant(lock.rows[0]?.acquired, "inventory_busy", "تجري عملية صيانة للمخزون. احتفظ بالمدخلات وأعد المحاولة.");
}
export async function issueTrackedStock(client: DbClient, input: StockIssueInput) {
  if (!(await stockSchemaReady(client)) || !input.session) throw new InventoryTrackingRequired();
  await lockStockResetFence(client);
  const session = input.session;
  const actor = { ...session, session };
  await requireInventoryAction(
    client,
    actor,
    "inventory.stock.issue",
    ["admin", "doctor", "reception"].includes(session.role) ||
      (input.automatic === true && session.role === "assistant"),
  );
  if (input.patientId)
    invariant(
      await canAccessPatient(session, input.patientId, undefined, client, "nowait"),
      "clinical_context_forbidden",
      "لا تملك صلاحية الصرف لهذا المريض.",
    );
  const allowed = await (await import("./stock-branches")).branchLocationScope(client, session, "issue");
  const source = await serviceEvidence(client, input);
  const key = stockSourceKey(input);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["stock-issue:" + key]);
  const previous = (
    await client.query<{
      movement_id: number;
      quantity_state: "confirmed" | "estimated";
      qty: string;
      item_id: number;
      actor_id: number;
      location_id: string;
      patient_id: number | null;
      visit_id: number | null;
      request_reason: string | null;
    }>("SELECT * FROM inventory_stock_issues WHERE source_key=$1", [key])
  ).rows[0];
  if (previous) {
    invariant(
      allowed === null || allowed.includes(previous.location_id),
      "branch_scope_forbidden",
      "مصدر الصرف خارج نطاق الفرع.",
    );
    invariant(
      previous.item_id === input.itemId &&
        quantityAtoms(previous.qty) === quantityAtoms(input.quantity) &&
        previous.visit_id === (input.visitId ?? null) &&
        previous.patient_id === (input.patientId ?? null) &&
        (!input.locationId || input.locationId === previous.location_id) &&
        (source || (previous.actor_id === actor.userId && previous.request_reason === input.reason)),
      "issue_identity_conflict",
      "سُجلت هذه الحركة ببيانات أخرى. راجع المستند الأصلي.",
    );
    if (source) await assertProcedureScope(client, previous.movement_id, source.rows);
    if (source && !input.automatic && previous.quantity_state === "estimated") {
      const confirmed = await client.query(
        "INSERT INTO inventory_stock_confirmations(movement_id,actor_id,reason) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING movement_id",
        [previous.movement_id, actor.userId, input.reason],
      );
      if (confirmed.rowCount)
        await writeInventoryAudit(
          client,
          actor,
          "inventory_movement",
          String(previous.movement_id),
          "confirm_existing_quantity",
          { itemId: input.itemId, serviceId: input.serviceId, visitId: input.visitId, quantity: input.quantity },
        );
    }
    return { movementId: previous.movement_id, created: false };
  }
  // Old custody events name planned_visits, not visit_procedures or services. Never
  // interpret an unrelated numeric identifier as a matching clinical execution.
  if (input.serviceId) {
    const unresolved = await client.query(
      `SELECT 1 FROM custody_usage_events u JOIN stock_lots l ON l.id=u.lot_id
      WHERE u.kind='consumed' AND u.visit_id=$1 AND l.item_id=$2 AND NOT EXISTS (
        SELECT 1 FROM inventory_stock_issues si WHERE si.movement_id=u.movement_id) LIMIT 1`,
      [String(input.visitId), input.itemId],
    );
    invariant(
      !unresolved.rowCount,
      "clinical_consumption_unresolved",
      "هناك استهلاك سابق للعهدة في الزيارة يحتاج ربطه بالإجراء قبل أي صرف جديد.",
    );
  }
  await verifyLedgerReconciliation(client, [input.itemId]);
  const lotRows = await client.query<{
    id: string;
    movement_id: number;
    receipt_line_id: string | null;
    kit_component_id: string | null;
  }>(
    "SELECT id,movement_id,receipt_line_id,kit_component_id FROM stock_lots WHERE item_id=$1 ORDER BY movement_id",
    [input.itemId],
  );
  const stock = await lots(
    client,
    lotRows.rows.map((lot) => lot.id),
  );
  const current = await balances(client);
  const active =
    allowed === null
      ? (await locations(client)).filter((place) => place.kind === "store" && place.is_active)
      : (
          await client.query<{ id: string; branch_key: string }>(
            "SELECT id,branch_key FROM inventory_locations WHERE kind='store' AND is_active AND id=ANY($1::text[]) ORDER BY id FOR SHARE",
            [allowed],
          )
        ).rows;
  const candidates = active.filter((place) =>
    stock.some((lot) => locationCapacity(lot, place.id, current).total > 0n),
  );
  const place = input.locationId
    ? active.find((row) => row.id === input.locationId)
    : candidates.length === 1
      ? candidates[0]
      : null;
  invariant(
    place,
    "issue_location_required",
    "حدّد مخزن الصرف النشط، أو تحقق من المخزون الفعلي في موقع الاستلام.",
  );
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const physical = stock.map((lot) => {
    const ref = lotRows.rows.find((row) => row.id === lot.id)!;
    const capacity = locationCapacity(lot, place.id, current);
    return { lot, ref, capacity };
  });
  // The FEFO planner identifies a source numerically. A lot's originating
  // inventory movement is unique and immutable even for reconciled old receipts.
  const projection: LotAvailability[] = physical.map(({ lot, ref, capacity }) => ({
    lotId: ref.movement_id,
    itemId: input.itemId,
    locationId: place.id,
    branchId: place.branch_key,
    sourceMovementId: ref.movement_id,
    receivedSequence: ref.movement_id,
    status: lot.status as LotAvailability["status"],
    expiryRequired: lot.cost_snapshot.requiresExpiry !== false,
    expiryDate: lot.expiry_date,
    remainingQuantity: quantityText(capacity.total),
    reservedQuantity: quantityText(capacity.held),
    traceability: ref.receipt_line_id || ref.kit_component_id ? "recorded" : "legacy_unknown",
  }));
  const allocations = planValidLotIssue({
    itemId: input.itemId,
    locationId: place.id,
    branchId: place.branch_key,
    today,
    quantity: input.quantity,
    precision: 3,
    lots: projection,
  });
  const planned = allocations.map((allocation) => {
    const selected = physical.find((row) => row.ref.movement_id === allocation.sourceMovementId)!;
    quantityAtoms(allocation.quantity, basePrecision(selected.lot));
    return { lotId: selected.lot.id, quantity: allocation.quantity };
  });
  const movement = (
    await client.query<{ id: number }>(
      `INSERT INTO inventory_movements(item_id,kind,qty,reason,visit_id,patient_id,created_by)
    VALUES($1,'out',$2,$3,$4,$5,$6) RETURNING id`,
      [
        input.itemId,
        input.quantity,
        input.reason,
        input.visitId ?? null,
        input.patientId ?? null,
        session.username,
      ],
    )
  ).rows[0];
  for (const line of planned)
    await client.query(
      "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), movement.id, line.lotId, place.id, line.quantity],
    );
  await client.query(
    `INSERT INTO inventory_stock_issues(movement_id,source_key,item_id,location_id,qty,actor_id,visit_id,patient_id,
    service_id,doctor_party_id,issue_kind,request_reason,quantity_state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      movement.id,
      key,
      input.itemId,
      place.id,
      input.quantity,
      actor.userId,
      input.visitId ?? null,
      input.patientId ?? null,
      input.serviceId ?? null,
      source?.doctor_party_id ?? null,
      source ? "service" : "manual",
      input.reason,
      input.automatic ? "estimated" : "confirmed",
    ],
  );
  if (source) await saveProcedureSources(client, movement.id, source.rows);
  await writeInventoryAudit(client, actor, "inventory_movement", String(movement.id), "tracked_issue", {
    itemId: input.itemId,
    locationId: place.id,
    visitId: input.visitId ?? null,
    serviceId: input.serviceId ?? null,
    allocations: planned,
  });
  return { movementId: movement.id, created: true };
}

/** A changed or removed service mapping must not silently orphan an already
 * confirmed consumption. Run under the locked visit before any signing effects commit. */
export async function verifyRecordedServiceIssues(client: DbClient, visitId: number, patientId: number) {
  if (!(await stockSchemaReady(client))) return;
  const recorded = await client.query<{ item_id: number; service_id: number; qty: string }>(
    "SELECT item_id,service_id,qty::text FROM inventory_stock_issues WHERE visit_id=$1 AND service_id IS NOT NULL",
    [visitId],
  );
  for (const row of recorded.rows)
    await serviceEvidence(client, {
      visitId,
      patientId,
      itemId: row.item_id,
      serviceId: row.service_id,
      quantity: row.qty,
      reason: null,
    });
}

export async function visitStockServices(client: Pick<DbClient, "query">, visitId: number) {
  if (!(await stockSchemaReady(client))) return [];
  const rows = await client.query<{ serviceId: number; itemId: number; name: string; quantity: string }>(
    `
    SELECT p.service_id AS "serviceId",m.item_id AS "itemId",s.name,
      (SUM(CASE WHEN p.plan_item_id IS NOT NULL THEN 1 ELSE p.quantity END)*m.qty_per_unit)::text AS quantity
    FROM visit_procedures p JOIN service_materials m ON p.service_id=m.service_id JOIN services s ON s.id=p.service_id
    WHERE p.visit_id=$1 AND EXISTS (SELECT 1 FROM stock_lots l WHERE l.item_id=m.item_id)
    GROUP BY p.service_id,m.item_id,s.name,m.qty_per_unit ORDER BY s.name,m.item_id`,
    [visitId],
  );
  return rows.rows;
}
