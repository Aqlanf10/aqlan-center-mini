import type { StaffAccessAction } from "./staff-access-types";

export const schedulingKeys = {
  blocks: "appointments.schedule.view",
  manageBlocks: "appointments.schedule.manage",
  recalls: "appointments.recall.view",
  contact: "appointments.recall.record",
  notice: "appointments.display-notice.view",
  toggle: "appointments.display-notice.edit",
} as const;

const clinicRoles = ["admin", "doctor", "reception"] as const;
const clinic = (role: string) => clinicRoles.some(value => value === role);
const desk = (role: string) => role === "admin" || role === "reception";

export const clinicalFullActions: readonly StaffAccessAction[] = [
  { key: schedulingKeys.blocks, label: "عرض حجب جدول الطبيب", page: "/appointments", legacy: clinic,
    scope: "ساعات الحجب لطبيب في نطاق الجدول؛ الطبيب يرى جدوله فقط." },
  { key: schedulingKeys.manageBlocks, label: "حجب وقت الطبيب أو إلغاؤه", page: "/appointments", legacy: (role: string) => role === "admin",
    scope: "حجب فترة محددة بسبب مسجل أو إلغاء الحجب؛ لا يُنقل أي موعد.", dependencies: [schedulingKeys.blocks] },
  { key: schedulingKeys.recalls, label: "عرض قائمة الاستدعاء", page: "/recall", legacy: clinic,
    scope: "الأسماء وأرقام التواصل والمواعيد الفائتة لمرضى الموظف." },
  { key: schedulingKeys.contact, label: "تسجيل متابعة الاستدعاء", page: "/recall", legacy: desk, dependencies: [schedulingKeys.recalls, "appointments.create"],
    scope: "تسجيل الاتصال بمريض أو متابعة موعد فائت؛ لا يرسل رسالة." },
  { key: schedulingKeys.notice, label: "عرض حالة إشعار التأخير", page: "/", legacy: clinic,
    scope: "حالة رسالة التأخير على شاشة الانتظار." },
  { key: schedulingKeys.toggle, label: "تغيير إشعار التأخير", page: "/", legacy: clinic, dependencies: [schedulingKeys.notice],
    scope: "تشغيل أو إيقاف إشعار التأخير فقط مع توثيق التغيير." },
].map(action => ({ ...action, module: "المواعيد والجدولة", allowDelegation: false, eligibleRoles: clinicRoles }));

const routes: Record<string, Record<string, readonly string[]>> = {
  "/api/recall": { GET: [schedulingKeys.recalls], POST: [schedulingKeys.contact] },
  "/api/provider-blocks": { GET: [schedulingKeys.blocks], POST: [schedulingKeys.manageBlocks] },
  "/api/provider-blocks/[id]": { DELETE: [schedulingKeys.manageBlocks] },
  "/api/display/notice": { GET: [schedulingKeys.notice], PATCH: [schedulingKeys.toggle] },
};

export function clinicalFullRouteActions(path: string, method: string): readonly string[] {
  return routes[path]?.[method === "HEAD" ? "GET" : method] ?? [];
}
