import "server-only";
import type { SessionPayload } from "../auth";
import {getPool} from "../db";
import {withTransaction} from "../transactions";
import {revalidateSessionInTransaction} from "../session";
import {createSupplierTransport} from "./supplier-transport";
import {requireInventoryAction, inventoryAllowed} from "./procurement-store";
import {invariant} from "./quantities";
import {withStageInventoryTargetProof} from "./stage-target-proof";

import {supplierDocumentPermissions,type SupplierDocumentKind} from "./supplier-document-actions";

export function stageSupplierTransport(signed: SessionPayload) {
  return createSupplierTransport({
    run(action, work) {
      return withStageInventoryTargetProof(proof => withTransaction(getPool(), async client => {
        const session = await revalidateSessionInTransaction(signed, client);
        invariant(session, "supplier_reauthentication_required", "Staff session expired");
        const actor = {...session, session};
        await requireInventoryAction(client, actor, action, session.role === "admin");
        const claims = await proof?.current(client, session);
        invariant(claims, "supplier_canonical_identity_required", "Verified external target and subject required");
        return work(client,actor,{realmId:claims.realmId,subjectId:claims.subjectId,executionEpochId:claims.generation});
      }));
    }
  });
}

export async function supplierButtons(signed: SessionPayload) {
  return withTransaction(getPool(), async client => {
    const session = await revalidateSessionInTransaction(signed, client);
    invariant(session, "supplier_reauthentication_required", "Staff session expired");
    const actor = {...session,session};
    await requireInventoryAction(client, actor,"finance.suppliers.view",session.role === "admin");
    const documentActions:SupplierDocumentKind[]=[];
    const {rows:[schema]}=await client.query("SELECT to_regclass('inventory_supplier_documents') IS NOT NULL AS installed");
    if(schema.installed){
      for(const kind of Object.keys(supplierDocumentPermissions) as SupplierDocumentKind[]){
        if(kind==="supplier.payment.reverse" && (session.role!=="admin" || !await inventoryAllowed(client,actor,"finance.expenses.void",true))) continue;
        if(kind==="supplier.return.stock" && !await inventoryAllowed(client,actor,"inventory.orders.view",session.role==="admin")) continue;
        if(await inventoryAllowed(client,actor,supplierDocumentPermissions[kind],false)) documentActions.push(kind);
      }
    }
    return {documentActions,
      record:await inventoryAllowed(client,actor,"inventory.supplier-invoices.record",session.role === "admin"),
      cancel:await inventoryAllowed(client,actor,"inventory.supplier-invoices.cancel",session.role === "admin"),
    };
  });
}

type Workbench = Awaited<ReturnType<typeof import("./procurement-store").readProcurementWorkbench>>;
export type SupplierSources = Pick<Workbench,"orders"|"suppliers"|"receipts"|"quarantineDispositions">;

export async function supplierSources(signed:SessionPayload, offset:number):Promise<SupplierSources> {
  invariant(Number.isSafeInteger(offset) && offset>=0 && offset<=100000,"invalid_page","Invalid page");
  return withStageInventoryTargetProof(proof => withTransaction(getPool(),async client=>{
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const actor = {...signed,session:signed};
    await requireInventoryAction(client,actor,"finance.suppliers.view",signed.role==="admin");
    invariant(await proof?.current(client,signed),"supplier_canonical_identity_required","Verified target required");
    const orders=await client.query<Workbench["orders"][number]>(`
      SELECT p.id,coalesce(a.doc,p.document) AS document FROM purchase_orders p
      LEFT JOIN LATERAL (SELECT result->'order' AS doc FROM inventory_operations
        WHERE scope='order.amend' AND result->>'id'=p.id::text ORDER BY (result->>'version')::int DESC,created_at DESC LIMIT 1) a ON true
      WHERE p.branch_key='clinic' ORDER BY p.created_at DESC,p.id LIMIT 20 OFFSET $1`,[offset]);
    const ids=orders.rows.map(row=>row.id);
    const suppliers=await client.query<Workbench["suppliers"][number]>(
      "SELECT id,name FROM parties WHERE kind='supplier' AND id=ANY($1::int[]) ORDER BY id",[orders.rows.map(row=>row.document.supplierPartyId)]);
    const receipts=await client.query<Workbench["receipts"][number]>(
      "SELECT id,order_id,document FROM goods_receipt_lines WHERE order_id=ANY($1::uuid[]) ORDER BY receipt_id,id LIMIT 1001",[ids]);
    invariant(receipts.rows.length<=1000,"source_evidence_too_large","Too many receipt lines");
    const {rows:[schema]}=await client.query("SELECT to_regclass('quarantine_dispositions') IS NOT NULL AS present");
    const dispositions=schema.present?await client.query<Workbench["quarantineDispositions"][number]>(
      "SELECT id::text,receipt_line_id,order_id::text,order_line_id,action,base_qty::text,''::text AS reason FROM quarantine_dispositions WHERE order_id=ANY($1::uuid[]) ORDER BY created_at,id LIMIT 1001",[ids]):{rows:[]};
    invariant(dispositions.rows.length<=1000,"source_evidence_too_large","Too many disposition records");
    return {orders:orders.rows,suppliers:suppliers.rows,receipts:receipts.rows,quarantineDispositions:dispositions.rows};
  }));
}
