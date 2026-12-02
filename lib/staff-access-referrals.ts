import type { StaffAccessAction } from "./staff-access-types";

export const referralActions = {
  desk: "appointments.referrals.view",
  schedule: "appointments.referrals.schedule",
  close: "appointments.referrals.close",
  view: "clinical.referrals.view",
  issue: "clinical.referrals.issue",
  transition: "clinical.referrals.transition",
  print: "clinical.referrals.print",
} as const;
export const referralClinicianRole = (role: string) => role === "doctor" || role === "admin";
export const referralDeskRole = (role: string) => referralClinicianRole(role) || role === "reception";
const common = { module: "الإحالات", allowDelegation: false };
const desk = { ...common, page: "/staff/referrals", legacy: referralDeskRole };
const clinical = {
  ...common,
  page: "/patients",
  legacy: referralClinicianRole,
  eligibleRoles: ["doctor", "admin"],
};

export const referralStaffActions: readonly StaffAccessAction[] = [
  {
    ...desk,
    key: referralActions.desk,
    label: "عرض حالة الإحالات برقم الملف",
    scope: "حالة الإحالة ومواعيد الربط المتاحة للمريض، دون مضمون الخطاب.",
  },
  {
    ...desk,
    key: referralActions.schedule,
    dependencies: [referralActions.desk],
    label: "ربط موعد بإحالة داخلية",
    scope: "موعد محجوز قادم للمريض نفسه مع مستقبِل الإحالة. الطبيب يربط إحالاته الواردة.",
  },
  {
    ...desk,
    key: referralActions.close,
    dependencies: [referralActions.desk],
    label: "تسجيل عودة إحالة خارجية أو إلغائها",
    scope: "إغلاق خطاب خارجي مفتوح لمريض ضمن النطاق، مرة واحدة.",
  },
  {
    ...clinical,
    key: referralActions.view,
    label: "عرض سجل الإحالات السريري",
    scope: "تفاصيل الخطاب والنتيجة داخل نطاق المريض.",
  },
  {
    ...clinical,
    key: referralActions.issue,
    dependencies: [referralActions.view],
    label: "إصدار إحالة داخلية أو خارجية",
    scope: "يوقّع الطبيب المرتبط بحساب نشط الإحالة باسمه.",
  },
  {
    ...clinical,
    key: referralActions.transition,
    dependencies: [referralActions.view],
    label: "تنفيذ خطوة سريرية في إحالة داخلية",
    scope: "القبول والنتيجة للمستقبِل، والإقرار أو الإلغاء للمُحيل، مع صلاحية المدير القائمة.",
  },
  {
    ...clinical,
    key: referralActions.print,
    dependencies: [referralActions.view],
    label: "طباعة خطاب إحالة",
    scope: "خطاب سريري محفوظ لمريض ضمن نطاق الطبيب أو المدير، مع التنبيه الطبي.",
  },
];

export interface DeskReferral {
  id: number;
  kind: "internal" | "external";
  workflowState: string | null;
  status: string;
  appointmentId: number | null;
  appointments: { id: number; date: string; time: string }[];
}
