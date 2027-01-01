import { NextRequest, NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getOpenShift, listShifts, listShiftPayments, listShiftExpenses, shiftDrawerBreakdown } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { canViewFinancialReports } from "@/lib/roles";
import { type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { readOpenShiftDailyRollforward } from "@/lib/shift-daily-rollforward-db";
import { ShiftDailyRangeError } from "@/lib/shift-daily-rollforward";

export async function GET(req: NextRequest) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "غير مصرح." }, { status: 401 });
  // P1: reconcile 30 historical shifts and clinic-wide cash/expense totals are administrative data.
  // Deny before calling any database readers; patient-specific collection remains in /api/payments.
  if (!canViewFinancialReports(session.role)) {
    return NextResponse.json({ message: "المطابقة المالية للإدارة والمحاسب المخوّل فقط." }, { status: 403 });
  }
  if ((session.role === "admin" || session.role === "accountant") && !(await hasLiveStaffRolePermission(session, "canViewClinicFinance"))) {
    return staffRolePermissionDenied(session.role, "canViewClinicFinance");
  }

  // This opt-in read uses the same live administrative boundary as the
  // existing reconciliation report. It never opens or closes a shift.
  if (req.nextUrl.searchParams.get("view") === "daily-shift") {
    const headers = { "Cache-Control": "private, no-store" };
    const params = req.nextUrl.searchParams;
    const id = params.get("shiftId") ?? "";
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0 || Number(id) > 2_147_483_647) {
      return NextResponse.json({ message: "رقم الوردية غير صالح." }, { status: 400, headers });
    }
    try {
      const report = await readOpenShiftDailyRollforward(Number(id), CLINIC_TIME_ZONE, {
        from: params.get("from") ?? undefined,
        to: params.get("to") ?? undefined,
      });
      if (!report) return NextResponse.json({ message: "تغيّرت الوردية المفتوحة. حدّث بيانات الصندوق." }, { status: 409, headers });
      return NextResponse.json(report, { headers });
    } catch (error) {
      if (error instanceof ShiftDailyRangeError) {
        return NextResponse.json({ message: error.message }, { status: 400, headers });
      }
      // Report integrity failure does not imply a zero balance; do not expose
      // database exception details or stale totals to the caller.
      return NextResponse.json({ message: "تعذّر إعداد مطابقة الوردية اليومية." }, { status: 500, headers });
    }
  }

  try {
    // (TD-05) الأساس دستوري من الكود.
    const baseCurrency: Currency = CLINIC_BASE_CURRENCY;

    const openShift = await getOpenShift();
    let currentShiftSummary = null;

    if (openShift) {
      const [payments, expenses, drawer] = await Promise.all([
        listShiftPayments(openShift.id),
        listShiftExpenses(openShift.id),
        shiftDrawerBreakdown(openShift),
      ]);
      /* (P1-3) القاعدة الواحدة (lib/shift-close.ts): المتوقَّع في الدرج نقدٌ فقط؛
         التحويل يُعرض منفصلًا (nonCashIn) ولا يُحسب في الدرج. */
      currentShiftSummary = {
        shift: openShift,
        paymentsCount: payments.length,
        expensesCount: expenses.length,
        income: drawer.cashIn,
        refunds: drawer.cashRefunds,
        nonCashIn: drawer.nonCashIn,
        nonCashRefunds: drawer.nonCashRefunds,
        expenses: drawer.spent,
        expected: drawer.expected,
      };
    }

    const pastShifts = await listShifts(30);

    return NextResponse.json({
      clinicTimeZone: CLINIC_TIME_ZONE,
      baseCurrency,
      openShift: currentShiftSummary,
      shifts: pastShifts,
    });
  } catch (error) {
    console.error("Reconciliation error:", error);
    // لا تُكشف تفاصيل الاستثناء للمستخدم (CLAUDE.md).
    return NextResponse.json({ message: "فشل جلب بيانات المطابقة." }, { status: 500 });
  }
}
