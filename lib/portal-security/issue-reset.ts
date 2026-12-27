import type { SessionPayload } from "../auth";
import {
  getPatient,
  getPool,
  recordAudit,
  recordMessageDelivery,
  updatePatient,
} from "../db";
import { samePhone } from "../duplicates";
import { sendOutbound } from "../messaging-send";
import { portalPhoneFingerprint } from "../portal";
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
  type PortalTokenPurpose,
} from "./policy-and-tokens";
import {
  canStaffActOnPatientPortal,
  evaluatePortalStaffAuthority,
} from "./staff-authority";

export async function issuePortalPasswordReset(
  input: {
    actorSession: SessionPayload;
    patientId: number;
    deliveryChannel: PortalDeliveryChannel;
    /** للهاتف المسجّل عند الإرسال الهاتفي المعتاد عبر واتساب/SMS — يجب أن يطابق هاتف الملف بعد تحقق الموظف. */
    verifiedPhone?: string | null;
    /** عند حضور المريض شخصيًا والتحقق من هويته، يمكن تحديث وسيلة التواصل وإرسال الرابط المؤقت أحادي الاستخدام إليها أو تسليمه حضوريًا. */
    inPersonVerified?: boolean;
    updatedPhone?: string | null;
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
  if (!access.canIssueReset) {
    return { ok: false, status: 403, message: "غير مصرّح لك بإصدار روابط استعادة بوابة المرضى." };
  }
  if (!(await canStaffActOnPatientPortal(authority, input.actorSession, input.patientId, access.canIssueReset))) {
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

  let patient = await getPatient(input.patientId);
  if (!patient) {
    return { ok: false, status: 404, message: "ملف المريض غير موجود." };
  }

  const pool = getPool();
  const { rows: [account] } = await pool.query<{
    login_name: string;
    status: PortalAccountStatus;
  }>(
    `SELECT login_name, status FROM patient_portal_accounts WHERE patient_id = $1`,
    [input.patientId],
  );
  if (!account) {
    return {
      ok: false,
      status: 404,
      code: "not_activated",
      message: "لم يُفعَّل حساب بوابة لهذا المريض بعد. ابدأ بتفعيل الحساب أولًا.",
    };
  }
  if (account.status === "disabled") {
    return {
      ok: false,
      status: 409,
      code: "account_disabled",
      message: "حساب البوابة معطّل حاليًا. أعد تمكين الحساب أولًا.",
    };
  }

  if (
    input.deliveryChannel !== "whatsapp" &&
    input.deliveryChannel !== "sms" &&
    input.deliveryChannel !== "in_person"
  ) {
    return { ok: false, status: 400, message: "وسيلة إرسال الاستعادة غير صالحة." };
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
  const isInPersonFlow =
    Boolean(input.inPersonVerified) || input.deliveryChannel === "in_person";
  let contactPhoneUpdated = false;

  let purpose: PortalTokenPurpose;
  let ttlMinutes: number;
  if (isInPersonFlow) {
    if (note.length < 8) {
      return {
        ok: false,
        status: 400,
        message:
          "مسار التحقق الحضوري عند فقد وسيلة الاتصال يتطلّب توثيق طريقة التحقق من هوية المريض (8 أحرف على الأقل).",
      };
    }
    const trimmedUpdatedPhone =
      typeof input.updatedPhone === "string" ? input.updatedPhone.trim() : "";
    if (trimmedUpdatedPhone.length > 0) {
      const phonePolicy = settings.recoveryPhonePolicy;
      if (phonePolicy === "disallow_inline") {
        return {
          ok: false,
          status: 409,
          code: "phone_change_policy_pending",
          message:
            "تغيير رقم الهاتف المسجّل ضمن استعادة حساب البوابة موقوف افتراضيًا حتى اعتماد سياسة تغيير الهاتف من المالك. حدّث الهاتف وفق مسار ملف المريض المعتمد أو سلّم رابط الاستعادة حضوريًا.",
        };
      }
      if (phonePolicy === "owner_only" && !access.isOwner) {
        return {
          ok: false,
          status: 403,
          code: "phone_change_owner_required",
          message: "تغيير رقم الهاتف أثناء استعادة البوابة محصور بمالك العيادة المعتمد فقط.",
        };
      }
      if (
        phonePolicy === "admin_or_owner_only" &&
        !access.isOwner &&
        !(access.role === "admin" && access.canChangeRecoveryPhone)
      ) {
        return {
          ok: false,
          status: 403,
          code: "phone_change_admin_required",
          message:
            "تغيير رقم الهاتف أثناء استعادة البوابة محصور بالمالك أو الإدارة المعتمدة فقط.",
        };
      }
      if (phonePolicy === "portal_manager_in_person" && !access.canChangeRecoveryPhone) {
        return {
          ok: false,
          status: 403,
          code: "phone_change_permission_denied",
          message: "غير مصرّح لك بتعديل رقم هاتف الاستعادة لهذا الحساب.",
        };
      }
      if (trimmedUpdatedPhone.replace(/\D/g, "").length < 9) {
        return {
          ok: false,
          status: 400,
          code: "invalid_phone",
          message: "رقم الهاتف المحدّث غير صالح (يجب أن يتضمّن 9 أرقام على الأقل).",
        };
      }
      const updated = await updatePatient(input.patientId, { phone: trimmedUpdatedPhone });
      if (!updated) {
        return { ok: false, status: 404, message: "ملف المريض غير موجود." };
      }
      patient = updated;
      contactPhoneUpdated = true;
    }
    if (
      input.deliveryChannel !== "in_person" &&
      (!patient.phone || patient.phone.replace(/\D/g, "").length < 9)
    ) {
      return {
        ok: false,
        status: 400,
        message:
          "لا يوجد رقم هاتف صالح مسجّل في ملف المريض لإرسال الرابط عبر واتساب أو SMS؛ استعمل التسليم الحضوري المباشر.",
      };
    }
    purpose = "in_person_reset";
    ttlMinutes =
      input.deliveryChannel === "in_person"
        ? settings.inPersonResetTtlMinutes
        : settings.resetTtlMinutes;
  } else {
    if (!patient.phone || patient.phone.replace(/\D/g, "").length < 9) {
      return {
        ok: false,
        status: 400,
        message:
          "لا يوجد رقم هاتف صالح مسجّل في ملف المريض. استعمل مسار التحقق الحضوري المباشر.",
      };
    }
    const givenPhone = typeof input.verifiedPhone === "string" ? input.verifiedPhone.trim() : "";
    if (!givenPhone || !samePhone(patient.phone, givenPhone)) {
      return {
        ok: false,
        status: 400,
        code: "phone_mismatch",
        message:
          "يجب تأكيد رقم الهاتف المسجّل في ملف المريض بعد التحقق من هويته قبل إرسال رابط الاستعادة.",
      };
    }
    if (hasSharedFamilyPhone && note.length < 8) {
      return {
        ok: false,
        status: 400,
        code: "shared_phone_verification_required",
        message:
          "هذا الهاتف مشترك بين أكثر من ملف عائلي؛ لا يكفي تأكيد الهاتف وحده، بل يجب توثيق التحقق من هوية صاحب الملف ورقم ملفه (8 أحرف على الأقل).",
      };
    }
    if (note.length < 5) {
      return {
        ok: false,
        status: 400,
        message: "وثّق بإيجاز التحقق من هوية المريض قبل إرسال رابط إعادة التعيين (5 أحرف على الأقل).",
      };
    }
    purpose = "reset";
    ttlMinutes = settings.resetTtlMinutes;
  }

  const { rawToken, tokenHash } = generatePortalActionToken();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
  const phoneFingerprint = portalPhoneFingerprint(patient.phone);

  const client = await pool.connect();
  let tokenId = 0;
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE patient_portal_tokens
          SET invalidated_at = NOW(),
              invalidation_reason = 'superseded'
        WHERE patient_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
      [input.patientId],
    );
    const { rows: [inserted] } = await client.query<{ id: string }>(
      `INSERT INTO patient_portal_tokens (
         patient_id, token_hash, purpose, delivery_channel, phone_fingerprint,
         issued_by_user_id, verification_note, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id::text AS id`,
      [
        input.patientId,
        tokenHash,
        purpose,
        input.deliveryChannel,
        phoneFingerprint,
        access.userId,
        note,
        expiresAt.toISOString(),
      ],
    );
    tokenId = Number(inserted.id);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  const actionUrl = buildPortalActionUrl(input.baseOrigin, "reset", rawToken);
  const redactedLogBody = `[رابط استعادة كلمة مرور البوابة محجوب أمنيًا — اسم المستخدم: ${account.login_name}]`;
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
        `مرحباً ${patient.fullName}، بناءً على طلبكم بعد التحقق من هويتكم في مركز عقلان:\n` +
        `رقم الملف: ${patient.patientNumber}\n` +
        `اسم المستخدم: ${account.login_name}\n` +
        `رابط إعادة تعيين كلمة المرور (صالح لمدة ${ttlMinutes} دقيقة ويُستخدم مرة واحدة فقط):\n` +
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
          action: "portal.account.reset_delivery_failed",
          entity: "patient",
          entityId: patient.id,
          entityLabel: patient.fullName,
          details: {
            loginName: account.login_name,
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
            "تعذّر إرسال رابط إعادة التعيين؛ أُبطل الرابط تلقائيًا.",
        };
      }
    }
  }

  await recordAudit({
    action:
      purpose === "in_person_reset"
        ? "portal.account.in_person_reset_issued"
        : "portal.account.reset_issued",
    entity: "patient",
    entityId: patient.id,
    entityLabel: patient.fullName,
    details: {
      loginName: account.login_name,
      purpose,
      deliveryChannel: input.deliveryChannel,
      contactPhoneUpdated,
      expiresAt: expiresAt.toISOString(),
      verificationNote: note,
      ...(sandboxSimulated ? { sandboxSimulated: true } : {}),
      ...(hasSharedFamilyPhone ? { sharedFamilyPhone: true, sharedPhonePatientsCount } : {}),
    },
    actor: access.username,
    actorRole: access.role,
  });

  return {
    ok: true,
    status: 200,
    message:
      input.deliveryChannel === "in_person"
        ? `أُصدر رابط الاستعادة الحضوري أحادي الاستخدام (صالح لمدة ${ttlMinutes} دقيقة).`
        : sandboxSimulated
          ? `أُصدر رابط الاستعادة في وضع الاختبار المعزول دون إرسال رسالة خارجية فعلية (صالح لمدة ${ttlMinutes} دقيقة).`
          : "أُرسل رابط إعادة تعيين كلمة المرور المؤقت أحادي الاستخدام إلى هاتف المريض المسجّل.",
    loginName: account.login_name,
    expiresAt: expiresAt.toISOString(),
    deliveryChannel: input.deliveryChannel,
    ...(input.deliveryChannel === "in_person" ? { inPersonUrl: actionUrl } : {}),
    ...(sandboxSimulated ? { sandboxSimulated: true, sandboxUrl: actionUrl } : {}),
  };
}
