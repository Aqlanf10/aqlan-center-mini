import { callVisit, listAppointmentsByDate, listTodayVisits, visitWalkout } from "../../db";
import { formatMoney } from "../../money";
import { canAccessPatient } from "../../patient-access";
import { clinicNowHHMM, clinicTodayFallbackISO } from "../../agent/arabic-normalizer";
import { toSessionPayload } from "../authorization";
import type { AiToolContext, ToolExecutionResult } from "../types";
import { canSeePatientMoney, doctorScopeId, effectiveRole, formatDuesByCurrency } from "./helpers";

// ─── 2. الاستقبال والانتظار والخروج ──────────────────────────────────────────────

export async function getWaitingQueueTool(
  params: { focus?: "all" | "next" | "late" | "not_seated" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const [visits, appointments] = await Promise.all([
    listTodayVisits().catch(() => []),
    listAppointmentsByDate(todayISO).catch(() => []),
  ]);

  const scopeId = doctorScopeId(context);
  const scopedVisits = scopeId ? visits.filter((v) => v.doctorId === scopeId) : visits;
  const waiting = scopedVisits.filter((v) => v.status === "waiting" || v.status === "called");
  const inChair = scopedVisits.filter((v) => v.status === "in_chair");
  const done = scopedVisits.filter((v) => v.status === "done");
  const nowHHMM = clinicNowHHMM();
  const lateAppts = appointments.filter(
    (a) => a.status === "booked" && a.scheduledTime < nowHHMM && (!scopeId || a.doctorId === scopeId),
  );

  const nextPatient = waiting[0] ?? null;
  let tableHeaders = ["#", "المريض", "الحالة", "الكرسي"];
  let rows: (string | number | null)[][] = waiting.slice(0, 15).map((v, idx) => [
    String(idx + 1),
    v.patientName,
    v.status === "called" ? "تم النداء" : "بالانتظار",
    v.chair ? `كرسي ${v.chair}` : "غير معيّن",
  ]);
  if (params.focus === "late") {
    tableHeaders = ["#", "المريض", "وقت الموعد", "الطبيب"];
    rows = lateAppts.slice(0, 15).map((a, idx) => [
      String(idx + 1),
      a.patientName,
      a.scheduledTime,
      a.doctorName || "—",
    ]);
  } else if (params.focus === "next") {
    rows = waiting.slice(0, 3).map((v, idx) => [
      String(idx + 1),
      v.patientName,
      v.status === "called" ? "تم النداء" : "التالي في الدور",
      v.chair ? `كرسي ${v.chair}` : "غير معيّن",
    ]);
  }

  const lines = [
    `📊 **حالة الاستقبال وصالة الانتظار اليوم (${todayISO}):**`,
    `• بالانتظار ولم يدخلوا للطبيب بعد: **${waiting.length}** مريض`,
    `• على الكرسي حالياً: **${inChair.length}** | مكتمل اليوم: **${done.length}**`,
    `• متأخرون عن موعدهم المحجوز اليوم: **${lateAppts.length}**`,
    nextPatient
      ? `• **المريض التالي في الدور:** ${nextPatient.patientName}`
      : "• لا يوجد مرضى بالانتظار حالياً.",
  ];

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "بالانتظار الآن", value: String(waiting.length), tone: waiting.length > 0 ? "info" : "calm" },
      { title: "المريض التالي", value: nextPatient ? nextPatient.patientName : "لا يوجد", tone: "good" },
      { title: "متأخرون عن الموعد", value: String(lateAppts.length), tone: lateAppts.length > 0 ? "warn" : "good" },
    ],
    table: rows.length > 0 ? { headers: tableHeaders, rows } : null,
    actions: [
      { label: "فتح شاشة الانتظار", href: "/", actionType: "navigate" },
      { label: "شاشة العرض التلفزيونية", href: "/display", actionType: "navigate" },
    ],
    data: { waitingCount: waiting.length, nextVisitId: nextPatient?.id ?? null, lateCount: lateAppts.length, focus: params.focus || "all" },
  };
}

export async function callNextWaitingPatientTool(
  params: { visitId?: number; chair?: number; patientId?: number; doctorName?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const scopeId = doctorScopeId(context);
  const allVisits = await listTodayVisits().catch(() => []);
  const visits = scopeId ? allVisits.filter((v) => !v.doctorId || v.doctorId === scopeId) : allVisits;
  const waiting = visits.filter((v) => v.status === "waiting");
  const target = params.visitId
    ? visits.find((v) => v.id === Number(params.visitId))
    : params.patientId
      ? waiting.find((v) => v.patientId === Number(params.patientId)) ?? visits.find((v) => v.patientId === Number(params.patientId))
      : waiting[0];

  if (!target) {
    return { success: false, textSummary: "لا يوجد مريض في قائمة الانتظار حالياً ضمن نطاق صلاحيتك لاستدعائه." };
  }

  const chair = Math.min(8, Math.max(1, Number(params.chair) || 1));
  const called = await callVisit(target.id, chair, {
    actor: context.username || "assistant",
    actorRole: effectiveRole(context),
  });
  if (!called) {
    return { success: false, textSummary: "تعذّر استدعاء المريض — ربما الكرسي مشغول أو تغيرت حالة الزيارة." };
  }

  return {
    success: true,
    patientIdAccessed: called.patientId ?? undefined,
    textSummary: `✅ تم استدعاء المريض **${called.patientName}** إلى الكرسي رقم **${chair}** بنجاح.`,
    actions: [
      { label: "فتح لوحة الانتظار", href: "/", actionType: "navigate" },
      { label: "فتح شاشة الزيارة", href: `/visits/${called.id}`, actionType: "navigate" },
    ],
    data: { visitId: called.id, chair },
  };
}

export async function prepareVisitWalkoutTool(
  params: { patientId?: number; visitId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const scopeId = doctorScopeId(context);
  const allVisits = await listTodayVisits().catch(() => []);
  const visits = scopeId ? allVisits.filter((v) => v.doctorId === scopeId) : allVisits;
  const targetVisit = params.visitId
    ? visits.find((v) => v.id === Number(params.visitId))
    : params.patientId
      ? visits.find((v) => v.patientId === Number(params.patientId))
      : visits.find((v) => v.status === "in_chair" || v.status === "done");

  if (!targetVisit) {
    return {
      success: false,
      textSummary: "لم أجد زيارة نشطة اليوم لهذا المريض ضمن نطاق صلاحيتك لتجهيز إجراءات الخروج.",
      actions: [{ label: "فتح لوحة اليوم", href: "/", actionType: "navigate" }],
    };
  }

  if (targetVisit.patientId) {
    const allowed = await canAccessPatient(toSessionPayload(context), targetVisit.patientId).catch(() => false);
    if (!allowed) {
      return { success: false, textSummary: "🔒 ليس لديك صلاحية الوصول إلى بيانات خروج هذا المريض." };
    }
  }

  const walkout = await visitWalkout(targetVisit.id).catch(() => null);
  const showMoney = canSeePatientMoney(context);
  const lines = [
    `✅ **ملخص إجراءات خروج المريض ${targetVisit.patientName}** (زيارة #${targetVisit.id}):`,
    `• **الحالة:** ${targetVisit.status}${walkout?.doctorName ? ` | **الطبيب:** ${walkout.doctorName}` : ""}`,
  ];
  if (walkout?.treatmentDone) lines.push(`• **العلاج المنفّذ:** ${walkout.treatmentDone}`);
  if (walkout?.nextPlan) lines.push(`• **خطة الزيارة القادمة:** ${walkout.nextPlan}`);
  if (walkout?.lines?.length) {
    lines.push(`• **الإجراءات المسجّلة (${walkout.lines.length}):** ${walkout.lines.slice(0, 4).map((l) => l.description).join("، ")}`);
  }
  if (walkout?.nextAppointment) {
    lines.push(`• **الموعد القادم المحجوز:** ${walkout.nextAppointment.date} الساعة ${walkout.nextAppointment.time}`);
  } else {
    lines.push(`• **الموعد القادم:** غير محجوز بعد.`);
  }
  if (showMoney && walkout) {
    if (walkout.invoice) {
      lines.push(`• **فاتورة الزيارة:** #${walkout.invoice.number} — الصافي ${formatMoney(walkout.invoice.netMinor, walkout.invoice.currency)}`);
    }
    if (walkout.balances.length > 0) {
      const dues = walkout.balances.map((b) => ({ currency: b.currency, dueMinor: b.balanceMinor }));
      lines.push(`• **الأرصدة المتبقية:** ${formatDuesByCurrency(dues)}`);
    }
  }

  const tableRows = walkout?.lines?.map((l) => [
    l.description,
    String(l.quantity),
    showMoney ? formatMoney(l.unitPriceMinor * l.quantity, l.currency) : "—",
  ]) ?? [];

  return {
    success: true,
    patientIdAccessed: targetVisit.patientId ?? undefined,
    textSummary: lines.join("\n"),
    cards: [
      { title: "رقم الزيارة", value: `#${targetVisit.id}`, tone: "info" },
      { title: "الإجراءات", value: String(walkout?.lines?.length ?? 0), tone: "calm" },
      { title: "الموعد القادم", value: walkout?.nextAppointment?.date || "غير محجوز", tone: walkout?.nextAppointment ? "good" : "warn" },
    ],
    table: tableRows.length > 0 ? { headers: ["الإجراء", "الكمية", showMoney ? "الإجمالي" : "ملاحظة"], rows: tableRows } : null,
    actions: [
      { label: "طباعة ملخص الخروج", href: `/print/walkout/${targetVisit.id}`, actionType: "print" },
      { label: "فتح شاشة الزيارة", href: `/visits/${targetVisit.id}`, actionType: "navigate" },
      ...(showMoney && targetVisit.patientId ? [{ label: "شاشة التحصيل", href: `/finance?patientId=${targetVisit.patientId}`, actionType: "navigate" as const }] : []),
    ],
    data: {
      visitId: targetVisit.id,
      hasWalkout: Boolean(walkout),
      procedureCount: walkout?.lines?.length ?? 0,
      nextAppointment: walkout?.nextAppointment ?? null,
    },
  };
}
