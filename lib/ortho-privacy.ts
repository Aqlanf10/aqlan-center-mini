import type { WorkspaceLimits } from "./ortho-workspace-limits";
import type { DoctorPermissions } from "./doctor-permissions";

type ClinicalPermissions = WorkspaceLimits & Pick<DoctorPermissions,
  "canViewXrays" | "canUploadXrays" | "canViewPlans" | "canEditPlans" | "canEditPatient"> &
  Partial<Pick<DoctorPermissions, "canDocumentClinicalVisit" | "canViewPatientPayments">> & {canRecordOrthoAdjustment?:boolean};

/** The case editor uses the same patient, plan and image grants as the clinical chart. */
export function clinicalWorkspaceAccess(role: "admin" | "doctor", central: ClinicalPermissions) {
  const limits: WorkspaceLimits = role === "doctor" ? central : {};
  // The native tightening workflow is separate from the advanced record.
  const read = !limits.blockOrthoWorkspaceRead;
  const print = read && !limits.blockOrthoPrint;
  const exportReport = read && !limits.blockOrthoExport;
  const viewImages = read && central.canViewXrays === true;
  const editRecord = read && !limits.blockOrthoWorkspaceEdit && central.canEditPatient === true && central.canDocumentClinicalVisit !== false;
  const editImages = viewImages && central.canUploadXrays === true && editRecord;
  const viewPlan = read && central.canViewPlans === true;
  const viewFinance = role === "admin" && central.canViewPatientPayments !== false;
  return {
    isOwner: false,
    moduleVisible: true,
    permissions: {
      "module.visible": true, "records.read": read, "records.create": editRecord, "records.edit": editRecord,
      "records.blind_create": false, "records.delete": false, "records.reopen": false,
      "photos.view": viewImages, "photos.edit": editImages, "photos.upload": editImages,
      "photos.download": viewImages, "photos.capture": editImages,
      "reports.export": exportReport, "reports.print": print, "presentation.create": print || exportReport,
      "diagnosis.approve": editRecord && !limits.blockOrthoDiagnosisApproval,
      "plan.approve": editRecord && viewPlan && central.canEditPlans && !limits.blockOrthoPlan,
      "sessions.record": editRecord && !limits.blockOrthoDailyAdjustment && central.canRecordOrthoAdjustment !== false, "sessions.approve": editRecord,
      "cast_drafts.edit": editRecord && !limits.blockOrthoCastDrafts,
      "measurements.perform": viewImages && editRecord && !limits.blockOrthoMeasurements, "measurements.edit": false, "measurements.approve": false,
      "ceph.approve": viewImages && editRecord && !limits.blockOrthoMeasurements,
      "finance.view": viewFinance,
    },
    sections: {
      followup: true, overview: read, medical_history: read, exam: read, media: viewImages,
      photo_analysis: false, ceph: viewImages, model3d: false, measurements: false, cast_drafts: read, frontal_drafts: viewImages, diagnosis: read,
      plan: viewPlan, appliances: viewPlan, sessions: true, retention: read, reports: read,
    },
    fields: {
      medicalHistory: read, clinicalNotes: read, previousPhotos: viewImages,
      financialBalances: viewFinance, internalNotes: read, identityFields: read,
    },
  };
}

export type ResolvedOrthoAccess = ReturnType<typeof clinicalWorkspaceAccess>;
export type OrthoPermissionKey = keyof ResolvedOrthoAccess["permissions"];
export type OrthoSectionKey = keyof ResolvedOrthoAccess["sections"];
export type OrthoFieldKey = keyof ResolvedOrthoAccess["fields"];
