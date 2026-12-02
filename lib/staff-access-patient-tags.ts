import type { StaffAccessAction } from "./staff-access-types";

export const patientTagAction = "patients.tags.edit";
export const patientTagStaffActions: readonly StaffAccessAction[] = [{
  key: patientTagAction,
  module: "المرضى",
  label: "إضافة أعلام المريض وإزالتها",
  scope: "أعلام ملف محدد. للطبيب مرضاه وللمساعد مرضى زيارات اليوم.",
  page: "/staff-clinic",
  allowDelegation: false,
  legacy: (role, permissions) => role === "admin" || role === "reception" || (role === "doctor" && permissions.canEditPatient !== false),
}];
