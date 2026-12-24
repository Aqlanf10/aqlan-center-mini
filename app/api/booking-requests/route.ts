import { NextResponse } from "next/server";
import * as dbModule from "@/lib/db";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (session.role !== "admin" && session.role !== "reception") {
    return NextResponse.json({ message: "عرض طلبات الحجز للاستقبال والإدارة." }, { status: 403, headers: NO_STORE });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewAppointments"))) {
    return receptionPermissionDenied("canViewAppointments");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewAppointments"))) {
    return staffRolePermissionDenied(session.role, "canViewAppointments");
  }
  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? "new";
  if (status !== "new" && status !== "confirmed" && status !== "rejected") {
    return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400, headers: NO_STORE });
  }
  const countOnly =
    params.get("countOnly") === "1" ||
    params.get("summary") === "1" ||
    request.headers.get("x-booking-count-only") === "1";
  try {
    if (countOnly) {
      let counter: typeof dbModule.countBookingRequests | undefined;
      try {
        counter = dbModule.countBookingRequests;
      } catch {
        counter = undefined;
      }
      const count = typeof counter === "function"
        ? await counter(status)
        : (await dbModule.listBookingRequests(status)).length;
      return NextResponse.json({ count }, { headers: NO_STORE });
    }
    return NextResponse.json(await dbModule.listBookingRequests(status), { headers: NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الطلبات." }, { status: 500, headers: NO_STORE });
  }
}
