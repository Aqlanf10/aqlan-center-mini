import * as db from "./db";
import {
  createDefaultOrthoWorkspace,
  type OrthoWorkspaceRecord,
} from "./ortho-workspace-types";
import type { OrthoSectionKey, ResolvedOrthoAccess } from "./ortho-privacy";

/** Case-scoped clinical records and their revision history are committed together. */
export function workspaceScopeKey(orthoCaseId?: number | null): string {
  return typeof orthoCaseId === "number" && Number.isSafeInteger(orthoCaseId) && orthoCaseId > 0
    ? `case:${orthoCaseId}`
    : "intake";
}

export function mergeOrthoWorkspaceRecord(
  patientId: number,
  raw: unknown,
  orthoCaseId: number | null = null,
): OrthoWorkspaceRecord {
  const base = createDefaultOrthoWorkspace(patientId, orthoCaseId);
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Partial<OrthoWorkspaceRecord>;
  return {
    ...base,
    ...obj,
    schemaVersion: 1,
    patientId,
    orthoCaseId,
    revision: typeof obj.revision === "number" && Number.isInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : null,
    updatedBy: typeof obj.updatedBy === "string" ? obj.updatedBy : null,
    questionnaire: {
      ...base.questionnaire,
      ...(obj.questionnaire ?? {}),
      habits: { ...base.questionnaire.habits, ...(obj.questionnaire?.habits ?? {}) },
      tmjSymptoms: { ...base.questionnaire.tmjSymptoms, ...(obj.questionnaire?.tmjSymptoms ?? {}) },
    },
    clinicalExam: {
      ...base.clinicalExam,
      ...(obj.clinicalExam ?? {}),
      extraoral: { ...base.clinicalExam.extraoral, ...(obj.clinicalExam?.extraoral ?? {}) },
      intraoral: { ...base.clinicalExam.intraoral, ...(obj.clinicalExam?.intraoral ?? {}) },
      teeth: obj.clinicalExam?.teeth && typeof obj.clinicalExam.teeth === "object" ? obj.clinicalExam.teeth : {},
    },
    facialPhoto: { ...base.facialPhoto, ...(obj.facialPhoto ?? {}) },
    model3d: { ...base.model3d, ...(obj.model3d ?? {}) },
    cbct: { ...base.cbct, ...(obj.cbct ?? {}) },
    castInputs: { ...base.castInputs, ...(obj.castInputs ?? {}) },
    approvedAnalyses: Array.isArray(obj.approvedAnalyses) ? obj.approvedAnalyses : [],
    problems: Array.isArray(obj.problems) ? obj.problems : [],
    diagnosisSummary: { ...base.diagnosisSummary, ...(obj.diagnosisSummary ?? {}) },
    treatmentPlan: {
      ...base.treatmentPlan,
      ...(obj.treatmentPlan ?? {}),
      primaryGoals: Array.isArray(obj.treatmentPlan?.primaryGoals) ? obj.treatmentPlan.primaryGoals : [],
      extractionTeethFdi: Array.isArray(obj.treatmentPlan?.extractionTeethFdi) ? obj.treatmentPlan.extractionTeethFdi : [],
      phaseBreakdown: Array.isArray(obj.treatmentPlan?.phaseBreakdown) ? obj.treatmentPlan.phaseBreakdown : [],
    },
    retention: {
      ...base.retention,
      ...(obj.retention ?? {}),
      followups: Array.isArray(obj.retention?.followups) ? obj.retention.followups : [],
    },
    presentation: {
      ...base.presentation,
      ...(obj.presentation ?? {}),
      selectedSlideIds: Array.isArray(obj.presentation?.selectedSlideIds)
        ? obj.presentation.selectedSlideIds
        : base.presentation.selectedSlideIds,
    },
  };
}

/**
 * Deeply strips any workspace sections, nested `orthoCoreCase` properties, or sensitive fields
 * that the user is not permitted to view according to central + ortho capabilities (TD-06).
 */
export function filterWorkspaceByPrivacy(
  record: OrthoWorkspaceRecord,
  access: ResolvedOrthoAccess,
): { filtered: OrthoWorkspaceRecord; hiddenSections: OrthoSectionKey[] } {
  const blank = createDefaultOrthoWorkspace(record.patientId, record.orthoCaseId);
  const hiddenSections: OrthoSectionKey[] = [];

  // True blind-create mode: user without records.read receives a clean empty template for entry only!
  if (!access.permissions["records.read"]) {
    return {
      filtered: { ...blank, orthoCoreCase: undefined },
      hiddenSections: [
        "medical_history",
        "exam",
        "media",
        "ceph",
        "photo_analysis",
        "model3d",
        "measurements",
        "diagnosis",
        "plan",
        "appliances",
        "sessions",
        "retention",
        "reports",
      ],
    };
  }

  const next: OrthoWorkspaceRecord = { ...record };

  if (!access.sections.medical_history || !access.fields.medicalHistory) {
    hiddenSections.push("medical_history");
    next.questionnaire = {
      ...blank.questionnaire,
      chiefComplaint: access.sections.medical_history ? record.questionnaire.chiefComplaint : "",
    };
  }
  if (!access.sections.exam) {
    hiddenSections.push("exam");
    next.clinicalExam = blank.clinicalExam;
  }
  if (!access.sections.photo_analysis) {
    hiddenSections.push("photo_analysis");
    next.facialPhoto = blank.facialPhoto;
  }
  if (!access.sections.model3d) {
    hiddenSections.push("model3d");
    next.model3d = blank.model3d;
  }
  if (!access.sections.media) {
    hiddenSections.push("media");
    next.cbct = blank.cbct;
  }
  if (!access.sections.measurements) {
    hiddenSections.push("measurements");
    next.castInputs = blank.castInputs;
    next.approvedAnalyses = [];
  }
  if (!access.sections.diagnosis) {
    hiddenSections.push("diagnosis");
    next.problems = [];
    next.diagnosisSummary = blank.diagnosisSummary;
  }
  if (!access.sections.plan && !access.sections.appliances) {
    hiddenSections.push("plan");
    next.treatmentPlan = blank.treatmentPlan;
  }
  if (!access.sections.retention) {
    hiddenSections.push("retention");
    next.retention = blank.retention;
  }
  if (!access.sections.reports) {
    hiddenSections.push("reports");
    next.presentation = blank.presentation;
  }
  if (!access.fields.clinicalNotes) {
    next.clinicalExam = {
      ...next.clinicalExam,
      extraoral: { ...next.clinicalExam.extraoral, notes: "" },
      intraoral: { ...next.clinicalExam.intraoral, notes: "" },
    };
    next.model3d = { ...next.model3d, notes: "" };
    next.cbct = { ...next.cbct, airwayNotes: "", impactionNotes: "", rootResorptionNotes: "" };
  }
  if (!access.fields.internalNotes) {
    next.presentation = { ...next.presentation, presenterNotes: "" };
  }

  // Deep scrub nested orthoCoreCase snapshot so no hidden section, clinical note, timeline, or financial field leaks
  if (next.orthoCoreCase && typeof next.orthoCoreCase === "object") {
    const oc = structuredClone(next.orthoCoreCase as Record<string, unknown>);
    if (!access.sections.medical_history || !access.fields.medicalHistory) {
      delete oc.questionnaire;
      delete oc.medicalAlerts;
    }
    if (!access.sections.exam) delete oc.clinicalExam;
    if (!access.sections.media || !access.permissions["photos.view"] || !access.fields.previousPhotos) {
      oc.media = [];
    }
    if (!access.sections.ceph) {
      oc.cephAnalyses = [];
    }
    if (!access.sections.measurements && !access.sections.ceph && !access.sections.photo_analysis) {
      oc.analyses = [];
    }
    if (!access.sections.diagnosis) {
      oc.problems = [];
      delete oc.diagnosis;
    }
    if (!access.sections.plan && !access.sections.appliances) {
      delete oc.treatmentPlan;
    }
    if (!access.sections.sessions) oc.sessions = [];
    if (!access.sections.retention) delete oc.retention;
    if (!access.sections.reports) oc.customReports = [];
    if (!access.fields.clinicalNotes) {
      oc.timeline = [];
      delete oc.notes;
      if ("privateNotes" in oc) oc.privateNotes = "";
      if (oc.clinicalExam && typeof oc.clinicalExam === "object") {
        const ce = oc.clinicalExam as Record<string, unknown>;
        delete ce.notes;
      }
    }
    if (!access.fields.internalNotes) {
      delete oc.internalNotes;
      if ("privateNotes" in oc) oc.privateNotes = "";
    }
    if (!access.fields.financialBalances || !access.permissions["finance.view"]) {
      delete oc.financial;
      delete oc.financialSummary;
      delete oc.feeTotal;
      delete oc.paidTotal;
    }
    if (!access.fields.identityFields) {
      delete oc.phone;
      delete oc.nationalId;
      delete oc.address;
    }
    next.orthoCoreCase = oc;
  }

  return { filtered: next, hiddenSections };
}

interface NormalizedWorkspaceRow {
  id: string | number;
  patient_id: number;
  ortho_case_id: number | null;
  revision: number;
  dentition_stage: "primary" | "mixed" | "permanent";
  questionnaire: unknown;
  clinical_exam: unknown;
  facial_photo: unknown;
  model_3d: unknown;
  cbct: unknown;
  cast_inputs: unknown;
  approved_analyses: unknown;
  problems: unknown;
  diagnosis_summary: unknown;
  treatment_plan: unknown;
  retention: unknown;
  presentation: unknown;
  orthocore_case: unknown;
  updated_by: string | null;
  updated_at: Date | string | null;
}

function rowToWorkspaceRecord(row: NormalizedWorkspaceRow): OrthoWorkspaceRecord {
  const baseExam =
    row.clinical_exam && typeof row.clinical_exam === "object"
      ? (row.clinical_exam as Record<string, unknown>)
      : {};
  return mergeOrthoWorkspaceRecord(
    row.patient_id,
    {
      schemaVersion: 1,
      patientId: row.patient_id,
      orthoCaseId: row.ortho_case_id,
      revision: Number(row.revision),
      questionnaire: row.questionnaire,
      clinicalExam: {
        ...baseExam,
        dentitionStage: row.dentition_stage === "primary" ? "deciduous" : row.dentition_stage,
      },
      facialPhoto: row.facial_photo,
      model3d: row.model_3d,
      cbct: row.cbct,
      castInputs: row.cast_inputs,
      approvedAnalyses: row.approved_analyses,
      problems: row.problems,
      diagnosisSummary: row.diagnosis_summary,
      treatmentPlan: row.treatment_plan,
      retention: row.retention,
      presentation: row.presentation,
      orthoCoreCase: row.orthocore_case && typeof row.orthocore_case === "object" ? row.orthocore_case : undefined,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    },
    row.ortho_case_id,
  );
}

export async function orthoWorkspaceCaseBelongsToPatient(patientId: number, orthoCaseId: number): Promise<boolean> {
  await db.ensureSchema();
  const { rows } = await db.getPool().query(
    "SELECT 1 FROM ortho_cases WHERE id=$1 AND patient_id=$2", [orthoCaseId, patientId],
  );
  return rows.length === 1;
}

export async function loadOrthoWorkspaceRecord(
  patientId: number,
  orthoCaseId: number | null = null,
): Promise<OrthoWorkspaceRecord> {
  await db.ensureSchema();
  const { rows } = await db.getPool().query<NormalizedWorkspaceRow>(
    "SELECT * FROM ortho_clinical_workspaces WHERE patient_id=$1 AND scope_key=$2",
    [patientId, workspaceScopeKey(orthoCaseId)],
  );
  return rows[0] ? rowToWorkspaceRecord(rows[0]) : createDefaultOrthoWorkspace(patientId, orthoCaseId);
}

export async function listSavedOrthoScopes(patientId: number) {
  await db.ensureSchema();
  const { rows } = await db.getPool().query<{ orthoCaseId: number | null; startDate: string | null }>(
    `SELECT w.ortho_case_id AS "orthoCaseId", c.start_date::text AS "startDate"
       FROM ortho_clinical_workspaces w
       LEFT JOIN ortho_cases c ON c.id = w.ortho_case_id AND c.patient_id = w.patient_id
      WHERE w.patient_id = $1 AND (w.ortho_case_id IS NULL OR c.id IS NOT NULL)
      ORDER BY (c.status = 'active') DESC NULLS LAST, c.start_date DESC, c.id DESC`,
    [patientId],
  );
  return rows;
}

export async function listOrthoWorkspaceRevisions(patientId: number, orthoCaseId: number | null) {
  const { rows } = await db.getPool().query<{ revision: number }>(
    `SELECT r.revision FROM ortho_clinical_workspace_revisions r
       JOIN ortho_clinical_workspaces w ON w.id = r.workspace_id
      WHERE w.patient_id = $1 AND w.scope_key = $2 AND r.patient_id = w.patient_id
        AND r.ortho_case_id IS NOT DISTINCT FROM w.ortho_case_id
      ORDER BY r.revision DESC`,
    [patientId, workspaceScopeKey(orthoCaseId)],
  );
  return rows.map(row => row.revision);
}

export async function loadOrthoWorkspaceRevision(patientId: number, orthoCaseId: number | null, revision: number) {
  await db.ensureSchema();
  const { rows } = await db.getPool().query<{ snapshot: unknown }>(
    `SELECT r.snapshot FROM ortho_clinical_workspace_revisions r
       JOIN ortho_clinical_workspaces w ON w.id = r.workspace_id
      WHERE w.patient_id = $1 AND w.scope_key = $2 AND r.patient_id = w.patient_id
        AND r.ortho_case_id IS NOT DISTINCT FROM w.ortho_case_id AND r.revision = $3`,
    [patientId, workspaceScopeKey(orthoCaseId), revision],
  );
  if (!rows.length) return null;
  return { ...mergeOrthoWorkspaceRecord(patientId, rows[0].snapshot, orthoCaseId), revision };
}
