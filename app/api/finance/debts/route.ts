import { NextResponse } from "next/server";
import { patientDebtReport } from "@/lib/db";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { financeAccessFor } from "@/lib/finance-permissions";
import { canViewMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!canViewMoney(session.role)) {
    return NextResponse.json({ message: "المديونية للإدارة والاستقبال." }, { status: 403 });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewPatientPayments"))) {
    return receptionPermissionDenied("canViewPatientPayments");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatientPayments"))) {
    return staffRolePermissionDenied(session.role, "canViewPatientPayments");
  }
  if (
    (session.role === "cashier" || session.role === "accountant") &&
    !financeAccessFor(session.role, session.financeAccess).viewPatientLedger
  ) {
    return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على مديونية المرضى." }, { status: 403 });
  }

  try {
    const rows = await patientDebtReport();
    // (TD-05) الأساس دستوري من الكود.
    return NextResponse.json({ rows, baseCurrency: CLINIC_BASE_CURRENCY });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المديونية." }, { status: 500 });
  }
}
