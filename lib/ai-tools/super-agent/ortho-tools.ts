import {
  getCephStudy,
  getPatient,
  listPatientCephAnalyses,
  listPatientOrthoCases,
  patientDuesByCurrency,
} from "../../db";
import { filterWorkspaceByPrivacy, loadOrthoWorkspaceRecord } from "../../ortho-workspace-store";
import { evaluateOrthoPermission } from "../../ortho-privacy-server";
import { canAccessPatient } from "../../patient-access";
import { computeAll, MEASUREMENTS, summarize, type CephSchool, type LandmarkMap } from "../../ceph";
import { MINI_CAST_DRAFTS_KEY, type SavedMiniCastDraft } from "../../mini-ortho-cast-draft";
import { describeMiniCastDraftTitle, extractUnifiedMiniCastMetrics, formatCastValue } from "../../mini-ortho-cast-results";
import { ORTHO_ANALYSIS_REFERENCES } from "../../local-llm/rag";
import { clinicTodayFallbackISO, normalizeArabic } from "../../agent/arabic-normalizer";
import { toSessionPayload } from "../authorization";
import type { ActionButton, AiToolContext, ToolExecutionResult } from "../types";
import { canSeePatientMoney, formatDuesByCurrency } from "./helpers";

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

  const todayISO = context.todayISO || clinicTodayFallbackISO();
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

const CEPH_SCHOOL_ALIASES: ReadonlyArray<readonly [CephSchool, RegExp]> = [
  ["steiner", /steiner|ستاينر/i],
  ["tweed", /tweed|تويد/i],
  ["downs", /downs|داونز/i],
  ["mcnamara", /mcnamara|ماكنمارا/i],
  ["ricketts", /ricketts|ريكيتس/i],
  ["jarabak", /jarabak|جاراباك/i],
  ["kim", /\bkim\b|كيم/i],
  ["wits", /wits|ويتس/i],
  ["softTissue", /soft\s*tissue|الانسجه الرخوه|الشفه|الوجه/i],
];

const EXCLUDED_CEPH_CODES = new Set(["EXT_INDEX", "KIM_EI"]);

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
  const requestedSchool: CephSchool | null =
    CEPH_SCHOOL_ALIASES.find(([, re]) => re.test(normType))?.[0] ?? null;

  const patientId = Number(params.patientId || context.conversationPatientId);
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const actions: ActionButton[] = [];
  const lines: string[] = [];
  const tableRows: (string | number | null)[][] = [];
  const extractedData: Record<string, unknown> = {
    requestedAnalysisType: params.analysisType || null,
    requestedSchool,
    cephMeasurementsCount: 0,
    castMetricsCount: 0,
  };

  if (matchedKeys.length > 0) {
    for (const k of matchedKeys) {
      const ref = ORTHO_ANALYSIS_REFERENCES[k];
      lines.push(`📐 **${ref.arName}** (${ref.domain === "ceph" ? "سيفالومتري" : "قوالب ونماذج سنية"}):`);
      lines.push(`• ${ref.summary}`);
      lines.push(`• القياسات المرجعية: ${ref.keyMetrics.join("، ")}`);
    }
  }

  if (context.isDbConnected && Number.isInteger(patientId) && patientId > 0) {
    const session = toSessionPayload(context);
    const canViewPatient = await canAccessPatient(session, patientId).catch(() => false);
    if (!canViewPatient) {
      return {
        success: false,
        textSummary: "🔒 ليس لديك صلاحية الوصول إلى تحليلات التقويم الخاصة بهذا المريض.",
        warnings: ["مقيّد بعزل الطبيب وصلاحية الوصول للمريض"],
      };
    }

    const canViewXrays = await canAccessPatient(session, patientId, "canViewXrays").catch(() => false);
    const [patient, orthoCases, cephList] = await Promise.all([
      getPatient(patientId).catch(() => null),
      listPatientOrthoCases(patientId, todayISO).catch(() => []),
      canViewXrays ? listPatientCephAnalyses(patientId).catch(() => []) : Promise.resolve([]),
    ]);

    if (patient) {
      lines.unshift(`📊 **تحليلات التقويم والقياسات المحفوظة للمريض ${patient.fullName} (\`${patient.patientNumber}\`):**`);

      // 1) استخراج القياسات السيفالومترية المحفوظة فعلياً عبر getCephStudy دون تعديل المحرر أو النقاط
      if (!canViewXrays) {
        lines.push("• **السيفالومتري والأشعة:** مخفي وفق صلاحية الأشعة (canViewXrays).");
      } else if (cephList.length === 0) {
        lines.push("• **دراسات السيفالومتري المحفوظة:** لا توجد دراسة سيفالو محفوظة في ملف المريض بعد.");
      } else {
        const latestCeph = cephList[0];
        const study = await getCephStudy(latestCeph.id).catch(() => null);
        const statusLabel = latestCeph.status === "completed" ? "معتمدة ومختومة" : "مسودة غير معتمدة";
        lines.push(
          `• **أحدث دراسة سيفالو (#${latestCeph.id}):** مرحلة ${latestCeph.phase} (${latestCeph.xrayDate || "بدون تاريخ"}) — **${statusLabel}** (إجمالي الدراسات: ${cephList.length})`,
        );

        const defByCode = new Map(MEASUREMENTS.map((m) => [m.code, m]));
        type ResolvedCephRow = { code: string; ar: string; value: number; unit: string; norm: string; schools: CephSchool[]; status: string };
        const resolvedRows: ResolvedCephRow[] = [];

        if (study) {
          if (study.analysis.status === "completed" && study.measurements.length > 0) {
            for (const m of study.measurements) {
              if (EXCLUDED_CEPH_CODES.has(m.code)) continue;
              const def = defByCode.get(m.code);
              resolvedRows.push({
                code: m.code,
                ar: def?.ar || m.code,
                value: Number(m.value),
                unit: def?.unit || "",
                norm: def ? `${def.mean} ± ${def.tol}` : "—",
                schools: def?.schools ?? [],
                status: "مختوم",
              });
            }
          } else if (study.landmarks.length > 0) {
            const pts: LandmarkMap = {};
            for (const lm of study.landmarks) {
              pts[lm.code as keyof LandmarkMap] = { x: lm.x, y: lm.y };
            }
            const computed = computeAll(pts, study.analysis.mmPerPixel ?? Number.NaN);
            const sum = summarize(computed);
            if (sum.skeletal || sum.vertical) {
              lines.push(`  - قراءة أولية (مسودة غير معتمدة): ${[sum.skeletal, sum.vertical].filter(Boolean).join(" | ")}`);
            }
            for (const r of computed) {
              if (r.value === null || EXCLUDED_CEPH_CODES.has(r.code)) continue;
              const def = defByCode.get(r.code);
              resolvedRows.push({
                code: r.code,
                ar: r.ar,
                value: r.value,
                unit: r.unit,
                norm: def ? `${def.mean} ± ${def.tol}` : "—",
                schools: def?.schools ?? [],
                status: "مسودة",
              });
            }
          }
          if (study.diagnosis) {
            const dxParts = [
              study.diagnosis.skeletal ? `الهيكلي: ${study.diagnosis.skeletal}` : "",
              study.diagnosis.dental ? `السني: ${study.diagnosis.dental}` : "",
              study.diagnosis.softTissue ? `الأنسجة الرخوة: ${study.diagnosis.softTissue}` : "",
              study.diagnosis.finalDx ? `التشخيص النهائي: ${study.diagnosis.finalDx}` : "",
            ].filter(Boolean);
            if (dxParts.length > 0) lines.push(`• **تشخيص السيفالو المحفوظ:** ${dxParts.join(" | ")}`);
          }
        }

        const filteredCeph = requestedSchool
          ? resolvedRows.filter((r) => r.schools.includes(requestedSchool))
          : resolvedRows;
        const displayCeph = (filteredCeph.length > 0 ? filteredCeph : resolvedRows).slice(0, 14);
        extractedData.cephMeasurementsCount = displayCeph.length;
        extractedData.cephStudyId = latestCeph.id;
        extractedData.cephStatus = latestCeph.status;
        extractedData.cephMeasurements = displayCeph.map((r) => ({ code: r.code, value: r.value, unit: r.unit }));

        for (const r of displayCeph) {
          tableRows.push([`${r.code} (${r.ar})`, `${r.value} ${r.unit}`.trim(), r.norm, r.status]);
        }
        if (displayCeph.length > 0) {
          lines.push(
            `• **القياسات المستخرجة (${displayCeph.length}):** ${displayCeph.slice(0, 6).map((r) => `${r.code}=${r.value}${r.unit}`).join(" | ")}`,
          );
        }
        actions.push({ label: "عرض أرشيف السيفالو للطباعة", href: `/print/ceph/${latestCeph.id}`, actionType: "print" });
      }

      // 2) استخراج قياسات القوالب والنماذج السنية وعرض الحالة من ortho_clinical_workspaces الفعلية (بمعرّف الحالة أو intake)
      const activeCase = orthoCases.find((c) => c.status === "active") ?? orthoCases[0] ?? null;
      const scopeIds: Array<number | null> = activeCase ? [activeCase.id, null] : [null];
      let savedWorkspace = null as Awaited<ReturnType<typeof loadOrthoWorkspaceRecord>> | null;

      for (const orthoCaseId of scopeIds) {
        const perm = await evaluateOrthoPermission(
          session,
          { permission: "records.read" },
          { patientId, orthoCaseId },
        ).catch(() => null);
        if (perm && !perm.allowed) continue;
        const rawWs = await loadOrthoWorkspaceRecord(patientId, orthoCaseId).catch(() => null);
        if (rawWs && rawWs.revision > 0) {
          savedWorkspace = perm?.access ? filterWorkspaceByPrivacy(rawWs, perm.access).filtered : rawWs;
          break;
        }
      }

      if (savedWorkspace) {
        const approvedCount = savedWorkspace.approvedAnalyses?.length ?? 0;
        const orthoCore = savedWorkspace.orthoCoreCase as Record<string, unknown> | undefined;
        const rawDrafts = Array.isArray(orthoCore?.[MINI_CAST_DRAFTS_KEY])
          ? (orthoCore[MINI_CAST_DRAFTS_KEY] as SavedMiniCastDraft[])
          : [];
        const rawStudioAnalyses = Array.isArray(orthoCore?.analyses)
          ? (orthoCore.analyses as Array<{
              analysisType?: string;
              approvalStatus?: string;
              calibrationValid?: boolean;
              metrics?: Array<{ key?: string; labelAr?: string; value?: number | string | null; unit?: string; normRange?: string; requiresCalibration?: boolean }>;
            }>)
          : [];

        lines.push(
          `• **استوديو التقويم والقوالب المحفوظ (إصدار #${savedWorkspace.revision}):** تحليلات معتمدة: ${approvedCount} | مسودات قوالب: ${rawDrafts.length} | تحليلات استوديو: ${rawStudioAnalyses.length}`,
        );

        let castAdded = 0;
        for (const snap of (savedWorkspace.approvedAnalyses ?? []).slice(0, 4)) {
          const valPairs = Object.entries(snap.values || {})
            .filter(([, v]) => v !== null && v !== undefined && v !== "")
            .slice(0, 6);
          for (const [k, v] of valPairs) {
            tableRows.push([`${snap.titleAr} — ${k}`, String(v), snap.referenceCitation || "—", "تحليل معتمد"]);
            castAdded++;
          }
        }

        if (rawDrafts[0]) {
          const latestDraft = rawDrafts[0];
          const draftTitle = describeMiniCastDraftTitle(latestDraft, "ar");
          const metrics = extractUnifiedMiniCastMetrics(latestDraft).filter(
            (m) => m.value !== null && m.value !== undefined,
          );
          const wantedGroups =
            normType.includes("bolton") || normType.includes("بولتون")
              ? new Set(["bolton"])
              : normType.includes("ashley") || normType.includes("اشلي")
                ? new Set(["ashley"])
                : normType.includes("pont") || normType.includes("بونت")
                  ? new Set(["pont", "linder", "korkhaus"])
                  : normType.includes("nance") || normType.includes("نانس") || normType.includes("moyers") || normType.includes("مويرز")
                    ? new Set(["nance_rad", "moyers", "tanaka", "leeway", "huckaba"])
                    : null;
          const filteredCast = wantedGroups ? metrics.filter((m) => wantedGroups.has(m.groupId)) : metrics;
          const pickCast = (filteredCast.length > 0 ? filteredCast : metrics).slice(0, 10);
          if (pickCast.length > 0) {
            lines.push(`• **أحدث مسودة قياسات قوالب (${draftTitle}):**`);
            for (const m of pickCast) {
              tableRows.push([
                `${m.groupAr ? `${m.groupAr} — ` : ""}${m.labelAr || m.key}`,
                formatCastValue(m.value, m.unit, m.signed),
                m.normRange || "—",
                "مسودة قياسات قوالب",
              ]);
              castAdded++;
            }
          }
        }

        for (const st of rawStudioAnalyses.slice(0, 3)) {
          for (const m of (st.metrics ?? []).slice(0, 6)) {
            if (!m || m.value === null || m.value === undefined) continue;
            if (m.key && EXCLUDED_CEPH_CODES.has(m.key)) continue;
            if ((m.requiresCalibration || m.unit === "mm") && st.calibrationValid !== true) continue;
            tableRows.push([
              m.labelAr || m.key || "قياس",
              `${m.value} ${m.unit || ""}`.trim(),
              m.normRange || "—",
              st.approvalStatus === "approved" ? "معتمد" : "مسودة استوديو",
            ]);
            castAdded++;
          }
        }
        extractedData.castMetricsCount = castAdded;
        extractedData.workspaceRevision = savedWorkspace.revision;
      } else {
        lines.push("• **استوديو التقويم والقوالب:** لم تُحفظ مسودة قوالب أو تحليلات استوديو لهذا المريض بعد.");
      }

      actions.unshift({ label: "فتح وحدة التقويم والسيفالو", href: `/patients/${patient.id}?tab=treatment&sub=ortho`, actionType: "navigate" });
    }
  } else if (lines.length === 0) {
    lines.push("📐 **تحليلات التقويم المدعومة في وحدة التقويم (من القياسات المحفوظة فقط):**");
    for (const ref of Object.values(ORTHO_ANALYSIS_REFERENCES)) {
      lines.push(`• **${ref.arName}:** ${ref.keyMetrics.join("، ")}`);
    }
    lines.push("\nحدّد المريض (مثل: «اعرض تحليل Steiner للمريض 7005») لاستخراج قياساته المحفوظة وتجهيز عرض الحالة Case Presentation.");
  }

  if (actions.length === 0) {
    actions.push({ label: "فتح وحدة التقويم", href: "/ortho", actionType: "navigate" });
  }

  return {
    success: true,
    patientIdAccessed: Number.isInteger(patientId) && patientId > 0 ? patientId : undefined,
    textSummary: lines.join("\n"),
    table: tableRows.length > 0 ? { headers: ["القياس", "القيمة المحفوظة", "المرجع/الطبيعي", "الحالة"], rows: tableRows.slice(0, 24) } : null,
    actions,
    warnings: ["يُعرض هذا التقرير من القياسات المحفوظة فقط دون تعديل محرر السيفالو أو نموذج النقاط أو اعتماد تلقائي."],
    data: extractedData,
  };
}
