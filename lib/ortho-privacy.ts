import type { DoctorPermissions } from "./doctor-permissions";

type ClinicalPermissions = Pick<DoctorPermissions,
  "canViewXrays" | "canUploadXrays" | "canViewPlans" | "canEditPlans" | "canEditPatient">;

/** The case editor uses the same patient, plan and image grants as the clinical chart. */
export function clinicalWorkspaceAccess(role: "admin" | "doctor", central: ClinicalPermissions) {
  const viewImages = central.canViewXrays === true;
  const editRecord = central.canEditPatient === true;
  const editImages = viewImages && central.canUploadXrays === true && editRecord;
  const viewPlan = central.canViewPlans === true;
  return {
    isOwner: false,
    moduleVisible: true,
    permissions: {
      "module.visible": true, "records.read": true, "records.create": editRecord, "records.edit": editRecord,
      "records.blind_create": false, "records.delete": false, "records.reopen": false,
      "photos.view": viewImages, "photos.edit": editImages, "photos.upload": editImages,
      "photos.download": viewImages, "photos.capture": editImages,
      "reports.export": true, "reports.print": true, "presentation.create": true,
      "diagnosis.approve": editRecord, "plan.approve": editRecord && viewPlan && central.canEditPlans,
      "sessions.record": editRecord, "sessions.approve": editRecord,
      "cast_drafts.edit": editRecord,
      "measurements.perform": viewImages && editRecord, "measurements.edit": false, "measurements.approve": false,
      "finance.view": role === "admin",
    },
    sections: {
      followup: true, overview: true, medical_history: true, exam: true, media: viewImages,
      photo_analysis: false, ceph: viewImages, model3d: false, measurements: false, cast_drafts: true, frontal_drafts: viewImages, diagnosis: true,
      plan: viewPlan, appliances: viewPlan, sessions: true, retention: true, reports: true,
    },
    fields: {
      medicalHistory: true, clinicalNotes: true, previousPhotos: viewImages,
      financialBalances: role === "admin", internalNotes: true, identityFields: true,
    },
  };
}

export type ResolvedOrthoAccess = ReturnType<typeof clinicalWorkspaceAccess>;
export type OrthoPermissionKey = keyof ResolvedOrthoAccess["permissions"];
export type OrthoSectionKey = keyof ResolvedOrthoAccess["sections"];
export type OrthoFieldKey = keyof ResolvedOrthoAccess["fields"];
