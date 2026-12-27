import type { SessionPayload } from "../auth";
import { ensureSchema, getPatient, getPool, recordAudit } from "../db";
import { readPortalSettings } from "../portal-settings";
import {
  countPatientsSharingPhone,
  type PatientPortalAccountSummary,
  type PortalAccountStatus,
  type PortalDeliveryChannel,
  type PortalTokenPurpose,
} from "./policy-and-tokens";
import {
  canStaffActOnPatientPortal,
  evaluatePortalStaffAuthority,
} from "./staff-authority";

export async function getPatientPortalAccountSummary(
  patientId: number,
): Promise<PatientPortalAccountSummary> {
  await ensureSchema();
  const patient = await getPatient(patientId);
  const sharedPhonePatientsCount = await countPatientsSharingPhone(patient?.phone);
  const hasSharedFamilyPhone = sharedPhonePatientsCount > 1;

  const { rows: [account] } = await getPool().query<{
    login_name: string;
    status: PortalAccountStatus;
    credential_version: number;
    activated_at: Date | null;
    password_updated_at: Date | null;
    last_login_at: Date | null;
    sessions_revoked_at: Date | null;
    disabled_at: Date | null;
    disabled_reason: string | null;
    failed_login_attempts: number;
    locked_until: Date | null;
  }>(
    `SELECT login_name, status, credential_version, activated_at, password_updated_at,
            last_login_at, sessions_revoked_at, disabled_at, disabled_reason,
            failed_login_attempts, locked_until
       FROM patient_portal_accounts
      WHERE patient_id = $1`,
    [patientId],
  );

  const { rows: [pendingToken] } = await getPool().query<{
    purpose: PortalTokenPurpose;
    delivery_channel: PortalDeliveryChannel;
    expires_at: Date;
  }>(
    `SELECT purpose, delivery_channel, expires_at
       FROM patient_portal_tokens
      WHERE patient_id = $1
        AND used_at IS NULL
        AND invalidated_at IS NULL
        AND expires_at > NOW()
      ORDER BY id DESC
      LIMIT 1`,
    [patientId],
  );

  if (!account) {
    return {
      exists: false,
      patientId,
      loginName: null,
      status: "not_activated",
      credentialVersion: null,
      activatedAt: null,
      passwordUpdatedAt: null,
      lastLoginAt: null,
      sessionsRevokedAt: null,
      disabledAt: null,
      disabledReason: null,
      failedLoginAttempts: 0,
      isLocked: false,
      lockedUntil: null,
      hasPendingToken: Boolean(pendingToken),
      pendingTokenPurpose: pendingToken?.purpose ?? null,
      pendingTokenExpiresAt: pendingToken ? pendingToken.expires_at.toISOString() : null,
      pendingTokenChannel: pendingToken?.delivery_channel ?? null,
      hasSharedFamilyPhone,
      sharedPhonePatientsCount,
    };
  }

  const isLocked = Boolean(account.locked_until && account.locked_until.getTime() > Date.now());

  return {
    exists: true,
    patientId,
    loginName: account.login_name,
    status: account.status,
    credentialVersion: account.credential_version,
    activatedAt: account.activated_at ? account.activated_at.toISOString() : null,
    passwordUpdatedAt: account.password_updated_at
      ? account.password_updated_at.toISOString()
      : null,
    lastLoginAt: account.last_login_at ? account.last_login_at.toISOString() : null,
    sessionsRevokedAt: account.sessions_revoked_at
      ? account.sessions_revoked_at.toISOString()
      : null,
    disabledAt: account.disabled_at ? account.disabled_at.toISOString() : null,
    disabledReason: account.disabled_reason,
    failedLoginAttempts: account.failed_login_attempts ?? 0,
    isLocked,
    lockedUntil: isLocked && account.locked_until ? account.locked_until.toISOString() : null,
    hasPendingToken: Boolean(pendingToken),
    pendingTokenPurpose: pendingToken?.purpose ?? null,
    pendingTokenExpiresAt: pendingToken ? pendingToken.expires_at.toISOString() : null,
    pendingTokenChannel: pendingToken?.delivery_channel ?? null,
    hasSharedFamilyPhone,
    sharedPhonePatientsCount,
  };
}

export async function setPortalAccountStatusByStaff(input: {
  actorSession: SessionPayload;
  patientId: number;
  action: "disable" | "enable" | "revoke_sessions" | "unlock";
  reason?: string | null;
}): Promise<{ ok: true; message: string } | { ok: false; status: number; message: string }> {
  const authority = await evaluatePortalStaffAuthority(
    input.actorSession.userId,
    input.actorSession,
  );
  if (!authority || !authority.access.isActive) {
    return { ok: false, status: 401, message: "انتهت الجلسة." };
  }
  const access = authority.access;
  if (!access.canManagePortal) {
    return { ok: false, status: 403, message: "غير مصرّح لك بإدارة حساب بوابة هذا المريض." };
  }
  if (!(await canStaffActOnPatientPortal(authority, input.actorSession, input.patientId, access.canManagePortal))) {
    return { ok: false, status: 403, message: "غير مصرّح لك بالوصول إلى ملف هذا المريض." };
  }

  const pool = getPool();
  const { rows: [account] } = await pool.query<{
    login_name: string;
    status: PortalAccountStatus;
    password_hash: string | null;
  }>(
    `SELECT login_name, status, password_hash FROM patient_portal_accounts WHERE patient_id = $1`,
    [input.patientId],
  );
  if (!account) {
    return { ok: false, status: 404, message: "لا يوجد حساب بوابة لهذا المريض." };
  }

  const cleanReason =
    typeof input.reason === "string" ? input.reason.trim().slice(0, 300) || null : null;

  if (input.action === "disable") {
    await pool.query(
      `UPDATE patient_portal_accounts
          SET status = 'disabled',
              credential_version = credential_version + 1,
              sessions_revoked_at = NOW(),
              disabled_at = NOW(),
              disabled_by_user_id = $2,
              disabled_reason = $3,
              updated_at = NOW()
        WHERE patient_id = $1`,
      [input.patientId, access.userId, cleanReason],
    );
    await pool.query(
      `UPDATE patient_portal_tokens
          SET invalidated_at = COALESCE(invalidated_at, NOW()),
              invalidation_reason = COALESCE(invalidation_reason, 'account_disabled')
        WHERE patient_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
      [input.patientId],
    );
    await recordAudit({
      action: "portal.account.disabled",
      entity: "patient",
      entityId: input.patientId,
      details: { loginName: account.login_name, ...(cleanReason ? { reason: cleanReason } : {}) },
      actor: access.username,
      actorRole: access.role,
    });
    return { ok: true, message: "عُطّل حساب البوابة وأُبطلت جميع جلساته وروابطه المفتوحة." };
  }

  if (input.action === "enable") {
    const settings = await readPortalSettings();
    if (settings.effectiveOperatingMode === "disabled") {
      return {
        ok: false,
        status: 503,
        message:
          "إعادة تمكين حسابات بوابة المريض معطّلة افتراضيًا حتى اعتماد سياسات البوابة النهائية من المالك.",
      };
    }
    const nextStatus: PortalAccountStatus = account.password_hash ? "active" : "pending_activation";
    await pool.query(
      `UPDATE patient_portal_accounts
          SET status = $2,
              disabled_at = NULL,
              disabled_by_user_id = NULL,
              disabled_reason = NULL,
              failed_login_attempts = 0,
              first_failed_login_at = NULL,
              locked_until = NULL,
              lock_reason = NULL,
              updated_at = NOW()
        WHERE patient_id = $1`,
      [input.patientId, nextStatus],
    );
    await recordAudit({
      action: "portal.account.enabled",
      entity: "patient",
      entityId: input.patientId,
      details: { loginName: account.login_name, nextStatus },
      actor: access.username,
      actorRole: access.role,
    });
    return { ok: true, message: "أُعيد تمكين حساب البوابة." };
  }

  if (input.action === "unlock") {
    await pool.query(
      `UPDATE patient_portal_accounts
          SET failed_login_attempts = 0,
              first_failed_login_at = NULL,
              locked_until = NULL,
              lock_reason = NULL,
              updated_at = NOW()
        WHERE patient_id = $1`,
      [input.patientId],
    );
    await recordAudit({
      action: "portal.account.unlocked",
      entity: "patient",
      entityId: input.patientId,
      details: { loginName: account.login_name, ...(cleanReason ? { reason: cleanReason } : {}) },
      actor: access.username,
      actorRole: access.role,
    });
    return { ok: true, message: "رُفع القفل المؤقت عن حساب بوابة المريض." };
  }

  await pool.query(
    `UPDATE patient_portal_accounts
        SET credential_version = credential_version + 1,
            sessions_revoked_at = NOW(),
            updated_at = NOW()
      WHERE patient_id = $1`,
    [input.patientId],
  );
  await recordAudit({
    action: "portal.account.sessions_revoked",
    entity: "patient",
    entityId: input.patientId,
    details: { loginName: account.login_name, ...(cleanReason ? { reason: cleanReason } : {}) },
    actor: access.username,
    actorRole: access.role,
  });
  return { ok: true, message: "أُبطلت جميع جلسات البوابة السابقة لهذا المريض فورًا." };
}

export interface PortalMigrationReadinessSummary {
  totalPatients: number;
  portalAccountsTotal: number;
  activeAccounts: number;
  pendingAccounts: number;
  disabledAccounts: number;
  legacyLoginsLast7Days: number;
  portalLegacySuccessTotal: number;
  portalLegacyFailureTotal: number;
  portalLegacyBlockedTotal: number;
  auditLogEarliestAt: string | null;
  intakeFormsTotal: number;
  appointmentsConfirmedByPatientTotal: number;
  portalMessagesTotal: number;
  provenanceCaveat: string;
}

/**
 * استعلام قراءة فقط آمن (بلا أسماء أو هواتف أو معرّفات مرضى) لفحص الجاهزية وأثر الاستخدام التاريخي للبوابة.
 * تنبيه صريح: العدّ التجميعي وحده لا يثبت مصدر كل صف تاريخي (تجربة داخلية من الطاقم أم مريض فعلي) ولا بديل
 * عن التحقق التشغيلي المعتمد من المالك قبل أي قرار تواصلي مع المرضى.
 */
export async function getPortalMigrationReadinessSummary(): Promise<PortalMigrationReadinessSummary> {
  await ensureSchema();
  const { rows: [row] } = await getPool().query<{
    total_patients: number;
    total_accounts: number;
    active_accounts: number;
    pending_accounts: number;
    disabled_accounts: number;
    legacy_logins_7d: number;
    legacy_success_total: number;
    legacy_failure_total: number;
    legacy_blocked_total: number;
    audit_earliest_at: Date | null;
    intake_forms_total: number;
    appointments_confirmed_patient_total: number;
    portal_messages_total: number;
  }>(
    `SELECT (SELECT COUNT(*)::int FROM patients) AS total_patients,
            (SELECT COUNT(*)::int FROM patient_portal_accounts) AS total_accounts,
            (SELECT COUNT(*)::int FROM patient_portal_accounts WHERE status = 'active') AS active_accounts,
            (SELECT COUNT(*)::int FROM patient_portal_accounts WHERE status = 'pending_activation') AS pending_accounts,
            (SELECT COUNT(*)::int FROM patient_portal_accounts WHERE status = 'disabled') AS disabled_accounts,
            (SELECT COUNT(*)::int FROM audit_log
              WHERE action = 'portal.login'
                AND details ->> 'ok' = 'true'
                AND COALESCE(details ->> 'method', 'legacy_phone') <> 'username_password'
                AND created_at >= NOW() - INTERVAL '7 days') AS legacy_logins_7d,
            (SELECT COUNT(*)::int FROM audit_log
              WHERE action = 'portal.login'
                AND details ->> 'ok' = 'true'
                AND COALESCE(details ->> 'method', 'legacy_phone') <> 'username_password') AS legacy_success_total,
            (SELECT COUNT(*)::int FROM audit_log
              WHERE action = 'portal.login'
                AND details ->> 'ok' = 'false'
                AND COALESCE(details ->> 'method', 'legacy_phone') <> 'username_password') AS legacy_failure_total,
            (SELECT COUNT(*)::int FROM audit_log
              WHERE action = 'portal.login.legacy_blocked') AS legacy_blocked_total,
            (SELECT MIN(created_at) FROM audit_log) AS audit_earliest_at,
            (SELECT COUNT(*)::int FROM patient_intake_forms) AS intake_forms_total,
            (SELECT COUNT(*)::int FROM appointments
              WHERE patient_confirmed_at IS NOT NULL) AS appointments_confirmed_patient_total,
            (SELECT COUNT(*)::int FROM messages
              WHERE sender_type = 'patient') AS portal_messages_total`,
  );
  return {
    totalPatients: row?.total_patients ?? 0,
    portalAccountsTotal: row?.total_accounts ?? 0,
    activeAccounts: row?.active_accounts ?? 0,
    pendingAccounts: row?.pending_accounts ?? 0,
    disabledAccounts: row?.disabled_accounts ?? 0,
    legacyLoginsLast7Days: row?.legacy_logins_7d ?? 0,
    portalLegacySuccessTotal: row?.legacy_success_total ?? 0,
    portalLegacyFailureTotal: row?.legacy_failure_total ?? 0,
    portalLegacyBlockedTotal: row?.legacy_blocked_total ?? 0,
    auditLogEarliestAt: row?.audit_earliest_at ? row.audit_earliest_at.toISOString() : null,
    intakeFormsTotal: row?.intake_forms_total ?? 0,
    appointmentsConfirmedByPatientTotal: row?.appointments_confirmed_patient_total ?? 0,
    portalMessagesTotal: row?.portal_messages_total ?? 0,
    provenanceCaveat:
      "الأعداد التجميعية وحدها لا تثبت أن السجل أنشأه مريض فعلي لا فحص داخلي، كما تعتمد تغطية audit_log على أقدم سجل محفوظ.",
  };
}
