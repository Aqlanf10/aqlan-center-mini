import { scopeReportFilters, unifiedReportAllowed } from "@/lib/staff-unified-report-policy";
import { unifiedReportFile, readExpensePayees } from "@/lib/staff-expense-report-access";

import { StaffAccessError } from "@/lib/staff-access-error";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { NextResponse } from "next/server";
import { projectReportForRole, isDisbursementReport, isKnownUnifiedReport } from "@/lib/report-access";
import { requireSession } from "@/lib/session";
import { CLINIC_TIME_ZONE } from "@/lib/db";
import { ReportInputError, buildReport, dbTodayISO, parseFilters, reportOptions, validateCustomReportRange } from "@/lib/reports";

export const dynamic = "force-dynamic";

/**
 * مسار التقارير الموحد — نوع التقرير معاملٌ واحد، والباقي فلاتر مشتركة.
 *
 * الصلاحية: التقارير كلها مالية أو تمس أرصدة المرضى، فبابها واحد — صلاحية المال
 * (المدير والاستقبال). الطبيب الذي لا صلاحية مالية له لا يرى هذه التقارير أصلًا،
 * وهو عين ما تنص عليه وثيقة المتطلبات (البند ١١): تقرير الطبيب المالي للإدارة.
 */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const report = params.get("report") ?? "daily";

  const internal = isDisbursementReport(report);
  const responseHeaders = internal ? { "Cache-Control": "private, no-store, max-age=0", "Vary": "Cookie, Authorization" } : undefined;

  /*
   * الاستقبال يدير الصندوق لكنه لا يرى دخل المركز/الربحية/العمولات.
   * الفصل هنا خادميّ: إخفاء زرٍّ وحده لا يمنع طلب API مباشرًا.
   */
  // نوعٌ مجهول خطأ مدخلات (400) قبل سؤال الصلاحية — لا نكشف قائمة التقارير لغير المخوّل بأكثر من هذا.
  if (!isKnownUnifiedReport(report)) {
    return NextResponse.json({ message: "نوع تقرير غير معروف." }, { status: 400 });
  }
  const format = params.get("format");
  if (format !== null && (!["csv", "xls"].includes(format) || params.getAll("format").length !== 1 || report === "options"))
    return NextResponse.json({ message: "صيغة التصدير غير صالحة لهذا التقرير." }, {status:400});
  if ((report === "patient-statement" && !await staffActionAllowed(session, "finance.patient-ledger.view", true))
    || !unifiedReportAllowed(session, report, format ? "export" : "view")) {
    return NextResponse.json(
      { message: internal || session.role === "reception"
          ? "هذا التقرير مالي/إداري ومتاح للمدير فقط."
          : session.role === "accountant"
          ? "هذا التقرير تشغيلي/سريري وخارج صلاحيات المحاسب."
          : "مركز التقارير غير متاح لهذا الدور." },
      { status: 403, headers: responseHeaders },
    );
  }

  if (report === "options") {
    try {
      return NextResponse.json(await reportOptions());
    } catch {
      return NextResponse.json({ message: "تعذّر تحميل خيارات الفلاتر." }, { status: 500 });
    }
  }

  try {
    // التحقق من المدخلات الخام قبل أن يستبدل محلّل الفلاتر تاريخًا غير صالح بقيمة افتراضية.
    validateCustomReportRange(params);
    // «اليوم» من القاعدة نفسها — مطابقةً للطريقة التي حُسبت بها تواريخ كل حركة.
    const result = report === "expense-payees"
      ? await readExpensePayees(session, params, format ? "export" : "view")
      : projectReportForRole(await buildReport(report, parseFilters(scopeReportFilters(session, report, params), await dbTodayISO()), session.role), session.role);
    if (format === "csv" || format === "xls") {
      const current = await requireSession();
      if (!current || current.userId !== session.userId || !unifiedReportAllowed(current, report, "export")
        || (report === "patient-statement" && !await staffActionAllowed(current, "finance.patient-ledger.view", true))) {
        return NextResponse.json({message:"لا تملك صلاحية تنزيل هذا التقرير."},{status:403});
      }
      return unifiedReportFile(result, params, format);
    }
    /* (P1-2) العقد الذي تقرؤه الصفحة (`LoadedReport`): التقرير داخل `result`. كان
       يُعاد مسطّحًا ({...result}) فتقرأ الصفحة `data.result` غير معرَّف وتنهار لكل
       مستخدم — والمسار نفسه يعيد 200. */
    return NextResponse.json({
      result, generatedAt: new Date().toISOString(), generatedBy: session.username,
      clinicTimeZone: CLINIC_TIME_ZONE,
    }, { headers: responseHeaders });
  } catch (error) {
    // رسائل المدخلات عربية مكتوبة للمستخدم؛ غيرها لا تُكشف تفاصيله (CLAUDE.md).
    if (error instanceof StaffAccessError) return NextResponse.json({ message:error.message }, { status:error.status, headers:responseHeaders });
    if (error instanceof ReportInputError) {
      return NextResponse.json({ message: error.message }, { status: 400, headers: responseHeaders });
    }
    return NextResponse.json({ message: "تعذّر إعداد التقرير. أعد المحاولة." }, { status: 500, headers: responseHeaders });
  }
}
