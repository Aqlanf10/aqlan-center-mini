import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";
import type { DoctorPermissions } from "./doctor-permissions";
import type { LabOrder, LabService } from "./lab";

export const labOperationsRole = (role: string | null | undefined) =>
  role === "admin" || role === "reception" || role === "doctor";
export const labOrderGrants = {
  cost: "lab.orders.view-cost",
  create: "lab.orders.create",
  track: "lab.orders.track",
  pending: "lab.orders.cancel-pending",
  dispatched: "lab.orders.cancel-sent",
} as const;
export function legacyLabOrderCost(role: string | undefined, permissions?: DoctorPermissions | null) {
  return role === "admin" || (role === "doctor" && permissions?.canViewCostPrices === true);
}

/** The released clinical board pairs costs with accounting detail. A new lookup
 * grant reveals only a single order amount through its own projection. */
export function labBoardCostVisible(session: { role: string; staffAccessOverrides?: StaffAccessOverrides }, permissions?: DoctorPermissions | null) {
  return legacyLabOrderCost(session.role, permissions) && staffActionVisible(session, labOrderGrants.cost, true);
}

const labOrderActions: readonly StaffAccessAction[] = [
  {
    key: labOrderGrants.cost,
    label: "عرض تكلفة أمر مختبر محدد",
    scope: "المبلغ والعملة لأمر برقم محدد ضمن نطاق المريض. يحتفظ المصرح له أصلاً بتفاصيل حساب الأمر في لوحة المختبر.",
    legacy: legacyLabOrderCost,
  },
  {
    key: labOrderGrants.create,
    label: "إنشاء طلب مختبر",
    scope: "للمساعد طلب غير مسعّر لزيارة اليوم. لأدوار المختبر المؤهلة نموذج الإرسال القائم ضمن نطاق مرضاها.",
    legacy: labOperationsRole,
  },
  {
    key: labOrderGrants.track,
    label: "تحديث متابعة أمر المختبر",
    scope: "موعد التسليم أو الحالة وملاحظتها. الإجراء التشغيلي المحدود يخص العمل غير المسعّر",
    legacy: labOperationsRole,
  },
  {
    key: labOrderGrants.pending,
    label: "إلغاء طلب مختبر قبل الإرسال",
    scope: "طلب غير مرسل ضمن مرضى الموظف",
    legacy: labOperationsRole,
  },
  {
    key: labOrderGrants.dispatched,
    label: "إلغاء إرسالية مختبر قائمة",
    scope: "للمفوّض إرساليات بلا تكلفة أو ذمم ضمن مرضاه، وللإدارة مسار الإلغاء المالي القائم",
    legacy: (role: string) => role === "admin",
  },
].map((action) => ({
  ...action,
  module: "المختبر",
  page: "/lab",
  allowDelegation: false,
  eligibleRoles: action.key === labOrderGrants.cost ? undefined : ["admin", "doctor", "reception", "assistant"],
}));

export const labDirectoryGrants = {
  read: "lab.directory.view",
  manage: "lab.directory.manage",
  services: "lab.services.manage",
  accounting: "finance.lab-directory-accounts.view",
  backlog: "lab.backlog.view",
  prices: "finance.lab-prices.edit",
} as const;

type DirectorySession = { role: string; staffAccessOverrides?: StaffAccessOverrides; financeAccess?: { viewSuppliers?: boolean } };

export function labDirectoryVisible(session: DirectorySession) {
  return labOperationsRole(session.role) && staffActionVisible(session, labDirectoryGrants.read, true);
}

export function labCatalogManageVisible(session: DirectorySession, services = false) {
  return session.role === "admin" && labDirectoryVisible(session)
    && staffActionVisible(session, services ? labDirectoryGrants.services : labDirectoryGrants.manage, true);
}

export function labAccountingVisible(session: DirectorySession) {
  const legacy = session.role === "admin" || (session.role === "accountant" && session.financeAccess?.viewSuppliers !== false);
  return staffActionVisible(session, labDirectoryGrants.accounting, legacy);
}

export function labPriceEditVisible(session: DirectorySession) {
  return labOperationsRole(session.role) && staffActionVisible(session, labDirectoryGrants.prices, session.role === "admin");
}

export function labBacklogVisible(session: DirectorySession) {
  return session.role === "admin" && staffActionVisible(session, labDirectoryGrants.backlog, true);
}

export function labServiceDirectoryRow(service: LabService, counts: boolean) {
  const { id, name, code, category, toothScope, requiresShade, defaultDays, description, isActive, sortOrder, createdAt } = service;
  return { id, name, code, category, toothScope, requiresShade, defaultDays, description, isActive, sortOrder, createdAt,
    ...(counts && { activeOrdersCount: service.activeOrdersCount, totalOrdersCount: service.totalOrdersCount }) };
}

const directoryRoles = ["admin", "reception", "doctor"];
const onlyAdmin = (role: string) => role === "admin";
export const labStaffActions: readonly StaffAccessAction[] = [
  ...labOrderActions,
  { key: labDirectoryGrants.read, label: "عرض دليل المختبرات والخدمات", scope: "أسماء المختبرات واتصالاتها وخدماتها دون الحسابات والتكاليف", page: "/lab",
    module: "المختبر", eligibleRoles: directoryRoles, allowDelegation: false, legacy: labOperationsRole },
  { key: labDirectoryGrants.manage, label: "تعديل دليل المختبرات", scope: "إدارة بيانات المختبر والتفعيل من الإعدادات، والحقول المحاسبية تحتاج صلاحيتها المستقلة", page: "/settings/laboratories",
    module: "المختبر", eligibleRoles: ["admin"], dependencies: [labDirectoryGrants.read], allowDelegation: false, legacy: onlyAdmin },
  { key: labDirectoryGrants.services, label: "تعديل دليل خدمات المختبر", scope: "إضافة الخدمات وتحديثها وتعطيلها واستعادة الدليل الافتراضي", page: "/settings/lab-services",
    module: "المختبر", eligibleRoles: ["admin"], dependencies: [labDirectoryGrants.read], allowDelegation: false, legacy: onlyAdmin },
  { key: labDirectoryGrants.accounting, label: "عرض إعدادات حسابات المختبر", scope: "عملة المختبر وربط حساب المصروف والذمم والترحيل الآلي، دون مبالغ أو صلاحية دفع", page: "/lab",
    module: "المالية", eligibleRoles: [...directoryRoles, "accountant"], allowDelegation: false,
    legacy: (role, permissions) => onlyAdmin(role) || (role === "accountant" && permissions?.financeAccess?.viewSuppliers !== false) },
  { key: labDirectoryGrants.prices, label: "تعديل قواعد أسعار المختبر", scope: "كتابة قاعدة سعر للخدمة بالعملة المحددة، وقراءتها تحتاج صلاحية عرض الأسعار", page: "/settings/lab-pricing",
    module: "المختبر", eligibleRoles: directoryRoles, allowDelegation: false, legacy: onlyAdmin },
  { key: labDirectoryGrants.backlog, label: "عرض متابعة المختبر الشاملة", scope: "الأعمال المفتوحة لجميع المرضى وإحصاءات الطلبات وإخفاء المهام الخاصة بالآخرين", page: "/executive",
    module: "المختبر", eligibleRoles: ["admin"], allowDelegation: false, legacy: onlyAdmin },
];

export const labPrintGrant = "lab.dispatch.print";
export const labPrintAction: StaffAccessAction = {
  key: labPrintGrant, label: "طباعة إرسالية المختبر", module: "المختبر", page: "/lab",
  scope: "إرسالية برقم محدد لمريض في نطاق الموظف، وفق إعداد تعريف المريض، دون تكلفة أو حسابات",
  dependencies: ["clinical.lab.view"], allowDelegation: false,
  legacy: role => role === "admin" || role === "doctor",
};

export function labTrackingReceipt(order: Pick<LabOrder, "id" | "status" | "dueDate">) {
  return { id: order.id, status: order.status, dueDate: order.dueDate };
}
