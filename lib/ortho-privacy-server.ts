import { staffActionVisible } from "./staff-access-types";
import { revalidateSessionInTransaction } from "./session";
import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { findUserByUsername, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { clinicalWorkspaceAccess, type OrthoFieldKey, type OrthoPermissionKey,
  type OrthoSectionKey, type ResolvedOrthoAccess } from "./ortho-privacy";

export const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
} as const;

export function orthoForbiddenResponse(message = "غير مصرّح لك بهذا الإجراء داخل وحدة التقويم.",
  extra: Record<string, unknown> = {}) {
  return NextResponse.json({ message, ...extra }, { status: 403, headers: NO_STORE_HEADERS });
}

interface OrthoRequirement {
  permission?: OrthoPermissionKey;
  anyOfPermissions?: readonly OrthoPermissionKey[];
  section?: OrthoSectionKey;
  field?: OrthoFieldKey;
}

export async function evaluateOrthoPermission(session: SessionPayload, requirement: OrthoRequirement,
  context: { patientId?: number | null; orthoCaseId?: number | null }, client?: DbClient):
  Promise<{ allowed: boolean; access: ResolvedOrthoAccess | null; reason: string }> {
  const denied = (reason: string) => ({ allowed: false, access: null, reason });
  try {
    if (session.expiresAt <= Date.now()) {
      return denied("clinical_session_required");
    }
    if (client) {
      const fresh = await revalidateSessionInTransaction(session, client);
      if (!fresh || fresh.role !== session.role) return denied("inactive_or_missing_user");
      session = fresh;
    }
    if (session.role !== "admin" && session.role !== "doctor") return denied("clinical_session_required");
    const staff = await findUserByUsername(session.username, client);
    if (!staff?.isActive || staff.id !== session.userId || staff.role !== session.role || !staff.permissions) {
      return denied("inactive_or_missing_user");
    }
    if (context.patientId && !await canAccessPatient(session, context.patientId, undefined, client)) {
      return denied("patient_scope_denied");
    }
    const access = clinicalWorkspaceAccess(session.role, {
      ...staff.permissions,
      canViewXrays: staff.permissions.canViewXrays && staffActionVisible(session, "clinical.documents.view", true),
      canUploadXrays: staff.permissions.canUploadXrays && staffActionVisible(session, "clinical.documents.upload", true),
    }, staffActionVisible(session, "clinical.chart.view", true));
    const canPrepare = staffActionVisible(session, "ortho.presentation.create", true);
    access.permissions["presentation.create"] = canPrepare;
    access.permissions["reports.print"] = canPrepare && staffActionVisible(session, "ortho.report.print", true);
    access.permissions["reports.export"] = canPrepare && staffActionVisible(session, "ortho.report.export", true);
    if ((requirement.permission && !access.permissions[requirement.permission])
      || (requirement.anyOfPermissions && !requirement.anyOfPermissions.some(key => access.permissions[key]))
      || (requirement.section && !access.sections[requirement.section])
      || (requirement.field && !access.fields[requirement.field])) return denied("clinical_permission_denied");
    return { allowed: true, access, reason: "ok" };
  } catch {
    return denied("permission_lookup_failed");
  }
}
