import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, financeSummary, findUserByUsername, getPool, insertAuditRow } from "@/lib/db";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { CURRENCIES, toInputAmount } from "@/lib/money";
import { csvFile, exportFileName } from "@/lib/csv";
import { clinicDateString } from "@/lib/schedule";
import { financeReportAccess, projectFinanceSummary } from "@/lib/finance-report-visibility";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const user = session.role === "doctor"
    ? await findUserByUsername(session.username).catch(() => null)
    : null;
  const access = financeReportAccess(session.role, user?.permissions, session.financeAccess);
  access.revenue = await staffActionAllowed(session, "finance.clinic-revenue-summary.view", access.revenue);
  if (!access.revenue) {
    return NextResponse.json(
      { message: "لا تملك صلاحية عرض إيرادات المركز العامة." },
      { status: 403 },
    );
  }

  const params = new URL(request.url).searchParams;
  const exportCsv = params.get("format") === "csv";
  if (exportCsv && !await staffActionAllowed(session, "finance.clinic-revenue-summary.export", false)) {
    return NextResponse.json({ message: "تصدير ملخص الإيراد غير متاح لهذا الحساب." }, { status: 403 });
  }
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const from = DATE_PATTERN.test(params.get("from") ?? "") ? params.get("from")! : today;
  const to = DATE_PATTERN.test(params.get("to") ?? "") ? params.get("to")! : today;
  // مدى مقلوب يعطي تقريرًا فارغًا يبدو كيوم بلا دخل — يُصحَّح لا يُقبل.
  const [start, end] = from <= to ? [from, to] : [to, from];

  try {
    const summary = projectFinanceSummary(await financeSummary(start, end), access);
    if (exportCsv && summary) {
      await insertAuditRow(getPool(), { action: "export.download", entity: "finance_revenue_summary", actor: session.username,
        actorRole: session.role, details: { from: start, to: end } });
      return new Response(csvFile(["العملة", "المقبوض", "المفوتر"], CURRENCIES.map(currency =>
        [currency, toInputAmount(summary.income.byCurrency[currency], currency), toInputAmount(summary.invoicedByCurrency[currency], currency)])), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
          "Content-Disposition": `attachment; filename="${exportFileName("revenue", start, end)}"` },
      });
    }
    return NextResponse.json(summary, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل التقرير." }, { status: 500 });
  }
}
