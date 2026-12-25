import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { isAdmin } from "@/lib/roles";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { LabTaskDispatchError, changeTaskDispatch, listTaskDispatches } from "@/lib/lab-task-dispatch";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const ALLOWED_ROLES = new Set(["admin", "reception", "doctor"]);

type Context = { params: Promise<{ id: string }> };

function parsePositiveId(value: unknown): number | null {
  const n = typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0 || n > 2147483647) return null;
  return n;
}

export async function GET(_request: Request, { params }: Context) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ message: "غير مصرّح بعرض إرساليات المهمة." }, { status: 403, headers: NO_STORE });
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseTasks"))) {
    return staffRolePermissionDenied(session.role, "canUseTasks");
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewLabOrders"))) {
    return receptionPermissionDenied("canViewLabOrders");
  }
  if ((session.role === "doctor" || session.role === "admin") && !(await hasLiveStaffRolePermission(session, "canViewLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canViewLabOrders");
  }
  const taskId = parsePositiveId((await params).id);
  if (!taskId) {
    return NextResponse.json({ message: "المعرّف غير صالح." }, { status: 400, headers: NO_STORE });
  }
  try {
    const orders = await listTaskDispatches(session, taskId);
    return NextResponse.json({ orders }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof LabTaskDispatchError) {
      return NextResponse.json({ code: error.code, message: error.message }, { status: error.status, headers: NO_STORE });
    }
    return NextResponse.json({ message: "تعذّر تحميل إرساليات المهمة." }, { status: 500, headers: NO_STORE });
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إدارة تفويض طباعة الإرسالية للمدير وحده." }, { status: 403, headers: NO_STORE });
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseTasks"))) {
    return staffRolePermissionDenied(session.role, "canUseTasks");
  }
  if (!(await hasLiveStaffRolePermission(session, "canEditLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canEditLabOrders");
  }
  const taskId = parsePositiveId((await params).id);
  if (!taskId) {
    return NextResponse.json({ message: "المعرّف غير صالح." }, { status: 400, headers: NO_STORE });
  }
  let parsed: unknown;
  try {
    parsed = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE });
  }
  const body = (parsed ?? {}) as Record<string, unknown>;
  const orderId = parsePositiveId(body.orderId);
  const staffId = parsePositiveId(body.staffId);
  if (!orderId || !staffId || typeof body.enabled !== "boolean") {
    return NextResponse.json({ message: "حدد الإرسالية والموظف وحالة المنح أو السحب." }, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await changeTaskDispatch(session, taskId, orderId, staffId, body.enabled);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof LabTaskDispatchError) {
      return NextResponse.json({ code: error.code, message: error.message }, { status: error.status, headers: NO_STORE });
    }
    return NextResponse.json({ message: "تعذّر تغيير إذن الطباعة." }, { status: 500, headers: NO_STORE });
  }
}
