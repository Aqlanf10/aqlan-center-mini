import { isDeepStrictEqual } from "node:util";
import * as db from "./db";
import type { DbClient } from "./db";
import { withIsolation } from "./transactions";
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

function objectRow(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Project only typed media fields. On a whole-form save the stored references
 * are restored to their own record IDs without trusting client references. */
function protectNestedMedia(next: Record<string, unknown>, saved?: Record<string, unknown>) {
  for (const [section, field] of [["sessions", "photoIds"], ["problems", "evidenceLinks"]] as const) {
    const previous = Array.isArray(saved?.[section]) ? saved[section].filter(objectRow) : [];
    const incoming = next[section];
    if (!Array.isArray(incoming)) {
      if (saved && previous.length) next[section] = previous;
      continue;
    }
    const protectedValues = (row: Record<string, unknown>) => {
      const entries = row[field];
      return Array.isArray(entries) ? entries.filter(value => field === "photoIds" || (objectRow(value) && value.type === "media")) : [];
    };
    const byId = new Map(previous.map(row => [row.id, row]));
    const restored = incoming.filter(objectRow).map(row => {
      const old = typeof row.id === "string" ? byId.get(row.id) : undefined;
      byId.delete(row.id);
      const values = row[field];
      const visible = field === "evidenceLinks" && Array.isArray(values) ? values.filter(value => objectRow(value) && value.type !== "media") : [];
      if (saved && field === "photoIds") {
        const restored = { ...row };
        if (old && Object.hasOwn(old, field)) restored[field] = old[field];
        else delete restored[field];
        return restored;
      }
      const keep = old ? protectedValues(old) : [];
      if (old && Array.isArray(old[field]) && isDeepStrictEqual(visible, old[field].filter(value => !objectRow(value) || value.type !== "media"))) {
        return { ...row, [field]: old[field] };
      }
      if (!keep.length && !Array.isArray(values)) return row;
      return { ...row, [field]: [...visible, ...keep] };
    });
    // Removing a row also removes its media associations. Keep rows containing
    // protected associations until a clinician with image-edit access removes them.
    next[section] = [...restored, ...Array.from(byId.values()).filter(row => protectedValues(row).length)];
  }
  const previousTimeline = Array.isArray(saved?.timeline) ? saved.timeline.filter(objectRow) : [];
  if (Array.isArray(next.timeline)) {
    const media = previousTimeline.filter(row => row.category === "media");
    const protectedIds = new Set(media.map(row => row.id));
    const visible = next.timeline.filter(row => objectRow(row) && row.category !== "media" && !protectedIds.has(row.id));
    next.timeline = saved && isDeepStrictEqual(visible, previousTimeline.filter(row => row.category !== "media"))
      ? previousTimeline : [...visible, ...media];
  } else if (previousTimeline.length) next.timeline = previousTimeline;
}

export function retainHiddenOrthoFields(incoming: Partial<OrthoWorkspaceRecord>, saved: OrthoWorkspaceRecord, access: ResolvedOrthoAccess) {
  if (!access.fields.toothChart && "clinicalExam" in incoming) {
    incoming.clinicalExam = incoming.clinicalExam
      ? { ...incoming.clinicalExam, teeth: saved.clinicalExam.teeth } : saved.clinicalExam;
  }
  if (!objectRow(incoming.orthoCoreCase)) return;
  const next = { ...incoming.orthoCoreCase };
  const old = saved.orthoCoreCase ?? {};
  if (!access.fields.toothChart) {
    if (objectRow(next.clinicalExam)) {
      const exam = { ...next.clinicalExam };
      if (objectRow(old.clinicalExam) && "fdiChart" in old.clinicalExam) exam.fdiChart = old.clinicalExam.fdiChart;
      else delete exam.fdiChart;
      next.clinicalExam = exam;
    } else if (objectRow(old.clinicalExam)) next.clinicalExam = old.clinicalExam;
  }
  if (!access.permissions["photos.edit"]) protectNestedMedia(next, old);
  incoming.orthoCoreCase = next;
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
  if (!access.fields.toothChart) next.clinicalExam = { ...next.clinicalExam, teeth: {} };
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
    if (!access.fields.toothChart && objectRow(oc.clinicalExam)) delete oc.clinicalExam.fdiChart;
    if (!access.sections.media || !access.permissions["photos.view"] || !access.fields.previousPhotos) {
      oc.media = [];
      protectNestedMedia(oc);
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
  },
): Promise<
  | { ok: true; record: OrthoWorkspaceRecord }
  | { ok: false; status: number; code?: string; message: string; currentRevision?: number }
> {
  await db.ensureSchema();
  const pool = db.getPool();

  const { orthoCaseId, actorRole } = options;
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

    const merged = mergeOrthoWorkspaceRecord(patientId, { ...existing, ...incoming }, orthoCaseId);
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
        "save_workspace",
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
      },
      actor: actorUsername,
      actorRole,
    });

    return { ok: true as const, record: next };
  });
}
