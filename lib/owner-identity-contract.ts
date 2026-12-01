import {
  OWNER_ONLY_OPERATIONS,
  type OwnerOnlyOperation,
} from "./staff-capability-catalogue";

export const OWNER_PROOF_TTL_MIN_SECONDS = 1;
export const OWNER_PROOF_TTL_MAX_SECONDS = 60;
export const OWNER_PROOF_DEFAULT_TTL_SECONDS = 60;
export const OWNER_TARGET_TOKEN_PREFIX = "aqlan-owner-target:v1";

export type OwnerIdentityBindingState =
  | "bound_self"
  | "bound_other"
  | "credential_rotated_self"
  | "unbound"
  | "unconfigured"
  | "unreachable";

export interface OwnerEnrollmentTarget {
  readonly clinic: string;
  readonly environment: string;
  readonly accountId: number;
  readonly credentialVersion: string;
  readonly descriptor: string;
}

export interface OwnerBindingSummary {
  readonly bindingGeneration: string;
  readonly bindingVersionHash: string;
  readonly authorizationFingerprint: string | null;
}

export interface OwnerClinicianProfileSummary {
  readonly linkedPartyId: number | null;
  readonly linkedPartyName: string | null;
  readonly clinicalCapabilityActive: boolean;
  readonly availableDoctorParties: ReadonlyArray<{
    readonly id: number;
    readonly name: string;
  }>;
}

export interface OwnerIdentityStatusPayload {
  readonly state: OwnerIdentityBindingState;
  readonly isOwner: boolean;
  readonly exclusiveOperationsAllowed: boolean;
  readonly proofServiceConfigured: boolean;
  readonly proofServiceReachable: boolean;
  readonly numberingActivationLocked: true;
  readonly account: {
    readonly id: number;
    readonly username: string;
    readonly displayName: string;
    readonly role: string;
  };
  readonly clinicianProfile: OwnerClinicianProfileSummary;
  readonly scope: {
    readonly clinic: string;
    readonly environment: string;
  } | null;
  readonly enrollmentTarget: OwnerEnrollmentTarget | null;
  readonly binding: OwnerBindingSummary | null;
  readonly exclusiveOperations: ReadonlyArray<{
    readonly key: OwnerOnlyOperation;
    readonly label: string;
  }>;
}

export const OWNER_EXCLUSIVE_OPERATION_LABELS: Readonly<
  Record<OwnerOnlyOperation, string>
> = Object.freeze({
  "staff.credentials.reset": "إعادة تعيين كلمات مرور حسابات الطاقم",
  "staff.clinician-link.change": "ربط وفك ربط حسابات الدخول بجهات الأطباء (بما في ذلك ملف المالك كطبيب)",
  "staff.role.change": "إنشاء حسابات المديرين وتغيير الأدوار وحماية الحسابات السيادية",
  "settings.security.change": "تعديل سياسات الأمان ومنح/سحب إذن «إلغاء فاتورة صادرة بالخطأ»",
  "settings.integrations.change": "إدارة التكاملات السيادية المرتبطة بهوية المالك",
});

export const OWNER_EXCLUSIVE_OPERATIONS_LIST: ReadonlyArray<{
  readonly key: OwnerOnlyOperation;
  readonly label: string;
}> = Object.freeze(
  OWNER_ONLY_OPERATIONS.map((key) =>
    Object.freeze({
      key,
      label: OWNER_EXCLUSIVE_OPERATION_LABELS[key],
    }),
  ),
);

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function isValidOwnerScopeSlug(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const bytes = utf8ByteLength(value);
  return (
    bytes >= 1 &&
    bytes <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

export function isValidOwnerCredentialVersion(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const bytes = utf8ByteLength(value);
  return bytes >= 1 && bytes <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * Validates and normalizes a 256-bit hex enrollment code.
 * Never includes the submitted value in errors or logs.
 */
export function normalizeOwnerEnrollmentCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(trimmed)) return null;
  return trimmed;
}

export function formatOwnerEnrollmentTarget(input: {
  readonly clinic: string;
  readonly environment: string;
  readonly accountId: number;
  readonly credentialVersion: string;
}): string {
  if (
    !isValidOwnerScopeSlug(input.clinic) ||
    !isValidOwnerScopeSlug(input.environment) ||
    !Number.isSafeInteger(input.accountId) ||
    input.accountId <= 0 ||
    !isValidOwnerCredentialVersion(input.credentialVersion)
  ) {
    throw new Error("بيانات هدف ربط هوية المالك غير صالحة.");
  }
  return [
    OWNER_TARGET_TOKEN_PREFIX,
    input.clinic,
    input.environment,
    String(input.accountId),
    input.credentialVersion,
  ].join(":");
}

export function parseOwnerEnrollmentTarget(raw: unknown): {
  readonly clinic: string;
  readonly environment: string;
  readonly accountId: number;
  readonly credentialVersion: string;
} | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(`${OWNER_TARGET_TOKEN_PREFIX}:`)) return null;
  const rest = trimmed.slice(OWNER_TARGET_TOKEN_PREFIX.length + 1);
  const parts = rest.split(":");
  if (parts.length !== 4) return null;
  const [clinic, environment, accountRaw, credentialVersion] = parts;
  if (!/^[1-9][0-9]*$/.test(accountRaw)) return null;
  const accountId = Number(accountRaw);
  if (
    !Number.isSafeInteger(accountId) ||
    accountId <= 0 ||
    !isValidOwnerScopeSlug(clinic) ||
    !isValidOwnerScopeSlug(environment) ||
    !isValidOwnerCredentialVersion(credentialVersion)
  ) {
    return null;
  }
  return Object.freeze({
    clinic,
    environment,
    accountId,
    credentialVersion,
  });
}
