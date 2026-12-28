import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import * as dbMod from "../db";
import { normalizeCapturePhase } from "../ortho-adjustment-photos";
import {
  resolveActiveVisitIdForPatient,
  setAdjustmentLock,
  type SqlQueryable,
} from "../ortho-adjustment-photos-db";
import type { OrthoPermissionKey } from "../orthocore/orthoPermissions";
import type { PatientCase, TreatmentSession } from "../orthocore/types";
import { clinicDateString } from "../schedule";
import {
  ensureOrthoWorkspaceSchema,
  mapRetainerStringToNative,
  mapStageToNativePhaseAndStatus,
  stableJson,
  type WorkspaceSaveValidationError,
} from "./helpers";

export async function syncWorkspaceSessionsAndCaseSummary(params: {
  caseId: number;
  orthoCase: NonNullable<Awaited<ReturnType<typeof dbMod.getOrthoCase>>>;
  incoming: PatientCase;
  prevWorkspace: PatientCase;
  nextPlan: PatientCase["treatmentPlan"];
  actor: string;
  actorUserId: number;
  actorRole: string;
  today: string;
  nowIso: string;
  hasPerm: (key: OrthoPermissionKey) => boolean;
  pool: SqlQueryable;
}): Promise<{ ok: true; syncedSessions: TreatmentSession[] } | WorkspaceSaveValidationError> {
  const { caseId, orthoCase, incoming, prevWorkspace, nextPlan, actor, actorUserId, actorRole, today, nowIso, hasPerm, pool } =
    params;

  // 6. Sessions / Adjustments Sync + Locked Record Protection
  const existingLocksRes = await pool.query<{ adjustment_id: number; locked: boolean }>(
    `SELECT l.adjustment_id, l.locked
     FROM ortho_adjustment_locks l
     JOIN ortho_adjustments a ON a.id = l.adjustment_id
     WHERE a.case_id = $1`,
    [caseId],
  );
  const lockedAdjustmentIds = new Set(existingLocksRes.rows.filter((r) => r.locked).map((r) => Number(r.adjustment_id)));
  const prevSessionsById = new Map((prevWorkspace.sessions ?? []).map((s) => [s.id, s]));

  const syncedSessions: TreatmentSession[] = [];
  for (const sess of incoming.sessions ?? []) {
    const doneOn = /^\d{4}-\d{2}-\d{2}$/.test(sess.date) ? sess.date : today;
    const validPhase =
      sess.orthoPhase === "aligning" ||
      sess.orthoPhase === "working" ||
      sess.orthoPhase === "finishing" ||
      sess.orthoPhase === "retention"
        ? sess.orthoPhase
        : null;
    const validElastic =
      sess.elasticClass === "none" ||
      sess.elasticClass === "class_ii" ||
      sess.elasticClass === "class_iii" ||
      sess.elasticClass === "vertical" ||
      sess.elasticClass === "triangle" ||
      sess.elasticClass === "cross"
        ? sess.elasticClass
        : "none";
    const upperWire = sess.archwireUpper?.trim() ? sess.archwireUpper.trim().slice(0, 40) : null;
    const lowerWire = sess.archwireLower?.trim() ? sess.archwireLower.trim().slice(0, 40) : null;
    const elasticNote = sess.elasticsInstructed?.trim() ? sess.elasticsInstructed.trim().slice(0, 120) : null;
    const doneText = sess.proceduresDone?.trim() ? sess.proceduresDone.trim().slice(0, 400) : null;
    const nextWeeks = Math.max(1, Math.min(52, Math.round(sess.nextIntervalWeeks || 4)));
    const noteText = sess.progressNotes?.trim() ? sess.progressNotes.trim().slice(0, 300) : null;
    const performingDoctor = (sess.performingDoctor?.trim() || sess.clinician?.trim() || actor).slice(0, 120);

    if (!sess.id.startsWith("adj-")) {
      if (!hasPerm("ortho.adjustments.record") && !hasPerm("ortho.data.blind_create")) {
        return {
          ok: false,
          status: 403,
          code: "forbidden_create_session",
          message: "لا تملك صلاحية تسجيل جلسة شدّة جديدة.",
        };
      }
      if (sess.status === "approved" && !hasPerm("ortho.adjustments.approve")) {
        return {
          ok: false,
          status: 403,
          code: "forbidden_approve_session",
          message: "لا تملك صلاحية اعتماد وقفل جلسات الشدّات.",
        };
      }

      const resolvedVisitId =
        sess.visitId && Number.isInteger(sess.visitId) && sess.visitId > 0
          ? sess.visitId
          : await resolveActiveVisitIdForPatient(orthoCase.patientId, doneOn, pool);

      const created = await dbMod.recordAdjustment({
        caseId,
        visitId: resolvedVisitId,
        doneOn,
        phase: validPhase,
        upperWire,
        lowerWire,
        elastics: validElastic as never,
        elasticNote,
        done: doneText,
        nextWeeks,
        note: noteText,
        recordedBy: actor,
        actorRole,
        actorUserId,
      });
      const isSessionDraft = Boolean(sess.isDraft || sess.status === "draft");
      if (created.ok) {
        await pool.query(
          `UPDATE ortho_adjustments
           SET performing_doctor = $2,
               is_draft = $3,
               client_request_key = COALESCE(client_request_key, $4)
           WHERE id = $1`,
          [created.id, performingDoctor, isSessionDraft, sess.clientRequestKey ?? null],
        );
        if (!isSessionDraft && sess.status === "approved" && hasPerm("ortho.adjustments.approve")) {
          await setAdjustmentLock({ adjustmentId: created.id, locked: true, actor }, pool);
        }
        syncedSessions.push({
          ...sess,
          id: `adj-${created.id}`,
          clinician: performingDoctor,
          performingDoctor,
          visitId: resolvedVisitId,
          isDraft: isSessionDraft,
          approvedBy: !isSessionDraft && sess.status === "approved" ? actor : undefined,
          approvedAt: !isSessionDraft && sess.status === "approved" ? nowIso : undefined,
        });
      } else {
        syncedSessions.push(sess);
      }
    } else {
      const adjId = Number(sess.id.slice(4));
      const prevSess = prevSessionsById.get(sess.id);
      if (Number.isInteger(adjId) && adjId > 0) {
        const stripTransient = (s: TreatmentSession | undefined) =>
          s
            ? {
                date: s.date,
                orthoPhase: s.orthoPhase,
                archwireUpper: s.archwireUpper,
                archwireLower: s.archwireLower,
                elasticClass: s.elasticClass,
                elasticsInstructed: s.elasticsInstructed,
                proceduresDone: s.proceduresDone,
                progressNotes: s.progressNotes,
                nextIntervalWeeks: s.nextIntervalWeeks,
                performingDoctor: s.performingDoctor || s.clinician,
              }
            : null;
        const sessionContentChanged =
          !prevSess || stableJson(stripTransient(sess)) !== stableJson(stripTransient(prevSess));

        if (lockedAdjustmentIds.has(adjId)) {
          if (sessionContentChanged) {
            return {
              ok: false,
              status: 409,
              code: "locked_adjustment",
              message: `جلسة الشدّة #${adjId} معتمدة ومقفلة؛ لا يمكن تعديل بياناتها إلا بعد إعادة فتحها بصلاحية رسمية.`,
            };
          }
          syncedSessions.push(prevSess ?? sess);
          continue;
        }

        const canEditSession = hasPerm("ortho.adjustments.record") && hasPerm("ortho.data.edit");
        if (sessionContentChanged && !canEditSession && !prevSess?.isDraft) {
          return {
            ok: false,
            status: 403,
            code: "forbidden_edit_session",
            message: "لا تملك صلاحية تعديل جلسات الشدّات المسجلة.",
          };
        }

        if (sess.status === "approved" && !hasPerm("ortho.adjustments.approve")) {
          return {
            ok: false,
            status: 403,
            code: "forbidden_approve_session",
            message: "لا تملك صلاحية اعتماد وقفل جلسة الشدّة.",
          };
        }

        const resolvedVisitId =
          sess.visitId && Number.isInteger(sess.visitId) && sess.visitId > 0
            ? sess.visitId
            : (prevSess?.visitId ?? (await resolveActiveVisitIdForPatient(orthoCase.patientId, doneOn, pool)));

        const isSessionDraft = Boolean(sess.isDraft || sess.status === "draft");
        await pool.query(
          `UPDATE ortho_adjustments
           SET done_on = $2::date,
               visit_id = COALESCE(visit_id, $3),
               phase = COALESCE($4, phase),
               upper_wire = $5,
               lower_wire = $6,
               elastics = $7,
               elastic_note = $8,
               done = $9,
               next_weeks = $10,
               note = $11,
               performing_doctor = $12,
               is_draft = $13
           WHERE id = $1 AND case_id = $14`,
          [
            adjId,
            doneOn,
            resolvedVisitId,
            validPhase,
            upperWire,
            lowerWire,
            validElastic,
            elasticNote,
            doneText,
            nextWeeks,
            noteText,
            performingDoctor,
            isSessionDraft,
            caseId,
          ],
        );

        if (!isSessionDraft && sess.status === "approved" && hasPerm("ortho.adjustments.approve")) {
          await setAdjustmentLock({ adjustmentId: adjId, locked: true, actor }, pool);
        }

        syncedSessions.push({
          ...sess,
          clinician: performingDoctor,
          performingDoctor,
          visitId: resolvedVisitId,
          isDraft: isSessionDraft,
          approvedBy: !isSessionDraft && sess.status === "approved" ? (prevSess?.approvedBy ?? actor) : undefined,
          approvedAt: !isSessionDraft && sess.status === "approved" ? (prevSess?.approvedAt ?? nowIso) : undefined,
        });
      } else {
        syncedSessions.push(sess);
      }
    }
  }

  // Sync summary fields back to ortho_cases
  const sortedByDate = [...syncedSessions].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const latestFinalSession = sortedByDate.find((s) => !s.isDraft && s.status !== "draft") ?? null;
  const { phase: syncedPhase, status: syncedStatus } = mapStageToNativePhaseAndStatus(
    incoming.stage,
    sortedByDate,
    orthoCase.status,
  );
  const syncedPlannedMonths = Math.max(
    1,
    Math.min(120, Math.round(Number(nextPlan?.estimatedDurationMonths) || orthoCase.plannedMonths || 18)),
  );
  const syncedBracketSystem = nextPlan?.mechanotherapy?.bracketPrescription?.trim()
    ? nextPlan.mechanotherapy.bracketPrescription.trim().slice(0, 80)
    : orthoCase.bracketSystem;
  const syncedUpperWire = latestFinalSession
    ? latestFinalSession.archwireUpper?.trim()
      ? latestFinalSession.archwireUpper.trim().slice(0, 40)
      : null
    : orthoCase.upperWire;
  const syncedLowerWire = latestFinalSession
    ? latestFinalSession.archwireLower?.trim()
      ? latestFinalSession.archwireLower.trim().slice(0, 40)
      : null
    : orthoCase.lowerWire;
  const mappedRetainer =
    mapRetainerStringToNative(incoming.retention?.upperRetainerType) ??
    mapRetainerStringToNative(incoming.retention?.lowerRetainerType) ??
    orthoCase.retainer;
  const rawRetainerDate = incoming.retention?.deliveryDate || incoming.retention?.debondDate || "";
  const syncedRetainerOn = /^\d{4}-\d{2}-\d{2}$/.test(rawRetainerDate)
    ? rawRetainerDate
    : mappedRetainer && mappedRetainer !== "none"
      ? (orthoCase.retainerOn ?? today)
      : null;
  const syncedNote = incoming.chiefComplaintPatientWords?.trim()
    ? incoming.chiefComplaintPatientWords.trim().slice(0, 500)
    : orthoCase.note;

  const effectiveStatus = syncedStatus === "completed" && !mappedRetainer ? "retention" : syncedStatus;

  await pool.query(
    `UPDATE ortho_cases
     SET phase = $2,
         status = $3,
         planned_months = $4,
         bracket_system = $5,
         upper_wire = $6,
         lower_wire = $7,
         retainer = $8,
         retainer_on = $9::date,
         note = $10,
         closed_at = CASE WHEN $3 = 'completed' AND closed_at IS NULL THEN NOW() ELSE closed_at END,
         closed_by = CASE WHEN $3 = 'completed' AND closed_by IS NULL THEN $11 ELSE closed_by END
     WHERE id = $1`,
    [
      caseId,
      syncedPhase,
      effectiveStatus,
      syncedPlannedMonths,
      syncedBracketSystem,
      syncedUpperWire,
      syncedLowerWire,
      mappedRetainer,
      syncedRetainerOn,
      syncedNote,
      actor,
    ],
  );

  return { ok: true, syncedSessions };
}

/**
 * Idempotent draft adjustment creator keyed by `(case_id, client_request_key)` (0160).
 */
export async function createOrGetDraftAdjustment(
  input: {
    caseId: number;
    clientRequestKey: string;
    doneOn?: string | null;
    phase?: string | null;
    performingDoctor?: string | null;
    recordedBy: string;
    visitId?: number | null;
  },
  client?: SqlQueryable,
): Promise<
  | {
      ok: true;
      idempotentHit: boolean;
      adjustmentId: number;
      caseId: number;
      patientId: number;
      visitId: number | null;
      doneOn: string;
      isDraft: boolean;
      performingDoctor: string | null;
    }
  | { ok: false; status: number; message: string }
> {
  if (!client) await ensureOrthoWorkspaceSchema();
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const key = input.clientRequestKey.trim().slice(0, 128);
  if (!key) {
    return { ok: false, status: 400, message: "مفتاح عدم التكرار (clientRequestKey) مطلوب." };
  }

  const caseRes = await db.query<{ id: number; patient_id: number; phase: string }>(
    `SELECT id, patient_id, phase FROM ortho_cases WHERE id = $1 LIMIT 1`,
    [input.caseId],
  );
  const orthoCase = caseRes.rows[0];
  if (!orthoCase) {
    return { ok: false, status: 404, message: "حالة التقويم غير موجودة." };
  }

  const findExisting = async () => {
    const res = await db.query<{
      id: number;
      case_id: number;
      visit_id: number | null;
      done_on: string;
      is_draft: boolean;
      performing_doctor: string | null;
    }>(
      `SELECT id, case_id, visit_id, done_on::text AS done_on, COALESCE(is_draft, FALSE) AS is_draft, performing_doctor
         FROM ortho_adjustments
        WHERE case_id = $1 AND client_request_key = $2
        LIMIT 1`,
      [input.caseId, key],
    );
    return res.rows[0] ?? null;
  };

  const existing = await findExisting();
  if (existing) {
    return {
      ok: true,
      idempotentHit: true,
      adjustmentId: Number(existing.id),
      caseId: Number(existing.case_id),
      patientId: Number(orthoCase.patient_id),
      visitId: existing.visit_id !== null ? Number(existing.visit_id) : null,
      doneOn: existing.done_on,
      isDraft: Boolean(existing.is_draft),
      performingDoctor: existing.performing_doctor ?? null,
    };
  }

  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;
  const doneOn =
    input.doneOn && /^\d{4}-\d{2}-\d{2}$/.test(input.doneOn)
      ? input.doneOn
      : clinicDateString(new Date(), clinicZone);
  const validPhase =
    input.phase === "aligning" ||
    input.phase === "working" ||
    input.phase === "finishing" ||
    input.phase === "retention"
      ? input.phase
      : orthoCase.phase;
  const performingDoctor = (input.performingDoctor?.trim() || input.recordedBy).slice(0, 120);

  let resolvedVisitId: number | null =
    typeof input.visitId === "number" && Number.isInteger(input.visitId) && input.visitId > 0 ? input.visitId : null;
  if (resolvedVisitId !== null) {
    const vRes = await db.query<{ patient_id: number | null }>(
      `SELECT patient_id FROM visits WHERE id = $1 LIMIT 1`,
      [resolvedVisitId],
    );
    if (!vRes.rows[0] || Number(vRes.rows[0].patient_id) !== Number(orthoCase.patient_id)) {
      return { ok: false, status: 400, message: "الزيارة المحددة لا تنتمي إلى نفس المريض." };
    }
  } else {
    resolvedVisitId = await resolveActiveVisitIdForPatient(Number(orthoCase.patient_id), doneOn, db);
  }

  try {
    const { rows } = await db.query<{ id: number; done_on: string }>(
      `INSERT INTO ortho_adjustments
         (case_id, visit_id, done_on, phase, elastics, next_weeks, recorded_by, is_draft, client_request_key, performing_doctor)
       VALUES ($1, $2, $3::date, $4, 'none', 4, $5, TRUE, $6, $7)
       RETURNING id, done_on::text AS done_on`,
      [input.caseId, resolvedVisitId, doneOn, validPhase, input.recordedBy, key, performingDoctor],
    );
    return {
      ok: true,
      idempotentHit: false,
      adjustmentId: Number(rows[0].id),
      caseId: input.caseId,
      patientId: Number(orthoCase.patient_id),
      visitId: resolvedVisitId,
      doneOn: rows[0].done_on,
      isDraft: true,
      performingDoctor,
    };
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      const raced = await findExisting();
      if (raced) {
        return {
          ok: true,
          idempotentHit: true,
          adjustmentId: Number(raced.id),
          caseId: Number(raced.case_id),
          patientId: Number(orthoCase.patient_id),
          visitId: raced.visit_id !== null ? Number(raced.visit_id) : null,
          doneOn: raced.done_on,
          isDraft: Boolean(raced.is_draft),
          performingDoctor: raced.performing_doctor ?? null,
        };
      }
    }
    throw err;
  }
}

export async function findAdjustmentPhotoByDocumentId(documentId: number, client?: SqlQueryable) {
  if (!client) await ensureOrthoWorkspaceSchema();
  const db = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await db.query<{
    id: number;
    adjustment_id: number;
    case_id: number;
    patient_id: number;
    visit_id: number | null;
    document_id: number;
    photo_stage: string;
    capture_phase: string | null;
    photo_view: string;
    performing_doctor: string | null;
  }>(
    `SELECT id, adjustment_id, case_id, patient_id, visit_id, document_id,
            photo_stage, capture_phase, photo_view, performing_doctor
       FROM ortho_adjustment_photos
      WHERE document_id = $1
      ORDER BY id DESC
      LIMIT 1`,
    [documentId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    adjustmentId: Number(r.adjustment_id),
    caseId: Number(r.case_id),
    patientId: Number(r.patient_id),
    visitId: r.visit_id !== null ? Number(r.visit_id) : null,
    documentId: Number(r.document_id),
    photoStage: r.photo_stage,
    capturePhase: normalizeCapturePhase(r.capture_phase),
    photoView: r.photo_view,
    performingDoctor: r.performing_doctor ?? null,
  };
}
