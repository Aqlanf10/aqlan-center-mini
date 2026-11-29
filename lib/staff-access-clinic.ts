import type { StaffAccessAction } from "./staff-access-types";

const clinic = (role: string) => role === "admin" || role === "reception" || role === "doctor";
const clinician = (role: string) => role === "admin" || role === "doctor";
const scope = "ملف المريض المحدد. للطبيب نطاق مرضاه المعتمد، وللمساعد مرضى زيارات اليوم، وللأدوار الأخرى ملفات المركز.";
const page = "/staff-clinic";
const ownerAssigned = { scope, page, allowDelegation: false } as const;

export const clinicStaffActions: readonly StaffAccessAction[] = [
  ...(["medical-history", "vitals"] as const).flatMap(kind => {
    const label = kind === "vitals" ? "العلامات الحيوية" : "التاريخ الطبي المنظّم";
    const settings = { ...ownerAssigned, module: "السجل السريري", eligibleRoles: ["admin", "doctor", "assistant"],
      scope: "للمدير ملفات المركز، وللطبيب مرضاه، وللمساعد مرضى زيارات اليوم فقط." };
    return [
      { ...settings, key: `clinical.${kind}.view`, label: `عرض سجل ${label}`, legacy: clinician },
      { ...settings, key: `clinical.${kind}.record`, label: `إضافة نسخة إلى سجل ${label}`, dependencies: [`clinical.${kind}.view`],
        legacy: (role: string, p: import("./doctor-permissions").DoctorPermissions) => role === "admin" || (role === "doctor" && p.canEditPatient) },
    ];
  }),
  { key: "patients.identity.lookup", module: "المرضى", label: "البحث برقم الملف وعرض الاسم والهاتف", ...ownerAssigned,
    legacy: role => clinic(role) || role === "cashier" || role === "accountant" },
  { key: "clinical.documents.upload", module: "المستندات", label: "رفع أشعة أو مستند خارجي", ...ownerAssigned,
    legacy: (role, p) => role === "admin" || role === "reception" || (role === "doctor" && p.canUploadXrays) },
  { key: "clinical.documents.view", module: "المستندات", label: "قائمة المستندات وفتح الملف وتنزيله", ...ownerAssigned,
    legacy: (role, p) => role === "admin" || (role === "doctor" && p.canViewXrays) },
  { key: "clinical.chart.view", module: "السجل السريري", label: "عرض مخطط الأسنان", ...ownerAssigned, legacy: clinician },
  { key: "clinical.prescriptions.view", module: "الوصفات", label: "عرض سجل وصفات المريض", ...ownerAssigned, legacy: clinician },
  { key: "clinical.prescriptions.issue", module: "الوصفات", label: "إصدار وصفة من ملف المريض", scope: "الطبيب والمدير بهوية طبيب نشطة وفي نطاق المريض", page: "/patients",
    allowDelegation: false, eligibleRoles: ["admin", "doctor"], legacy: clinician },
  { key: "appointments.patient-list", module: "المواعيد", label: "عرض مواعيد المريض في موجز التشغيل", ...ownerAssigned, legacy: () => false },
  { key: "appointments.arrive", module: "المواعيد", label: "تسجيل وصول موعد محجوز وفتح الزيارة", ...ownerAssigned, legacy: clinic },
  { key: "visits.patient-list", module: "الزيارات", label: "عرض تواريخ وحالات زيارات المريض في موجز التشغيل", ...ownerAssigned, legacy: () => false },
  { key: "waiting.patient-list", module: "قائمة الانتظار", label: "عرض طلبات انتظار المريض في موجز التشغيل", ...ownerAssigned, legacy: () => false },
  { key: "clinical.lab.view", module: "المختبر", label: "عرض أوامر مختبر المريض السريرية", ...ownerAssigned, legacy: clinic },
  { key: "clinical.ortho.assessment.edit", module: "التقويم", label: "تدوين مراجعة التقييم التقويمي", scope: "حالة التقويم المرتبطة بملف المريض في نطاق الطبيب أو المدير", page: "/ortho",
    allowDelegation: false, eligibleRoles: ["admin", "doctor"], legacy: clinician },
  { key: "clinical.ortho.case-status", module: "التقويم", label: "عرض حالة ملف التقويم في موجز التشغيل", ...ownerAssigned, legacy: () => false },
];

export const sectionActions = {
  tags: "patients.tags.edit",
  history: "clinical.medical-history.view", vitals: "clinical.vitals.view",
  identity: "patients.identity.lookup", appointments: "appointments.patient-list", visits: "visits.patient-list",
  waiting: "waiting.patient-list", lab: "clinical.lab.view", ortho: "clinical.ortho.case-status",
  documents: "clinical.documents.view", upload: "clinical.documents.upload", chart: "clinical.chart.view",
  prescriptions: "clinical.prescriptions.view", arrive: "appointments.arrive",
} as const;
export type ClinicSection = keyof typeof sectionActions;
