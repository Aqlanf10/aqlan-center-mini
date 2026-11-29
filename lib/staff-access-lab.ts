import type { StaffAccessAction } from "./staff-access-types";
import type { LabOrder } from "./lab";

export const labOperationsRole = (role: string | null | undefined) =>
  role === "admin" || role === "reception" || role === "doctor";
export const labOrderGrants = {
  create: "lab.orders.create",
  track: "lab.orders.track",
  pending: "lab.orders.cancel-pending",
  dispatched: "lab.orders.cancel-sent",
} as const;
export const labStaffActions: readonly StaffAccessAction[] = [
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
  eligibleRoles: ["admin", "doctor", "reception", "assistant"],
}));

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
