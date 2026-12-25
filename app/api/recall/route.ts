import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  listLapsedPatients,
  listMissedAppointments,
  listOpenPastAppointments,
  markAppointmentFollowedUp,
  markPatientRecalled,
  recordAudit,
} from "@/lib/db";
import { LAPSE_OPTIONS } from "@/lib/recall";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!["reception", "admin", "doctor"].includes(session.role)) {
    return NextResponse.json({ message: "قائمة المتابعة للاستقبال والأطباء والإدارة فقط." }, { status: 403 });
  }
  const [canViewPatients, canViewAppointments] = await Promise.all([
    hasLiveStaffRolePermission(session, "canViewPatients"),
    hasLiveStaffRolePermission(session, "canViewAppointments"),
  ]);
  if (!canViewPatients && !canViewAppointments) {
    return staffRolePermissionDenied(session.role, "canViewPatients");
  }
  const requested = Number(new URL(request.url).searchParams.get("weeks") ?? 6);
  // المدة من قائمة مغلقة لا من الطلب مباشرة: رقمٌ ضخم يجعل الاستعلام يمسح الجدول كله.
  const weeks = (LAPSE_OPTIONS as readonly number[]).includes(requested) ? requested : 6;

  try {
    /* المعلّقة أوّلًا في الشاشة لأنها أوّل المسار: موعدٌ يُغلق بـ«لم يحضر» يصير
       متغيّبًا فيُتصل به. وتُحمَّل معهما في طلبٍ واحد — شاشةُ متابعةٍ تحتاج ثلاثة
       طلبات لتكتمل تُقرأ ناقصةً في أثناء التحميل. */
    const [openPast, missed, lapsed] = await Promise.all([
      canViewAppointments ? listOpenPastAppointments() : [],
      canViewAppointments ? listMissedAppointments() : [],
      canViewPatients ? listLapsedPatients(weeks) : [],
    ]);
    if (session.role === "doctor") {
      // The clinic-wide feed must not leak another clinician's patient list.
      const ids = [...new Set([...openPast, ...missed, ...lapsed].map(row => row.patientId))];
      const scoped = new Set((await Promise.all(ids.map(async id =>
        (await canAccessPatient(session, id)) ? id : null))).filter(id => id !== null));
      return NextResponse.json({
        openPast: openPast.filter(row => scoped.has(row.patientId)),
        missed: missed.filter(row => scoped.has(row.patientId)),
        lapsed: lapsed.filter(row => scoped.has(row.patientId)),
        weeks,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ openPast, missed, lapsed, weeks },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل قائمة المتابعة." }, { status: 500 });
  }
}

/** يسجّل أن المتابعة تمّت — يُستدعى بعد فتح واتساب أو بعد المكالمة، لا قبلهما. */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role !== "admin" && session.role !== "reception") {
    return NextResponse.json({ message: "تسجيل المتابعة للاستقبال والإدارة." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canMarkRecall"))) {
    return staffRolePermissionDenied(session.role, "canMarkRecall");
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const kind = typeof source.kind === "string" ? source.kind : "";
  const id = Number(source.id);
  const scope = kind === "missed" ? "canViewAppointments" : kind === "lapsed" ? "canViewPatients" : null;
  if (!scope) return NextResponse.json({ message: "نوع غير معروف." }, { status: 400 });
  if (!(await hasLiveStaffRolePermission(session, scope))) return staffRolePermissionDenied(session.role, scope);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم غير صالح." }, { status: 400 });
  }

  try {
    const done = kind === "missed"
      ? await markAppointmentFollowedUp(id)
      : kind === "lapsed"
        ? await markPatientRecalled(id)
        : null;
    if (done === null) return NextResponse.json({ message: "نوع غير معروف." }, { status: 400 });
    if (!done) return NextResponse.json({ message: "السجل غير موجود أو تغيّرت حالته." }, { status: 409 });
    // (TD-06) من تابع المريض ومتى — كما تُسجَّل متابعة عروض العلاج.
    await recordAudit({
      action: "recall.contact", entity: kind === "missed" ? "appointment" : "patient", entityId: id,
      details: { النوع: kind === "missed" ? "موعد فائت" : "انقطاع" },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر تسجيل المتابعة. أعد المحاولة." }, { status: 500 });
  }
}
