import {
  doctorOwnedPatientIds,
  listAppointmentsByDate,
  listMissedAppointments,
  listParties,
} from "../../db";
import { addDays, toMinutes } from "../../schedule";
import { whatsAppLink } from "../../reminders";
import { doctorAvailabilitySlots } from "../../appointment-availability";
import { loadCapacityContext, loadProviderBlockWindows } from "../../capacity-context";
import { clinicNowHHMM, clinicTodayFallbackISO, normalizeArabic } from "../../agent/arabic-normalizer";
import type { ActionButton, AiToolContext, ToolExecutionResult } from "../types";
import { doctorScopeId } from "./helpers";

// ─── 3. المواعيد: الأوقات المتاحة، التعارضات، إعادة الجدولة، الغياب، التذكيرات ────

const FALLBACK_CANDIDATE_SLOTS = ["09:00", "09:30", "10:00", "10:30", "11:00", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30", "19:00"];

export async function findAvailableSlotsTool(
  params: { date?: string; doctorName?: string; checkConflicts?: boolean; daysAhead?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const startDate = params.date || todayISO;
  const days = Math.min(7, Math.max(1, Number(params.daysAhead) || 3));
  const nowMinutes = toMinutes(clinicNowHHMM()) ?? 0;

  const [parties, capacityCtx] = await Promise.all([
    listParties("doctor").catch(() => []),
    loadCapacityContext().catch(() => null),
  ]);
  const targetDoc = params.doctorName
    ? parties.find((d) => normalizeArabic(d.name).includes(normalizeArabic(params.doctorName || ""))) ?? parties[0]
    : context.doctorPartyId
      ? parties.find((d) => d.id === context.doctorPartyId) ?? parties[0]
      : parties[0];

  const slotRows: (string | number | null)[][] = [];
  const conflicts: string[] = [];

  for (let i = 0; i < days; i++) {
    const d = addDays(startDate, i);
    const dayAppts = await listAppointmentsByDate(d).catch(() => []);

    const seen = new Map<string, string>();
    const occupiedForDoctor = new Set<string>();
    for (const a of dayAppts) {
      if (a.status === "cancelled") continue;
      const key = `${a.doctorId ?? "any"}@${a.scheduledTime}`;
      if (seen.has(key)) {
        conflicts.push(`${d} الساعة ${a.scheduledTime}: تعارض بين ${seen.get(key)} و${a.patientName}`);
      } else {
        seen.set(key, a.patientName);
      }
      if (!targetDoc || !a.doctorId || a.doctorId === targetDoc.id) {
        occupiedForDoctor.add(a.scheduledTime.slice(0, 5));
      }
    }

    let freeTimes: string[] = [];
    if (capacityCtx && targetDoc) {
      const blocks = await loadProviderBlockWindows(targetDoc.id, d).catch(() => []);
      const computed = doctorAvailabilitySlots({
        date: d,
        doctorId: targetDoc.id,
        durationMinutes: 30,
        service: null,
        context: capacityCtx,
        appointments: dayAppts,
        blocks,
        today: todayISO,
        nowMinutes,
      });
      freeTimes = computed.filter((s) => s.status === "available").map((s) => s.time).slice(0, 6);
    } else {
      freeTimes = FALLBACK_CANDIDATE_SLOTS.filter((t) => !occupiedForDoctor.has(t)).slice(0, 4);
    }
    slotRows.push([d, targetDoc?.name || "العيادة", freeTimes.length > 0 ? freeTimes.join("، ") : "ممتلئ", String(dayAppts.length)]);
  }

  const firstFree = slotRows.find((r) => r[2] && r[2] !== "ممتلئ");
  const lines = [
    `📅 **الأوقات المتاحة وفحص التعارضات (بدءًا من ${startDate}):**`,
    firstFree ? `• **أقرب موعد متاح:** ${firstFree[0]} — أوقات شاغرة: ${firstFree[2]}` : "• لا توجد أوقات متاحة ضمن الأيام المفحوصة.",
    conflicts.length > 0
      ? `• ⚠️ **مواعيد متعارضة (${conflicts.length}):**\n  - ${conflicts.slice(0, 5).join("\n  - ")}`
      : "• ✅ لا توجد مواعيد متعارضة في الأيام المفحوصة.",
  ];

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "أقرب يوم متاح", value: firstFree ? String(firstFree[0]) : "ممتلئ", tone: firstFree ? "good" : "warn" },
      { title: "المواعيد المتعارضة", value: String(conflicts.length), tone: conflicts.length > 0 ? "bad" : "good" },
    ],
    table: { headers: ["التاريخ", "الطبيب", "الأوقات المتاحة", "المحجوز"], rows: slotRows },
    actions: [{ label: "فتح جدول المواعيد", href: `/appointments?date=${startDate}`, actionType: "navigate" }],
    data: { startDate, conflicts, firstFreeDate: firstFree?.[0] ?? null },
  };
}

export async function rescheduleAppointmentTool(
  params: { appointmentId?: number; patientId?: number; date?: string; time?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const newDate = params.date || addDays(todayISO, 7);
  const newTime = params.time || "16:00";
  const scopeId = doctorScopeId(context);

  let matchedAppt: Awaited<ReturnType<typeof listAppointmentsByDate>>[number] | null = null;
  let appointmentId = Number(params.appointmentId);
  const pid = Number(params.patientId || context.conversationPatientId);

  for (let i = 0; i < 21; i++) {
    const day = addDays(todayISO, i);
    const list = await listAppointmentsByDate(day).catch(() => []);
    const found = list.find((a) => {
      if (scopeId && a.doctorId && a.doctorId !== scopeId) return false;
      if (Number.isInteger(appointmentId) && appointmentId > 0) return a.id === appointmentId;
      if (Number.isInteger(pid) && pid > 0) return a.patientId === pid && a.status === "booked";
      return false;
    });
    if (found) {
      matchedAppt = found;
      appointmentId = found.id;
      break;
    }
  }

  if (!matchedAppt || !Number.isInteger(appointmentId) || appointmentId <= 0) {
    return {
      success: false,
      textSummary: "لم أجد موعدًا محجوزًا قابلًا للتعديل لهذا المريض ضمن نطاق صلاحيتك. حدّد رقم الموعد أو المريض أولاً.",
      actions: [{ label: "فتح جدول المواعيد", href: `/appointments?date=${newDate}`, actionType: "navigate" }],
    };
  }

  // فحص التعارضات والسعة المبدئية في اليوم المقترح دون الكتابة المباشرة (الحفظ يتم عبر المسار الرسمي PATCH /api/appointments/[id])
  const targetDayAppts = await listAppointmentsByDate(newDate).catch(() => []);
  const conflictsAtTime = targetDayAppts.filter(
    (a) =>
      a.id !== matchedAppt!.id &&
      (a.status === "booked" || a.status === "arrived") &&
      a.scheduledTime === newTime &&
      (!matchedAppt!.doctorId || a.doctorId === matchedAppt!.doctorId),
  );
  const busyTimes = new Set(
    targetDayAppts
      .filter((a) => (a.status === "booked" || a.status === "arrived") && (!matchedAppt!.doctorId || a.doctorId === matchedAppt!.doctorId))
      .map((a) => a.scheduledTime),
  );
  const suggestedFreeTimes = ["09:00", "10:00", "11:00", "16:00", "17:00", "18:00", "19:00"].filter(
    (t) => !busyTimes.has(t),
  );

  const lines = [
    `📝 **مسودة تعديل موعد جاهزة للتأكيد عبر شاشة المواعيد المعتمدة (بدون كتابة مباشرة):**`,
    `• المريض: **${matchedAppt.patientName}** (موعد #${matchedAppt.id})`,
    `• الموعد الحالي: **${matchedAppt.scheduledDate}** الساعة **${matchedAppt.scheduledTime}**`,
    `• الموعد المقترح: **${newDate}** الساعة **${newTime}**`,
    conflictsAtTime.length > 0
      ? `• ⚠️ يوجد تعارض في الساعة **${newTime}** يوم ${newDate}. أوقات شاغرة مقترحة: ${suggestedFreeTimes.slice(0, 4).join("، ") || "لا توجد أوقات فارغة في الفترات الأساسية"}.`
      : `• ✅ الساعة **${newTime}** يوم **${newDate}** تبدو متاحة مبدئياً.`,
    `• لإتمام النقل الفعلي تحت حارس السعة الرسمي (\`PATCH /api/appointments/${matchedAppt.id}\`)، افتح الموعد أدناه وأكّد التعديل.`,
  ];

  const draftHref = `/appointments?date=${encodeURIComponent(newDate)}&reschedule=${matchedAppt.id}&time=${encodeURIComponent(newTime)}`;

  return {
    success: true,
    patientIdAccessed: matchedAppt.patientId ?? undefined,
    textSummary: lines.join("\n"),
    cards: [
      { title: "الموعد الحالي", value: `${matchedAppt.scheduledDate} ${matchedAppt.scheduledTime}`, tone: "calm" },
      { title: "الموعد المقترح", value: `${newDate} ${newTime}`, tone: conflictsAtTime.length > 0 ? "warn" : "good" },
    ],
    actions: [
      { label: "فتح مسودة تعديل الموعد للتأكيد", href: draftHref, actionType: "navigate" },
      { label: `جدول يوم ${newDate}`, href: `/appointments?date=${encodeURIComponent(newDate)}`, actionType: "navigate" },
    ],
    warnings: conflictsAtTime.length > 0 ? [`تعارض محتمل عند ${newTime} في ${newDate}`] : undefined,
    data: {
      draftOnly: true,
      singleDoorPath: `/api/appointments/${matchedAppt.id}`,
      appointmentId: matchedAppt.id,
      patientId: matchedAppt.patientId,
      patientName: matchedAppt.patientName,
      previousDate: matchedAppt.scheduledDate,
      previousTime: matchedAppt.scheduledTime,
      proposedDate: newDate,
      proposedTime: newTime,
      hasConflict: conflictsAtTime.length > 0,
      suggestedFreeTimes,
    },
  };
}

export async function getMissedAppointmentsTool(
  _params: Record<string, unknown>,
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  let missed = await listMissedAppointments().catch(() => []);
  const scopeId = doctorScopeId(context);
  if (scopeId && missed.length > 0) {
    const owned = await doctorOwnedPatientIds(scopeId, missed.map((m) => m.patientId)).catch(() => new Set<number>());
    missed = missed.filter((m) => owned.has(m.patientId));
  }

  const rows = missed.slice(0, 20).map((m) => [
    m.patientName,
    m.patientPhone || "—",
    m.referenceDate || "—",
    m.note || "—",
  ]);

  return {
    success: true,
    textSummary: missed.length > 0
      ? `يوجد **${missed.length}** مريضًا تغيّبوا عن مواعيدهم ولم تُغلق متابعتهم بعد.`
      : "لا توجد حالات غياب عن المواعيد حالياً.",
    cards: [{ title: "حالات الغياب عن المواعيد", value: String(missed.length), tone: missed.length > 0 ? "warn" : "good" }],
    table: rows.length > 0 ? { headers: ["المريض", "الهاتف", "تاريخ الموعد", "ملاحظة"], rows } : null,
    actions: [{ label: "فتح شاشة المتابعة والاستدعاء", href: "/recall", actionType: "navigate" }],
    data: { count: missed.length },
  };
}

export async function prepareTomorrowRemindersTool(
  params: { date?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const targetDate = params.date || addDays(todayISO, 1);
  const appts = await listAppointmentsByDate(targetDate).catch(() => []);
  const scopeId = doctorScopeId(context);
  const booked = appts.filter((a) => a.status === "booked" && (!scopeId || a.doctorId === scopeId));

  if (booked.length === 0) {
    return {
      success: true,
      textSummary: `لا توجد مواعيد محجوزة ليوم **${targetDate}** لتجهيز رسائل تذكير لها.`,
      actions: [{ label: "جدول المواعيد", href: `/appointments?date=${targetDate}`, actionType: "navigate" }],
    };
  }

  const rows: (string | number | null)[][] = [];
  const actions: ActionButton[] = [];

  for (const a of booked.slice(0, 15)) {
    const link = whatsAppLink(a, "upcoming");
    rows.push([a.patientName, a.scheduledTime, a.patientPhone || "بدون هاتف", link ? "جاهز للإرسال" : "ينقص الهاتف"]);
    if (link && actions.length < 3) {
      actions.push({ label: `تذكير ${a.patientName}`, href: link, actionType: "whatsapp" });
    }
  }
  actions.push({ label: "فتح جدول الغد", href: `/appointments?date=${targetDate}`, actionType: "navigate" });

  return {
    success: true,
    textSummary: `📩 تم تجهيز مسودات رسائل التذكير لـ **${booked.length}** مريضًا لمواعيد يوم **${targetDate}** (تجهيز فقط — لا يتم أي إرسال تلقائي دون موافقتك).`,
    cards: [{ title: `رسائل جاهزة (${targetDate})`, value: String(booked.length), tone: "info" }],
    table: { headers: ["المريض", "الوقت", "الهاتف", "الحالة"], rows },
    actions,
    data: { targetDate, count: booked.length },
  };
}
