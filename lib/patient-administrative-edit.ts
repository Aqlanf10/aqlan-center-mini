export const PATIENT_ADMIN_FIELDS = [
  "fullName", "phone", "altPhone", "email", "gender", "birthYear", "birthDate",
  "address", "guardianName", "guardianPhone", "referralSource", "referredBy",
] as const;

export const PATIENT_ADMIN_PATCH_FIELDS = [...PATIENT_ADMIN_FIELDS, "flags", "preferredChannel"] as const;
type AdministrativeField = typeof PATIENT_ADMIN_PATCH_FIELDS[number];

export function isPatientAdministrativePatchField(field: string): field is AdministrativeField {
  return PATIENT_ADMIN_PATCH_FIELDS.some((key) => key === field);
}
