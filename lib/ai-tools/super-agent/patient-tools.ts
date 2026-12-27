import {
  browsePatients,
  doctorOwnedPatientIds,
  getPatient,
  listLapsedPatients,
  listPatientDocuments,
  listPatientPayments,
  patientDuesByCurrency,
  patientLedger,
} from "../../db";
import { formatMoney, type Currency } from "../../money";
import { clinicTodayFallbackISO } from "../../agent/arabic-normalizer";
import type { AiToolContext, KpiCard, ToolExecutionResult } from "../types";
import { canSeePatientMoney, doctorScopeId, formatDuesByCurrency } from "./helpers";

// ─── 1. المرضى: أحدث مريض، كشف الحساب، المستندات والأشعة، المنقطعون ──────────────

export async function getLatestPatientTool(
  params: { limit?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة حالياً لجلب آخر المرضى المسجلين." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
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
      textSummary: "⛔ كشف الحساب والمبالغ المالية لهذا المريض محجوب عن حسابك — صلاحيتك الحالية لا تشمل عرض الدفعات والأرصدة المالية للمريض.",
      warnings: ["مقيّد بصلاحية canViewPatientPayments (محجوب)"],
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
  let lapsed = await listLapsedPatients(weeks).catch(() => []);
  const scopeId = doctorScopeId(context);
  if (scopeId && lapsed.length > 0) {
    const owned = await doctorOwnedPatientIds(scopeId, lapsed.map((p) => p.patientId)).catch(() => new Set<number>());
    lapsed = lapsed.filter((p) => owned.has(p.patientId));
  }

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
