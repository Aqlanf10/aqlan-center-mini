/**
 * Strictly Local-Only Deterministic Orthodontic AI Route (`/api/ai/aqlan-ortho`).
 *
 * SECURITY INVARIANTS:
 * - ZERO external AI provider imports, ZERO outbound fetch calls, ZERO external API keys.
 * - Any request attempting external/cloud mode is immediately rejected with
 *   403 `{ code: "external_ai_forbidden" }`.
 * - Always runs local deterministic helpers (`mode: "local_deterministic"`, `providerId: "local"`).
 * - Always returns `{ draftOnly: true, autoApproved: false }` and NEVER writes
 *   clinical approvals (`diagnosis_approved`, `plan_approved`, `ceph_clinician_approved`).
 */
import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, ensureSchema, getPool, recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import {
  countActorAiUsageWindow,
  detectWorkspaceDataConflicts,
  ensureOrthoWorkspaceSchema,
  getHydratedOrthoWorkspace,
  listAqlanAiUsageLogs,
  logAqlanAiUsage,
} from "@/lib/ortho-workspace-db";
import {
  AQLAN_LOCAL_TEMPLATES,
  ORTHO_SCIENTIFIC_LIBRARY,
  buildLocalCompletenessAudit,
  buildReportPresentationDraftHelper,
  resolveOrthoNavigationHelper,
} from "@/lib/orthocore/aqlanAiEngine";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { AI_CHAT_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const OFFICIAL_ASSISTANT_NAME = "AQLAN Local Ortho Assistant — مساعد التقويم المحلي الحتمي";
const MAX_LOCAL_REQUESTS_PER_HOUR = 60;
const MAX_TOKENS_PER_HOUR = 80_000;

const DEFAULT_REQUIRED_VIEWS_T0 = [
  "extraoral_frontal",
  "extraoral_smile",
  "extraoral_profile",
  "intraoral_frontal",
  "intraoral_right",
  "intraoral_left",
  "intraoral_upper",
  "intraoral_lower",
  "panoramic_opg",
  "lateral_ceph",
];

async function computeLiveAdminTasksSummary(today: string) {
  await ensureSchema();
  await ensureOrthoWorkspaceSchema();
  const pool = getPool();

  const [visitsRes, orthoRes, draftAdjRes] = await Promise.all([
    pool.query<{
      total: string | number;
      waiting: string | number;
      in_chair: string | number;
      done: string | number;
    }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status IN ('waiting', 'called'))::int AS waiting,
         COUNT(*) FILTER (WHERE status = 'in_chair')::int AS in_chair,
         COUNT(*) FILTER (WHERE status IN ('done', 'finished'))::int AS done
       FROM visits
       WHERE (arrived_at AT TIME ZONE $1)::date = $2::date`,
      [CLINIC_TIME_ZONE, today],
    ),
    pool.query<{
      pending_diag: string | number;
      pending_plan: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE COALESCE(w.diagnosis_approved, FALSE) = FALSE)::int AS pending_diag,
         COUNT(*) FILTER (WHERE COALESCE(w.plan_approved, FALSE) = FALSE)::int AS pending_plan
       FROM ortho_cases c
       LEFT JOIN ortho_case_workspaces w ON w.case_id = c.id
       WHERE c.status IN ('active', 'retention')`,
    ),
    pool.query<{ draft_count: string | number }>(
      `SELECT COUNT(*)::int AS draft_count
       FROM ortho_adjustments a
       JOIN ortho_cases c ON c.id = a.case_id
       LEFT JOIN ortho_adjustment_locks l ON l.adjustment_id = a.id
       WHERE c.status IN ('active', 'retention')
         AND COALESCE(l.locked, FALSE) = FALSE`,
    ),
  ]);

  const v = visitsRes.rows[0];
  const o = orthoRes.rows[0];
  const d = draftAdjRes.rows[0];
  return {
    todayDate: today,
    todayVisitsTotal: Number(v?.total ?? 0),
    waitingCount: Number(v?.waiting ?? 0),
    inChairCount: Number(v?.in_chair ?? 0),
    doneCount: Number(v?.done ?? 0),
    pendingDiagnosisApprovals: Number(o?.pending_diag ?? 0),
    pendingPlanApprovals: Number(o?.pending_plan ?? 0),
    pendingDraftSessions: Number(d?.draft_count ?? 0),
  };
}

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (session.role !== "admin") {
    return NextResponse.json(
      { message: "استعراض سجل مساعد التقويم محصور بالمالك الموثّق أو مسؤول الصلاحيات." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseAiChat"))) {
    return staffRolePermissionDenied(session.role, "canUseAiChat");
  }

  const perms = await resolveSessionOrthoPermissions(session);
  if (!perms.isOwner && !perms.permissions["ortho.settings.manage"]) {
    return NextResponse.json(
      { message: "استعراض سجل استخدام مساعد التقويم محصور بالمالك الموثّق أو مسؤول الصلاحيات." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  await ensureSchema();
  const logs = await listAqlanAiUsageLogs(60);

  return NextResponse.json(
    {
      assistantName: OFFICIAL_ASSISTANT_NAME,
      mode: "local_deterministic",
      providerId: "local",
      internalAiEnabled: true,
      externalAiEnabled: false,
      externalAiForbidden: true,
      logs,
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "استخدام مساعد التقويم المحلي محصور بالكادر السريري المصرّح له." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseAiChat"))) {
    return staffRolePermissionDenied(session.role, "canUseAiChat");
  }

  const perms = await resolveSessionOrthoPermissions(session);
  if (!perms.isOwner && (!perms.permissions["ortho.module.access"] || !perms.permissions["ortho.ai.use"])) {
    return NextResponse.json(
      { message: "استخدام مساعد التقويم المحلي غير مفعّل لحسابك." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  interface LocalOrthoAiRequestBody {
    mode?: string;
    provider?: string;
    providerId?: string;
    external?: boolean;
    action?:
      | "completeness_audit"
      | "data_conflict_check"
      | "patient_search"
      | "navigation_helper"
      | "report_draft_helper"
      | "scientific_library"
      | "templates"
      | "admin_tasks"
      | "general_education";
    caseId?: number;
    patientId?: string;
    query?: string;
    language?: "ar" | "en";
  }

  let body: LocalOrthoAiRequestBody;
  try {
    body = await readJsonBody<LocalOrthoAiRequestBody>(request, AI_CHAT_BODY_LIMIT_BYTES);
  } catch (error) {
    return (
      bodyErrorResponse(error) ??
      NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS })
    );
  }

  const language = body.language === "en" ? "en" : "ar";

  // HARD REJECTION: external / cloud AI is strictly forbidden in Mini!
  const requestedExternal =
    (typeof body.mode === "string" && body.mode.trim() !== "" && body.mode.trim() !== "local_deterministic") ||
    (typeof body.provider === "string" && body.provider.trim() !== "" && body.provider.trim() !== "local") ||
    (typeof body.providerId === "string" && body.providerId.trim() !== "" && body.providerId.trim() !== "local") ||
    body.external === true ||
    body.action === "general_education";

  if (requestedExternal) {
    return NextResponse.json(
      {
        code: "external_ai_forbidden",
        message:
          language === "ar"
            ? "ممنوع إرسال بيانات أو صور المرضى إلى أي ذكاء اصطناعي خارجي أو سحابي. هذا المسار مقتصر حصريًا على المساعد المحلي الحتمي."
            : "External or cloud AI mode is strictly forbidden. Only local deterministic mode is permitted.",
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const mode = "local_deterministic" as const;
  const action = body.action || "completeness_audit";

  await ensureSchema();
  await ensureOrthoWorkspaceSchema();

  const usageWindow = await countActorAiUsageWindow(session.username, 60);
  if (usageWindow.requestCount >= MAX_LOCAL_REQUESTS_PER_HOUR || usageWindow.totalTokens >= MAX_TOKENS_PER_HOUR) {
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      status: "rate_limited",
      summary: `Quota exceeded (${usageWindow.requestCount} reqs in 60m)`,
    });
    return NextResponse.json(
      {
        message:
          language === "ar"
            ? "تم تجاوز الحد المسموح لاستخدام المساعد المحلي خلال الساعة الحالية."
            : "Local AI Assistant hourly rate quota exceeded.",
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  let numericCaseId = Number(body.caseId);
  if ((!Number.isInteger(numericCaseId) || numericCaseId <= 0) && typeof body.patientId === "string") {
    const m = /ortho-case-(\d+)/.exec(body.patientId);
    if (m) numericCaseId = Number(m[1]);
  }

  const baseEnvelope = {
    assistantName: OFFICIAL_ASSISTANT_NAME,
    mode,
    providerId: "local" as const,
    draftOnly: true as const,
    autoApproved: false as const,
    externalAiEnabled: false as const,
  };

  if (action === "scientific_library") {
    const q = (body.query || "").trim().toLowerCase();
    const references = q
      ? ORTHO_SCIENTIFIC_LIBRARY.filter(
          (r) =>
            r.titleAr.toLowerCase().includes(q) ||
            r.titleEn.toLowerCase().includes(q) ||
            r.authors.toLowerCase().includes(q) ||
            r.source.toLowerCase().includes(q) ||
            r.summaryAr.toLowerCase().includes(q) ||
            r.summaryEn.toLowerCase().includes(q) ||
            r.clinicalIndicationsAr.toLowerCase().includes(q),
        )
      : [...ORTHO_SCIENTIFIC_LIBRARY];
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      summary: `Scientific query (${references.length} hits)`,
    });
    await recordAudit({
      action: "ortho.ai.local_assist",
      entity: "ortho_ai",
      entityId: "local_deterministic",
      details: { action, hits: references.length },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ ...baseEnvelope, action, references }, { headers: NO_STORE_HEADERS });
  }

  if (action === "templates") {
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      summary: `Loaded ${AQLAN_LOCAL_TEMPLATES.length} local templates`,
    });
    await recordAudit({
      action: "ortho.ai.local_assist",
      entity: "ortho_ai",
      entityId: "local_deterministic",
      details: { action, count: AQLAN_LOCAL_TEMPLATES.length },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ ...baseEnvelope, action, templates: AQLAN_LOCAL_TEMPLATES }, { headers: NO_STORE_HEADERS });
  }

  if (action === "navigation_helper") {
    const navTarget = resolveOrthoNavigationHelper(body.query || "", {
      canViewPatients: Boolean(perms.isOwner || (perms.permissions["ortho.module.access"] && !perms.blindEntryMode)),
      canViewAppointments: session.role === "admin" || session.role === "doctor",
      canViewFinance: Boolean(perms.isOwner || (session.role === "admin" && perms.permissions["ortho.finance.view"])),
      canManageSettings: Boolean(perms.isOwner || perms.permissions["ortho.settings.manage"]),
    });
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      summary: navTarget ? `Nav -> ${navTarget.href}` : "No authorized nav target",
    });
    await recordAudit({
      action: "ortho.ai.local_assist",
      entity: "ortho_ai",
      entityId: "local_deterministic",
      details: { action, target: navTarget?.href ?? null },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      { ...baseEnvelope, action, navigationTarget: navTarget ?? undefined },
      { headers: NO_STORE_HEADERS },
    );
  }

  if (action === "patient_search") {
    if (perms.blindEntryMode || (!perms.isOwner && !perms.permissions["ortho.data.read"])) {
      return NextResponse.json(
        { message: "البحث في سجلات حالات التقويم غير متاح بدون صلاحية القراءة." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    const q = (body.query || "").trim();
    if (!q || q.length < 2) {
      return NextResponse.json({ ...baseEnvelope, action, searchResults: [] }, { headers: NO_STORE_HEADERS });
    }
    const pool = getPool();
    const { rows } = await pool.query<{
      case_id: number;
      patient_id: number;
      full_name: string;
      patient_number: string | null;
      phase: string;
      status: string;
      doctor_name: string | null;
    }>(
      `SELECT c.id AS case_id,
              c.patient_id,
              p.full_name,
              p.patient_number,
              c.phase,
              c.status,
              pr.name AS doctor_name
       FROM ortho_cases c
       JOIN patients p ON p.id = c.patient_id
       LEFT JOIN parties pr ON pr.id = c.responsible_doctor_id
       WHERE p.full_name ILIKE $1
          OR COALESCE(p.patient_number, '') ILIKE $1
          OR CAST(c.id AS TEXT) = $2
       ORDER BY c.id DESC
       LIMIT 20`,
      [`%${q}%`, q.replace(/\D/g, "") || "-1"],
    );

    const authorizedResults: Array<{
      caseId: number;
      patientId: number;
      caseNumber: string;
      fullName: string;
      phase: string;
      status: string;
      href: string;
    }> = [];

    for (const r of rows) {
      if (!(await canAccessPatient(session, r.patient_id))) continue;
      const casePerms = await resolveSessionOrthoPermissions(session, {
        patientId: String(r.patient_id),
        caseId: String(r.case_id),
        caseNumber: r.patient_number ? `ORT-${r.patient_number}-${r.case_id}` : `ORT-${r.case_id}`,
        doctorName: r.doctor_name ?? undefined,
      });
      if (!casePerms.isOwner && (!casePerms.permissions["ortho.data.read"] || casePerms.blindEntryMode)) {
        continue;
      }
      authorizedResults.push({
        caseId: r.case_id,
        patientId: r.patient_id,
        caseNumber: r.patient_number ? `ORT-${r.patient_number}-${r.case_id}` : `ORT-${r.case_id}`,
        fullName: r.full_name,
        phase: r.phase,
        status: r.status,
        href: `/patients/${r.patient_id}?tab=ortho`,
      });
    }

    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      summary: `Authorized search (${authorizedResults.length} matches)`,
    });
    await recordAudit({
      action: "ortho.ai.local_assist",
      entity: "ortho_ai",
      entityId: "local_deterministic",
      details: { action, matches: authorizedResults.length },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ ...baseEnvelope, action, searchResults: authorizedResults }, { headers: NO_STORE_HEADERS });
  }

  if (action === "completeness_audit" || action === "data_conflict_check" || action === "report_draft_helper") {
    if (!Number.isInteger(numericCaseId) || numericCaseId <= 0) {
      return NextResponse.json(
        { message: "حدّد حالة التقويم أولًا لتنفيذ هذا الإجراء." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const data = await getHydratedOrthoWorkspace(numericCaseId);
    if (!data) {
      return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (!(await canAccessPatient(session, data.patient.id))) {
      return NextResponse.json(
        { message: "غير مصرّح لك بالوصول لهذه الحالة." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    const casePerms = await resolveSessionOrthoPermissions(session, {
      patientId: String(data.patient.id),
      caseId: String(numericCaseId),
      caseNumber: data.workspace.caseNumber,
      doctorName: data.orthoCase.responsibleDoctorName ?? undefined,
    });
    const canReadClinical =
      casePerms.isOwner || (Boolean(casePerms.permissions["ortho.data.read"]) && !casePerms.blindEntryMode);

    if (action === "data_conflict_check") {
      if (!canReadClinical) {
        return NextResponse.json(
          { message: "لا تملك صلاحية قراءة السجل لفحص التعارض." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      const conflictAudit = await detectWorkspaceDataConflicts(numericCaseId);
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "local-rules-v1",
        patientId: data.patient.id,
        caseId: numericCaseId,
        summary: `Conflicts=${conflictAudit.conflicts.length} (v${conflictAudit.version})`,
      });
      await recordAudit({
        action: "ortho.ai.local_assist",
        entity: "ortho_case",
        entityId: numericCaseId,
        details: { action, conflicts: conflictAudit.conflicts.length },
        actor: session.username,
        actorRole: session.role,
      });
      return NextResponse.json({ ...baseEnvelope, action, conflictAudit }, { headers: NO_STORE_HEADERS });
    }

    if (action === "report_draft_helper") {
      const reportOutline = buildReportPresentationDraftHelper(data.workspace, canReadClinical);
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "local-rules-v1",
        patientId: data.patient.id,
        caseId: numericCaseId,
        summary: `Draft report outline (${data.workspace.caseNumber})`,
      });
      await recordAudit({
        action: "ortho.ai.local_assist",
        entity: "ortho_case",
        entityId: numericCaseId,
        details: { action, draftOnly: true, autoApproved: false },
        actor: session.username,
        actorRole: session.role,
      });
      return NextResponse.json({ ...baseEnvelope, action, reportOutline }, { headers: NO_STORE_HEADERS });
    }

    const report = buildLocalCompletenessAudit(data.workspace, canReadClinical, DEFAULT_REQUIRED_VIEWS_T0);
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: "local-rules-v1",
      patientId: data.patient.id,
      caseId: numericCaseId,
      summary: `Completeness score ${report.scorePct}%`,
    });
    await recordAudit({
      action: "ortho.ai.local_assist",
      entity: "ortho_case",
      entityId: numericCaseId,
      details: { action, scorePct: report.scorePct, draftOnly: true, autoApproved: false },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ ...baseEnvelope, action, report }, { headers: NO_STORE_HEADERS });
  }

  // Default: admin_tasks summary
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const summary = await computeLiveAdminTasksSummary(today);
  await logAqlanAiUsage({
    actorUsername: session.username,
    actorRole: session.role,
    mode,
    action: "admin_tasks",
    modelName: "local-rules-v1",
    summary: `Visits=${summary.todayVisitsTotal}, PendingDiag=${summary.pendingDiagnosisApprovals}`,
  });
  await recordAudit({
    action: "ortho.ai.local_assist",
    entity: "ortho_ai",
    entityId: "local_deterministic",
    details: { action: "admin_tasks" },
    actor: session.username,
    actorRole: session.role,
  });
  return NextResponse.json({ ...baseEnvelope, action: "admin_tasks", summary }, { headers: NO_STORE_HEADERS });
}
