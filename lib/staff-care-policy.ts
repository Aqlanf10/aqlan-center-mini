import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";

export const careKeys = { endoView:"clinical.endo.view", endoDocument:"clinical.endo.document", problemsView:"clinical.problems.view", problemsDocument:"clinical.problems.document", caseCreate:"clinical.cases.create", caseStatus:"clinical.cases.status" } as const;
const readers = ["admin","doctor","reception"];
const authors = ["admin","doctor"];
export const careActions:readonly StaffAccessAction[] = [
  { key:careKeys.problemsView, label:"عرض قائمة مشاكل المريض", scope:"قائمة المشاكل وملاحظات حالتها في تبويب الحالات وواجهة الملف.", eligibleRoles:readers },
  { key:careKeys.problemsDocument, label:"توثيق مشكلة وتحديث حالتها", scope:"إنشاء مشكلة في نطاق الملف وتحديث الحالة مع حماية آخر نسخة.", eligibleRoles:authors, dependencies:[careKeys.problemsView] },
  { key:careKeys.caseCreate, label:"فتح حالة تخصصية", scope:"إنشاء حالة ضمن ملف المريض وربط الطبيب المسؤول.", eligibleRoles:authors },
  { key:careKeys.caseStatus, label:"تحديث حالة علاج تخصصية", scope:"تغيير حالة قائمة وفق سجلها الحالي وحفظ السبب.", eligibleRoles:authors },
  { key:careKeys.endoView, label:"عرض علاج الجذور", scope:"نوبات علاج الجذور والجلسات والملاحق في ملف المريض والتقرير السريري.", eligibleRoles:readers },
  { key:careKeys.endoDocument, label:"توثيق علاج الجذور", scope:"فتح النوبة وتوثيق جلساتها وملاحقها وقرار التاج وتغيير حالتها ضمن الملف.", eligibleRoles:authors, dependencies:[careKeys.endoView] },
].map(action=>({...action, module:"ملفات المرضى",page:"/patients/[id]",allowDelegation:false,legacy:(role:string)=>action.eligibleRoles.includes(role)}));

export function endoVisible(session:{role:string;staffAccessOverrides?:StaffAccessOverrides}|null,write=false) {
  return !!session && readers.includes(session.role) && staffActionVisible(session,careKeys.endoView,true)
    && (!write || (authors.includes(session.role) && staffActionVisible(session,careKeys.endoDocument,true)));
}

export function caseActionVisible(session:{role:string;staffAccessOverrides?:StaffAccessOverrides}|null,key:string) {
  if (!session || !(key === careKeys.problemsView ? readers : authors).includes(session.role)) return false;
  return staffActionVisible(session,key,true) && (key !== careKeys.problemsDocument || staffActionVisible(session,careKeys.problemsView,true));
}
