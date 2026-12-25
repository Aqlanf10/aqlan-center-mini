import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  CLINIC_TIME_ZONE, doctorOwnedPatientIds, findUserByUsername, labWorkForPatients, listAppointmentsByDate,
} from "@/lib/db";
import { labReadinessFor, type LabReadinessItem } from "@/lib/lab-readiness";
import { clinicDateString, type Appointment } from "@/lib/schedule";
import { bookAppointment } from "@/lib/book-appointment";
import { requireSession } from "@/lib/session";
import { canWriteOperationalPatient } from "@/lib/operational-access";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { ORTHO_RETURN_REVIEW_CODE, ORTHO_RETURN_REVIEW_MESSAGE, readOrthoReturnBooking } from "@/lib/ortho-adjustment-booking-contract";
import { canBookOrthoAdjustmentReturn } from "@/lib/ortho-adjustment-booking-authority";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Keep the existing array contract while carrying the canonical display zone. */
const appointmentListResponse = (list: Appointment[]) => NextResponse.json(list, {
  headers: { "X-Clinic-Time-Zone": CLINIC_TIME_ZONE },
});

/**
 * جاهزية أعمال المختبر بجانب كل موعد — «هل وصلت التركيبة؟» (lib/lab-readiness.ts).
 *
 * إضافةٌ لا تكسر القائمة: فشل استعلام المختبر يُرجع المواعيد بلا الحقل، فقائمة
 * اليوم لا تسقط أبدًا بسبب معلومةٍ مساعدة. وتُحسب بعد فلترة الطبيب فلا تكشف
 * أعمال مريضٍ لا يراه.
 */
async function withLabReadiness(list: Appointment[], date: string): Promise<(Appointment & { labReadiness?: LabReadinessItem[] })[]> {
  const works = await labWorkForPatients(list.map((appointment) => appointment.patientId)).catch(() => null);
  if (!works || works.length === 0) return list;
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  return list.map((appointment) => {
    const own = works.filter((work) => work.patientId === appointment.patientId);
    return own.length === 0 ? appointment : { ...appointment, labReadiness: labReadinessFor(own, date, today) };
  });
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!["reception", "doctor", "admin"].includes(session.role) ||
      !(await hasLiveStaffRolePermission(session, "canViewAppointments"))) {
    return staffRolePermissionDenied(session.role, "canViewAppointments");
  }
  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }
  try {
    const list = await listAppointmentsByDate(date);
    const canViewLab = await hasLiveStaffRolePermission(session, "canViewLabOrders");
    const projected = (rows: Appointment[]) => canViewLab ? withLabReadiness(rows, date) : Promise.resolve(rows);
    /* صلاحيات الوكيل المساعد: الطبيب بلا منحٍ صريح يرى مواعيده ومواعيد مرضاه
       والمواعيد غير المسندة — لا جدول زملائه. الفلترة في الخادم بعد الجلب
       (قائمة يوم كامل بضع عشرات صفوف) لا في الشاشة. */
    if (session.role === "doctor") {
      const user = await findUserByUsername(session.username).catch(() => null);
      if (!user || user.isActive !== true || user.id !== session.userId || user.role !== session.role ||
        user.username.toLowerCase() !== session.username.toLowerCase() || !user.partyId) return denied();
      if (user.permissions?.canViewAllAppointments !== true) {
        const doctorPartyId = user.partyId;
        if (doctorPartyId) {
          const candidateIds = Array.from(new Set(list.map((a) => a.patientId)));
          const owned = await doctorOwnedPatientIds(doctorPartyId, candidateIds).catch(() => new Set<number>());
          return appointmentListResponse(await projected(list.filter((a) => !a.doctorId || a.doctorId === doctorPartyId || owned.has(a.patientId))));
        }
        return appointmentListResponse([]);
      }
    }
    return appointmentListResponse(await projected(list));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل مواعيد اليوم." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!["reception", "doctor", "admin"].includes(session.role) ||
      !(await hasLiveStaffRolePermission(session, "canCreateAppointments"))) {
    return staffRolePermissionDenied(session.role, "canCreateAppointments");
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded; return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 }); }

  const source = (body ?? {}) as Record<string, unknown>;
  const orthoReturn = readOrthoReturnBooking(source.orthoReturn);
  if (Object.hasOwn(source, "orthoReturn") && !orthoReturn) {
    return NextResponse.json({ message: ORTHO_RETURN_REVIEW_MESSAGE, code: ORTHO_RETURN_REVIEW_CODE }, { status: 400 });
  }
  const text = (key: string, max: number): string | null => {
    const value = source[key];
    return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
  };
  const integer = (key: string): number | null => {
    const value = Number(source[key]);
    return Number.isInteger(value) && value > 0 ? value : null;
  };

  try {
    /* التجاوز يُقرأ من المستخدم في القاعدة لا من الجلسة: الجلسة كوكي، والصلاحية
       قرارٌ يُغيَّر من شاشة المستخدمين فيسري فورًا لا بعد خروجٍ ودخول. */
    const actor = await findUserByUsername(session.username).catch(() => null);
    const patientId = Number(source.patientId);
    if (session.role === "doctor" && Number.isSafeInteger(patientId) && patientId > 0 &&
        !await canWriteOperationalPatient(session, patientId)) {
      return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404 });
    }
    /* بابٌ واحد للحجز — هو نفسه الذي يمرّ منه الوكيل الذكي. */
    const result = await bookAppointment({
      patientId: Number(source.patientId),
      date: typeof source.date === "string" ? source.date : "",
      time: typeof source.time === "string" ? source.time : "",
      durationMinutes: source.durationMinutes == null ? null : Number(source.durationMinutes),
      serviceId: integer("serviceId"),
      appointmentType: text("appointmentType", 60),
      bookingIntent: source.bookingIntent === "ortho_follow_up" ? "ortho_follow_up" : undefined,
      ...(orthoReturn ? { orthoReturn } : {}),
      note: text("note", 300),
      doctorId: integer("doctorId"),
      chairNo: source.chairNo == null || source.chairNo === "" ? null : Number(source.chairNo),
      overrideReason: text("overrideReason", 300),
      isNewPatient: source.isNewPatient === true,
    }, {
      username: session.username,
      role: session.role,
      doctorPartyId: actor?.partyId ?? (typeof session.partyId === "number" ? session.partyId : null),
      canOverrideCapacity: actor?.permissions?.canOverrideCapacity === true,
      channel: "ui",
    }, orthoReturn ? (client, patientId) => canBookOrthoAdjustmentReturn(session, patientId, client) : undefined);

    if (!result.ok) {
      return result.status === 409
        ? NextResponse.json(result.conflict, { status: 409 })
        : NextResponse.json({ message: result.message, ...(result.code ? { code: result.code } : {}) }, { status: 400 });
    }
    /* تنبيهٌ لا خطأ: الموعد حُجز، والاستقبال تُخبَر لتتأكّد قبل أن تَعِد المريض. */
    return NextResponse.json(
      result.warning ? { ...result.appointment, warning: result.warning } : result.appointment,
      { status: 201 },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر حجز الموعد. أعد المحاولة." }, { status: 500 });
  }
}
