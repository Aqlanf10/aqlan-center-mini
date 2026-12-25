/**
 * كتالوج إظهار وإخفاء الوحدات في قائمة الكمبيوتر والجوال (AppShell).
 *
 * القاعدة الجوهرية:
 * 1. إظهار وحدة في القائمة لا يمنح أي صلاحية تشغيلية تلقائيًا على الخادم.
 * 2. إخفاء وحدة من القائمة لا يسحب صلاحية التشغيل على الخادم — المنع الفعلي
 *    للعمليات والطلبات المباشرة يتم عبر صلاحيات الدور والموظف.
 * 3. الافتراضي لجميع الوحدات هو `true` (ظاهرة متى سمح الدور والصلاحيات) —
 *    لا تغيير صامت للحسابات القائمة.
 */

import { canHandleMoney, canViewMoney, isAdmin, type Role } from "./roles";
import { roleCan } from "./settings-permissions";
import { isGatedRole, pageVisibleToRole } from "./role-routes";
import { financeAccessFor, type FinanceAccess } from "./finance-permissions";

export const MODULE_VISIBILITY_KEYS = [
  "today",
  "patients",
  "appointments",
  "ortho",
  "messages",
  "finance",
  "lab",
  "inventory",
  "waiting_list",
  "recall",
  "requests",
  "reports",
  "hr",
  "settings",
] as const;

export type ModuleVisibilityKey = (typeof MODULE_VISIBILITY_KEYS)[number];
export type ModuleVisibilityMap = Record<ModuleVisibilityKey, boolean>;
export type ModuleVisibilityPatch = Partial<Record<ModuleVisibilityKey, boolean>>;

export interface ModuleVisibilitySpec {
  readonly key: ModuleVisibilityKey;
  readonly labelAr: string;
  readonly descriptionAr: string;
  readonly href: string;
}

export const MODULE_VISIBILITY_SPECS: readonly ModuleVisibilitySpec[] = Object.freeze([
  { key: "today", labelAr: "اليوم", descriptionAr: "لوحة اليوم وسير الزيارات اليومي", href: "/" },
  { key: "patients", labelAr: "المرضى", descriptionAr: "دليل المرضى وملفاتهم", href: "/patients" },
  { key: "appointments", labelAr: "المواعيد", descriptionAr: "جدول المواعيد والحجز", href: "/appointments" },
  { key: "ortho", labelAr: "متابعة التقويم", descriptionAr: "قائمة متابعة التقويم والحجز اللاحق", href: "/ortho" },
  { key: "messages", labelAr: "الرسائل", descriptionAr: "رسائل الطاقم والتنبيهات الداخلية", href: "/messages" },
  { key: "finance", labelAr: "المالية", descriptionAr: "الصندوق والورديات والفواتير والتحصيل", href: "/finance" },
  { key: "lab", labelAr: "المعمل", descriptionAr: "طلبات المعمل والتركيبات والتسليم", href: "/lab" },
  { key: "inventory", labelAr: "المخزون", descriptionAr: "المستلزمات والمواد وحركات الصرف", href: "/inventory" },
  { key: "waiting_list", labelAr: "الانتظار", descriptionAr: "قائمة الانتظار والأولوية", href: "/waiting-list" },
  { key: "recall", labelAr: "المتابعة", descriptionAr: "متابعة المتغيبين والاستدعاء", href: "/recall" },
  { key: "requests", labelAr: "الطلبات", descriptionAr: "طلبات الحجز الواردة من المرضى", href: "/requests" },
  { key: "reports", labelAr: "التقارير", descriptionAr: "مركز التقارير التشغيلية والمالية حسب الصلاحية", href: "/reports" },
  { key: "hr", labelAr: "الموارد البشرية", descriptionAr: "شؤون الطاقم والحضور والمهام", href: "/hr" },
  { key: "settings", labelAr: "الإعدادات", descriptionAr: "إعدادات المركز والحسابات", href: "/settings" },
]);

export const MODULE_VISIBILITY_SPEC_MAP: Readonly<Record<ModuleVisibilityKey, ModuleVisibilitySpec>> = Object.freeze(
  Object.fromEntries(MODULE_VISIBILITY_SPECS.map((spec) => [spec.key, spec])) as Record<
    ModuleVisibilityKey,
    ModuleVisibilitySpec
  >,
);

export const DEFAULT_MODULE_VISIBILITY: Readonly<ModuleVisibilityMap> = Object.freeze(
  Object.fromEntries(MODULE_VISIBILITY_KEYS.map((key) => [key, true])) as ModuleVisibilityMap,
);

const KEY_SET = new Set<string>(MODULE_VISIBILITY_KEYS);

export function isModuleVisibilityKey(value: unknown): value is ModuleVisibilityKey {
  return typeof value === "string" && KEY_SET.has(value);
}

/**
 * قراءة تفضيلات إظهار الوحدات مع الحفاظ الصارم على الافتراضي `true` لكل وحدة غير محددة.
 */
export function normalizeModuleVisibility(raw: unknown): ModuleVisibilityMap {
  const out: ModuleVisibilityMap = { ...DEFAULT_MODULE_VISIBILITY };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const record = raw as Record<string, unknown>;
  for (const key of MODULE_VISIBILITY_KEYS) {
    if (Object.hasOwn(record, key) && typeof record[key] === "boolean") {
      out[key] = record[key] as boolean;
    }
  }
  return out;
}

export interface NavAccessContext {
  role: Role | string | null | undefined;
  isOwner?: boolean;
  doctorPartyId?: number | null;
  effectivePermissions?: Readonly<Record<string, boolean>> | null;
  financeAccess?: FinanceAccess | null;
  moduleVisibility?: Partial<Record<ModuleVisibilityKey, boolean>> | null;
  /** للحسابات القديمة أو الاختبارات قبل تحديث الجلسة */
  legacyPermissions?: Readonly<Record<string, unknown>> | null;
}

function effectiveFlag(ctx: NavAccessContext, key: string, fallback = true): boolean {
  if (ctx.isOwner === true && ctx.role === "admin") return true;
  if (ctx.effectivePermissions && typeof ctx.effectivePermissions[key] === "boolean") {
    return ctx.effectivePermissions[key];
  }
  if (ctx.legacyPermissions && typeof ctx.legacyPermissions[key] === "boolean") {
    return ctx.legacyPermissions[key] as boolean;
  }
  return fallback;
}

/**
 * هل تسمح صلاحيات الدور والموظف بالوصول إلى هذه الوحدة؟
 * (بصرف النظر عن خيار إظهار/إخفاء الوحدة في الواجهة.)
 */
export function isModulePermittedForStaff(moduleKey: ModuleVisibilityKey, ctx: NavAccessContext): boolean {
  const role = ctx.role;
  if (!role) return false;
  const spec = MODULE_VISIBILITY_SPEC_MAP[moduleKey];

  // الأدوار المقيّدة عند الباب (كاشير / محاسب / مساعد سريري): قائمة السماح + الصلاحيات الفردية.
  if (isGatedRole(role)) {
    const fin = financeAccessFor(role, ctx.financeAccess ?? ctx.legacyPermissions?.financeAccess);
    if (!pageVisibleToRole(role, spec.href, fin)) return false;
    if (role === "assistant") {
      if (moduleKey === "today") return effectiveFlag(ctx, "canViewVisits", true);
      return false;
    }
    if (role === "cashier") {
      if (moduleKey === "finance") {
        return (
          fin.operateShift ||
          fin.collectPayments ||
          fin.createExpenses ||
          fin.viewPatientLedger ||
          effectiveFlag(ctx, "canViewInvoices", true)
        );
      }
      return false;
    }
    if (role === "accountant") {
      if (moduleKey === "reports") return fin.viewReports !== false;
      if (moduleKey === "finance") {
        return (
          effectiveFlag(ctx, "canViewClinicFinance", true) ||
          effectiveFlag(ctx, "canViewInvoices", true) ||
          effectiveFlag(ctx, "canViewExpenses", true) ||
          fin.viewPatientLedger ||
          fin.viewSuppliers ||
          fin.viewCommissions ||
          fin.viewReconciliation
        );
      }
      return false;
    }
  }

  // المدير / الطبيب / الاستقبال — مطابق للصلاحيات الفردية الفعلية على الخادم.
  switch (moduleKey) {
    case "today":
      return effectiveFlag(ctx, "canViewVisits", true);
    case "patients":
      return effectiveFlag(ctx, "canViewPatients", true);
    case "appointments":
      return effectiveFlag(ctx, "canViewAppointments", true);
    case "ortho":
      if (role === "reception") {
        return effectiveFlag(ctx, "canViewAppointments", true) || effectiveFlag(ctx, "canViewPatients", true);
      }
      return effectiveFlag(ctx, "canViewPatients", true);
    case "messages":
      return effectiveFlag(ctx, "canUseMessages", true);
    case "finance":
      if (role === "doctor") {
        return effectiveFlag(ctx, "canViewOwnCommissions", true);
      }
      if (!canViewMoney(role)) return false;
      if (role === "reception") {
        return (
          effectiveFlag(ctx, "canOperateShift", true) ||
          effectiveFlag(ctx, "canCollectPayments", false) ||
          effectiveFlag(ctx, "canViewInvoices", true) ||
          effectiveFlag(ctx, "canViewPatientPayments", true)
        );
      }
      if (role === "admin") {
        return (
          effectiveFlag(ctx, "canViewClinicFinance", true) ||
          effectiveFlag(ctx, "canOperateShift", true) ||
          effectiveFlag(ctx, "canCollectPayments", true) ||
          effectiveFlag(ctx, "canViewInvoices", true) ||
          effectiveFlag(ctx, "canViewExpenses", true) ||
          effectiveFlag(ctx, "canViewCommissions", true)
        );
      }
      return canHandleMoney(role);
    case "lab":
      return effectiveFlag(ctx, "canViewLabOrders", true);
    case "inventory":
      return effectiveFlag(ctx, "canViewInventory", role !== "reception");
    case "waiting_list":
      return effectiveFlag(ctx, "canViewVisits", true) || effectiveFlag(ctx, "canViewAppointments", true);
    case "recall":
      return effectiveFlag(ctx, "canViewAppointments", true) || effectiveFlag(ctx, "canViewPatients", true);
    case "requests":
      return effectiveFlag(ctx, "canViewAppointments", true);
    case "reports":
      if (role === "doctor") return false;
      if (role === "reception") {
        return effectiveFlag(ctx, "canViewOperationalReports", true);
      }
      if (role === "admin") {
        return (
          effectiveFlag(ctx, "canViewFinancialReports", true) ||
          effectiveFlag(ctx, "canViewOperationalReports", true)
        );
      }
      return false;
    case "hr":
      if (role === "admin") {
        return (
          effectiveFlag(ctx, "canViewHrDirectory", true) ||
          effectiveFlag(ctx, "canManageHrStaff", true) ||
          effectiveFlag(ctx, "canManageHrAttendance", true) ||
          effectiveFlag(ctx, "canManageHrPayroll", true) ||
          effectiveFlag(ctx, "canUseTasks", true)
        );
      }
      if (role === "reception") {
        return (
          effectiveFlag(ctx, "canViewHrDirectory", role !== "reception") ||
          effectiveFlag(ctx, "canManageHrAttendance", role !== "reception")
        );
      }
      return effectiveFlag(ctx, "canUseTasks", true);
    case "settings":
      if (!roleCan(role, "settings.view")) return false;
      return effectiveFlag(ctx, "canViewSettings", role !== "reception");
    default:
      return false;
  }
}

/**
 * هل تظهر الوحدة للمستخدم في قائمة الكمبيوتر والجوال؟
 * الشرط المزدوج: (1) الصلاحية الفعلية تسمح بها، و(2) المالك لم يُخفِها من الواجهة.
 */
export function isModuleVisibleInNav(moduleKey: ModuleVisibilityKey, ctx: NavAccessContext): boolean {
  if (!isModulePermittedForStaff(moduleKey, ctx)) return false;
  if (ctx.isOwner === true && ctx.role === "admin") return true;
  if (ctx.moduleVisibility && ctx.moduleVisibility[moduleKey] === false) return false;
  return true;
}

/**
 * هل يظهر رابط إضافي مشتق من وحدة معينة (مثل /my-work أو /executive أو /finance/commissions)؟
 */
export function isNavHrefVisible(
  href: string,
  moduleKey: ModuleVisibilityKey,
  ctx: NavAccessContext,
): boolean {
  if (!isModuleVisibleInNav(moduleKey, ctx)) return false;
  const role = ctx.role;
  if (href === "/my-work") {
    return (
      role === "doctor" ||
      (role === "admin" && typeof ctx.doctorPartyId === "number" && ctx.doctorPartyId > 0)
    );
  }
  if (href === "/finance/commissions") {
    return role === "doctor" && effectiveFlag(ctx, "canViewOwnCommissions", true);
  }
  if (href === "/finance") {
    return role !== "doctor" && canViewMoney(role);
  }
  if (href === "/executive") {
    return isAdmin(role) && effectiveFlag(ctx, "canViewFinancialReports", true);
  }
  return true;
}
