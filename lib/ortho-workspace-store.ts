import { prepareScannerDraft } from "./mini-ortho-scanner-draft";
import { canReadScanner, isScannerDraft } from "./mini-ortho-scanner";
import * as db from "./db";
import type { DbClient } from "./db";
import { withIsolation } from "./transactions";
import {
  createDefaultOrthoWorkspace,
  type OrthoWorkspaceRecord,
} from "./ortho-workspace-types";
import type { OrthoSectionKey, ResolvedOrthoAccess } from "./ortho-privacy";
import type { MeasurementAnalysis } from "./orthocore/types";
import { prepareMiniCephDraft, prepareMiniCephReview } from "./mini-ortho-ceph-draft";
import { MINI_CAST_DRAFTS_KEY, prepareMiniCastDraft } from "./mini-ortho-cast-draft";
import { MINI_FRONTAL_DRAFTS_KEY, prepareMiniFrontalDraft } from "./mini-ortho-frontal-draft";
import { MINI_FACIAL_DRAFTS_KEY, prepareMiniFacialDraft } from "./mini-ortho-facial-draft";

const analysisSection: Record<MeasurementAnalysis["analysisType"], OrthoSectionKey> = {
  cephalometric: "ceph",
  photo_analysis: "photo_analysis",
  cast_bolton: "measurements",
  mixed_dentition: "measurements",
  model3d_mesh: "model3d",
  cbct_3d: "media",
};

function canProjectAnalysis(row: unknown, access: ResolvedOrthoAccess): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const type = (row as { analysisType?: unknown }).analysisType;
  if (typeof type !== "string" || !Object.hasOwn(analysisSection, type)) return false;
  const section = analysisSection[type as MeasurementAnalysis["analysisType"]];
  // Radiograph, photograph and scanner derivatives must respect the source image boundary.
  return access.sections[section] === true &&
    (section === "measurements" || (access.permissions["photos.view"] && access.fields.previousPhotos));
}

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
  scannerSources?: ReadonlyMap<string, string | undefined>,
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
        "cast_drafts",
        "frontal_drafts",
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
  if (!access.sections.cast_drafts) hiddenSections.push("cast_drafts");
  if (!access.sections.frontal_drafts || !access.fields.previousPhotos) hiddenSections.push("frontal_drafts");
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
    if (!access.sections.cast_drafts) delete oc[MINI_CAST_DRAFTS_KEY];
    if (!access.sections.frontal_drafts || !access.fields.previousPhotos) {
      delete oc[MINI_FRONTAL_DRAFTS_KEY];
      delete oc[MINI_FACIAL_DRAFTS_KEY];
    }
    if (!access.sections.medical_history || !access.fields.medicalHistory) {
      delete oc.questionnaire;
      delete oc.medicalAlerts;
    }
    if (!access.sections.exam) delete oc.clinicalExam;
    if (!access.sections.media || !access.permissions["photos.view"] || !access.fields.previousPhotos) {
      oc.media = [];
    }
    if (!access.sections.ceph || !access.permissions["photos.view"] || !access.fields.previousPhotos) {
      oc.cephAnalyses = [];
    }
    oc.analyses = Array.isArray(oc.analyses)
      ? oc.analyses.filter(entry => isScannerDraft(entry)
        ? record.orthoCaseId !== null && canReadScanner(access) && !!entry.stage && scannerSources?.get(entry.linkedMediaId) === entry.stage
        : canProjectAnalysis(entry, access))
      : [];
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

async function readWorkspaceOnClient(
  runner: Pick<DbClient, "query">,
  patientId: number,
  orthoCaseId: number | null,
  forUpdate: boolean,
): Promise<OrthoWorkspaceRecord> {
  const { rows } = await runner.query<NormalizedWorkspaceRow>(
    `SELECT * FROM ortho_clinical_workspaces WHERE patient_id=$1 AND scope_key=$2${forUpdate ? " FOR UPDATE" : ""}`,
    [patientId, workspaceScopeKey(orthoCaseId)],
  );
  return rows[0] ? rowToWorkspaceRecord(rows[0]) : createDefaultOrthoWorkspace(patientId, orthoCaseId);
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
  return readWorkspaceOnClient(db.getPool(), patientId, orthoCaseId, false);
}

export async function saveOrthoWorkspaceRecord(
  patientId: number,
  incoming: Partial<OrthoWorkspaceRecord>,
  actorUsername: string,
  expectedRevision: number | undefined,
  options: {
    orthoCaseId: number | null;
    actorRole: "admin" | "doctor";
    authorize: (client: DbClient) => Promise<boolean>;
    scannerDraft?: { input: unknown };
    cephDraft?: { input: unknown };
    cephReview?: { input: unknown; actorUserId: number };
    castDraft?: { input: unknown };
    frontalDraft?: { input: unknown };
    facialDraft?: { input: unknown };
  },
): Promise<
  | { ok: true; record: OrthoWorkspaceRecord; draftId?: string }
  | { ok: false; status: number; code?: string; message: string; currentRevision?: number }
> {
  await db.ensureSchema();
  const pool = db.getPool();

  const { orthoCaseId, actorRole, scannerDraft, cephDraft, cephReview, castDraft, frontalDraft, facialDraft } = options;
  const draftCommands = Number(Boolean(scannerDraft)) + Number(Boolean(cephDraft)) + Number(Boolean(cephReview)) + Number(Boolean(castDraft)) + Number(Boolean(frontalDraft)) + Number(Boolean(facialDraft));
  if (draftCommands > 1 || (draftCommands === 1 && (orthoCaseId === null || Object.keys(incoming).length !== 0))) {
    return { ok: false, status: 400, message: "اختر حالة تقويم لإضافة مسودة مستقلة." };
  }
  const scope = workspaceScopeKey(orthoCaseId);
  return withIsolation(pool, "READ COMMITTED", async (client) => {
    if (!await options.authorize(client)) {
      return { ok: false as const, status: 403, message: "تغيّرت صلاحية تحرير سجل الحالة." };
    }
    if (orthoCaseId !== null) {
      const { rows } = await client.query(
        "SELECT 1 FROM ortho_cases WHERE id=$1 AND patient_id=$2 FOR SHARE", [orthoCaseId, patientId],
      );
      if (rows.length !== 1) return { ok: false as const, status: 404, code: "CASE_NOT_FOUND", message: "حالة التقويم غير موجودة لهذا المريض." };
    }
    // Serialize concurrent writes on this exact (patientId, orthoCaseId) workspace before reading current revision
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `ortho.workspace:${patientId}:${scope}`,
    ]);

    const existing = await readWorkspaceOnClient(client, patientId, orthoCaseId, true);

    if (
      typeof expectedRevision !== "number" ||
      !Number.isInteger(expectedRevision) ||
      expectedRevision !== existing.revision
    ) {
      return {
        ok: false as const,
        status: 409,
        code: "REVISION_CONFLICT",
        message: "تم تعديل ملف التقويم من مستخدم آخر أو بدون رقم إصدار محدّث. حدّث الصفحة قبل الحفظ لمنع الكتابة فوق التعديلات.",
        currentRevision: existing.revision,
      };
    }

    const draft = cephReview && orthoCaseId !== null
      ? await prepareMiniCephReview(client, { patientId, caseId: orthoCaseId }, existing.orthoCoreCase, cephReview.input, actorUsername, cephReview.actorUserId)
      : scannerDraft && orthoCaseId !== null
      ? await prepareScannerDraft(client, { patientId, caseId: orthoCaseId }, existing.orthoCoreCase, scannerDraft.input, actorUsername)
      : cephDraft && orthoCaseId !== null
      ? await prepareMiniCephDraft(client, { patientId, caseId: orthoCaseId }, existing.orthoCoreCase, cephDraft.input, actorUsername)
      : castDraft ? prepareMiniCastDraft(existing.orthoCoreCase, castDraft.input)
      : frontalDraft && orthoCaseId !== null
        ? await prepareMiniFrontalDraft(client, { patientId, caseId: orthoCaseId }, existing.orthoCoreCase, frontalDraft.input)
      : facialDraft && orthoCaseId !== null
        ? await prepareMiniFacialDraft(client, { patientId, caseId: orthoCaseId }, existing.orthoCoreCase, facialDraft.input) : null;
    if (draft && !draft.ok) return draft;
    const commandType = cephReview ? "review_ceph_trace" : scannerDraft ? "save_scanner_draft" : castDraft ? "save_cast_draft" : cephDraft ? "save_ceph_draft" : frontalDraft ? "save_frontal_draft" : facialDraft ? "save_facial_draft" : "save_workspace";
    const patch = draft ? { orthoCoreCase: draft.orthoCoreCase } : incoming;
    const merged = mergeOrthoWorkspaceRecord(patientId, { ...existing, ...patch }, orthoCaseId);
    const next: OrthoWorkspaceRecord = {
      ...merged,
      patientId,
      orthoCaseId,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: actorUsername,
    };

    const { rows: [savedRow] } = await client.query<{ id: string | number }>(
      `INSERT INTO ortho_clinical_workspaces (
         patient_id, ortho_case_id, scope_key, revision, dentition_stage,
         questionnaire, clinical_exam, facial_photo, model_3d, cbct,
         cast_inputs, approved_analyses, problems, diagnosis_summary,
         treatment_plan, retention, presentation, orthocore_case,
         updated_by, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb,
         $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb,
         $15::jsonb, $16::jsonb, $17::jsonb, $18::jsonb,
         $19, NOW()
       )
       ON CONFLICT (patient_id, scope_key) DO UPDATE SET
         ortho_case_id = EXCLUDED.ortho_case_id,
         revision = EXCLUDED.revision,
         dentition_stage = EXCLUDED.dentition_stage,
         questionnaire = EXCLUDED.questionnaire,
         clinical_exam = EXCLUDED.clinical_exam,
         facial_photo = EXCLUDED.facial_photo,
         model_3d = EXCLUDED.model_3d,
         cbct = EXCLUDED.cbct,
         cast_inputs = EXCLUDED.cast_inputs,
         approved_analyses = EXCLUDED.approved_analyses,
         problems = EXCLUDED.problems,
         diagnosis_summary = EXCLUDED.diagnosis_summary,
         treatment_plan = EXCLUDED.treatment_plan,
         retention = EXCLUDED.retention,
         presentation = EXCLUDED.presentation,
         orthocore_case = EXCLUDED.orthocore_case,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       WHERE ortho_clinical_workspaces.revision = $20
       RETURNING id`,
      [
        patientId,
        orthoCaseId,
        scope,
        next.revision,
        next.clinicalExam.dentitionStage === "deciduous" ? "primary" : next.clinicalExam.dentitionStage,
        JSON.stringify(next.questionnaire),
        JSON.stringify(next.clinicalExam),
        JSON.stringify(next.facialPhoto),
        JSON.stringify(next.model3d),
        JSON.stringify(next.cbct),
        JSON.stringify(next.castInputs),
        JSON.stringify(next.approvedAnalyses),
        JSON.stringify(next.problems),
        JSON.stringify(next.diagnosisSummary),
        JSON.stringify(next.treatmentPlan),
        JSON.stringify(next.retention),
        JSON.stringify(next.presentation),
        next.orthoCoreCase ? JSON.stringify(next.orthoCoreCase) : null,
        actorUsername,
        existing.revision,
      ],
    );
    if (!savedRow) {
      return {
        ok: false as const,
        status: 409,
        code: "REVISION_CONFLICT",
        message: "تعارض إصدار متزامن أثناء حفظ ملف التقويم.",
        currentRevision: existing.revision,
      };
    }
    await client.query(
      `INSERT INTO ortho_clinical_workspace_revisions (
         workspace_id, patient_id, ortho_case_id, revision, command_type, actor_username, actor_role, reason, snapshot
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        Number(savedRow.id),
        patientId,
        orthoCaseId,
        next.revision,
        commandType,
        actorUsername,
        actorRole,
        null,
        JSON.stringify(next),
      ],
    );

    // Atomic audit row inside the SAME transaction: if audit insertion fails, the clinical write rolls back!
    await db.insertAuditRow(client, {
      action: "ortho.workspace_update",
      entity: "patient",
      entityId: String(patientId),
      entityLabel: `ملف تقويم مريض #${patientId}${orthoCaseId ? ` (حالة #${orthoCaseId})` : ""}`,
      details: {
        النطاق: scope,
        رقم_الإصدار: next.revision,
        ...(draft ? { الإجراء: commandType, معرّف_المسودة: draft.draftId } : {}),
      },
      actor: actorUsername,
      actorRole,
    });

    return { ok: true as const, record: next, ...(draft ? { draftId: draft.draftId } : {}) };
  });
}
