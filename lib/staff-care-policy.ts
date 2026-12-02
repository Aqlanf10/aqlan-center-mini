import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";

export const careKeys = { endoView:"clinical.endo.view", endoDocument:"clinical.endo.document" } as const;
const readers = ["admin","doctor","reception"];
const authors = ["admin","doctor"];
export const careActions:readonly StaffAccessAction[] = [
  { key:careKeys.endoView, label:"عرض علاج الجذور", scope:"نوبات علاج الجذور والجلسات والملاحق في ملف المريض والتقرير السريري.", eligibleRoles:readers },
  { key:careKeys.endoDocument, label:"توثيق علاج الجذور", scope:"فتح النوبة وتوثيق جلساتها وملاحقها وقرار التاج وتغيير حالتها ضمن الملف.", eligibleRoles:authors, dependencies:[careKeys.endoView] },
].map(action=>({...action, module:"ملفات المرضى",page:"/patients/[id]",allowDelegation:false,legacy:(role:string)=>action.eligibleRoles.includes(role)}));

export function endoVisible(session:{role:string;staffAccessOverrides?:StaffAccessOverrides}|null,write=false) {
  return !!session && readers.includes(session.role) && staffActionVisible(session,careKeys.endoView,true)
    && (!write || (authors.includes(session.role) && staffActionVisible(session,careKeys.endoDocument,true)));
}
