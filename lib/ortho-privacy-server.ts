import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { findUserByUsername, getPool, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { resolveEffectiveStaffAccess } from "./effective-staff-access";
import {
  clinicalWorkspaceAccess,
  type OrthoFieldKey,
  type OrthoPermissionKey,
  type OrthoSectionKey,
  type ResolvedOrthoAccess,
} from "./ortho-privacy";
import {
  evaluateOwnerForOrthoPrivacy,
  listActiveOrthoRules,
  logOrthoPrivacyAudit,
  type OrthoPrivacyQueryable,
} from "./ortho-privacy-db";
import {
  hasExplicitOrthoDeny,
  type OrthoEvalContext,
  type OrthoPermissionKey as ClassicOrthoPermissionKey,
  type OrthoPermissionRule,
} from "./orthocore/orthoPermissions";

export const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
} as const;

export function orthoForbiddenResponse(
  message = "غير مصرّح لك بهذا الإجراء داخل وحدة التقويم.",
  extra: Record<string, unknown> = {},
) {
  return NextResponse.json({ message, ...extra }, { status: 403, headers: NO_STORE_HEADERS });
}

interface OrthoRequirement {
  permission?: OrthoPermissionKey;
  anyOfPermissions?: readonly OrthoPermissionKey[];
  section?: OrthoSectionKey;
  field?: OrthoFieldKey;
  operation?: string;
}

const MINI_PERM_TO_CLASSIC_KEY: Record<OrthoPermissionKey, ClassicOrthoPermissionKey> = {
  "module.visible": "ortho.module.access",
  "records.read": "ortho.data.read",
  "records.create": "ortho.data.create",
  "records.edit": "ortho.data.edit",
  "records.blind_create": "ortho.data.blind_create",
  "records.delete": "ortho.data.delete",
  "records.reopen": "ortho.records.reopen_approved",
  "photos.view": "ortho.media.view",
  "photos.edit": "ortho.photo.edit",
  "photos.upload": "ortho.photo.upload",
  "photos.download": "ortho.photo.download",
  "photos.capture": "ortho.photo.capture",
  "reports.export": "ortho.report.export",
  "reports.print": "ortho.report.print",
  "presentation.create": "ortho.presentation.create",
  "diagnosis.approve": "ortho.diagnosis.approve",
  "plan.approve": "ortho.plan.approve",
  "sessions.record": "ortho.adjustments.record",
  "sessions.approve": "ortho.adjustments.approve",
  "cast_drafts.edit": "ortho.measurement.perform",
  "measurements.perform": "ortho.measurement.perform",
  "measurements.edit": "ortho.measurement.edit",
  "measurements.approve": "ortho.measurement.approve",
  "ceph.approve": "ortho.measurement.approve",
  "finance.view": "ortho.finance.view",
};

const MINI_SECTION_TO_CLASSIC: Record<
  OrthoSectionKey,
  { tabKey: ClassicOrthoPermissionKey; sectionName: string; tabName: string }
> = {
  followup: { tabKey: "ortho.tab.dashboard", sectionName: "followup", tabName: "dashboard" },
  overview: { tabKey: "ortho.tab.overview", sectionName: "overview", tabName: "overview" },
  medical_history: { tabKey: "ortho.tab.questionnaire", sectionName: "medical_history", tabName: "questionnaire" },
  exam: { tabKey: "ortho.tab.exam", sectionName: "exam", tabName: "exam" },
  media: { tabKey: "ortho.tab.media", sectionName: "media", tabName: "media" },
  photo_analysis: { tabKey: "ortho.tab.photos", sectionName: "measurements", tabName: "photos" },
  ceph: { tabKey: "ortho.tab.ceph", sectionName: "measurements", tabName: "ceph" },
  model3d: { tabKey: "ortho.tab.models3d", sectionName: "measurements", tabName: "models3d" },
  measurements: { tabKey: "ortho.tab.analysis", sectionName: "measurements", tabName: "analysis" },
  cast_drafts: { tabKey: "ortho.tab.cast_analysis", sectionName: "measurements", tabName: "cast_analysis" },
  frontal_drafts: { tabKey: "ortho.tab.photos", sectionName: "measurements", tabName: "photos" },
  diagnosis: { tabKey: "ortho.tab.diagnosis", sectionName: "diagnosis", tabName: "diagnosis" },
  plan: { tabKey: "ortho.tab.plan", sectionName: "treatment_plan", tabName: "plan" },
  appliances: { tabKey: "ortho.tab.plan", sectionName: "treatment_plan", tabName: "plan" },
  sessions: { tabKey: "ortho.tab.sessions", sectionName: "sessions", tabName: "sessions" },
  retention: { tabKey: "ortho.tab.retention", sectionName: "retention", tabName: "retention" },
  reports: { tabKey: "ortho.tab.reports", sectionName: "reports", tabName: "reports" },
};

const MINI_FIELD_TO_CLASSIC: Record<OrthoFieldKey, { fieldName: string; key: ClassicOrthoPermissionKey }> = {
  medicalHistory: { fieldName: "medical_history", key: "ortho.data.read" },
  clinicalNotes: { fieldName: "clinical_exam", key: "ortho.data.read" },
  previousPhotos: { fieldName: "media", key: "ortho.media.view" },
  financialBalances: { fieldName: "finance", key: "ortho.finance.view" },
  internalNotes: { fieldName: "reports", key: "ortho.data.read" },
  identityFields: { fieldName: "demographics_contact", key: "ortho.data.read" },
};

function applyNarrowingOnly0095Rules(
  base: ResolvedOrthoAccess,
  rules: readonly OrthoPermissionRule[],
  ctx: OrthoEvalContext,
): ResolvedOrthoAccess {
  // Narrowing-only invariant: 0095 DB rules can ONLY turn `true` -> `false`, NEVER `false` -> `true`.
  const next: ResolvedOrthoAccess = {
    isOwner: ctx.isOwner === true,
    moduleVisible: base.moduleVisible,
    permissions: { ...base.permissions },
    sections: { ...base.sections },
    fields: { ...base.fields },
  };
  if (ctx.isOwner === true || rules.length === 0) return next;

  const isDenied = (perm: ClassicOrthoPermissionKey, extra?: Partial<OrthoEvalContext>) =>
    hasExplicitOrthoDeny(rules, perm, extra ? { ...ctx, ...extra } : ctx).denied;

  if (isDenied("ortho.module.access")) {
    next.moduleVisible = false;
    for (const k of Object.keys(next.permissions) as OrthoPermissionKey[]) next.permissions[k] = false;
    for (const k of Object.keys(next.sections) as OrthoSectionKey[]) next.sections[k] = false;
    for (const k of Object.keys(next.fields) as OrthoFieldKey[]) next.fields[k] = false;
    return next;
  }

  for (const k of Object.keys(next.permissions) as OrthoPermissionKey[]) {
    if (!next.permissions[k]) continue;
    const classicKey = MINI_PERM_TO_CLASSIC_KEY[k];
    if (isDenied(classicKey)) {
      next.permissions[k] = false;
    }
  }

  for (const s of Object.keys(next.sections) as OrthoSectionKey[]) {
    if (!next.sections[s]) continue;
    const map = MINI_SECTION_TO_CLASSIC[s];
    if (
      isDenied(map.tabKey, { section: map.sectionName, tab: map.tabName }) ||
      isDenied("ortho.data.read", { section: map.sectionName, tab: map.tabName })
    ) {
      next.sections[s] = false;
    }
  }

  for (const f of Object.keys(next.fields) as OrthoFieldKey[]) {
    if (!next.fields[f]) continue;
    const map = MINI_FIELD_TO_CLASSIC[f];
    if (
      isDenied(map.key, { field: map.fieldName }) ||
      isDenied("ortho.data.read", { field: f })
    ) {
      next.fields[f] = false;
    }
  }

  // Keep linked photo/media fields consistent when media view is explicitly denied
  if (!next.permissions["photos.view"]) {
    next.permissions["photos.download"] = false;
    next.sections.media = false;
    next.fields.previousPhotos = false;
  }
  if (!next.permissions["finance.view"]) {
    next.fields.financialBalances = false;
  }
  if (!next.permissions["records.read"]) {
    next.sections.overview = false;
    next.sections.medical_history = false;
    next.sections.exam = false;
    next.sections.diagnosis = false;
    next.sections.plan = false;
    next.sections.retention = false;
    next.sections.reports = false;
  }

  return next;
}

async function resolveCaseContextMetadata(
  orthoCaseId: number | null | undefined,
  client?: DbClient,
): Promise<{ caseNumber?: string; doctorName?: string }> {
  if (!orthoCaseId || !Number.isInteger(orthoCaseId) || orthoCaseId <= 0) return {};
  try {
    const db = (client ?? getPool()) as OrthoPrivacyQueryable;
    const { rows } = await db.query<{
      id: number;
      patient_number: string | null;
      doctor_name: string | null;
    }>(
      `SELECT c.id, p.patient_number, pr.name AS doctor_name
         FROM ortho_cases c
         JOIN patients p ON p.id = c.patient_id
         LEFT JOIN parties pr ON pr.id = c.responsible_doctor_id
        WHERE c.id = $1
        LIMIT 1`,
      [orthoCaseId],
    );
    const row = rows[0];
    if (!row) return { caseNumber: String(orthoCaseId) };
    return {
      caseNumber: row.patient_number ? `ORT-${row.patient_number}-${row.id}` : `ORT-${row.id}`,
      doctorName: row.doctor_name ?? undefined,
    };
  } catch {
    return { caseNumber: String(orthoCaseId) };
  }
}

export async function evaluateOrthoPermission(
  session: SessionPayload,
  requirement: OrthoRequirement,
  context: {
    patientId?: number | null;
    orthoCaseId?: number | null;
    caseNumber?: string | null;
    doctorName?: string | null;
    branchId?: string | null;
    section?: string | null;
    tab?: string | null;
    field?: string | null;
    operation?: string | null;
  },
  client?: DbClient,
): Promise<{ allowed: boolean; access: ResolvedOrthoAccess | null; reason: string }> {
  const denied = (reason: string) => ({ allowed: false, access: null, reason });
  try {
    if (session.expiresAt <= Date.now() || (session.role !== "admin" && session.role !== "doctor")) {
      return denied("clinical_session_required");
    }
    const staff = await findUserByUsername(session.username, client);
    if (!staff?.isActive || staff.id !== session.userId || staff.role !== session.role || !staff.permissions) {
      return denied("inactive_or_missing_user");
    }
    if (context.patientId && !(await canAccessPatient(session, context.patientId, undefined, client))) {
      return denied("patient_scope_denied");
    }

    // Integrate narrowing-only 0095 DB rules on top of Mini's clinical baseline.
    const [rules, ownerAuth, caseMeta] = await Promise.all([
      listActiveOrthoRules(client as OrthoPrivacyQueryable | undefined),
      evaluateOwnerForOrthoPrivacy(session, client),
      context.orthoCaseId && !context.caseNumber
        ? resolveCaseContextMetadata(context.orthoCaseId, client)
        : Promise.resolve({} as { caseNumber?: string; doctorName?: string }),
    ]);

    const { effectivePermissions } = resolveEffectiveStaffAccess(staff, session.role, ownerAuth.isOwner);
    if (effectivePermissions.canViewPatients === false) return denied("patient_scope_denied");
    // Overlay current delegable grants on the legacy clinical limits; never turn a
    // role default into an unrevocable admin grant, or bypass the 0095 narrowing.
    const baseAccess = clinicalWorkspaceAccess(session.role, { ...staff.permissions, ...effectivePermissions, canRecordOrthoAdjustment: effectivePermissions.canRecordOrthoAdjustment });

    const evalCtx: OrthoEvalContext = {
      userId: String(session.userId),
      username: session.username,
      role: session.role,
      isOwner: ownerAuth.isOwner,
      branch: context.branchId ?? staff.branch ?? undefined,
      doctorName: context.doctorName ?? caseMeta.doctorName ?? undefined,
      patientId: context.patientId ? String(context.patientId) : undefined,
      caseNumber: context.caseNumber ?? caseMeta.caseNumber ?? (context.orthoCaseId ? String(context.orthoCaseId) : undefined),
      section: context.section ?? requirement.section ?? undefined,
      tab: context.tab ?? undefined,
      field: context.field ?? requirement.field ?? undefined,
      operation: context.operation ?? requirement.operation ?? undefined,
    };

    const access = applyNarrowingOnly0095Rules(baseAccess, rules, evalCtx);

    // Also check direct case-id matching if rule targeted numeric case id string
    const effectiveAccess =
      context.orthoCaseId && evalCtx.caseNumber && evalCtx.caseNumber !== String(context.orthoCaseId)
        ? applyNarrowingOnly0095Rules(access, rules, { ...evalCtx, caseNumber: String(context.orthoCaseId) })
        : access;

    const baseRequirementOk =
      (!requirement.permission || baseAccess.permissions[requirement.permission]) &&
      (!requirement.anyOfPermissions || requirement.anyOfPermissions.some((key) => baseAccess.permissions[key])) &&
      (!requirement.section || baseAccess.sections[requirement.section]) &&
      (!requirement.field || baseAccess.fields[requirement.field]);

    const narrowedRequirementOk =
      effectiveAccess.moduleVisible &&
      (!requirement.permission || effectiveAccess.permissions[requirement.permission]) &&
      (!requirement.anyOfPermissions ||
        requirement.anyOfPermissions.some((key) => effectiveAccess.permissions[key])) &&
      (!requirement.section || effectiveAccess.sections[requirement.section]) &&
      (!requirement.field || effectiveAccess.fields[requirement.field]);

    if (!narrowedRequirementOk) {
      if (baseRequirementOk && !client) {
        const permKey = requirement.permission
          ? MINI_PERM_TO_CLASSIC_KEY[requirement.permission]
          : requirement.anyOfPermissions?.[0]
            ? MINI_PERM_TO_CLASSIC_KEY[requirement.anyOfPermissions[0]]
            : "ortho.module.access";
        await logOrthoPrivacyAudit({
          actorId: String(session.userId),
          actorName: session.username,
          actorRole: session.role,
          action: "DENIED_ACCESS",
          permissionKey: permKey,
          scopeType: context.orthoCaseId ? "case" : context.patientId ? "patient" : "global",
          scopeValue: context.orthoCaseId
            ? String(context.orthoCaseId)
            : context.patientId
              ? String(context.patientId)
              : null,
          details: "Narrowed and denied by 0095 ortho privacy rule",
        }).catch(() => {});
      }
      return denied(baseRequirementOk ? "ortho_privacy_rule_denied" : "clinical_permission_denied");
    }

    return { allowed: true, access: effectiveAccess, reason: "ok" };
  } catch {
    return denied("permission_lookup_failed");
  }
}
