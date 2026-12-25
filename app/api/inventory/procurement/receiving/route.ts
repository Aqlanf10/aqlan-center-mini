import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { inventoryIntegrationEnabled, INVENTORY_DISABLED_MESSAGE } from "@/lib/inventory-domain/rollout";
import {
  DEFAULT_SAFE_INVENTORY_ERROR_MESSAGE,
  publicInventoryErrorCode,
  safeInventoryErrorMessage,
} from "@/lib/inventory-domain/presentation";
import {
  OPERATIONAL_RECEIVING_COMMANDS,
  assertNoFinancialPayload,
  canApproveInventoryFinancials,
} from "@/lib/inventory-domain/receiving-operations";
import {
  postOperationalReceipt,
  readOperationalReceivingWorkbench,
  resolveOperationalQuarantine,
  submitOperationalPartialReturnRequest,
} from "@/lib/inventory-domain/receiving-operations-store";
import { InventoryDomainError, invariant } from "@/lib/inventory-domain/quantities";
import type { QuarantineResolutionAction, ReceiptRevision } from "@/lib/inventory-domain/procurement";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const READ_ROLES = new Set(["admin", "reception", "doctor"]);
const WRITE_ROLES = new Set(["admin", "reception"]);

function failure(error: unknown) {
  const bounded = bodyErrorResponse(error);
  if (bounded) return bounded;
  if (error instanceof InventoryDomainError) {
    if (error.code === "financial_field_forbidden") {
      return NextResponse.json(
        {
          code: "financial_field_forbidden",
          message: "لا يجوز للأدوار التشغيلية إرسال أي حقول تسعير أو تكلفة أو اعتماد مالي.",
        },
        { status: 403, headers: NO_STORE },
      );
    }
    const publicCode = publicInventoryErrorCode(error.code);
    const status =
      publicCode === "schema_not_ready"
        ? 503
        : publicCode.includes("forbidden")
          ? 403
          : publicCode === "not_found"
            ? 404
            : ["stale_version", "stale_order", "idempotency_conflict", "overdelivery", "quarantine_overresolved", "return_exceeds_receipt"].includes(publicCode)
              ? 409
              : 400;
    return NextResponse.json(
      {
        code: publicCode,
        message: safeInventoryErrorMessage(error, DEFAULT_SAFE_INVENTORY_ERROR_MESSAGE),
      },
      { status, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { code: "inventory_unavailable", message: "تعذّر تأكيد العملية. حاول مجددًا." },
    { status: 500, headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401, headers: NO_STORE });
  }
  if (!READ_ROLES.has(session.role)) {
    return NextResponse.json(
      { code: "operation_forbidden", message: "لا تملك صلاحية عرض عمليات الاستلام التشغيلي." },
      { status: 403, headers: NO_STORE },
    );
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewInventory"))) {
    return receptionPermissionDenied("canViewInventory");
  }
  if ((session.role === "admin" || session.role === "doctor") && !(await hasLiveStaffRolePermission(session, "canViewInventory"))) {
    return staffRolePermissionDenied(session.role, "canViewInventory");
  }
  try {
    const url = new URL(request.url);
    const orderOffset = Number(url.searchParams.get("orderOffset") ?? "0");
    const canRecord =
      (session.role === "admin" && (await hasLiveStaffRolePermission(session, "canRecordInventoryMovements"))) ||
      (session.role === "reception" && (await hasLiveReceptionPermission(session, "canRecordInventoryMovements")));
    const view = await readOperationalReceivingWorkbench(
      { userId: session.userId, username: session.username, role: session.role },
      canRecord,
      orderOffset,
    );
    return NextResponse.json(view, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401, headers: NO_STORE });
  }
  if (!WRITE_ROLES.has(session.role)) {
    return NextResponse.json(
      { code: "operation_forbidden", message: "تسجيل الاستلام والمرتجع التشغيلي يتطلب صلاحية الاستلام." },
      { status: 403, headers: NO_STORE },
    );
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canRecordInventoryMovements"))) {
    return receptionPermissionDenied("canRecordInventoryMovements");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canRecordInventoryMovements"))) {
    return staffRolePermissionDenied(session.role, "canRecordInventoryMovements");
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewInventory"))) {
    return staffRolePermissionDenied(session.role, "canViewInventory");
  }
  try {
    const source = (await readJsonBody(request, JSON_BODY_LIMIT_BYTES)) as Record<string, unknown>;
    invariant(
      source !== null && typeof source === "object" && !Array.isArray(source),
      "invalid_body",
      "A document object is required",
    );
    const command = String(source.command ?? "");
    if (!OPERATIONAL_RECEIVING_COMMANDS.has(command)) {
      return NextResponse.json(
        {
          code: "operation_forbidden",
          message: "هذا المسار مخصص للاستلام والمرتجع التشغيلي فقط ولا يجيز أي اعتماد مالي أو تسعير.",
        },
        { status: 403, headers: NO_STORE },
      );
    }
    // Strict separation: non-financial roles can NEVER submit pricing/cost/credit/approval keys.
    if (!canApproveInventoryFinancials(session.role)) {
      assertNoFinancialPayload(source);
    }
    invariant(typeof source.operationKey === "string", "invalid_operation_key", "Operation key is required");
    const actor = { userId: session.userId, username: session.username, role: session.role };

    if (command === "receipt.post") {
      invariant(
        source.document !== null && typeof source.document === "object" && !Array.isArray(source.document),
        "invalid_document",
        "Receipt document is required",
      );
      return NextResponse.json(
        await postOperationalReceipt(actor, source.operationKey, source.document as ReceiptRevision),
        { status: 201, headers: NO_STORE },
      );
    }
    if (command === "quarantine.resolve") {
      const resolution = (source.resolution ?? source.document) as Record<string, unknown>;
      invariant(resolution && typeof resolution === "object" && !Array.isArray(resolution), "invalid_document", "Resolution object is required");
      return NextResponse.json(
        await resolveOperationalQuarantine(actor, source.operationKey, {
          id: String(resolution.id ?? ""),
          orderId: String(resolution.orderId ?? ""),
          receiptLineId: String(resolution.receiptLineId ?? ""),
          action: String(resolution.action ?? "") as QuarantineResolutionAction,
          quantity: String(resolution.quantity ?? ""),
          reason: String(resolution.reason ?? ""),
          resolutionDate: typeof resolution.resolutionDate === "string" ? resolution.resolutionDate : undefined,
        }),
        { status: 201, headers: NO_STORE },
      );
    }
    const req = (source.returnRequest ?? source.document) as Record<string, unknown>;
    invariant(req && typeof req === "object" && !Array.isArray(req), "invalid_document", "Return request object is required");
    return NextResponse.json(
      await submitOperationalPartialReturnRequest(actor, source.operationKey, {
        receiptLineId: String(req.receiptLineId ?? ""),
        quantity: String(req.quantity ?? ""),
        reason: String(req.reason ?? ""),
      }),
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    return failure(error);
  }
}
