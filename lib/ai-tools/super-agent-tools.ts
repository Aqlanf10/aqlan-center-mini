/**
 * أدوات الوكيل الذكي المتكامل لمركز د. عقلان (Super-Agent Real-Service Tools)
 *
 * جميع الأدوات هنا مربوطة حصراً بخدمات وواجهات البرنامج الحقيقية (`lib/db.ts`،
 * `lib/reports.ts`، `lib/hr.ts`، `lib/book-appointment.ts`، `lib/ortho*`، إلخ):
 * - لا تنفيذ SQL عشوائي ولا أوامر نظام.
 * - لا اختراع أرقام مالية ولا خلط عملات (YER / SAR / USD مفصولة دائماً).
 * - تحترم عزل الطبيب (`doctorPartyId`) وصلاحيات الأشعة والمالية.
 * - أداة `record_patient_payment` تبقى موقوفة ومحتواة، و`prepare_payment_collection`
 *   تجهز بيانات مسموحة وتوجّه إلى شاشة التحصيل المعتمدة `/finance`.
 */

import {
  browsePatients,
  callVisit,
  financeSummary,
  getOpenShift,
  getPatient,
  inventoryAlerts,
  listAppointmentsByDate,
  listAudit,
  listExpensesBetween,
  listInventoryItems,
  listInventoryMovements,
  listLabOrders,
  listLapsedPatients,
  listMissedAppointments,
  listParties,
  listPatientCephAnalyses,
  listPatientDocuments,
  listPatientOrthoCases,
  listPatientPayments,
  listPaymentsByDate,
  listServices,
  listTodayVisits,
  listUsers,
  partyBalances,
  patientDebtReport,
  patientDuesByCurrency,
  patientLedger,
  shiftDrawerBreakdown,
  visitWalkout,
} from "../db";
import { resolvePeriod } from "../reports";
import { dayReport } from "../report";
import { formatMoney, type Currency } from "../money";
import { addDays } from "../schedule";
import { whatsAppLink } from "../reminders";
import { rescheduleAppointment } from "../book-appointment";
import { loadOrthoWorkspaceRecord } from "../ortho-workspace-store";
import { listStaff } from "../hr";
import { listAttendanceRecords } from "../hr-contracts-attendance";
import { ORTHO_ANALYSIS_REFERENCES, retrievePermittedScreens } from "../local-llm/rag";
import { normalizeArabic } from "../agent/arabic-normalizer";
import type { Role } from "../roles";
import type { ActionButton, AiToolContext, KpiCard, ToolExecutionResult } from "./types";

function effectiveRole(context: AiToolContext): Role {
  return (context.role ?? context.userRole ?? "doctor") as Role;
}

function doctorScopeId(context: AiToolContext): number | undefined {
  const role = effectiveRole(context);
  if (role !== "doctor") return undefined;
  if (context.canViewAllPatients || context.permissions?.canViewAllPatients) return undefined;
  return context.doctorPartyId ?? undefined;
}

function canSeePatientMoney(context: AiToolContext): boolean {
  const role = effectiveRole(context);
  if (role === "admin" || role === "reception") return true;
  return Boolean(context.permissions?.canViewPatientPayments || context.canViewClinicFinance);
}

function formatDuesByCurrency(rows: ReadonlyArray<{ currency: Currency; dueMinor: number }>): string {
  const nonZero = rows.filter((r) => r.dueMinor !== 0);
  if (nonZero.length === 0) return "لا توجد مديونية متبقية (0)";
  return nonZero.map((r) => formatMoney(r.dueMinor, r.currency)).join(" | ");
}

// ─── 1. المرضى: أحدث مريض، كشف الحساب، المستندات والأشعة، المنقطعون ──────────────

export async function getLatestPatientTool(
  params: { limit?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة حالياً لجلب آخر المرضى المسجلين." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const limit = Math.min(10, Math.max(1, Number(params.limit) || 5));
  const scopeId = doctorScopeId(context);
  const res = await browsePatients({
    offset: 0,
    limit,
    filter: "all",
    sort: "recent",
    today: todayISO,
    doctorPartyId: scopeId ?? null,
  });

  if (res.rows.length === 0) {
    return { success: true, textSummary: "لا يوجد مرضى مسجلون حالياً ضمن نطاق صلاحيتك." };
  }

  const latest = res.rows[0];
  const rows = res.rows.map((p) => [
    p.patientNumber || `#${p.id}`,
    p.fullName,
    p.phone || "—",
    p.lastVisitAt ? String(p.lastVisitAt).slice(0, 10) : "—",
  ]);

  return {
    success: true,
    patientIdAccessed: latest.id,
    textSummary: `آخر مريض تم تسجيله هو **${latest.fullName}** (رقم الملف: \`${latest.patientNumber}\`).`,
    cards: [
      { title: "آخر مريض مسجّل", value: latest.fullName, badge: latest.patientNumber, tone: "info" },
      { title: "إجمالي المرضى بالنطاق", value: String(res.total), tone: "calm" },
    ],
    table: { headers: ["رقم الملف", "الاسم", "الهاتف", "آخر نشاط"], rows },
    actions: [
      { label: `فتح ملف ${latest.fullName}`, href: `/patients/${latest.id}`, actionType: "navigate" },
      { label: "دليل المرضى", href: "/patients", actionType: "navigate" },
    ],
    data: { latestPatient: latest, total: res.total },
  };
}

export async function getPatientStatementDetailsTool(
  params: { patientId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة حالياً." };
  }
  const patientId = Number(params.patientId || context.conversationPatientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return { success: false, textSummary: "يرجى تحديد المريض أولاً بالاسم أو رقم الملف لعرض كشف حسابه." };
  }
  if (!canSeePatientMoney(context)) {
    return {
      success: false,
      textSummary: "⛔ صلاحيتك الحالية لا تشمل عرض الدفعات والأرصدة المالية للمريض.",
      warnings: ["مقيّد بصلاحية canViewPatientPayments"],
    };
  }

  const [patient, duesMap, ledger, payments] = await Promise.all([
    getPatient(patientId),
    patientDuesByCurrency([patientId]),
    patientLedger(patientId).catch(() => ({ invoices: [], payments: [], openings: [] })),
    listPatientPayments(patientId).catch(() => []),
  ]);
  if (!patient) return { success: false, textSummary: "لم يُعثر على ملف المريض." };

  const dues = duesMap.get(patientId) ?? [];
  const paidByCurrency = new Map<Currency, number>();
  for (const p of payments) {
    const c = (p.currency || "YER") as Currency;
    paidByCurrency.set(c, (paidByCurrency.get(c) ?? 0) + Number(p.amountMinor || 0));
  }

  const paidStr =
    paidByCurrency.size > 0
      ? [...paidByCurrency.entries()].map(([c, m]) => formatMoney(m, c)).join(" | ")
      : "0";
  const dueStr = formatDuesByCurrency(dues);

  const cards: KpiCard[] = [
    { title: "إجمالي المدفوع (حسب العملة)", value: paidStr, tone: "good" },
    { title: "المتبقي على المريض (حسب العملة)", value: dueStr, tone: dues.some((d) => d.dueMinor > 0) ? "warn" : "good" },
    { title: "عدد السندات", value: String(payments.length), tone: "info" },
  ];

  const rows: (string | number | null)[][] = [
    ...ledger.invoices.slice(0, 6).map((inv) => [
      String(inv.createdAt || "").slice(0, 10),
      "فاتورة",
      inv.invoiceNumber || `#${inv.id}`,
      formatMoney(inv.totalMinor || 0, (inv.baseCurrency || "YER") as Currency),
    ]),
    ...ledger.payments.slice(0, 6).map((pay) => [
      String(pay.createdAt || "").slice(0, 10),
      "سند قبض",
      pay.receiptNumber || `#${pay.id}`,
      formatMoney(pay.amountMinor || 0, (pay.currency || "YER") as Currency),
    ]),
  ];

  return {
    success: true,
    patientIdAccessed: patient.id,
    textSummary: `كشف حساب **${patient.fullName}** (ملف \`${patient.patientNumber}\`):\n• **إجمالي المدفوع:** ${paidStr}\n• **المتبقي حسب العملة:** ${dueStr}\n• **عدد الفواتير:** ${ledger.invoices.length} | **عدد السندات:** ${ledger.payments.length}`,
    cards,
    table: rows.length > 0 ? { headers: ["التاريخ", "النوع", "الرقم", "المبلغ"], rows } : null,
    actions: [
      { label: "طباعة كشف الحساب", href: `/print/statement/${patient.id}`, actionType: "print" },
      { label: "فتح شاشة التحصيل", href: `/finance?patientId=${patient.id}`, actionType: "navigate" },
      { label: "ملف المريض", href: `/patients/${patient.id}`, actionType: "navigate" },
    ],
    data: { patientId: patient.id, dues, paymentsCount: payments.length },
  };
}

export async function getPatientDocumentsListTool(
  params: { patientId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const patientId = Number(params.patientId || context.conversationPatientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return { success: false, textSummary: "يرجى تحديد المريض لعرض صوره وأشعته." };
  }

  const [patient, docs] = await Promise.all([
    getPatient(patientId),
    listPatientDocuments(patientId, false).catch(() => []),
  ]);
  if (!patient) return { success: false, textSummary: "لم يُعثر على ملف المريض." };

  const rows = docs.slice(0, 15).map((d) => [
    d.title || `#${d.id}`,
    d.kind || "مستند",
    d.takenOn || "—",
  ]);

  return {
    success: true,
    patientIdAccessed: patient.id,
    textSummary: docs.length > 0
      ? `تم العثور على **${docs.length}** صور/أشعة ومستندات للمريض **${patient.fullName}** ضمن صلاحيتك.`
      : `لا توجد صور أو أشعة مرفوعة حالياً في ملف **${patient.fullName}**.`,
    cards: [{ title: "إجمالي الصور والأشعة", value: String(docs.length), tone: "info" }],
    table: rows.length > 0 ? { headers: ["العنوان", "التصنيف", "التاريخ"], rows } : null,
    actions: [{ label: "فتح تبويب الصور والأشعة", href: `/patients/${patient.id}?tab=documents`, actionType: "navigate" }],
    data: { patientId: patient.id, count: docs.length },
  };
}

export async function getLapsedPatientsTool(
  params: { months?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const months = Math.min(36, Math.max(1, Number(params.months) || 6));
  const weeks = Math.round(months * 4.33);
  const lapsed = await listLapsedPatients(weeks).catch(() => []);

  const rows = lapsed.slice(0, 20).map((p) => [
    p.patientName,
    p.patientPhone || "—",
    p.referenceDate || "—",
    p.note || "—",
  ]);

  return {
    success: true,
    textSummary: lapsed.length > 0
      ? `يوجد **${lapsed.length}** مريضًا لم يراجعوا المركز منذ **${months} أشهر** فأكثر.`
      : `لا يوجد مرضى منقطعون عن المراجعة منذ ${months} أشهر.`,
    cards: [
      { title: `منقطعون (+${months} أشهر)`, value: String(lapsed.length), tone: lapsed.length > 0 ? "warn" : "good" },
    ],
    table: rows.length > 0 ? { headers: ["المريض", "الهاتف", "آخر نشاط", "ملاحظة"], rows } : null,
    actions: [{ label: "فتح شاشة الاستدعاء والمتابعة", href: "/recall", actionType: "navigate" }],
    data: { months, count: lapsed.length },
  };
}

// ─── 2. الاستقبال والانتظار والخروج ──────────────────────────────────────────────

export async function getWaitingQueueTool(
  _params: { focus?: "all" | "next" | "late" | "not_seated" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const [visits, appointments] = await Promise.all([
    listTodayVisits().catch(() => []),
    listAppointmentsByDate(todayISO).catch(() => []),
  ]);

  const scopeId = doctorScopeId(context);
  const scopedVisits = scopeId ? visits.filter((v) => v.doctorId === scopeId) : visits;
  const waiting = scopedVisits.filter((v) => v.status === "waiting" || v.status === "called");
  const inChair = scopedVisits.filter((v) => v.status === "in_chair");
  const done = scopedVisits.filter((v) => v.status === "done");
  const nowHHMM = new Date().toTimeString().slice(0, 5);
  const lateAppts = appointments.filter(
    (a) => a.status === "booked" && a.scheduledTime < nowHHMM && (!scopeId || a.doctorId === scopeId),
  );

  const nextPatient = waiting[0] ?? null;
  const rows = waiting.slice(0, 15).map((v, idx) => [
    String(idx + 1),
    v.patientName,
    v.status === "called" ? "تم النداء" : "بالانتظار",
    v.chair ? `كرسي ${v.chair}` : "غير معيّن",
  ]);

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
    table: rows.length > 0 ? { headers: ["#", "المريض", "الحالة", "الكرسي"], rows } : null,
    actions: [
      { label: "فتح شاشة الانتظار", href: "/", actionType: "navigate" },
      { label: "شاشة العرض التلفزيونية", href: "/display", actionType: "navigate" },
    ],
    data: { waitingCount: waiting.length, nextVisitId: nextPatient?.id ?? null, lateCount: lateAppts.length },
  };
}

export async function callNextWaitingPatientTool(
  params: { visitId?: number; chair?: number; patientId?: number; doctorName?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const visits = await listTodayVisits().catch(() => []);
  const waiting = visits.filter((v) => v.status === "waiting");
  const target = params.visitId
    ? visits.find((v) => v.id === Number(params.visitId))
    : params.patientId
      ? waiting.find((v) => v.patientId === Number(params.patientId)) ?? visits.find((v) => v.patientId === Number(params.patientId))
      : waiting[0];

  if (!target) {
    return { success: false, textSummary: "لا يوجد مريض في قائمة الانتظار حالياً لاستدعائه." };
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
  const visits = await listTodayVisits().catch(() => []);
  const targetVisit = params.visitId
    ? visits.find((v) => v.id === Number(params.visitId))
    : params.patientId
      ? visits.find((v) => v.patientId === Number(params.patientId))
      : visits.find((v) => v.status === "in_chair" || v.status === "done");

  if (!targetVisit) {
    return {
      success: false,
      textSummary: "لم أجد زيارة نشطة اليوم لهذا المريض لتجهيز إجراءات الخروج.",
      actions: [{ label: "فتح لوحة اليوم", href: "/", actionType: "navigate" }],
    };
  }

  const walkout = await visitWalkout(targetVisit.id).catch(() => null);
  return {
    success: true,
    patientIdAccessed: targetVisit.patientId ?? undefined,
    textSummary: `✅ تم تجهيز ملخص إجراءات خروج المريض **${targetVisit.patientName}** (زيارة #${targetVisit.id}).\n• الحالة: ${targetVisit.status}\n• يمكنك مراجعة الفاتورة والموعد القادم وطباعة ورقة الخروج من الرابط أدناه.`,
    actions: [
      { label: "طباعة ملخص الخروج", href: `/print/walkout/${targetVisit.id}`, actionType: "print" },
      { label: "فتح شاشة الزيارة", href: `/visits/${targetVisit.id}`, actionType: "navigate" },
      ...(targetVisit.patientId ? [{ label: "شاشة التحصيل", href: `/finance?patientId=${targetVisit.patientId}`, actionType: "navigate" as const }] : []),
    ],
    data: { visitId: targetVisit.id, hasWalkout: Boolean(walkout) },
  };
}

// ─── 3. المواعيد: الأوقات المتاحة، التعارضات، إعادة الجدولة، الغياب، التذكيرات ────

const CANDIDATE_SLOTS = ["09:00", "09:30", "10:00", "10:30", "11:00", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30", "19:00"];

export async function findAvailableSlotsTool(
  params: { date?: string; doctorName?: string; checkConflicts?: boolean; daysAhead?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const startDate = params.date || todayISO;
  const days = Math.min(7, Math.max(1, Number(params.daysAhead) || 3));

  const parties = await listParties("doctor").catch(() => []);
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

    const freeTimes = CANDIDATE_SLOTS.filter((t) => !occupiedForDoctor.has(t)).slice(0, 4);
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
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const newDate = params.date || addDays(todayISO, 7);
  const newTime = params.time || "16:00";

  let appointmentId = Number(params.appointmentId);
  if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
    const pid = Number(params.patientId || context.conversationPatientId);
    if (Number.isInteger(pid) && pid > 0) {
      for (let i = 0; i < 14; i++) {
        const day = addDays(todayISO, i);
        const list = await listAppointmentsByDate(day).catch(() => []);
        const match = list.find((a) => a.patientId === pid && a.status === "booked");
        if (match) {
          appointmentId = match.id;
          break;
        }
      }
    }
  }

  if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
    return { success: false, textSummary: "لم أجد موعدًا محجوزًا قابلًا للتعديل لهذا المريض. حدّد رقم الموعد أو المريض." };
  }

  const res = await rescheduleAppointment(
    { appointmentId, date: newDate, time: newTime, reason: "تعديل الموعد عبر المساعد الذكي بعد التأكيد" },
    { username: context.username || "assistant", role: effectiveRole(context), doctorPartyId: context.doctorPartyId ?? null, channel: "ai" },
  );

  if (!res.ok) {
    return {
      success: false,
      textSummary: `تعذّر تغيير الموعد: ${res.message || "تعارض أو قيد سعة في الجدول."}`,
      warnings: [res.message || "فشل التحقق من سعة المواعيد"],
    };
  }

  return {
    success: true,
    patientIdAccessed: res.appointment.patientId ?? undefined,
    textSummary: `✅ تم تعديل موعد **${res.appointment.patientName}** بنجاح إلى **${newDate}** الساعة **${newTime}**.`,
    actions: [{ label: "عرض الموعد في الجدول", href: `/appointments?date=${newDate}`, actionType: "navigate" }],
    data: { appointmentId: res.appointment.id, scheduledDate: newDate, scheduledTime: newTime },
  };
}

export async function getMissedAppointmentsTool(
  _params: Record<string, unknown>,
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const missed = await listMissedAppointments().catch(() => []);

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
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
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

// ─── 4. التقويم والتحليلات (قراءة وتقارير بدون تعديل محرر السيفالو) ───────────────

export async function getPatientOrthoStatusTool(
  params: { patientId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const patientId = Number(params.patientId || context.conversationPatientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return { success: false, textSummary: "يرجى تحديد المريض لعرض حالة التقويم والشدّات." };
  }

  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const [patient, cases, duesMap] = await Promise.all([
    getPatient(patientId),
    listPatientOrthoCases(patientId, todayISO).catch(() => []),
    canSeePatientMoney(context) ? patientDuesByCurrency([patientId]).catch(() => new Map()) : Promise.resolve(new Map()),
  ]);
  if (!patient) return { success: false, textSummary: "لم يُعثر على ملف المريض." };

  const activeCase = cases.find((c) => c.status === "active") ?? cases[0] ?? null;
  if (!activeCase) {
    return {
      success: true,
      patientIdAccessed: patient.id,
      textSummary: `لا توجد حالة تقويم مسجّلة حالياً في ملف **${patient.fullName}** (\`${patient.patientNumber}\`).`,
      actions: [{ label: "فتح تبويب التقويم", href: `/patients/${patient.id}?tab=treatment&sub=ortho`, actionType: "navigate" }],
    };
  }

  const adjustments = activeCase.adjustments ?? [];
  const lastAdj = adjustments[0] ?? null;
  const dues = duesMap.get(patientId) ?? [];
  const balanceLine = canSeePatientMoney(context)
    ? `• **المتبقي على المريض (حسب العملة):** ${formatDuesByCurrency(dues)}`
    : "• **الرصيد المالي:** مخفي وفق صلاحيات حسابك.";

  const lines = [
    `🦷 **ملخص تقويم الأسنان — ${patient.fullName} (\`${patient.patientNumber}\`):**`,
    `• **المرحلة الحالية:** ${activeCase.phase} | **الحالة:** ${activeCase.status}`,
    `• **عدد جلسات الشدّ المسجّلة:** ${adjustments.length}`,
    `• **آخر شدة تقويم:** ${lastAdj ? `${lastAdj.doneOn} (${lastAdj.done || lastAdj.note || "شدة متابعة"})` : "لم تُسجّل شدة بعد"}`,
    `• **الأسلاك الحالية:** علوي: ${activeCase.upperWire || "—"} | سفلي: ${activeCase.lowerWire || "—"}`,
    balanceLine,
  ];

  return {
    success: true,
    patientIdAccessed: patient.id,
    textSummary: lines.join("\n"),
    cards: [
      { title: "آخر شدة تقويم", value: lastAdj ? lastAdj.doneOn : "لا توجد", tone: "info" },
      { title: "عدد الجلسات", value: String(adjustments.length), tone: "calm" },
      ...(canSeePatientMoney(context) ? [{ title: "المتبقي", value: formatDuesByCurrency(dues), tone: "warn" as const }] : []),
    ],
    actions: [
      { label: "فتح شدّات المريض", href: `/patients/${patient.id}?tab=treatment&sub=ortho`, actionType: "navigate" },
      { label: "ملف المريض", href: `/patients/${patient.id}`, actionType: "navigate" },
    ],
    data: {
      patientId: patient.id,
      caseId: activeCase.id,
      sessionsCount: adjustments.length,
      lastTighteningDate: lastAdj?.doneOn ?? null,
    },
  };
}

export async function getOrthoAnalysisReportTool(
  params: { patientId?: number; analysisType?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const normType = normalizeArabic(params.analysisType || "");
  const matchedKeys = Object.keys(ORTHO_ANALYSIS_REFERENCES).filter((k) => {
    const ref = ORTHO_ANALYSIS_REFERENCES[k];
    return (
      normType.includes(k.replace("_", " ")) ||
      normType.includes(k) ||
      normType.includes(normalizeArabic(ref.name)) ||
      normType.includes(normalizeArabic(ref.arName))
    );
  });

  const patientId = Number(params.patientId || context.conversationPatientId);
  const actions: ActionButton[] = [];
  const lines: string[] = [];

  if (matchedKeys.length > 0) {
    for (const k of matchedKeys) {
      const ref = ORTHO_ANALYSIS_REFERENCES[k];
      lines.push(`📐 **${ref.arName}** (${ref.domain === "ceph" ? "سيفالومتري" : "قوالب ونماذج سنية"}):`);
      lines.push(`• ${ref.summary}`);
      lines.push(`• القياسات الأساسية: ${ref.keyMetrics.join("، ")}`);
    }
  }

  if (context.isDbConnected && Number.isInteger(patientId) && patientId > 0) {
    const [patient, cephList, workspace] = await Promise.all([
      getPatient(patientId).catch(() => null),
      listPatientCephAnalyses(patientId).catch(() => []),
      loadOrthoWorkspaceRecord(patientId).catch(() => null),
    ]);
    if (patient) {
      lines.unshift(`📊 **تحليلات التقويم المحفوظة للمريض ${patient.fullName} (\`${patient.patientNumber}\`):**`);
      lines.push(`• **دراسات السيفالومتري المحفوظة:** ${cephList.length}`);
      if (cephList[0]) {
        lines.push(`• **أحدث دراسة سيفالو:** مرحلة ${cephList[0].phase} (#${cephList[0].id}) (${cephList[0].xrayDate || "بدون تاريخ"}) — الحالة: ${cephList[0].status}`);
      }
      lines.push(`• **بيانات استوديو التقويم/القوالب وعرض الحالة:** ${workspace ? "متوفرة ومحفوظة بالملف" : "لم تُنشأ مسودة استوديو بعد"}`);
      actions.push(
        { label: "فتح وحدة التقويم والسيفالو", href: `/patients/${patient.id}?tab=treatment&sub=ortho`, actionType: "navigate" },
      );
      if (cephList[0]) {
        actions.push({ label: "عرض أرشيف السيفالو للطباعة", href: `/print/ceph/${cephList[0].id}`, actionType: "print" });
      }
    }
  } else if (lines.length === 0) {
    lines.push("📐 **تحليلات التقويم المدعومة في وحدة التقويم (من القياسات المحفوظة فقط):**");
    for (const ref of Object.values(ORTHO_ANALYSIS_REFERENCES)) {
      lines.push(`• **${ref.arName}:** ${ref.keyMetrics.join("، ")}`);
    }
    lines.push("\nحدّد المريض (مثل: «اعرض تحليل Steiner للمريض 7005») لاستعراض قياساته المحفوظة وتجهيز عرض الحالة Case Presentation.");
  }

  if (actions.length === 0) {
    actions.push({ label: "فتح وحدة التقويم", href: "/ortho", actionType: "navigate" });
  }

  return {
    success: true,
    patientIdAccessed: Number.isInteger(patientId) && patientId > 0 ? patientId : undefined,
    textSummary: lines.join("\n"),
    actions,
    warnings: ["يُعرض هذا التقرير من القياسات المحفوظة فقط ولا يُعدّل محرر السيفالو أو النقاط المعتمدة."],
  };
}

// ─── 5. المالية والمحاسبة (محرك الحسابات الحقيقي — لا أرقام مخترعة ولا خلط عملات) ──

export async function getFinanceOverviewTool(
  params: { period?: string; comparePrevious?: boolean },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const preset = (params.period as "today" | "this_month" | "prev_month" | "this_week" | "this_year") || "this_month";
  const range = resolvePeriod(preset, null, null, todayISO);
  const [summary, expenses] = await Promise.all([
    financeSummary(range.from, range.to),
    listExpensesBetween(range.from, range.to).catch(() => []),
  ]);

  const byCur = summary.income.byCurrency;
  const yer = formatMoney(byCur.YER || 0, "YER");
  const sar = formatMoney(byCur.SAR || 0, "SAR");
  const usd = formatMoney(byCur.USD || 0, "USD");
  const baseTotal = formatMoney(summary.income.baseTotalMinor, "YER");
  const expTotal = formatMoney(summary.expenses.baseTotalMinor, "YER");
  const netTotal = formatMoney(summary.netMinor, "YER");

  const lines = [
    `💰 **الملخص المالي المعتمد (${range.from} → ${range.to}):**`,
    `• **المتحصلات حسب العملة (دون خلط):**`,
    `  - يمني (YER): **${yer}**`,
    `  - سعودي (SAR): **${sar}**`,
    `  - دولار (USD): **${usd}**`,
    `• **المكافئ بالعملة الأساس (حسب سعر الصرف المعتمد):** ${baseTotal} (${summary.income.count} سند)`,
    `• **المصروفات المعتمدة:** ${expTotal} (${expenses.length} سند مصروف)`,
    `• **صافي الدخل حسب التقارير المعتمدة:** **${netTotal}**`,
  ];

  if (params.comparePrevious) {
    const prevRange = resolvePeriod("prev_month", null, null, todayISO);
    const prev = await financeSummary(prevRange.from, prevRange.to).catch(() => null);
    if (prev) {
      const diff = summary.income.baseTotalMinor - prev.income.baseTotalMinor;
      const pct = prev.income.baseTotalMinor > 0 ? ((diff / prev.income.baseTotalMinor) * 100).toFixed(1) : "—";
      lines.push(
        `\n📈 **المقارنة بالشهر الماضي (${prevRange.from} → ${prevRange.to}):**`,
        `• الشهر الماضي: ${formatMoney(prev.income.baseTotalMinor, "YER")} | التغير: ${diff >= 0 ? "+" : ""}${pct}%`,
      );
    }
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "ريال يمني (YER)", value: yer, tone: "good" },
      { title: "ريال سعودي (SAR)", value: sar, tone: "info" },
      { title: "دولار (USD)", value: usd, tone: "calm" },
      { title: "صافي الدخل المعتمد", value: netTotal, tone: summary.netMinor >= 0 ? "good" : "warn" },
    ],
    actions: [
      { label: "التقارير المالية الرسمية", href: "/finance/reports", actionType: "navigate" },
      { label: "طباعة التقرير / PDF", href: "/print/report", actionType: "print" },
    ],
    data: { range, income: summary.income, expenses: summary.expenses, netMinor: summary.netMinor },
  };
}

export async function getCashDrawerStatusTool(
  _params: Record<string, unknown>,
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const shift = await getOpenShift().catch(() => null);
  if (!shift) {
    return {
      success: true,
      textSummary: "لا توجد وردية صندوق مفتوحة حالياً.",
      actions: [{ label: "فتح شاشة الصندوق والورديات", href: "/finance", actionType: "navigate" }],
    };
  }
  const breakdown = await shiftDrawerBreakdown(shift);
  const rows = (["YER", "SAR", "USD"] as Currency[]).map((c) => [
    c,
    formatMoney(breakdown.opening[c] || 0, c),
    formatMoney(breakdown.cashIn[c] || 0, c),
    formatMoney(breakdown.spent[c] || 0, c),
    formatMoney(breakdown.expected[c] || 0, c),
  ]);

  return {
    success: true,
    textSummary: `🏦 **حركة الصندوق والوردية المفتوحة (#${shift.id} — افتتحها ${shift.openedBy}):**\nالأرصدة مفصولة بكل عملة دون خلط وفق دفتر الصندوق الحقيقي.`,
    table: { headers: ["العملة", "افتتاحي", "قبض نقدي", "صرف نقدي", "المتوقع بالدرج"], rows },
    actions: [
      { label: "فتح شاشة الصندوق", href: "/finance", actionType: "navigate" },
      { label: "المطابقة والتسوية", href: "/finance/reconciliation", actionType: "navigate" },
    ],
    data: { shiftId: shift.id, breakdown },
  };
}

export async function getTopDebtorsTool(
  params: { limit?: number; currency?: Currency },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 10));
  const debts = await patientDebtReport().catch(() => []);
  const filtered = params.currency ? debts.filter((d) => d.currency === params.currency) : debts;
  const top = [...filtered].sort((a, b) => b.dueMinor - a.dueMinor).slice(0, limit);

  const rows = top.map((d, idx) => [
    String(idx + 1),
    d.patientName,
    d.currency,
    formatMoney(d.dueMinor, d.currency),
    d.phone || "—",
  ]);

  return {
    success: true,
    textSummary: top.length > 0
      ? `📋 **أعلى ${top.length} مديونيات مسجّلة (مفصولة حسب العملة دون خلط):**`
      : "لا توجد مديونيات مستحقة مسجّلة حالياً.",
    cards: [{ title: "إجمالي سجلات المديونية", value: String(filtered.length), tone: filtered.length > 0 ? "warn" : "good" }],
    table: rows.length > 0 ? { headers: ["#", "المريض", "العملة", "المتبقي", "الهاتف"], rows } : null,
    actions: [{ label: "فتح شاشة المديونيات وأعمار الديون", href: "/finance/debts", actionType: "navigate" }],
    data: { count: top.length },
  };
}

export async function reviewSimilarFinancialOpsTool(
  params: { date?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const date = params.date || todayISO;
  const payments = await listPaymentsByDate(date).catch(() => []);

  const groups = new Map<string, typeof payments>();
  for (const p of payments) {
    const key = `${p.patientId}:${p.currency}:${p.amountMinor}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const duplicates = [...groups.values()].filter((g) => g.length > 1);
  const rows = duplicates.flatMap((g) =>
    g.map((p) => [
      `#${p.id}`,
      p.patientName || `مريض #${p.patientId}`,
      formatMoney(p.amountMinor, (p.currency || "YER") as Currency),
      p.method || "نقد",
      String(p.createdAt || "").slice(11, 16),
    ]),
  );

  return {
    success: true,
    textSummary: duplicates.length > 0
      ? `⚠️ تم رصد **${duplicates.length}** مجموعات من العمليات المالية المتشابهة بتاريخ **${date}** (نفس المريض والمبلغ والعملة) — يُوصى بمراجعتها في شاشة التسوية.`
      : `✅ لم تُرصد عمليات قبض متشابهة أو متكررة بتاريخ **${date}** (إجمالي السندات المفحوصة: ${payments.length}).`,
    table: rows.length > 0 ? { headers: ["السند", "المريض", "المبلغ", "الطريقة", "الوقت"], rows } : null,
    actions: [{ label: "فتح شاشة التسوية المالية", href: "/finance/reconciliation", actionType: "navigate" }],
    data: { date, checked: payments.length, similarGroups: duplicates.length },
  };
}

export async function prepareInvoiceDraftTool(
  params: { patientId?: number; serviceQuery?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const patientId = Number(params.patientId || context.conversationPatientId);
  const [patient, services] = await Promise.all([
    Number.isInteger(patientId) && patientId > 0 ? getPatient(patientId) : Promise.resolve(null),
    listServices().catch(() => []),
  ]);

  const activeServices = services.filter((s) => s.isActive);
  const q = normalizeArabic(params.serviceQuery || "");
  const matched = q
    ? activeServices.filter((s) => normalizeArabic(s.name).includes(q)).slice(0, 6)
    : activeServices.slice(0, 6);

  const rows = matched.map((s) => [
    s.name,
    s.category || "عام",
    formatMoney(s.priceMinor || 0, "YER"),
  ]);

  return {
    success: true,
    patientIdAccessed: patient?.id,
    textSummary: `🧾 **مسودة فاتورة جاهزة للمراجعة (المستوى الثاني — بدون حفظ نهائي):**\n• **المريض:** ${patient ? `${patient.fullName} (\`${patient.patientNumber}\`)` : "اختر المريض في شاشة الفوترة"}\n• تم تجهيز قائمة الخدمات المسجلة وأسعارها المعتمدة للاعتماد من شاشة الفواتير الرسمية.`,
    table: rows.length > 0 ? { headers: ["الخدمة", "التصنيف", "السعر المعتمد"], rows } : null,
    actions: [
      { label: patient ? `فتح الفواتير في ملف ${patient.fullName}` : "فتح شاشة التحصيل والفواتير", href: patient ? `/patients/${patient.id}?tab=finance` : "/finance", actionType: "navigate" },
    ],
  };
}

export async function preparePaymentCollectionTool(
  params: { patientId?: number; amount?: number; currency?: Currency },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const patientId = Number(params.patientId || context.conversationPatientId);
  let patientLabel = "اختر المريض في شاشة التحصيل";
  let duesSummary = "";

  if (context.isDbConnected && Number.isInteger(patientId) && patientId > 0) {
    const [pt, duesMap] = await Promise.all([
      getPatient(patientId).catch(() => null),
      canSeePatientMoney(context) ? patientDuesByCurrency([patientId]).catch(() => new Map()) : Promise.resolve(new Map()),
    ]);
    if (pt) {
      patientLabel = `${pt.fullName} (\`${pt.patientNumber}\`)`;
      const dues = duesMap.get(patientId) ?? [];
      if (dues.length > 0) duesSummary = `\n• **الرصيد المستحق المسجّل:** ${formatDuesByCurrency(dues)}`;
    }
  }

  const href = Number.isInteger(patientId) && patientId > 0 ? `/finance?patientId=${patientId}` : "/finance";

  return {
    success: true,
    patientIdAccessed: Number.isInteger(patientId) && patientId > 0 ? patientId : undefined,
    textSummary:
      `💳 **توجيه آمن إلى شاشة التحصيل المعتمدة (سندات القبض عبر المساعد موقوفة حفاظاً على الصندوق):**\n` +
      `• **المريض:** ${patientLabel}${duesSummary}` +
      `${params.amount ? `\n• **المبلغ المطلوب تحصيله (مسودة):** ${params.amount} ${params.currency || "YER"}` : ""}` +
      `\n• لم يُسجّل أي سند تلقائيًا؛ افتح شاشة التحصيل المعتمدة لمراجعة السندات المشابهة وتأكيد القبض بمفتاح الإعادة.`,
    warnings: ["حماية الصندوق: تسجيل سندات القبض يتم حصراً من شاشة التحصيل المعتمدة /finance."],
    actions: [
      { label: "فتح شاشة التحصيل المعتمدة", href, actionType: "navigate" },
      ...(Number.isInteger(patientId) && patientId > 0 ? [{ label: "كشف حساب المريض", href: `/print/statement/${patientId}`, actionType: "print" as const }] : []),
    ],
  };
}

// ─── 6. المعامل ─────────────────────────────────────────────────────────────────

export async function getLabFollowupStatusTool(
  params: { focus?: "all" | "delayed" | "received_not_installed" | "balance" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const scopeId = doctorScopeId(context);
  const orders = await listLabOrders(scopeId ? { scopeDoctorPartyId: scopeId } : undefined).catch(() => []);

  const delayed = orders.filter((o) => o.dueDate && o.dueDate < todayISO && o.status !== "delivered" && o.status !== "cancelled");
  const receivedNotInstalled = orders.filter((o) => o.status === "delivered");
  const inProgress = orders.filter((o) => o.status === "sent" || o.status === "in_progress" || o.status === "remake");

  const lines = [
    `🔬 **تقرير معامل الأسنان والتركيبات:**`,
    `• **إجمالي الحالات النشطة بالمعمل:** ${inProgress.length}`,
    `• **حالات تجاوزت موعد التسليم (متأخرة):** ${delayed.length}`,
    `• **تركيبات مستلمة/مُسلّمة بالعيادة (للمراجعة والتواصل):** ${receivedNotInstalled.length}`,
  ];

  if (context.canViewClinicFinance || effectiveRole(context) === "admin") {
    const balances = (await partyBalances().catch(() => [])).filter((b) => b.kind === "lab");
    if (balances.length > 0) {
      const labBalSummary = balances
        .slice(0, 5)
        .map((b) => `${b.partyName}: ${formatMoney(b.dueMinor || 0, "YER")}`)
        .join(" | ");
      lines.push(`• **أرصدة المعامل المسجّلة:** ${labBalSummary}`);
    }
  }

  const targetList =
    params.focus === "delayed"
      ? delayed
      : params.focus === "received_not_installed"
        ? receivedNotInstalled
        : [...delayed, ...inProgress, ...receivedNotInstalled];

  const rows = targetList.slice(0, 15).map((o) => [
    o.patientName || `#${o.patientId}`,
    o.labName || "—",
    o.workType || "—",
    o.dueDate || "—",
    o.status,
  ]);

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "قيد التصنيع", value: String(inProgress.length), tone: "info" },
      { title: "تجاوزت موعد التسليم", value: String(delayed.length), tone: delayed.length > 0 ? "bad" : "good" },
      { title: "مستلمة بالعيادة", value: String(receivedNotInstalled.length), tone: receivedNotInstalled.length > 0 ? "warn" : "calm" },
    ],
    table: rows.length > 0 ? { headers: ["المريض", "المعمل", "العمل", "موعد التسليم", "الحالة"], rows } : null,
    actions: [
      { label: "لوحة معمل الأسنان", href: "/lab", actionType: "navigate" },
      ...(effectiveRole(context) === "admin" ? [{ label: "حسابات وتسوية المعامل", href: "/finance/lab-accounting", actionType: "navigate" as const }] : []),
    ],
    data: { inProgress: inProgress.length, delayed: delayed.length, receivedNotInstalled: receivedNotInstalled.length },
  };
}

// ─── 7. المخزون ─────────────────────────────────────────────────────────────────

export async function getInventoryAnalyticsTool(
  params: { itemQuery?: string; focus?: "low" | "expiring" | "movements" | "purchase_draft" | "all" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const [items, alerts] = await Promise.all([
    listInventoryItems().catch(() => []),
    inventoryAlerts(todayISO).catch(() => ({ lowItems: [], expired: [], soon: [] })),
  ]);

  const active = items.filter((i) => i.isActive);
  const q = normalizeArabic(params.itemQuery || "");
  const matchedItems = q
    ? active.filter((i) => normalizeArabic(i.name).includes(q) || normalizeArabic(i.category || "").includes(q))
    : [];

  const lines = [
    `📦 **تحليل المخزون والمستلزمات الطبية (${active.length} صنف نشط):**`,
    `• **المواد الناقصة (عند/تحت حد الطلب):** ${alerts.lowItems.length}`,
    `• **دفعات قربت تنتهي صلاحيتها:** ${alerts.soon.length} | **منتهية:** ${alerts.expired.length}`,
  ];

  if (matchedItems.length > 0) {
    lines.push(
      `• **نتيجة البحث عن «${params.itemQuery}»:**`,
      ...matchedItems.slice(0, 5).map((i) => `  - ${i.name}: الرصيد الحالي **${i.balance}** ${i.unit} (حد الطلب: ${i.minLevel})`),
    );
  }

  let movementRows: (string | number | null)[][] = [];
  if (params.focus === "movements" && active[0]) {
    const movs = await listInventoryMovements(matchedItems[0]?.id ?? active[0].id, 10).catch(() => []);
    movementRows = movs.map((m) => [String(m.createdAt || "").slice(0, 10), m.kind, String(m.qty), m.reason || "—"]);
  }

  const rows =
    movementRows.length > 0
      ? movementRows
      : (matchedItems.length > 0 ? matchedItems : alerts.lowItems.length > 0 ? alerts.lowItems : active)
          .slice(0, 15)
          .map((item) => [
            item.name,
            String(item.balance),
            String(item.minLevel),
            item.balance <= item.minLevel ? "تحتاج شراء" : "متوفر",
          ]);

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "مواد ناقصة", value: String(alerts.lowItems.length), tone: alerts.lowItems.length > 0 ? "bad" : "good" },
      { title: "قربت تنتهي", value: String(alerts.soon.length), tone: alerts.soon.length > 0 ? "warn" : "good" },
      { title: "إجمالي الأصناف", value: String(active.length), tone: "info" },
    ],
    table: rows.length > 0
      ? {
          headers: movementRows.length > 0 ? ["التاريخ", "الحركة", "الكمية", "السبب"] : ["الصنف", "الرصيد", "حد الطلب", "الحالة"],
          rows,
        }
      : null,
    actions: [
      { label: "فتح شاشة المخزون", href: "/inventory", actionType: "navigate" },
      { label: "تجهيز طلب شراء للمواد الناقصة", href: "/inventory/procurement", actionType: "navigate" },
    ],
    data: { total: active.length, lowCount: alerts.lowItems.length, soonCount: alerts.soon.length },
  };
}

// ─── 8. الإدارة والموظفون والتدقيق (للمدير فقط) ──────────────────────────────────

export async function getHrStaffSummaryTool(
  _params: { focus?: "staff" | "attendance" | "payroll" | "all" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const [staff, attendance, hrReport] = await Promise.all([
    listStaff({ includePayTerms: false }).catch(() => []),
    listAttendanceRecords({ date: todayISO }).catch(() => []),
    import("../hr-payroll").then((m) => m.getHrReportSummary()).catch(() => null),
  ]);

  const activeStaff = staff.filter((s) => s.workStatus === "active");
  const presentIds = new Set(attendance.map((a) => a.staffId));
  const absentToday = activeStaff.filter((s) => !presentIds.has(s.id));

  const lines = [
    `👥 **ملخص الموظفين والحضور والمستحقات (${todayISO}):**`,
    `• **إجمالي الموظفين النشطين:** ${activeStaff.length} (من أصل ${staff.length})`,
    `• **المسجل حضورهم اليوم:** ${presentIds.size} | **غير مسجل حضورهم اليوم:** ${absentToday.length}`,
    hrReport ? `• **ملخص الرواتب والالتزامات:** راجع شاشة الموارد البشرية لاعتماد المسير والصرف.` : "",
  ].filter(Boolean);

  const rows = activeStaff.slice(0, 15).map((s) => [
    s.fullName,
    s.jobTitle || s.department || "—",
    presentIds.has(s.id) ? "حاضر" : "لم يسجّل حضور",
    s.workStatus,
  ]);

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "الموظفون النشطون", value: String(activeStaff.length), tone: "info" },
      { title: "حضور اليوم", value: String(presentIds.size), tone: "good" },
      { title: "غياب/لم يسجّل", value: String(absentToday.length), tone: absentToday.length > 0 ? "warn" : "good" },
    ],
    table: rows.length > 0 ? { headers: ["الموظف", "المسمى/القسم", "حضور اليوم", "الحالة"], rows } : null,
    actions: [
      { label: "فتح شاشة الموظفين والحضور والرواتب", href: "/hr", actionType: "navigate" },
      { label: "طباعة كشف الموظفين", href: "/print/hr/staff", actionType: "print" },
    ],
    data: { totalStaff: staff.length, activeStaff: activeStaff.length, absentCount: absentToday.length },
  };
}

export async function getAuditLogSummaryTool(
  params: { focus?: "audit" | "users" | "reception_permissions"; limit?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const limit = Math.min(25, Math.max(5, Number(params.limit) || 12));
  const [auditRows, users] = await Promise.all([
    listAudit({ limit }).catch(() => []),
    listUsers().catch(() => []),
  ]);

  if (params.focus === "users" || params.focus === "reception_permissions") {
    const targetUsers = params.focus === "reception_permissions"
      ? users.filter((u) => u.role === "reception")
      : users;
    const rows = targetUsers.slice(0, 20).map((u) => [
      u.displayName || u.username,
      u.username,
      u.role,
      u.isActive ? "نشط" : "معطّل",
    ]);
    return {
      success: true,
      textSummary: params.focus === "reception_permissions"
        ? `🔐 **صلاحيات حسابات الاستقبال (${targetUsers.length} حساب):**\n• الاستقبال يدير المرضى والمواعيد والانتظار وتحصيل المريض المصرّح به فقط، وممنوع خادمياً من رؤية أرباح/دخل المركز أو تعديل الملاحظات والتنبيهات السريرية أو صور الأشعة.`
        : `🔐 **المستخدمون والصلاحيات (${users.length} حساب):**`,
      table: rows.length > 0 ? { headers: ["الاسم", "اسم المستخدم", "الدور", "الحالة"], rows } : null,
      actions: [
        { label: "المستخدمون والصلاحيات", href: "/settings/users", actionType: "navigate" },
        { label: "محرر صلاحيات الموظفين", href: "/settings/staff-access", actionType: "navigate" },
      ],
    };
  }

  const rows = auditRows.slice(0, limit).map((a) => [
    String(a.createdAt || "").slice(0, 16).replace("T", " "),
    a.actor || "—",
    a.action,
    a.summary || a.entity || "—",
  ]);

  return {
    success: true,
    textSummary: `🛡️ **آخر ${rows.length} عمليات موثّقة في سجل التدقيق والرقابة:**`,
    table: rows.length > 0 ? { headers: ["الوقت", "المنفّذ", "الإجراء", "الملخص"], rows } : null,
    actions: [
      { label: "فتح سجل التدقيق الكامل", href: "/settings/audit", actionType: "navigate" },
      { label: "إعدادات المركز", href: "/settings", actionType: "navigate" },
    ],
    data: { count: rows.length },
  };
}

// ─── 9. التقارير والتحليل الإداري (تفريق صريح بين الحقائق والاستنتاجات والتوصيات) ──

export async function getExecutiveBriefingTool(
  params: { period?: "today" | "this_week" | "this_month" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || new Date().toISOString().slice(0, 10);
  const preset = params.period || "today";
  const range = resolvePeriod(preset, null, null, todayISO);

  const [newPts, allPts, visits, appts, missed, alerts, labs, fin] = await Promise.all([
    browsePatients({ offset: 0, limit: 1, filter: "new_month", sort: "recent", today: todayISO }).catch(() => ({ rows: [], total: 0 })),
    browsePatients({ offset: 0, limit: 1, filter: "all", sort: "recent", today: todayISO }).catch(() => ({ rows: [], total: 0 })),
    listTodayVisits().catch(() => []),
    listAppointmentsByDate(todayISO).catch(() => []),
    listMissedAppointments().catch(() => []),
    inventoryAlerts(todayISO).catch(() => ({ lowItems: [], expired: [], soon: [] })),
    listLabOrders().catch(() => []),
    financeSummary(range.from, range.to).catch(() => null),
  ]);

  const dailyStats = dayReport(visits, appts, new Date());
  const totalAppts = appts.length;
  const noShowCount = appts.filter((a) => a.status === "no_show").length;
  const noShowRate = totalAppts > 0 ? ((noShowCount / totalAppts) * 100).toFixed(1) : "0.0";
  const delayedLabs = labs.filter((l) => l.dueDate && l.dueDate < todayISO && l.status !== "delivered" && l.status !== "cancelled").length;

  const facts: string[] = [
    `الفترة المفحوصة: **${range.from} → ${range.to}**`,
    `زيارات اليوم: **${visits.length}** | مواعيد اليوم: **${totalAppts}** | نسبة الغياب اليوم: **${noShowRate}%** (متغيبون بلا متابعة: **${missed.length}**)`,
    fin
      ? `المتحصلات الرسمية: يمني **${formatMoney(fin.income.byCurrency.YER || 0, "YER")}** | سعودي **${formatMoney(fin.income.byCurrency.SAR || 0, "SAR")}** | دولار **${formatMoney(fin.income.byCurrency.USD || 0, "USD")}** | صافي الدخل بالأساس: **${formatMoney(fin.netMinor, "YER")}**`
      : "ملخص الإيرادات غير متاح حاليًا.",
    `نواقص المخزون: **${alerts.lowItems.length}** صنف | دفعات قربت تنتهي: **${alerts.soon.length}** | أعمال معمل متأخرة: **${delayedLabs}**`,
    `المرضى الجدد هذا الشهر: **${newPts.total}** (إجمالي مرضى المركز: ${allPts.total})`,
  ];

  const insights: string[] = [];
  if (Number(noShowRate) >= 15 || missed.length >= 5) {
    insights.push("ارتفاع مؤشر الغياب عن المواعيد يؤثر مباشرة على إشغال الكراسي والتحصيل اليومي.");
  }
  if (delayedLabs > 0) {
    insights.push(`وجود ${delayedLabs} أعمال معمل متجاوزة لموعد التسليم يرفع احتمالية تأجيل جلسات التركيب.`);
  }
  if (alerts.lowItems.length > 0) {
    insights.push(`وجود ${alerts.lowItems.length} مواد تحت حد الطلب يهدد بتعطّل الإجراءات اليومية.`);
  }
  if (insights.length === 0) {
    insights.push("المؤشرات التشغيلية الأساسية مستقرة ضمن البيانات المتاحة حاليًا.");
  }

  const recommendations: string[] = [
    missed.length > 0 ? "تفعيل رسائل التذكير قبل 24 ساعة ومتابعة قائمة المتغيبين من شاشة الاستدعاء (/recall)." : "الاستمرار في تأكيد مواعيد الغد مبكرًا.",
    delayedLabs > 0 ? "متابعة المعامل المتأخرة فورًا من لوحة المعمل (/lab) وتحديث مواعيد التسليم." : "مراجعة التركيبات المستلمة للتواصل مع المرضى.",
    alerts.lowItems.length > 0 ? "تجهيز طلب شراء للمواد الناقصة عبر شاشة المشتريات (/inventory/procurement)." : "مراجعة تواريخ صلاحية المخزون أسبوعيًا.",
  ];

  const textSummary = [
    `📊 **التقرير التنفيذي والتحليل الإداري للمركز (${preset}):**`,
    `\n### 1) الحقائق المستخرجة من بيانات البرنامج:`,
    ...facts.map((f) => `• ${f}`),
    `\n### 2) الاستنتاجات التحليلية:`,
    ...insights.map((i) => `• ${i}`),
    `\n### 3) التوصيات التشغيلية المقترحة (للمراجعة البشرية):`,
    ...recommendations.map((r) => `• ${r}`),
  ].join("\n");

  return {
    success: true,
    textSummary,
    cards: [
      { title: "مواعيد اليوم", value: String(totalAppts), tone: "info" },
      { title: "نسبة الغياب", value: `${noShowRate}%`, tone: Number(noShowRate) >= 15 ? "warn" : "good" },
      { title: "نواقص المخزون", value: String(alerts.lowItems.length), tone: alerts.lowItems.length > 0 ? "warn" : "good" },
      { title: "معامل متأخرة", value: String(delayedLabs), tone: delayedLabs > 0 ? "bad" : "good" },
    ],
    actions: [
      { label: "لوحة القيادة التنفيذية", href: "/executive", actionType: "navigate" },
      { label: "التقرير اليومي الشامل", href: "/reports/daily-clinic", actionType: "navigate" },
      { label: "طباعة التقرير / PDF", href: "/print/report", actionType: "print" },
    ],
    data: { range, dailyStats, noShowRate, delayedLabs, lowStock: alerts.lowItems.length },
  };
}

// ─── 10. التحكم بشاشات البرنامج والطباعة والتصدير ────────────────────────────────

export async function navigateAppScreenTool(
  params: { query?: string; screenId?: string; patientId?: number; previousHref?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const role = effectiveRole(context);
  const query = String(params.query || params.screenId || "");
  const norm = normalizeArabic(query);

  if (norm.includes("العوده الي الشاشه السابقه") || norm.includes("الشاشه السابقه") || norm.includes("رجعني")) {
    const backHref = params.previousHref && params.previousHref.startsWith("/") ? params.previousHref : "/";
    return {
      success: true,
      textSummary: `↩️ جاهز للعودة إلى الشاشة السابقة (\`${backHref}\`). اضغط الزر أدناه للانتقال الفوري.`,
      actions: [{ label: "العودة للشاشة السابقة", href: backHref, actionType: "navigate" }],
      data: { href: backHref, action: "back" },
    };
  }

  const patientId = Number(params.patientId || context.conversationPatientId) || null;
  const matches = retrievePermittedScreens(query, role, patientId, 3);

  if (matches.length === 0) {
    return {
      success: false,
      textSummary: "لم أجد شاشة مطابقة مسموحة لصلاحيات حسابك الحالي. يمكنك طلب شاشات مثل: المرضى، المواعيد، الانتظار، التقويم، التقارير المالية، المخزون، المعمل، أو الإعدادات.",
    };
  }

  const top = matches[0];
  const actionType: ActionButton["actionType"] = top.entry.category === "print" ? "print" : "navigate";
  const actions: ActionButton[] = matches.map((m) => ({
    label: `فتح ${m.entry.title}`,
    href: m.resolvedHref,
    actionType: m.entry.category === "print" ? "print" : "navigate",
  }));

  return {
    success: true,
    textSummary: `🧭 **${top.entry.title}**\n${top.entry.description}\n• المسار المصرح به: \`${top.resolvedHref}\``,
    actions: [{ label: `فتح ${top.entry.title}`, href: top.resolvedHref, actionType }, ...actions.slice(1)],
    data: { screenId: top.entry.id, href: top.resolvedHref },
  };
}
