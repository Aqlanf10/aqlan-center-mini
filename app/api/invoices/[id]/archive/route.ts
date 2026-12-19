import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { InvoiceArchiveError } from "@/lib/invoice-archive";
import { changeInvoiceArchive, readInvoiceArchive } from "@/lib/invoice-archive-db";
import { canViewMoney, isAdmin } from "@/lib/roles";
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
  if (error instanceof InvoiceArchiveError) {
    return NextResponse.json(
      {
        code: error.code,
        message: error.message,
        ...(error.refusal ? { refusal: error.refusal } : {}),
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
      },
    );
  }
  return NextResponse.json(
    { message: "تعذّر تأكيد حالة الأرشفة؛ احتفظ بالطلب نفسه وأعد التحقق." },
    { status: 500 },
  );
}

async function resolveTarget(context: Context) {
  const session = await requireSession();
  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "انتهت الجلسة؛ سجّل الدخول من جديد." }, { status: 401 }),
    };
  }
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "رقم الفاتورة غير صالح." }, { status: 400 }),
    };
  }
  return { ok: true as const, id, session };
}

export async function GET(_request: Request, context: Context) {
  const resolved = await resolveTarget(context);
  if (!resolved.ok) return resolved.response;
  if (!canViewMoney(resolved.session.role)) {
    return NextResponse.json({ message: "قراءة الأرشيف تحتاج صلاحية قراءة الفواتير." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(resolved.session, "canViewInvoices"))) {
    return staffRolePermissionDenied(resolved.session.role, "canViewInvoices");
  }
  try {
    return NextResponse.json(await readInvoiceArchive(resolved.id, resolved.session), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context) {
  const resolved = await resolveTarget(context);
  if (!resolved.ok) return resolved.response;
  if (!isAdmin(resolved.session.role)) {
    return NextResponse.json({ message: "الأرشفة والاسترجاع للمدير وحده." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(resolved.session, "canViewInvoices"))) {
    return staffRolePermissionDenied(resolved.session.role, "canViewInvoices");
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const result = await changeInvoiceArchive(resolved.id, body, resolved.session);
    return NextResponse.json(result, { status: result.replayed || result.noop ? 200 : 201 });
  } catch (error) {
    return failure(error);
  }
}
