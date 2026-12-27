import { hashPassword, verifyPassword } from "../auth";
import { ensureSchema, getPool, recordAudit } from "../db";
import {
  normalizePortalLoginName,
  portalPhoneFingerprint,
  validatePortalPasswordChoice,
} from "../portal";
import { readPortalSettings } from "../portal-settings";
import type { PortalAccountStatus } from "./policy-and-tokens";

// تجزئة وهمية ثابتة لمنع كشف وجود اسم المستخدم عبر فرق زمن فحص scrypt
let dummyPasswordHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword("Dummy#PortalTimingGuard99!");
  }
  return dummyPasswordHashPromise;
}

export interface PortalAuthenticatedAccount {
  patientId: number;
  patientNumber: string;
  fullName: string;
  loginName: string;
  credentialVersion: number;
  phoneFingerprint: string | null;
  sessionDurationMs: number;
}

export type PortalAuthenticationOutcome =
  | ({ ok: true } & PortalAuthenticatedAccount)
  | {
      ok: false;
      reason: "invalid_credentials" | "account_locked" | "portal_disabled";
      lockedUntil?: string;
      retryAfterSeconds?: number;
    };

export async function authenticatePortalAccountWithPolicy(
  rawUsername: string,
  rawPassword: string,
): Promise<PortalAuthenticationOutcome> {
  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return { ok: false, reason: "portal_disabled" };
  }
  const normalizedUsername = normalizePortalLoginName(rawUsername);
  if (!normalizedUsername) {
    const dummy = await getDummyPasswordHash();
    await verifyPassword(rawPassword || "x", dummy).catch(() => false);
    return { ok: false, reason: "invalid_credentials" };
  }

  const pool = getPool();
  const { rows: [row] } = await pool.query<{
    patient_id: number;
    login_name: string;
    password_hash: string | null;
    status: PortalAccountStatus;
    credential_version: number;
    failed_login_attempts: number;
    first_failed_login_at: Date | null;
    locked_until: Date | null;
    patient_number: string;
    full_name: string;
    phone: string | null;
  }>(
    `SELECT a.patient_id, a.login_name, a.password_hash, a.status, a.credential_version,
            a.failed_login_attempts, a.first_failed_login_at, a.locked_until,
            p.patient_number, p.full_name, p.phone
       FROM patient_portal_accounts a
       JOIN patients p ON p.id = a.patient_id
      WHERE LOWER(a.login_name) = LOWER($1)
      LIMIT 1`,
    [normalizedUsername],
  );

  if (!row || row.status !== "active" || !row.password_hash) {
    const dummy = await getDummyPasswordHash();
    await verifyPassword(rawPassword, dummy).catch(() => false);
    return { ok: false, reason: "invalid_credentials" };
  }

  const nowMs = Date.now();
  if (row.locked_until && row.locked_until.getTime() > nowMs) {
    const dummy = await getDummyPasswordHash();
    await verifyPassword(rawPassword, dummy).catch(() => false);
    return {
      ok: false,
      reason: "account_locked",
      lockedUntil: row.locked_until.toISOString(),
      retryAfterSeconds: Math.max(1, Math.ceil((row.locked_until.getTime() - nowMs) / 1000)),
    };
  }

  const valid = await verifyPassword(rawPassword, row.password_hash);
  if (!valid) {
    const windowMs = settings.loginFailureWindowMinutes * 60 * 1000;
    const lockoutMs = settings.accountLockoutMinutes * 60 * 1000;
    const windowCutoffIso = new Date(nowMs - windowMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    const lockUntilIso = new Date(nowMs + lockoutMs).toISOString();

    const { rows: [updatedFailure] } = await pool.query<{
      failed_login_attempts: number;
      locked_until: Date | null;
    }>(
      `UPDATE patient_portal_accounts
          SET failed_login_attempts = CASE
                WHEN first_failed_login_at IS NOT NULL AND first_failed_login_at >= $2::timestamptz
                THEN COALESCE(failed_login_attempts, 0) + 1
                ELSE 1
              END,
              first_failed_login_at = CASE
                WHEN first_failed_login_at IS NOT NULL AND first_failed_login_at >= $2::timestamptz
                THEN first_failed_login_at
                ELSE $3::timestamptz
              END,
              locked_until = CASE
                WHEN (CASE
                        WHEN first_failed_login_at IS NOT NULL AND first_failed_login_at >= $2::timestamptz
                        THEN COALESCE(failed_login_attempts, 0) + 1
                        ELSE 1
                      END) >= $4
                THEN $5::timestamptz
                ELSE NULL
              END,
              lock_reason = CASE
                WHEN (CASE
                        WHEN first_failed_login_at IS NOT NULL AND first_failed_login_at >= $2::timestamptz
                        THEN COALESCE(failed_login_attempts, 0) + 1
                        ELSE 1
                      END) >= $4
                THEN 'too_many_failed_logins'
                ELSE NULL
              END,
              updated_at = NOW()
        WHERE patient_id = $1
        RETURNING failed_login_attempts, locked_until`,
      [row.patient_id, windowCutoffIso, nowIso, settings.maxFailedLoginAttempts, lockUntilIso],
    );

    const nextFailures = updatedFailure?.failed_login_attempts ?? 1;
    const appliedLockUntil = updatedFailure?.locked_until ?? null;
    if (appliedLockUntil && appliedLockUntil.getTime() > nowMs) {
      await recordAudit({
        action: "portal.account.locked",
        entity: "patient",
        entityId: row.patient_id,
        entityLabel: row.full_name,
        details: {
          loginName: row.login_name,
          failedAttempts: nextFailures,
          lockoutMinutes: settings.accountLockoutMinutes,
          lockedUntil: appliedLockUntil.toISOString(),
        },
        actor: `مريض: ${row.full_name}`,
      });
      return {
        ok: false,
        reason: "account_locked",
        lockedUntil: appliedLockUntil.toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((appliedLockUntil.getTime() - nowMs) / 1000)),
      };
    }

    return { ok: false, reason: "invalid_credentials" };
  }

  const currentPhoneFingerprint = portalPhoneFingerprint(row.phone);
  await pool.query(
    `UPDATE patient_portal_accounts
        SET last_login_at = NOW(),
            phone_fingerprint = $2,
            failed_login_attempts = 0,
            first_failed_login_at = NULL,
            locked_until = NULL,
            lock_reason = NULL
      WHERE patient_id = $1`,
    [row.patient_id, currentPhoneFingerprint],
  );

  return {
    ok: true,
    patientId: row.patient_id,
    patientNumber: row.patient_number,
    fullName: row.full_name,
    loginName: row.login_name,
    credentialVersion: row.credential_version,
    phoneFingerprint: currentPhoneFingerprint,
    sessionDurationMs: settings.sessionTtlHours * 60 * 60 * 1000,
  };
}

export async function authenticatePortalAccount(
  rawUsername: string,
  rawPassword: string,
): Promise<{
  patientId: number;
  patientNumber: string;
  fullName: string;
  loginName: string;
  credentialVersion: number;
  phoneFingerprint: string | null;
} | null> {
  const outcome = await authenticatePortalAccountWithPolicy(rawUsername, rawPassword);
  if (!outcome.ok) return null;
  return {
    patientId: outcome.patientId,
    patientNumber: outcome.patientNumber,
    fullName: outcome.fullName,
    loginName: outcome.loginName,
    credentialVersion: outcome.credentialVersion,
    phoneFingerprint: outcome.phoneFingerprint,
  };
}

export async function changePortalPasswordByPatient(input: {
  patientId: number;
  currentPassword: string;
  newPassword: string;
}): Promise<
  | {
      ok: true;
      patientId: number;
      patientNumber: string;
      fullName: string;
      loginName: string;
      credentialVersion: number;
      phoneFingerprint: string | null;
      sessionDurationMs: number;
      issuedAtFloorMs: number;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!Number.isInteger(input.patientId) || input.patientId <= 0) {
    return { ok: false, status: 400, code: "invalid_patient", message: "طلب غير صالح." };
  }
  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return {
      ok: false,
      status: 503,
      code: "portal_disabled",
      message: "بوابة المريض معطّلة حاليًا من إعدادات إدارة المركز.",
    };
  }
  const pool = getPool();
  const { rows: [row] } = await pool.query<{
    patient_id: number;
    login_name: string;
    password_hash: string | null;
    status: PortalAccountStatus;
    patient_number: string;
    full_name: string;
    phone: string | null;
  }>(
    `SELECT a.patient_id, a.login_name, a.password_hash, a.status,
            p.patient_number, p.full_name, p.phone
       FROM patient_portal_accounts a
       JOIN patients p ON p.id = a.patient_id
      WHERE a.patient_id = $1
      LIMIT 1`,
    [input.patientId],
  );

  if (!row || row.status !== "active" || !row.password_hash) {
    return {
      ok: false,
      status: 403,
      code: "account_inactive",
      message: "حساب البوابة غير نشط حاليًا.",
    };
  }

  const currentValid = await verifyPassword(input.currentPassword || "", row.password_hash);
  if (!currentValid) {
    return {
      ok: false,
      status: 401,
      code: "invalid_current_password",
      message: "كلمة المرور الحالية غير صحيحة.",
    };
  }

  const verdict = validatePortalPasswordChoice(input.newPassword, row.login_name);
  if (!verdict.ok) {
    return { ok: false, status: 400, code: "weak_password", message: verdict.message };
  }

  if (await verifyPassword(verdict.value, row.password_hash)) {
    return {
      ok: false,
      status: 400,
      code: "same_password",
      message: "يجب اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الحالية.",
    };
  }

  const newPasswordHash = await hashPassword(verdict.value);
  const currentPhoneFingerprint = portalPhoneFingerprint(row.phone);

  const { rows: [updated] } = await pool.query<{
    credential_version: number;
    sessions_revoked_at: Date;
  }>(
    `UPDATE patient_portal_accounts
        SET password_hash = $2,
            credential_version = credential_version + 1,
            sessions_revoked_at = NOW(),
            password_updated_at = NOW(),
            phone_fingerprint = $3,
            failed_login_attempts = 0,
            first_failed_login_at = NULL,
            locked_until = NULL,
            lock_reason = NULL,
            updated_at = NOW()
      WHERE patient_id = $1
      RETURNING credential_version, sessions_revoked_at`,
    [input.patientId, newPasswordHash, currentPhoneFingerprint],
  );

  await pool.query(
    `UPDATE patient_portal_tokens
        SET invalidated_at = NOW(),
            invalidation_reason = 'password_changed_by_patient'
      WHERE patient_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
    [input.patientId],
  );

  await recordAudit({
    action: "portal.account.password_changed",
    entity: "patient",
    entityId: row.patient_id,
    entityLabel: row.full_name,
    details: {
      loginName: row.login_name,
      sessionsRevoked: true,
    },
    actor: `مريض: ${row.full_name}`,
  });

  return {
    ok: true,
    patientId: row.patient_id,
    patientNumber: row.patient_number,
    fullName: row.full_name,
    loginName: row.login_name,
    credentialVersion: updated.credential_version,
    phoneFingerprint: currentPhoneFingerprint,
    sessionDurationMs: settings.sessionTtlHours * 60 * 60 * 1000,
    issuedAtFloorMs: updated.sessions_revoked_at.getTime(),
  };
}

export async function revokePortalSessionByPatient(patientId: number): Promise<void> {
  if (!Number.isInteger(patientId) || patientId <= 0) return;
  await ensureSchema();
  await getPool().query(
    `UPDATE patient_portal_accounts
        SET credential_version = credential_version + 1,
            sessions_revoked_at = NOW(),
            updated_at = NOW()
      WHERE patient_id = $1`,
    [patientId],
  );
}

/**
 * تحقق حي على الخادم من جلسة بوابة المريض في كل طلب:
 * - يرفض أي كوكي قديم بلا `credentialVersion` أو `issuedAt`.
 * - يتحقق من وجود المريض وحساب البوابة النشط ومطابقة `credential_version` وعدم إبطال الجلسات بعد `issuedAt`.
 * - يتحقق من عدم تغيّر بصمة الهاتف المسجّل بعد إصدار الجلسة.
 */
export async function verifyLivePortalPatientSession(payload: {
  patientId: number;
  patientNumber?: string;
  credentialVersion?: number;
  issuedAt?: number;
  phoneFingerprint?: string | null;
}): Promise<{ patientId: number; patientNumber: string; fullName: string } | null> {
  if (
    typeof payload.credentialVersion !== "number" ||
    !Number.isInteger(payload.credentialVersion) ||
    typeof payload.issuedAt !== "number"
  ) {
    return null;
  }
  await ensureSchema();
  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return null;
  }
  const { rows: [row] } = await getPool().query<{
    patient_id: number;
    status: PortalAccountStatus;
    credential_version: number;
    sessions_revoked_at: Date | null;
    patient_number: string;
    full_name: string;
    phone: string | null;
  }>(
    `SELECT a.patient_id, a.status, a.credential_version, a.sessions_revoked_at,
            p.patient_number, p.full_name, p.phone
       FROM patient_portal_accounts a
       JOIN patients p ON p.id = a.patient_id
      WHERE a.patient_id = $1
      LIMIT 1`,
    [payload.patientId],
  );
  if (!row) return null;
  if (row.status !== "active") return null;
  if (payload.patientNumber !== undefined && row.patient_number !== payload.patientNumber) {
    return null;
  }
  if (row.credential_version !== payload.credentialVersion) return null;
  if (row.sessions_revoked_at && row.sessions_revoked_at.getTime() > payload.issuedAt) {
    return null;
  }
  const livePhoneFingerprint = portalPhoneFingerprint(row.phone);
  if ((payload.phoneFingerprint ?? null) !== livePhoneFingerprint) {
    return null;
  }
  return {
    patientId: row.patient_id,
    patientNumber: row.patient_number,
    fullName: row.full_name,
  };
}
