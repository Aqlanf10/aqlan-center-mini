import * as dbMod from "../db";
import type {
  CapturePhase,
  CaseStage,
  ExamField,
  MeasurementAnalysis,
  MediaKind,
  OrthoPhase,
  PatientCase,
  RecordStage,
  ToothStatus,
  TreatmentSession,
  TriStateField,
  WorkspaceWriteCommand,
} from "../orthocore/types";

export type ExtendedWorkspaceWriteCommand = WorkspaceWriteCommand | "update_consent";

export interface WorkspaceSaveValidationError {
  ok: false;
  status: number;
  code?: string;
  currentVersion?: number;
  message: string;
}

export async function ensureOrthoWorkspaceSchema(): Promise<void> {
  await dbMod.ensureSchema();
}

export function mapPhaseToStage(phase: string | null | undefined, status: string | null | undefined): CaseStage {
  if (status === "completed") return "completed";
  if (status === "retention" || phase === "retention") return "retention";
  if (phase === "finishing") return "finishing";
  return "active_treatment";
}

export function mapStageToNativePhaseAndStatus(
  stage: CaseStage,
  sessions: TreatmentSession[],
  currentStatus: string,
): { phase: OrthoPhase; status: "active" | "retention" | "completed" | "discontinued" } {
  if (currentStatus === "discontinued") {
    return { phase: "aligning", status: "discontinued" };
  }
  if (stage === "completed") {
    return { phase: "retention", status: "completed" };
  }
  if (stage === "retention") {
    return { phase: "retention", status: "retention" };
  }
  if (stage === "finishing") {
    return { phase: "finishing", status: "active" };
  }
  const latestPhase = sessions[0]?.orthoPhase;
  if (
    latestPhase === "aligning" ||
    latestPhase === "working" ||
    latestPhase === "finishing" ||
    latestPhase === "retention"
  ) {
    return {
      phase: latestPhase,
      status: latestPhase === "retention" ? "retention" : "active",
    };
  }
  return { phase: "aligning", status: "active" };
}

export function mapRetainerStringToNative(raw: string | undefined | null): "hawley" | "essix" | "bonded" | "none" | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "none" || lower.includes("لم يُسل")) return "none";
  if (lower.includes("hawley") || lower.includes("هاولي")) return "hawley";
  if (
    lower.includes("essix") ||
    lower.includes("شفاف") ||
    lower.includes("شفّاف") ||
    lower.includes("حراري") ||
    lower.includes("vivera")
  ) {
    return "essix";
  }
  if (
    lower.includes("bonded") ||
    lower.includes("fixed") ||
    lower.includes("ثابت") ||
    lower.includes("ملصق") ||
    lower.includes("سلك")
  ) {
    return "bonded";
  }
  return null;
}

export function mapDocToMediaKind(kind: string, mimeType?: string): MediaKind {
  if (mimeType === "application/dicom" || kind === "cbct") return "dicom";
  if (kind === "model_3d") return "model3d";
  if (kind === "opg" || kind === "ceph" || kind === "xray") return "radiograph";
  if (kind === "photo" || kind === "image" || (mimeType && mimeType.startsWith("image/"))) return "photo";
  return "document";
}

export function mapDocToViewType(kind: string, photoView: string | null): string {
  if (kind === "opg") return "panoramic_opg";
  if (kind === "ceph") return "lateral_ceph";
  if (kind === "cbct") return "cbct";
  if (kind === "model_3d") return "model_3d";
  if (photoView === "front" || photoView === "frontal") return "intraoral_frontal";
  if (photoView === "right") return "intraoral_right";
  if (photoView === "left") return "intraoral_left";
  if (photoView === "upper_occlusal" || photoView === "upper") return "intraoral_upper";
  if (photoView === "lower_occlusal" || photoView === "lower") return "intraoral_lower";
  if (photoView === "smile") return "extraoral_smile";
  if (photoView === "profile") return "extraoral_profile";
  if (photoView === "face_frontal") return "extraoral_frontal";
  return photoView || "other";
}

export function mapPhotoStageToRecordStage(photoStage: string | null): RecordStage {
  if (photoStage === "pre" || photoStage === "initial") return "T0";
  if (photoStage === "debond" || photoStage === "post") return "T2";
  if (photoStage === "retention") return "T3";
  return "T1";
}

export function mapCephPhaseToRecordStage(phase: string | null | undefined): RecordStage {
  if (phase === "pretreatment") return "T0";
  if (phase === "posttreatment") return "T2";
  if (phase === "followup") return "T3";
  return "T1";
}

export function mapApplianceType(
  appliance: string | null | undefined,
): PatientCase["treatmentPlan"]["mechanotherapy"]["applianceType"] {
  if (appliance === "clear_aligners" || appliance === "aligner" || appliance === "aligners") return "clear_aligners";
  if (appliance === "self_ligating") return "fixed_self_ligating";
  if (appliance === "removable" || appliance === "functional") return "removable_functional";
  if (appliance === "hybrid") return "hybrid";
  return "fixed_mbt";
}

export function mapClinicToothConditionToOrthoStatus(condition: string): ToothStatus | null {
  const c = condition.toLowerCase();
  if (c === "missing" || c === "extracted") return "missing";
  if (c === "unerupted") return "unerupted";
  if (c === "impacted") return "impacted";
  if (c === "caries" || c === "decay" || c === "fracture") return "caries";
  if (
    c === "filling" ||
    c === "crown" ||
    c === "root_canal" ||
    c === "restored" ||
    c === "bridge_abutment"
  ) {
    return "restored";
  }
  if (c === "extraction_planned") return "extract_planned";
  if (c === "ortho_bracket" || c === "bracketed") return "bracketed";
  if (c === "healthy" || c === "sound" || c === "present") return "present";
  return null;
}

export const unexaminedField = (): ExamField => ({ status: "not_examined", value: "" });
export const unrecordedTriState = (): TriStateField => ({ status: "unrecorded", value: "" });

export function canonicalizeForJson(val: unknown): unknown {
  if (val === undefined || val === null || typeof val !== "object") {
    return val ?? null;
  }
  if (Array.isArray(val)) {
    return val.map((item) => canonicalizeForJson(item));
  }
  const obj = val as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) {
      sorted[key] = canonicalizeForJson(obj[key]);
    }
  }
  return sorted;
}

export function stableJson(val: unknown): string {
  return JSON.stringify(canonicalizeForJson(val));
}

export function parseOptionalInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export interface AdjustmentExtraMeta {
  performingDoctor: string | null;
  visitId: number | null;
  isDraft: boolean;
  clientRequestKey: string | null;
}

export interface ConnectedClinicSnapshot {
  nextAppointmentDate: string;
  medicalHistorySummary: {
    medicalField: TriStateField;
    allergiesField: TriStateField;
    medicationsField: TriStateField;
    alertHeadline: string | null;
    reviewedBy?: string;
    reviewedAt?: string;
  };
  toothConditions: Array<{ toothCode: string; condition: string; note: string | null }>;
  adjExtraMeta: Map<number, AdjustmentExtraMeta>;
  adjLocks: Map<
    number,
    {
      locked: boolean;
      approvedBy: string;
      approvedAt: string;
      reopenedBy: string | null;
      reopenedAt: string | null;
      reopenReason: string | null;
    }
  >;
  adjPhotos: Array<{
    adjustmentId: number;
    documentId: number;
    parentDocumentId: number | null;
    photoStage: string;
    capturePhase: CapturePhase;
    photoView: string;
    caption: string;
    isDerived: boolean;
    performingDoctor: string | null;
    visitId: number | null;
    takenAt: string;
    uploadedBy: string;
    clientUploadKey: string | null;
  }>;
  nativeCephAnalyses: MeasurementAnalysis[];
}

export type ExistingWorkspaceRow = {
  version: number;
  diagnosis_approved: boolean;
  diagnosis_approved_by: string | null;
  diagnosis_approved_at: string | Date | null;
  plan_approved: boolean;
  plan_approved_by: string | null;
  plan_approved_at: string | Date | null;
  ceph_clinician_approved: boolean;
  ceph_approved_by: string | null;
  ceph_approved_by_user_id: number | null;
  ceph_approved_at: string | Date | null;
  ceph_second_approved_by: string | null;
  ceph_second_approved_by_user_id: number | null;
  ceph_second_approved_at: string | Date | null;
  educational_photo_consent: boolean;
  educational_photo_consent_updated_by: string | null;
  educational_photo_consent_updated_at: string | Date | null;
  last_client_request_id: string | null;
};
