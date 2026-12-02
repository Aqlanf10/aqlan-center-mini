import { createHash, randomUUID } from "node:crypto";
import type { DbClient } from "../db";
import { clinicDateString } from "../schedule";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import type { ReferenceAuthority } from "../inventory-reference-protocol";
import {
  requireInventoryAction,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import { payloadIdentity } from "./procurement";
import { invariant, quantityAtoms, quantityText } from "./quantities";
import { classifyDefaultPackageSafety } from "./custody";
export interface InspectedReturn {
  id: string;
  usageId: string;
  patientId: number;
  quantity: string;
  inspectionRef: string;
  condition: "sealed_unused";
  reason: string;
  authority: ReferenceAuthority;
}
export function costCommandDigest(input: unknown) {
  return createHash("sha256").update(payloadIdentity(input)).digest("hex");
}
export async function returnUnusedTreatmentIssue(
  c: DbClient,
  a: InventoryActor,
  auth: ReferenceAuthority,
  input: InspectedReturn,
) {
  invariant(
    payloadIdentity(auth) === payloadIdentity(input.authority),
    "settlement_target_mismatch",
    "Original actor and execution target are required",
  );
  await requireInventoryAction(
    c,
    a,
    "inventory.receipts.post",
    a.role === "admin",
  );
  const hash = costCommandDigest(input);
  invariant(
    input.condition === "sealed_unused" &&
      typeof input.reason === "string" &&
      input.reason.trim().length >= 3 &&
      input.reason.length <= 240 &&
      typeof input.inspectionRef === "string" &&
      input.inspectionRef.trim().length >= 3 &&
      input.inspectionRef.length <= 240,
    "invalid_inspection",
    "A signed, sealed and unused return inspection is required",
  );
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    input.id,
  ]);
  const receipt = (
    await c.query<{
      request_digest: string;
      realm: string;
      subject: string;
      document: object;
    }>("SELECT * FROM inventory_treatment_returns WHERE id=$1", [input.id])
  ).rows[0];
  if (receipt) {
    invariant(
      receipt.realm === auth.realmId &&
        receipt.subject === auth.subjectId &&
        receipt.request_digest === hash,
      "idempotency_conflict",
      "Return command changed",
    );
    return { ...receipt.document, replayed: true };
  }
  const {
    rows: [u],
  } = await c.query<{
    id: string;
    qty: string;
    item_id: number;
    lot_id: string;
    location_id: string;
    movement_id: number;
    created_by: number;
    visit_id: string | null;
    cost_snapshot: Record<string, unknown>;
    item_name: string;
    category: string;
    unit: string;
    expiry: string | null;
    status: string;
    movement_ok: boolean;
  }>(
    `SELECT u.id,u.qty::text,l.item_id,l.id lot_id,u.location_id,u.movement_id,u.created_by,u.visit_id,l.cost_snapshot,i.name item_name,i.category,i.unit,l.expiry_date::text expiry,l.status,
    (m.kind='out' AND NOT m.is_return AND m.item_id=l.item_id AND m.qty=u.qty AND
      (SELECT count(*)=1 FROM inventory_movement_allocations a WHERE a.movement_id=m.id)
      AND EXISTS(SELECT 1 FROM inventory_movement_allocations a WHERE a.movement_id=m.id AND a.lot_id=l.id AND a.location_id=u.location_id AND a.qty=u.qty)) movement_ok
    FROM custody_usage_events u JOIN stock_lots l ON l.id=u.lot_id JOIN inventory_items i ON i.id=l.item_id JOIN inventory_movements m ON m.id=u.movement_id
    WHERE u.id=$1 AND u.patient_id=$2 AND u.document->>'clinicalAttributionStatus'='verified' AND u.kind='consumed' AND u.quantity_state='confirmed' FOR UPDATE OF i`,
    [input.usageId, String(input.patientId)],
  );
  invariant(
    u && u.movement_ok && u.created_by !== a.userId,
    "return_source_mismatch",
    "A distinct inspector must establish the exact confirmed patient issue",
  );
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const safety = classifyDefaultPackageSafety({
    name: u.item_name,
    category: u.category,
    unit: u.unit,
    costSnapshot: u.cost_snapshot,
  });
  invariant(
    u.status === "accepted" &&
      safety.minimumHazard === "none" &&
      (u.expiry ? u.expiry >= today : u.cost_snapshot.requiresExpiry === false),
    "return_requires_quarantine",
    "Only inspected sealed, usable stock may re-enter this location",
  );
  // Unknown release or package state must not re-admit stock to the available pool.
  const stockSchema = (
    await c.query<{ installed: boolean }>(
      "SELECT to_regclass('public.inventory_package_openings') IS NOT NULL AS installed",
    )
  ).rows[0].installed;
  if (stockSchema) {
    const opened = await c.query(
      "SELECT 1 FROM inventory_package_openings WHERE lot_id=$1 LIMIT 1",
      [u.lot_id],
    );
    invariant(
      !opened.rowCount,
      "return_requires_quarantine",
      "An opened package requires a separate inspection path",
    );
  }
  const recalled = (
    await c.query<{ name: string | null }>(
      "SELECT to_regclass('public.inventory_lot_recalls')::text name",
    )
  ).rows[0].name;
  if (recalled)
    invariant(
      !(
        await c.query(
          "SELECT 1 FROM inventory_lot_recalls WHERE lot_id=$1 LIMIT 1",
          [u.lot_id],
        )
      ).rowCount,
      "return_requires_quarantine",
      "Recalled lot",
    );
  const prior = (
    await c.query<{ qty: string }>(
      "SELECT COALESCE(sum(m.qty),0)::text qty FROM inventory_treatment_returns r JOIN inventory_movements m ON m.id=r.movement_id WHERE r.usage_id=$1",
      [u.id],
    )
  ).rows[0];
  const precision = (u.cost_snapshot.conversion as { basePrecision?: number })
    ?.basePrecision;
  invariant(
    Number.isInteger(precision) && precision! >= 0 && precision! <= 3,
    "missing_unit_precision",
    "Historical conversion required",
  );
  const atoms = quantityAtoms(input.quantity, precision);
  invariant(
    quantityAtoms(prior.qty, 3, true) + atoms <= quantityAtoms(u.qty),
    "return_exceeds_issue",
    "Return would exceed the exact original issue",
  );
  const qty = quantityText(atoms);
  const m = (
    await c.query<{ id: number }>(
      `INSERT INTO inventory_movements(item_id,kind,qty,is_return,expiry_date,patient_id,visit_id,reason,created_by)
    VALUES($1,'in',$2,true,$3,$4,$5,$6,$7) RETURNING id`,
      [
        u.item_id,
        qty,
        u.expiry,
        input.patientId,
        u.visit_id,
        `Inspected unused treatment return ${input.id}: ${input.reason}`,
        a.username,
      ],
    )
  ).rows[0];
  await c.query(
    "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), m.id, u.lot_id, u.location_id, qty],
  );
  const result = {
    usageId: u.id,
    movementId: m.id,
    originalMovementId: u.movement_id,
    quantity: qty,
    patientId: input.patientId,
    inspectionRef: input.inspectionRef,
    reason: input.reason,
  };
  await c.query(
    "INSERT INTO inventory_treatment_returns(id,realm,subject,generation,request_digest,usage_id,movement_id,document,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      input.id,
      auth.realmId,
      auth.subjectId,
      auth.generation,
      hash,
      u.id,
      m.id,
      result,
      a.userId,
    ],
  );
  await writeInventoryAudit(
    c,
    a,
    "inventory_treatment_return",
    input.id,
    "inspect_and_return",
    { movementId: m.id, originalMovementId: u.movement_id },
  );
  return { ...result, replayed: false };
}
