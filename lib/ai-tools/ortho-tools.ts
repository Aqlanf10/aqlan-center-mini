/**
 * أدوات التقويم والمتابعات والتحليل السيفالومتري (Orthodontics AI Tools)
 */

import { orthoFollowupBoard, listPatientCephAnalyses, getCephStudy, doctorOwnedPatientIds } from "../db";
import { computeAll, MEASUREMENTS, summarize, type LandmarkMap } from "../ceph";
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
    const today = context.todayISO || new Date().toISOString().slice(0, 10);
    let board = await orthoFollowupBoard(today).catch(() => []);

    /* عزل الطبيب (P0.14): اللوحة والتجميعات والأعداد كلها تُحسب بعد التصفية —
       فلا يتسرب للطبيب حتى «عدد» مرضى تقويم زملائه. والمنح العامة وحدها
       (canViewAllPatients) تفتح اللوحة كاملة. */
    if (context.role === "doctor" && !context.canViewAllPatients && !context.permissions?.canViewAllPatients && context.doctorPartyId) {
      const candidateIds = Array.from(new Set(board.map((row) => row.patientId)));
      const owned = await doctorOwnedPatientIds(context.doctorPartyId, candidateIds).catch(() => new Set<number>());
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
      data: userRows,
    };
  } catch (err) {
    return {
      success: false,
      textSummary: `تعذر جلب تقرير متابعة التقويم: ${(err as Error).message}`,
      warnings: [(err as Error).message],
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
  const patientId = Number(params.patientId);
  if (!patientId || patientId <= 0) {
    return { success: false, textSummary: "رقم المريض غير صالح." };
  }

  const session: SessionPayload = {
    userId: context.userId ?? 1,
    username: context.username || "anonymous",
    role: (context.role || context.userRole || "doctor") as string,
    expiresAt: Date.now() + 3600_000,
    partyId: context.doctorPartyId ?? undefined,
  };

  const allowed = await canAccessPatient(session, patientId, "canViewXrays");
  if (!allowed) {
    return {
      success: false,
      textSummary: "🔒 **تنبيه أمني:** ليس لديك صلاحية للوصول إلى تحليلات الأشعة والسيفالومتري لهذا المريض.",
    };
  }

  if (!context.isDbConnected) {
    return {
      success: true,
      textSummary: `📐 **تحليل سيفالومتري للمريض #${patientId}:**\n⚠️ خدمة قاعدة البيانات غير متصلة في هذا الوضع.`,
    };
  }

  try {
    const analyses = await listPatientCephAnalyses(patientId).catch(() => []);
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
    const study = await getCephStudy(latest.id).catch(() => null);
    const cards: KpiCard[] = [
      { title: "حالة التحليل", value: latest.status === "completed" ? "معتمد" : "مسودة", tone: latest.status === "completed" ? "good" : "info" },
      { title: "المرحلة السريرية", value: latest.phase || "تشخيص أولي", tone: "calm" },
    ];

    const excluded = new Set(["EXT_INDEX", "KIM_EI"]);
    const defByCode = new Map(MEASUREMENTS.map((m) => [m.code, m]));
    const rows: (string | number | null)[][] = [];
    const highlights: string[] = [];

    if (study && study.analysis.status === "completed" && study.measurements.length > 0) {
      for (const m of study.measurements) {
        if (excluded.has(m.code)) continue;
        const def = defByCode.get(m.code);
        rows.push([`${m.code} (${def?.ar || m.code})`, `${m.value} ${def?.unit || ""}`.trim(), def ? `${def.mean} ± ${def.tol}` : "—"]);
        if (["SNA", "SNB", "ANB", "FMA", "FMIA", "IMPA", "WITS"].includes(m.code)) {
          highlights.push(`• **${m.code} (${def?.ar || m.code}):** ${m.value}${def?.unit || ""}`);
        }
      }
    } else if (study && study.landmarks.length > 0) {
      const pts: LandmarkMap = {};
      for (const lm of study.landmarks) {
        pts[lm.code as keyof LandmarkMap] = { x: lm.x, y: lm.y };
      }
      const computed = computeAll(pts, study.analysis.mmPerPixel ?? Number.NaN);
      const sum = summarize(computed);
      if (sum.skeletal || sum.vertical) {
        highlights.push(`• **قراءة أولية (مسودة غير معتمدة):** ${[sum.skeletal, sum.vertical].filter(Boolean).join(" | ")}`);
      }
      for (const r of computed) {
        if (r.value === null || excluded.has(r.code)) continue;
        const def = defByCode.get(r.code);
        rows.push([`${r.code} (${r.ar})`, `${r.value} ${r.unit}`.trim(), def ? `${def.mean} ± ${def.tol}` : "—"]);
        if (["SNA", "SNB", "ANB", "FMA", "FMIA", "IMPA", "WITS"].includes(r.code)) {
          highlights.push(`• **${r.code} (${r.ar}):** ${r.value}${r.unit}`);
        }
      }
    } else {
      const findings = latest.findings ?? { anb: null, fma: null, wits: null };
      if (findings.anb != null) highlights.push(`• **زاوية ANB:** ${findings.anb}° (العلاقة الهيكلية بين الفكين)`);
      if (findings.fma != null) highlights.push(`• **زاوية FMA:** ${findings.fma}° (النمط العمودي)`);
      if (findings.wits != null) highlights.push(`• **قياس WITS:** ${findings.wits} مم`);
    }

    const dxText = study?.diagnosis?.finalDx ? `\n• **التشخيص المسجّل:** ${study.diagnosis.finalDx}` : "";
    const textSummary = [
      `📐 **آخر تحليل سيفالومتري مسجل للمريض #${patientId}:**`,
      `• **الحالة:** ${latest.status === "completed" ? "معتمد ومختوم" : "مسودة عمل غير معتمدة"} (المرحلة: ${latest.phase || "تشخيص أولي"})`,
      ...highlights,
    ].join("\n") + dxText;

    return {
      success: true,
      textSummary,
      cards,
      table: rows.length > 0 ? { headers: ["القياس", "القيمة", "المعدل الطبيعي"], rows: rows.slice(0, 18) } : null,
      actions: [
        { label: "فتح وحدة التقويم والسيفالو", href: `/patients/${patientId}?tab=treatment&sub=ortho`, actionType: "navigate" },
        { label: "أرشيف السيفالو للطباعة", href: `/print/ceph/${latest.id}`, actionType: "print" },
      ],
      patientIdAccessed: patientId,
      data: { latest, measurementsCount: rows.length },
    };
  } catch (err) {
    return {
      success: false,
      textSummary: `تعذر جلب التحليل السيفالومتري: ${(err as Error).message}`,
    };
  }
}
