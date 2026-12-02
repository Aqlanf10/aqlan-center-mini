import { intakeGuard } from "@/lib/staff-intake-authority";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { prepareNextSessionPatient, createNextSession, findUserByUsername, getClinicalVisit, writeAppointmentInDay } from "@/lib/db";
import { loadCapacityContext, resolveService } from "@/lib/capacity-context";
import type { CapacityVerdict } from "@/lib/capacity";
import { actorCanOverride, judgeBookingInDay, recordCapacityOverride } from "@/lib/book-appointment";
import { toWhatsAppNumber } from "@/lib/reminders";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { readOrthoAdjustmentBookingContext } from "@/lib/ortho-adjustment-booking-context";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * حجز الجلسة القادمة للمريض الذي انتهت زيارته للتو.
 *
 * مسار مستقل عن `POST /api/appointments` لأن مدخله مختلف: هناك يُختار مريض من سجل
 * قائم، وهنا يُشتقّ من زيارة قد تكون لمريض مشى لا سجلّ له بعد. وما يجمعهما — حارس
 * السعة — يمرّ منه الاثنان.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const visitId = Number(rawId);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    return NextResponse.json({ message: "رقم الزيارة غير صالح." }, { status: 400 });
  }

  const visit = await getClinicalVisit(visitId);
  if (!visit) {
    return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404 });
  }
  if (visit.patientId !== null && !(await canAccessPatient(session, visit.patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك بجدولة جلسة لهذا المريض." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const date = typeof source.date === "string" ? source.date : "";
  const time = typeof source.time === "string" ? source.time : "";
  const durationMinutes = Number(source.durationMinutes ?? 30);
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;

  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }

  // رقم مكتوب في الحقل يُقبل فقط إن صلح للاتصال؛ ورقم فارغ يعني الاكتفاء برقم الزيارة.
  let phone: string | null = null;
  if (typeof source.phone === "string" && source.phone.trim()) {
    phone = toWhatsAppNumber(source.phone);
    if (!phone) {
      return NextResponse.json({ message: "رقم الجوال غير صحيح. اتركه فارغًا أو صحّحه." }, { status: 400 });
    }
  }

  try {
    /* محرّك السعة نفسه وقفل اليوم نفسه: الجلسة القادمة حجزٌ يُحسب في السعة، فلا
       تفلت من الحكم ولا من القفل. */
    const capacityContext = await loadCapacityContext();
    const service = await resolveService({
      serviceId: Number(source.serviceId) > 0 ? Number(source.serviceId) : null,
      appointmentType: typeof source.appointmentType === "string" ? source.appointmentType : null,
    });
    const actorUser = await findUserByUsername(session.username).catch(() => null);
    const canOverride = actorCanOverride({
      username: session.username, role: session.role, channel: "visit",
      canOverrideCapacity: actorUser?.permissions?.canOverrideCapacity === true,
    });
    const overrideReason = typeof source.overrideReason === "string"
      ? source.overrideReason.trim().slice(0, 300) : "";
    /* التجاوز يُلتقط هنا ليُسجَّل بعد نجاح الكتابة — لا يُهمل كما كان. */
    const overrideState: { verdict: CapacityVerdict | null; refusal: { status: number; message: string } | null } = { verdict: null, refusal: null };
    let doctorId: number | null = null;
    const assignmentConflict = {
      message: "تعذّر تأكيد طبيب حالة التقويم. عيّنه من بطاقة الحالة ثم أعد الحجز.",
    };
    let assignmentRejected = false;
    const result = await writeAppointmentInDay({
      date,
      judge: async (sameDay, client) => {
        await intakeGuard(session,"appointments.create",true)(client);
        try {
          const { rows: [lockedVisit] } = await client.query<{ patient_id: number | null; signed_at: Date | null }>(
            "SELECT patient_id, signed_at FROM visits WHERE id = $1 FOR UPDATE NOWAIT", [visitId],
          );
          if (!lockedVisit || lockedVisit.patient_id !== visit.patientId) {
            assignmentRejected = true;
            return { ok: false as const, conflict: null };
          }
          const { rows: adjustments } = await client.query<{ id: number; case_id: number }>(
            "SELECT id, case_id FROM ortho_adjustments WHERE visit_id = $1 ORDER BY id LIMIT 2", [visitId],
          );
          if (adjustments.length) {
            const [adjustment] = adjustments;
            const doctor = adjustments.length === 1 && lockedVisit.signed_at && lockedVisit.patient_id !== null
              ? await readOrthoAdjustmentBookingContext(client, {
                visitId, patientId: lockedVisit.patient_id, caseId: adjustment.case_id, adjustmentId: adjustment.id,
              }, true)
              : null;
            if (!doctor?.ok) {
              assignmentRejected = true;
              return { ok: false as const, conflict: null };
            }
            doctorId = doctor.doctorId;
          }
        } catch (error) {
          if ((error as { code?: string }).code !== "55P03") throw error;
          assignmentRejected = true;
          return { ok: false as const, conflict: null };
        }
        const patientId = await prepareNextSessionPatient(client, { visitId, phone }, intakeGuard(session, "patients.create", true));
        if (patientId === null || !await canAccessPatient(session, patientId, undefined, client, "nowait")) {
          overrideState.refusal = patientId === null
            ? { status: 404, message: "الزيارة غير موجودة." }
            : { status: 403, message: "غير مصرّح لك بجدولة جلسة لهذا المريض." };
          return { ok: false as const, conflict: null };
        }
        const judged = await judgeBookingInDay({
          nearbyAppointmentConfirmation: typeof source.nearbyAppointmentConfirmation === "string" ? source.nearbyAppointmentConfirmation : null,
          bookingActor: JSON.stringify([session.userId, session.username]), bookingScope: JSON.stringify(["next-visit", visitId, phone, note]),
          sameDay, client, date, time, durationMinutes, service, providerId: doctorId,
          context: capacityContext, canOverride, overrideReason,
          patientId,
        });
        if (!judged.ok) return { ok: false as const, conflict: judged.conflict };
        if (judged.overridden) overrideState.verdict = judged.verdict;
        return { ok: true as const };
      },
      commit: (client) =>
        createNextSession({ visitId, date, time, durationMinutes, phone, note, doctorId, authorizePatientCreate:intakeGuard(session,"patients.create",true) }, client),
    });
    if (!result.ok) {
      if (overrideState.refusal) return NextResponse.json({ message: overrideState.refusal.message }, { status: overrideState.refusal.status });
      return NextResponse.json(assignmentRejected ? assignmentConflict : result.conflict, { status: 409 });
    }
    const created = result.value;
    if (!created) {
      return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404 });
    }
    if (overrideState.verdict) {
      await recordCapacityOverride({
        appointmentId: (created as { appointmentId?: number; id?: number }).appointmentId
          ?? (created as { id?: number }).id ?? visitId,
        verdict: overrideState.verdict, date, time, reason: overrideReason,
        serviceName: service?.nameAr, actor: session.username,
        actorRole: session.role, channel: "visit",
      });
    }
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message}, {status:error.status});
    if ((error as { code?: string }).code === "55P03") return NextResponse.json({ message: "يجري تحديث ملف المريض. أعد المحاولة بعد لحظة." }, { status: 409 });
    return NextResponse.json({ message: "تعذّر حجز الجلسة. أعد المحاولة." }, { status: 500 });
  }
}
