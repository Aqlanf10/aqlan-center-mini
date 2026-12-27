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

export {
  PORTAL_ACTIVATION_TTL_MS,
  PORTAL_RESET_TTL_MS,
  PORTAL_IN_PERSON_RESET_TTL_MS,
  isPatientPortalActivationEnabled,
  getPortalRecoveryPhonePolicy,
  getPortalPostMergeTargetPolicy,
  getPortalTokenTtlConfig,
  getPortalPolicyConfigurationSummary,
  hashPortalActionToken,
  generatePortalActionToken,
  buildPortalActionUrl,
  countPatientsSharingPhone,
  type PortalOperatingMode,
  type PortalPostMergeTargetPolicy,
  type PortalRecoveryPhonePolicy,
  type PortalTokenTtlConfig,
  type PortalPolicyConfigurationSummary,
  type PortalTokenPurpose,
  type PortalDeliveryChannel,
  type PortalAccountStatus,
  type PortalStaffAccess,
  type PatientPortalAccountSummary,
  type PortalOutboundOptions,
  type PortalIssueLinkResult,
} from "./portal-security/policy-and-tokens";

export { getPortalStaffAccess } from "./portal-security/staff-authority";

export {
  listPortalStaffGrants,
  updatePortalStaffGrant,
  type PortalStaffGrantRow,
} from "./portal-security/staff-grants";

export { issuePortalActivation } from "./portal-security/issue-activation";

export { issuePortalPasswordReset } from "./portal-security/issue-reset";

export {
  getPatientPortalAccountSummary,
  setPortalAccountStatusByStaff,
  getPortalMigrationReadinessSummary,
  type PortalMigrationReadinessSummary,
} from "./portal-security/account-management";

export {
  inspectPortalActionToken,
  redeemPortalActionToken,
} from "./portal-security/token-redemption";

export {
  authenticatePortalAccountWithPolicy,
  authenticatePortalAccount,
  changePortalPasswordByPatient,
  revokePortalSessionByPatient,
  verifyLivePortalPatientSession,
  type PortalAuthenticatedAccount,
  type PortalAuthenticationOutcome,
} from "./portal-security/session-and-auth";
