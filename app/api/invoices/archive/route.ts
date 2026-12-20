import { NextResponse } from "next/server";
import { InvoiceArchiveError } from "@/lib/invoice-archive";
import { listInvoiceArchive } from "@/lib/invoice-archive-db";
import { canViewMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  hasLiveStaffRolePermission,
  staffRolePermissionDenied,
} from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة؛ سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!canViewMoney(session.role)) {
    return NextResponse.json({ message: "الأرشيف يحتاج صلاحية قراءة الفواتير." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewInvoices"))) {
    return staffRolePermissionDenied(session.role, "canViewInvoices");
  }
  const patientId = Number(new URL(request.url).searchParams.get("patientId"));
  if (!Number.isSafeInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await listInvoiceArchive(patientId, session), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof InvoiceArchiveError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.code === "unauthorized" ? 403 : 409 },
      );
    }
    return NextResponse.json({ message: "تعذّر تحميل أرشيف الفواتير." }, { status: 500 });
  }
}
