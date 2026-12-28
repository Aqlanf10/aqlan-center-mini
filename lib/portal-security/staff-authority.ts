import type { SessionPayload } from "../auth";
import { doctorOwnsPatient, ensureSchema, getPool } from "../db";
import { canAccessPatient } from "../patient-access";
import {
  canPerformOwnerOperation,
  hasStaffCapability,
  patientCapabilityConstraint,
  type ResolvedStaffAccess,
} from "../staff-capabilities";
import { reviewLegacyStaffCapabilities } from "../staff-capabilities-legacy";
import { inspectStaffPortalAuthority } from "../portal-staff-authority";
import type { PortalStaffAccess } from "./policy-and-tokens";

export interface EvaluatedPortalStaffAuthority {
  access: PortalStaffAccess;
  rawCanConfigureSettingsGrant: boolean;
  rawCanManageGrant: boolean;
  rawCanIssueActivationGrant: boolean | null;
  rawCanIssueResetGrant: boolean | null;
  rawCanChangeRecoveryPhoneGrant: boolean | null;
  rawCanPreviewGrant: boolean;
  rawCanManageAnnouncementsGrant: boolean;
  canManageStaffGrants: boolean;
  canonicalAccess: ResolvedStaffAccess | null;
  note: string | null;
  updatedAt: string | null;
}

export function isPortalClinicRole(role: string): boolean {
  return role === "admin" || role === "reception" || role === "doctor";
}

function emptyInactivePortalAccess(row: {
  id: number;
  username: string;
  display_name: string;
  role: string;
  is_active: boolean;
}): PortalStaffAccess {
  return {
    userId: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    isOwner: false,
    canConfigurePortalSettings: false,
    canManagePortal: false,
    canIssueActivation: false,
    canIssueReset: false,
    canChangeRecoveryPhone: false,
    canPreviewPortal: false,
    canManagePortalAnnouncements: false,
    canInspectRetainedMessages: false,
  };
}

export interface StaffGrantQueryRow {
  id: number;
  username: string;
  display_name: string;
  role: string;
  is_active: boolean;
  permissions: unknown;
  can_configure_portal_settings: boolean | null;
  can_manage_portal: boolean | null;
  can_issue_activation: boolean | null;
  can_issue_reset: boolean | null;
  can_change_recovery_phone: boolean | null;
  can_preview_portal: boolean | null;
  can_manage_portal_announcements: boolean | null;
  note: string | null;
  updated_at: Date | null;
}

export const STAFF_GRANT_SELECT_SQL = `SELECT u.id,
        u.username,
        u.display_name,
        u.role,
        u.is_active,
        u.permissions,
        g.can_configure_portal_settings,
        g.can_manage_portal,
        g.can_issue_activation,
        g.can_issue_reset,
        g.can_change_recovery_phone,
        g.can_preview_portal,
        g.can_manage_portal_announcements,
        g.note,
        g.updated_at
   FROM users u
   LEFT JOIN patient_portal_staff_grants g ON g.user_id = u.id`;

export async function evaluatePortalStaffAuthorityRow(
  row: StaffGrantQueryRow,
  session?: SessionPayload,
): Promise<EvaluatedPortalStaffAuthority> {
  const rawCanConfigureSettingsGrant = row.can_configure_portal_settings === true;
  const rawCanManageGrant = row.can_manage_portal === true;
  const rawCanIssueActivationGrant =
    typeof row.can_issue_activation === "boolean" ? row.can_issue_activation : null;
  const rawCanIssueResetGrant =
    typeof row.can_issue_reset === "boolean" ? row.can_issue_reset : null;
  const rawCanChangeRecoveryPhoneGrant =
    typeof row.can_change_recovery_phone === "boolean" ? row.can_change_recovery_phone : null;
  const rawCanPreviewGrant = row.can_preview_portal === true;
  const rawCanManageAnnouncementsGrant = row.can_manage_portal_announcements === true;
  const note = row.note ?? null;
  const updatedAt = row.updated_at ? row.updated_at.toISOString() : null;

  const baseRaw = {
    rawCanConfigureSettingsGrant,
    rawCanManageGrant,
    rawCanIssueActivationGrant,
    rawCanIssueResetGrant,
    rawCanChangeRecoveryPhoneGrant,
    rawCanPreviewGrant,
    rawCanManageAnnouncementsGrant,
    note,
    updatedAt,
  };

  if (!row.is_active) {
    return {
      access: emptyInactivePortalAccess(row),
      ...baseRaw,
      canManageStaffGrants: false,
      canonicalAccess: null,
    };
  }

  const inspection = await inspectStaffPortalAuthority(getPool(), row.id, "public", session);
  if (inspection.mode === "canonical") {
    const canonicalAccess = inspection.ownerAuthority?.access ?? null;
    if (!canonicalAccess || canonicalAccess.status !== "allowed") {
      return {
        access: emptyInactivePortalAccess(row),
        ...baseRaw,
        canManageStaffGrants: false,
        canonicalAccess: null,
      };
    }

    const isOwner =
      row.role === "admin" &&
      canPerformOwnerOperation(canonicalAccess, "settings.security.change");
    const canEditPatients = patientCapabilityConstraint(canonicalAccess, "edit").kind !== "none";
    const canViewAllPatients = patientCapabilityConstraint(canonicalAccess, "view").kind === "all";
    const canEditStaffPerms = hasStaffCapability(canonicalAccess, "staff.permissions.edit");

    // فصل صارم: المدير العادي لا يحصل على صلاحيات تعديل إعدادات البوابة أو المعاينة تلقائيًا؛
    // يتطلّب تفويضًا صريحًا من المالك المعتمد (`can_configure_portal_settings` / `can_preview_portal`).
    const canConfigurePortalSettings =
      row.role === "admin" &&
      (isOwner || (rawCanConfigureSettingsGrant && (canViewAllPatients || canEditStaffPerms)));
    const canManagePortal =
      isPortalClinicRole(row.role) && canEditPatients && (isOwner || rawCanManageGrant);
    const canIssueActivation =
      isPortalClinicRole(row.role) &&
      canEditPatients &&
      (isOwner || (rawCanIssueActivationGrant ?? rawCanManageGrant));
    const canIssueReset =
      isPortalClinicRole(row.role) &&
      canEditPatients &&
      (isOwner || (rawCanIssueResetGrant ?? rawCanManageGrant));
    const canChangeRecoveryPhone =
      isPortalClinicRole(row.role) &&
      canEditPatients &&
      (isOwner || (rawCanChangeRecoveryPhoneGrant ?? rawCanManageGrant));
    const canPreviewPortal =
      row.role === "admin" && canViewAllPatients && (isOwner || rawCanPreviewGrant);
    const canManagePortalAnnouncements =
      (row.role === "admin" || row.role === "reception") &&
      (isOwner || rawCanManageAnnouncementsGrant);
    const canInspectRetainedMessages = row.role === "admin" && canViewAllPatients;
    const canManageStaffGrants =
      row.role === "admin" && (isOwner || canEditStaffPerms || canConfigurePortalSettings);

    return {
      access: {
        userId: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        isActive: true,
        isOwner,
        canConfigurePortalSettings,
        canManagePortal,
        canIssueActivation,
        canIssueReset,
        canChangeRecoveryPhone,
        canPreviewPortal,
        canManagePortalAnnouncements,
        canInspectRetainedMessages,
      },
      ...baseRaw,
      canManageStaffGrants,
      canonicalAccess,
    };
  }

  // وضع التوافق القديم (قبل تفعيل مخطط السلطة القانونية): لا يُستنتج مالك من MIN(id) أو الدور أبدًا.
  const legacyReview = reviewLegacyStaffCapabilities(row.role, row.permissions);
  if (!legacyReview.ok) {
    return {
      access: emptyInactivePortalAccess(row),
      ...baseRaw,
      canManageStaffGrants: false,
      canonicalAccess: null,
    };
  }

  const review = legacyReview.value;
  const canEditPatients = review.patientEdit !== "none";
  const canViewAllPatients = review.patientRead === "all";
  const canEditStaffPerms = review.observedCapabilities["staff.permissions.edit"] === true;

  const parsedRawPermissions = (() => {
    if (!row.permissions) return null;
    if (typeof row.permissions === "object" && !Array.isArray(row.permissions)) {
      return row.permissions as Record<string, unknown>;
    }
    if (typeof row.permissions === "string") {
      try {
        const parsed = JSON.parse(row.permissions) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  })();
  const adminManageUsersRevoked =
    row.role === "admin" && parsedRawPermissions?.canManageUsers === false;

  const canConfigurePortalSettings =
    row.role === "admin" && rawCanConfigureSettingsGrant && canEditStaffPerms && !adminManageUsersRevoked;
  const canManagePortal =
    isPortalClinicRole(row.role) && canEditPatients && rawCanManageGrant;
  const canIssueActivation =
    isPortalClinicRole(row.role) &&
    canEditPatients &&
    (rawCanIssueActivationGrant ?? rawCanManageGrant);
  const canIssueReset =
    isPortalClinicRole(row.role) &&
    canEditPatients &&
    (rawCanIssueResetGrant ?? rawCanManageGrant);
  const canChangeRecoveryPhone =
    isPortalClinicRole(row.role) &&
    canEditPatients &&
    (rawCanChangeRecoveryPhoneGrant ?? rawCanManageGrant);
  const canPreviewPortal =
    row.role === "admin" && canViewAllPatients && rawCanPreviewGrant;
  const canManagePortalAnnouncements =
    (row.role === "admin" || row.role === "reception") && rawCanManageAnnouncementsGrant;
  const canInspectRetainedMessages = row.role === "admin" && canViewAllPatients;
  const canManageStaffGrants =
    row.role === "admin" && !adminManageUsersRevoked && (canEditStaffPerms || canConfigurePortalSettings);

  return {
    access: {
      userId: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      isActive: true,
      isOwner: false,
      canConfigurePortalSettings,
      canManagePortal,
      canIssueActivation,
      canIssueReset,
      canChangeRecoveryPhone,
      canPreviewPortal,
      canManagePortalAnnouncements,
      canInspectRetainedMessages,
    },
    ...baseRaw,
    canManageStaffGrants,
    canonicalAccess: null,
  };
}

export async function evaluatePortalStaffAuthority(
  userId: number,
  session?: SessionPayload,
): Promise<EvaluatedPortalStaffAuthority | null> {
  if (!Number.isInteger(userId) || userId <= 0) return null;
  await ensureSchema();
  const { rows } = await getPool().query<StaffGrantQueryRow>(
    `${STAFF_GRANT_SELECT_SQL}
      WHERE u.id = $1
      LIMIT 1`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return evaluatePortalStaffAuthorityRow(row, session);
}

export async function canStaffActOnPatientPortal(
  authority: EvaluatedPortalStaffAuthority,
  actorSession: SessionPayload,
  patientId: number,
  featureAllowed: boolean,
): Promise<boolean> {
  if (!authority.access.isActive || !featureAllowed) return false;
  if (!(await canAccessPatient(actorSession, patientId))) return false;
  if (authority.canonicalAccess) {
    const constraint = patientCapabilityConstraint(authority.canonicalAccess, "edit");
    if (constraint.kind === "none") return false;
    if (constraint.kind === "own") {
      return doctorOwnsPatient(constraint.clinicianPartyId, patientId);
    }
  }
  return true;
}

/**
 * استخراج صلاحيات الموظف الفعلية تجاه بوابة المريض:
 * - هوية المالك (`isOwner`) تُقرأ حصريًا من مصدر السلطة القانونية المعتمد (`lib/portal-staff-authority.ts`).
 * - فصل تام بين صلاحية ضبط إعدادات البوابة (`canConfigurePortalSettings`) وصلاحيات التشغيل (`canManagePortal`، `canIssueActivation`، `canIssueReset`، إلخ).
 * - «عرض بوابة المريض» و«ضبط إعدادات البوابة» لا يُمنحان لمدير إلا بقرار صريح من المالك المعتمد.
 */
export async function getPortalStaffAccess(
  userId: number,
  session?: SessionPayload,
): Promise<PortalStaffAccess | null> {
  const evaluated = await evaluatePortalStaffAuthority(userId, session);
  return evaluated ? evaluated.access : null;
}
