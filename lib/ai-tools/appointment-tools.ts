/**
 * أدوات المواعيد والجدول والزيارات (Appointment AI Tools)
 */

import { CLINIC_TIME_ZONE, findUserByUsername, listAppointmentsByDate } from "../db";
import { APPOINTMENT_TYPES, clinicDateString, getAppointmentTypeLabel } from "../schedule";
import type { AiToolContext, ToolExecutionResult, KpiCard, StructuredTable } from "./types";

/**
 * أداة جلب جدول مواعيد اليوم أو تاريخ محدد
 */
export async function getTodayAppointments(
  params: { date?: string; doctorId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const date = params.date || context.todayISO || clinicDateString(new Date(), CLINIC_TIME_ZONE);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      (params.doctorId !== undefined && (!Number.isSafeInteger(params.doctorId) || params.doctorId <= 0))) {
    return { success: false, textSummary: "معاملات الموعد غير صالحة." };
  }

  if (!context.isDbConnected) {
    return { success: false, textSummary: "تعذر التحقق من المواعيد: قاعدة البيانات غير متصلة." };
  }

  try {
    const role = context.role ?? context.userRole;
    const { userId, username } = context;
    if ((role !== "admin" && role !== "doctor" && role !== "reception") ||
        (context.role && context.userRole && context.role !== context.userRole) ||
        typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof username !== "string" || !username.trim()) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const user = await findUserByUsername(username);
    if (!user || !user.isActive || user.id !== userId || user.role !== role) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const restricted = role === "doctor" && user.permissions?.canViewAllAppointments !== true;
    const partyId = user.partyId;
    if (restricted && (typeof partyId !== "number" || !Number.isSafeInteger(partyId) || partyId <= 0)) {
      return { success: false, textSummary: "تعذر التحقق من نطاق الطبيب." };
    }

    // Retain the assistant's narrower own-calendar boundary; a caller filter
    // can only narrow, never replace, the persisted doctor's scope.
    const rawAppointments = await listAppointmentsByDate(date);
    const appointments = rawAppointments.filter((a) =>
      (!restricted || a.doctorId === partyId) &&
      (params.doctorId === undefined || a.doctorId === params.doctorId)
    );
    // Never echo unrecognized free-text types that may contain clinical notes.
    const safeType = (type: string | null | undefined) =>
      APPOINTMENT_TYPES.some((t) => t.id === type || t.label === type || t.shortLabel === type)
        ? getAppointmentTypeLabel(type) || "موعد"
        : "موعد";

    if (appointments.length === 0) {
      return {
        success: true,
        textSummary: `📅 **جدول مواعيد (${date}):**\nلا توجد أي مواعيد مجدولة مسجلة لهذا اليوم${
          role === "doctor" ? " في عيادتك" : " في المركز"
        }.`,
        cards: [
          { title: "إجمالي مواعيد اليوم", value: "0", tone: "calm" },
        ],
        actions: [{ label: "حجز موعد جديد", href: "/appointments", actionType: "navigate" }],
      };
    }

    const statusMap: Record<string, string> = {
      booked: "مجدول ⏳",
      arrived: "حضر بالصالة 🚶",
      done: "تم الإجراء ✅",
      cancelled: "ملغي ❌",
      no_show: "لم يحضر ⚠️",
    };

    const bookedCount = appointments.filter((a) => a.status === "booked").length;
    const arrivedCount = appointments.filter((a) => a.status === "arrived").length;
    const doneCount = appointments.filter((a) => a.status === "done").length;

    const cards: KpiCard[] = [
      { title: "إجمالي المواعيد", value: String(appointments.length), tone: "info" },
      { title: "بالانتظار / حضور", value: String(arrivedCount), tone: arrivedCount > 0 ? "warn" : "calm" },
      { title: "تم الإجراء", value: String(doneCount), tone: "good" },
      { title: "قادمة اليوم", value: String(bookedCount), tone: "calm" },
    ];

    const headers = ["الوقت", "المريض", "نوع الموعد", "الطبيب", "الحالة"];
    const rows = appointments.map((a) => [
      a.scheduledTime,
      a.patientName,
      safeType(a.appointmentType),
      a.doctorName ? `د. ${a.doctorName}` : "—",
      Object.hasOwn(statusMap, a.status) ? statusMap[a.status] : "غير محدد",
    ]);

    const table: StructuredTable = {
      headers,
      rows,
      caption: `مواعيد تاريخ ${date} (${appointments.length} مريض)`,
    };

    const itemsText = appointments
      .slice(0, 8)
      .map(
        (a, idx) =>
          `${idx + 1}. **${a.scheduledTime}** — **${a.patientName}** (${safeType(a.appointmentType)}) [${
            Object.hasOwn(statusMap, a.status) ? statusMap[a.status] : "غير محدد"
          }]`,
      )
      .join("\n");

    const textSummary = `📅 **جدول مواعيد المركز (${date}):**\nإجمالي المواعيد: **${appointments.length} مريض** (حضر: ${arrivedCount} | قادم: ${bookedCount} | منجز: ${doneCount})\n\n${itemsText}${
      appointments.length > 8 ? `\n... و (${appointments.length - 8}) مواعيد أخرى.` : ""
    }`;

    return {
      success: true,
      textSummary,
      cards,
      table,
      actions: [{ label: "شاشة المواعيد الكاملة", href: "/appointments", actionType: "navigate" }],
      data: appointments.map((a) => ({
        scheduledTime: a.scheduledTime, patientName: a.patientName,
        appointmentType: safeType(a.appointmentType), doctorName: a.doctorName ?? null,
        status: Object.hasOwn(statusMap, a.status) ? a.status : null,
      })),
    };
  } catch {
    return {
      success: false,
      textSummary: "تعذر استعلام المواعيد. أعد المحاولة لاحقًا.",
    };
  }
}
