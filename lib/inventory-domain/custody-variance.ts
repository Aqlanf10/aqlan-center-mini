import { randomUUID } from "node:crypto";
import type { DbClient } from "../db";
import { requireCustodyLocation } from "./custody-store";
import { inventoryOperation, writeInventoryAudit, type InventoryActor } from "./procurement-store";
import { invariant } from "./quantities";

export type VarianceStep = "investigate" | "approve" | "reopen";
export type VarianceSource = "stocktake" | "package";
export interface VarianceInput {
  source: VarianceSource;
  sourceId: string;
  expectedVersion: number;
  reason: string;
}
export interface VarianceReview {
  id: string;
  source: VarianceSource;
  sourceId: string;
  locationId: string;
  lotId: string;
  version: number;
  step: VarianceStep;
  actorId: number;
  investigatedBy: number;
  investigationReason: string;
  decisionReason: string;
  previousId: string | null;
}
const scopes = ["custody.variance.investigate","custody.variance.approve","custody.variance.reopen"];

export async function requireVarianceSource(client: DbClient, actor: InventoryActor, input: VarianceInput) {
  invariant(input && Object.keys(input).every(key => ["source","sourceId","expectedVersion","reason"].includes(key))
    && ["stocktake","package"].includes(input.source) && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.sourceId)
    && Number.isSafeInteger(input.expectedVersion) && input.expectedVersion >= 0,
    "invalid_document", "Identify an exact observed discrepancy and revision");
  invariant(typeof input.reason === "string" && input.reason.trim().length > 0 && input.reason.length <= 2000,
    "reason_required", "Supply the investigation or decision reason");
  // Never edit the original count or closure. Its row serializes competing reviews.
  const sql = input.source === "stocktake"
    ? "SELECT location_id,lot_id,created_by FROM custody_stocktakes WHERE id=$1 AND review_required AND difference_qty<>0 FOR UPDATE"
    : "SELECT location_id,lot_id,created_by FROM custody_package_closures WHERE id=$1 AND review_required AND unexplained_atoms<>0 FOR UPDATE";
  const {rows:[source]} = await client.query<{location_id:string;lot_id:string;created_by:number}>(sql,[input.sourceId]);
  invariant(source,"not_found","No recorded discrepancy for this source");
  await requireCustodyLocation(client,actor,source.location_id);
  return source;
}

export async function readVarianceReviews(client: DbClient, sourceIds: string[]) {
  if (!sourceIds.length) return [];
  const result = await client.query<{result:VarianceReview}>(`SELECT DISTINCT ON(result->>'source',result->>'sourceId') result
    FROM inventory_operations WHERE scope=ANY($1::text[]) AND result->>'sourceId'=ANY($2::text[])
    ORDER BY result->>'source',result->>'sourceId',(result->>'version')::int DESC`,[scopes,sourceIds]);
  return result.rows.map(row => row.result);
}

export async function recordVarianceReview(actor: InventoryActor, key: string, step: VarianceStep, input: VarianceInput) {
  invariant(["investigate","approve","reopen"].includes(step),"invalid_command","Unknown discrepancy transition");
  return inventoryOperation(actor,key,"custody.variance."+step,input,step !== "investigate",async client => {
    const source = await requireVarianceSource(client,actor,input);
    const previous = (await readVarianceReviews(client,[input.sourceId])).find(row => row.source === input.source);
    invariant((previous?.version ?? 0) === input.expectedVersion,"stale_version","Review the current investigation");
    if (step === "investigate") {
      invariant(!previous || previous.step === "reopen","invalid_transition","A new cause needs an open investigation");
    } else if (step === "approve") {
      invariant(previous?.step === "investigate","invalid_transition","Record the investigated cause first");
      invariant(previous.investigatedBy !== actor.userId && source.created_by !== actor.userId,
        "variance_independence_forbidden","An independent reviewer must confirm the recorded cause");
    } else {
      invariant(previous?.step === "approve","invalid_transition","Only a documented approved cause may be reopened");
    }
    const result: VarianceReview = {id:randomUUID(),source:input.source,sourceId:input.sourceId,locationId:source.location_id,
      lotId:source.lot_id,version:input.expectedVersion+1,step,actorId:actor.userId,
      investigatedBy:step === "investigate" ? actor.userId : previous!.investigatedBy,
      investigationReason:step === "investigate" ? input.reason.trim() : previous!.investigationReason,
      decisionReason:input.reason.trim(),previousId:previous?.id ?? null};
    await writeInventoryAudit(client,actor,"custody_variance",input.sourceId,step,{...result});
    return result;
  });
}
