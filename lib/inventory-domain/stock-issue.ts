import { randomUUID } from "node:crypto";
import type { SessionPayload } from "../auth";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import type { DbClient } from "../db";
import { canAccessPatient } from "../patient-access";
import { clinicDateString } from "../schedule";
import { InventoryTrackingRequired } from "./legacy-write-guard";
import { planValidLotIssue, type LotAvailability } from "./lots";
import { requireInventoryAction, writeInventoryAudit } from "./procurement-store";
import { invariant, quantityAtoms, quantityText } from "./quantities";
import { balances, basePrecision, locationCapacity, locations, lots, verifyLedgerReconciliation } from "./stock-evidence";

export interface StockIssueInput {
  itemId: number; quantity: string; patientId?: number | null; visitId?: number | null;
  serviceId?: number | null; locationId?: string | null; requestId?: string | null;
  reason: string | null; additional?:boolean; session?: SessionPayload; automatic?: boolean;
}
export const stockUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function stockSchemaReady(client: Pick<DbClient,"query">) {
  return (await client.query<{ ready: boolean }>(
    "SELECT to_regclass('public.inventory_stock_issues') IS NOT NULL AND to_regclass('public.inventory_transfers') IS NOT NULL AS ready",
  )).rows[0]?.ready === true;
}

export async function serviceEvidence(client: DbClient, input: StockIssueInput) {
  if (!input.visitId) {
    invariant(!input.serviceId, "clinical_context_mismatch", "اختر زيارة الإجراء قبل تأكيد استهلاكه.");
    return null;
  }
  const visit = (await client.query<{patient_id: number|null}>(
    "SELECT patient_id FROM visits WHERE id=$1 FOR SHARE NOWAIT", [input.visitId])).rows[0];
  invariant(visit && visit.patient_id === (input.patientId ?? null), "clinical_context_mismatch", "تغير ارتباط الزيارة بالمريض.");
  if (!input.serviceId) {
    const mapped=await client.query("SELECT 1 FROM visit_procedures p JOIN service_materials m ON m.service_id=p.service_id WHERE p.visit_id=$1 AND m.item_id=$2 LIMIT 1",[input.visitId,input.itemId]);
    invariant(!mapped.rowCount || input.additional===true,"clinical_source_required","حدّد تأكيد مادة الإجراء أو اختر صراحة صرف كمية إضافية.");
    return null;
  }
  const sources = await client.query<{qty: string; doctor_party_id: number|null}>(`
    SELECT (SUM(CASE WHEN p.plan_item_id IS NOT NULL THEN 1 ELSE p.quantity END)*m.qty_per_unit)::text AS qty,
      CASE WHEN count(COALESCE(p.doctor_id,v.doctor_id))=count(*) AND
        count(DISTINCT COALESCE(p.doctor_id,v.doctor_id))=1 THEN MIN(COALESCE(p.doctor_id,v.doctor_id)) END AS doctor_party_id
    FROM visit_procedures p JOIN visits v ON v.id=p.visit_id
    JOIN service_materials m ON m.service_id=p.service_id
    WHERE p.visit_id=$1 AND p.service_id=$2 AND m.item_id=$3 GROUP BY m.qty_per_unit`,
  [input.visitId, input.serviceId, input.itemId]);
  const source=sources.rows[0];
  invariant(input.patientId && source && quantityAtoms(source.qty) === quantityAtoms(input.quantity),
    "clinical_quantity_changed", "كمية مادة الإجراء لا تطابق الربط الفعلي للزيارة. راجع تفاصيل الإجراء.");
  return source;
}

export function stockSourceKey(input: Pick<StockIssueInput, "visitId" | "serviceId" | "itemId" | "requestId">) {
  if (input.serviceId && input.visitId) return `visit:${input.visitId}:service:${input.serviceId}:item:${input.itemId}`;
  invariant(stockUuid(input.requestId), "issue_identity_required", "يلزم مفتاح ثابت لحركة الصرف. حدّث الشاشة وأعد المحاولة.");
  return `manual:${input.requestId.toLowerCase()}`;
}

export async function issueTrackedStock(client: DbClient, input: StockIssueInput) {
  if (!await stockSchemaReady(client) || !input.session) throw new InventoryTrackingRequired();
  const session=input.session;
  const actor={...session,session};
  await requireInventoryAction(client,actor,"inventory.stock.issue",
    ["admin","doctor","reception"].includes(session.role) || (input.automatic===true && session.role==="assistant"));
  if (input.patientId) invariant(await canAccessPatient(session,input.patientId,undefined,client,"nowait"),
    "clinical_context_forbidden","لا تملك صلاحية الصرف لهذا المريض.");
  const source=await serviceEvidence(client,input);
  const key=stockSourceKey(input);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["stock-issue:"+key]);
  const previous=(await client.query<{
    movement_id:number; qty:string; item_id:number; actor_id:number; location_id:string; patient_id:number|null;
    visit_id:number|null; request_reason:string|null
  }>("SELECT * FROM inventory_stock_issues WHERE source_key=$1",[key])).rows[0];
  if (previous) {
    invariant(previous.item_id===input.itemId && quantityAtoms(previous.qty)===quantityAtoms(input.quantity)
      && previous.visit_id===(input.visitId??null) && previous.patient_id===(input.patientId??null)
      && (!input.locationId || input.locationId===previous.location_id)
      && (source || (previous.actor_id===actor.userId && previous.request_reason===input.reason)),
    "issue_identity_conflict","سُجلت هذه الحركة ببيانات أخرى. راجع المستند الأصلي.");
    return {movementId:previous.movement_id,created:false};
  }
  // Old custody events name planned_visits, not visit_procedures or services. Never
  // interpret an unrelated numeric identifier as a matching clinical execution.
  if (input.serviceId) {
    const unresolved=await client.query(`SELECT 1 FROM custody_usage_events u JOIN stock_lots l ON l.id=u.lot_id
      WHERE u.kind='consumed' AND u.visit_id=$1 AND l.item_id=$2 AND NOT EXISTS (
        SELECT 1 FROM inventory_stock_issues si WHERE si.movement_id=u.movement_id) LIMIT 1`, [String(input.visitId),input.itemId]);
    invariant(!unresolved.rowCount,"clinical_consumption_unresolved","هناك استهلاك سابق للعهدة في الزيارة يحتاج ربطه بالإجراء قبل أي صرف جديد.");
  }
  await verifyLedgerReconciliation(client,[input.itemId]);
  const lotRows=await client.query<{id:string;movement_id:number;receipt_line_id:string|null;kit_component_id:string|null}>(
    "SELECT id,movement_id,receipt_line_id,kit_component_id FROM stock_lots WHERE item_id=$1 ORDER BY movement_id",[input.itemId]);
  const stock=await lots(client,lotRows.rows.map(lot=>lot.id));
  const current=await balances(client);
  const active=(await locations(client)).filter(place=>place.kind==="store" && place.is_active);
  const candidates=active.filter(place=>stock.some(lot=>locationCapacity(lot,place.id,current).total>0n));
  const place=input.locationId ? active.find(row=>row.id===input.locationId) : candidates.length===1 ? candidates[0] : null;
  invariant(place,"issue_location_required","حدّد مخزن الصرف النشط، أو تحقق من المخزون الفعلي في موقع الاستلام.");
  const today=clinicDateString(new Date(),CLINIC_ZONE_FALLBACK);
  const physical=stock.map(lot=>{
    const ref=lotRows.rows.find(row=>row.id===lot.id)!;
    const capacity=locationCapacity(lot,place.id,current);
    return {lot,ref,capacity};
  });
  // The FEFO planner identifies a source numerically. A lot's originating
  // inventory movement is unique and immutable even for reconciled old receipts.
  const projection:LotAvailability[]=physical.map(({lot,ref,capacity})=>({
    lotId:ref.movement_id,itemId:input.itemId,locationId:place.id,branchId:place.branch_key,sourceMovementId:ref.movement_id,
    receivedSequence:ref.movement_id,status:lot.status as LotAvailability["status"],
    expiryRequired:lot.cost_snapshot.requiresExpiry!==false,expiryDate:lot.expiry_date,
    remainingQuantity:quantityText(capacity.total),reservedQuantity:quantityText(capacity.held),
    traceability:ref.receipt_line_id || ref.kit_component_id ?"recorded":"legacy_unknown",
  }));
  const allocations=planValidLotIssue({itemId:input.itemId,locationId:place.id,branchId:place.branch_key,today,quantity:input.quantity,precision:3,lots:projection});
  const planned=allocations.map(allocation=>{
    const selected=physical.find(row=>row.ref.movement_id===allocation.sourceMovementId)!;
    quantityAtoms(allocation.quantity,basePrecision(selected.lot));
    return {lotId:selected.lot.id,quantity:allocation.quantity};
  });
  const movement=(await client.query<{id:number}>(`INSERT INTO inventory_movements(item_id,kind,qty,reason,visit_id,patient_id,created_by)
    VALUES($1,'out',$2,$3,$4,$5,$6) RETURNING id`,[input.itemId,input.quantity,input.reason,input.visitId??null,input.patientId??null,session.username])).rows[0];
  for(const line of planned) await client.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(),movement.id,line.lotId,place.id,line.quantity]);
  await client.query(`INSERT INTO inventory_stock_issues(movement_id,source_key,item_id,location_id,qty,actor_id,visit_id,patient_id,
    service_id,doctor_party_id,issue_kind,request_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [movement.id,key,input.itemId,place.id,input.quantity,actor.userId,input.visitId??null,input.patientId??null,input.serviceId??null,
    source?.doctor_party_id??null,source?"service":"manual",input.reason]);
  await writeInventoryAudit(client,actor,"inventory_movement",String(movement.id),"tracked_issue",
    {itemId:input.itemId,locationId:place.id,visitId:input.visitId??null,serviceId:input.serviceId??null,allocations:planned});
  return {movementId:movement.id,created:true};
}

/** A changed or removed service mapping must not silently orphan an already
 * confirmed consumption. Run under the locked visit before any signing effects commit. */
export async function verifyRecordedServiceIssues(client: DbClient, visitId: number, patientId: number) {
  if (!await stockSchemaReady(client)) return;
  const recorded=await client.query<{item_id:number;service_id:number;qty:string}>(
    "SELECT item_id,service_id,qty::text FROM inventory_stock_issues WHERE visit_id=$1 AND service_id IS NOT NULL",[visitId]);
  for (const row of recorded.rows) await serviceEvidence(client,{visitId,patientId,itemId:row.item_id,serviceId:row.service_id,quantity:row.qty,reason:null});
}

export async function visitStockServices(client:Pick<DbClient,"query">,visitId:number) {
  if (!await stockSchemaReady(client)) return [];
  const rows=await client.query<{serviceId:number;itemId:number;name:string;quantity:string}>(`
    SELECT p.service_id AS "serviceId",m.item_id AS "itemId",s.name,
      (SUM(CASE WHEN p.plan_item_id IS NOT NULL THEN 1 ELSE p.quantity END)*m.qty_per_unit)::text AS quantity
    FROM visit_procedures p JOIN service_materials m ON p.service_id=m.service_id JOIN services s ON s.id=p.service_id
    WHERE p.visit_id=$1 AND EXISTS (SELECT 1 FROM stock_lots l WHERE l.item_id=m.item_id)
    GROUP BY p.service_id,m.item_id,s.name,m.qty_per_unit ORDER BY s.name,m.item_id`,[visitId]);
  return rows.rows;
}
