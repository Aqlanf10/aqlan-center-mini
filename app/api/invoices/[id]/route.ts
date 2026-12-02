import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getInvoice, setInvoiceStatus } from "@/lib/db";
import {
  cancelMistakenInvoice,
  hasLiveCancelMistakenInvoiceGrant,
  InvoiceCancellationError,
  reviewInvoiceCancellation,
} from "@/lib/invoice-cancellation";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { markInvoicePaidAction, readManualSettlement } from "@/lib/staff-invoice-maintenance";
import { StaffAccessError } from "@/lib/staff-access-error";
import { staffActionVisible } from "@/lib/staff-access-types";
import { canHandleMoney, canViewMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    return NextResponse.json({ message: "رقم الفاتورة غير صالح." }, { status: 400 });
  }
  const view = new URL(request.url).searchParams.get("view");
  if (view === "manual-settlement") {
    try {
      return NextResponse.json(await readManualSettlement(id, session), { headers: NO_STORE_HEADERS });
    } catch (error) {
      return statusFailure(error);
    }
  }
  if (view === "cancellation") {
    try {
      return NextResponse.json(await reviewInvoiceCancellation(id, session), {
        headers: NO_STORE_HEADERS,
      });
    } catch (error) {
      return cancellationFailure(error);
    }
  }
  if (!staffActionVisible(session,"finance.invoices.view",canViewMoney(session.role))) {
    return NextResponse.json({ message: "الصندوق والفواتير للإدارة والاستقبال." }, { status: 403 });
  }
  try {
    if (session.staffAccessOverrides?.["finance.invoices.view"] === true) {
      const {readEmployeeInvoice, invoiceSummary} = await import("@/lib/staff-financial-documents");
      const record = await readEmployeeInvoice(session,id);
      return record ? NextResponse.json(invoiceSummary(record), {headers:NO_STORE_HEADERS})
        : NextResponse.json({message:"الفاتورة غير موجودة."},{status:404});
    }
    const invoice = await getInvoice(id);
    if (!invoice) return NextResponse.json({ message: "الفاتورة غير موجودة." }, { status: 404 });
    return NextResponse.json(invoice);
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message},{status:error.status});
    return NextResponse.json({ message: "تعذّر تحميل الفاتورة." }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const mayMarkPaid = staffActionVisible(session, markInvoicePaidAction, session.role === "admin");
  const mayCancel = staffActionVisible(session, "finance.invoices.cancel", false);
  if (!canHandleMoney(session.role) && !mayMarkPaid && !mayCancel) {
    return NextResponse.json({ message: "الصندوق والفواتير للإدارة والاستقبال." }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    return NextResponse.json({ message: "رقم الفاتورة غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const input = (body ?? {}) as Record<string, unknown>;
  const status = input.status;
  if (status !== "open" && status !== "paid" && status !== "cancelled") {
    return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400 });
  }

  if (status === "cancelled") {
    if (!(await hasLiveCancelMistakenInvoiceGrant(session))) {
      return NextResponse.json(
        { message: "لا تملك إذن إلغاء الفواتير الصادرة بالخطأ." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    if (input.confirmed !== true || typeof input.reason !== "string" || input.reason.trim().length < 3) {
      return NextResponse.json(
        { message: "اكتب سبب إلغاء الفاتورة وأكّد الإلغاء." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    try {
      return NextResponse.json(await cancelMistakenInvoice(id, input.reason, session), {
        headers: NO_STORE_HEADERS,
      });
    } catch (error) {
      return cancellationFailure(error);
    }
  }

  if (status === "open" && (!["admin", "reception"].includes(session.role) ||
      !staffActionVisible(session, "finance.invoices.create", true))) {
    return NextResponse.json({ message: "لا تملك صلاحية تغيير حالة الفاتورة." }, { status: 403 });
  }
  if (status === "paid" && !mayMarkPaid) {
    return NextResponse.json(
      { message: "سداد الفاتورة يتم تلقائياً عبر تسجيل سند قبض بالصندوق." },
      { status: 403 },
    );
  }

  try {
    const updated = await setInvoiceStatus(id, status, {
      actor: session.username,
      actorRole: session.role,
      session,
    });
    if (!updated) {
      return NextResponse.json(
        { message: "الفاتورة غير موجودة أو ملغاة — والملغاة لا تُعاد." },
        { status: 409 },
      );
    }
    if (status === "paid" && session.role !== "admin") {
      return NextResponse.json({ id: updated.id, invoiceNumber: updated.invoiceNumber, status: updated.status }, { headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(updated);
  } catch (error) {
    return statusFailure(error);
  }
}

function statusFailure(error: unknown) {
  if ((error as { code?: string })?.code === "55P03") {
    return NextResponse.json({ message: "الملف قيد التحديث. أعد المراجعة." }, { status: 409, headers: NO_STORE_HEADERS });
  }
  if (error instanceof DebtRepaymentError) {
    const status = error.code === "unauthorized" ? 403 : error.code === "missing" ? 404 : 409;
    return NextResponse.json({ message: error.message }, { status, headers: NO_STORE_HEADERS });
  }
  return NextResponse.json({ message: "تعذّر تنفيذ الإجراء." }, { status: 500, headers: NO_STORE_HEADERS });
}

function cancellationFailure(error: unknown) {
  if (error instanceof InvoiceCancellationError) {
    return NextResponse.json(
      { message: error.message, ...(error.review ? { review: error.review } : {}) },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(
    { message: "تعذّر التحقق من إلغاء الفاتورة. حدّث بياناتها قبل المحاولة مجددًا." },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}
