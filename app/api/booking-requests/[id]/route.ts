import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  confirmBookingRequest,
  BookingPatientSelectionError,
  findUserByUsername,
  rejectBookingRequest,
  existingPatientForBookingRequest,
  writeAppointmentInDay,
} from "@/lib/db";
import { loadCapacityContext, resolveService } from "@/lib/capacity-context";
import type { CapacityVerdict } from "@/lib/capacity";
import { actorCanOverride, judgeBookingInDay, recordCapacityOverride } from "@/lib/book-appointment";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canEditAppointments"))) {
    return receptionPermissionDenied("canEditAppointments");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canEditAppointments"))) {
    return staffRolePermissionDenied(session.role, "canEditAppointments");
  }
  if (session.role !== "admin" && session.role !== "reception") {
    return NextResponse.json({ message: "إدارة طلبات الحجز للاستقبال والإدارة." }, { status: 403 });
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
      const rejected = await rejectBookingRequest(id);
      if (!rejected) {
        return NextResponse.json({ message: "الطلب عولج سلفًا." }, { status: 409 });
      }
      return NextResponse.json(rejected);
    }

    if (action === "confirm") {
      if (!(await hasLiveStaffRolePermission(session, "canCreateAppointments"))) {
        return staffRolePermissionDenied(session.role, "canCreateAppointments");
      }
      if (!(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
        return staffRolePermissionDenied(session.role, "canViewPatients");
      }
      const selectedPatientId = source.selectedPatientId;
      if (selectedPatientId !== undefined && selectedPatientId !== null
          && (typeof selectedPatientId !== "number" || !Number.isSafeInteger(selectedPatientId) || selectedPatientId <= 0)) {
        return NextResponse.json({ message: "ملف المريض غير صالح." }, { status: 400 });
      }
      const canAddPatient = await hasLiveStaffRolePermission(session, "canAddPatient");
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
      const actorUser = await findUserByUsername(session.username).catch(() => null);
      const canOverride = actorCanOverride({
        username: session.username, role: session.role, channel: "ui",
        canOverrideCapacity: actorUser?.permissions?.canOverrideCapacity === true,
      });
      const overrideReason = typeof source.overrideReason === "string"
        ? source.overrideReason.trim().slice(0, 300) : "";
      /* التجاوز يُلتقط هنا ليُسجَّل بعد نجاح الكتابة — لا يُهمل كما كان. */
      const overrideState: { verdict: CapacityVerdict | null } = { verdict: null };
      let creationDenied = false;
      const result = await writeAppointmentInDay({
        date,
        judge: async (sameDay, client) => {
          const patientId = await existingPatientForBookingRequest(id, client, selectedPatientId);
          if (patientId === null && !canAddPatient) {
            creationDenied = true;
            return { ok: false as const, conflict: {} };
          }
          const judged = await judgeBookingInDay({
            sameDay, client, date, time, durationMinutes, service,
            context: capacityContext, canOverride, overrideReason,
            // (P2-3) مريضٌ قائم بهاتف الطلب لا يُحجز فوق موعده.
            patientId,
          });
          if (!judged.ok) return { ok: false as const, conflict: judged.conflict };
          if (judged.overridden) overrideState.verdict = judged.verdict;
          return { ok: true as const };
        },
        commit: (client) => confirmBookingRequest({ id, date, time, durationMinutes, selectedPatientId }, client),
      });
      if (!result.ok) {
        if (creationDenied) return staffRolePermissionDenied(session.role, "canAddPatient");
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
      return NextResponse.json(confirmed, { status: 201 });
    }

    return NextResponse.json({ message: "إجراء غير معروف." }, { status: 400 });
  } catch (error) {
    if (error instanceof BookingPatientSelectionError) {
      return NextResponse.json({
        code: error.code,
        message: error.code === "booking_already_handled" ? "الطلب عولج سلفًا."
          : "تحقّق من هوية المريض واختر الملف الصحيح أو ملفًا جديدًا بعد التأكد.",
        candidates: error.candidates,
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500 });
  }
}
