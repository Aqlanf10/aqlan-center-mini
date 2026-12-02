import type { DoctorPermissions } from "./doctor-permissions";
import { financeAccessFor, type FinanceAccess } from "./finance-permissions";
import type { Role } from "./roles";

type Flag = { [K in keyof DoctorPermissions]-?: DoctorPermissions[K] extends boolean | undefined ? K : never }[keyof DoctorPermissions];
type Field<K> = readonly [K, string, string];
const mistakenInvoice: Field<Flag> = ["canCancelMistakenInvoices", "إلغاء فاتورة صادرة بالخطأ", "الفواتير"];
const reception: readonly Field<Flag>[] = [
  ["canCollectPayments", "تحصيل مدفوعات المرضى", "الاستقبال والتحصيل"],
  ["canPrintOwnReceipts", "طباعة السندات التي أصدرها الموظف", "الاستقبال والتحصيل"],
  ["canUseAiChat", "استخدام المساعد الذكي", "المساعد الذكي"],
  mistakenInvoice,
];
const clinical: readonly Field<Flag>[] = [
  ["canUseAiChat", "استخدام المساعد الذكي", "المساعد الذكي"],
  ["canViewAllPatients", "عرض جميع ملفات المرضى", "المرضى"],
  ["canAddPatient", "فتح ملف مريض جديد", "المرضى"],
  ["canEditPatient", "تعديل بيانات المريض", "المرضى"],
  ["canViewPlans", "عرض الخطط العلاجية", "العمل السريري"],
  ["canEditPlans", "تعديل الخطط العلاجية", "العمل السريري"],
  ["canViewXrays", "عرض الصور والأشعة", "العمل السريري"],
  ["canUploadXrays", "رفع الصور والأشعة", "العمل السريري"],
  ["canViewAllAppointments", "عرض مواعيد بقية الأطباء", "المواعيد"],
  ["canViewOwnCommissions", "عرض العمولات الشخصية", "المالية"],
  ["canViewClinicRevenue", "عرض إيرادات المركز", "المالية"],
  ["canViewClinicFinance", "عرض مالية المركز", "المالية"],
  ["canViewClinicProfits", "عرض أرباح المركز", "المالية"],
  ["canViewCostPrices", "عرض أسعار التكلفة", "المالية"],
  ["canViewCashDrawer", "عرض الصندوق", "المالية"],
  ["canViewExpenses", "عرض المصروفات", "المالية"],
  ["canViewOtherDoctorsAccounts", "عرض حسابات الأطباء الآخرين", "المالية"],
  ["canViewServicePrices", "عرض أسعار الخدمات", "المالية"],
  ["canViewPatientPayments", "عرض مدفوعات المرضى", "المالية"],
];
const finance: readonly Field<keyof FinanceAccess>[] = [
  ["operateShift", "فتح وإغلاق الوردية", "الصندوق"],
  ["collectPayments", "القبض وإصدار السندات", "الصندوق"],
  ["createExpenses", "تسجيل المصروفات المسموحة", "الصندوق"],
  ["viewPatientLedger", "عرض رصيد المريض وكشفه", "المالية"],
  ["viewReports", "عرض التقارير المالية", "التقارير"],
  ["viewSuppliers", "عرض الموردين والمختبرات", "المالية"],
  ["viewCommissions", "عرض العمولات", "المالية"],
  ["viewReconciliation", "عرض المطابقة المالية", "المالية"],
];

export interface StaffPermissionChange {
  key: string;
  label: string;
  group: string;
  next: boolean;
}

/** Review existing controls only. This helper grants nothing and cannot authorize a request. */
export function reviewStaffPermissionChanges(
  role: Role, original: DoctorPermissions, draft: DoctorPermissions, viewerIsOwner: boolean,
): StaffPermissionChange[] {
  const changes: StaffPermissionChange[] = [];
  if (role === "cashier" || role === "accountant") {
    const before = financeAccessFor(role, original.financeAccess);
    const after = financeAccessFor(role, draft.financeAccess);
    for (const [key, label, group] of finance) {
      if (before[key] !== after[key]) changes.push({ key, label, group, next: after[key] });
    }
    return changes;
  }
  const fields = role === "doctor" ? clinical : role === "reception" ? reception : role === "admin" ? [mistakenInvoice] : [];
  for (const [key, label, group] of fields) {
    if (key === "canCancelMistakenInvoices" && !viewerIsOwner) continue;
    const next = draft[key] === true;
    if ((original[key] === true) !== next) changes.push({ key, label, group, next });
  }
  return changes;
}
