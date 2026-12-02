import { staffActionVisible, type StaffAccessAction, type StaffAccessOverrides } from "./staff-access-types";
export const visitKeys = {
  view: "visits.queue.view", notes: "visits.queue.notes", create: "visits.create", move: "visits.manage", remove: "visits.delete",
} as const;
const clinical = (role: string) => ["admin", "reception", "doctor"].includes(role);
const viewer = (role: string) => clinical(role) || role === "assistant";
export const visitActions: readonly StaffAccessAction[] = [
  { key: visitKeys.view, label: "عرض زيارات اليوم", scope: "الدور والحالات داخل نطاق المريض والطبيب.", legacy: viewer, eligibleRoles: ["admin","reception","doctor","assistant"] },
  { key: visitKeys.notes, label: "عرض ملاحظة الوصول", scope: "ملاحظة الوصول ضمن الزيارة المرئية.", legacy: viewer, eligibleRoles: ["admin","reception","doctor","assistant"], dependencies: [visitKeys.view] },
  { key: visitKeys.create, label: "فتح زيارة اليوم", scope: "وصول مريض مباشر أو بدء جلسة مخططة ضمن النطاق.", legacy: clinical, dependencies: [visitKeys.view] },
  { key: visitKeys.move, label: "تشغيل زيارة في الطابور", scope: "نداء المريض وتحريكه وربط ملفه وإتمام الزيارة، مع بقاء جاهزية الدفع مستقلة.", legacy: clinical, dependencies: [visitKeys.view] },
  { key: visitKeys.remove, label: "حذف زيارة غير موقعة", scope: "حذف زيارة ضمن النطاق بعد التحقق من التوقيع والفاتورة مع حفظ أثر الحذف.", legacy: (role:string) => role === "admin", dependencies: [visitKeys.view] },
].map(row => ({ eligibleRoles: ["admin","reception","doctor"], ...row, module: "زيارة المريض", page: "/", allowDelegation:false }));
export function visitAllowed(session: { role: string; staffAccessOverrides?: StaffAccessOverrides }, key:string) {
  const legacy = key === visitKeys.view || key === visitKeys.notes ? viewer(session.role) : key === visitKeys.remove ? session.role === "admin" : clinical(session.role);
  return (key === visitKeys.view || key === visitKeys.notes ? viewer(session.role) : clinical(session.role))
    && staffActionVisible(session,visitKeys.view,viewer(session.role)) && staffActionVisible(session,key,legacy);
}
