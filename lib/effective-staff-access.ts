/**
 * تجميع الصلاحيات الفعّالة وإظهار الوحدات لكل دور من الأدوار الستة
 * مباشرةً من JSONB الخام في قاعدة البيانات (`aqlan.rawUserPermissions`)
 * بدون أي تقليص ناتج عن `parseDoctorPermissions`.
 */

import { isRole, type Role } from "./roles";
import { RECEPTION_EDITOR_KEYS, RECEPTION_PERMISSION_DEFAULTS } from "./reception-permissions-catalog";
import { ROLE_PERMISSION_SPECS, rolePermissionDefaults, type ManagedStaffRole } from "./staff-role-permissions-catalog";
import { DEFAULT_MODULE_VISIBILITY, normalizeModuleVisibility, type ModuleVisibilityMap } from "./module-visibility";
import { financeAccessFor, type FinanceAccess } from "./finance-permissions";

const RAW_PERMS_SYMBOL = Symbol.for("aqlan.rawUserPermissions");

export interface EffectiveStaffAccess {
  effectivePermissions: Record<string, boolean>;
  moduleVisibility: ModuleVisibilityMap;
  financeAccess?: FinanceAccess;
}

function parseRawPermissionsObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

export function extractRawUserPermissions(user: unknown): Record<string, unknown> | null {
  if (!user || typeof user !== "object") return null;
  if (Object.prototype.hasOwnProperty.call(user, RAW_PERMS_SYMBOL)) {
    return parseRawPermissionsObject((user as Record<symbol, unknown>)[RAW_PERMS_SYMBOL]);
  }
  if ("permissions" in user) {
    return parseRawPermissionsObject((user as { permissions?: unknown }).permissions);
  }
  return null;
}

export function resolveEffectiveStaffAccess(
  userOrRaw: unknown,
  roleInput: string | null | undefined,
  isVerifiedOwner = false,
): EffectiveStaffAccess {
  const role: Role | null = isRole(roleInput) ? roleInput : null;
  const raw = extractRawUserPermissions(userOrRaw) ?? parseRawPermissionsObject(userOrRaw);

  if (!role) {
    return {
      effectivePermissions: {},
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY },
    };
  }

  // المالك الموثّق لا يُقفل أبدًا عن أي صلاحية أو وحدة.
  if (role === "admin" && isVerifiedOwner) {
    const allAdmin: Record<string, boolean> = {};
    for (const spec of ROLE_PERMISSION_SPECS.admin) {
      allAdmin[spec.key] = true;
    }
    return {
      effectivePermissions: allAdmin,
      moduleVisibility: { ...DEFAULT_MODULE_VISIBILITY },
    };
  }

  const effectivePermissions: Record<string, boolean> = {};

  if (role === "reception") {
    for (const key of RECEPTION_EDITOR_KEYS) {
      if (raw && Object.hasOwn(raw, key) && typeof raw[key] === "boolean") {
        effectivePermissions[key] = raw[key] as boolean;
      } else {
        effectivePermissions[key] = RECEPTION_PERMISSION_DEFAULTS[key];
      }
    }
  } else {
    const managedRole: ManagedStaffRole = role;
    const defaults = rolePermissionDefaults(managedRole);
    for (const spec of ROLE_PERMISSION_SPECS[managedRole]) {
      if (raw && Object.hasOwn(raw, spec.key) && typeof raw[spec.key] === "boolean") {
        effectivePermissions[spec.key] = raw[spec.key] as boolean;
      } else {
        effectivePermissions[spec.key] = defaults[spec.key] === true;
      }
    }
    // الحفاظ على مفاتيح الطبيب التراثية التي قد لا تكون ضمن ROLE_PERMISSION_SPECS.doctor
    if (managedRole === "doctor" && raw) {
      for (const extraKey of [
        "canViewAllPatients",
        "canAddPatient",
        "canEditPatient",
        "canDeletePatient",
        "canViewPlans",
        "canEditPlans",
        "canViewXrays",
        "canUploadXrays",
        "canViewAllAppointments",
        "canOverrideCapacity",
        "canViewOwnCommissions",
        "canViewClinicRevenue",
        "canViewClinicFinance",
        "canViewCostPrices",
        "canViewExpenses",
        "canViewClinicProfits",
        "canViewCashDrawer",
        "canViewOtherDoctorsAccounts",
        "canViewAdminReports",
        "canViewServicePrices",
        "canViewPatientPayments",
        "canUseAiChat",
      ]) {
        if (Object.hasOwn(raw, extraKey) && typeof raw[extraKey] === "boolean") {
          effectivePermissions[extraKey] = raw[extraKey] as boolean;
        }
      }
    }
  }

  const moduleVisibility = normalizeModuleVisibility(raw?.moduleVisibility);
  const financeAccess =
    role === "cashier" || role === "accountant"
      ? financeAccessFor(role, raw?.financeAccess)
      : undefined;

  return {
    effectivePermissions,
    moduleVisibility,
    ...(financeAccess ? { financeAccess } : {}),
  };
}
