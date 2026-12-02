import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hrReportRights } from "@/lib/staff-access-operations";
import { getHrReportSummary } from "@/lib/hr-payroll";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
const forbidden = () =>
  NextResponse.json({ message: "تقارير الموارد البشرية للمدير وحده." }, { status: 403 });

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  const rights = hrReportRights(session);
  if (!rights.workforce) return forbidden();

  try {
    const report = await getHrReportSummary(rights, session.role === "admin" ? undefined : session.userId);
    const { expiringContracts, payrollSummaryByCurrency, ...aggregate } = report;
    return NextResponse.json({ ...aggregate, ...(rights.contracts ? { expiringContracts } : {}),
      ...(rights.payroll ? { payrollSummaryByCurrency } : {}) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to generate HR reports:", error);
    return NextResponse.json({ message: "تعذّر استخراج تقارير الموارد البشرية." }, { status: 500 });
  }
}
