import { NextResponse } from "next/server";
import { findUserByUsername, getPool } from "@/lib/db";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { dispatchLabOperationOn, parsePositiveLabId } from "@/lib/lab-operations-dispatch";
import {
  LabOperationsCustodyError,
  getLabOrderCustodyDetailOn,
  readLabOperationsDashboardOn,
  type LabCustodyActor,
} from "@/lib/lab-operations-custody";
import { LabFinancialBoundaryError } from "@/lib/lab-financial-boundary";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const ALLOWED_ROLES = new Set(["admin", "reception", "doctor"]);

function handleDomainError(error: unknown) {
  if (error instanceof LabOperationsCustodyError) {
    return NextResponse.json({ code: error.code, message: error.message }, { status: error.status, headers: NO_STORE });
  }
  if (error instanceof LabFinancialBoundaryError) {
    return NextResponse.json({ code: error.code, message: error.message }, { status: 409, headers: NO_STORE });
  }
  console.error("Lab operations route failure:", error);
  return NextResponse.json({ message: "تعذّر تنفيذ عملية المعمل." }, { status: 500, headers: NO_STORE });
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ message: "غير مصرّح لك بمتابعة عمليات المعمل." }, { status: 403, headers: NO_STORE });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewLabOrders"))) {
    return receptionPermissionDenied("canViewLabOrders");
  }
  if ((session.role === "doctor" || session.role === "admin") && !(await hasLiveStaffRolePermission(session, "canViewLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canViewLabOrders");
  }

  const url = new URL(request.url);
  const rawOrderId = url.searchParams.get("orderId");
  const orderId = rawOrderId !== null && rawOrderId !== "" ? parsePositiveLabId(rawOrderId) : null;
  if (rawOrderId !== null && rawOrderId !== "" && orderId === null) {
    return NextResponse.json({ message: "رقم أمر المعمل غير صالح." }, { status: 400, headers: NO_STORE });
  }

  const doctor = session.role === "doctor" ? await findUserByUsername(session.username).catch(() => null) : null;
  const ownScope = session.role === "doctor" && doctor?.permissions?.canViewAllPatients !== true;
  if (session.role === "doctor" && (!doctor || (ownScope && !doctor.partyId))) {
    return NextResponse.json({ message: "تعذّر التحقق من نطاق الطبيب." }, { status: 403, headers: NO_STORE });
  }
  const scopeDoctor = ownScope ? doctor?.partyId ?? null : null;

  try {
    const pool = getPool();
    if (orderId !== null) {
      const detail = await getLabOrderCustodyDetailOn(pool, orderId);
      if (!detail || (scopeDoctor !== null && !(await canAccessPatient(session, detail.patientId)))) {
        return NextResponse.json({ message: "أمر المعمل غير موجود." }, { status: 404, headers: NO_STORE });
      }
      return NextResponse.json({ detail }, { headers: NO_STORE });
    }
    const dashboard = await readLabOperationsDashboardOn(pool, scopeDoctor);
    return NextResponse.json(dashboard, { headers: NO_STORE });
  } catch (error) {
    return handleDomainError(error);
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ message: "لا تملك صلاحية تنفيذ عمليات المعمل." }, { status: 403, headers: NO_STORE });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canEditLabOrders"))) {
    return receptionPermissionDenied("canEditLabOrders");
  }
  if ((session.role === "doctor" || session.role === "admin") && !(await hasLiveStaffRolePermission(session, "canEditLabOrders"))) {
    return staffRolePermissionDenied(session.role, "canEditLabOrders");
  }

  let parsedBody: unknown;
  try {
    parsedBody = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE });
  }
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE });
  }
  const source = parsedBody as Record<string, unknown>;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const active = await revalidateSessionInTransaction(session, client);
    if (!active || !ALLOWED_ROLES.has(active.role)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ message: "انتهت الجلسة أو لا تملك الصلاحية." }, { status: 403, headers: NO_STORE });
    }
    if (!(await hasLiveStaffRolePermission(active, "canEditLabOrders", client))) {
      await client.query("ROLLBACK");
      return staffRolePermissionDenied(active.role, "canEditLabOrders");
    }
    const { rows: userRows } = await client.query<{ id: number; display_name: string | null }>(
      `SELECT id, display_name FROM users WHERE username = $1 AND is_active = TRUE`,
      [active.username],
    );
    const userRow = userRows[0];
    if (!userRow) {
      await client.query("ROLLBACK");
      return NextResponse.json({ message: "تعذّر مطابقة حساب المستخدم." }, { status: 401, headers: NO_STORE });
    }
    const mayCancelOrder =
      active.role === "admin"
        ? await hasLiveStaffRolePermission(active, "canCancelLabOrders", client)
        : false;
    const mayBookAppointment =
      await hasLiveStaffRolePermission(active, "canCreateAppointments", client);
    const actor: LabCustodyActor = {
      userId: userRow.id,
      username: active.username,
      displayName: userRow.display_name ?? active.username,
      role: active.role,
      mayCloseClinical: active.role === "admin" || active.role === "doctor",
      mayCancelOrder,
      mayBookAppointment,
      mayResolveOwnerExceptions: active.role === "admin" && await hasLiveStaffRolePermission(active, "canResolveLabExceptions", client),
      canAccessPatient: async (patientId) => canAccessPatient(active, patientId, undefined, client, "nowait"),
    };
    const result = await dispatchLabOperationOn(client, source, actor);
    await client.query("COMMIT");
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return handleDomainError(error);
  } finally {
    client.release();
  }
}
