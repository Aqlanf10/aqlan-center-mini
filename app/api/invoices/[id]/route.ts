import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getInvoice, setInvoiceStatus } from "@/lib/db";
import { cancelMistakenInvoice, InvoiceCancellationError, reviewInvoiceCancellation } from "@/lib/invoice-cancellation";
import { staffActionVisible } from "@/lib/staff-access-types";
import { readManualSettlement, markInvoicePaidAction } from "@/lib/staff-invoice-maintenance";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { canHandleMoney, canViewMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    return NextResponse.json({ message: "رقم الفاتورة غير صالح." }, { status: 400 });
  }
  if (new URL(_request.url).searchParams.get("view") === "cancellation") {
    try {
      return NextResponse.json(await reviewInvoiceCancellation(id, session), { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) { return cancellationFailure(error); }
  }
  if (new URL(_request.url).searchParams.get("view") === "manual-settlement") {
    try { return NextResponse.json(await readManualSettlement(id, session), {headers: {"Cache-Control":"private, no-store"}}); }
    catch (error) { return statusFailure(error); }
  }
  if (!canViewMoney(session.role)) {
    return NextResponse.json({ message: "الصندوق والفواتير للإدارة والاستقبال." }, { status: 403 });
  }
  try {
    const invoice = await getInvoice(id);
    if (!invoice) return NextResponse.json({ message: "الفاتورة غير موجودة." }, { status: 404 });
    return NextResponse.json(invoice);
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الفاتورة." }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const mayCancel = staffActionVisible(session, "finance.invoices.cancel", false);
  const mayMarkPaid = staffActionVisible(session, markInvoicePaidAction, session.role === "admin");
  if (!mayCancel && !mayMarkPaid && !canHandleMoney(session.role)) return NextResponse.json({ message: "لا تملك صلاحية هذه العملية." }, {status:403});
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    return NextResponse.json({ message: "رقم الفاتورة غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const status = (body as Record<string, unknown>)?.status;
  if (status !== "open" && status !== "paid" && status !== "cancelled") {
    return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400 });
  }
  if (status === "cancelled") {
    if (!mayCancel) return NextResponse.json({message:"لا تملك إذن إلغاء الفواتير الصادرة بالخطأ."}, {status:403});
    const input = body as Record<string, unknown>;
    if (input.confirmed !== true || typeof input.reason !== "string") {
      return NextResponse.json({message:"اكتب سبب إلغاء الفاتورة وأكّد الإلغاء."}, {status:400});
    }
    try { return NextResponse.json(await cancelMistakenInvoice(id, input.reason, session)); }
    catch (error) { return cancellationFailure(error); }
  }
  // Reopening retains the existing administration/reception decision. Each new
  // grant admits only the specific status requested by its holder.
  if (status === "open" && !["admin", "reception"].includes(session.role)) {
    return NextResponse.json({message:"لا تملك صلاحية تغيير حالة الفاتورة."}, {status:403});
  }
  if (status === "paid" && !mayMarkPaid) {
    return NextResponse.json({ message: "سداد الفاتورة يتم تلقائياً عبر تسجيل سند قبض بالصندوق." }, { status: 403 });
  }
  try {
    const updated = await setInvoiceStatus(id, status, { actor: session.username, actorRole: session.role, session });
    if (!updated) {
      return NextResponse.json(
        { message: "الفاتورة غير موجودة أو ملغاة — والملغاة لا تُعاد." },
        { status: 409 },
      );
    }
    if (status === "paid" && session.role !== "admin") return NextResponse.json({id:updated.id, invoiceNumber:updated.invoiceNumber, status:updated.status});
    return NextResponse.json(updated);
  } catch (error) { return statusFailure(error); }
}

function statusFailure(error: unknown) {
  if ((error as {code?:string})?.code === "55P03") {
    return NextResponse.json({message:"الملف قيد التحديث. أعد المراجعة."}, {status:409});
  }
  if (error instanceof DebtRepaymentError) {
    return NextResponse.json({message:error.message}, {status:error.code === "unauthorized" ? 403 : error.code === "missing" ? 404 : 409});
  }
  return NextResponse.json({ message: "تعذّر تنفيذ الإجراء." }, { status: 500 });
}

function cancellationFailure(error: unknown) {
  if (error instanceof InvoiceCancellationError) {
    return NextResponse.json({message:error.message, ...(error.review ? {review:error.review} : {})}, {status:error.status});
  }
  return NextResponse.json({message:"تعذّر التحقق من إلغاء الفاتورة. حدّث بياناتها قبل المحاولة مجددًا."}, {status:500});
}
