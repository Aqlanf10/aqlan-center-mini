import {
  financeSummary,
  getOpenShift,
  getPatient,
  listExpensesBetween,
  listPaymentsByDate,
  listServices,
  listTodayVisits,
  patientDebtReport,
  patientDuesByCurrency,
  previewVisitBilling,
  shiftDrawerBreakdown,
} from "../../db";
import { resolvePeriod } from "../../reports";
import { formatMoney, type Currency } from "../../money";
import { canAccessPatient } from "../../patient-access";
import { clinicTodayFallbackISO, normalizeArabic } from "../../agent/arabic-normalizer";
import { toSessionPayload } from "../authorization";
import type { AiToolContext, ToolExecutionResult } from "../types";
import { canSeePatientMoney, formatDuesByCurrency } from "./helpers";

// ─── 5. المالية والمحاسبة (محرك الحسابات الحقيقي — لا أرقام مخترعة ولا خلط عملات) ──

export async function getFinanceOverviewTool(
  params: { period?: string; comparePrevious?: boolean },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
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
  const todayISO = context.todayISO || clinicTodayFallbackISO();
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
  if (Number.isInteger(patientId) && patientId > 0) {
    const allowed = await canAccessPatient(toSessionPayload(context), patientId).catch(() => false);
    if (!allowed) {
      return { success: false, textSummary: "🔒 ليس لديك صلاحية الوصول إلى ملف وفوترة هذا المريض." };
    }
  }

  const [patient, services, todayVisits] = await Promise.all([
    Number.isInteger(patientId) && patientId > 0 ? getPatient(patientId) : Promise.resolve(null),
    listServices().catch(() => []),
    Number.isInteger(patientId) && patientId > 0 ? listTodayVisits().catch(() => []) : Promise.resolve([]),
  ]);

  // استخراج بنود الفوترة الفعلية من زيارة المريض غير المفوترة اليوم إن وُجدت
  const patientVisit = patient ? todayVisits.find((v) => v.patientId === patient.id) : null;
  const billingPreview = patientVisit ? await previewVisitBilling(patientVisit.id).catch(() => null) : null;

  if (billingPreview && billingPreview.lines.length > 0 && !params.serviceQuery) {
    const rows = billingPreview.lines.map((l) => [
      l.serviceName,
      l.toothCode ? `سن ${l.toothCode}` : "—",
      formatMoney(l.amountMinor, l.currency),
    ]);
    const totalsText = (Object.entries(billingPreview.duesByCurrency) as Array<[Currency, number | undefined]>)
      .filter(([, amt]) => typeof amt === "number" && amt > 0)
      .map(([cur, amt]) => formatMoney(amt!, cur))
      .join(" | ");
    return {
      success: true,
      patientIdAccessed: patient?.id,
      textSummary:
        `🧾 **مسودة فاتورة فعلية من إجراءات زيارة المريض اليوم (بدون حفظ نهائي):**\n` +
        `• **المريض:** ${patient ? `${patient.fullName} (\`${patient.patientNumber}\`)` : "—"}\n` +
        `• **رقم الزيارة:** #${patientVisit!.id} | **عدد البنود:** ${billingPreview.lines.length}\n` +
        `• **الإجمالي المحتسب حسب العملة:** ${totalsText || "0"}`,
      table: { headers: ["الإجراء المنفّذ", "السن", "المبلغ"], rows },
      actions: [
        { label: `اعتماد الفاتورة في ملف ${patient!.fullName}`, href: `/patients/${patient!.id}?tab=finance`, actionType: "navigate" },
      ],
      data: { draftOnly: true, visitId: patientVisit!.id, linesCount: billingPreview.lines.length },
    };
  }

  const activeServices = services.filter((s) => s.isActive);
  const q = normalizeArabic(params.serviceQuery || "");
  const matched = q
    ? activeServices.filter((s) => normalizeArabic(s.name).includes(q)).slice(0, 8)
    : activeServices.slice(0, 8);

  const rows = matched.map((s) => [
    s.name,
    s.category || "عام",
    formatMoney(s.priceMinor || 0, "YER"),
  ]);

  return {
    success: true,
    patientIdAccessed: patient?.id,
    textSummary: `🧾 **مسودة فاتورة جاهزة للمراجعة (المستوى الثاني — بدون حفظ نهائي):**\n• **المريض:** ${patient ? `${patient.fullName} (\`${patient.patientNumber}\`)` : "اختر المريض في شاشة الفوترة"}\n• ${patientVisit ? "لا توجد إجراءات غير مفوترة في زيارة اليوم؛" : ""} تم تجهيز قائمة الخدمات المسجلة وأسعارها المعتمدة للاعتماد من شاشة الفواتير الرسمية.`,
    table: rows.length > 0 ? { headers: ["الخدمة", "التصنيف", "السعر المعتمد"], rows } : null,
    actions: [
      { label: patient ? `فتح الفواتير في ملف ${patient.fullName}` : "فتح شاشة التحصيل والفواتير", href: patient ? `/patients/${patient.id}?tab=finance` : "/finance", actionType: "navigate" },
    ],
    data: { draftOnly: true, servicesCount: matched.length },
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
