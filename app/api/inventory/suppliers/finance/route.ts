import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { financeAccessFor } from "@/lib/finance-permissions";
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
  SUPPLIER_FINANCE_READ_ROLES,
  SUPPLIER_FINANCE_WRITE_ROLES,
  cancelSupplierInvoice,
  postSupplierInvoice,
  readSupplierFinanceView,
  returnSupplierInvoiceLine,
  reviseSupplierInvoice,
  type InvoiceVersionExpectation,
} from "@/lib/inventory-domain/supplier-finance";
import {
  recordSupplierOrderAdvance,
  settleSupplierOrderAdvance,
  type SupplierOrderAdvanceInput,
  type SupplierOrderAdvanceSettlementInput,
} from "@/lib/inventory-domain/supplier-advances";
import {
  importHistoricalInventoryBalances,
  type HistoricalBalanceImportInput,
} from "@/lib/inventory-domain/historical-balance-import";
import type { SupplierInvoiceRevision } from "@/lib/inventory-domain/procurement";
import type { SupplierReturnInput } from "@/lib/inventory-domain/supplier-return";
import { InventoryDomainError, invariant } from "@/lib/inventory-domain/quantities";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const CONFLICT_CODES = new Set([
  "advance_exceeds_order",
  "advance_voided",
  "advance_order_mismatch",
  "advance_insufficient",
  "settlement_exceeds_payable",
  "duplicate_import_key",
  "no_shift",
  "idempotency_conflict",
  "invoice_not_posted",
  "invoice_cancelled",
  "stale_version",
  "invoice_already_posted",
  "invoice_payment_reversal_required",
  "invoice_source_mismatch",
  "invoice_identity_mismatch",
  "credit_exceeds_outstanding",
  "credit_mismatch",
  "duplicate_credit_note",
  "insufficient_stock",
  "return_exceeds_receipt",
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
        message: safeInventoryErrorMessage(error, DEFAULT_SAFE_INVENTORY_ERROR_MESSAGE),
      },
      { status, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { code: "inventory_unavailable", message: "تعذّر تأكيد العملية المالية. حاول مجددًا." },
    { status: 500, headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401, headers: NO_STORE });
  }
  if (!SUPPLIER_FINANCE_READ_ROLES.has(session.role)) {
    return NextResponse.json(
      { code: "operation_forbidden", message: "بيانات مالية الموردين محصورة في الإدارة والمحاسب فقط." },
      { status: 403, headers: NO_STORE },
    );
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canManageSupplierFinance"))) {
    return staffRolePermissionDenied(session.role, "canManageSupplierFinance");
  }
  if (session.role === "accountant" && !financeAccessFor(session.role, session.financeAccess).viewSuppliers) {
    return staffRolePermissionDenied(session.role, "viewSuppliers");
  }
  if (session.role === "accountant" && !(await hasLiveStaffRolePermission(session, "canViewClinicFinance"))) {
    return staffRolePermissionDenied(session.role, "canViewClinicFinance");
  }
  try {
    const url = new URL(request.url);
    const orderId = url.searchParams.get("orderId") ?? "";
    const view = await readSupplierFinanceView(
      { userId: session.userId, username: session.username, role: session.role },
      orderId,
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
  if (!SUPPLIER_FINANCE_WRITE_ROLES.has(session.role)) {
    return NextResponse.json(
      { code: "operation_forbidden", message: "الاعتماد المالي ودفعات الموردين مخصصة للإدارة فقط." },
      { status: 403, headers: NO_STORE },
    );
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canManageSupplierFinance"))) {
    return staffRolePermissionDenied(session.role, "canManageSupplierFinance");
  }
  try {
    const source = (await readJsonBody(request, JSON_BODY_LIMIT_BYTES)) as Record<string, unknown>;
    invariant(source && typeof source === "object" && !Array.isArray(source), "invalid_body", "A document object is required");
    invariant(typeof source.operationKey === "string", "invalid_operation_key", "Operation key is required");
    const command = String(source.command ?? "");
    const actor = { userId: session.userId, username: session.username, role: session.role };

    if (command === "supplier.advance.record") {
      const advance = (source.advance ?? source.document) as SupplierOrderAdvanceInput;
      invariant(advance && typeof advance === "object", "invalid_document", "Advance object is required");
      return NextResponse.json(
        await recordSupplierOrderAdvance(actor, source.operationKey, advance),
        { status: 201, headers: NO_STORE },
      );
    }
    if (command === "supplier.advance.settle") {
      const settlement = (source.settlement ?? source.document) as SupplierOrderAdvanceSettlementInput;
      invariant(settlement && typeof settlement === "object", "invalid_document", "Settlement object is required");
      return NextResponse.json(
        await settleSupplierOrderAdvance(actor, source.operationKey, settlement),
        { status: 201, headers: NO_STORE },
      );
    }
    if (command === "opening.import") {
      const batch = (source.importBatch ?? source.document) as HistoricalBalanceImportInput;
      invariant(batch && typeof batch === "object", "invalid_document", "Opening import batch is required");
      return NextResponse.json(
        await importHistoricalInventoryBalances(actor, source.operationKey, batch),
        { status: 201, headers: NO_STORE },
      );
    }
    if (command === "invoice.revise") {
      const input = (source.invoice ?? source.document) as (InvoiceVersionExpectation & { document: SupplierInvoiceRevision }) | undefined;
      invariant(input && typeof input === "object", "invalid_document", "Invoice revision object is required");
      return NextResponse.json(
        await reviseSupplierInvoice(actor, source.operationKey, input),
        { status: 200, headers: NO_STORE },
      );
    }
    if (command === "invoice.post") {
      const input = (source.invoice ?? source.document) as InvoiceVersionExpectation | undefined;
      invariant(input && typeof input === "object", "invalid_document", "Invoice posting object is required");
      return NextResponse.json(
        await postSupplierInvoice(actor, source.operationKey, input),
        { status: 200, headers: NO_STORE },
      );
    }
    if (command === "invoice.cancel") {
      const input = (source.invoice ?? source.document) as InvoiceVersionExpectation | undefined;
      invariant(input && typeof input === "object", "invalid_document", "Invoice cancellation object is required");
      return NextResponse.json(
        await cancelSupplierInvoice(actor, source.operationKey, input),
        { status: 200, headers: NO_STORE },
      );
    }
    if (command === "invoice.return") {
      const input = (source.invoice ?? source.document) as (InvoiceVersionExpectation & { returnLine?: SupplierReturnInput }) | undefined;
      invariant(input && typeof input === "object", "invalid_document", "Invoice return object is required");
      return NextResponse.json(
        await returnSupplierInvoiceLine(actor, source.operationKey, input),
        { status: 201, headers: NO_STORE },
      );
    }
    throw new InventoryDomainError("invalid_command", "Unsupported supplier finance command");
  } catch (error) {
    return failure(error);
  }
}
