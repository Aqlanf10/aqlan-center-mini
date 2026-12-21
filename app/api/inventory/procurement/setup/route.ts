import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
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
  executeInventoryReferenceSetup,
  readInventoryFirstUseReadiness,
  readInventoryReferenceSetup,
} from "@/lib/inventory-domain/reference-setup-store";
import { InventoryDomainError, invariant } from "@/lib/inventory-domain/quantities";
import type { ReferenceInput } from "@/lib/inventory-reference-protocol";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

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
            : publicCode === "stale_version" || publicCode === "idempotency_conflict"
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

function forbidden() {
  return NextResponse.json(
    {
      code: "operation_forbidden",
      message: "تهيئة المواد والمواقع وحدود الاعتماد مخصصة للإدارة فقط.",
    },
    { status: 403, headers: NO_STORE },
  );
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401, headers: NO_STORE });
  }
  if (session.role !== "admin") return forbidden();
  if (!(await hasLiveStaffRolePermission(session, "canApproveProcurement"))) {
    return staffRolePermissionDenied(session.role, "canApproveProcurement");
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  try {
    const url = new URL(request.url);
    const view = url.searchParams.get("view") ?? "setup";
    const actor = { userId: session.userId, username: session.username, role: session.role };
    if (view === "first-use-readiness") {
      return NextResponse.json(await readInventoryFirstUseReadiness(actor), { headers: NO_STORE });
    }
    const query = url.searchParams.get("query") ?? "";
    const page = Number(url.searchParams.get("page") ?? "0");
    return NextResponse.json(await readInventoryReferenceSetup(actor, query, page), {
      headers: NO_STORE,
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول." }, { status: 401, headers: NO_STORE });
  }
  if (session.role !== "admin") return forbidden();
  if (!(await hasLiveStaffRolePermission(session, "canApproveProcurement"))) {
    return staffRolePermissionDenied(session.role, "canApproveProcurement");
  }
  if (!inventoryIntegrationEnabled()) {
    return NextResponse.json(
      { code: "inventory_integration_disabled", message: INVENTORY_DISABLED_MESSAGE },
      { status: 503, headers: NO_STORE },
    );
  }
  try {
    const body = (await readJsonBody(request, JSON_BODY_LIMIT_BYTES)) as Record<string, unknown>;
    invariant(
      body !== null && typeof body === "object" && !Array.isArray(body),
      "invalid_body",
      "A document object is required",
    );
    invariant(
      typeof body.operationKey === "string",
      "invalid_operation_key",
      "Operation key is required",
    );
    invariant(
      body.input !== null && typeof body.input === "object" && !Array.isArray(body.input),
      "invalid_document",
      "Reference input object is required",
    );
    const actor = { userId: session.userId, username: session.username, role: session.role };
    const result = await executeInventoryReferenceSetup(
      actor,
      body.operationKey,
      body.input as ReferenceInput,
    );
    return NextResponse.json(result, { status: 201, headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}
