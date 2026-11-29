/**
 * أدوات التقويم والمتابعات والتحليل السيفالومتري (Orthodontics AI Tools)
 */

import { orthoFollowupBoard, listPatientCephAnalyses, doctorOwnedPatientIds, findUserByUsername } from "../db";
import { classifyFollowups, BUCKET_LABEL, type FollowupBucket } from "../ortho-followup";
import { canAccessPatient } from "../patient-access";
import type { SessionPayload } from "../auth";
import type { AiToolContext, ToolExecutionResult, KpiCard, StructuredTable } from "./types";

/**
 * أداة جلب مرضى التقويم المتأخرين عن المتابعة أو بدون موعد قادم
 */
export async function getOrthoFollowupsDue(
  params: { bucket?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return {
      success: true,
      textSummary: `📐 **متابعات التقويم:**\n⚠️ خدمة قاعدة البيانات غير متصلة في هذا الوضع التجريبي. عند التشغيل الحي، يعرض النظام تصنيف حالات التقويم المتأخرة والشدات المجدولة.`,
      cards: [{ title: "متابعات التقويم", value: "وضع تجريبي", tone: "calm" }],
      actions: [{ label: "فتح لوحة متابعة التقويم", href: "/orthodontics", actionType: "navigate" }],
    };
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
    const user = await findUserByUsername(username).catch(() => null);
    if (!user || !user.isActive || user.id !== userId || user.role !== role) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const doctorRestricted = role === "doctor" && user.permissions?.canViewAllPatients !== true;
    const doctorPartyId = user.partyId;
    if (doctorRestricted && (typeof doctorPartyId !== "number" ||
        !Number.isSafeInteger(doctorPartyId) || doctorPartyId <= 0)) {
      return { success: false, textSummary: "تعذر التحقق من نطاق مرضى الطبيب." };
    }
    const today = context.todayISO || new Date().toISOString().slice(0, 10);
    let board = await orthoFollowupBoard(today);
    // Use the current persisted account, not caller-provided grants or party IDs.
    if (doctorRestricted && typeof doctorPartyId === "number") {
      const candidateIds = Array.from(new Set(board.map((row) => row.patientId)));
      const owned = await doctorOwnedPatientIds(doctorPartyId, candidateIds);
      board = board.filter((row) => owned.has(row.patientId));
    }
    const classified = classifyFollowups({ cases: board, today });
    const userRows = classified;

    const overdueCount = userRows.filter((r) =>
      r.buckets.includes("lapsed_6") || r.buckets.includes("lapsed_8") || r.buckets.includes("overdue"),
    ).length;
    const noAppointmentCount = userRows.filter((r) =>
      r.buckets.includes("no_appointment") || r.buckets.includes("no_show"),
    ).length;
    const todayCount = userRows.filter((r) =>
      r.buckets.includes("this_week") || r.buckets.includes("today"),
    ).length;

    const cards: KpiCard[] = [
      { title: "إجمالي حالات التقويم", value: String(userRows.length), tone: "info" },
      { title: "انقطاع شدّة (>6 أسابيع)", value: String(overdueCount), tone: overdueCount > 0 ? "warn" : "good" },
      { title: "بدون موعد قادم", value: String(noAppointmentCount), tone: noAppointmentCount > 0 ? "warn" : "calm" },
      { title: "مستحقة هذا الأسبوع", value: String(todayCount), tone: "calm" },
    ];

    const targetBucket = params.bucket as FollowupBucket | undefined;
    let filtered = userRows;
    if (targetBucket && params.bucket !== "all") {
      filtered = userRows.filter((r) => r.buckets.includes(targetBucket));
    }

    const headers = ["المريض", "الحالة / القائمة", "آخر شدّة", "الموعد القادم"];
    const rows = filtered.slice(0, 10).map((r) => [
      r.patientName,
      r.buckets.map((b) => BUCKET_LABEL[b] || b).join("، ") || "مستقرة",
      r.lastAdjustmentDate || "—",
      r.nextAppointment ? `${r.nextAppointment.date} ${r.nextAppointment.time}` : "بدون موعد",
    ]);

    const table: StructuredTable = {
      headers,
      rows,
      caption: `مرضى التقويم (${filtered.length} حالة مسجلة)`,
    };

    const textSummary = `📐 **تقرير متابعة مرضى التقويم:**
• إجمالي الحالات المسجلة باللوحة: **${userRows.length} مريض تقويم**
• متأخرون عن جلسة الشدة والمتابعة (>6 أسابيع): **${overdueCount} حالة** بحاجة للتواصل والمتابعة
• حالات بدون موعد قادم محجوز: **${noAppointmentCount} حالة**
• مستحقات الشدة هذا الأسبوع: **${todayCount} مريض**`;

    return {
      success: true,
      textSummary,
      cards,
      table,
      actions: [{ label: "فتح لوحة متابعة التقويم", href: "/orthodontics", actionType: "navigate" }],
      // Return only the visible operational rows, never raw case/booking records.
      data: filtered.slice(0, 10).map((r) => ({
        patientName: r.patientName,
        buckets: r.buckets,
        lastAdjustmentDate: r.lastAdjustmentDate,
        nextAppointment: r.nextAppointment
          ? { date: r.nextAppointment.date, time: r.nextAppointment.time }
          : null,
      })),
    };
  } catch {
    return {
      success: false,
      textSummary: "تعذر جلب تقرير متابعة التقويم. أعد المحاولة لاحقًا.",
    };
  }
}

/**
 * أداة استعلام التحليل السيفالومتري لمريض محدد
 */
export async function getCephalometricSummary(
  params: { patientId: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  // Match the clinical Ceph routes even if invoked outside the central registry.
  const role = context.role || context.userRole;
  if (role !== "admin" && role !== "doctor") {
    return { success: false, textSummary: "🔒 ليس لديك صلاحية للوصول إلى التحليل السيفالومتري." };
  }
  const patientId = Number(params.patientId);
  if (!Number.isSafeInteger(patientId) || patientId <= 0) {
    return { success: false, textSummary: "رقم المريض غير صالح." };
  }

  // Never synthesize an authenticated identity from an incomplete tool context.
  const { userId, username } = context;
  if (typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
      typeof username !== "string" || !username.trim() ||
      (context.role && context.userRole && context.role !== context.userRole)) {
    return { success: false, textSummary: "🔒 تعذر التحقق من هوية المستخدم." };
  }
  // The shared patient guard grants admins directly. Verify the live account
  // first, including role and ID, rather than trusting a stale tool context.
  const user = await findUserByUsername(username).catch(() => null);
  if (!user || !user.isActive || user.id !== userId || user.role !== role) {
    return { success: false, textSummary: "🔒 تعذر التحقق من هوية المستخدم." };
  }
  const session: SessionPayload = {
    userId,
    username,
    role,
    expiresAt: Date.now() + 3600_000,
    partyId: user.partyId ?? undefined,
  };

  const allowed = await canAccessPatient(session, patientId, "canViewXrays").catch(() => false);
  if (!allowed) {
    return {
      success: false,
      textSummary: "🔒 **تنبيه أمني:** ليس لديك صلاحية للوصول إلى تحليلات هذا المريض.",
    };
  }

  if (!context.isDbConnected) {
    return {
      success: false,
      textSummary: "تعذر التحقق من التحليل السيفالومتري: قاعدة البيانات غير متصلة.",
    };
  }

  try {
    const analyses = await listPatientCephAnalyses(patientId);
    if (analyses.length === 0) {
      return {
        success: true,
        textSummary: `📐 لم يتم تسجيل أي تحليل سيفالومتري رقمي سابق في ملف هذا المريض حتى الآن.`,
        actions: [
          { label: "إجراء تحليل سيفالومتري جديد", href: `/patients/${patientId}/ceph`, actionType: "navigate" },
        ],
      };
    }

    const latest = analyses[0];
    const cards: KpiCard[] = [
      { title: "حالة التحليل", value: latest.status === "completed" ? "معتمد" : "مسودة", tone: latest.status === "completed" ? "good" : "info" },
      { title: "المرحلة السريرية", value: latest.phase || "تشخيص أولي", tone: "calm" },
    ];

    const findings = latest.findings ?? { anb: null, fma: null, wits: null };
    const textSummary = `📐 **آخر تحليل سيفالومتري مسجل للمريض #${patientId}:**
• **الحالة:** ${latest.status === "completed" ? "معتمد ومختوم" : "مسودة عمل"} (المرحلة: ${latest.phase || "تشخيص أولي"})
${findings.anb != null ? `• **زاوية ANB:** ${findings.anb}° (العلاقة الهيكلية بين الفكين)` : ""}
${findings.fma != null ? `• **زاوية FMA:** ${findings.fma}° (النمط العمودي)` : ""}
${findings.wits != null ? `• **قياس WITS:** ${findings.wits} مم` : ""}`;

    return {
      success: true,
      textSummary,
      cards,
      actions: [
        { label: "عرض التحليل السيفالومتري الكامل", href: `/patients/${patientId}/ceph`, actionType: "navigate" },
      ],
      patientIdAccessed: patientId,
      // A summary tool must not return the full study (including future fields).
      // Keep raw images, landmarks, notes and metadata in the clinical workspace.
      data: {
        status: latest.status,
        phase: latest.phase,
        findings: { anb: findings.anb, fma: findings.fma, wits: findings.wits },
      },
    };
  } catch {
    return {
      success: false,
      textSummary: "تعذر جلب التحليل السيفالومتري. أعد المحاولة لاحقًا.",
    };
  }
}
