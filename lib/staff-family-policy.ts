import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";

export const familyKeys = { manage: "patients.families.manage", guarantor: "patients.families.guarantor" } as const;
const desk = (role: string) => role === "admin" || role === "reception";
export const familyActions: readonly StaffAccessAction[] = [
  { key: familyKeys.manage, label: "إدارة العائلة وأفرادها", scope: "بحث العائلات وإنشاؤها وتعديل الاسم والملاحظة وربط الأفراد أو فك الربط." },
  { key: familyKeys.guarantor, label: "تعيين ضامن العائلة", scope: "تغيير اسم الضامن المسجل للعائلة دون نقل الأرصدة أو أي صلاحية دفع.", dependencies: [familyKeys.manage] },
].map(row => ({ ...row, module: "ملفات المرضى", page: "/patients/[id]", eligibleRoles: ["admin","reception"], allowDelegation: false, legacy: desk }));
export function familyEditVisible(session: { role: string; staffAccessOverrides?: StaffAccessOverrides }, guarantor = false) {
  return desk(session.role) && staffActionVisible(session, familyKeys.manage, true)
    && (!guarantor || staffActionVisible(session, familyKeys.guarantor, true));
}
