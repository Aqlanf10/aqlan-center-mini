import { NextResponse } from "next/server";
import { listStaffDirectory } from "@/lib/hr";
import { canAssignTasks } from "@/lib/hr";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
const forbidden = () =>
  NextResponse.json({ message: "دليل الإسناد للإدارة المخولة وحدها." }, { status: 403 });

/**
 * دليل الإسناد الآمن — للمدير والاستقبال: اسمٌ ومسمًّى وقسمٌ وحسابٌ موجود؟
 * فقط. لا رواتب ولا عملات ولا شروط اتفاق: قائمة اختيار الموظفين بلا مال،
 * وusers الإدارية تبقى في مسارها المحروس.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!canAssignTasks(session.role)) return forbidden();
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewHrDirectory"))) {
    return receptionPermissionDenied("canViewHrDirectory");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewHrDirectory"))) {
    return staffRolePermissionDenied(session.role, "canViewHrDirectory");
  }
  try {
    return NextResponse.json(await listStaffDirectory());
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل دليل الموظفين." }, { status: 500 });
  }
}
