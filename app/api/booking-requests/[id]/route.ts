import { bookingRequestAccess } from "@/lib/staff-booking-requests";
import { withTransaction } from "@/lib/transactions";
import { privateReply, requireBookingRequestAccess } from "../access";
import { intakeGuard } from "@/lib/staff-intake-authority";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  confirmBookingRequest,
  ensureSchema,
  getPool,
  findUserByUsername,
  rejectBookingRequest,
  existingPatientForBookingRequest,
  writeAppointmentInDay,
} from "@/lib/db";
import { loadCapacityContext, resolveService } from "@/lib/capacity-context";
import type { CapacityVerdict } from "@/lib/capacity";
import { actorCanOverride, judgeBookingInDay, recordCapacityOverride } from "@/lib/book-appointment";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const access = bookingRequestAccess(session.role, session.staffAccessOverrides);
  if (!access.reject && !access.confirm) {
    return privateReply({ message: "لا تملك صلاحية معالجة طلبات الحجز." }, 403);
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الطلب غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const action = typeof source.action === "string" ? source.action : "";

  try {
    if (action === "reject") {
      if (!access.reject) return privateReply({ message: "لا تملك صلاحية إغلاق طلب الحجز." }, 403);
      await ensureSchema();
      const rejected = await withTransaction(getPool(), async client => {
        await requireBookingRequestAccess(session, client, "reject");
        return rejectBookingRequest(id, client);
      });
      if (!rejected) {
        return NextResponse.json({ message: "الطلب عولج سلفًا." }, { status: 409 });
      }
      return privateReply(rejected);
    }

    if (action === "confirm") {
      if (!access.confirm) return privateReply({ message: "لا تملك صلاحية تأكيد طلب الحجز." }, 403);
      const date = typeof source.date === "string" ? source.date : "";
      const time = typeof source.time === "string" ? source.time : "";
      const durationMinutes = Number(source.durationMinutes ?? 30);
      if (!DATE_PATTERN.test(date)) {
        return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
      }

      /* محرّك السعة نفسه الذي يحمي الحجز اليدوي: تأكيد الطلب حجزٌ كامل، ولو حكم
         بقاعدةٍ أخفَّ لدخل من الباب الخلفي ما مُنع من الأمامي. والحكم والكتابة
         معًا داخل قفل اليوم الذرّي — فلا يفلت تأكيدٌ متزامن من فحصٍ قرأ قبل
         كتابة غيره. */
      const capacityContext = await loadCapacityContext();
      const service = await resolveService({
        serviceId: Number(source.serviceId) > 0 ? Number(source.serviceId) : null,
        appointmentType: typeof source.appointmentType === "string" ? source.appointmentType : null,
      });
      const overrideReason = typeof source.overrideReason === "string"
        ? source.overrideReason.trim().slice(0, 300) : "";
      /* التجاوز يُلتقط هنا ليُسجَّل بعد نجاح الكتابة — لا يُهمل كما كان. */
      const overrideState: { verdict: CapacityVerdict | null } = { verdict: null };
      const result = await writeAppointmentInDay({
        date,
        judge: async (sameDay, client) => {
          await requireBookingRequestAccess(session, client, "confirm");
          const actorUser = await findUserByUsername(session.username, client);
          const canOverride = actorCanOverride({
            username: session.username, role: session.role, channel: "ui",
            canOverrideCapacity: actorUser?.permissions?.canOverrideCapacity === true,
          });
          const judged = await judgeBookingInDay({
            nearbyAppointmentConfirmation: typeof source.nearbyAppointmentConfirmation === "string" ? source.nearbyAppointmentConfirmation : null,
            bookingActor: JSON.stringify([session.userId, session.username]), bookingScope: JSON.stringify(["booking-approval", id, overrideReason]),
            sameDay, client, date, time, durationMinutes, service,
            context: capacityContext, canOverride, overrideReason,
            // (P2-3) مريضٌ قائم بهاتف الطلب لا يُحجز فوق موعده.
            patientId: await existingPatientForBookingRequest(id, client),
          });
          if (!judged.ok) return { ok: false as const, conflict: judged.conflict };
          if (judged.overridden) overrideState.verdict = judged.verdict;
          return { ok: true as const };
        },
        commit: (client) => confirmBookingRequest({ id, date, time, durationMinutes, authorizePatientCreate:intakeGuard(session,"patients.create",true) }, client),
      });
      if (!result.ok) {
        return NextResponse.json(result.conflict, { status: 409 });
      }
      const confirmed = result.value;
      if (!confirmed) {
        return NextResponse.json({ message: "الطلب عولج سلفًا." }, { status: 409 });
      }
      if (overrideState.verdict) {
        await recordCapacityOverride({
          appointmentId: (confirmed as { appointmentId?: number; id?: number }).appointmentId
            ?? (confirmed as { id?: number }).id ?? id,
          verdict: overrideState.verdict, date, time, reason: overrideReason,
          serviceName: service?.nameAr, actor: session.username,
          actorRole: session.role, channel: "ui",
        });
      }
      return privateReply(confirmed, 201);
    }

    return NextResponse.json({ message: "إجراء غير معروف." }, { status: 400 });
  } catch (error) {
    if (error instanceof StaffAccessError) return privateReply({ message: error.message }, error.status);
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500 });
  }
}
