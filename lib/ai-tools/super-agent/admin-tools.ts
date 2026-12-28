import {
  browsePatients,
  financeSummary,
  inventoryAlerts,
  listAppointmentsByDate,
  listAudit,
  listLabOrders,
  listMissedAppointments,
  listTodayVisits,
  listUsers,
} from "../../db";
import { resolvePeriod } from "../../reports";
import { dayReport } from "../../report";
import { formatMoney, type Currency } from "../../money";
import { listStaff } from "../../hr";
import { listAttendanceRecords } from "../../hr-contracts-attendance";
import { findTopCatalogScreen, retrievePermittedScreens } from "../../local-llm/rag";
import { clinicTodayFallbackISO, normalizeArabic } from "../../agent/arabic-normalizer";
import type { ActionButton, AiToolContext, ToolExecutionResult } from "../types";
import { effectiveRole } from "./helpers";

// ─── 8. الإدارة والموظفون والتدقيق (للمدير فقط) ──────────────────────────────────

export async function getHrStaffSummaryTool(
  params: { focus?: "staff" | "attendance" | "payroll" | "all" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const [staff, attendance, hrReport] = await Promise.all([
    listStaff({ includePayTerms: false }).catch(() => []),
    listAttendanceRecords({ date: todayISO }).catch(() => []),
    import("../../hr-payroll").then((m) => m.getHrReportSummary()).catch(() => null),
  ]);

  const activeStaff = staff.filter((s) => s.workStatus === "active");
  const presentIds = new Set(attendance.map((a) => a.staffId));
  const absentToday = activeStaff.filter((s) => !presentIds.has(s.id));

  const lines = [
    `👥 **ملخص الموظفين والحضور والمستحقات (${todayISO}):**`,
    `• **إجمالي الموظفين النشطين:** ${activeStaff.length} (من أصل ${staff.length})`,
    `• **المسجل حضورهم اليوم:** ${presentIds.size} | **غير مسجل حضورهم اليوم:** ${absentToday.length}`,
  ];

  const payrollSummaries = hrReport?.payrollSummaryByCurrency ?? [];
  if (payrollSummaries.length > 0) {
    const payLine = payrollSummaries
      .map(
        (p) =>
          `${p.currency}: الصافي المستحق **${formatMoney(p.totalNetDue, p.currency as Currency)}** | المصروف **${formatMoney(p.totalDisbursed, p.currency as Currency)}** | المتبقي **${formatMoney(p.totalRemainingPayable, p.currency as Currency)}**`,
      )
      .join(" ؛ ");
    lines.push(`• **ملخص الرواتب والالتزامات (حسب العملة):** ${payLine}`);
  }
  if (hrReport?.attendanceExceptions) {
    const ex = hrReport.attendanceExceptions;
    lines.push(
      `• **مؤشرات الانضباط:** تأخّر (${ex.latePunchesCount}) | بصمات ناقصة (${ex.incompletePunchesCount}) | ساعات إضافية (${ex.totalOvertimeHours})`,
    );
  }
  if (hrReport?.expiringContracts?.length) {
    lines.push(`• **عقود قريبة الانتهاء:** ${hrReport.expiringContracts.length}`);
  }

  let tableHeaders = ["الموظف", "المسمى/القسم", "حضور اليوم", "الحالة"];
  let rows: (string | number | null)[][] = activeStaff.slice(0, 15).map((s) => [
    s.fullName,
    s.jobTitle || s.department || "—",
    presentIds.has(s.id) ? "حاضر" : "لم يسجّل حضور",
    s.workStatus,
  ]);
  if (params.focus === "payroll" && payrollSummaries.length > 0) {
    tableHeaders = ["العملة", "الصافي المستحق", "المصروف", "المتبقي للصرف"];
    rows = payrollSummaries.map((p) => [
      p.currency,
      formatMoney(p.totalNetDue, p.currency as Currency),
      formatMoney(p.totalDisbursed, p.currency as Currency),
      formatMoney(p.totalRemainingPayable, p.currency as Currency),
    ]);
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "الموظفون النشطون", value: String(activeStaff.length), tone: "info" },
      { title: "حضور اليوم", value: String(presentIds.size), tone: "good" },
      { title: "غياب/لم يسجّل", value: String(absentToday.length), tone: absentToday.length > 0 ? "warn" : "good" },
    ],
    table: rows.length > 0 ? { headers: tableHeaders, rows } : null,
    actions: [
      { label: "فتح شاشة الموظفين والحضور والرواتب", href: "/hr", actionType: "navigate" },
      { label: "طباعة كشف الموظفين", href: "/print/hr/staff", actionType: "print" },
    ],
    data: {
      totalStaff: staff.length,
      activeStaff: activeStaff.length,
      absentCount: absentToday.length,
      payrollCurrencies: payrollSummaries.length,
    },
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
    const rows = targetUsers.slice(0, 20).map((u) => {
      const perms = (u.permissions ?? {}) as Record<string, unknown>;
      const permFlags = Object.entries(perms)
        .filter(([, v]) => v === true)
        .map(([k]) => k)
        .slice(0, 4)
        .join("، ");
      return [
        u.displayName || u.username,
        u.username,
        u.role,
        u.isActive ? "نشط" : "معطّل",
        permFlags || (u.role === "admin" ? "كامل الصلاحيات" : "صلاحيات الدور الافتراضية"),
      ];
    });
    return {
      success: true,
      textSummary: params.focus === "reception_permissions"
        ? `🔐 **صلاحيات حسابات الاستقبال المسجّلة فعلياً (${targetUsers.length} حساب):**\n• تم قراءة الحسابات وصلاحياتها الفعلية من قاعدة البيانات (يُمنع الاستقبال خادمياً من أرباح المركز وتعديل الملاحظات والتنبيهات السريرية).`
        : `🔐 **المستخدمون والصلاحيات الفعلية (${users.length} حساب):**`,
      table: rows.length > 0 ? { headers: ["الاسم", "اسم المستخدم", "الدور", "الحالة", "الصلاحيات الفعلية"], rows } : null,
      actions: [
        { label: "المستخدمون والصلاحيات", href: "/settings/users", actionType: "navigate" },
        { label: "محرر صلاحيات الموظفين", href: "/settings/staff-access", actionType: "navigate" },
      ],
      data: { usersCount: targetUsers.length },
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
  const todayISO = context.todayISO || clinicTodayFallbackISO();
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
  const topAny = findTopCatalogScreen(query);
  if (topAny && !topAny.entry.allowedRoles.includes(role)) {
    return {
      success: false,
      textSummary: `⛔ **ليس لديك صلاحية فتح شاشة «${topAny.entry.title}» بحسابك الحالي — لم يُفتح شيء.**`,
    };
  }
  const matches = retrievePermittedScreens(query, role, patientId, 3);

  if (matches.length === 0) {
    return {
      success: false,
      textSummary: "لم أجد شاشة مطابقة مسموحة لصلاحيات حسابك الحالي — لم يُفتح شيء. يمكنك طلب شاشات مثل: المرضى، المواعيد، الانتظار، التقويم، المخزون، أو المعمل.",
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
