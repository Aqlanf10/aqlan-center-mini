import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";
import { clinicOperationsRole } from "./staff-access-ops";

export const waitingRosterKeys = { view:"waiting.roster.view", contact:"waiting.roster.contact" } as const;
export const waitingRosterActions: readonly StaffAccessAction[] = [
  {key:waitingRosterKeys.view, label:"عرض قائمة الانتظار ومرشحي الموعد", scope:"المرضى في نطاق الاستقبال أو الطبيب وسجل محاولات الاتصال."},
  {key:waitingRosterKeys.contact, label:"تسجيل نداء أو اتصال لمنتظر", scope:"تسجيل عرض الموعد أو نتيجة محاولة التواصل دون إرسال رسالة أو حجز.", dependencies:[waitingRosterKeys.view]},
].map(row=>({...row, module:"قائمة الانتظار",page:"/waiting-list",allowDelegation:false,eligibleRoles:["admin","doctor","reception"],legacy:clinicOperationsRole}));
export function rosterVisible(session:{role:string;staffAccessOverrides?:StaffAccessOverrides}|null,key:string) {
  return !!session && clinicOperationsRole(session.role) && staffActionVisible(session,waitingRosterKeys.view,true)
    && staffActionVisible(session,key,true);
}
