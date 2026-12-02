import "server-only";
import {randomUUID} from "node:crypto";
import type {SessionPayload} from "../auth";
import {getPool, payableAmountSql, payableSettledTotalSql, voidExpenseInTx, type DbClient} from "../db";
import {withTransaction} from "../transactions";
import {revalidateSessionInTransaction} from "../session";
import {inventoryRecoveryIdentity} from "../inventory-command-recovery";
import {inventoryAllowed,requireInventoryAction,writeInventoryAudit,type InventoryActor} from "./procurement-store";
import {basePrecision,balances,locationCapacity,locations,lots,verifyLedgerReconciliation} from "./stock-evidence";
import {withStageInventoryTargetProof} from "./stage-target-proof";
import {supplierDocumentPermissions,type SupplierDocumentKind} from "./supplier-document-actions";
import {invariant,quantityAtoms,quantityText} from "./quantities";
import type {InvoiceMatchPlan} from "./procurement";
import type {SupplierAuthorityClaims} from "../inventory-supplier-protocol";

export interface SupplierDocument {
  kind:SupplierDocumentKind; id:string; invoiceId:string; authority:SupplierAuthorityClaims; reason:string;
  expenseId?:number; amountMinor?:number; expectedRemainingMinor?:number;
  lineId?:string; receiptLineId?:string; quantity?:string; returnId?:string;
}
type Invoice={payable_id:number; party_id:number; currency:string; realm_id:string; match_plan:InvoiceMatchPlan; cancelled:boolean;};
type Effect={allocationId?:number; movementId?:number; adjustmentId?:number; expenseId?:number; priorId?:string;
  lineId?:string;receiptLineId?:string;quantity?:string; nativeMinor?:number; sourceExpenseId?:number};
const uuid=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;

async function outstanding(c:DbClient,id:number){
  const {rows:[p]}=await c.query<{amount:string;settled:string}>(
    `SELECT ${payableAmountSql("p")}::text AS amount,${payableSettledTotalSql("p")}::text AS settled FROM payables p WHERE p.id=$1`,[id]);
  return BigInt(p.amount)-BigInt(p.settled);
}
function expected(remaining:bigint,input:SupplierDocument){
  invariant(Number.isSafeInteger(input.expectedRemainingMinor)&&remaining===BigInt(input.expectedRemainingMinor!),"stale_quote","Confirm the current payable balance");
}
async function advance(c:DbClient,doc:SupplierDocument,inv:Invoice):Promise<Effect> {
  invariant(positive(doc.expenseId)&&positive(doc.amountMinor),"invalid_document","Choose a positive voucher and allocation");
  const {rows:[e]}=await c.query<{currency:string;amount_minor:string;exchange_rate:string}>(`
    SELECT e.currency,e.amount_minor::text,e.exchange_rate::text FROM expenses e
    WHERE e.id=$1 AND e.party_id=$2 AND e.payable_id IS NULL AND e.reversal_of_id IS NULL AND e.amount_minor>0
      AND EXISTS(SELECT FROM audit_log a WHERE a.action='expense.prepayment' AND a.entity='expense' AND a.entity_id=e.id::text)
      AND NOT EXISTS(SELECT FROM expenses v WHERE v.reversal_of_id=e.id) FOR UPDATE`,[doc.expenseId,inv.party_id]);
  invariant(e,"advance_source_missing","An unreversed approved advance for this company is required");
  invariant(e.currency===inv.currency,"advance_fx_evidence_required","Original advance lacks the invoice-currency rate");
  const {rows:[spent]}=await c.query("SELECT coalesce(sum(paid_minor),0)::text AS used FROM expense_payable_allocations WHERE expense_id=$1",[doc.expenseId]);
  const remaining=await outstanding(c,inv.payable_id);expected(remaining,doc);
  const amount=BigInt(doc.amountMinor);
  invariant(amount<=BigInt(e.amount_minor)-BigInt(spent.used) && amount<=remaining,"advance_exceeds_balance","Amount exceeds the remaining advance or payable");
  const {rows:[a]}=await c.query("INSERT INTO expense_payable_allocations(expense_id,payable_id,paid_minor,payable_currency,payable_exchange_rate,settled_minor) VALUES($1,$2,$3,$4,$5,$3) RETURNING id",
    [doc.expenseId,inv.payable_id,doc.amountMinor,inv.currency,e.exchange_rate]);
  return {allocationId:a.id,expenseId:doc.expenseId,nativeMinor:doc.amountMinor};
}
async function returnStock(c:DbClient,doc:SupplierDocument,inv:Invoice,actor:InventoryActor):Promise<Effect>{
  const line=inv.match_plan.lines.find(l=>l.invoiceLineId===doc.lineId);
  invariant(line?.lineTotalMinor!=null && typeof doc.receiptLineId==="string","invalid_document","Choose an invoiced receipt line");
  const {rows:[source]}=await c.query<{id:string;item_id:number;location_id:string;allocation:string}>(`
    SELECT l.id,l.item_id,l.location_id,(SELECT sum(a.base_qty)::text FROM inventory_effective_invoice_allocations a
      WHERE a.invoice_id=$1 AND a.invoice_line_id=$2 AND a.receipt_line_id=$3) AS allocation
    FROM stock_lots l WHERE l.receipt_line_id=$3`,[doc.invoiceId,doc.lineId,doc.receiptLineId]);
  invariant(source?.allocation,"return_source_missing","No documented source lot and allocation");
  await c.query("SELECT id FROM inventory_items WHERE id=$1 FOR UPDATE",[source.item_id]);
  const [lot]=await lots(c,[source.id]),[place]=await locations(c,[source.location_id]);
  invariant(lot && place?.kind==="store" && place.is_active,"return_source_missing","Receipted store lot required");
  await verifyLedgerReconciliation(c,[source.item_id]);
  const qty=quantityAtoms(doc.quantity,basePrecision(lot));
  const available=locationCapacity(lot,source.location_id,await balances(c)).available;
  const {rows:[prior]}=await c.query(`SELECT coalesce(sum(base_qty),0)::text AS all_qty,
    coalesce(sum(base_qty) FILTER(WHERE receipt_line_id=$3),0)::text AS source_qty FROM inventory_supplier_documents
    WHERE invoice_id=$1 AND line_id=$2 AND kind='supplier.return.stock'`,[doc.invoiceId,doc.lineId,doc.receiptLineId]);
  const before=quantityAtoms(prior.all_qty,3,true), denom=quantityAtoms(line.matchedBaseQuantity);
  invariant(qty<=available && qty+quantityAtoms(prior.source_qty,3,true)<=quantityAtoms(source.allocation) && before+qty<=denom,
    "return_exceeds_source","Return exceeds allocated, unreturned store stock");
  const charges=inv.match_plan.charges.find(a=>a.invoiceLineId===doc.lineId);
  const total=BigInt(line.lineTotalMinor)+BigInt(charges?.shippingMinor??0)-BigInt(charges?.discountMinor??0);
  invariant(total>=0n,"return_source_mismatch","Negative line value");
  const nativeMinor=Number((before+qty)*total/denom-before*total/denom),quantity=quantityText(qty);
  const {rows:[m]}=await c.query("INSERT INTO inventory_movements(item_id,kind,qty,reason,created_by,is_return) VALUES($1,'out',$2,$3,$4,true) RETURNING id",
    [source.item_id,quantity,doc.reason,actor.username]);
  await c.query("INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",[randomUUID(),m.id,source.id,source.location_id,quantity]);
  return {movementId:m.id,lineId:doc.lineId,receiptLineId:doc.receiptLineId,quantity,nativeMinor};
}
async function credit(c:DbClient,doc:SupplierDocument,inv:Invoice,actor:InventoryActor):Promise<Effect>{
  invariant(uuid(doc.returnId),"invalid_document","Choose a physical return document");
  const {rows:[r]}=await c.query(`SELECT native_minor::text FROM inventory_supplier_documents d
   WHERE d.id=$1 AND d.kind='supplier.return.stock' AND d.invoice_id=$2 AND d.realm_id=$3
   AND NOT EXISTS(SELECT FROM inventory_supplier_documents v WHERE v.prior_id=d.id) FOR UPDATE`,[doc.returnId,doc.invoiceId,doc.authority.realmId]);
  invariant(r,"return_credit_unavailable","Return already credited or outside invoice");
  const remaining=await outstanding(c,inv.payable_id);expected(remaining,doc);
  const native=BigInt(r.native_minor);
  invariant(native>0n && native<=remaining,"credit_exceeds_payable","Credit exceeds unpaid balance; reverse original payment separately");
  const {rows:[a]}=await c.query("INSERT INTO payable_adjustments(payable_id,delta_minor,reason,created_by) VALUES($1,-$2::bigint,$3,$4) RETURNING id",
    [inv.payable_id,native.toString(),doc.reason,actor.username]);
  return {priorId:doc.returnId,adjustmentId:a.id,nativeMinor:Number(native)};
}
async function reverse(c:DbClient,doc:SupplierDocument,inv:Invoice,actor:InventoryActor):Promise<Effect>{
  invariant(positive(doc.expenseId),"invalid_document","Choose an original payment");
  const {rows:[e]}=await c.query("SELECT amount_minor FROM expenses WHERE id=$1 AND payable_id=$2 AND party_id=$3 AND amount_minor>0 AND reversal_of_id IS NULL FOR UPDATE",
    [doc.expenseId,inv.payable_id,inv.party_id]);
  invariant(e,"payment_source_mismatch","Original voucher must belong to the selected invoice");
  const result=await voidExpenseInTx(c,doc.expenseId,{actor:actor.username,actorRole:actor.role,reason:doc.reason});
  invariant(result.ok && result.voidedId,"payment_reversal_unavailable","Original voucher cannot be reversed");
  return {expenseId:result.voidedId,sourceExpenseId:doc.expenseId};
}
export async function postSupplierDocument(signed:SessionPayload,input:SupplierDocument){
  invariant(input && Object.hasOwn(supplierDocumentPermissions,input.kind) && uuid(input.id) && uuid(input.invoiceId)
    && typeof input.reason==="string" && input.reason.trim().length>=3 && input.reason.length<=2000,"invalid_document","Exact supplier source and reason required");
  const saved=JSON.parse(inventoryRecoveryIdentity(input)) as SupplierDocument;
  return withStageInventoryTargetProof(proof=>withTransaction(getPool(),async c=>{
    const fresh=await revalidateSessionInTransaction(signed,c);invariant(fresh,"supplier_reauthentication_required","Sign in required");
    const actor={...fresh,session:fresh};
    await requireInventoryAction(c,actor,"finance.suppliers.view",fresh.role==="admin");
    await requireInventoryAction(c,actor,supplierDocumentPermissions[saved.kind],false);
    if(saved.kind==="supplier.return.stock") await requireInventoryAction(c,actor,"inventory.orders.view",fresh.role==="admin");
    if(saved.kind==="supplier.payment.reverse"){
      invariant(actor.role==="admin","operation_forbidden","Existing cash-void eligibility required");
      await requireInventoryAction(c,actor,"finance.expenses.void",true);
    }
    const claims=await proof?.current(c,fresh);
    invariant(claims && saved.authority?.realmId===claims.realmId && saved.authority.subjectId===claims.subjectId,
      "supplier_saved_authority_mismatch","Verified target and subject required");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["supplier.document:"+saved.id]);
    const {rows:[schema]}=await c.query("SELECT to_regclass('inventory_supplier_documents') IS NOT NULL AS installed");
    invariant(schema.installed,"schema_not_ready","Supplier document proposal is not installed");
    const {rows:[prior]}=await c.query("SELECT intent,result,realm_id,subject_id FROM inventory_supplier_documents WHERE id=$1",[saved.id]);
    if(prior){
      invariant(prior.realm_id===claims.realmId && prior.subject_id===claims.subjectId
        && inventoryRecoveryIdentity(prior.intent)===inventoryRecoveryIdentity(saved),"idempotency_conflict","Document identifier already used");
      return prior.result as Effect;
    }
    invariant(saved.authority.executionEpochId===claims.generation,"supplier_saved_authority_mismatch","Earlier-generation absent command remains held");
    const {rows:[inv]}=await c.query<Invoice>(`
      SELECT l.payable_id,p.party_id,p.currency,s.realm_id,i.match_plan,
      EXISTS(SELECT FROM supplier_invoice_cancellations v WHERE v.invoice_id=i.id) AS cancelled
      FROM inventory_effective_supplier_invoices i JOIN supplier_invoice_postings s ON s.invoice_id=i.id
      JOIN supplier_invoice_payable_links l ON l.invoice_id=i.id JOIN payables p ON p.id=l.payable_id WHERE i.id=$1`,[saved.invoiceId]);
    invariant(inv?.realm_id===claims.realmId,"supplier_saved_authority_mismatch","This accounting source belongs to another target");
    await c.query("SELECT id FROM parties WHERE id=$1 AND kind='supplier' FOR UPDATE",[inv.party_id]);
    await c.query("SELECT id FROM payables WHERE id=$1 FOR UPDATE",[inv.payable_id]);
    const {rows:[status]}=await c.query("SELECT EXISTS(SELECT FROM supplier_invoice_cancellations WHERE invoice_id=$1) AS cancelled",[saved.invoiceId]);
    invariant(!status.cancelled,"invoice_cancelled","Invoice cancelled");
    const effect=saved.kind==="supplier.advance.apply"?await advance(c,saved,inv):saved.kind==="supplier.return.stock"?await returnStock(c,saved,inv,actor)
      :saved.kind==="supplier.return.credit"?await credit(c,saved,inv,actor):await reverse(c,saved,inv,actor);
    await c.query(`INSERT INTO inventory_supplier_documents(id,kind,invoice_id,payable_id,realm_id,subject_id,generation,actor_id,intent,prior_id,allocation_id,movement_id,adjustment_id,expense_id,line_id,receipt_line_id,base_qty,native_minor,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb)`,
      [saved.id,saved.kind,saved.invoiceId,inv.payable_id,claims.realmId,claims.subjectId,claims.generation,actor.userId,JSON.stringify(saved),
       effect.priorId,effect.allocationId,effect.movementId,effect.adjustmentId,effect.expenseId,effect.lineId,effect.receiptLineId,effect.quantity,effect.nativeMinor,JSON.stringify(effect)]);
    await writeInventoryAudit(c,actor,"supplier_financial_document",saved.id,saved.kind,{invoiceId:saved.invoiceId,reason:saved.reason,...effect});
    return effect;
  }));
}

export interface SupplierDocumentChoices {
  advances:{id:number;voucher:string;availableMinor:number;currency:string}[];
  returns:{id:string;invoice:string;amountMinor:number}[];
  payments:{id:number;invoice:string;voucher:string;paidMinor:number;currency:string}[];
}
export async function supplierDocumentChoices(signed:SessionPayload,orderId:string,kinds:SupplierDocumentKind[]):Promise<SupplierDocumentChoices>{
  const choices:SupplierDocumentChoices={advances:[],returns:[],payments:[]};
  if (!kinds.length) return choices;
  return withStageInventoryTargetProof(proof=>withTransaction(getPool(),async c=>{
    const fresh=await revalidateSessionInTransaction(signed,c);invariant(fresh,"supplier_reauthentication_required","Sign in required");
    const actor={...fresh,session:fresh};await requireInventoryAction(c,actor,"finance.suppliers.view",fresh.role==="admin");
    const claims=await proof?.current(c,fresh);invariant(claims,"supplier_canonical_identity_required","Target binding required");
    const allowed=async(kind:SupplierDocumentKind)=>kinds.includes(kind) && inventoryAllowed(c,actor,supplierDocumentPermissions[kind],false);
    if(await allowed("supplier.advance.apply")){
      const rows=await c.query(`SELECT e.id,e.voucher_number voucher,e.currency,
       (e.amount_minor-coalesce((SELECT sum(a.paid_minor) FROM expense_payable_allocations a WHERE a.expense_id=e.id),0))::text available
       FROM expenses e WHERE e.party_id IN(SELECT supplier_party_id FROM supplier_invoices WHERE order_id=$1)
       AND e.payable_id IS NULL AND e.amount_minor>0 AND e.reversal_of_id IS NULL
       AND EXISTS(SELECT FROM audit_log a WHERE a.action='expense.prepayment' AND a.entity='expense' AND a.entity_id=e.id::text)
       AND NOT EXISTS(SELECT FROM expenses v WHERE v.reversal_of_id=e.id) ORDER BY e.id DESC LIMIT 100`,[orderId]);
      choices.advances=rows.rows.filter(e=>Number(e.available)>0).map(e=>({id:e.id,voucher:e.voucher,currency:e.currency,availableMinor:Number(e.available)}));
    }
    if(await allowed("supplier.return.credit")){
      const {rows}=await c.query(`SELECT d.id,d.invoice_id,d.native_minor FROM inventory_supplier_documents d JOIN supplier_invoices i ON i.id=d.invoice_id
        WHERE i.order_id=$1 AND d.realm_id=$2 AND d.kind='supplier.return.stock' AND NOT EXISTS(SELECT FROM inventory_supplier_documents v WHERE v.prior_id=d.id)
        ORDER BY d.created_at DESC,d.id LIMIT 100`,[orderId,claims.realmId]);
      choices.returns=rows.map(r=>({id:r.id,invoice:r.invoice_id,amountMinor:Number(r.native_minor)}));
    }
    if(fresh.role==="admin" && await allowed("supplier.payment.reverse")){
      const rows=await c.query(`SELECT e.id,l.invoice_id,e.voucher_number,e.amount_minor,e.currency FROM expenses e JOIN supplier_invoice_payable_links l ON l.payable_id=e.payable_id
        JOIN supplier_invoices i ON i.id=l.invoice_id JOIN supplier_invoice_postings s ON s.invoice_id=i.id
        WHERE i.order_id=$1 AND s.realm_id=$2 AND e.reversal_of_id IS NULL AND e.amount_minor>0
        AND NOT EXISTS(SELECT FROM expenses v WHERE v.reversal_of_id=e.id) ORDER BY e.id DESC LIMIT 100`,[orderId,claims.realmId]);
      choices.payments=rows.rows.map(r=>({id:r.id,invoice:r.invoice_id,voucher:r.voucher_number,paidMinor:Number(r.amount_minor),currency:r.currency}));
    }
    return choices;
  }));
}
