import { CLINIC_ZONE_FALLBACK } from "./clinicZone";
import type { DbClient } from "./db";
import { clinicDateString } from "./schedule";

export class StaffLifecyclePolicyError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StaffLifecyclePolicyError";
  }
}

export type StaffLifecycleAction =
  | "security_suspend"
  | "security_unsuspend"
  | "service_terminate"
  | "service_reactivate";

export interface StaffServiceTerminationSummary {
  readonly id: string;
  readonly staffId: number;
  readonly effectiveDate: string;
  readonly effectiveAt: string;
  readonly isEffectiveNow: boolean;
  readonly status: "scheduled" | "effective";
  readonly reason: string;
  readonly recordedBy: string;
  readonly recordedAt: string;
}

export interface UserAccessSuspensionSummary {
  readonly id: string;
  readonly userId: number;
  readonly reason: string;
  readonly suspendedBy: string;
  readonly suspendedAt: string;
}

export interface StaffLifecyclePreview {
  readonly staffId: number;
  readonly fullName: string;
  readonly workStatus: string;
  readonly endDate: string | null;
  readonly linkedUserId: number | null;
  readonly isProtectedOwner: boolean;
  readonly schemaReady: boolean;
  readonly mutationEnabled: boolean;
  readonly mutationBlockedCode: string | null;
  readonly mutationBlockedMessage: string | null;
  readonly termination: StaffServiceTerminationSummary | null;
  readonly separationGuarantees: {
    readonly securitySuspensionIndependent: true;
    readonly financialPartyPreserved: true;
    readonly unpaidPayablesPreserved: true;
    readonly reactivationAutoRestoresPermissions: false;
    readonly futureEffectiveDateCutsAccessEarly: false;
  };
}

export interface UserSuspensionPreview {
  readonly userId: number;
  readonly username: string;
  readonly role: string;
  readonly isActive: boolean;
  readonly isProtectedOwner: boolean;
  readonly isSelf: boolean;
  readonly isLastActiveAdmin: boolean;
  readonly schemaReady: boolean;
  readonly mutationEnabled: boolean;
  readonly mutationBlockedCode: string | null;
  readonly mutationBlockedMessage: string | null;
  readonly suspension: UserAccessSuspensionSummary | null;
  readonly separationGuarantees: {
    readonly hrWorkStatusUntouched: true;
    readonly contractsAndPayrollUntouched: true;
    readonly financialPartyUntouched: true;
    readonly auditTrailMandatory: true;
  };
}

export function normalizeLifecycleReason(raw: unknown, emptyMessage: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length < 3 || trimmed.length > 500) {
    throw new StaffLifecyclePolicyError("reason_required", 400, emptyMessage);
  }
  return trimmed;
}

export function evaluateServiceTerminationTiming(
  input: { immediate?: boolean; effectiveDate?: unknown },
  now = new Date(),
): { effectiveDate: string; status: "effective" | "scheduled"; cutsAccessImmediately: boolean } {
  const today = clinicDateString(now, CLINIC_ZONE_FALLBACK);
  if (input.immediate === true || input.effectiveDate === undefined || input.effectiveDate === null || input.effectiveDate === "") {
    return { effectiveDate: today, status: "effective", cutsAccessImmediately: true };
  }
  const rawDate = typeof input.effectiveDate === "string" ? input.effectiveDate.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    throw new StaffLifecyclePolicyError(
      "invalid_effective_date",
      400,
      "أدخل تاريخ سريان صالحًا بصيغة YYYY-MM-DD.",
    );
  }
  const parsed = Date.parse(`${rawDate}T00:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== rawDate) {
    throw new StaffLifecyclePolicyError(
      "invalid_effective_date",
      400,
      "تاريخ سريان إنهاء الخدمة غير صالح.",
    );
  }
  const dueNow = rawDate <= today;
  return {
    effectiveDate: rawDate,
    status: dueNow ? "effective" : "scheduled",
    cutsAccessImmediately: dueNow,
  };
}

export function evaluateSecuritySuspensionDecision(input: {
  targetUserId: number;
  actorUserId: number;
  protectedOwnerUserId: number | null;
  targetRole: string;
  targetIsActive: boolean;
  activeAdminCount: number;
  reason: unknown;
}): { allowed: true; reason: string; hrWorkStatusUntouched: true; financialPartyUntouched: true } {
  if (!Number.isSafeInteger(input.targetUserId) || input.targetUserId <= 0) {
    throw new StaffLifecyclePolicyError("invalid_user_id", 400, "معرّف الحساب غير صالح.");
  }
  if (input.protectedOwnerUserId !== null && input.targetUserId === input.protectedOwnerUserId) {
    throw new StaffLifecyclePolicyError(
      "owner_account_protected",
      403,
      "حساب المالك الموثّق محمي ولا يجوز تعليق دخوله أو تعطيله.",
    );
  }
  if (input.targetUserId === input.actorUserId) {
    throw new StaffLifecyclePolicyError(
      "self_suspension_forbidden",
      409,
      "لا يمكنك تعليق دخول حسابك الحالي بنفسك.",
    );
  }
  const reason = normalizeLifecycleReason(
    input.reason,
    "اذكر سبب تعليق الدخول الأمني (3 أحرف على الأقل).",
  );
  if (input.targetRole === "admin" && input.targetIsActive && input.activeAdminCount <= 1) {
    throw new StaffLifecyclePolicyError(
      "last_admin_protected",
      409,
      "لا يمكن تعليق دخول آخر مدير فاعل في النظام.",
    );
  }
  return {
    allowed: true,
    reason,
    hrWorkStatusUntouched: true,
    financialPartyUntouched: true,
  };
}

export function evaluateServiceTerminationDecision(input: {
  staffId: number;
  linkedUserIds: readonly number[];
  protectedOwnerUserId: number | null;
  reason: unknown;
  immediate?: boolean;
  effectiveDate?: unknown;
  now?: Date;
}): {
  allowed: true;
  reason: string;
  effectiveDate: string;
  status: "effective" | "scheduled";
  cutsAccessImmediately: boolean;
  financialPartyPreserved: true;
  unpaidPayablesPreserved: true;
} {
  if (!Number.isSafeInteger(input.staffId) || input.staffId <= 0) {
    throw new StaffLifecyclePolicyError("invalid_staff_id", 400, "معرّف ملف الموظف غير صالح.");
  }
  if (
    input.protectedOwnerUserId !== null &&
    input.linkedUserIds.includes(input.protectedOwnerUserId)
  ) {
    throw new StaffLifecyclePolicyError(
      "owner_account_protected",
      403,
      "حساب المالك الموثّق محمي ولا يجوز إنهاء خدمته أو عزله عبر هذا المسار.",
    );
  }
  const reason = normalizeLifecycleReason(input.reason, "اذكر سبب إنهاء الخدمة (3 أحرف على الأقل).");
  const timing = evaluateServiceTerminationTiming(
    { immediate: input.immediate, effectiveDate: input.effectiveDate },
    input.now,
  );
  return {
    allowed: true,
    reason,
    ...timing,
    financialPartyPreserved: true,
    unpaidPayablesPreserved: true,
  };
}

export async function previewStaffLifecycleOn(
  client: DbClient,
  staffId: number,
  protectedOwnerUserId: number | null,
): Promise<StaffLifecyclePreview> {
  const { rows: [staff] } = await client.query<{
    id: number;
    full_name: string;
    user_id: number | null;
    work_status: string;
    end_date: string | null;
  }>(
    `SELECT id, full_name, user_id, work_status, end_date::text AS end_date
       FROM hr_staff
      WHERE id = $1`,
    [staffId],
  );
  if (!staff) {
    throw new StaffLifecyclePolicyError("staff_not_found", 404, "ملف الموظف غير موجود.");
  }

  const { rows: [reg] } = await client.query<{
    has_terminations: boolean;
    has_account_links: boolean;
  }>(
    `SELECT to_regclass('public.hr_service_terminations') IS NOT NULL AS has_terminations,
            to_regclass('public.hr_staff_account_links') IS NOT NULL AS has_account_links`,
  );

  let isProtectedOwner =
    protectedOwnerUserId !== null &&
    staff.user_id !== null &&
    Number(staff.user_id) === protectedOwnerUserId;

  if (!isProtectedOwner && protectedOwnerUserId !== null && reg?.has_account_links) {
    const { rows: [link] } = await client.query<{ linked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM hr_staff_account_links
          WHERE staff_id = $1 AND user_id = $2 AND closed_at IS NULL
       ) AS linked`,
      [staff.id, protectedOwnerUserId],
    );
    isProtectedOwner = Boolean(link?.linked);
  }

  let termination: StaffServiceTerminationSummary | null = null;
  const schemaReady = Boolean(reg?.has_terminations);
  if (schemaReady) {
    const { rows } = await client.query<{
      id: string;
      staff_id: number;
      effective_date: string;
      effective_at: Date | string;
      is_effective_now: boolean;
      reason: string;
      recorded_by: string;
      recorded_at: Date | string;
    }>(
      `SELECT id::text AS id, staff_id, effective_date::text AS effective_date,
              effective_at, (effective_at <= clock_timestamp()) AS is_effective_now,
              reason, recorded_by, recorded_at
         FROM hr_service_terminations
        WHERE staff_id = $1 AND reactivated_at IS NULL
        ORDER BY id DESC
        LIMIT 1`,
      [staff.id],
    );
    const row = rows[0];
    if (row) {
      termination = {
        id: row.id,
        staffId: Number(row.staff_id),
        effectiveDate: row.effective_date,
        effectiveAt:
          row.effective_at instanceof Date
            ? row.effective_at.toISOString()
            : new Date(String(row.effective_at)).toISOString(),
        isEffectiveNow: Boolean(row.is_effective_now),
        status: row.is_effective_now ? "effective" : "scheduled",
        reason: row.reason,
        recordedBy: row.recorded_by,
        recordedAt:
          row.recorded_at instanceof Date
            ? row.recorded_at.toISOString()
            : new Date(String(row.recorded_at)).toISOString(),
      };
    }
  }

  const mutationBlockedCode = isProtectedOwner
    ? "owner_account_protected"
    : !schemaReady
      ? "lifecycle_schema_not_installed"
      : "mutation_pending_coordinator_hook";
  const mutationBlockedMessage = isProtectedOwner
    ? "حساب المالك الموثّق محمي ولا يجوز إنهاء خدمته أو عزله عبر هذا المسار."
    : !schemaReady
      ? "جدول إنهاء الخدمة (hr_service_terminations) مقترح ولم يُفعَّل بعد في قاعدة بيانات Mini. الشاشة في وضع المعاينة فقط."
      : "التنفيذ الفعلي معلّق لحين ربط حارس الجلسات في lib/session.ts وlib/auth.ts بواسطة المنسق.";

  return {
    staffId: Number(staff.id),
    fullName: staff.full_name,
    workStatus: staff.work_status,
    endDate: staff.end_date,
    linkedUserId: staff.user_id === null ? null : Number(staff.user_id),
    isProtectedOwner,
    schemaReady,
    mutationEnabled: false,
    mutationBlockedCode,
    mutationBlockedMessage,
    termination,
    separationGuarantees: {
      securitySuspensionIndependent: true,
      financialPartyPreserved: true,
      unpaidPayablesPreserved: true,
      reactivationAutoRestoresPermissions: false,
      futureEffectiveDateCutsAccessEarly: false,
    },
  };
}

export async function previewUserSuspensionOn(
  client: DbClient,
  targetUserId: number,
  actorUserId: number,
  protectedOwnerUserId: number | null,
): Promise<UserSuspensionPreview> {
  const { rows: [user] } = await client.query<{
    id: number;
    username: string;
    role: string;
    is_active: boolean;
  }>("SELECT id, username, role, is_active FROM users WHERE id = $1", [targetUserId]);
  if (!user) {
    throw new StaffLifecyclePolicyError("user_not_found", 404, "الحساب غير موجود.");
  }

  const { rows: [adminCountRow] } = await client.query<{ active_admins: number }>(
    "SELECT COUNT(*)::int AS active_admins FROM users WHERE role = 'admin' AND is_active = TRUE",
  );
  const { rows: [reg] } = await client.query<{ has_suspensions: boolean }>(
    "SELECT to_regclass('public.user_access_suspensions') IS NOT NULL AS has_suspensions",
  );

  const isProtectedOwner =
    protectedOwnerUserId !== null && Number(user.id) === protectedOwnerUserId;
  const isSelf = Number(user.id) === actorUserId;
  const isLastActiveAdmin =
    user.role === "admin" && user.is_active && Number(adminCountRow?.active_admins ?? 0) <= 1;
  const schemaReady = Boolean(reg?.has_suspensions);

  let suspension: UserAccessSuspensionSummary | null = null;
  if (schemaReady) {
    const { rows } = await client.query<{
      id: string;
      user_id: number;
      reason: string;
      suspended_by: string;
      suspended_at: Date | string;
    }>(
      `SELECT id::text AS id, user_id, reason, suspended_by, suspended_at
         FROM user_access_suspensions
        WHERE user_id = $1 AND lifted_at IS NULL
        ORDER BY id DESC
        LIMIT 1`,
      [user.id],
    );
    const row = rows[0];
    if (row) {
      suspension = {
        id: row.id,
        userId: Number(row.user_id),
        reason: row.reason,
        suspendedBy: row.suspended_by,
        suspendedAt:
          row.suspended_at instanceof Date
            ? row.suspended_at.toISOString()
            : new Date(String(row.suspended_at)).toISOString(),
      };
    }
  }

  const mutationBlockedCode = isProtectedOwner
    ? "owner_account_protected"
    : isSelf
      ? "self_suspension_forbidden"
      : isLastActiveAdmin
        ? "last_admin_protected"
        : !schemaReady
          ? "suspension_schema_not_installed"
          : "mutation_pending_coordinator_hook";
  const mutationBlockedMessage = isProtectedOwner
    ? "حساب المالك الموثّق محمي ولا يجوز تعليق دخوله أو تعطيله."
    : isSelf
      ? "لا يمكنك تعليق دخول حسابك الحالي بنفسك."
      : isLastActiveAdmin
        ? "لا يمكن تعليق دخول آخر مدير فاعل في النظام."
        : !schemaReady
          ? "جدول تعليق الدخول الأمني (user_access_suspensions) مقترح ولم يُفعَّل بعد في Mini. الشاشة في وضع المعاينة فقط."
          : "التنفيذ الفعلي معلّق لحين ربط حارس الجلسات في lib/session.ts وlib/auth.ts بواسطة المنسق.";

  return {
    userId: Number(user.id),
    username: user.username,
    role: user.role,
    isActive: user.is_active,
    isProtectedOwner,
    isSelf,
    isLastActiveAdmin,
    schemaReady,
    mutationEnabled: false,
    mutationBlockedCode,
    mutationBlockedMessage,
    suspension,
    separationGuarantees: {
      hrWorkStatusUntouched: true,
      contractsAndPayrollUntouched: true,
      financialPartyUntouched: true,
      auditTrailMandatory: true,
    },
  };
}
