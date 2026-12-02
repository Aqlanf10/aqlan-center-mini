import { inventoryIntegrationEnabled, INVENTORY_DISABLED_MESSAGE } from "@/lib/inventory-domain/rollout";
import { NextResponse } from "next/server";
import { readStaffActionOverride } from "@/lib/staff-access-store";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { recordVarianceReview, type VarianceInput, type VarianceStep } from "@/lib/inventory-domain/custody-variance";
import { openingImport } from "@/lib/inventory-domain/opening-import";
import type { OpeningSheet } from "@/lib/inventory-domain/opening-import-fields";
import { stageReferenceTransport } from "@/lib/inventory-domain/stage-reference";
import type { ReferenceIntent } from "@/lib/inventory-reference-protocol";
import { legacyProcurementCommandAllowed, procurementCommandAction, procurementViewAction } from "@/lib/inventory-domain/staff-actions";
import { requireSession } from "@/lib/session";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { InventoryDomainError, invariant } from "@/lib/inventory-domain/quantities";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_SAFE_INVENTORY_ERROR_MESSAGE,
  publicInventoryErrorCode,
  safeInventoryErrorMessage,
} from "@/lib/inventory-domain/presentation";
import {
  submitPurchaseRequest,
  revisePurchaseRequest,
  approvePurchaseRequest,
  issuePurchaseOrder,
  amendPurchaseOrder,
  postInspectedReceipt,
  observeInspectedReceipt,
  resolveQuarantineReceipt,
  recordSupplierInvoiceMatch,
  readProcurementRequests,
  readReplenishmentPreview,
  readProcurementCatalog,
  readProcurementWorkbench,
  type InventoryActor,
} from "@/lib/inventory-domain/procurement-store";
import {
  dispatchCustodyTransfer,
  setCustodyTarget,
  acknowledgeCustodyTransfer,
  reconcileHistoricalMovements,
  recordCustodyUsage,
  recordCustodyStocktake,
  closeCustodyPackage,
  proposeAnnualCustodySettlement,
  objectCustodySettlement,
  approveCustodyWaste,
  readDoctorCustody,
  type CustodyDispatch,
  type CustodyAcknowledgement,
  type LegacyReconciliationInput,
  type CustodyUsageInput,
  type CustodyStocktakeInput,
  type CustodyPackageClosureInput,
  type CustodySettlementProposalInput,
  type CustodySettlementObjectionInput,
  type CustodyWasteApprovalInput,
} from "@/lib/inventory-domain/custody-store";
import type { RequestRevision, PurchaseOrder, ReceiptRevision, SupplierInvoiceRevision } from "@/lib/inventory-domain/procurement";
import { approveReplacement } from "@/lib/inventory-domain/replacement-receipts";
export const dynamic = "force-dynamic";

const CONFLICT_CODES = new Set([
  "stale_version",
  "stale_order",
  "stale_approval",
  "idempotency_conflict",
  "invalid_transition",
  "source_overallocated",
  "source_budget_exceeded",
  "overdelivery",
  "order_amendment_required",
  "replacement_overallocated",
  "replacement_required",
  "receipt_already_invoiced",
  "quarantine_overresolved",
  "already_reconciled",
  "legacy_source_reconciliation_required",
  "duplicate_consumption",
  "package_or_evidence_already_closed",
  "transfer_overacknowledged",
  "duplicate_settlement_adjustment",
  "unposted_settlement_adjustment",
  "settlement_source_mismatch",
]);

function failure(error: unknown) {
  const bounded = bodyErrorResponse(error);
  if (bounded) return bounded;
  if (error instanceof InventoryDomainError) {
    const publicCode = publicInventoryErrorCode(error.code);
    const status =
      publicCode === "schema_not_ready"
        ? 503
        : publicCode.includes("forbidden")
          ? 403
          : publicCode === "not_found"
            ? 404
            : CONFLICT_CODES.has(publicCode)
              ? 409
              : 400;
    return NextResponse.json(
      {
        code: publicCode,
        message:
          status === 503
            ? "دورة المشتريات بانتظار اعتماد ترحيل المخطط. لم تُسجّل العملية."
            : safeInventoryErrorMessage(error, DEFAULT_SAFE_INVENTORY_ERROR_MESSAGE),
      },
      { status },
    );
  }
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    return NextResponse.json(
      { code: "duplicate_document", message: "هذا المستند أو مصدره مسجّل بالفعل. راجع العملية الأصلية." },
      { status: 409 },
    );
  }
  const correlationId = randomUUID();
  const rawErrorName = error instanceof Error ? error.name : typeof error;
  const errorType = /^[A-Za-z0-9_]{1,48}$/.test(rawErrorName) ? rawErrorName : "Error";
  console.error(
    JSON.stringify({
      event: "inventory_api_error",
      correlationId,
      code: "inventory_unavailable",
      errorType,
    }),
  );
  return NextResponse.json(
    {
      code: "inventory_unavailable",
      correlationId,
      message: "تعذّر تأكيد العملية. استعلم عن النتيجة واستخدم مفتاح العملية نفسه عند إعادة المحاولة.",
    },
    { status: 500 },
  );
}
const record=(value:unknown):Record<string,unknown>=>{invariant(value!==null && typeof value==="object" && !Array.isArray(value),"invalid_body","A document object is required");return value as Record<string,unknown>;};
function list(value:unknown,max=100):Record<string,unknown>[] {invariant(Array.isArray(value) && value.length<=max,"invalid_lines","Document lines must be a bounded array");return value.map(record);}
function shape(document:unknown,command:string){const source=record(document);invariant(typeof source.id==="string" && Number.isSafeInteger(source.version),"invalid_document","A document ID and version are required");for(const line of list(source.lines)){
  if(command==="request.submit"||command==="order.issue"||command==="order.amend"){record(line.conversion);}
  if(command==="order.issue"||command==="order.amend"){record(line.price);list(line.sources);}
  if(command==="receipt.post"){list(line.portions);}
  if(command==="invoice.match"){record(line.price);list(line.receiptAllocations);}
}return source;}
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "سجّل الدخول." }, { status: 401 });
  if (!inventoryIntegrationEnabled()) return disabled();
  const actor = { ...session, session };
  try {
    const query = new URL(request.url).searchParams;
    const view = query.get("view");
    if (view === "first-use-readiness") return NextResponse.json(await stageReferenceTransport.readiness(session));
    if (view === "reference-setup") return NextResponse.json(await stageReferenceTransport.read(session, query.get("query") ?? "", Number(query.get("page") ?? "0")));
    const legacy = view === "workbench" || view === "replenishment-review" || view === "receipt-result" ? session.role === "admin" : ["admin", "doctor", "reception"].includes(session.role);
    invariant(await staffActionAllowed(session, procurementViewAction(view), legacy), "operation_forbidden", "View is not authorized");
    if (view === "receipt-result") return NextResponse.json(await observeInspectedReceipt(actor, query.get("operationKey") ?? "", query.get("receiptId") ?? ""));
    if (view === "replenishment-review") return NextResponse.json(await readReplenishmentPreview(actor, query.get("requestId") ?? ""));
    if (view === "workbench") return NextResponse.json(await readProcurementWorkbench(actor, Number(query.get("requestOffset") ?? "0"), Number(query.get("orderOffset") ?? "0")));
    if (view === "custody") return NextResponse.json(await readDoctorCustody(actor, Number(query.get("offset") ?? "0")));
    if (view === "catalog") return NextResponse.json(await readProcurementCatalog(actor));
    const offset = Number(query.get("offset") ?? "0");
    invariant(Number.isSafeInteger(offset) && offset >= 0 && offset <= 100000, "invalid_page", "Invalid page offset");
    return NextResponse.json(await readProcurementRequests(actor, offset));
  } catch (error) { return failure(error); }
}

export async function POST(request:Request){const session=await requireSession();if(!session)return NextResponse.json({message:"سجّل الدخول."},{status:401});if(!inventoryIntegrationEnabled())return disabled();try{
  const source=record(await readJsonBody(request,JSON_BODY_LIMIT_BYTES));const command=String(source.command??"");
  const referenceMode = command.startsWith("reference.") ? command.slice("reference.".length) : "";
  if (referenceMode === "admit" || referenceMode === "execute" || referenceMode === "lookup" || referenceMode === "retire") {
    const intent = record(source.intent) as unknown as ReferenceIntent;
    return NextResponse.json(await stageReferenceTransport.command(session, intent, referenceMode, typeof source.reason === "string" ? source.reason : undefined));
  }
  invariant(typeof source.operationKey==="string","invalid_operation_key","Operation key is required");
  const action = procurementCommandAction(command);
  invariant(action, "invalid_command", "Use a supported procurement transition");
  const legacy = legacyProcurementCommandAllowed(command, session.role);
  invariant(await staffActionAllowed(session, action, legacy), "operation_forbidden", "Command is not authorized");
  const actor:InventoryActor={userId:session.userId,username:session.username,role:session.role,session};
  async function respond(result: Record<string, unknown>, init?: ResponseInit) {
    // Custody counts, package evidence and usage receipts contain operational
    // quantities. Preserve these non-monetary receipt fields on first use and retry.
    if (["request.submit", "request.revise", "request.approve", "custody.target.set",
      "custody.dispatch", "custody.acknowledge", "custody.consume", "custody.return_to_store",
      "custody.stocktake", "custody.close_package", "custody.approve_waste",
      "custody.object_settlement", "legacy.reconcile"].includes(command)) return NextResponse.json(result, init);
    const cost = (await readStaffActionOverride(actor.session!, "inventory.costs.view")) ?? actor.role === "admin";
    if (cost) return NextResponse.json(result, init);
    // A replay can contain an order or valuation written under an older grant.
    // Return only document identity and transition state to an unpriced operator.
    const { id, version, status, kind, replayed } = result;
    return NextResponse.json({ id, version, status, kind, replayed }, init);
  }
  switch(command){
    case "opening.preview":
    case "opening.apply":{
      const sheet=record(source.sheet) as unknown as OpeningSheet;
      if(command==="opening.apply")invariant(typeof source.digest==="string","invalid_document","Review the import first");
      return NextResponse.json(await openingImport(actor,source.operationKey,sheet,command==="opening.apply" ? source.digest as string : undefined));
    }
    case "custody.variance.investigate":
    case "custody.variance.approve":
    case "custody.variance.reopen":
      return NextResponse.json(await recordVarianceReview(actor,source.operationKey,command.slice("custody.variance.".length) as VarianceStep,
        record(source.variance) as unknown as VarianceInput),{status:201});
    case "custody.target.set": return respond(await setCustodyTarget(actor,source.operationKey,record(source.target) as unknown as Parameters<typeof setCustodyTarget>[2]), { status: 201 });
    case "request.revise":{const revision=record(source.revision);record(revision.value);return respond(await revisePurchaseRequest(actor,source.operationKey,revision as unknown as Parameters<typeof revisePurchaseRequest>[2]),{status:201});}
    case "custody.dispatch":{const transfer=record(source.transfer);list(transfer.lines);return respond(await dispatchCustodyTransfer(actor,source.operationKey,transfer as unknown as CustodyDispatch),{status:201});}
    case "custody.acknowledge":{const acknowledgement=record(source.acknowledgement);list(acknowledgement.lines);return respond(await acknowledgeCustodyTransfer(actor,source.operationKey,acknowledgement as unknown as CustodyAcknowledgement),{status:201});}
    case "custody.consume":{const usage=record(source.usage ?? source.document);return respond(await recordCustodyUsage(actor,source.operationKey,{...usage,kind:usage.kind==="approved_waste"?"approved_waste":"consumed"} as unknown as CustodyUsageInput),{status:201});}
    case "custody.return_to_store":{const usage=record(source.usage ?? source.document);return respond(await recordCustodyUsage(actor,source.operationKey,{...usage,kind:"returned_to_store"} as unknown as CustodyUsageInput),{status:201});}
    case "custody.stocktake":{const stocktake=record(source.stocktake ?? source.document);return respond(await recordCustodyStocktake(actor,source.operationKey,stocktake as unknown as CustodyStocktakeInput),{status:201});}
    case "custody.close_package":{const closure=record(source.packageClosure ?? source.document);return respond(await closeCustodyPackage(actor,source.operationKey,closure as unknown as CustodyPackageClosureInput),{status:201});}
    case "custody.propose_settlement":{const settlement=record(source.settlement ?? source.document);return respond(await proposeAnnualCustodySettlement(actor,source.operationKey,settlement as unknown as CustodySettlementProposalInput),{status:201});}
    case "custody.object_settlement":{const objection=record(source.objection ?? source.document);return respond(await objectCustodySettlement(actor,source.operationKey,objection as unknown as CustodySettlementObjectionInput),{status:201});}
    case "custody.approve_waste":{const approval=record(source.wasteApproval ?? source.document);return respond(await approveCustodyWaste(actor,source.operationKey,approval as unknown as CustodyWasteApprovalInput),{status:201});}
    case "legacy.reconcile":{const reconciliation=record(source.reconciliation ?? source.document);return respond(await reconcileHistoricalMovements(actor,source.operationKey,reconciliation as unknown as LegacyReconciliationInput),{status:201});}
    case "request.submit":shape(source.document,command);return respond(await submitPurchaseRequest(actor,source.operationKey,{...source.document as RequestRevision,requestedBy:actor.userId}),{status:201});
    case "request.approve":{const approval=record(source.approval);list(approval.decisions);invariant(typeof approval.requestId==="string"&&Number.isSafeInteger(approval.version),"invalid_approval","Approval targets an exact request/version");return respond(await approvePurchaseRequest(actor,source.operationKey,approval as Parameters<typeof approvePurchaseRequest>[2]));}
    case "receipt.replacement.approve": return NextResponse.json(await approveReplacement(actor,source.operationKey,record(source.document) as unknown as Parameters<typeof approveReplacement>[2]),{status:201});
    case "order.issue":shape(source.document,command);return respond(await issuePurchaseOrder(actor,source.operationKey,source.document as PurchaseOrder),{status:201});
    case "order.amend":{const amendment=record(source.amendment ?? source.document);shape(amendment.order,command);invariant(typeof amendment.reason==="string","reason_required","Amendment reason is required");return respond(await amendPurchaseOrder(actor,source.operationKey,{order:amendment.order as PurchaseOrder,reason:amendment.reason}),{status:201});}
    case "receipt.post":shape(source.document,command);return respond(await postInspectedReceipt(actor,source.operationKey,source.document as ReceiptRevision),{status:201});
    case "quarantine.resolve":{const resolution=record(source.resolution ?? source.document);return respond(await resolveQuarantineReceipt(actor,source.operationKey,resolution as unknown as Parameters<typeof resolveQuarantineReceipt>[2]),{status:201});}
    case "invoice.match":shape(source.document,command);return respond(await recordSupplierInvoiceMatch(actor,source.operationKey,source.document as SupplierInvoiceRevision),{status:201});
    default:throw new InventoryDomainError("invalid_command","Use a supported procurement transition");
  }
}catch(error){return failure(error);}}

function disabled() {
  return NextResponse.json({ code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE }, { status: 503 });
}
