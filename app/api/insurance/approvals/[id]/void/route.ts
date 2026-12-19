import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { InsuranceError, voidInsuranceApproval } from "@/lib/insurance-db";
import { isAdmin } from "@/lib/roles";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import {
  hasLiveStaffRolePermission,
  staffRolePermissionDenied,
} from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إلغاء موافقة التأمين للإدارة فقط." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canRefundPayments"))) {
    return staffRolePermissionDenied(session.role, "canRefundPayments");
  }
  const approvalId = Number((await context.params).id);
  if (!Number.isSafeInteger(approvalId) || approvalId <= 0) {
    return NextResponse.json({ message: "معرّف موافقة التأمين غير صالح." }, { status: 400 });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "سبب الإلغاء مطلوب." }, { status: 400 });
    }
    const raw = body as Record<string, unknown>;
    const approval = await voidInsuranceApproval({
      approvalId,
      reason: typeof raw.reason === "string" ? raw.reason : "",
      voidedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ approval });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400 },
      );
    }
    return NextResponse.json({ message: "تعذّر إلغاء موافقة التأمين." }, { status: 500 });
  }
}
