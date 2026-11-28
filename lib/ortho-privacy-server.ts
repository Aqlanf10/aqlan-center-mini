import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import * as db from "./db";
import type { DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import {
  buildDefaultOrthoPrivacyPolicy,
  resolveOrthoAccess,
  type OrthoAccessContext,
  type OrthoFieldKey,
  type OrthoPermissionKey,
  type OrthoPrivacyPolicyDocument,
  type OrthoSectionKey,
  type OrthoSubject,
  type ResolvedOrthoAccess,
} from "./ortho-privacy";

export const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
} as const;

export function withNoStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", NO_STORE_HEADERS["Cache-Control"]);
  response.headers.set("Pragma", NO_STORE_HEADERS.Pragma);
  return response;
}

export function orthoForbiddenResponse(
  message = "غير مصرّح لك بهذا الإجراء داخل وحدة التقويم.",
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ message, ...extra }, { status: 403, headers: NO_STORE_HEADERS });
}

export async function loadOrthoPrivacyPolicy(): Promise<OrthoPrivacyPolicyDocument> {
  // This staging application has no verified owner-binding or policy-editing facility.
  return buildDefaultOrthoPrivacyPolicy(null);
}

export interface LoadedOrthoSubjectWithCentralPermissions {
  subject: OrthoSubject;
  centralPermissions: {
    canViewXrays?: boolean;
    canUploadXrays?: boolean;
    canEditPlans?: boolean;
    canViewAllPatients?: boolean;
    canViewPatientPayments?: boolean;
  } | null;
}

export async function loadOrthoSubjectWithCentral(
  session: SessionPayload,
  client?: DbClient,
): Promise<LoadedOrthoSubjectWithCentralPermissions | null> {
  if (!session || (typeof session.expiresAt === "number" && session.expiresAt < Date.now())) return null;

  const user = client
    ? await db.findUserByUsername(session.username, client).catch(() => null)
    : await db.findUserByUsername(session.username).catch(() => null);

  if (!user || !user.isActive || user.id !== session.userId || user.role !== session.role) return null;

  return {
    subject: {
      userId: user.id,
      username: user.username,
      role: user.role,
      isActive: user.isActive,
      branch: user.branch ?? null,
      partyId: user.partyId ?? null,
      isOwner: false,
    },
    centralPermissions: user.permissions ?? null,
  };
}

function applyCentralDenyOverrides(
  access: ResolvedOrthoAccess,
  subject: OrthoSubject,
  central: LoadedOrthoSubjectWithCentralPermissions["centralPermissions"],
): ResolvedOrthoAccess {
  const permissions = { ...access.permissions };
  const sections = { ...access.sections };
  const fields = { ...access.fields };
  permissions["ai.use"] = false;
  sections.ai_assistant = false;

  // Reception never views clinical intraoral/facial photos or approves clinical records (§15)
  if (subject.role === "reception") {
    permissions["photos.view"] = false;
    permissions["photos.download"] = false;
    permissions["photos.edit"] = false;
    permissions["measurements.approve"] = false;
    permissions["diagnosis.approve"] = false;
    permissions["plan.approve"] = false;
    permissions["sessions.approve"] = false;
    permissions["records.reopen"] = false;
    fields.previousPhotos = false;
    fields.medicalHistory = false;
    fields.clinicalNotes = false;
    sections.media = false;
    sections.ceph = false;
    sections.photo_analysis = false;
  }

  // Central doctor/staff permission denies override any ortho allow (Deny > Allow)
  if (central?.canViewXrays === false) {
    permissions["photos.view"] = false;
    permissions["photos.download"] = false;
    fields.previousPhotos = false;
  }
  if (central?.canUploadXrays === false) {
    permissions["photos.upload"] = false;
    permissions["photos.capture"] = false;
    permissions["photos.edit"] = false;
  }
  if (central?.canEditPlans === false) {
    permissions["plan.approve"] = false;
  }
  if (subject.role === "doctor" && central?.canViewPatientPayments !== true) {
    permissions["finance.view"] = false;
    fields.financialBalances = false;
  }

  return {
    ...access,
    permissions,
    sections,
    fields,
  };
}

export interface OrthoRequirement {
  permission?: OrthoPermissionKey;
  anyOfPermissions?: readonly OrthoPermissionKey[];
  section?: OrthoSectionKey;
  field?: OrthoFieldKey;
}

export interface OrthoAccessEvaluation {
  allowed: boolean;
  subject: OrthoSubject | null;
  policy: OrthoPrivacyPolicyDocument | null;
  access: ResolvedOrthoAccess | null;
  reason: string;
}

export function checkOrthoRequirement(
  access: ResolvedOrthoAccess,
  requirement: OrthoRequirement = {},
): { allowed: boolean; reason: string } {
  if (!access.moduleVisible) return { allowed: false, reason: "module_hidden" };
  if (requirement.permission && !access.permissions[requirement.permission]) {
    return { allowed: false, reason: `missing_permission:${requirement.permission}` };
  }
  if (
    requirement.anyOfPermissions &&
    requirement.anyOfPermissions.length > 0 &&
    !requirement.anyOfPermissions.some((perm) => access.permissions[perm])
  ) {
    return { allowed: false, reason: `missing_any_permission:${requirement.anyOfPermissions.join(",")}` };
  }
  if (requirement.section && !access.sections[requirement.section]) {
    return { allowed: false, reason: `section_denied:${requirement.section}` };
  }
  if (requirement.field && !access.fields[requirement.field]) {
    return { allowed: false, reason: `field_denied:${requirement.field}` };
  }
  return { allowed: true, reason: "ok" };
}

export async function evaluateOrthoPermission(
  session: SessionPayload,
  requirement: OrthoRequirement = {},
  context: OrthoAccessContext = {},
  client?: DbClient,
): Promise<OrthoAccessEvaluation> {
  try {
    const policy = await loadOrthoPrivacyPolicy();
    const loaded = await loadOrthoSubjectWithCentral(session, client);
    if (!loaded) {
      return { allowed: false, subject: null, policy, access: null, reason: "inactive_or_missing_user" };
    }
    const { subject, centralPermissions } = loaded;

    // Enforce central patient ownership scope for patient-scoped requests
    if (context.patientId && context.patientId > 0) {
      const inPatientScope = await canAccessPatient(session, context.patientId, undefined, client).catch(() => false);
      if (!inPatientScope) {
        return { allowed: false, subject, policy, access: null, reason: "patient_scope_denied" };
      }
    }

    const baseAccess = resolveOrthoAccess(policy, subject, context, Date.now());
    const access = applyCentralDenyOverrides(baseAccess, subject, centralPermissions);
    const verdict = checkOrthoRequirement(access, requirement);
    return { allowed: verdict.allowed, subject, policy, access, reason: verdict.reason };
  } catch {
    return { allowed: false, subject: null, policy: null, access: null, reason: "fail_closed_error" };
  }
}
