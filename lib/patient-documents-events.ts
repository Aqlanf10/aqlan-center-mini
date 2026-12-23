/**
 * Cross-module synchronization event for patient documents (Patient File <-> Ortho Studio <-> Ceph/Reports).
 * Dispatched whenever a document is uploaded, linked, classified, replaced, appearance-edited, or hidden.
 */
export const PATIENT_DOCUMENTS_CHANGED_EVENT = "aqlan:patient-documents-changed";

export interface PatientDocumentsChangedDetail {
  patientId: number;
  documentId?: number;
  reason?: "upload" | "classify" | "replace" | "remove" | "appearance";
}

export function notifyPatientDocumentsChanged(detail: PatientDocumentsChangedDetail): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent<PatientDocumentsChangedDetail>(PATIENT_DOCUMENTS_CHANGED_EVENT, { detail }));
  } catch {
    // Ignore environments without CustomEvent support
  }
}
