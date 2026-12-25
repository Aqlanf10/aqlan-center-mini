import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createProviderBlock, findUserByUsername, listParties, listProviderBlocks } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * حجب الطبيب — ساعاتٌ لا يُحجز فيها عنده، بسببٍ مكتوب.
 *
 * قبل هذا كان غياب الطبيب يُدار بالذاكرة: تعرف الاستقبال أنه في المستشفى صباح
 * الخميس، فإذا غابت هي حُجز له. والحجب يجعل المعرفة في النظام لا في رأس أحد،
 * ومحرّك السعة يقرؤه فيمنع الحجز قبل أن يُوعَد المريض لا بعده.
 */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (session.role === "reception") {
    if (!(await hasLiveReceptionPermission(session, "canViewAppointments"))) {
      return receptionPermissionDenied("canViewAppointments");
    }
  } else if (session.role === "admin" || session.role === "doctor") {
    if (!(await hasLiveStaffRolePermission(session, "canViewAppointments"))) {
      return staffRolePermissionDenied(session.role, "canViewAppointments");
    }
  } else {
    return NextResponse.json({ message: "جدول حجب الأطباء لحجز المواعيد فقط." }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const providerParam = params.get("providerId");
  const providerId = providerParam === null ? null : Number(providerParam);
  const date = params.get("date") ?? "";
  if (providerId !== null && (!Number.isInteger(providerId) || providerId <= 0)) {
    return NextResponse.json({ message: "حدّد الطبيب." }, { status: 400 });
  }
  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }
  try {
    const canManage = session.role === "admin" && await hasLiveStaffRolePermission(session, "canManageProviderBlocks");
    let scope: number | null = null;
    if (session.role === "doctor") {
      const user = await findUserByUsername(session.username);
      if (!user || !user.isActive || user.id !== session.userId || user.role !== session.role || !user.partyId) {
        return NextResponse.json({ message: "الحساب غير مرتبط بطبيب نشط." }, { status: 403 });
      }
      if (!await hasLiveStaffRolePermission(session, "canViewAllAppointments")) scope = user.partyId;
    }
    if (providerId !== null) {
      if (scope !== null && scope !== providerId) return NextResponse.json({ message: "عرض حجب طبيب آخر غير مسموح." }, { status: 403 });
      return NextResponse.json({ blocks: await listProviderBlocks(providerId, date), canManage },
        { headers: { "Cache-Control": "private, no-store" } });
    }
    // The established panel requests date only. Project identity, never finance/HR fields.
    const doctors = (await listParties("doctor")).filter(p => p.isActive && (scope === null || p.id === scope))
      .map(({id,name}) => ({id,name}));
    const blocks = (await Promise.all(doctors.map(doctor => listProviderBlocks(doctor.id, date)))).flat();
    return NextResponse.json({ doctors, blocks, canManage }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الحجب." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  /* حجبُ طبيبٍ يُغلق ساعاتٍ على مرضى — قرارُ إدارةٍ لا قرارُ من يجلس على الاستقبال. */
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "حجب أوقات الأطباء للمدير وحده." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canManageProviderBlocks"))) {
    return staffRolePermissionDenied(session.role, "canManageProviderBlocks");
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const providerId = Number(body.providerId);
  const startsAt = typeof body.startsAt === "string" ? body.startsAt : "";
  const endsAt = typeof body.endsAt === "string" ? body.endsAt : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!Number.isInteger(providerId) || providerId <= 0) {
    return NextResponse.json({ message: "حدّد الطبيب." }, { status: 400 });
  }
  if (Number.isNaN(Date.parse(startsAt)) || Number.isNaN(Date.parse(endsAt))) {
    return NextResponse.json({ message: "وقت الحجب غير صالح." }, { status: 400 });
  }
  /* السبب مطلوبٌ لا مستحبّ: حجبٌ بلا سبب لا يُراجَع ولا يُلغى بثقة. */
  if (!reason) {
    return NextResponse.json({ message: "اكتب سبب الحجب." }, { status: 400 });
  }

  try {
    const result = await createProviderBlock({
      providerId, startsAt, endsAt, reason,
      actor: session.username, actorRole: session.role,
    });
    return result.ok
      ? NextResponse.json({ id: result.id }, { status: 201 })
      : NextResponse.json({ message: result.message }, { status: 400 });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الحجب. أعد المحاولة." }, { status: 500 });
  }
}
