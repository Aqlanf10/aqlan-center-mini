import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";

export const maintenanceKeys = { remove: "patients.delete", merge: "patients.merge" } as const;
export type MaintenanceAction = typeof maintenanceKeys[keyof typeof maintenanceKeys];
const fileRoles = ["admin", "doctor"];
export const patientMaintenanceActions: readonly StaffAccessAction[] = [
  { key: maintenanceKeys.remove, label: "حذف ملف أُنشئ بالخطأ", scope: "ملف بلا أثر سريري أو مالي مع تأكيد رقم الملف وتوثيق الحذف." },
  { key: maintenanceKeys.merge, label: "دمج ملف مكرر", scope: "ملفان داخل نطاق الطبيب أو الإدارة مع تأكيد رقم الملف المكرر وحفظ أثر الدمج." },
].map(action => ({ ...action, module: "ملفات المرضى", page: "/patients/[id]", eligibleRoles: fileRoles,
  legacy: (role: string) => role === "admin", allowDelegation: false }));

export function patientMaintenanceVisible(session: { role:string; staffAccessOverrides?: StaffAccessOverrides } | null, key:MaintenanceAction) {
  return !!session && fileRoles.includes(session.role) && staffActionVisible(session,key,session.role === "admin");
}
