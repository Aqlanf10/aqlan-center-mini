import { NextResponse } from "next/server";
import { canViewFinancialReports, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  hasLiveStaffRolePermission,
  staffRolePermissionDenied,
} from "@/lib/staff-role-permissions-server";
import {
  readTrialBalanceMonitorStatus,
  runTrialBalanceVerification,
} from "@/lib/trial-balance-monitor";

export const dynamic = "force-dynamic";

const noStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const denied = () =>
  noStore({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);

const forbidden = () =>
  noStore({ message: "فحص توازن الميزانية متاح للإدارة والمحاسبة فقط." }, 403);

/** قراءة حالة توازن الميزانية دون أثر كتابة. */
export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!canViewFinancialReports(session.role)) return forbidden();

  const permKey = session.role === "accountant" ? "canViewClinicFinance" : "canViewFinancialReports";
  if (!(await hasLiveStaffRolePermission(session, permKey))) {
    return staffRolePermissionDenied(session.role, permKey);
  }

  try {
    return noStore(await readTrialBalanceMonitorStatus());
  } catch {
    return noStore({ message: "تعذّرت قراءة ميزان المراجعة." }, 500);
  }
}

/** تشغيل فحص فوري يدوي لتوازن الميزانية والقيود المحاسبية بطلب المدير وتسجيله في التدقيق. */
export async function POST() {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return noStore({ message: "تشغيل فحص توازن الميزانية الفوري للمدير وحده." }, 403);
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewFinancialReports"))) {
    return staffRolePermissionDenied(session.role, "canViewFinancialReports");
  }

  try {
    const outcome = await runTrialBalanceVerification({
      trigger: "manual",
      actor: session.username,
      actorRole: session.role,
    });
    if (outcome.busy) {
      return noStore({ message: "فحص توازن آخر يعمل الآن. أعد المحاولة بعد لحظات." }, 409);
    }
    return noStore(outcome.result, 200);
  } catch {
    return noStore({ message: "تعذّر إتمام فحص توازن الميزانية." }, 500);
  }
}
