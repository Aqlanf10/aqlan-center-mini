import type { StaffAccessAction } from "./staff-access-types";

export const intakeStaffActions: readonly StaffAccessAction[] = [
  {
    key: "patients.create",
    module: "المرضى",
    label: "تسجيل مريض جديد",
    scope: "تسجيل هوية مريض. لا يمنح عرض الملفات أو إدخال أرصدة سابقة.",
    page: "/staff/intake",
    legacy: (role, p) => role === "admin" || role === "reception" || (role === "doctor" && p.canAddPatient !== false),
  },
  {
    key: "appointments.create",
    module: "المواعيد",
    label: "حجز موعد جديد",
    allowDelegation: false,
    scope: "موعد لمريض ضمن نطاق الموظف، مع فحص السعة؛ لا يمنح عرض جدول العيادة أو تجاوز السعة.",
    page: "/staff/intake",
    legacy: (role) => role === "admin" || role === "reception" || role === "doctor",
  },
];
