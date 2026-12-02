import { careActions, careKeys } from "./staff-care-policy";
import { waitingRosterActions, waitingRosterKeys } from "./staff-waiting-roster-policy";
import { maintenanceKeys, patientMaintenanceActions } from "./staff-patient-maintenance-policy";
import { visitActions, visitKeys } from "./staff-visit-policy";
import { familyActions, familyKeys } from "./staff-family-policy";
import type { StaffAccessAction } from "./staff-access-types";

export const schedulingKeys = {
  reminder: "appointments.reminders.record",
  closePast: "appointments.past.close",
  delete: "appointments.delete",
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

const schedulingActions: readonly StaffAccessAction[] = [
  { key: schedulingKeys.reminder, label: "تسجيل تذكير الموعد", page: "/appointments", legacy: clinic,
    scope: "تأكيد تذكير الموعد المعروض ضمن ملف المريض، بعد مطابقة التاريخ والوقت والاسم والهاتف." },
  { key: schedulingKeys.closePast, label: "إقفال موعد فائت", page: "/recall", legacy: clinic,
    scope: "إقفال موعد محجوز فات يومه بنتيجة تمّت أو لم يحضر، مع تسجيل السبب والحركة." },
  { key: schedulingKeys.delete, label: "حذف موعد قبل وصول المريض", page: "/appointments",
    legacy: (role: string) => role === "admin", dependencies: ["appointments.cancel"],
    scope: "حذف الموعد الذي لم يتحول إلى زيارة مع تسجيل بيانات حذفه وتحرير إحالة الحجز." },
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

export const clinicalFullActions: readonly StaffAccessAction[] = [...schedulingActions, ...familyActions, ...visitActions, ...patientMaintenanceActions, ...waitingRosterActions, ...careActions];

const routes: Record<string, Record<string, readonly string[]>> = {
  "/api/patients/[id]": { DELETE: [maintenanceKeys.remove] },
  "/api/patients/[id]/merge": { POST: [maintenanceKeys.merge] },
  "/api/patients/[id]/problems": {GET:[careKeys.problemsView],POST:[careKeys.problemsDocument]},
  "/api/problems/[id]": {PATCH:[careKeys.problemsDocument]},
  "/api/patients/[id]/cases": {POST:[careKeys.caseCreate]},
  "/api/cases/[id]": {PATCH:[careKeys.caseStatus]},
  "/api/patients/[id]/endo": { GET:[careKeys.endoView],POST:[careKeys.endoDocument] },
  "/api/patients/[id]/endo/[treatmentId]": { PATCH:[careKeys.endoDocument] },
  "/api/patients/[id]/endo/[treatmentId]/crown": { PATCH:[careKeys.endoDocument] },
  "/api/patients/[id]/endo/[treatmentId]/visits": { PUT:[careKeys.endoDocument] },
  "/api/patients/[id]/endo/[treatmentId]/visits/[endoVisitId]/addenda": { POST:[careKeys.endoDocument] },
  "/waiting-list": { GET:[waitingRosterKeys.view] },
  "/api/waiting-list": { GET:[waitingRosterKeys.view] },
  "/api/waiting-list/[id]": { GET:[waitingRosterKeys.view], PATCH:["waiting.entries.edit-preferences","waiting.entries.close",waitingRosterKeys.contact,"appointments.create"] },
  "/api/visits": { GET: [visitKeys.view], POST: [visitKeys.create] },
  "/api/visits/[id]": { PATCH: [visitKeys.move], DELETE: [visitKeys.remove] },
  "/api/families": { GET: [familyKeys.manage], POST: [familyKeys.manage] },
  "/api/families/[id]": { PATCH: [familyKeys.manage] },
  "/api/families/[id]/members": { POST: [familyKeys.manage] },
  "/api/families/[id]/members/[id]": { DELETE: [familyKeys.manage] },
  "/api/families/[id]/guarantor": { PUT: [familyKeys.guarantor] },
  "/api/appointments/[id]": {
    PATCH: ["appointments.cancel", "appointments.reschedule", "appointments.arrive", schedulingKeys.closePast, schedulingKeys.reminder],
    DELETE: [schedulingKeys.delete],
  },
  "/api/recall": { GET: [schedulingKeys.recalls], POST: [schedulingKeys.contact] },
  "/api/provider-blocks": { GET: [schedulingKeys.blocks], POST: [schedulingKeys.manageBlocks] },
  "/api/provider-blocks/[id]": { DELETE: [schedulingKeys.manageBlocks] },
  "/api/display/notice": { GET: [schedulingKeys.notice], PATCH: [schedulingKeys.toggle] },
};

export function clinicalFullRouteActions(path: string, method: string): readonly string[] {
  return routes[path]?.[method === "HEAD" ? "GET" : method] ?? [];
}
