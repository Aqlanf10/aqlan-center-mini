import { NextResponse } from "next/server";
import { readInsuranceReceivablesStatement } from "@/lib/insurance-db";
import { isCurrency, type Currency } from "@/lib/money";
import { canViewFinancialReports } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  hasLiveStaffRolePermission,
  staffRolePermissionDenied,
} from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!canViewFinancialReports(session.role)) {
    return NextResponse.json(
      { message: "كشف ذمم شركات التأمين ومطابقة تحصيلاتهم يتطلب صلاحية إجماليات العيادة." },
      { status: 403 },
    );
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewClinicFinance"))) {
    return staffRolePermissionDenied(session.role, "canViewClinicFinance");
  }
  const url = new URL(request.url);
  const companyId = url.searchParams.get("companyId") ? Number(url.searchParams.get("companyId")) : undefined;
  const currencyRaw = url.searchParams.get("currency");

  try {
    const report = await readInsuranceReceivablesStatement({
      companyId: companyId && Number.isSafeInteger(companyId) && companyId > 0 ? companyId : undefined,
      currency: isCurrency(currencyRaw) ? (currencyRaw as Currency) : undefined,
    });
    return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل كشف ذمم شركات التأمين." }, { status: 500 });
  }
}
