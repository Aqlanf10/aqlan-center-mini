import type { SessionPayload } from "../auth";
import {
  getPatient,
  getPool,
  recordAudit,
  recordMessageDelivery,
} from "../db";
import { sendOutbound } from "../messaging-send";
import { portalPhoneFingerprint, validatePortalLoginName } from "../portal";
import { readPortalSettings } from "../portal-settings";
import {
  buildPortalActionUrl,
  buildPortalOutboundDeps,
  countPatientsSharingPhone,
  generatePortalActionToken,
  isChannelAllowedBySettings,
  type PortalAccountStatus,
  type PortalDeliveryChannel,
  type PortalIssueLinkResult,
  type PortalOutboundOptions,
} from "./policy-and-tokens";
import {
  canStaffActOnPatientPortal,
  evaluatePortalStaffAuthority,
} from "./staff-authority";

export async function issuePortalActivation(
  input: {
    actorSession: SessionPayload;
    patientId: number;
    loginName: string;
    deliveryChannel: PortalDeliveryChannel;
    verificationNote?: string | null;
    baseOrigin: string;
  },
  sendOptions?: PortalOutboundOptions,
): Promise<PortalIssueLinkResult> {
  const authority = await evaluatePortalStaffAuthority(
    input.actorSession.userId,
    input.actorSession,
  );
  if (!authority || !authority.access.isActive) {
    return { ok: false, status: 401, message: "انتهت الجلسة." };
  }
  const access = authority.access;
  if (!access.canIssueActivation) {
    return { ok: false, status: 403, message: "غير مصرّح لك بتفعيل حسابات بوابة المرضى." };
  }
  if (!(await canStaffActOnPatientPortal(authority, input.actorSession, input.patientId, access.canIssueActivation))) {
    return { ok: false, status: 403, message: "غير مصرّح لك بالوصول إلى ملف هذا المريض." };
  }

  const settings = await readPortalSettings();
  if (settings.effectiveOperatingMode === "disabled") {
    return {
      ok: false,
      status: 503,
      code: "portal_activation_disabled_pending_policy",
      message:
        "تفعيل حسابات بوابة المريض معطّل افتراضيًا حتى اعتماد سياسات الاستعادة ومدد الروابط ودمج الملفات من المالك.",
    };
  }

  const loginVerdict = validatePortalLoginName(input.loginName);
  if (!loginVerdict.ok) {
    return { ok: false, status: 400, message: loginVerdict.message };
  }
  const normalizedLogin = loginVerdict.value;

  const patient = await getPatient(input.patientId);
  if (!patient) {
    return { ok: false, status: 404, message: "ملف المريض غير موجود." };
  }

  if (
    input.deliveryChannel !== "whatsapp" &&
    input.deliveryChannel !== "sms" &&
    input.deliveryChannel !== "in_person"
  ) {
    return { ok: false, status: 400, message: "وسيلة إرسال التفعيل غير صالحة." };
  }
  if (!isChannelAllowedBySettings(input.deliveryChannel, settings)) {
    return {
      ok: false,
      status: 403,
      code: "delivery_channel_disabled",
      message: "وسيلة الإرسال المختارة معطّلة حاليًا في إعدادات بوابة المريض.",
    };
  }

  const sharedPhonePatientsCount = await countPatientsSharingPhone(patient.phone);
  const hasSharedFamilyPhone = sharedPhonePatientsCount > 1;
  const note =
    typeof input.verificationNote === "string"
      ? input.verificationNote.trim().slice(0, 500)
      : "";
  if (input.deliveryChannel === "in_person" && note.length < 8) {
    return {
      ok: false,
      status: 400,
      message:
        "التفعيل الحضوري المباشر يتطلّب تدوين ملاحظة التحقق من هوية المريض حضوريًا (8 أحرف على الأقل).",
    };
  }
  if (hasSharedFamilyPhone && note.length < 8) {
    return {
      ok: false,
      status: 400,
      code: "shared_phone_verification_required",
      message:
        "هذا الهاتف مشترك بين أكثر من ملف عائلي؛ يجب توثيق التحقق من اسم المريض ورقم ملفه وهويته (8 أحرف على الأقل) قبل إصدار الرابط.",
    };
  }
  if (
    input.deliveryChannel !== "in_person" &&
    (!patient.phone || patient.phone.replace(/\D/g, "").length < 9)
  ) {
    return {
      ok: false,
      status: 400,
      message: "لا يوجد رقم هاتف صالح مسجّل في ملف المريض لإرسال رابط التفعيل.",
    };
  }

  const pool = getPool();
  const { rows: [existingForPatient] } = await pool.query<{
    status: PortalAccountStatus;
    login_name: string;
  }>(
    `SELECT status, login_name FROM patient_portal_accounts WHERE patient_id = $1`,
    [input.patientId],
  );
  if (existingForPatient?.status === "active") {
    return {
      ok: false,
      status: 409,
      code: "already_active",
      message:
        "حساب البوابة مفعّل مسبقًا لهذا المريض. استخدم استعادة كلمة المرور عند الحاجة.",
    };
  }
  if (existingForPatient?.status === "disabled") {
    return {
      ok: false,
      status: 409,
      code: "account_disabled",
      message: "حساب البوابة معطّل حاليًا. أعد تمكين الحساب أولًا قبل إرسال رابط جديد.",
    };
  }

  const { rows: [collision] } = await pool.query<{ patient_id: number }>(
    `SELECT patient_id FROM patient_portal_accounts WHERE LOWER(login_name) = LOWER($1) AND patient_id <> $2 LIMIT 1`,
    [normalizedLogin, input.patientId],
  );
  if (collision) {
    return {
      ok: false,
      status: 409,
      code: "username_taken",
      message: "اسم المستخدم مستخدم بالفعل لمريض آخر. اختر اسم مستخدم مختلفًا.",
    };
  }

  const activationMinutes = settings.activationTtlMinutes;
  const { rawToken, tokenHash } = generatePortalActionToken();
  const expiresAt = new Date(Date.now() + activationMinutes * 60 * 1000);
  const phoneFingerprint = portalPhoneFingerprint(patient.phone);

  const client = await pool.connect();
  let tokenId = 0;
  try {
    await client.query("BEGIN");
    const { rows: upsertedAccount } = await client.query<{ patient_id: number }>(
      `INSERT INTO patient_portal_accounts (
         patient_id, login_name, status, phone_fingerprint, activated_by_user_id, updated_at
       ) VALUES ($1, $2, 'pending_activation', $3, $4, NOW())
       ON CONFLICT (patient_id) DO UPDATE SET
         login_name = EXCLUDED.login_name,
         phone_fingerprint = EXCLUDED.phone_fingerprint,
         activated_by_user_id = EXCLUDED.activated_by_user_id,
         updated_at = NOW()
       WHERE patient_portal_accounts.status = 'pending_activation'
       RETURNING patient_id`,
      [input.patientId, normalizedLogin, phoneFingerprint, access.userId],
    );
    if (upsertedAccount.length === 0) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "account_state_changed",
        message: "تغيّرت حالة حساب البوابة أثناء التفعيل. حدّث الصفحة وراجع حالة الحساب.",
      };
    }
    await client.query(
      `UPDATE patient_portal_tokens
          SET invalidated_at = NOW(),
              invalidation_reason = 'superseded'
        WHERE patient_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
      [input.patientId],
    );
    const { rows: [insertedToken] } = await client.query<{ id: string }>(
      `INSERT INTO patient_portal_tokens (
         patient_id, token_hash, purpose, delivery_channel, phone_fingerprint,
         issued_by_user_id, verification_note, expires_at
       ) VALUES ($1, $2, 'activate', $3, $4, $5, $6, $7)
       RETURNING id::text AS id`,
      [
        input.patientId,
        tokenHash,
        input.deliveryChannel,
        phoneFingerprint,
        access.userId,
        note || null,
        expiresAt.toISOString(),
      ],
    );
    tokenId = Number(insertedToken.id);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    const pgCode = (error as { code?: string } | null)?.code;
    if (pgCode === "23505") {
      return {
        ok: false,
        status: 409,
        code: "username_taken",
        message: "اسم المستخدم مستخدم بالفعل لمريض آخر.",
      };
    }
    throw error;
  } finally {
    client.release();
  }

  const actionUrl = buildPortalActionUrl(input.baseOrigin, "activate", rawToken);
  const redactedLogBody = `[رابط تفعيل بوابة المريض محجوب أمنيًا — اسم المستخدم: ${normalizedLogin}]`;
  let sandboxSimulated = false;

  if (input.deliveryChannel !== "in_person") {
    if (settings.effectiveOperatingMode === "sandbox_test" && !sendOptions?.fetchImpl) {
      sandboxSimulated = true;
      const recordFn = sendOptions?.record ?? recordMessageDelivery;
      await recordFn({
        channel: input.deliveryChannel,
        patientId: patient.id,
        counterpart: patient.phone!,
        subject: null,
        body: redactedLogBody,
        purpose: "portal_auth",
        status: "sent",
        providerMessageId: "sandbox-simulated",
        error: null,
        createdBy: access.username,
      }).catch(() => null);
    } else {
      const bodyText =
        `مرحباً ${patient.fullName}، تم تفعيل حسابكم في بوابة المريض بمركز عقلان.\n` +
        `رقم الملف: ${patient.patientNumber}\n` +
        `اسم المستخدم: ${normalizedLogin}\n` +
        `لتعيين كلمة المرور الخاصة بكم (الرابط صالح لمدة ${activationMinutes} دقيقة ويُستخدم مرة واحدة فقط):\n` +
        `${actionUrl}`;
      const delivery = await sendOutbound(
        {
          channel: input.deliveryChannel,
          purpose: "manual",
          patientId: patient.id,
          to: patient.phone!,
          body: bodyText,
          actor: access.username,
        },
        buildPortalOutboundDeps(sendOptions, redactedLogBody),
      );
      if (!delivery.ok) {
        await pool.query(
          `UPDATE patient_portal_tokens
              SET invalidated_at = NOW(),
                  invalidation_reason = 'delivery_failed'
            WHERE id = $1 AND used_at IS NULL`,
          [tokenId],
        );
        await recordAudit({
          action: "portal.account.activate_delivery_failed",
          entity: "patient",
          entityId: patient.id,
          entityLabel: patient.fullName,
          details: {
            loginName: normalizedLogin,
            deliveryChannel: input.deliveryChannel,
            deliveryStatus: delivery.status,
            errorMessage: delivery.message,
          },
          actor: access.username,
          actorRole: access.role,
        });
        return {
          ok: false,
          status: 502,
          code: "delivery_failed",
          message:
            delivery.message ||
            "تعذّر إرسال رابط التفعيل عبر القناة المختارة؛ أُبطل الرابط تلقائيًا.",
        };
      }
    }
  }

  await recordAudit({
    action: "portal.account.activate_issued",
    entity: "patient",
    entityId: patient.id,
    entityLabel: patient.fullName,
    details: {
      loginName: normalizedLogin,
      deliveryChannel: input.deliveryChannel,
      expiresAt: expiresAt.toISOString(),
      ...(sandboxSimulated ? { sandboxSimulated: true } : {}),
      ...(hasSharedFamilyPhone ? { sharedFamilyPhone: true, sharedPhonePatientsCount } : {}),
      ...(note ? { verificationNote: note } : {}),
    },
    actor: access.username,
    actorRole: access.role,
  });

  return {
    ok: true,
    status: 200,
    message:
      input.deliveryChannel === "in_person"
        ? `أُصدر رابط التفعيل الحضوري أحادي الاستخدام (صالح لمدة ${activationMinutes} دقيقة).`
        : sandboxSimulated
          ? `أُصدر رابط التفعيل في وضع الاختبار المعزول دون إرسال رسالة خارجية فعلية (صالح لمدة ${activationMinutes} دقيقة).`
          : "أُرسل رابط تفعيل البوابة أحادي الاستخدام إلى هاتف المريض المسجّل.",
    loginName: normalizedLogin,
    expiresAt: expiresAt.toISOString(),
    deliveryChannel: input.deliveryChannel,
    ...(input.deliveryChannel === "in_person" ? { inPersonUrl: actionUrl } : {}),
    ...(sandboxSimulated ? { sandboxSimulated: true, sandboxUrl: actionUrl } : {}),
  };
}
