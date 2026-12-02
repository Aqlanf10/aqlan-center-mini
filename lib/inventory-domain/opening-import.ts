import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPool, type DbClient } from "../db";
import { withTransaction } from "../transactions";
import { canManageInventory } from "../roles";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import { clinicDateString } from "../schedule";
import { withStageInventoryTargetProof } from "./stage-target-proof";
import { inventoryOperationInTransaction, requireInventoryAction, writeInventoryAudit, type InventoryActor } from "./procurement-store";
import { insertInventoryReferenceItem } from "./reference-setup";
import { reconcileHistoricalMovementsOn } from "./custody-store";
import { payloadIdentity } from "./procurement";
import { InventoryDomainError, invariant, quantityAtoms, quantityText } from "./quantities";
import { openingImportFields, type OpeningReport, type OpeningRow, type OpeningSheet } from "./opening-import-fields";

const sha=(value:unknown)=>createHash("sha256").update(payloadIdentity(value)).digest("hex");
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
type ItemFacts={id:number;name:string;unit:string;precision:number|null;version:number|null;enteredUnit:string|null;enteredPrecision:number|null;factor:string|null;is_active:boolean;history:number;net:string;historyDigest:string|null};
interface Plan {row:OpeningRow;item:ItemFacts|null;quantity:string;price:number|null;historicDigest?:string}
async function classify(client:DbClient,actor:InventoryActor,sheet:OpeningSheet) {
  invariant(typeof sheet.source==="string" && /^[\p{L}\p{N}._ -]{3,100}$/u.test(sheet.source) && sheet.source===sheet.source.trim()
    && typeof sheet.cutover==="string" && validDate(sheet.cutover) && sheet.cutover<=clinicDateString(new Date(),CLINIC_ZONE_FALLBACK),
    "invalid_document","Choose a valid source and completed count date");
  invariant(Array.isArray(sheet.rows) && sheet.rows.length>0 && sheet.rows.length<=200,"invalid_document","Import up to 200 rows at a time");
  const report:OpeningReport["rows"]=[], plans:Plan[]=[];
  const keys=new Set<string>(),signatures=new Set<string>(),histories=new Set<string>(),counts=new Set<string>();
  const source=sheet.source.toLocaleLowerCase("en");
  const previously=await client.query<{key:string}>(`SELECT v->>'rowKey' AS key FROM inventory_operations o
    CROSS JOIN LATERAL jsonb_array_elements(o.result->'rows') v WHERE o.scope='opening.apply' AND o.result->>'source'=$1`,[source]);
  const imported=new Set(previously.rows.map(row=>row.key));
  for(const [index,input] of sheet.rows.entries()){
    const row={doctorPartyId:"",...Object.fromEntries(Object.entries(input??{}))} as OpeningRow;
    try{
      invariant(row && Object.keys(row).length===openingImportFields.length && openingImportFields.every(k=>typeof row[k]==="string" && row[k]===row[k].trim() && row[k].length<=120),"invalid_document","Invalid row");
      invariant(/^[\p{L}\p{N}._:-]{1,80}$/u.test(row.rowKey) && !keys.has(row.rowKey) && !imported.has(row.rowKey),"duplicate_row","Duplicate or missing source row");
      keys.add(row.rowKey);
      invariant(["item","opening","history"].includes(row.mode),"invalid_mode","Choose item, opening or history");
      invariant(!!row.baseUnit && row.baseUnit.length<=20 && /^[0-3]$/.test(row.precision),"item_unit_mismatch","Declare the base unit and precision");
      invariant(row.itemId ? /^[1-9]\d{0,8}$/.test(row.itemId) : !!row.name && !!row.category && row.category.length<=40,"invalid_id","Select the existing item ID or name and categorize a new item");
      const {rows:matches}=await client.query<ItemFacts>(`SELECT i.id,i.name,i.unit,i.is_active,u.base_precision AS precision,u.version,u.entered_unit AS "enteredUnit",u.entered_precision AS "enteredPrecision",u.factor::text,
        m.n AS history,m.net,m.fingerprint AS "historyDigest" FROM inventory_items i LEFT JOIN LATERAL
        (SELECT * FROM inventory_item_unit_versions WHERE item_id=i.id AND base_unit=i.unit ORDER BY version DESC LIMIT 1) u ON true
        CROSS JOIN LATERAL (SELECT count(*)::int AS n, COALESCE(SUM(CASE WHEN kind='out' THEN -qty ELSE qty END),0)::text AS net,
          md5(string_agg(concat_ws(':',id,kind,qty,expiry_date,unit_cost_minor,payable_id),',' ORDER BY id)) AS fingerprint FROM inventory_movements WHERE item_id=i.id) m
        WHERE CASE WHEN $1::int IS NULL THEN lower(i.name)=lower($2) ELSE i.id=$1 END`, [row.itemId || null,row.name]);
      if(!row.itemId) invariant(matches.length===0,"duplicate_item","A matching item exists; select its ID");
      const item=matches[0]??null;
      if(row.itemId) invariant(item?.is_active && (!row.name || row.name===item.name) && item.unit===row.baseUnit && item.precision===Number(row.precision),"item_unit_mismatch","Existing item, established unit and precision must match");
      const itemKey=item ? "id:"+item.id : "name:"+row.name.toLocaleLowerCase("en");
      let quantity="0";let price:number|null=null;let historicDigest:string|undefined;
      if(row.mode==="item"){
        invariant(!item && !row.quantity && !row.locationId && !row.doctorPartyId && !row.lot && !row.expiry && !row.unitCostMinor,"invalid_document","Catalog-only rows have no stock facts");
      }else{
        const {rows:[location]}=await client.query(`SELECT l.kind,l.doctor_party_id,p.is_active AS doctor_active FROM inventory_locations l
          LEFT JOIN parties p ON p.id=l.doctor_party_id AND p.kind='doctor' WHERE l.id=$1 AND l.branch_key='clinic' AND l.is_active`,[row.locationId]);
        const namedCustody=location?.kind==="custody" && row.mode==="opening" && location.doctor_active && String(location.doctor_party_id)===row.doctorPartyId;
        invariant(location?.kind==="store" && !row.doctorPartyId || namedCustody,"location_forbidden","Select the active store or name the verified custody doctor");
        quantity=quantityText(quantityAtoms(row.quantity,Number(row.precision),true));
        if(row.mode==="history"){
          invariant(item && item.history>0 && !histories.has(itemKey) && !counts.has(itemKey) && !row.lot && !row.expiry && !row.unitCostMinor
            && Number(item.net)>=0 && quantityAtoms(item.net,3,true)===quantityAtoms(quantity,3,true),"history_mismatch","Historical quantity must match the signed existing ledger; original prices, lots and expiry are retained");
          const preview=await reconcileHistoricalMovementsOn(client,actor,{id:"00000000-0000-0000-0000-000000000000",itemId:item.id,locationId:row.locationId,reason:source+" "+row.rowKey},true);
          historicDigest=sha("plan" in preview ? preview.plan : null);
          histories.add(itemKey);
        }else{
          invariant(!item?.history && !histories.has(itemKey),"opening_history_exists","Existing movements require history reconciliation");
          invariant(row.lot.length<=80 && (!row.expiry || validDate(row.expiry)),"invalid_date","Use an explicit lot and a valid date where known");
          if(row.unitCostMinor!==""){
            invariant(/^\d{1,15}$/.test(row.unitCostMinor) && Number.isSafeInteger(Number(row.unitCostMinor)),"invalid_price","Use base currency minor units");
            price=Number(row.unitCostMinor);
          }
          counts.add(itemKey);
        }
      }
      const signature=JSON.stringify([itemKey,row.mode,row.locationId,row.lot,row.expiry]);
      invariant(!signatures.has(signature),"duplicate_row","Repeated physical lot/location");
      signatures.add(signature);
      const sameNew=plans.find(p=>!p.item && !item && p.row.name.toLocaleLowerCase("en")===row.name.toLocaleLowerCase("en"));
      invariant(!sameNew || sameNew.row.name===row.name && sameNew.row.baseUnit===row.baseUnit && sameNew.row.precision===row.precision && sameNew.row.category===row.category,"item_unit_mismatch","All rows for a new item must use one unit definition");
      plans.push({row,item,quantity,price,...(historicDigest && {historicDigest})});
      report.push({number:index+2,rowKey:row.rowKey,issue:null,effect:row.mode,...(row.mode==="opening" && {costReview:price===null,quarantined:!row.lot || !row.expiry || row.expiry<=clinicDateString(new Date(),CLINIC_ZONE_FALLBACK)}),...(item?.history ? {historyQuantity:item.net}: {})});
    }catch(error){
      if(!(error instanceof InventoryDomainError))throw error;
      report.push({number:index+2,rowKey:typeof row?.rowKey==="string"?row.rowKey:"",issue:error.code,effect:"rejected"});
    }
  }
  return {plans,report,source};
}
async function writeOpening(client:DbClient,actor:InventoryActor,plan:Plan,itemId:number,source:string,cutover:string) {
  const {row,quantity,price}=plan;
  const reason=source+" · "+row.rowKey+" · "+cutover;
  if(row.mode==="history"){
    const result=await reconcileHistoricalMovementsOn(client,actor,{id:randomUUID(),itemId,locationId:row.locationId,reason});
    return {rowKey:row.rowKey,itemId,mode:row.mode,reconciliationId:result.id};
  }
  if(row.mode==="item" || quantity==="0") return {rowKey:row.rowKey,itemId,mode:row.mode,quantity};
  const lotId=randomUUID();
  const {rows:[movement]}=await client.query<{id:number}>(`INSERT INTO inventory_movements(item_id,kind,qty,expiry_date,reason,created_by,unit_cost_minor)
    VALUES($1,'adjust',$2,$3,$4,$5,$6) RETURNING id`,[itemId,quantity,row.expiry||null,reason,actor.username,price]);
  // The count and original price are in base units. Record the unmodified
  // registry definition even when the current purchasing package is a box.
  const conversion={itemId,version:plan.item?.version??1,enteredUnit:plan.item?.enteredUnit??row.baseUnit,baseUnit:row.baseUnit,
    enteredPrecision:plan.item?.enteredPrecision??Number(row.precision),basePrecision:Number(row.precision),baseUnitsPerEnteredUnit:plan.item?.factor??"1"};
  const snapshot={source:"legacy_reconciliation",origin:"opening_count",sourceName:source,cutover,sourceRow:row.rowKey,...(row.doctorPartyId && {doctorPartyId:Number(row.doctorPartyId)}),conversion,
    requiresExpiry:true,currency:"YER",priceUnit:row.baseUnit,unitCostMinor:price,price:price===null ? {state:"missing",reason} : {state:"known",unitPriceMinor:price,currency:"YER",reason}};
  const today=clinicDateString(new Date(),CLINIC_ZONE_FALLBACK);
  const status=row.lot && row.expiry && row.expiry>today ? "accepted" : "quarantined";
  await client.query(`INSERT INTO stock_lots(id,receipt_line_id,item_id,location_id,movement_id,lot_code,expiry_date,status,cost_status,cost_snapshot)
    VALUES($1,NULL,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[lotId,itemId,row.locationId,movement.id,row.lot||null,row.expiry||null,status,price===null?"missing":"known",JSON.stringify(snapshot)]);
  await client.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(),movement.id,lotId,row.locationId,quantity]);
  return {rowKey:row.rowKey,itemId,mode:row.mode,quantity,lotId,movementId:movement.id,status};
}

export async function openingImport(actor:InventoryActor,key:string,sheet:OpeningSheet,expectedDigest?:string){
  invariant(actor.session,"actor_forbidden","Signed session required");
  const session=actor.session;
  return withStageInventoryTargetProof(proof=>withTransaction(getPool(),async client=>{
    const admin=actor.role==="admin";
    await requireInventoryAction(client,actor,"inventory.reconcile",admin);
    await requireInventoryAction(client,actor,"inventory.references.view",["admin","doctor","reception"].includes(actor.role));
    await requireInventoryAction(client,actor,"inventory.costs.view",admin);
    const binding=await proof?.current(client,session);
    invariant(binding,"schema_not_ready","A proven external target and current employee are required");
    invariant(sheet && Array.isArray(sheet.rows),"invalid_document","Sheet is missing");
    if(sheet.rows.some(row=>row?.doctorPartyId))await requireInventoryAction(client,actor,"inventory.custody.dispatch",admin);
    if(sheet.rows.some(row=>row?.mode==="opening"))await requireInventoryAction(client,actor,"inventory.stock.count",admin);
    if(sheet.rows.some(row=>!row?.itemId))await requireInventoryAction(client,actor,"inventory.items.create",canManageInventory(actor.role));
    const check=async()=>{
      const {plans,report,source}=await classify(client,actor,sheet);
      const digest=sha({binding,sheet,facts:plans.map(p=>({item:p.item,historicDigest:p.historicDigest??null})),report});
      return {plans,source,result:{rows:report,digest,applicable:report.every(row=>!row.issue)} satisfies OpeningReport};
    };
    if(expectedDigest===undefined)return (await check()).result;
    invariant(/^[a-f0-9]{64}$/.test(expectedDigest),"invalid_document","Review the complete preview before confirming");
    return inventoryOperationInTransaction(client,actor,key,"opening.apply",{binding,sheet,expectedDigest},true,async()=>{
      // Hold existing movement and item writers across the physical count. FK inserts
      // into movements/allocations or concurrent item renaming cannot slip into the snapshot.
      await client.query("LOCK TABLE inventory_items,inventory_item_unit_versions,inventory_locations,inventory_movements,inventory_movement_allocations,stock_lots IN SHARE ROW EXCLUSIVE MODE");
      const doctorIds=sheet.rows.map(row=>row?.doctorPartyId).filter((id):id is string=>typeof id==="string" && /^[1-9]\d{0,8}$/.test(id));
      if(doctorIds.length)await client.query("SELECT id FROM parties WHERE id=ANY($1::int[]) ORDER BY id FOR SHARE",[doctorIds]);
      const {plans,source,result}=await check();
      invariant(result.applicable && result.digest===expectedDigest,"stale_version","Preview no longer applies");
      const newItems=new Map<string,number>(), applied=[];
      const batchId=randomUUID();
      for(const plan of plans){
        const row=plan.row;
        let itemId=plan.item?.id ?? newItems.get(row.name);
        if(!itemId){
          itemId=await insertInventoryReferenceItem(client,actor,{action:"item.create",name:row.name,category:row.category,baseUnit:row.baseUnit,
            basePrecision:Number(row.precision),minLevel:"0",note:"",reason:source+" "+row.rowKey});
          newItems.set(row.name,itemId);
        }
        applied.push(await writeOpening(client,actor,plan,itemId,source,sheet.cutover));
      }
      await writeInventoryAudit(client,actor,"inventory_opening_import",batchId,"import",{source,cutover:sheet.cutover,
        rows:applied.length,sourceRows:applied.map(r=>r.rowKey),digest:expectedDigest});
      return {id:batchId,status:"applied" as const,source,cutover:sheet.cutover,rows:applied,digest:expectedDigest};
    });
  }));
}
