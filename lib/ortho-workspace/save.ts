import type { AuditAction } from "../audit";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import * as dbMod from "../db";
import type { SqlQueryable } from "../ortho-adjustment-photos-db";
import {
  evaluateAllOrthoPermissions,
  type OrthoPermissionKey,
} from "../orthocore/orthoPermissions";
import type { PatientCase } from "../orthocore/types";
import { clinicDateString } from "../schedule";
import { syncWorkspaceSessionsAndCaseSummary } from "./adjustments";
import { verifyAndApproveWorkspaceAnalyses } from "./ceph-governance";
import {
  ensureOrthoWorkspaceSchema,
  stableJson,
  type ExistingWorkspaceRow,
  type ExtendedWorkspaceWriteCommand,
  type WorkspaceSaveValidationError,
} from "./helpers";
import { getHydratedOrthoWorkspace } from "./hydration";

export async function saveOrthoWorkspace(
  input: {
    caseId: number;
    workspace: PatientCase;
    actor: string;
    actorUserId: number;
    actorRole: string;
    expectedVersion?: number;
    clientRequestId?: string | null;
    command?: ExtendedWorkspaceWriteCommand;
    educationalPhotoConsent?: boolean;
    isOwner?: boolean;
    permissions?: Partial<Record<OrthoPermissionKey, boolean>>;
    blindEntryMode?: boolean;
  },
  client?: dbMod.DbClient,
): Promise<
  | {
      ok: true;
      workspace: PatientCase;
      version: number;
      idempotentReplay?: boolean;
      auditEvents: AuditAction[];
    }
  | WorkspaceSaveValidationError
> {
  if (!client) await ensureOrthoWorkspaceSchema();
  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;
  const today = clinicDateString(new Date(), clinicZone);
  const existingHydrated = await getHydratedOrthoWorkspace(input.caseId, client);
  if (!existingHydrated) {
    return { ok: false, status: 404, message: "حالة التقويم غير موجودة." };
  }
  const { orthoCase, workspace: prevWorkspace } = existingHydrated;

  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const existingRowRes = await pool.query<ExistingWorkspaceRow>(
    `SELECT COALESCE(version, 1) AS version,
            diagnosis_approved,
            diagnosis_approved_by,
            diagnosis_approved_at,
            plan_approved,
            plan_approved_by,
            plan_approved_at,
            ceph_clinician_approved,
            ceph_approved_by,
            ceph_approved_by_user_id,
            ceph_approved_at,
            ceph_second_approved_by,
            ceph_second_approved_by_user_id,
            ceph_second_approved_at,
            educational_photo_consent,
            educational_photo_consent_updated_by,
            educational_photo_consent_updated_at,
            last_client_request_id
       FROM ortho_case_workspaces
      WHERE case_id = $1`,
    [input.caseId],
  );
  const existingRow = existingRowRes.rows[0] ?? null;
  const currentVersion = existingRow ? Number(existingRow.version) : 1;
  const normalizedClientRequestId =
    typeof input.clientRequestId === "string" && input.clientRequestId.trim().length > 0
      ? input.clientRequestId.trim().slice(0, 128)
      : null;

  // Idempotent replay
  if (
    existingRow &&
    normalizedClientRequestId &&
    existingRow.last_client_request_id &&
    existingRow.last_client_request_id === normalizedClientRequestId
  ) {
    return {
      ok: true,
      workspace: prevWorkspace,
      version: currentVersion,
      idempotentReplay: true,
      auditEvents: [],
    };
  }

  // Optimistic Concurrency Control (OCC): 409 version_conflict
  if (
    existingRow &&
    input.expectedVersion !== undefined &&
    input.expectedVersion !== null &&
    Number(input.expectedVersion) !== currentVersion
  ) {
    return {
      ok: false,
      status: 409,
      code: "version_conflict",
      currentVersion,
      message: `تعارض في نسخة الملف السريري (النسخة الحالية #${currentVersion} بينما النسخة المرسلة #${input.expectedVersion}).`,
    };
  }

  // Cross-case media smuggling check
  const referencedDocIds = new Set<number>();
  for (const m of input.workspace.media ?? []) {
    if (typeof m.documentId === "number" && Number.isInteger(m.documentId) && m.documentId > 0) {
      referencedDocIds.add(m.documentId);
    } else if (typeof m.id === "string" && /^doc-(\d+)$/.test(m.id)) {
      referencedDocIds.add(Number(m.id.slice(4)));
    }
  }
  if (referencedDocIds.size > 0) {
    const docIdsArr = [...referencedDocIds];
    const { rows: docCheckRows } = await pool.query<{
      id: number;
      patient_id: number;
      ortho_case_id: number | null;
    }>(`SELECT id, patient_id, ortho_case_id FROM patient_documents WHERE id = ANY($1::int[])`, [docIdsArr]);
    const byId = new Map(docCheckRows.map((r) => [Number(r.id), r]));
    for (const docId of docIdsArr) {
      const row = byId.get(docId);
      if (
        !row ||
        Number(row.patient_id) !== orthoCase.patientId ||
        (row.ortho_case_id !== null && Number(row.ortho_case_id) !== input.caseId)
      ) {
        return {
          ok: false,
          status: 400,
          code: "media_document_mismatch",
          message: "لا يجوز ربط صورة أو مستند يعود لحالة تقويم أو مريض آخر.",
        };
      }
    }
  }

  const isOwner = Boolean(input.isOwner);
  const orthoRole =
    input.actorRole === "admin" || input.actorRole === "doctor" || input.actorRole === "assistant"
      ? input.actorRole
      : "reception";
  const effectivePerms: Partial<Record<OrthoPermissionKey, boolean>> =
    input.permissions ??
    evaluateAllOrthoPermissions([], {
      userId: String(input.actorUserId),
      username: input.actor,
      role: orthoRole,
      isOwner,
    });

  const hasPerm = (key: OrthoPermissionKey) => isOwner || Boolean(effectivePerms[key]);
  const canReopenApproved = hasPerm("ortho.records.reopen_approved");
  const nowIso = new Date().toISOString();
  const auditEvents: AuditAction[] = [];

  const incoming: PatientCase = { ...input.workspace };
  delete incoming.financialReference;

  // 0. Explicit Educational Photo Consent governance (default FALSE; never flipped implicitly)
  const prevConsent = Boolean(existingRow?.educational_photo_consent ?? false);
  let nextEducationalPhotoConsent = prevConsent;
  let nextConsentUpdatedBy = existingRow?.educational_photo_consent_updated_by ?? null;
  let nextConsentUpdatedAt = existingRow?.educational_photo_consent_updated_at
    ? new Date(existingRow.educational_photo_consent_updated_at).toISOString()
    : null;

  const isExplicitConsentAction =
    input.command === "update_consent" || typeof input.educationalPhotoConsent === "boolean";
  if (isExplicitConsentAction) {
    if (!hasPerm("ortho.data.edit")) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_consent_update",
        message: "لا تملك صلاحية تحديث موافقة استخدام الصور التعليمية.",
      };
    }
    const requestedConsent =
      typeof input.educationalPhotoConsent === "boolean"
        ? input.educationalPhotoConsent
        : Boolean(incoming.consents?.photoEducationalConsent);
    nextEducationalPhotoConsent = requestedConsent;
    nextConsentUpdatedBy = input.actor;
    nextConsentUpdatedAt = nowIso;
    auditEvents.push("ortho.consent.update");
  }

  // 1. Questionnaire / Medical History domain gate
  const questionnaireChanged = stableJson(incoming.questionnaire) !== stableJson(prevWorkspace.questionnaire);
  const canWriteHistory =
    hasPerm("ortho.tab.questionnaire") &&
    (hasPerm("ortho.data.create") || hasPerm("ortho.data.edit") || hasPerm("ortho.data.blind_create"));
  if (questionnaireChanged && !canWriteHistory) {
    return {
      ok: false,
      status: 403,
      code: "forbidden_domain_history",
      message: "لا تملك صلاحية تعديل الاستبيان أو التاريخ الطبي في ملف التقويم.",
    };
  }

  // 2. Clinical Exam domain gate
  const examChanged = stableJson(incoming.clinicalExam) !== stableJson(prevWorkspace.clinicalExam);
  const canWriteExam = hasPerm("ortho.tab.exam") && (hasPerm("ortho.data.create") || hasPerm("ortho.data.edit"));
  if (examChanged && !canWriteExam) {
    return {
      ok: false,
      status: 403,
      code: "forbidden_domain_exam",
      message: "لا تملك صلاحية تعديل الفحص السريري أو المخطط السني للتقويم.",
    };
  }

  // 3. Diagnosis & Problem List domain + approval + lock gate
  let nextDiagnosis = incoming.diagnosis ?? prevWorkspace.diagnosis;
  const prevDiagApproved = Boolean(prevWorkspace.diagnosis?.approvedBy || existingRow?.diagnosis_approved);
  const diagContentChanged =
    stableJson({ ...nextDiagnosis, approvedBy: undefined, approvedAt: undefined }) !==
      stableJson({ ...prevWorkspace.diagnosis, approvedBy: undefined, approvedAt: undefined }) ||
    stableJson(incoming.problems) !== stableJson(prevWorkspace.problems);
  const wantsDiagApprove =
    input.command === "approve_diagnosis" ||
    (Boolean(nextDiagnosis?.approvedBy) && !prevWorkspace.diagnosis?.approvedBy);
  const wantsDiagUnapprove = Boolean(prevWorkspace.diagnosis?.approvedBy) && !nextDiagnosis?.approvedBy;

  if (prevDiagApproved && (diagContentChanged || wantsDiagUnapprove) && !canReopenApproved) {
    return {
      ok: false,
      status: 409,
      code: "locked_diagnosis",
      message: "التشخيص التقويمي معتمد ومقفل؛ لا يجوز تعديله أو إلغاء اعتماده إلا بصلاحية إعادة فتح السجلات المعتمدة.",
    };
  }
  const canWriteDiagnosis = hasPerm("ortho.tab.diagnosis") && hasPerm("ortho.data.edit");
  if (diagContentChanged && !canWriteDiagnosis) {
    return {
      ok: false,
      status: 403,
      code: "forbidden_domain_diagnosis",
      message: "لا تملك صلاحية تعديل التشخيص أو قائمة المشكلات التقويمية.",
    };
  }
  if (wantsDiagApprove) {
    if (!hasPerm("ortho.diagnosis.approve")) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_approve_diagnosis",
        message: "لا تملك صلاحية اعتماد التشخيص التقويمي.",
      };
    }
    nextDiagnosis = {
      ...nextDiagnosis,
      approvedBy: input.actor,
      approvedAt: nowIso,
    };
    auditEvents.push("ortho.diagnosis.approve");
  } else if (prevWorkspace.diagnosis?.approvedBy && !wantsDiagUnapprove) {
    nextDiagnosis = {
      ...nextDiagnosis,
      approvedBy: prevWorkspace.diagnosis.approvedBy,
      approvedAt: prevWorkspace.diagnosis.approvedAt,
    };
  }

  // 4. Treatment Plan domain + approval + lock gate
  let nextPlan = incoming.treatmentPlan ?? prevWorkspace.treatmentPlan;
  const prevPlanApproved = Boolean(prevWorkspace.treatmentPlan?.approvedBy || existingRow?.plan_approved);
  const planContentChanged =
    stableJson({ ...nextPlan, approvedBy: undefined, approvedAt: undefined }) !==
    stableJson({ ...prevWorkspace.treatmentPlan, approvedBy: undefined, approvedAt: undefined });
  const wantsPlanApprove =
    input.command === "approve_plan" ||
    (Boolean(nextPlan?.approvedBy) && !prevWorkspace.treatmentPlan?.approvedBy);
  const wantsPlanUnapprove = Boolean(prevWorkspace.treatmentPlan?.approvedBy) && !nextPlan?.approvedBy;

  if (prevPlanApproved && (planContentChanged || wantsPlanUnapprove) && !canReopenApproved) {
    return {
      ok: false,
      status: 409,
      code: "locked_plan",
      message: "خطة العلاج معتمدة ومقفلة؛ لا يجوز تعديلها إلا بصلاحية إعادة فتح السجلات المعتمدة.",
    };
  }
  const canWritePlan = hasPerm("ortho.tab.plan") && hasPerm("ortho.data.edit");
  if (planContentChanged && !canWritePlan) {
    return {
      ok: false,
      status: 403,
      code: "forbidden_domain_plan",
      message: "لا تملك صلاحية تعديل خطة العلاج أو الأجهزة التقويمية.",
    };
  }
  if (wantsPlanApprove) {
    if (!hasPerm("ortho.plan.approve")) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_approve_plan",
        message: "لا تملك صلاحية اعتماد خطة العلاج التقويمية.",
      };
    }
    nextPlan = {
      ...nextPlan,
      approvedBy: input.actor,
      approvedAt: nowIso,
    };
    auditEvents.push("ortho.plan.approve");
  } else if (prevWorkspace.treatmentPlan?.approvedBy && !wantsPlanUnapprove) {
    nextPlan = {
      ...nextPlan,
      approvedBy: prevWorkspace.treatmentPlan.approvedBy,
      approvedAt: prevWorkspace.treatmentPlan.approvedAt,
    };
  }

  // 5. Cephalometrics & Cast Analyses
  const cephResult = verifyAndApproveWorkspaceAnalyses({
    incoming,
    prevWorkspace,
    existingRow,
    command: input.command,
    actor: input.actor,
    actorUserId: input.actorUserId,
    nowIso,
    hasPerm,
    canReopenApproved,
  });
  if (!cephResult.ok) return cephResult;
  const {
    verifiedAnalyses,
    latestCeph,
    landmarkCount,
    isCalibrated,
    firstApproverUid,
    secondApproverUid,
    isCephReviewed,
  } = cephResult;
  auditEvents.push(...cephResult.auditEvents);

  // 6. Sessions / Adjustments Sync + Locked Record Protection + ortho_cases summary sync
  const sessionsResult = await syncWorkspaceSessionsAndCaseSummary({
    caseId: input.caseId,
    orthoCase,
    incoming,
    prevWorkspace,
    nextPlan,
    actor: input.actor,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    today,
    nowIso,
    hasPerm,
    pool,
  });
  if (!sessionsResult.ok) return sessionsResult;
  const { syncedSessions } = sessionsResult;

  const nextVersionTarget = existingRow ? currentVersion + 1 : 1;
  const nextWorkspace: PatientCase = {
    ...incoming,
    id: prevWorkspace.id,
    caseNumericId: input.caseId,
    patientNumericId: orthoCase.patientId,
    workspaceVersion: nextVersionTarget,
    caseNumber: prevWorkspace.caseNumber,
    fullName: prevWorkspace.fullName,
    assignedDoctor: orthoCase.responsibleDoctorName || incoming.assignedDoctor || prevWorkspace.assignedDoctor,
    nextAppointmentDate: prevWorkspace.nextAppointmentDate || incoming.nextAppointmentDate || "",
    consents: {
      ...prevWorkspace.consents,
      ...(incoming.consents ?? {}),
      photoEducationalConsent: nextEducationalPhotoConsent,
      externalAiConsent: false,
    },
    diagnosis: nextDiagnosis,
    treatmentPlan: nextPlan,
    analyses: verifiedAnalyses,
    sessions: syncedSessions,
    updatedAt: nowIso,
  };
  delete nextWorkspace.financialReference;

  let persistedVersion = nextVersionTarget;
  const diagApproved = Boolean(nextDiagnosis?.approvedBy);
  const diagApprovedBy = diagApproved ? nextDiagnosis.approvedBy! : null;
  const diagApprovedAt = diagApproved ? (nextDiagnosis.approvedAt ?? nowIso) : null;
  const planApproved = Boolean(nextPlan?.approvedBy);
  const planApprovedBy = planApproved ? nextPlan.approvedBy! : null;
  const planApprovedAt = planApproved ? (nextPlan.approvedAt ?? nowIso) : null;

  if (existingRow) {
    const updRes = await pool.query<{ version: number }>(
      `UPDATE ortho_case_workspaces
       SET workspace_json = $2::jsonb,
           ceph_calibrated = $3,
           ceph_landmark_count = $4,
           ceph_clinician_approved = $5,
           ceph_approved_by = $6,
           ceph_approved_by_user_id = $7,
           ceph_approved_at = $8,
           ceph_second_approved_by = $9,
           ceph_second_approved_by_user_id = $10,
           ceph_second_approved_at = $11,
           diagnosis_approved = $12,
           diagnosis_approved_by = $13,
           diagnosis_approved_at = $14,
           plan_approved = $15,
           plan_approved_by = $16,
           plan_approved_at = $17,
           educational_photo_consent = $18,
           educational_photo_consent_updated_by = $19,
           educational_photo_consent_updated_at = $20,
           last_client_request_id = $21,
           updated_by = $22,
           updated_at = NOW(),
           version = COALESCE(version, 1) + 1
       WHERE case_id = $1 AND COALESCE(version, 1) = $23
       RETURNING version`,
      [
        input.caseId,
        JSON.stringify(nextWorkspace),
        isCalibrated,
        landmarkCount,
        isCephReviewed,
        latestCeph?.approvedBy ?? null,
        firstApproverUid,
        latestCeph?.approvedAt ?? null,
        latestCeph?.secondaryApprovedBy ?? null,
        secondApproverUid,
        latestCeph?.secondaryApprovedAt ?? null,
        diagApproved,
        diagApprovedBy,
        diagApprovedAt,
        planApproved,
        planApprovedBy,
        planApprovedAt,
        nextEducationalPhotoConsent,
        nextConsentUpdatedBy,
        nextConsentUpdatedAt,
        normalizedClientRequestId,
        input.actor,
        currentVersion,
      ],
    );
    if (!updRes.rows[0]) {
      return {
        ok: false,
        status: 409,
        code: "version_conflict",
        currentVersion: currentVersion + 1,
        message: "حدث حفظ متزامن على هذا الملف للتو. يرجى إعادة تحميل الصفحة والمحاولة مرة أخرى.",
      };
    }
    persistedVersion = Number(updRes.rows[0].version);
  } else {
    const insRes = await pool.query<{ version: number }>(
      `INSERT INTO ortho_case_workspaces
         (case_id, patient_id, workspace_json, version, ceph_calibrated, ceph_landmark_count,
          ceph_clinician_approved, ceph_approved_by, ceph_approved_by_user_id, ceph_approved_at,
          ceph_second_approved_by, ceph_second_approved_by_user_id, ceph_second_approved_at,
          diagnosis_approved, diagnosis_approved_by, diagnosis_approved_at,
          plan_approved, plan_approved_by, plan_approved_at,
          educational_photo_consent, educational_photo_consent_updated_by, educational_photo_consent_updated_at,
          last_client_request_id, updated_by, updated_at)
       VALUES ($1,$2,$3::jsonb,1,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,NOW())
       ON CONFLICT (case_id) DO NOTHING
       RETURNING version`,
      [
        input.caseId,
        orthoCase.patientId,
        JSON.stringify(nextWorkspace),
        isCalibrated,
        landmarkCount,
        isCephReviewed,
        latestCeph?.approvedBy ?? null,
        firstApproverUid,
        latestCeph?.approvedAt ?? null,
        latestCeph?.secondaryApprovedBy ?? null,
        secondApproverUid,
        latestCeph?.secondaryApprovedAt ?? null,
        diagApproved,
        diagApprovedBy,
        diagApprovedAt,
        planApproved,
        planApprovedBy,
        planApprovedAt,
        nextEducationalPhotoConsent,
        nextConsentUpdatedBy,
        nextConsentUpdatedAt,
        normalizedClientRequestId,
        input.actor,
      ],
    );
    if (!insRes.rows[0]) {
      return {
        ok: false,
        status: 409,
        code: "version_conflict",
        currentVersion: 1,
        message: "تم إنشاء سجل الحالة بالتزامن من مستخدم آخر. أعد تحميل الصفحة للمتابعة.",
      };
    }
    persistedVersion = Number(insRes.rows[0].version);
  }

  nextWorkspace.workspaceVersion = persistedVersion;
  return { ok: true, workspace: nextWorkspace, version: persistedVersion, idempotentReplay: false, auditEvents };
}
