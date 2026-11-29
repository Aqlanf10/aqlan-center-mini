import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getInvoice, isPeriodLocked, setInvoiceStatus } from "@/lib/db";
import { cancelMistakenInvoice, InvoiceCancellationError, reviewInvoiceCancellation } from "@/lib/invoice-cancellation";
import { staffActionVisible } from "@/lib/staff-access-types";
import { canHandleMoney, canViewMoney, isAdmin } from "@/lib/roles";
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
  if (!mayCancel && !canHandleMoney(session.role)) return NextResponse.json({ message: "لا تملك صلاحية هذه العملية." }, {status:403});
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
  // PATCH is shared with legacy status changes. A cancellation-only grant
  // must never admit a different status from a formerly restricted role.
  if (!["admin", "reception"].includes(session.role)) {
    return NextResponse.json({message:"لا تملك صلاحية تغيير حالة الفاتورة."}, {status:403});
  }
  // وسم الفاتورة كـ paid يدوياً دون سند مالي للمدير وحده — الاستقبال تسجل سند قبض
  if (status === "paid" && !isAdmin(session.role)) {
    return NextResponse.json({ message: "سداد الفاتورة يتم تلقائياً عبر تسجيل سند قبض بالصندوق." }, { status: 403 });
  }

  try {
    // إلغاء فاتورة من فترة مقفلة يغيّر إيراد شهرٍ صُدّق عليه. التصحيح يكون بقيد في
    // الفترة المفتوحة لا بتعديل الماضي.
    const existing = await getInvoice(id);
    if (existing && await isPeriodLocked(existing.createdAt.slice(0, 10))) {
      return NextResponse.json(
        { message: "الفاتورة في فترة مقفلة. صحّحها بفاتورة أو قيد في الفترة المفتوحة." },
        { status: 409 },
      );
    }

    const updated = await setInvoiceStatus(id, status, { actor: session.username, actorRole: session.role });
    if (!updated) {
      return NextResponse.json(
        { message: "الفاتورة غير موجودة أو ملغاة — والملغاة لا تُعاد." },
        { status: 409 },
      );
    }
    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء." }, { status: 500 });
  }
}

function cancellationFailure(error: unknown) {
  if (error instanceof InvoiceCancellationError) {
    return NextResponse.json({message:error.message, ...(error.review ? {review:error.review} : {})}, {status:error.status});
  }
  return NextResponse.json({message:"تعذّر التحقق من إلغاء الفاتورة. حدّث بياناتها قبل المحاولة مجددًا."}, {status:500});
}
