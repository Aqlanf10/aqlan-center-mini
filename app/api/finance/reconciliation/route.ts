import { NextRequest, NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getOpenShift, listShifts, listShiftPayments, listShiftExpenses, shiftDrawerBreakdown } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { canViewFinancialReports } from "@/lib/roles";
import { type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";

export async function GET(req: NextRequest) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "غير مصرح." }, { status: 401 });
  // P1: reconcile 30 historical shifts and clinic-wide cash/expense totals are administrative data.
  // Deny before calling any database readers; patient-specific collection remains in /api/payments.
  if (!canViewFinancialReports(session.role) || session.staffAccessOverrides?.["finance.shifts.view"] === false) {
    return NextResponse.json({ message: "المطابقة المالية للإدارة والمحاسب المخوّل فقط." }, { status: 403 });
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

    const mayReadNotes = session.staffAccessOverrides?.["finance.payments.view"] !== false && session.staffAccessOverrides?.["finance.expenses.view"] !== false;
    const redactNotes = <T extends { note?: string | null; differenceReason?: string | null }>(shift: T) =>
      mayReadNotes ? shift : { ...shift, note: null, differenceReason: null };
    return NextResponse.json({
      clinicTimeZone: CLINIC_TIME_ZONE,
      baseCurrency,
      openShift: currentShiftSummary ? { ...currentShiftSummary, shift: redactNotes(currentShiftSummary.shift) } : null,
      shifts: pastShifts.map(redactNotes),
    });
  } catch (error) {
    console.error("Reconciliation error:", error);
    // لا تُكشف تفاصيل الاستثناء للمستخدم (CLAUDE.md).
    return NextResponse.json({ message: "فشل جلب بيانات المطابقة." }, { status: 500 });
  }
}
