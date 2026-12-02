import type { StaffAccessAction, StaffAccessOverrides } from "./staff-access-types";

const deskRole = (role: string) => role === "admin" || role === "reception";
const common = {
  module: "طلبات الحجز",
  page: "/requests",
  eligibleRoles: ["admin", "reception"],
  allowDelegation: false,
  legacy: deskRole,
} as const;

export const bookingRequestStaffActions: readonly StaffAccessAction[] = [
  { ...common, key: "appointments.requests.view", label: "عرض طلبات الحجز الواردة",
    scope: "طلبات الحجز العامة للمركز مع اسم مقدم الطلب ورقم الاتصال وتفضيلاته وسبب طلبه." },
  { ...common, key: "appointments.requests.reject", label: "إغلاق طلب حجز",
    scope: "رفض طلب جديد في صندوق الاستقبال.", dependencies: ["appointments.requests.view"] },
  { ...common, key: "appointments.requests.confirm", label: "تأكيد طلب حجز",
    scope: "إنشاء موعد من طلب الاستقبال بعد فحص السعة. يتطلب تسجيل مريض جديد إذن تسجيل المرضى.",
    dependencies: ["appointments.requests.view", "appointments.create"] },
];

export function bookingRequestAccess(role: string, overrides?: StaffAccessOverrides) {
  const view = deskRole(role) && overrides?.["appointments.requests.view"] !== false;
  return {
    view,
    reject: view && overrides?.["appointments.requests.reject"] !== false,
    confirm: view && overrides?.["appointments.requests.confirm"] !== false && overrides?.["appointments.create"] !== false,
  };
}
