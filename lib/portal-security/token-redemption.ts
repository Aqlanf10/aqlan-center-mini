import { hashPassword } from "../auth";
import { getPool, recordAudit } from "../db";
import { portalPhoneFingerprint, validatePortalPasswordChoice } from "../portal";
import { readPortalSettings } from "../portal-settings";
import {
  hashPortalActionToken,
  type PortalAccountStatus,
  type PortalDeliveryChannel,
  type PortalTokenPurpose,
} from "./policy-and-tokens";

export async function inspectPortalActionToken(rawToken: string): Promise<
  | {
      ok: true;
      mode: "activate" | "reset";
      loginName: string;
      patientFirstName: string;
      expiresAt: string;
    }
  | { ok: false; status: number; message: string }
> {
  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return {
      ok: false,
      status: 503,
      message:
        "تفعيل واستعادة بوابة المريض معطّلان حاليًا حتى اعتماد سياسات التشغيل النهائية من إدارة المركز.",
    };
  }
  if (typeof rawToken !== "string" || rawToken.trim().length < 20 || rawToken.length > 200) {
    return { ok: false, status: 400, message: "الرابط غير صالح أو منتهي الصلاحية." };
  }
  const tokenHash = hashPortalActionToken(rawToken);
  const { rows: [row] } = await getPool().query<{
    purpose: PortalTokenPurpose;
    delivery_channel: PortalDeliveryChannel;
    phone_fingerprint: string | null;
    expires_at: Date;
    used_at: Date | null;
    invalidated_at: Date | null;
    failed_attempts: number;
    login_name: string;
    account_status: PortalAccountStatus;
    full_name: string;
    phone: string | null;
  }>(
    `SELECT t.purpose, t.delivery_channel, t.phone_fingerprint, t.expires_at, t.used_at, t.invalidated_at, t.failed_attempts,
            a.login_name, a.status AS account_status, p.full_name, p.phone
       FROM patient_portal_tokens t
       JOIN patient_portal_accounts a ON a.patient_id = t.patient_id
       JOIN patients p ON p.id = t.patient_id
      WHERE t.token_hash = $1
      LIMIT 1`,
    [tokenHash],
  );

  if (
    !row ||
    row.used_at ||
    row.invalidated_at ||
    row.failed_attempts >= settings.maxTokenAttempts ||
    row.expires_at.getTime() <= Date.now()
  ) {
    return {
      ok: false,
      status: 410,
      message: "انتهت صلاحية هذا الرابط أو استُخدم مسبقًا. راجع الاستقبال لإصدار رابط جديد.",
    };
  }
  if (row.account_status === "disabled") {
    return { ok: false, status: 403, message: "حساب البوابة معطّل. راجع إدارة العيادة." };
  }
  if (
    row.delivery_channel !== "in_person" &&
    row.phone_fingerprint &&
    portalPhoneFingerprint(row.phone) !== row.phone_fingerprint
  ) {
    return {
      ok: false,
      status: 410,
      message: "تغيّر رقم الهاتف المسجّل بعد إصدار الرابط؛ أُبطل الرابط لحماية حسابك.",
    };
  }

  return {
    ok: true,
    mode: row.purpose === "activate" ? "activate" : "reset",
    loginName: row.login_name,
    patientFirstName: row.full_name.trim().split(/\s+/)[0] || "المريض",
    expiresAt: row.expires_at.toISOString(),
  };
}

async function recordTokenFailedAttempt(
  tokenHash: string,
  maxTokenAttempts: number,
): Promise<boolean> {
  const { rows: [updated] } = await getPool().query<{
    failed_attempts: number;
    invalidated_at: Date | null;
  }>(
    `UPDATE patient_portal_tokens
        SET failed_attempts = failed_attempts + 1,
            invalidated_at = CASE
              WHEN failed_attempts + 1 >= $2 THEN COALESCE(invalidated_at, NOW())
              ELSE invalidated_at
            END,
            invalidation_reason = CASE
              WHEN failed_attempts + 1 >= $2 THEN COALESCE(invalidation_reason, 'max_attempts_exceeded')
              ELSE invalidation_reason
            END
      WHERE token_hash = $1
        AND used_at IS NULL
        AND invalidated_at IS NULL
      RETURNING failed_attempts, invalidated_at`,
    [tokenHash, maxTokenAttempts],
  );
  return Boolean(updated?.invalidated_at);
}

export async function redeemPortalActionToken(input: {
  rawToken: string;
  expectedMode: "activate" | "reset";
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
  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return {
      ok: false,
      status: 503,
      code: "portal_activation_disabled_pending_policy",
      message:
        "تفعيل واستعادة بوابة المريض معطّلان حاليًا حتى اعتماد سياسات التشغيل النهائية من إدارة المركز.",
    };
  }
  if (
    typeof input.rawToken !== "string" ||
    input.rawToken.trim().length < 20 ||
    input.rawToken.length > 200
  ) {
    return { ok: false, status: 400, code: "invalid_token", message: "الرابط غير صالح." };
  }

  const tokenHash = hashPortalActionToken(input.rawToken);
  const basicPasswordCheck = validatePortalPasswordChoice(input.newPassword);
  if (!basicPasswordCheck.ok) {
    const burned = await recordTokenFailedAttempt(tokenHash, settings.maxTokenAttempts);
    if (burned) {
      return {
        ok: false,
        status: 410,
        code: "token_max_attempts_exceeded",
        message: "تجاوز هذا الرابط الحد المسموح للمحاولات وأُبطل تلقائيًا. اطلب رابطًا جديدًا من العيادة.",
      };
    }
    return { ok: false, status: 400, code: "weak_password", message: basicPasswordCheck.message };
  }

  const allowedPurposes: PortalTokenPurpose[] =
    input.expectedMode === "activate" ? ["activate"] : ["reset", "in_person_reset"];

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // استهلاك ذرّي أحادي الاستخدام: طلبان متزامنان بنفس الرمز يفوز أحدهما فقط ويرى الآخر 0 صفوف.
    const { rows: [claimed] } = await client.query<{
      id: string;
      patient_id: number;
      purpose: PortalTokenPurpose;
      delivery_channel: PortalDeliveryChannel;
      phone_fingerprint: string | null;
    }>(
      `UPDATE patient_portal_tokens
          SET used_at = NOW()
        WHERE token_hash = $1
          AND purpose = ANY($2::text[])
          AND used_at IS NULL
          AND invalidated_at IS NULL
          AND failed_attempts < $3
          AND expires_at > NOW()
        RETURNING id::text AS id, patient_id, purpose, delivery_channel, phone_fingerprint`,
      [tokenHash, allowedPurposes, settings.maxTokenAttempts],
    );

    if (!claimed) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 410,
        code: "token_expired_or_used",
        message: "انتهت صلاحية هذا الرابط أو سبق استخدامه. اطلب رابطًا جديدًا من العيادة.",
      };
    }

    const { rows: [accountRow] } = await client.query<{
      login_name: string;
      status: PortalAccountStatus;
      patient_number: string;
      full_name: string;
      phone: string | null;
    }>(
      `SELECT a.login_name, a.status, p.patient_number, p.full_name, p.phone
         FROM patient_portal_accounts a
         JOIN patients p ON p.id = a.patient_id
        WHERE a.patient_id = $1
        FOR UPDATE`,
      [claimed.patient_id],
    );

    if (!accountRow || accountRow.status === "disabled") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "account_disabled",
        message: "حساب البوابة غير متاح حاليًا. راجع الاستقبال.",
      };
    }
    if (input.expectedMode === "activate" && accountRow.status !== "pending_activation") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "already_active",
        message: "تم تفعيل حساب البوابة مسبقًا. استخدم تسجيل الدخول أو اطلب رابط استعادة كلمة مرور.",
      };
    }

    const withLoginCheck = validatePortalPasswordChoice(input.newPassword, accountRow.login_name);
    if (!withLoginCheck.ok) {
      await client.query("ROLLBACK");
      const burned = await recordTokenFailedAttempt(tokenHash, settings.maxTokenAttempts);
      if (burned) {
        return {
          ok: false,
          status: 410,
          code: "token_max_attempts_exceeded",
          message:
            "تجاوز هذا الرابط الحد المسموح للمحاولات وأُبطل تلقائيًا. اطلب رابطًا جديدًا من العيادة.",
        };
      }
      return { ok: false, status: 400, code: "weak_password", message: withLoginCheck.message };
    }

    const currentPhoneFingerprint = portalPhoneFingerprint(accountRow.phone);
    if (
      claimed.delivery_channel !== "in_person" &&
      claimed.phone_fingerprint &&
      currentPhoneFingerprint !== claimed.phone_fingerprint
    ) {
      await client.query("ROLLBACK");
      await pool.query(
        `UPDATE patient_portal_tokens
            SET invalidated_at = COALESCE(invalidated_at, NOW()),
                invalidation_reason = 'phone_changed'
          WHERE id = $1`,
        [Number(claimed.id)],
      );
      return {
        ok: false,
        status: 410,
        code: "phone_changed",
        message: "تغيّر رقم الهاتف المسجّل في ملفك؛ أُبطل الرابط السابق لحماية حسابك.",
      };
    }

    const newPasswordHash = await hashPassword(withLoginCheck.value);

    const { rows: [updatedAccount] } = await client.query<{
      credential_version: number;
      sessions_revoked_at: Date;
    }>(
      `UPDATE patient_portal_accounts
          SET password_hash = $2,
              status = 'active',
              credential_version = credential_version + 1,
              sessions_revoked_at = NOW(),
              phone_fingerprint = $3,
              activated_at = COALESCE(activated_at, NOW()),
              password_updated_at = NOW(),
              last_login_at = NOW(),
              failed_login_attempts = 0,
              first_failed_login_at = NULL,
              locked_until = NULL,
              lock_reason = NULL,
              updated_at = NOW()
        WHERE patient_id = $1
        RETURNING credential_version, sessions_revoked_at`,
      [claimed.patient_id, newPasswordHash, currentPhoneFingerprint],
    );

    await client.query(
      `UPDATE patient_portal_tokens
          SET invalidated_at = NOW(),
              invalidation_reason = 'completed_other_token'
        WHERE patient_id = $1
          AND id <> $2
          AND used_at IS NULL
          AND invalidated_at IS NULL`,
      [claimed.patient_id, Number(claimed.id)],
    );

    await client.query("COMMIT");

    await recordAudit({
      action:
        claimed.purpose === "activate"
          ? "portal.account.activated"
          : "portal.account.password_reset",
      entity: "patient",
      entityId: claimed.patient_id,
      entityLabel: accountRow.full_name,
      details: {
        loginName: accountRow.login_name,
        purpose: claimed.purpose,
        deliveryChannel: claimed.delivery_channel,
        sessionsRevoked: true,
      },
      actor: `مريض: ${accountRow.full_name}`,
    });

    return {
      ok: true,
      patientId: claimed.patient_id,
      patientNumber: accountRow.patient_number,
      fullName: accountRow.full_name,
      loginName: accountRow.login_name,
      credentialVersion: updatedAccount.credential_version,
      phoneFingerprint: currentPhoneFingerprint,
      sessionDurationMs: settings.sessionTtlHours * 60 * 60 * 1000,
      issuedAtFloorMs: updatedAccount.sessions_revoked_at.getTime(),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
