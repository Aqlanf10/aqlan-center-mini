import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  CLINIC_TIME_ZONE, doctorOwnedPatientIds, findUserByUsername, labWorkForPatients, listAppointmentsByDate,
} from "@/lib/db";
import { labReadinessFor, type LabReadinessItem } from "@/lib/lab-readiness";
import { clinicDateString, type Appointment } from "@/lib/schedule";
import { APPOINTMENT_IDEMPOTENCY_KEY_PATTERN, bookAppointment } from "@/lib/book-appointment";
import * as sessionModule from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { ORTHO_RETURN_REVIEW_CODE, ORTHO_RETURN_REVIEW_MESSAGE, readOrthoReturnBooking } from "@/lib/ortho-adjustment-booking-contract";
import { canBookOrthoAdjustmentReturn } from "@/lib/ortho-adjustment-booking-authority";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function readSessionLiveUser(session: object | null | undefined) {
  try {
    const getter = sessionModule.getSessionLiveUser;
    return typeof getter === "function" ? getter(session) : null;
  } catch {
    return null;
  }
}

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
  const session = await sessionModule.requireSession();
  if (!session) return denied();
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewAppointments"))) {
    return receptionPermissionDenied("canViewAppointments");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewAppointments"))) {
    return staffRolePermissionDenied(session.role, "canViewAppointments");
  }
  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }
  try {
    const list = await listAppointmentsByDate(date);
    /* صلاحيات الوكيل المساعد: الطبيب بلا منحٍ صريح يرى مواعيده ومواعيد مرضاه
       والمواعيد غير المسندة — لا جدول زملائه. الفلترة في الخادم بعد الجلب
       (قائمة يوم كامل بضع عشرات صفوف) لا في الشاشة. */
    if (session.role === "doctor") {
      const user = readSessionLiveUser(session) ?? await findUserByUsername(session.username).catch(() => null);
      if (!user?.permissions?.canViewAllAppointments) {
        const doctorPartyId = user?.partyId ?? (typeof session.partyId === "number" ? session.partyId : null);
        if (doctorPartyId) {
          const candidateIds = Array.from(new Set(list.map((a) => a.patientId)));
          const owned = await doctorOwnedPatientIds(doctorPartyId, candidateIds).catch(() => new Set<number>());
          return appointmentListResponse(await withLabReadiness(
            list.filter((a) => !a.doctorId || a.doctorId === doctorPartyId || owned.has(a.patientId)),
            date,
          ));
        }
        return appointmentListResponse([]);
      }
    }
    return appointmentListResponse(await withLabReadiness(list, date));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل مواعيد اليوم." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await sessionModule.requireSession();
  if (!session) return denied();
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canCreateAppointments"))) {
    return receptionPermissionDenied("canCreateAppointments");
  }
  if ((session.role === "doctor" || session.role === "admin") && !(await hasLiveStaffRolePermission(session, "canCreateAppointments"))) {
    return staffRolePermissionDenied(session.role, "canCreateAppointments");
  }

  const rawIdempotencyKey = request.headers.get("Idempotency-Key");
  let idempotencyKey: string | null = null;
  if (rawIdempotencyKey !== null) {
    const trimmed = rawIdempotencyKey.trim();
    if (!APPOINTMENT_IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
      return NextResponse.json(
        { message: "مفتاح منع التكرار غير صالح." },
        { status: 400, headers: NO_STORE },
      );
    }
    idempotencyKey = trimmed;
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded; return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE }); }

  const source = (body ?? {}) as Record<string, unknown>;
  const orthoReturn = readOrthoReturnBooking(source.orthoReturn);
  if (Object.hasOwn(source, "orthoReturn") && !orthoReturn) {
    return NextResponse.json({ message: ORTHO_RETURN_REVIEW_MESSAGE, code: ORTHO_RETURN_REVIEW_CODE }, { status: 400, headers: NO_STORE });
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
    const actor = readSessionLiveUser(session) ?? await findUserByUsername(session.username).catch(() => null);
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
      waitingListId: integer("waitingListId"),
      plannedVisitId: integer("plannedVisitId"),
      idempotencyKey,
    }, {
      username: session.username,
      role: session.role,
      doctorPartyId: actor?.partyId ?? (typeof session.partyId === "number" ? session.partyId : null),
      canOverrideCapacity: actor?.permissions?.canOverrideCapacity === true,
      channel: "ui",
    }, orthoReturn ? (client, patientId) => canBookOrthoAdjustmentReturn(session, patientId, client) : undefined);

    if (!result.ok) {
      if (result.status === 409) {
        if (result.idempotencyConflict) {
          return NextResponse.json(
            { message: result.conflict.message, code: result.code ?? "idempotency_conflict" },
            { status: 409, headers: NO_STORE },
          );
        }
        return NextResponse.json(result.conflict, { status: 409, headers: NO_STORE });
      }
      return NextResponse.json(
        { message: result.message, ...(result.code ? { code: result.code } : {}) },
        { status: 400, headers: NO_STORE },
      );
    }
    if (result.idempotentReplay) {
      return NextResponse.json(
        { ...result.appointment, appointment: result.appointment, idempotentReplay: true },
        { status: 200, headers: NO_STORE },
      );
    }
    /* تنبيهٌ لا خطأ: الموعد حُجز، والاستقبال تُخبَر لتتأكّد قبل أن تَعِد المريض. */
    return NextResponse.json(
      result.warning ? { ...result.appointment, warning: result.warning } : result.appointment,
      { status: 201, headers: NO_STORE },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر حجز الموعد. أعد المحاولة." }, { status: 500, headers: NO_STORE });
  }
}
