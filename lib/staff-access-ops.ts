import { canAssignTasks } from "./hr-shared";
import type { StaffAccessAction } from "./staff-access-types";
import { canManageInventory, isAdmin } from "./roles";

export const clinicOperationsRole = (role: string | null | undefined) =>
  role === "admin" || role === "doctor" || role === "reception";

export const opsStaffActions: readonly StaffAccessAction[] = [
  { key: "inventory.references.view", module: "المخزون والمشتريات", label: "عرض دليل المخزون",
    scope: "أسماء المواد وأرصدتها وحدود الطلب وتنبيهات الصلاحية", page: "/inventory", legacy: clinicOperationsRole },
  { key: "inventory.items.create", module: "المخزون والمشتريات", label: "إنشاء مادة مخزون",
    scope: "إنشاء بند جديد برصيد صفر", page: "/inventory", dependencies: ["inventory.references.view"], legacy: canManageInventory },
  { key: "inventory.items.edit", module: "المخزون والمشتريات", label: "تعديل بيانات مادة مخزون",
    scope: "اسم المادة وتصنيفها ووحدتها وحد الطلب والملاحظة", page: "/inventory",
    dependencies: ["inventory.references.view"], legacy: canManageInventory },
  { key: "inventory.items.set-active", module: "المخزون والمشتريات", label: "تفعيل مادة مخزون أو تعطيلها",
    scope: "حالة بند قائم مع حفظ تاريخه", page: "/inventory", dependencies: ["inventory.references.view"], legacy: canManageInventory },
  { key: "inventory.purchases.record", module: "المخزون والمشتريات", label: "تسجيل استلام مشتريات المخزون",
    scope: "إدخال مشتريات المادة وكميتها وتكلفة الوحدة. يظل قيد مستحق المورّد مقصوراً على المدير والاستقبال.",
    page: "/inventory", dependencies: ["inventory.references.view"], legacy: canManageInventory },
  { key: "inventory.purchase-receipts.view", module: "المخزون والمشتريات", label: "عرض سجل المشتريات المستلمة",
    scope: "آخر مئة استلام شراء موثّق مع الكمية والوحدة والتاريخ", page: "/inventory",
    dependencies: ["inventory.references.view"], legacy: canManageInventory },
  { key: "hr.directory.view", module: "الموارد البشرية", label: "عرض دليل الموظفين",
    scope: "أسماء الموظفين النشطين ومسمياتهم وأقسامهم ووجود حساب", page: "/hr/directory", legacy: canAssignTasks },
  { key: "hr.leaves.view", allowDelegation: false, module: "الموارد البشرية", label: "عرض طلبات الإجازات وأرصدتها",
    scope: "ملف الموظف المرتبط بالحساب، وللمدير ملفات الطاقم", page: "/hr/leaves", legacy: clinicOperationsRole },
  { key: "hr.leaves.request", allowDelegation: false, module: "الموارد البشرية", label: "تقديم طلب إجازة",
    scope: "طلب للموظف المرتبط بالحساب، وللمدير عن الطاقم", page: "/hr/leaves",
    dependencies: ["hr.leaves.view"], legacy: clinicOperationsRole },
  { key: "settings.appointment-services.view", module: "الإعدادات التشغيلية", label: "عرض خدمات المواعيد",
    scope: "كتالوج خدمات الحجز ومددها وحالتها وعدد الكراسي", page: "/settings/appointment-services", legacy: clinicOperationsRole },
  { key: "settings.appointment-services.create", module: "الإعدادات التشغيلية", label: "إنشاء خدمة مواعيد",
    scope: "تعريف خدمة جديدة بمدتها ومواردها وحالتها الابتدائية", page: "/settings/appointment-services",
    dependencies: ["settings.appointment-services.view"], legacy: isAdmin },
  { key: "settings.appointment-services.edit", module: "الإعدادات التشغيلية", label: "تعديل خصائص خدمة مواعيد",
    scope: "بيانات الخدمة ومدتها ومواردها مع حفظ الرمز والحالة", page: "/settings/appointment-services",
    dependencies: ["settings.appointment-services.view"], legacy: isAdmin },
  { key: "settings.appointment-services.set-active", module: "الإعدادات التشغيلية", label: "تفعيل خدمة مواعيد أو تعطيلها",
    scope: "تغيير حالة خدمات المواعيد القائمة", page: "/settings/appointment-services",
    dependencies: ["settings.appointment-services.view"], legacy: isAdmin },
];
