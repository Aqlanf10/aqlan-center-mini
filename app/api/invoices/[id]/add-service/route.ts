import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  addInvoiceService,
  InvoiceAddServiceError,
  previewInvoiceAddService,
  readInvoiceAddService,
} from "@/lib/invoice-add-service-db";
import { isAdmin } from "@/lib/roles";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import {
  hasLiveStaffRolePermission,
  staffRolePermissionDenied,
} from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

function failure(error: unknown) {
  const bounded = bodyErrorResponse(error);
  if (bounded) return bounded;
  if (error instanceof InvoiceAddServiceError) {
    return NextResponse.json(
      {
        code: error.code,
        message: error.message,
        ...(error.terminal
          ? {
              terminal: true,
              idempotencyKey: error.idempotencyKey,
              requestHash: error.requestHash,
            }
          : {}),
      },
      {
        status:
          error.code === "unauthorized"
            ? 403
            : error.code === "missing"
              ? 404
              : error.code === "invalid"
                ? 400
                : 409,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
  return NextResponse.json(
    { message: "تعذّر تأكيد إضافة الخدمة؛ احتفظ بالطلب نفسه وأعد المحاولة للتحقق من النتيجة." },
    { status: 500, headers: { "Cache-Control": "private, no-store" } },
  );
}

async function authorizeRequest(context: Context) {
  const session = await requireSession();
  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: "انتهت الجلسة؛ سجّل الدخول من جديد." },
        { status: 401, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
  if (!isAdmin(session.role)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: "إضافة الخدمة تحتاج جلسة مدير سارية." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
  if (!(await hasLiveStaffRolePermission(session, "canCreateInvoices"))) {
    return {
      ok: false as const,
      response: staffRolePermissionDenied(session.role, "canCreateInvoices"),
    };
  }
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: "رقم الفاتورة غير صالح." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
  return { ok: true as const, id, session };
}

export async function GET(_request: Request, context: Context) {
  const auth = await authorizeRequest(context);
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json(await readInvoiceAddService(auth.id, auth.session), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request, context: Context) {
  const auth = await authorizeRequest(context);
  if (!auth.ok) return auth.response;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    return NextResponse.json(await previewInvoiceAddService(auth.id, body, auth.session), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context) {
  const auth = await authorizeRequest(context);
  if (!auth.ok) return auth.response;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const result = await addInvoiceService(auth.id, body, auth.session);
    return NextResponse.json(result, {
      status: result.replayed ? 200 : 201,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return failure(error);
  }
}
