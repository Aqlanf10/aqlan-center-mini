import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { canManageStaff } from "@/lib/hr";
import { getHrReportSummary } from "@/lib/hr-payroll";

export const dynamic = "force-dynamic";

const NO_STORE = {"Cache-Control": "private, no-store"} as const;

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
const forbidden = () =>
  NextResponse.json({ message: "تقارير الموارد البشرية للمدير وحده." }, { status: 403, headers: NO_STORE });

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!canManageStaff(session.role)) return forbidden();
  if (
    !(await hasLiveStaffRolePermission(session, "canManageHrStaff")) &&
    !(await hasLiveStaffRolePermission(session, "canViewOperationalReports"))
  ) {
    return staffRolePermissionDenied(session.role, "canManageHrStaff");
  }

  try {
    const report = await getHrReportSummary();
    return NextResponse.json(report, { headers: NO_STORE });
  } catch (error) {
    console.error("Failed to generate HR reports:", error);
    return NextResponse.json({ message: "تعذّر استخراج تقارير الموارد البشرية." }, { status: 500, headers: NO_STORE });
  }
}
