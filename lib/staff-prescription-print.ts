import type { StaffAccessAction, StaffAccessOverrides } from "./staff-access-types";

const clinician = (role: string) => role === "admin" || role === "doctor";
export const prescriptionPrintAction: StaffAccessAction = {
  key: "clinical.prescriptions.print", page: "/staff-clinic", module: "الوصفات",
  label: "طباعة وصفة طبية محفوظة", scope: "الوصفة الصادرة في نطاق المريض؛ تظهر هوية الطبيب المثبتة عند الإصدار.",
  dependencies: ["clinical.prescriptions.view"], allowDelegation: false, legacy: clinician,
};

export function canPrintSavedPrescription(session: { role: string; staffAccessOverrides?: StaffAccessOverrides } | null | undefined) {
  if (!session) return false;
  const legacy = clinician(session.role);
  return (session.staffAccessOverrides?.["clinical.prescriptions.view"] ?? legacy)
    && (session.staffAccessOverrides?.[prescriptionPrintAction.key] ?? legacy);
}
