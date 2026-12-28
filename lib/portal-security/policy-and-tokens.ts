import { createHash, randomBytes } from "node:crypto";
import {
  getPool,
  messagingChannelWithSecret,
  phoneLookupForms,
  recordMessageDelivery,
} from "../db";
import type { OutboundDeps } from "../messaging-send";
import type {
  PortalOperatingMode,
  PortalPostMergeTargetPolicy,
  PortalRecoveryPhonePolicy,
  PortalSettingsConfig,
} from "../portal-settings";

export type {
  PortalOperatingMode,
  PortalPostMergeTargetPolicy,
  PortalRecoveryPhonePolicy,
};

/**
 * (0127_patient_portal_security) خدمات أمان بوابة المريض — التفعيل من الطاقم المخوّل، وروابط التفعيل/الاستعادة
 * المؤقتة أحادية الاستخدام، وإبطال الجلسات الفوري، وصلاحيات «عرض بوابة المريض» المستقلة.
 *
 * قواعد صارمة:
 * - لا تُخزَّن كلمة المرور الأصلية أو الرمز الخام أو الرابط في القاعدة أو `audit_log` أو `message_deliveries` أو السجلات.
 * - تجزئة كلمات المرور عبر `scrypt` (`hashPassword` / `verifyPassword`)، وتجزئة الرموز عبر `SHA-256`.
 * - مسار الدخول القديم برقم الملف والهاتف محذوف نهائيًا بلا أي استثناء طوارئ؛ وتُعتمد الاستعادة الحضورية الآمنة برابط مؤقت أحادي الاستخدام، مع إبقاء التفعيل وسياسات تغيير الهاتف ومدد الروابط وتعليق الحساب بعد الدمج معطّلة افتراضيًا حتى تُحسم من المالك.
 * - هوية المالك (`isOwner`) تُقرأ حصريًا من مصدر السلطة القانونية المعتمد (`lib/portal-staff-authority.ts`) ولا تُخزَّن أو تُستنتج في جدول صلاحيات البوابة.
 */

/** القيم الاسترشادية الأولية لمدد الروابط (غير معتمدة نهائيًا بعد من المالك؛ التفعيل معطّل افتراضيًا حتى تُحسم). */
export const PORTAL_ACTIVATION_TTL_MS = 60 * 60 * 1000; // 60 دقيقة (قيمة أولية مقترحة)
export const PORTAL_RESET_TTL_MS = 30 * 60 * 1000; // 30 دقيقة (قيمة أولية مقترحة)
export const PORTAL_IN_PERSON_RESET_TTL_MS = 15 * 60 * 1000; // 15 دقيقة (قيمة أولية مقترحة)

export interface PortalTokenTtlConfig {
  activationMinutes: number;
  resetMinutes: number;
  inPersonResetMinutes: number;
  activationMs: number;
  resetMs: number;
  inPersonResetMs: number;
  policyStatus: "owner_configured" | "provisional_pending_owner_decision";
}

function parseBoundedMinutes(raw: string | undefined, fallbackMinutes: number): {
  minutes: number;
  explicit: boolean;
} {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { minutes: fallbackMinutes, explicit: false };
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 5 || parsed > 1440) {
    return { minutes: fallbackMinutes, explicit: false };
  }
  return { minutes: parsed, explicit: true };
}

/**
 * قراءة تزامنية من متغيرات البيئة (تُستعمل كاحتياطي سريع؛ الفحص التشغيلي الفعلي يقرأ إعدادات القاعدة `readPortalSettings()`).
 */
export function isPatientPortalActivationEnabled(): boolean {
  return process.env.PATIENT_PORTAL_ACTIVATION_ENABLED?.trim() === "true";
}

export function getPortalRecoveryPhonePolicy(): PortalRecoveryPhonePolicy {
  const raw = process.env.PORTAL_RECOVERY_PHONE_POLICY?.trim();
  if (
    raw === "owner_only" ||
    raw === "admin_or_owner_only" ||
    raw === "portal_manager_in_person"
  ) {
    return raw;
  }
  return "disallow_inline";
}

export function getPortalPostMergeTargetPolicy(): PortalPostMergeTargetPolicy {
  const raw = process.env.PORTAL_POST_MERGE_TARGET_POLICY?.trim();
  if (raw === "keep_target_revoke_sessions" || raw === "suspend_on_conflict_or_dual") {
    return raw;
  }
  return "suspend_target";
}

export function getPortalTokenTtlConfig(): PortalTokenTtlConfig {
  const act = parseBoundedMinutes(process.env.PORTAL_ACTIVATION_TTL_MINUTES, 60);
  const rst = parseBoundedMinutes(process.env.PORTAL_RESET_TTL_MINUTES, 30);
  const inp = parseBoundedMinutes(process.env.PORTAL_IN_PERSON_RESET_TTL_MINUTES, 15);
  return {
    activationMinutes: act.minutes,
    resetMinutes: rst.minutes,
    inPersonResetMinutes: inp.minutes,
    activationMs: act.minutes * 60 * 1000,
    resetMs: rst.minutes * 60 * 1000,
    inPersonResetMs: inp.minutes * 60 * 1000,
    policyStatus:
      act.explicit && rst.explicit && inp.explicit
        ? "owner_configured"
        : "provisional_pending_owner_decision",
  };
}

export interface PortalPolicyConfigurationSummary {
  operatingMode: PortalOperatingMode;
  activationEnabled: boolean;
  allowWhatsappChannel: boolean;
  allowSmsChannel: boolean;
  allowInPersonChannel: boolean;
  recoveryPhonePolicy: PortalRecoveryPhonePolicy;
  postMergeTargetPolicy: PortalPostMergeTargetPolicy;
  tokenTtls: Omit<PortalTokenTtlConfig, "activationMs" | "resetMs" | "inPersonResetMs">;
}

export function getPortalPolicyConfigurationSummary(
  dbSettings?: PortalSettingsConfig,
): PortalPolicyConfigurationSummary {
  if (dbSettings) {
    return {
      operatingMode: dbSettings.effectiveOperatingMode,
      activationEnabled: dbSettings.effectiveOperatingMode !== "disabled",
      allowWhatsappChannel: dbSettings.allowWhatsappChannel,
      allowSmsChannel: dbSettings.allowSmsChannel,
      allowInPersonChannel: dbSettings.allowInPersonChannel,
      recoveryPhonePolicy: dbSettings.recoveryPhonePolicy,
      postMergeTargetPolicy: dbSettings.postMergeTargetPolicy,
      tokenTtls: {
        activationMinutes: dbSettings.activationTtlMinutes,
        resetMinutes: dbSettings.resetTtlMinutes,
        inPersonResetMinutes: dbSettings.inPersonResetTtlMinutes,
        policyStatus: dbSettings.updatedAt ? "owner_configured" : "provisional_pending_owner_decision",
      },
    };
  }
  const ttls = getPortalTokenTtlConfig();
  const actEnabled = isPatientPortalActivationEnabled();
  return {
    operatingMode: actEnabled ? "sandbox_test" : "disabled",
    activationEnabled: actEnabled,
    allowWhatsappChannel: true,
    allowSmsChannel: true,
    allowInPersonChannel: true,
    recoveryPhonePolicy: getPortalRecoveryPhonePolicy(),
    postMergeTargetPolicy: getPortalPostMergeTargetPolicy(),
    tokenTtls: {
      activationMinutes: ttls.activationMinutes,
      resetMinutes: ttls.resetMinutes,
      inPersonResetMinutes: ttls.inPersonResetMinutes,
      policyStatus: ttls.policyStatus,
    },
  };
}

export type PortalTokenPurpose = "activate" | "reset" | "in_person_reset";
export type PortalDeliveryChannel = "whatsapp" | "sms" | "in_person";
export type PortalAccountStatus = "pending_activation" | "active" | "disabled";

export interface PortalStaffAccess {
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
}

export interface PatientPortalAccountSummary {
  exists: boolean;
  patientId: number;
  loginName: string | null;
  status: PortalAccountStatus | "not_activated";
  credentialVersion: number | null;
  activatedAt: string | null;
  passwordUpdatedAt: string | null;
  lastLoginAt: string | null;
  sessionsRevokedAt: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  failedLoginAttempts: number;
  isLocked: boolean;
  lockedUntil: string | null;
  hasPendingToken: boolean;
  pendingTokenPurpose: PortalTokenPurpose | null;
  pendingTokenExpiresAt: string | null;
  pendingTokenChannel: PortalDeliveryChannel | null;
  hasSharedFamilyPhone: boolean;
  sharedPhonePatientsCount: number;
}

export function hashPortalActionToken(rawToken: string): string {
  return createHash("sha256")
    .update(`portal-token-v1:${rawToken.trim()}`)
    .digest("hex");
}

export function generatePortalActionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString("base64url");
  return { rawToken, tokenHash: hashPortalActionToken(rawToken) };
}

export function buildPortalActionUrl(
  baseOrigin: string,
  mode: "activate" | "reset",
  rawToken: string,
): string {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  return `${cleanOrigin}/portal?mode=${mode}&token=${encodeURIComponent(rawToken)}`;
}

export async function countPatientsSharingPhone(
  phone: string | null | undefined,
): Promise<number> {
  const forms = phoneLookupForms(phone);
  if (forms.length === 0) return 0;
  const { rows: [row] } = await getPool().query<{ c: number }>(
    `SELECT COUNT(*)::int AS c FROM patients WHERE phone = ANY($1::text[])`,
    [forms],
  );
  return row?.c ?? 0;
}

export interface PortalOutboundOptions {
  fetchImpl?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  channel?: OutboundDeps["channel"];
  record?: OutboundDeps["record"];
}

export function buildPortalOutboundDeps(
  sendOptions: PortalOutboundOptions | undefined,
  redactedLogBody: string,
): OutboundDeps {
  const baseRecord = sendOptions?.record ?? recordMessageDelivery;
  return {
    channel: sendOptions?.channel ?? messagingChannelWithSecret,
    record: (entry) =>
      baseRecord({
        ...entry,
        body: redactedLogBody,
        purpose: "portal_auth",
      }),
    fetchImpl: sendOptions?.fetchImpl,
  };
}

export function isChannelAllowedBySettings(
  channel: PortalDeliveryChannel,
  settings: PortalSettingsConfig,
): boolean {
  if (channel === "whatsapp") return settings.allowWhatsappChannel;
  if (channel === "sms") return settings.allowSmsChannel;
  if (channel === "in_person") return settings.allowInPersonChannel;
  return false;
}

export interface PortalIssueLinkResult {
  ok: boolean;
  status: number;
  code?: string;
  message: string;
  loginName?: string;
  expiresAt?: string;
  deliveryChannel?: PortalDeliveryChannel;
  /** يُعاد فقط في مسار التحقق الحضوري المباشر (`in_person`) لعرضه مرة واحدة على الشاشة دون تخزينه. */
  inPersonUrl?: string;
  /** يُعاد فقط في وضع الاختبار المعزول (`sandbox_test`) عند عدم وجود مزوّد شبكي وهمي، لمنع أي إرسال خارجي حقيقي مع إتاحة فحص الرابط اصطناعيًا. */
  sandboxSimulated?: boolean;
  sandboxUrl?: string;
}
