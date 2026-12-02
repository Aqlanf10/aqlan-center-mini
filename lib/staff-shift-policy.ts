import type { DoctorPermissions } from "./doctor-permissions";
import { financeAccessFor } from "./finance-permissions";
import { canHandleMoney, canViewMoney } from "./roles";
import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";
import { canPrintShiftReport } from "./shift-print-permissions";

export const shiftAction = {
  view: "finance.shifts.view", operate: "finance.shifts.operate",
  payments: "finance.payments.view", expenses: "finance.expenses.view", print: "finance.shifts.print",
} as const;
const page = "/staff/shifts";
const section = { module: "الورديات والصندوق", page, allowDelegation: false };
export function legacyShiftTotals(role: string, p?: Pick<DoctorPermissions, "canViewCashDrawer">) {
  return role === "doctor" ? p?.canViewCashDrawer === true : role !== "reception" && canViewMoney(role);
}
export const shiftActions: readonly StaffAccessAction[] = [
  { ...section, key: shiftAction.view, label: "عرض إجماليات الوردية", scope: "الدرج بالعملة وسجل الورديات؛ تفاصيل السندات والمصروفات بصلاحياتها", legacy: legacyShiftTotals },
  { ...section, key: shiftAction.operate, label: "فتح وردية وإقفالها", scope: "يفتح الصندوق ويُدخل المعدود، ويحتاج سببًا عند وجود فرق",
    legacy: (r, p) => canHandleMoney(r) && (r !== "cashier" || financeAccessFor(r, p.financeAccess).operateShift) },
  { ...section, key: shiftAction.payments, page: "/staff/finance", label: "عرض سندات القبض اليومية", scope: "السندات لليوم المحدد أو للوردية المفتوحة ضمن نطاق المرضى المصرح بهم", legacy: legacyShiftTotals },
  { ...section, key: shiftAction.expenses, page: "/staff/expenses", label: "عرض تفاصيل مصروفات المركز", scope: "سندات الصرف ومرفقاتها والمستفيد والبند والمبلغ، ضمن الفترة المحددة", legacy: legacyShiftTotals },
  { ...section, key: shiftAction.print, label: "طباعة تقرير إغلاق الوردية", scope: "إجماليات تقرير الإقفال بالعملة؛ تخضع الملاحظات لصلاحيات التفاصيل",
    dependencies: [shiftAction.view], legacy: canPrintShiftReport },
];
type ShiftSubject = { role: string; staffAccessOverrides?: StaffAccessOverrides; financeAccess?: { operateShift?: boolean } };
export function canOperateShift(session: ShiftSubject) {
  return staffActionVisible(session, shiftAction.operate, canHandleMoney(session.role) && (session.role !== "cashier" || session.financeAccess?.operateShift === true));
}
export function shiftPolicyChanged(session: ShiftSubject) {
  return Object.values(shiftAction).some(key => Object.hasOwn(session.staffAccessOverrides ?? {}, key));
}
export function canPrintStaffShift(session?: ShiftSubject | null) {
  if (!session) return false;
  const released = canPrintShiftReport(session.role);
  return staffActionVisible(session, shiftAction.view, released || session.role === "doctor")
    && staffActionVisible(session, shiftAction.print, released);
}
