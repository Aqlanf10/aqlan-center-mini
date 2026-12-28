import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import * as dbMod from "../db";
import type { SqlQueryable } from "../ortho-adjustment-photos-db";
import { readCaseFinancialReference } from "../ortho-financial-reference-db";
import type {
  MeasurementAnalysis,
  MediaRecord,
  PatientCase,
  TreatmentSession,
} from "../orthocore/types";
import { clinicDateString } from "../schedule";
import { buildBaselinePatientCase, fetchConnectedClinicSnapshot } from "./clinic-snapshot";
import { ensureOrthoWorkspaceSchema, mapClinicToothConditionToOrthoStatus } from "./helpers";

export async function getHydratedOrthoWorkspace(caseId: number, client?: SqlQueryable) {
  if (!client) await ensureOrthoWorkspaceSchema();
  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;
  const today = clinicDateString(new Date(), clinicZone);
  const orthoCase = await dbMod.getOrthoCase(caseId, today);
  if (!orthoCase) return null;
  const patient = await dbMod.getPatient(orthoCase.patientId);
  if (!patient) return null;

  const [allDocs, snapshot] = await Promise.all([
    dbMod.listPatientDocuments(orthoCase.patientId),
    fetchConnectedClinicSnapshot(patient, caseId, today, client),
  ]);
  const docs = allDocs.filter((d) => d.orthoCaseId == null || d.orthoCaseId === caseId);

  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await pool.query<{
    workspace_json: Partial<PatientCase> | null;
    version: number | null;
    educational_photo_consent: boolean | null;
    diagnosis_approved: boolean | null;
    diagnosis_approved_by: string | null;
    diagnosis_approved_at: string | Date | null;
    plan_approved: boolean | null;
    plan_approved_by: string | null;
    plan_approved_at: string | Date | null;
    ceph_clinician_approved: boolean | null;
    ceph_approved_by: string | null;
    ceph_approved_by_user_id: number | null;
    ceph_approved_at: string | Date | null;
    ceph_second_approved_by: string | null;
    ceph_second_approved_by_user_id: number | null;
    ceph_second_approved_at: string | Date | null;
  }>(
    `SELECT workspace_json,
            COALESCE(version, 1) AS version,
            educational_photo_consent,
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
            ceph_second_approved_at
       FROM ortho_case_workspaces
      WHERE case_id = $1`,
    [caseId],
  );

  const wsRow = rows[0] ?? null;
  const currentVersion = Number(wsRow?.version ?? 1);
  const educationalPhotoConsent = Boolean(wsRow?.educational_photo_consent ?? false);
  const baseline = buildBaselinePatientCase(patient, orthoCase, docs, snapshot, currentVersion, educationalPhotoConsent);
  baseline.caseNumericId = caseId;
  baseline.patientNumericId = patient.id;
  const saved = wsRow?.workspace_json;

  const governance = {
    educationalPhotoConsent,
    diagnosisApproved: Boolean(wsRow?.diagnosis_approved ?? false),
    diagnosisApprovedBy: wsRow?.diagnosis_approved_by ?? null,
    diagnosisApprovedAt: wsRow?.diagnosis_approved_at ? new Date(wsRow.diagnosis_approved_at).toISOString() : null,
    planApproved: Boolean(wsRow?.plan_approved ?? false),
    planApprovedBy: wsRow?.plan_approved_by ?? null,
    planApprovedAt: wsRow?.plan_approved_at ? new Date(wsRow.plan_approved_at).toISOString() : null,
    cephClinicianApproved: Boolean(wsRow?.ceph_clinician_approved ?? false),
    cephApprovedBy: wsRow?.ceph_approved_by ?? null,
    cephApprovedByUserId: wsRow?.ceph_approved_by_user_id ?? null,
    cephSecondApprovedBy: wsRow?.ceph_second_approved_by ?? null,
    cephSecondApprovedByUserId: wsRow?.ceph_second_approved_by_user_id ?? null,
  };

  if (!saved || typeof saved !== "object" || Object.keys(saved).length === 0) {
    return { orthoCase, patient, workspace: baseline, version: currentVersion, governance };
  }

  const mergedMediaByUrl = new Map<string, MediaRecord>();
  for (const m of saved.media ?? []) {
    if (m?.originalUrl) mergedMediaByUrl.set(m.originalUrl, m);
  }
  for (const dm of baseline.media) {
    const existingMedia = mergedMediaByUrl.get(dm.originalUrl);
    if (!existingMedia) {
      mergedMediaByUrl.set(dm.originalUrl, dm);
    } else {
      mergedMediaByUrl.set(dm.originalUrl, {
        ...existingMedia,
        documentId: dm.documentId ?? existingMedia.documentId,
        sessionId: dm.sessionId ?? existingMedia.sessionId,
        capturePhase:
          dm.capturePhase && dm.capturePhase !== "general"
            ? dm.capturePhase
            : (existingMedia.capturePhase ?? dm.capturePhase),
        visitId: dm.visitId ?? existingMedia.visitId ?? null,
        capturedAt: dm.capturedAt ?? existingMedia.capturedAt,
        isDerivedCopy: dm.isDerivedCopy || Boolean(existingMedia.isDerivedCopy),
        parentMediaId: dm.parentMediaId ?? existingMedia.parentMediaId,
      });
    }
  }

  const baselineSessionsById = new Map(baseline.sessions.map((s) => [s.id, s]));
  const savedSessionIds = new Set((saved.sessions ?? []).map((s) => s.id));
  const mergedSessions: TreatmentSession[] = [];
  for (const s of saved.sessions ?? []) {
    const native = baselineSessionsById.get(s.id);
    if (!native) {
      if (!s.id.startsWith("adj-")) mergedSessions.push(s);
      continue;
    }
    const combinedPhotos = Array.from(new Set([...(native.photoIds ?? []), ...(s.photoIds ?? [])]));
    mergedSessions.push({
      ...s,
      date: native.date,
      clinician: native.performingDoctor || native.clinician || s.clinician,
      performingDoctor: native.performingDoctor || s.performingDoctor || native.clinician,
      visitId: native.visitId ?? s.visitId ?? null,
      isDraft: native.isDraft,
      archwireUpper: native.archwireUpper || s.archwireUpper,
      archwireLower: native.archwireLower || s.archwireLower,
      orthoPhase: native.orthoPhase || s.orthoPhase,
      elasticClass: native.elasticClass || s.elasticClass,
      photoIds: combinedPhotos,
      status: native.status === "approved" ? "approved" : "draft",
      approvedBy: native.status === "approved" ? (native.approvedBy ?? s.approvedBy) : undefined,
      approvedAt: native.status === "approved" ? (native.approvedAt ?? s.approvedAt) : undefined,
      reopenedBy: native.reopenedBy ?? s.reopenedBy,
      reopenedAt: native.reopenedAt ?? s.reopenedAt,
      reopenedReason: native.reopenedReason ?? s.reopenedReason,
    });
  }
  for (const nativeSess of baseline.sessions) {
    if (!savedSessionIds.has(nativeSess.id)) mergedSessions.push(nativeSess);
  }

  const savedAnalysisIds = new Set((saved.analyses ?? []).map((a) => a.id));
  const mergedAnalyses: MeasurementAnalysis[] = [...(saved.analyses ?? [])];
  for (const nc of snapshot.nativeCephAnalyses) {
    if (!savedAnalysisIds.has(nc.id)) mergedAnalyses.push(nc);
  }

  const savedQuestionnaire = saved.questionnaire ?? baseline.questionnaire;
  const mergedFdiChart = { ...baseline.clinicalExam.fdiChart, ...(saved.clinicalExam?.fdiChart ?? {}) };
  for (const tc of snapshot.toothConditions) {
    const cur = mergedFdiChart[tc.toothCode];
    const mapped = mapClinicToothConditionToOrthoStatus(tc.condition);
    if (cur && mapped && (cur.status === "present" || cur.status === "unerupted") && !cur.note) {
      mergedFdiChart[tc.toothCode] = { ...cur, status: mapped, note: tc.note ?? "" };
    }
  }

  const cleanSaved = { ...saved };
  delete cleanSaved.financialReference;

  const merged: PatientCase = {
    ...baseline,
    ...cleanSaved,
    id: baseline.id,
    caseNumericId: caseId,
    patientNumericId: patient.id,
    workspaceVersion: currentVersion,
    caseNumber: baseline.caseNumber,
    fullName: patient.fullName,
    gender: baseline.gender,
    phone: patient.phone ?? saved.phone ?? "",
    address: patient.address ?? saved.address ?? "",
    assignedDoctor: orthoCase.responsibleDoctorName || saved.assignedDoctor || baseline.assignedDoctor,
    nextAppointmentDate: snapshot.nextAppointmentDate || saved.nextAppointmentDate || "",
    stage: baseline.stage,
    consents: {
      ...baseline.consents,
      ...(saved.consents ?? {}),
      // Authoritative DB column ALWAYS governs educational photo consent (default FALSE)
      photoEducationalConsent: educationalPhotoConsent,
      // External AI consent is always false in Mini (local-only AI policy)
      externalAiConsent: false,
    },
    questionnaire: savedQuestionnaire,
    clinicalExam: {
      ...(saved.clinicalExam ?? baseline.clinicalExam),
      fdiChart: mergedFdiChart,
    },
    media: Array.from(mergedMediaByUrl.values()),
    analyses: mergedAnalyses,
    sessions: mergedSessions,
  };

  return { orthoCase, patient, workspace: merged, version: currentVersion, governance };
}

export async function detectWorkspaceDataConflicts(
  caseId: number,
  client?: SqlQueryable,
): Promise<{
  caseId: number;
  version: number;
  hasConflicts: boolean;
  conflicts: Array<{ field: string; authoritativeSource: string; workspaceValue: string; authoritativeValue: string }>;
}> {
  if (!client) await ensureOrthoWorkspaceSchema();
  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;
  const today = clinicDateString(new Date(), clinicZone);
  const orthoCase = await dbMod.getOrthoCase(caseId, today);
  if (!orthoCase) {
    return { caseId, version: 0, hasConflicts: false, conflicts: [] };
  }
  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const [wsRes, apptRes, finRef] = await Promise.all([
    pool.query<{ workspace_json: Partial<PatientCase> | null; version: number | null }>(
      `SELECT workspace_json, COALESCE(version, 1) AS version FROM ortho_case_workspaces WHERE case_id = $1`,
      [caseId],
    ),
    pool.query<{ scheduled_date: string }>(
      `SELECT scheduled_date::text AS scheduled_date
       FROM appointments
       WHERE patient_id = $1 AND status IN ('booked', 'arrived') AND scheduled_date >= $2::date
       ORDER BY scheduled_date ASC, scheduled_time ASC LIMIT 1`,
      [orthoCase.patientId, today],
    ),
    readCaseFinancialReference(pool as never, orthoCase.patientId, caseId),
  ]);

  const saved = wsRes.rows[0]?.workspace_json;
  const version = Number(wsRes.rows[0]?.version ?? 1);
  const conflicts: Array<{
    field: string;
    authoritativeSource: string;
    workspaceValue: string;
    authoritativeValue: string;
  }> = [];

  if (saved && typeof saved === "object") {
    if (
      orthoCase.responsibleDoctorName &&
      saved.assignedDoctor &&
      saved.assignedDoctor.trim() !== orthoCase.responsibleDoctorName.trim()
    ) {
      conflicts.push({
        field: "assignedDoctor",
        authoritativeSource: "ortho_cases.responsible_doctor_id",
        workspaceValue: saved.assignedDoctor,
        authoritativeValue: orthoCase.responsibleDoctorName,
      });
    }

    const bookedNext = apptRes.rows[0]?.scheduled_date ?? "";
    if (bookedNext && saved.nextAppointmentDate && saved.nextAppointmentDate !== bookedNext) {
      conflicts.push({
        field: "nextAppointmentDate",
        authoritativeSource: "appointments.scheduled_date",
        workspaceValue: saved.nextAppointmentDate,
        authoritativeValue: bookedNext,
      });
    }

    if ("financialReference" in saved && saved.financialReference) {
      conflicts.push({
        field: "financialReference",
        authoritativeSource: "treatment_plans + invoices + legacy_treatment_agreements",
        workspaceValue: "embedded_in_workspace_json",
        authoritativeValue: `state=${finRef.state},sources=${finRef.sources.length}`,
      });
    }
  }

  return { caseId, version, hasConflicts: conflicts.length > 0, conflicts };
}
