/**
 * أدوات الوحدات التكميلية لوكيل مركز د. عقلان (Extended Module Real-Service Tools)
 *
 * تغطي الوحدات التسع الإضافية داخل AQLAN Center Mini بربط حقيقي مباشر مع
 * الخدمات الرسمية (`lib/db.ts`، `lib/hr.ts`، `lib/waiting-list-match.ts`،
 * `lib/storage-readiness.ts`) مع التزام صارم بـ:
 * - صلاحيات المستخدم وعزل الطبيب (RBAC + BOLA).
 * - توقيت العيادة الرسمي (`CLINIC_TIME_ZONE`).
 * - فصل العملات الصارم (YER / SAR / USD) بلا جمع بين عملات مختلفة.
 * - تأكيد HMAC أحادي الاستخدام لإنشاء المهام (`create_staff_task`).
 */

import { createHash } from "node:crypto";
import {
  doctorOwnedPatientIds,
  familyIdOfPatient,
  getPatientFamilyRecord,
  getSettingsSafe,
  listAudit,
  listBookingRequests,
  listExpensesBetween,
  listParties,
  listWaitingEntries,
  myClinicalWork,
  patientDuesByCurrency,
  searchPatientFamilies,
  staffConversationList,
  unreadMessageCount,
  urgentUnreadMessageCount,
} from "../db";
import { createTask, listStaffDirectory, listTasks } from "../hr";
import {
  canAssignTasks,
  isTaskPriority,
  isTaskStatus,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  type TaskPriority,
} from "../hr-shared";
import { PERIOD_LABELS, type BookingRequestStatus } from "../booking";
import {
  PERIOD_LABEL as WAITING_PERIOD_LABEL,
  URGENCY_LABEL,
  WAITING_STATUS_LABEL,
  type WaitingUrgency,
} from "../waiting-list";
import { scopeWaitingEntries } from "../waiting-list-match";
import { familyRoleLabel } from "../patient-families";
import { probeStorageReadiness } from "../storage-readiness";
import { resolvePeriod } from "../reports";
import { CURRENCIES, formatMoney, type Currency } from "../money";
import { clinicTodayFallbackISO, normalizeArabic } from "../agent/arabic-normalizer";
import { resolvePatientForTool, toSessionPayload } from "./authorization";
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

const EXPENSE_CATEGORY_LABEL: Record<string, string> = {
  rent: "إيجار ومرافق",
  salary: "رواتب وأجور",
  salaries: "رواتب وأجور",
  materials: "مواد ومستهلكات طبية",
  supplies: "مواد ومستهلكات طبية",
  lab: "مستحقات معامل",
  commission: "عمولات أطباء",
  utilities: "كهرباء ومياه وإنترنت",
  maintenance: "صيانة أجهزة",
  marketing: "تسويق وإعلان",
  equipment: "معدات وأجهزة",
  other: "مصروفات أخرى",
};

function expenseCategoryLabel(cat: string): string {
  return EXPENSE_CATEGORY_LABEL[cat] ?? cat;
}

// ─── 1. الرسائل الداخلية ورسائل المرضى (/messages) ──────────────────────────────

export async function getInternalMessagesSummaryTool(
  params: { focus?: "all" | "urgent" | "staff" | "patients" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة صندوق الرسائل.",
      actions: [{ label: "فتح صندوق الرسائل", href: "/messages", actionType: "navigate" }],
    };
  }

  const userId = context.userId ?? 0;
  if (!userId) {
    return {
      success: false,
      textSummary: "تعذّر تحديد هوية المستخدم لقراءة صندوق الرسائل الخاص به.",
    };
  }

  const [unreadTotal, urgentPatients, convos] = await Promise.all([
    unreadMessageCount(userId).catch(() => 0),
    urgentUnreadMessageCount(userId).catch(() => 0),
    staffConversationList(userId).catch(() => ({
      staff: [],
      patients: [],
      broadcast: {
        lastMessageId: null,
        lastKind: null,
        lastBody: null,
        lastVoiceMs: null,
        lastFileName: null,
        lastAt: null,
        lastFromMe: false,
        lastDeleted: false,
        lastUrgent: false,
        lastSenderName: null,
        unread: 0,
      },
    })),
  ]);

  // عزل الطبيب: لا يرى الطبيب المقيد خيوط رسائل مرضى خارج مرضاه.
  let visiblePatientThreads = convos.patients;
  const scopeId = doctorScopeId(context);
  if (scopeId && visiblePatientThreads.length > 0) {
    const owned = await doctorOwnedPatientIds(
      scopeId,
      visiblePatientThreads.map((p) => p.patientId),
    ).catch(() => new Set<number>());
    visiblePatientThreads = visiblePatientThreads.filter((p) => owned.has(p.patientId));
  }

  const unreadStaffThreads = convos.staff.filter((s) => s.unread > 0);
  const unreadPatientThreads = visiblePatientThreads.filter((p) => p.unread > 0);
  const urgentVisibleThreads = visiblePatientThreads.filter((p) => p.urgentUnread > 0);
  const broadcastUnread = convos.broadcast.unread ?? 0;

  const focus = params.focus ?? "all";
  const rows: (string | number | null)[][] = [];

  if (focus === "all" || focus === "urgent" || focus === "patients") {
    const sourcePatients = focus === "urgent" ? urgentVisibleThreads : unreadPatientThreads;
    for (const p of sourcePatients.slice(0, 10)) {
      rows.push([
        "مريض",
        `${p.patientName} (${p.patientNumber})`,
        p.urgentUnread > 0 ? `عاجلة (${p.urgentUnread}) / غير مقروء (${p.unread})` : `غير مقروء (${p.unread})`,
        p.lastBody ? p.lastBody.slice(0, 60) : p.lastKind === "voice" ? "رسالة صوتية" : "مرفق",
      ]);
    }
  }
  if (focus === "all" || focus === "staff") {
    for (const s of unreadStaffThreads.slice(0, 10)) {
      rows.push([
        "طاقم",
        s.displayName,
        `غير مقروء (${s.unread})`,
        s.lastBody ? s.lastBody.slice(0, 60) : s.lastKind === "voice" ? "رسالة صوتية" : "مرفق",
      ]);
    }
  }

  const cards: KpiCard[] = [
    { title: "إجمالي غير المقروء", value: String(unreadTotal), tone: unreadTotal > 0 ? "warn" : "good" },
    {
      title: "رسائل مرضى عاجلة",
      value: String(scopeId ? urgentVisibleThreads.reduce((s, x) => s + x.urgentUnread, 0) : urgentPatients),
      tone: urgentVisibleThreads.length > 0 || (!scopeId && urgentPatients > 0) ? "bad" : "good",
    },
    { title: "محادثات طاقم غير مقروءة", value: String(unreadStaffThreads.length), tone: "info" },
    { title: "إشعارات عامة غير مقروءة", value: String(broadcastUnread), tone: "calm" },
  ];

  const lines: string[] = [
    `💬 **ملخص الرسائل الواردة**`,
    `• إجمالي الرسائل غير المقروءة: **${unreadTotal}** (طاقم: ${unreadStaffThreads.length} محادثة، مرضى ضمن صلاحيتك: ${unreadPatientThreads.length} محادثة، بث عام: ${broadcastUnread}).`,
  ];
  if (urgentVisibleThreads.length > 0) {
    lines.push(`• ⚠️ توجد **${urgentVisibleThreads.length}** محادثة مريض برسائل عاجلة غير مقروءة تحتاج متابعة فورية.`);
  } else if (unreadTotal === 0) {
    lines.push(`• ✅ لا توجد رسائل غير مقروءة حاليًا.`);
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards,
    table: rows.length > 0 ? { headers: ["الجهة", "الاسم", "الحالة", "آخر رسالة"], rows } : null,
    actions: [{ label: "فتح صندوق الرسائل", href: "/messages", actionType: "navigate" }],
    meta: { unreadTotal, urgentPatients, staffUnreadCount: unreadStaffThreads.length, patientUnreadCount: unreadPatientThreads.length },
  };
}

// ─── 2. مهام الموظفين والطاقم (/hr) ───────────────────────────────────────────

export async function getStaffTasksSummaryTool(
  params: {
    status?: string;
    priority?: string;
    overdueOnly?: boolean;
    scope?: "mine" | "team";
    search?: string;
  },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة قائمة المهام.",
      actions: [{ label: "فتح الموارد البشرية والمهام", href: "/hr", actionType: "navigate" }],
    };
  }

  const session = toSessionPayload(context);
  const status = isTaskStatus(params.status) ? params.status : null;
  const priority = isTaskPriority(params.priority) ? params.priority : null;
  const scope = params.scope === "mine" || params.scope === "team" ? params.scope : undefined;

  const result = await listTasks(session, {
    status,
    priority,
    overdueOnly: Boolean(params.overdueOnly),
    scope,
    search: typeof params.search === "string" ? params.search.trim() || null : null,
  });

  const openCount = result.counts.planned + result.counts.in_progress + result.counts.blocked;
  const cards: KpiCard[] = [
    { title: "مهام مفتوحة", value: String(openCount), tone: openCount > 0 ? "info" : "good" },
    { title: "مهام متأخرة", value: String(result.overdueCount), tone: result.overdueCount > 0 ? "bad" : "good" },
    { title: "جارية حاليًا", value: String(result.counts.in_progress), tone: "calm" },
    { title: "مكتملة", value: String(result.counts.completed), tone: "good" },
  ];

  const rows: (string | number | null)[][] = result.tasks.slice(0, 15).map((t) => [
    `#${t.id}`,
    t.title,
    TASK_STATUS_LABEL[t.status] ?? t.status,
    TASK_PRIORITY_LABEL[t.priority] ?? t.priority,
    t.isPrivate ? "خاصة" : (t.assigneeLabel || "غير مسندة"),
    t.dueAt ? t.dueAt.slice(0, 10) : (t.plannedFor ?? "—"),
  ]);

  const lines: string[] = [
    `📋 **ملخص مهام الطاقم (${scope === "mine" ? "مهامي فقط" : "ضمن صلاحيتك"})**`,
    `• المفتوحة: **${openCount}** (مخططة: ${result.counts.planned}، جارية: ${result.counts.in_progress}، متعطلة: ${result.counts.blocked}) | المتأخرة: **${result.overdueCount}** | المكتملة: **${result.counts.completed}**.`,
  ];
  if (result.tasks.length === 0) {
    lines.push("• لا توجد مهام مطابقة للتصفية الحالية ضمن نطاق رؤيتك.");
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards,
    table: rows.length > 0 ? { headers: ["الرقم", "المهمة", "الحالة", "الأولوية", "المكلّف", "الاستحقاق"], rows } : null,
    actions: [{ label: "فتح شاشة المهام", href: "/hr", actionType: "navigate" }],
    meta: { openCount, overdueCount: result.overdueCount, totalReturned: result.tasks.length },
  };
}

// ─── 3. إنشاء مهمة جديدة للطاقم (تتطلب تأكيد HMAC صريح) ──────────────────────

export async function createStaffTaskTool(
  params: {
    title?: string;
    description?: string;
    priority?: string;
    isPrivate?: boolean;
    plannedFor?: string;
    dueAt?: string;
    assigneeName?: string;
    assigneeStaffId?: number;
  },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const title = typeof params.title === "string" ? params.title.trim() : "";
  if (title.length < 2) {
    return {
      success: false,
      textSummary: "ما هو عنوان المهمة المطلوب إنشاؤها؟ يرجى كتابة عنوان واضح (مثال: متابعة صيانة جهاز الأشعة).",
    };
  }
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر إنشاء المهمة.",
    };
  }

  const session = toSessionPayload(context);
  const role = effectiveRole(context);
  const isPrivate = Boolean(params.isPrivate);
  const priority: TaskPriority = isTaskPriority(params.priority) ? params.priority : "normal";
  const description = typeof params.description === "string" ? params.description.trim() : "";
  const plannedFor = typeof params.plannedFor === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.plannedFor.trim())
    ? params.plannedFor.trim()
    : null;
  const dueAt = typeof params.dueAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(params.dueAt.trim())
    ? (params.dueAt.trim().length === 10 ? `${params.dueAt.trim()}T17:00:00+03:00` : params.dueAt.trim())
    : null;

  let assigneeStaffId: number | null =
    typeof params.assigneeStaffId === "number" && Number.isInteger(params.assigneeStaffId) && params.assigneeStaffId > 0
      ? params.assigneeStaffId
      : null;

  if (!assigneeStaffId && typeof params.assigneeName === "string" && params.assigneeName.trim()) {
    if (isPrivate) {
      return {
        success: false,
        textSummary: "المهمة الخاصة لا يمكن إسنادها لموظف آخر — أنشئها كمهمة مشتركة إذا أردت إسنادها.",
      };
    }
    if (!canAssignTasks(role)) {
      return {
        success: false,
        textSummary: "إسناد المهام للطاقم محصور بالمدير والاستقبال فقط؛ يمكنك إنشاء المهمة لنفسك دون إسناد.",
      };
    }
    const dir = await listStaffDirectory().catch(() => []);
    const needle = normalizeArabic(params.assigneeName.trim());
    const matches = dir.filter((m) => normalizeArabic(m.fullName).includes(needle));
    if (matches.length === 1) {
      assigneeStaffId = matches[0].id;
    } else if (matches.length > 1) {
      const names = matches.map((m) => `• ${m.fullName} (${m.jobTitle})`).join("\n");
      return {
        success: false,
        textSummary: `يوجد أكثر من موظف يطابق «${params.assigneeName}»:\n${names}\n\nاذكر الاسم الكامل للموظف لتجنب الإسناد الخطأ.`,
      };
    } else {
      return {
        success: false,
        textSummary: `لم أجد موظفًا نشطًا بالاسم «${params.assigneeName}» في دليل الطاقم. تحقق من الاسم أو أنشئ المهمة بدون إسناد.`,
      };
    }
  }

  // مفتاح عدم التكرار مشتق من رمز التأكيد الموقّع (لضمان عدم إنشاء مهمتين عند أي إعادة محاولة)
  const clientRequestId = context.confirmationToken
    ? `ai-task-${createHash("sha256").update(context.confirmationToken).digest("hex").slice(0, 32)}`
    : null;

  const created = await createTask(
    {
      title,
      description,
      isPrivate,
      priority,
      dueAt,
      plannedFor,
      assigneeStaffId,
      clientRequestId,
    },
    session,
  );

  if (!created.ok) {
    return {
      success: false,
      textSummary: `تعذّر إنشاء المهمة: ${created.error}`,
      warnings: [created.error],
    };
  }

  const task = created.value;
  return {
    success: true,
    textSummary: `✅ **تم إنشاء المهمة #${task.id} بنجاح**\n• العنوان: **${task.title}**\n• الأولوية: ${TASK_PRIORITY_LABEL[task.priority] ?? task.priority}\n• النطاق: ${task.isPrivate ? "خاصة بك فقط" : `مشتركة${task.assigneeLabel ? ` — مسندة إلى ${task.assigneeLabel}` : ""}`}${task.plannedFor ? `\n• تاريخ التخطيط: ${task.plannedFor}` : ""}`,
    cards: [
      { title: "رقم المهمة", value: `#${task.id}`, tone: "good" },
      { title: "الأولوية", value: TASK_PRIORITY_LABEL[task.priority] ?? task.priority, tone: priority === "urgent" ? "bad" : "info" },
    ],
    actions: [{ label: "فتح شاشة المهام", href: "/hr", actionType: "navigate" }],
    data: task,
  };
}

// ─── 4. طلبات الحجز الإلكتروني الواردة (/requests) ─────────────────────────────

export async function getBookingRequestsSummaryTool(
  params: { status?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة طلبات الحجز الإلكتروني.",
      actions: [{ label: "فتح طلبات الحجز", href: "/requests", actionType: "navigate" }],
    };
  }

  const status: BookingRequestStatus =
    params.status === "confirmed" || params.status === "rejected" ? params.status : "new";

  const [newReqs, confirmedReqs, rejectedReqs] = await Promise.all([
    listBookingRequests("new").catch(() => []),
    listBookingRequests("confirmed").catch(() => []),
    listBookingRequests("rejected").catch(() => []),
  ]);

  const activeList = status === "confirmed" ? confirmedReqs : status === "rejected" ? rejectedReqs : newReqs;
  const statusAr = status === "confirmed" ? "المؤكدة" : status === "rejected" ? "المرفوضة" : "الجديدة المعلّقة";

  const cards: KpiCard[] = [
    { title: "طلبات جديدة بانتظار الرد", value: String(newReqs.length), tone: newReqs.length > 0 ? "warn" : "good" },
    { title: "طلبات مؤكدة", value: String(confirmedReqs.length), tone: "good" },
    { title: "طلبات مرفوضة", value: String(rejectedReqs.length), tone: "calm" },
  ];

  const rows: (string | number | null)[][] = activeList.slice(0, 15).map((r) => [
    `#${r.id}`,
    r.fullName,
    r.phone,
    r.preferredDate ?? "أي يوم",
    PERIOD_LABELS[r.preferredPeriod] ?? r.preferredPeriod,
    r.reason ?? "—",
  ]);

  const summary =
    activeList.length === 0
      ? `📩 **طلبات الحجز الإلكتروني (${statusAr})**\n• لا توجد طلبات ${statusAr} حاليًا.`
      : `📩 **طلبات الحجز الإلكتروني (${statusAr})**\n• عدد الطلبات ${statusAr}: **${activeList.length}** طلب (أقدمها أولاً للمعالجة السريعة).`;

  return {
    success: true,
    textSummary: summary,
    cards,
    table: rows.length > 0 ? { headers: ["الرقم", "الاسم", "الهاتف", "التاريخ المفضّل", "الفترة", "السبب"], rows } : null,
    actions: [{ label: "فتح شاشة طلبات الحجز", href: "/requests", actionType: "navigate" }],
    meta: { newCount: newReqs.length, confirmedCount: confirmedReqs.length, rejectedCount: rejectedReqs.length },
  };
}

// ─── 5. قائمة انتظار المواعيد الشاغرة (/waiting-list) ─────────────────────────

export async function getAppointmentWaitingListTool(
  params: { urgency?: string; includeResolved?: boolean },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة قائمة انتظار المواعيد.",
      actions: [{ label: "فتح قائمة الانتظار", href: "/waiting-list", actionType: "navigate" }],
    };
  }

  const rawEntries = await listWaitingEntries({ includeResolved: Boolean(params.includeResolved) }).catch(() => []);
  const scoped = await scopeWaitingEntries(toSessionPayload(context), rawEntries);

  const urgencyFilter: WaitingUrgency | null =
    params.urgency === "urgent" || params.urgency === "soon" || params.urgency === "normal" ? params.urgency : null;
  const filtered = urgencyFilter ? scoped.filter((e) => e.urgency === urgencyFilter) : scoped;

  const urgentCount = scoped.filter((e) => e.urgency === "urgent" && (e.status === "waiting" || e.status === "offered")).length;
  const soonCount = scoped.filter((e) => e.urgency === "soon" && (e.status === "waiting" || e.status === "offered")).length;
  const offeredCount = scoped.filter((e) => e.status === "offered").length;

  const cards: KpiCard[] = [
    { title: "إجمالي القائمة", value: String(filtered.length), tone: filtered.length > 0 ? "info" : "good" },
    { title: "حالات عاجلة", value: String(urgentCount), tone: urgentCount > 0 ? "bad" : "good" },
    { title: "حالات قريبة", value: String(soonCount), tone: soonCount > 0 ? "warn" : "calm" },
    { title: "تم التواصل معهم", value: String(offeredCount), tone: "info" },
  ];

  const rows: (string | number | null)[][] = filtered.slice(0, 15).map((e) => [
    `#${e.id}`,
    e.patientName ?? `مريض #${e.patientId}`,
    URGENCY_LABEL[e.urgency] ?? e.urgency,
    WAITING_STATUS_LABEL[e.status] ?? e.status,
    WAITING_PERIOD_LABEL[e.preferredPeriod] ?? e.preferredPeriod,
    e.contactAttempts ?? 0,
  ]);

  const textSummary =
    filtered.length === 0
      ? "⏳ **قائمة انتظار المواعيد الشاغرة**\n• القائمة فارغة حاليًا ضمن نطاق صلاحيتك."
      : `⏳ **قائمة انتظار المواعيد الشاغرة**\n• يوجد **${filtered.length}** مريض في قائمة انتظار المواعيد (عاجل: **${urgentCount}**، قريب: **${soonCount}**، تم التواصل مع: **${offeredCount}**).`;

  return {
    success: true,
    textSummary,
    cards,
    table: rows.length > 0 ? { headers: ["الرقم", "المريض", "الإلحاح", "الحالة", "الفترة المفضلة", "محاولات الاتصال"], rows } : null,
    actions: [{ label: "فتح قائمة انتظار المواعيد", href: "/waiting-list", actionType: "navigate" }],
    meta: { total: filtered.length, urgentCount, soonCount, offeredCount },
  };
}

// ─── 6. العائلات والضامن (/families) ───────────────────────────────────────────

export async function getFamilyAccountSummaryTool(
  params: { familyName?: string; query?: string; patientId?: number; patientNumber?: string; patientName?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة سجل العائلات.",
      actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
    };
  }

  let familyId: number | null = null;
  const searchQuery = String(params.familyName ?? params.query ?? "").trim();

  // 1) إذا ذُكر مريض (برقم ملف أو اسم أو معرف، أو من سياق المحادثة عند غياب اسم عائلة)
  const hasPatientInput = Boolean(params.patientId || params.patientNumber || params.patientName);
  if (hasPatientInput || (!searchQuery && context.conversationPatientId)) {
    const resolved = await resolvePatientForTool(
      hasPatientInput ? params : { patientId: context.conversationPatientId },
      context,
    );
    if (resolved.kind === "denied") {
      return {
        success: false,
        textSummary: "هذا الملف خارج نطاق صلاحيتك كطبيب — لا يمكن عرض سجل عائلته.",
      };
    }
    if (resolved.kind === "disambiguation") {
      return { success: false, textSummary: resolved.message };
    }
    if (resolved.kind === "notFound") {
      if (!searchQuery) {
        return {
          success: false,
          textSummary: resolved.message,
          actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
        };
      }
    } else {
      const fid = await familyIdOfPatient(resolved.patientId).catch(() => null);
      if (!fid) {
        return {
          success: true,
          textSummary: `👨‍👩‍👧‍👦 المريض **${resolved.patientName}** غير مرتبط حاليًا بأي سجل عائلة أو ضامن.`,
          actions: [
            { label: "فتح ملف المريض", href: `/patients/${resolved.patientId}`, actionType: "navigate" },
            { label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" },
          ],
        };
      }
      familyId = fid;
    }
  }

  // 2) البحث باسم العائلة
  if (!familyId && searchQuery) {
    const families = await searchPatientFamilies(searchQuery, 8).catch(() => []);
    if (families.length === 0) {
      return {
        success: true,
        textSummary: `لم أجد عائلة مطابقة لـ «${searchQuery}».`,
        actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
      };
    }
    if (families.length > 1) {
      const list = families.map((f) => `• **${f.name}** (${f.memberCount} أفراد)`).join("\n");
      return {
        success: true,
        textSummary: `توجد عدة عائلات مطابقة لـ «${searchQuery}»:\n${list}\n\nاذكر اسم العائلة بدقة لعرض تفاصيل أفرادها والضامن.`,
        table: {
          headers: ["العائلة", "عدد الأفراد"],
          rows: families.map((f) => [f.name, f.memberCount]),
        },
        actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
      };
    }
    familyId = families[0].id;
  }

  if (!familyId) {
    return {
      success: false,
      textSummary: "اذكر اسم العائلة أو رقم ملف المريض لعرض سجل العائلة والأفراد والضامن.",
      actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
    };
  }

  const record = await getPatientFamilyRecord(familyId).catch(() => null);
  if (!record) {
    return {
      success: false,
      textSummary: "لم يُعثر على سجل العائلة المطلوب.",
      actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
    };
  }

  // عزل الطبيب: الطبيب المقيد لا يرى إلا الأفراد الذين له وصول إليهم
  let visibleMembers = record.members;
  const scopeId = doctorScopeId(context);
  if (scopeId) {
    const owned = await doctorOwnedPatientIds(
      scopeId,
      record.members.map((m) => m.id),
    ).catch(() => new Set<number>());
    visibleMembers = record.members.filter((m) => owned.has(m.id));
    if (visibleMembers.length === 0) {
      return {
        success: false,
        textSummary: "أفراد هذه العائلة خارج نطاق مرضاك المصرّح لك بالاطلاع عليهم.",
      };
    }
  }

  const showMoney = canSeePatientMoney(context);
  const totalsByCurrency: Record<Currency, number> = { YER: 0, SAR: 0, USD: 0 };
  const rows: (string | number | null)[][] = [];
  const duesMap = showMoney
    ? await patientDuesByCurrency(visibleMembers.map((m) => m.id)).catch(() => new Map<number, { currency: Currency; dueMinor: number }[]>())
    : new Map<number, { currency: Currency; dueMinor: number }[]>();

  for (const m of visibleMembers) {
    let balText = "محجوب حسب الصلاحية";
    if (showMoney) {
      const dues = duesMap.get(m.id) ?? [];
      for (const d of dues) {
        if (d.currency in totalsByCurrency) {
          totalsByCurrency[d.currency] += d.dueMinor;
        }
      }
      const nonZero = dues.filter((d) => d.dueMinor !== 0);
      balText = nonZero.length > 0 ? nonZero.map((d) => formatMoney(d.dueMinor, d.currency)).join(" | ") : "0";
    }
    rows.push([m.patientNumber, m.fullName, familyRoleLabel(m.role), balText]);
  }

  const guarantorText =
    record.guarantor.kind === "none"
      ? "لا يوجد ضامن مسجل"
      : record.guarantor.kind === "patient"
        ? `${record.guarantor.name ?? "مريض"} (${record.guarantor.patientNumber ?? `#${record.guarantor.patientId}`})`
        : `${record.guarantor.name ?? "ضامن خارجي"}${record.guarantor.phone ? ` — ${record.guarantor.phone}` : ""}`;

  const cards: KpiCard[] = [
    { title: "العائلة", value: record.name, tone: "info" },
    { title: "الأفراد الظاهرون", value: String(visibleMembers.length), tone: "calm" },
  ];
  if (showMoney) {
    for (const cur of CURRENCIES) {
      if (totalsByCurrency[cur] !== 0) {
        cards.push({ title: `إجمالي المديونية (${cur})`, value: formatMoney(totalsByCurrency[cur], cur), tone: "warn" });
      }
    }
  }

  const lines = [
    `👨‍👩‍👧‍👦 **سجل عائلة: ${record.name}**`,
    `• الضامن: **${guarantorText}** (معلومة وكشف فقط؛ دفتر كل فرد مستقل محاسبيًا).`,
    `• عدد الأفراد ضمن صلاحيتك: **${visibleMembers.length}**.`,
  ];
  if (showMoney) {
    const nonZeroTotals = CURRENCIES.filter((c) => totalsByCurrency[c] !== 0).map((c) => formatMoney(totalsByCurrency[c], c));
    lines.push(
      nonZeroTotals.length > 0
        ? `• مجموع أرصدة الأفراد (مفصولة بالعملة): **${nonZeroTotals.join(" | ")}**.`
        : `• ✅ لا توجد مديونية متبقية على أفراد العائلة.`,
    );
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards,
    table: { headers: ["رقم الملف", "الاسم", "الصلة", "الرصيد المتبقي"], rows },
    actions: [{ label: "فتح شاشة العائلات", href: "/families", actionType: "navigate" }],
    meta: { familyId: record.id, memberCount: visibleMembers.length },
  };
}

// ─── 7. الإحالات السريرية وعملي السريري (/my-work) ────────────────────────────

export async function getClinicalReferralsSummaryTool(
  params: { focus?: "all" | "incoming" | "sent" | "returned" | "today" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة الإحالات السريرية.",
      actions: [{ label: "فتح عملي السريري", href: "/my-work", actionType: "navigate" }],
    };
  }

  const role = effectiveRole(context);
  let targetPartyIds: number[] = [];

  if (context.doctorPartyId) {
    targetPartyIds = [context.doctorPartyId];
  } else if (role === "admin") {
    const doctors = await listParties("doctor").catch(() => []);
    targetPartyIds = doctors.slice(0, 12).map((d) => d.id);
  }

  if (targetPartyIds.length === 0) {
    return {
      success: true,
      textSummary: "🩺 حسابك غير مربوط بجهة طبيب مسجلة بعد — لا توجد إحالات سريرية مرتبطة بك حاليًا.",
      actions: [{ label: "فتح عملي السريري", href: "/my-work", actionType: "navigate" }],
    };
  }

  const works = await Promise.all(targetPartyIds.map((pid) => myClinicalWork(pid).catch(() => null)));
  const seenToMe = new Map<number, { patientName: string; toName: string; reason: string; status: string }>();
  const seenSent = new Map<number, { patientName: string; toName: string; reason: string }>();
  const seenReturned = new Map<number, { patientName: string; toName: string; reason: string }>();
  let todayCount = 0;

  for (const w of works) {
    if (!w) continue;
    todayCount += w.today.length;
    for (const r of w.toMe) seenToMe.set(r.id, { patientName: r.patientName, toName: r.toName, reason: r.reason, status: r.status });
    for (const r of w.sentOpen) seenSent.set(r.id, { patientName: r.patientName, toName: r.toName, reason: r.reason });
    for (const r of w.returnedToMe) seenReturned.set(r.id, { patientName: r.patientName, toName: r.toName, reason: r.reason });
  }

  const cards: KpiCard[] = [
    { title: "إحالات واردة مفتوحة", value: String(seenToMe.size), tone: seenToMe.size > 0 ? "warn" : "good" },
    { title: "إحالات مرسلة مفتوحة", value: String(seenSent.size), tone: "info" },
    { title: "إحالات مكتملة عائدة", value: String(seenReturned.size), tone: seenReturned.size > 0 ? "good" : "calm" },
    { title: "مواعيد اليوم السريرية", value: String(todayCount), tone: "info" },
  ];

  const focus = params.focus ?? "all";
  const rows: (string | number | null)[][] = [];
  if (focus === "all" || focus === "incoming") {
    for (const [id, r] of Array.from(seenToMe.entries()).slice(0, 8)) {
      rows.push(["واردة", `#${id}`, r.patientName, r.toName, r.reason]);
    }
  }
  if (focus === "all" || focus === "sent") {
    for (const [id, r] of Array.from(seenSent.entries()).slice(0, 8)) {
      rows.push(["مرسلة مفتوحة", `#${id}`, r.patientName, r.toName, r.reason]);
    }
  }
  if (focus === "all" || focus === "returned") {
    for (const [id, r] of Array.from(seenReturned.entries()).slice(0, 8)) {
      rows.push(["عائدة مكتملة", `#${id}`, r.patientName, r.toName, r.reason]);
    }
  }

  const scopeLabel = context.doctorPartyId ? "لطبيب الجلسة" : "على مستوى المركز";
  const lines = [
    `🩺 **ملخص الإحالات والعمل السريري (${scopeLabel})**`,
    `• إحالات واردة مفتوحة: **${seenToMe.size}** | مرسلة مفتوحة: **${seenSent.size}** | مكتملة عائدة: **${seenReturned.size}** | مواعيد اليوم: **${todayCount}**.`,
  ];

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards,
    table: rows.length > 0 ? { headers: ["النوع", "الرقم", "المريض", "الطبيب المحال إليه", "السبب"], rows } : null,
    actions: [{ label: "فتح عملي السريري", href: "/my-work", actionType: "navigate" }],
    meta: { incoming: seenToMe.size, sentOpen: seenSent.size, returned: seenReturned.size, todayCount },
  };
}

// ─── 8. تحليل المصروفات مفصولاً حسب العملة والتصنيف (/finance) ────────────────

export async function getExpensesBreakdownTool(
  params: { period?: "today" | "week" | "month" | "year" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "قاعدة البيانات غير متصلة حالياً — تعذّر قراءة المصروفات.",
      actions: [{ label: "فتح الشاشة المالية", href: "/finance", actionType: "navigate" }],
    };
  }

  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const period = params.period === "today" || params.period === "week" || params.period === "year" ? params.period : "month";
  const presetMap = {
    today: { preset: "today" as const, label: "اليوم" },
    week: { preset: "this_week" as const, label: "هذا الأسبوع" },
    month: { preset: "this_month" as const, label: "هذا الشهر" },
    year: { preset: "this_year" as const, label: "هذه السنة" },
  };
  const { preset, label } = presetMap[period];
  const { from, to } = resolvePeriod(preset, todayISO);

  const expenses = await listExpensesBetween(from, to).catch(() => []);

  // تجميع صارم لكل عملة على حدة — يمنع تماماً خلط YER / SAR / USD
  const byCurrency: Record<Currency, { count: number; totalMinor: number }> = {
    YER: { count: 0, totalMinor: 0 },
    SAR: { count: 0, totalMinor: 0 },
    USD: { count: 0, totalMinor: 0 },
  };
  const byCategoryCurrency = new Map<string, { category: string; currency: Currency; count: number; totalMinor: number }>();

  for (const exp of expenses) {
    const cur = exp.currency;
    if (cur in byCurrency) {
      byCurrency[cur].count += 1;
      byCurrency[cur].totalMinor += exp.amountMinor;
    }
    const key = `${exp.category}::${cur}`;
    const existing = byCategoryCurrency.get(key) ?? { category: exp.category, currency: cur, count: 0, totalMinor: 0 };
    existing.count += 1;
    existing.totalMinor += exp.amountMinor;
    byCategoryCurrency.set(key, existing);
  }

  const cards: KpiCard[] = [
    { title: `عدد سندات الصرف (${label})`, value: String(expenses.length), tone: "info" },
  ];
  for (const cur of CURRENCIES) {
    if (byCurrency[cur].count > 0) {
      cards.push({
        title: `مصروفات ${cur}`,
        value: formatMoney(byCurrency[cur].totalMinor, cur),
        badge: `${byCurrency[cur].count} سند`,
        tone: "warn",
      });
    }
  }

  const rows: (string | number | null)[][] = Array.from(byCategoryCurrency.values())
    .sort((a, b) => b.totalMinor - a.totalMinor)
    .map((entry) => [
      expenseCategoryLabel(entry.category),
      entry.currency,
      entry.count,
      formatMoney(entry.totalMinor, entry.currency),
    ]);

  const currencySummary = CURRENCIES
    .filter((c) => byCurrency[c].count > 0)
    .map((c) => `**${formatMoney(byCurrency[c].totalMinor, c)}** (${byCurrency[c].count} سند)`)
    .join(" | ");

  const textSummary =
    expenses.length === 0
      ? `💸 **تحليل المصروفات — ${label} (${from} إلى ${to})**\n• لا توجد سندات صرف مسجلة في هذه الفترة.`
      : `💸 **تحليل المصروفات — ${label} (${from} إلى ${to})**\n• إجمالي سندات الصرف: **${expenses.length}** سند.\n• الإجمالي مفصولاً حسب العملة: ${currencySummary}.`;

  return {
    success: true,
    textSummary,
    cards,
    table: rows.length > 0 ? { headers: ["التصنيف", "العملة", "عدد السندات", "الإجمالي"], rows } : null,
    actions: [
      { label: "فتح الشاشة المالية", href: "/finance", actionType: "navigate" },
      { label: "فتح التقارير المالية", href: "/reports", actionType: "navigate" },
    ],
    meta: { from, to, count: expenses.length, byCurrency },
  };
}

// ─── 9. جاهزية النظام والنسخ الاحتياطي (/settings/backup & /settings/readiness)

export async function getSystemBackupReadinessTool(
  _params: Record<string, unknown>,
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const [readiness, settings, auditRows] = await Promise.all([
    probeStorageReadiness().catch(() => ({
      level: "unconfigured" as const,
      durable: false,
      production: false,
      reasons: ["تعذّر فحص جاهزية التخزين في هذه اللحظة."],
      verifiedRoot: null,
    })),
    context.isDbConnected ? getSettingsSafe().catch(() => ({} as Record<string, string>)) : Promise.resolve({} as Record<string, string>),
    context.isDbConnected ? listAudit({ limit: 40 }).catch(() => []) : Promise.resolve([]),
  ]);

  const lastBackupEvent = auditRows.find(
    (a) => typeof a.action === "string" && a.action.toLowerCase().includes("backup"),
  );
  const levelLabel: Record<string, string> = {
    ready: "جاهز ودائم ✅",
    unconfigured: "غير مضبوط ⚠️",
    ephemeral: "تخزين مؤقت ⚠️",
    unwritable: "غير قابل للكتابة ❌",
  };

  const cards: KpiCard[] = [
    { title: "جاهزية التخزين الدائم", value: levelLabel[readiness.level] ?? readiness.level, tone: readiness.durable ? "good" : "warn" },
    { title: "قاعدة البيانات", value: context.isDbConnected ? "متصلة ✅" : "غير متصلة ❌", tone: context.isDbConnected ? "good" : "bad" },
    { title: "بيئة التشغيل", value: readiness.production ? "إنتاج (Production)" : "تطوير / مراجعة", tone: "info" },
    {
      title: "آخر نسخ احتياطي مسجل",
      value: lastBackupEvent?.createdAt ? String(lastBackupEvent.createdAt).slice(0, 10) : "غير مسجل في آخر 40 حدثًا",
      tone: lastBackupEvent ? "good" : "warn",
    },
  ];

  const clinicName = settings["clinic.name"] || context.clinicName || "مركز د. عقلان";
  const lines = [
    `🛡️ **تقرير جاهزية النظام والنسخ الاحتياطي — ${clinicName}**`,
    `• حالة التخزين الدائم للمستندات والأشعة: **${levelLabel[readiness.level] ?? readiness.level}**.`,
    `• حالة اتصال قاعدة البيانات: **${context.isDbConnected ? "متصلة وسليمة" : "غير متصلة"}**.`,
    ...(readiness.reasons.length > 0 ? [`• التفاصيل: ${readiness.reasons.join(" — ")}`] : []),
    `• آخر عملية نسخ احتياطي في سجل التدقيق: **${lastBackupEvent ? `${lastBackupEvent.action} بتاريخ ${String(lastBackupEvent.createdAt).slice(0, 16)}` : "لم تُسجّل عملية مؤخرًا في آخر 40 حدثًا"}**.`,
  ];

  const actions: ActionButton[] = [
    { label: "فتح النسخ الاحتياطي", href: "/settings/backup", actionType: "navigate" },
    { label: "فتح جاهزية الإطلاق", href: "/settings/readiness", actionType: "navigate" },
  ];

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards,
    actions,
    meta: {
      storageLevel: readiness.level,
      durable: readiness.durable,
      production: readiness.production,
      hasRecentBackup: Boolean(lastBackupEvent),
    },
  };
}
