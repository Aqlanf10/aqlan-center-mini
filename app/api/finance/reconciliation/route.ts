import {FinanceLeafDenied,financeLeafDenied,withFinanceLeaf} from "@/lib/finance-leaf-authority";
import { NextRequest, NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getOpenShiftWith, listShiftsWith, listShiftPaymentsWith, listShiftExpensesWith, shiftDrawerBreakdown } from "@/lib/db";
import { requireSession } from "@/lib/session";
import {staffActionVisible} from "@/lib/staff-access-types";
import { canViewFinancialReports } from "@/lib/roles";
import { type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";

export async function GET(req: NextRequest) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "غير مصرح." }, { status: 401 });
  if(!staffActionVisible(session,"finance.reconciliation.view",canViewFinancialReports(session.role)) || session.staffAccessOverrides?.["finance.shifts.view"]===false)return financeLeafDenied();
  try {
    return await withFinanceLeaf(session,["finance.reconciliation.view"],false,async(client,who)=>{
    if(who.session.staffAccessOverrides?.["finance.shifts.view"]===false)throw new FinanceLeafDenied();
    // (TD-05) الأساس دستوري من الكود.
    const baseCurrency: Currency = CLINIC_BASE_CURRENCY;

    const openShift = await getOpenShiftWith(client);
    let currentShiftSummary = null;

    if (openShift) {
      const [payments, expenses, drawer] = await Promise.all([
        listShiftPaymentsWith(client,openShift.id),
        listShiftExpensesWith(client,openShift.id),
        shiftDrawerBreakdown(openShift,client),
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

    const pastShifts = await listShiftsWith(client,30);

    const mayReadNotes = (who.session.staffAccessOverrides?.["finance.payments.view"] ?? canViewFinancialReports(who.session.role)) && (who.session.staffAccessOverrides?.["finance.expenses.view"] ?? canViewFinancialReports(who.session.role));
    const redactNotes = <T extends { note?: string | null; differenceReason?: string | null }>(shift: T) =>
      mayReadNotes ? shift : { ...shift, note: null, differenceReason: null };
    return NextResponse.json({
      clinicTimeZone: CLINIC_TIME_ZONE,
      baseCurrency,
      openShift: currentShiftSummary ? { ...currentShiftSummary, shift: redactNotes(currentShiftSummary.shift) } : null,
      shifts: pastShifts.map(redactNotes),
    });
    });
  } catch (error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    console.error("Reconciliation error:", error);
    // لا تُكشف تفاصيل الاستثناء للمستخدم (CLAUDE.md).
    return NextResponse.json({ message: "فشل جلب بيانات المطابقة." }, { status: 500 });
  }
}
