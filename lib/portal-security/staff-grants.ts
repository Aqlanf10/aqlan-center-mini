import type { SessionPayload } from "../auth";
import { ensureSchema, getPool, recordAudit } from "../db";
import {
  evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig,
} from "../owner-proof-runtime";
import {
  STAFF_GRANT_SELECT_SQL,
  evaluatePortalStaffAuthority,
  evaluatePortalStaffAuthorityRow,
  isPortalClinicRole,
  type StaffGrantQueryRow,
} from "./staff-authority";

export interface PortalStaffGrantRow {
  userId: number;
  username: string;
  displayName: string;
  role: string;
  isActive: boolean;
  isOwner: boolean;
  canConfigurePortalSettings: boolean;
  canManagePortal: boolean;
  canIssueActivation: boolean;
  canIssueReset: boolean;
  canChangeRecoveryPhone: boolean;
  canPreviewPortal: boolean;
  canManagePortalAnnouncements: boolean;
  canInspectRetainedMessages: boolean;
  note: string | null;
  updatedAt: string | null;
}

export async function listPortalStaffGrants(
  actorSession?: SessionPayload,
): Promise<PortalStaffGrantRow[]> {
  await ensureSchema();
  let boundOwnerUserId: number | null = null;
  if (actorSession && resolveOwnerProofConfig().kind !== "unconfigured") {
    try {
      const ownerProof = await evaluateOwnerAuthorityForSession(actorSession);
      if (ownerProof.proofState === "active") {
        boundOwnerUserId = ownerProof.boundOwnerUserId;
      }
    } catch {
      boundOwnerUserId = null;
    }
  }

  const { rows } = await getPool().query<StaffGrantQueryRow>(
    `${STAFF_GRANT_SELECT_SQL}
      ORDER BY u.is_active DESC, u.id ASC`,
  );
  const evaluated = await Promise.all(
    rows.map((row) =>
      evaluatePortalStaffAuthorityRow(
        row,
        actorSession && actorSession.userId === row.id ? actorSession : undefined,
      ),
    ),
  );
  return evaluated.map((item) => {
    const isBoundOwnerRow =
      item.access.isOwner ||
      (item.access.isActive &&
        item.access.role === "admin" &&
        boundOwnerUserId !== null &&
        item.access.userId === boundOwnerUserId);
    return {
      userId: item.access.userId,
      username: item.access.username,
      displayName: item.access.displayName,
      role: item.access.role,
      isActive: item.access.isActive,
      isOwner: isBoundOwnerRow,
      canConfigurePortalSettings: isBoundOwnerRow ? true : item.access.canConfigurePortalSettings,
      canManagePortal: isBoundOwnerRow ? true : item.access.canManagePortal,
      canIssueActivation: isBoundOwnerRow ? true : item.access.canIssueActivation,
      canIssueReset: isBoundOwnerRow ? true : item.access.canIssueReset,
      canChangeRecoveryPhone: isBoundOwnerRow ? true : item.access.canChangeRecoveryPhone,
      canPreviewPortal: isBoundOwnerRow ? true : item.access.canPreviewPortal,
      canManagePortalAnnouncements: isBoundOwnerRow ? true : item.access.canManagePortalAnnouncements,
      canInspectRetainedMessages: isBoundOwnerRow ? true : item.access.canInspectRetainedMessages,
      note: item.note,
      updatedAt: item.updatedAt,
    };
  });
}

export async function updatePortalStaffGrant(input: {
  actorSession: SessionPayload;
  targetUserId: number;
  isOwner?: boolean;
  canConfigurePortalSettings?: boolean;
  canManagePortal: boolean;
  canIssueActivation?: boolean | null;
  canIssueReset?: boolean | null;
  canChangeRecoveryPhone?: boolean | null;
  canPreviewPortal: boolean;
  canManagePortalAnnouncements?: boolean;
  note?: string | null;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  let boundOwnerUserId: number | null = null;
  if (resolveOwnerProofConfig().kind !== "unconfigured") {
    const ownerProof = await evaluateOwnerAuthorityForSession(input.actorSession);
    if (ownerProof.proofState === "unreachable") {
      return {
        ok: false,
        status: 503,
        message: "خدمة إثبات هوية المالك غير متاحة حاليًا — تُحجب تعديلات صلاحيات البوابة لحين عودة الخدمة.",
      };
    }
    boundOwnerUserId = ownerProof.boundOwnerUserId;
  }

  const actorAuthority = await evaluatePortalStaffAuthority(
    input.actorSession.userId,
    input.actorSession,
  );
  if (!actorAuthority || !actorAuthority.access.isActive) {
    return { ok: false, status: 401, message: "انتهت الجلسة." };
  }
  const actorAccess = actorAuthority.access;
  if (
    actorAccess.role !== "admin" ||
    !actorAuthority.canManageStaffGrants ||
    (boundOwnerUserId !== null && !actorAccess.isOwner && !actorAccess.canConfigurePortalSettings)
  ) {
    return { ok: false, status: 403, message: "غير مصرّح لك بإدارة صلاحيات بوابة المريض." };
  }

  if (input.isOwner !== undefined) {
    return {
      ok: false,
      status: 403,
      message:
        "هوية مالك العيادة تُدار حصريًا عبر سجل سلطة الهوية القانونية المعتمد ولا تُعدَّل من جدول صلاحيات البوابة.",
    };
  }

  if (!actorAccess.isOwner && input.targetUserId === actorAccess.userId) {
    return {
      ok: false,
      status: 403,
      message: "لا يمكن لغير مالك العيادة المعتمد تعديل صلاحيات حسابه الشخصي على بوابة المريض.",
    };
  }

  const targetAuthority = await evaluatePortalStaffAuthority(
    input.targetUserId,
    input.targetUserId === input.actorSession.userId ? input.actorSession : undefined,
  );
  if (!targetAuthority) {
    return { ok: false, status: 404, message: "الموظف المطلوب غير موجود." };
  }
  const targetAccess = targetAuthority.access;
  const targetIsOwner =
    targetAccess.isOwner ||
    (boundOwnerUserId !== null && boundOwnerUserId === input.targetUserId);

  const requestedConfigureSettings =
    input.canConfigurePortalSettings !== undefined
      ? Boolean(input.canConfigurePortalSettings)
      : targetAuthority.rawCanConfigureSettingsGrant;

  // منح/سحب صلاحية «عرض بوابة المريض» أو «ضبط إعدادات البوابة» أو تعديل سجل المالك محصور بالمالك المعتمد وحده.
  if (!actorAccess.isOwner) {
    if (
      targetIsOwner ||
      Boolean(input.canPreviewPortal) !== targetAuthority.rawCanPreviewGrant ||
      Boolean(input.canPreviewPortal) !== targetAccess.canPreviewPortal
    ) {
      return {
        ok: false,
        status: 403,
        message: "منح أو تعديل صلاحية «عرض بوابة المريض» محصور بمالك العيادة المعتمد فقط.",
      };
    }
    if (
      requestedConfigureSettings !== targetAuthority.rawCanConfigureSettingsGrant ||
      requestedConfigureSettings !== targetAccess.canConfigurePortalSettings
    ) {
      return {
        ok: false,
        status: 403,
        message: "تفويض صلاحية «ضبط إعدادات وسياسات البوابة» لمدير آخر محصور بمالك العيادة المعتمد فقط.",
      };
    }
  }

  if (input.canPreviewPortal && targetAccess.role !== "admin") {
    return {
      ok: false,
      status: 400,
      message: "صلاحية «عرض بوابة المريض» تُمنح لحسابات الإدارة فقط.",
    };
  }

  if (requestedConfigureSettings && targetAccess.role !== "admin") {
    return {
      ok: false,
      status: 400,
      message: "صلاحية «ضبط إعدادات البوابة» تُمنح لحسابات الإدارة فقط بقرار المالك.",
    };
  }

  const anyPortalPatientOp =
    Boolean(input.canManagePortal) ||
    input.canIssueActivation === true ||
    input.canIssueReset === true ||
    input.canChangeRecoveryPhone === true;
  if (anyPortalPatientOp && !isPortalClinicRole(targetAccess.role)) {
    return {
      ok: false,
      status: 400,
      message: "صلاحية إدارة حسابات البوابة تُمنح لأدوار الإدارة أو الاستقبال أو الطبيب فقط.",
    };
  }

  const requestedManageAnnouncements =
    input.canManagePortalAnnouncements !== undefined
      ? Boolean(input.canManagePortalAnnouncements)
      : targetAuthority.rawCanManageAnnouncementsGrant;
  if (
    requestedManageAnnouncements &&
    targetAccess.role !== "admin" &&
    targetAccess.role !== "reception"
  ) {
    return {
      ok: false,
      status: 400,
      message: "صلاحية إدارة إعلانات البوابة تُمنح للإدارة أو الاستقبال فقط.",
    };
  }

  const cleanNote = typeof input.note === "string" ? input.note.trim().slice(0, 300) || null : null;
  const finalConfigure = targetIsOwner ? true : requestedConfigureSettings;
  const finalManage = targetIsOwner ? true : Boolean(input.canManagePortal);
  const finalIssueActivation = targetIsOwner
    ? true
    : input.canIssueActivation === undefined
      ? targetAuthority.rawCanIssueActivationGrant
      : input.canIssueActivation;
  const finalIssueReset = targetIsOwner
    ? true
    : input.canIssueReset === undefined
      ? targetAuthority.rawCanIssueResetGrant
      : input.canIssueReset;
  const finalChangePhone = targetIsOwner
    ? true
    : input.canChangeRecoveryPhone === undefined
      ? targetAuthority.rawCanChangeRecoveryPhoneGrant
      : input.canChangeRecoveryPhone;
  const finalPreview = targetIsOwner ? true : Boolean(input.canPreviewPortal);
  const finalAnnouncements = targetIsOwner ? true : requestedManageAnnouncements;

  await getPool().query(
    `INSERT INTO patient_portal_staff_grants (
       user_id,
       can_configure_portal_settings,
       can_manage_portal,
       can_issue_activation,
       can_issue_reset,
       can_change_recovery_phone,
       can_preview_portal,
       can_manage_portal_announcements,
       granted_by_user_id,
       note,
       updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       can_configure_portal_settings = EXCLUDED.can_configure_portal_settings,
       can_manage_portal = EXCLUDED.can_manage_portal,
       can_issue_activation = EXCLUDED.can_issue_activation,
       can_issue_reset = EXCLUDED.can_issue_reset,
       can_change_recovery_phone = EXCLUDED.can_change_recovery_phone,
       can_preview_portal = EXCLUDED.can_preview_portal,
       can_manage_portal_announcements = EXCLUDED.can_manage_portal_announcements,
       granted_by_user_id = EXCLUDED.granted_by_user_id,
       note = EXCLUDED.note,
       updated_at = NOW()`,
    [
      input.targetUserId,
      finalConfigure,
      finalManage,
      finalIssueActivation,
      finalIssueReset,
      finalChangePhone,
      finalPreview,
      finalAnnouncements,
      actorAccess.userId,
      cleanNote,
    ],
  );

  const refreshedTarget = await evaluatePortalStaffAuthority(
    input.targetUserId,
    input.targetUserId === input.actorSession.userId ? input.actorSession : undefined,
  );

  await recordAudit({
    action: "portal.staff_grant.update",
    entity: "user",
    entityId: input.targetUserId,
    entityLabel: targetAccess.username,
    details: {
      targetRole: targetAccess.role,
      previous: {
        isOwner: targetAccess.isOwner,
        canConfigurePortalSettings: targetAccess.canConfigurePortalSettings,
        canManagePortal: targetAccess.canManagePortal,
        canIssueActivation: targetAccess.canIssueActivation,
        canIssueReset: targetAccess.canIssueReset,
        canChangeRecoveryPhone: targetAccess.canChangeRecoveryPhone,
        canPreviewPortal: targetAccess.canPreviewPortal,
        canManagePortalAnnouncements: targetAccess.canManagePortalAnnouncements,
      },
      next: {
        isOwner: refreshedTarget?.access.isOwner ?? targetAccess.isOwner,
        canConfigurePortalSettings:
          refreshedTarget?.access.canConfigurePortalSettings ?? finalConfigure,
        canManagePortal: refreshedTarget?.access.canManagePortal ?? finalManage,
        canIssueActivation:
          refreshedTarget?.access.canIssueActivation ?? Boolean(finalIssueActivation ?? finalManage),
        canIssueReset:
          refreshedTarget?.access.canIssueReset ?? Boolean(finalIssueReset ?? finalManage),
        canChangeRecoveryPhone:
          refreshedTarget?.access.canChangeRecoveryPhone ?? Boolean(finalChangePhone ?? finalManage),
        canPreviewPortal: refreshedTarget?.access.canPreviewPortal ?? finalPreview,
        canManagePortalAnnouncements:
          refreshedTarget?.access.canManagePortalAnnouncements ?? finalAnnouncements,
      },
      storedGrants: {
        canConfigurePortalSettings: finalConfigure,
        canManagePortal: finalManage,
        canIssueActivation: finalIssueActivation,
        canIssueReset: finalIssueReset,
        canChangeRecoveryPhone: finalChangePhone,
        canPreviewPortal: finalPreview,
        canManagePortalAnnouncements: finalAnnouncements,
      },
      ...(cleanNote ? { note: cleanNote } : {}),
    },
    actor: actorAccess.username,
    actorRole: actorAccess.role,
  });

  return { ok: true };
}
