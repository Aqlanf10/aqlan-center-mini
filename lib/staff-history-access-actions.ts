import type { StaffAccessAction } from "./staff-access-types";

const common = { page: "/staff/history", module: "السجل السابق للنظام", allowDelegation: false };
const admin = (role: string) => role === "admin";
const desk = (role: string) => admin(role) || role === "reception";
export const historyStaffActions: readonly StaffAccessAction[] = [
  { ...common, key: "patients.history.view", label: "عرض السجل التاريخي للمريض", scope: "وصف العلاج السابق ضمن نطاق المريض. تتطلب المبالغ صلاحية عرض الرصيد.",
    legacy: (role, permissions) => admin(role) || role === "reception" || (role === "doctor" && permissions.canViewPatientPayments) },
  { ...common, key: "finance.legacy.record", label: "تسجيل علاج سابق وترتيب تحصيل رصيد سابق", scope: "ملف المريض، مع الضوابط القائمة لخطط العلاج والسداد. إعداد الاستقبال يحدد الإضافة الموروثة للعلاج.",
    legacy: desk },
  { ...common, key: "finance.legacy.void", label: "إبطال اتفاق علاج سابق", scope: "اتفاق المريض وأثره المالي، مع حفظ السندات. وضع الاستثناء يتطلب إدارة الرصيد.",
    dependencies: ["finance.patient-ledger.view"], legacy: admin },
  { ...common, key: "patients.history.record", label: "معاينة وتسجيل وثيقة علاج تاريخية", scope: "معاينة مالية لملف المريض. التسجيل بصفة المدير أو الاستقبال الفعلية، وإذن الاستقبال الموروث مرتبط بإعداد الرصيد السابق.",
    dependencies: ["finance.patient-ledger.view"], legacy: desk },
  { ...common, key: "patients.history.correct", label: "تصحيح حقائق وثيقة تاريخية", scope: "نسخة مؤرخة مع حفظ أصل الوثيقة والعلاج والسندات. تتطلب تغييرات السعر أذونات مستقلة.",
    dependencies: ["finance.patient-ledger.view", "finance.opening-balances.manage"], legacy: admin },
  { ...common, key: "finance.opening-balances.manage", label: "تعديل رصيد افتتاحي ضمن العلاج التاريخي", scope: "رصيد موثق تملكه الاتفاقات التاريخية. يلزم إذن العملية نفسها.", legacy: admin },
];
