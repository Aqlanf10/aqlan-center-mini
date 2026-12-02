import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { asPaymentLikes, CLINIC_TIME_ZONE, findUserByUsername, getOpenShift, listShiftExpenses, listShiftPayments, listShifts, shiftDrawerBreakdown } from "@/lib/db";
import { expenseTotals } from "@/lib/expenses";
import { shiftTotals } from "@/lib/money";
import { canViewMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { readReceiptProvenance } from "@/lib/receipt-provenance-db";

import { StaffAccessError } from "@/lib/staff-access-error";
import { canOperateShift, shiftPolicyChanged } from "@/lib/staff-shift-policy";

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };
async function commandError(error: unknown) {
  const { ShiftCommandRefusal } = await import("@/lib/staff-shifts");
  if (error instanceof StaffAccessError || error instanceof ShiftCommandRefusal) {
    return NextResponse.json({ code: error.code, message: error.message,
      ...(error instanceof ShiftCommandRefusal && error.difference ? { difference: error.difference, expected: error.expected } : {}) },
      { status: error.status, headers: privateHeaders });
  }
  return NextResponse.json({ message: "تعذّر تنفيذ طلب الوردية." }, {status: 500, headers: privateHeaders});
}
export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request?: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (shiftPolicyChanged(session) || (request && new URL(request.url).searchParams.get("projection") === "staff")) {
    try { const { readStaffShifts } = await import("@/lib/staff-shifts");
      return NextResponse.json(await readStaffShifts(session), { headers: privateHeaders }); }
    catch (error) { return commandError(error); }
  }
  /* صلاحيات الوكيل المساعد: الصندوق والورديات من «المالية المخفية» — الطبيب
     يراها بتصريح المدير فقط؛ والفتح والإغلاق يبقيان للإدارة والاستقبال. */
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!user?.permissions?.canViewCashDrawer) {
      return NextResponse.json(
        { message: "الصندوق والورديات مخفية بحسب صلاحيات الطبيب." },
        { status: 403 },
      );
    }
  } else if (!canViewMoney(session.role)) {
    return NextResponse.json({ message: "الصندوق والفواتير للإدارة والاستقبال." }, { status: 403 });
  }
  try {
    const open = await getOpenShift();
    if (session.role === "reception") {
      return NextResponse.json({ open: open ? { id: open.id } : null }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const [payments, expenses, drawer] = open
      ? await Promise.all([listShiftPayments(open.id), listShiftExpenses(open.id), shiftDrawerBreakdown(open)])
      : [[], [], null];
    const receiptProvenance = await readReceiptProvenance(payments.map((payment) => payment.id));
    return NextResponse.json({
      clinicTimeZone: CLINIC_TIME_ZONE,
      open,
      /* (P1-3) الدرج بالقاعدة الواحدة (lib/shift-close.ts): النقد وحده — التحويل
         يُعرض منفصلًا ولا يدخل «المتوقَّع في الدرج». */
      drawer,
      totals: shiftTotals(asPaymentLikes(payments)),
      // المصروف يُطرح من المتوقَّع في الصندوق. إهماله أشيع خطأ في إغلاق الصناديق:
      // كل إغلاق يبدو ناقصًا بمقدار ما صُرف، فيُتجاهل الفرق ويصير الجرد بلا فائدة.
      expenseTotals: expenseTotals(expenses),
      payments,
      receiptProvenance,
      expenses,
      recent: await listShifts(15),
    });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الوردية." }, { status: 500 });
  }
}

async function writeShift(request: Request, operation: "open" | "close") {
  const session = await requireSession();
  if (!session) return denied();
  if (!canOperateShift(session)) return NextResponse.json({message: "لا تملك صلاحية تشغيل الوردية."}, {status: 403, headers: privateHeaders});
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({message: "طلب غير صالح."}, {status: 400, headers: privateHeaders});
    }
    const { commandStaffShiftClose, commandStaffShiftOpen } = await import("@/lib/staff-shifts");
    const command = operation === "open" ? commandStaffShiftOpen : commandStaffShiftClose;
    const result = await command(session, body as Record<string, unknown>);
    const scoped = new URL(request.url).searchParams.get("projection") === "staff" || shiftPolicyChanged(session);
    const projected = scoped ? { id: result.id, status: result.status } : session.role === "reception" ? { id: result.id } : result;
    return NextResponse.json(projected, {status: operation === "open" ? 201 : 200, headers: privateHeaders});
  } catch (error) { return bodyErrorResponse(error) ?? commandError(error); }
}
export async function POST(request: Request) { return writeShift(request, "open"); }
export async function PATCH(request: Request) { return writeShift(request, "close"); }
