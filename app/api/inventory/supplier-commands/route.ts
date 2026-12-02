import {requireSession} from "@/lib/session";
import {readJsonBody,bodyErrorResponse} from "@/lib/http-body";
import {JSON_BODY_LIMIT_BYTES} from "@/lib/security-limits";
import type {SupplierAdmission,SupplierIntent} from "@/lib/inventory-supplier-protocol";
import {InventoryDomainError,invariant} from "@/lib/inventory-domain/quantities";
import {inventoryIntegrationEnabled} from "@/lib/inventory-domain/rollout";
import {stageSupplierTransport,supplierSources,supplierButtons} from "@/lib/inventory-domain/stage-supplier";

import {supplierDocumentPermissions} from "@/lib/inventory-domain/supplier-document-actions";
import {postSupplierDocument,supplierDocumentChoices,type SupplierDocument} from "@/lib/inventory-domain/supplier-documents";

export const dynamic="force-dynamic";
const reply = (data:unknown,status=200) => Response.json(data,{status,headers:{"Cache-Control":"private, no-store","Vary":"Cookie, Authorization"}});
async function handle(request:Request) {
  const session=await requireSession();
  if (!session) return reply({code:"supplier_reauthentication_required"},401);
  if (!inventoryIntegrationEnabled() || process.env.INVENTORY_TARGET_REHEARSAL!=="local-synthetic")
    return reply({code:"inventory_integration_disabled"},503);
  try {
    const transport=stageSupplierTransport(session);
    if (request.method==="GET") {
      const params=new URL(request.url).searchParams;
      if (params.get("view")==="orders") return reply(await supplierSources(session,Number(params.get("offset")??"0")));
      const view=await transport.read(params.get("orderId")??"");
      const permissions=await supplierButtons(session);
      const choices=await supplierDocumentChoices(session,params.get("orderId")??"",permissions.documentActions);
      return reply({...view,choices,documentActions:permissions.documentActions,invoices:view.invoices.map(row=>({...row,canRevise:row.canRevise&&permissions.record,
        canPost:row.canPost&&permissions.record,canCompleteNumber:row.canCompleteNumber&&permissions.record,
        canCancel:row.canCancel&&permissions.cancel}))});
    }
    const body=await readJsonBody(request,JSON_BODY_LIMIT_BYTES) as Record<string,unknown>;
    invariant(body && typeof body === "object" && !Array.isArray(body),"invalid_document","Invalid supplier command");
    if (typeof body.command === "string" && Object.hasOwn(supplierDocumentPermissions,body.command)) {
      const doc=body.document as SupplierDocument;
      invariant(doc?.kind===body.command,"invalid_document","Select the exact document");
      return reply(await postSupplierDocument(session,doc),201);
    }
    switch(body.command){
      case "supplier.admit": return reply(await transport.admit(body.intent as SupplierIntent),201);
      case "supplier.execute": return reply(await transport.execute(body.admission as SupplierAdmission));
      case "supplier.retire":
        invariant(typeof body.reason==="string" && body.reason.trim().length>=3 && body.reason.length<=2000,"reason_required","Missing reason");
        return reply(await transport.execute(body.admission as SupplierAdmission,body.reason));
      default: return reply({code:"invalid_document"},400);
    }
  } catch(error) {
    const bounded=bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InventoryDomainError) {
      const code=error.code;
      const status=code==="supplier_reauthentication_required"?401
        :code.includes("forbidden")||code==="supplier_saved_authority_mismatch"?403
        :code==="supplier_canonical_identity_required"||code==="schema_not_ready"?503
        :code==="not_found"?404:code.startsWith("invalid_")||code==="reason_required"?400:409;
      return reply({code},status);
    }
    return reply({code:"supplier_unavailable"},503);
  }
}
export const GET=handle;
export const POST=handle;
