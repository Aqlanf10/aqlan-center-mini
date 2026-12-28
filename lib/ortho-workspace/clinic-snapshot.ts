import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import * as dbMod from "../db";
import { deriveAlerts, HISTORY_QUESTIONS } from "../medical-history";
import { wiresFor } from "../ortho";
import { normalizeCapturePhase } from "../ortho-adjustment-photos";
import type { SqlQueryable } from "../ortho-adjustment-photos-db";
import { createDefaultFdiChart } from "../orthocore/seedCases";
import type {
  AnalysisMetric,
  MeasurementAnalysis,
  MediaRecord,
  PatientCase,
  TreatmentSession,
  TriStateField,
} from "../orthocore/types";
import { clinicDateString } from "../schedule";
import {
  mapApplianceType,
  mapCephPhaseToRecordStage,
  mapClinicToothConditionToOrthoStatus,
  mapDocToMediaKind,
  mapDocToViewType,
  mapPhaseToStage,
  mapPhotoStageToRecordStage,
  unexaminedField,
  unrecordedTriState,
  type AdjustmentExtraMeta,
  type ConnectedClinicSnapshot,
} from "./helpers";

export async function fetchConnectedClinicSnapshot(
  patient: NonNullable<Awaited<ReturnType<typeof dbMod.getPatient>>>,
  caseId: number,
  today: string,
  client?: SqlQueryable,
): Promise<ConnectedClinicSnapshot> {
  const pool = (client ?? dbMod.getPool()) as SqlQueryable;

  const [apptRes, medVersions, teethRes, adjMetaRes, locksRes, adjPhotosRes, cephRes] = await Promise.all([
    pool.query<{ scheduled_date: string }>(
      `SELECT scheduled_date::text AS scheduled_date
       FROM appointments
       WHERE patient_id = $1
         AND status IN ('booked', 'arrived')
         AND scheduled_date >= $2::date
       ORDER BY scheduled_date ASC, scheduled_time ASC
       LIMIT 1`,
      [patient.id, today],
    ),
    dbMod.listMedicalHistory(patient.id).catch(() => []),
    pool.query<{ tooth_code: number; condition: string; note: string | null }>(
      `SELECT DISTINCT ON (tooth_code) tooth_code, condition, note
       FROM tooth_conditions
       WHERE patient_id = $1
       ORDER BY tooth_code, recorded_at DESC, id DESC`,
      [patient.id],
    ),
    pool.query<{
      id: number;
      visit_id: number | null;
      performing_doctor: string | null;
      is_draft: boolean;
      client_request_key: string | null;
    }>(
      `SELECT id, visit_id, performing_doctor, COALESCE(is_draft, FALSE) AS is_draft, client_request_key
       FROM ortho_adjustments
       WHERE case_id = $1`,
      [caseId],
    ),
    pool.query<{
      adjustment_id: number;
      locked: boolean;
      approved_by: string;
      approved_at: string | Date;
      reopened_by: string | null;
      reopened_at: string | Date | null;
      reopen_reason: string | null;
    }>(
      `SELECT l.*
       FROM ortho_adjustment_locks l
       JOIN ortho_adjustments a ON a.id = l.adjustment_id
       WHERE a.case_id = $1`,
      [caseId],
    ),
    pool.query<{
      adjustment_id: number;
      document_id: number;
      parent_doc_id: number | null;
      photo_stage: string;
      capture_phase: string | null;
      photo_view: string;
      caption: string;
      is_derived: boolean;
      performing_doctor: string | null;
      visit_id: number | null;
      taken_at: string | Date;
      uploaded_by: string;
      client_upload_key: string | null;
    }>(
      `SELECT p.adjustment_id, p.document_id, parent_p.document_id AS parent_doc_id,
              p.photo_stage, p.capture_phase, p.photo_view, p.caption, p.is_derived,
              p.performing_doctor, p.visit_id, p.taken_at, p.uploaded_by, p.client_upload_key
       FROM ortho_adjustment_photos p
       JOIN patient_documents d ON d.id = p.document_id
       LEFT JOIN ortho_adjustment_photos parent_p ON parent_p.id = p.parent_photo_id
       WHERE p.case_id = $1 AND d.removed_at IS NULL
       ORDER BY p.taken_at DESC, p.id DESC`,
      [caseId],
    ),
    pool.query<{
      id: string | number;
      document_id: number;
      status: string;
      phase: string | null;
      mm_per_pixel: number | null;
      note: string | null;
      created_by: string;
      created_at: string | Date;
      completed_by: string | null;
      completed_at: string | Date | null;
    }>(
      `SELECT id, document_id, status, phase, mm_per_pixel, note, created_by, created_at, completed_by, completed_at
       FROM ceph_analyses
       WHERE patient_id = $1 AND status <> 'discarded' AND (ortho_case_id IS NULL OR ortho_case_id = $2)
       ORDER BY created_at ASC`,
      [patient.id, caseId],
    ),
  ]);

  const latestMed = medVersions[0] ?? null;
  const rawAlert =
    typeof patient.medicalAlert === "string" && patient.medicalAlert.trim() ? patient.medicalAlert.trim() : null;
  let medicalField: TriStateField = unrecordedTriState();
  let allergiesField: TriStateField = unrecordedTriState();
  let medicationsField: TriStateField = unrecordedTriState();
  let alertHeadline: string | null = rawAlert;

  if (latestMed) {
    const derived = deriveAlerts(latestMed);
    const yesConditions = HISTORY_QUESTIONS.filter((q) => latestMed.answers?.[q.key] === "yes").map((q) => q.label);
    const combinedConditions = [
      ...(rawAlert ? [`تنبيه ملف المريض: ${rawAlert}`] : []),
      ...yesConditions,
      ...(latestMed.notes ? [latestMed.notes] : []),
    ];
    medicalField =
      combinedConditions.length > 0
        ? {
            status: "recorded",
            value: combinedConditions.join(" · "),
            note: derived.map((d) => d.label).join("، ") || undefined,
          }
        : { status: "none", value: "لا توجد أمراض جهازية مسجلة في الاستمارة الطبية للمركز" };

    allergiesField =
      latestMed.allergies.length > 0
        ? {
            status: "recorded",
            value: latestMed.allergies.map((a) => `${a.substance}${a.reaction ? ` (${a.reaction})` : ""}`).join("، "),
          }
        : { status: "none", value: "لا توجد حساسية دوائية مسجلة" };

    medicationsField =
      latestMed.medications.length > 0
        ? {
            status: "recorded",
            value: latestMed.medications.map((m) => `${m.name}${m.dose ? ` ${m.dose}` : ""}`).join("، "),
          }
        : { status: "none", value: "لا توجد أدوية مستمرة مسجلة" };

    if (!alertHeadline && derived.length > 0) {
      alertHeadline = derived.map((d) => d.label).join(" · ");
    }
  } else if (rawAlert) {
    medicalField = { status: "recorded", value: rawAlert, note: "مزامن من التنبيه الطبي العام للمريض" };
  }

  const adjExtraMeta = new Map<number, AdjustmentExtraMeta>();
  for (const m of adjMetaRes.rows) {
    adjExtraMeta.set(Number(m.id), {
      performingDoctor: m.performing_doctor ?? null,
      visitId: m.visit_id !== null ? Number(m.visit_id) : null,
      isDraft: Boolean(m.is_draft),
      clientRequestKey: m.client_request_key ?? null,
    });
  }

  const adjLocks = new Map<
    number,
    {
      locked: boolean;
      approvedBy: string;
      approvedAt: string;
      reopenedBy: string | null;
      reopenedAt: string | null;
      reopenReason: string | null;
    }
  >();
  for (const l of locksRes.rows) {
    adjLocks.set(Number(l.adjustment_id), {
      locked: Boolean(l.locked),
      approvedBy: l.approved_by,
      approvedAt: new Date(l.approved_at).toISOString(),
      reopenedBy: l.reopened_by,
      reopenedAt: l.reopened_at ? new Date(l.reopened_at).toISOString() : null,
      reopenReason: l.reopen_reason,
    });
  }

  const nativeCephAnalyses: MeasurementAnalysis[] = [];
  if (cephRes.rows.length > 0) {
    const analysisIds = cephRes.rows.map((r) => Number(r.id));
    const [lmRes, measRes] = await Promise.all([
      pool.query<{ analysis_id: string | number; code: string; x: number; y: number }>(
        `SELECT analysis_id, code, x, y FROM ceph_landmarks WHERE analysis_id = ANY($1::bigint[])`,
        [analysisIds],
      ),
      pool.query<{ analysis_id: string | number; code: string; value: number }>(
        `SELECT analysis_id, code, value FROM ceph_measurements WHERE analysis_id = ANY($1::bigint[])`,
        [analysisIds],
      ),
    ]);

    for (let idx = 0; idx < cephRes.rows.length; idx++) {
      const c = cephRes.rows[idx];
      const cid = Number(c.id);
      const landmarks: Record<string, { x: number; y: number }> = {};
      for (const lm of lmRes.rows) {
        if (Number(lm.analysis_id) === cid) {
          landmarks[lm.code] = { x: Number(lm.x), y: Number(lm.y) };
        }
      }
      const metrics: AnalysisMetric[] = measRes.rows
        .filter((m) => Number(m.analysis_id) === cid)
        .map((m) => ({
          key: m.code,
          labelAr: m.code,
          labelEn: m.code,
          value: Number(m.value),
          unit: m.code.toLowerCase().includes("mm") || m.code.toLowerCase().includes("wits") ? "mm" : "deg",
          normRange: "—",
          formulaDesc: "مزامن من وحدة سيفالو المركز (WebCeph)",
          interpretation: "",
          requiresCalibration: false,
        }));

      nativeCephAnalyses.push({
        id: `webceph-${cid}`,
        version: idx + 1,
        stage: mapCephPhaseToRecordStage(c.phase),
        analysisType: "cephalometric",
        analysisSystem: "Steiner / WebCeph Clinic",
        templateName: `تحليل سيفالو المركز #${cid}`,
        normSource: "AQLAN WebCeph",
        linkedMediaId: `doc-${c.document_id}`,
        calibrationValid: Boolean(c.mm_per_pixel && c.mm_per_pixel > 0),
        calibrationSource: c.mm_per_pixel ? `WebCeph (${c.mm_per_pixel.toFixed(4)} mm/px)` : "غير معايَر",
        landmarks,
        landmarkCount: Object.keys(landmarks).length,
        metrics,
        notes: c.note ?? "",
        examiner: c.created_by,
        createdAt: new Date(c.created_at).toISOString(),
        approvedBy: c.status === "completed" ? (c.completed_by ?? c.created_by) : undefined,
        approvedAt: c.status === "completed" && c.completed_at ? new Date(c.completed_at).toISOString() : undefined,
      });
    }
  }

  return {
    nextAppointmentDate: apptRes.rows[0]?.scheduled_date ?? "",
    medicalHistorySummary: {
      medicalField,
      allergiesField,
      medicationsField,
      alertHeadline,
      reviewedBy: latestMed?.recordedBy,
      reviewedAt: latestMed?.recordedAt,
    },
    toothConditions: teethRes.rows.map((r) => ({
      toothCode: String(r.tooth_code),
      condition: r.condition,
      note: r.note,
    })),
    adjExtraMeta,
    adjLocks,
    adjPhotos: adjPhotosRes.rows.map((p) => ({
      adjustmentId: Number(p.adjustment_id),
      documentId: Number(p.document_id),
      parentDocumentId: p.parent_doc_id !== null ? Number(p.parent_doc_id) : null,
      photoStage: p.photo_stage,
      capturePhase: normalizeCapturePhase(p.capture_phase),
      photoView: p.photo_view,
      caption: p.caption,
      isDerived: Boolean(p.is_derived),
      performingDoctor: p.performing_doctor,
      visitId: p.visit_id !== null ? Number(p.visit_id) : null,
      takenAt: new Date(p.taken_at).toISOString(),
      uploadedBy: p.uploaded_by,
      clientUploadKey: p.client_upload_key,
    })),
    nativeCephAnalyses,
  };
}

export function buildBaselinePatientCase(
  patient: NonNullable<Awaited<ReturnType<typeof dbMod.getPatient>>>,
  orthoCase: NonNullable<Awaited<ReturnType<typeof dbMod.getOrthoCase>>>,
  documents: Awaited<ReturnType<typeof dbMod.listPatientDocuments>>,
  snapshot: ConnectedClinicSnapshot,
  version: number,
  educationalPhotoConsent: boolean,
): PatientCase {
  const birthYear =
    typeof patient.birthYear === "number" && Number.isFinite(patient.birthYear) ? patient.birthYear : null;
  const age = birthYear ? Math.max(4, new Date().getFullYear() - birthYear) : 18;
  const dob = birthYear ? `${birthYear}-01-01` : `${new Date().getFullYear() - age}-01-01`;

  const fdiChart = createDefaultFdiChart();
  for (const tc of snapshot.toothConditions) {
    if (fdiChart[tc.toothCode]) {
      const mapped = mapClinicToothConditionToOrthoStatus(tc.condition);
      if (mapped) fdiChart[tc.toothCode].status = mapped;
      if (tc.note) fdiChart[tc.toothCode].note = tc.note;
    }
  }

  const slotKey = orthoCase.slot === "018" ? "018" : "022";
  const defaultWireSequence = wiresFor(slotKey).map((w) => w.code);

  const adjPhotoByDocId = new Map(snapshot.adjPhotos.map((p) => [p.documentId, p]));
  const extraDocIdsByAdj = new Map<number, string[]>();
  for (const p of snapshot.adjPhotos) {
    const list = extraDocIdsByAdj.get(p.adjustmentId) ?? [];
    const docKey = `doc-${p.documentId}`;
    if (!list.includes(docKey)) list.push(docKey);
    extraDocIdsByAdj.set(p.adjustmentId, list);
  }

  const sessions: TreatmentSession[] = (orthoCase.adjustments ?? []).map((adj, idx): TreatmentSession => {
    const lock = snapshot.adjLocks.get(adj.id);
    const meta = snapshot.adjExtraMeta.get(adj.id);
    const nativePhotoIds = (adj.photos ?? []).map((ph) => `doc-${ph.id}`);
    const linkedPhotoIds = extraDocIdsByAdj.get(adj.id) ?? [];
    const mergedPhotoIds = Array.from(new Set([...nativePhotoIds, ...linkedPhotoIds]));
    const isApproved = Boolean(lock?.locked || adj.visitSigned);
    const performingDoc = meta?.performingDoctor || adj.recordedBy;
    return {
      id: `adj-${adj.id}`,
      visitNumber: orthoCase.adjustments.length - idx,
      date: adj.doneOn,
      clinician: performingDoc,
      performingDoctor: performingDoc,
      visitId: meta?.visitId ?? adj.visitId ?? null,
      isDraft: Boolean(meta?.isDraft),
      clientRequestKey: meta?.clientRequestKey ?? undefined,
      visitType: "routine",
      orthoPhase: (adj.phase as TreatmentSession["orthoPhase"]) ?? "aligning",
      archwireUpper: adj.upperWire ?? "",
      archwireLower: adj.lowerWire ?? "",
      alignerStage: "",
      elasticClass: (adj.elastics as TreatmentSession["elasticClass"]) ?? "none",
      elasticsInstructed: adj.elasticNote ?? "",
      auxiliariesUsed: [],
      cooperationLevel: "good",
      proceduresDone: adj.done ?? "",
      progressNotes: adj.note ?? "",
      activationDetails: "",
      symptomsOrBreakages: "",
      changesFromPrevious: "",
      nextVisitPlan: `شدّة متابعة بعد ${adj.nextWeeks} أسابيع`,
      nextIntervalWeeks: adj.nextWeeks || 4,
      suggestedNextDate: "",
      photoIds: mergedPhotoIds,
      status: isApproved ? "approved" : "draft",
      approvedBy: lock?.locked ? lock.approvedBy : undefined,
      approvedAt: lock?.locked ? lock.approvedAt : undefined,
      reopenedBy: lock?.reopenedBy ?? undefined,
      reopenedAt: lock?.reopenedAt ?? undefined,
      reopenedReason: lock?.reopenReason ?? undefined,
    };
  });

  const media: MediaRecord[] = documents.map((doc): MediaRecord => {
    const linkedAdjPhoto = adjPhotoByDocId.get(doc.id);
    return {
      id: `doc-${doc.id}`,
      documentId: doc.id,
      title: linkedAdjPhoto?.caption || doc.title,
      mediaKind: mapDocToMediaKind(doc.kind, doc.mimeType),
      stage: mapPhotoStageToRecordStage(linkedAdjPhoto?.photoStage ?? doc.photoStage),
      capturePhase: linkedAdjPhoto?.capturePhase ?? "general",
      viewType: mapDocToViewType(doc.kind, linkedAdjPhoto?.photoView ?? doc.photoView),
      captureDate: doc.takenOn ?? doc.uploadedAt.slice(0, 10),
      uploadDate: doc.uploadedAt.slice(0, 10),
      source: doc.uploadedBy || "clinic_archive",
      notes: doc.note ?? "",
      originalUrl: `/api/documents/${doc.id}`,
      mimeType: doc.mimeType,
      calibration: {
        isCalibrated: false,
        pixelsPerMm: null,
        source: "uncalibrated",
        unit: "mm",
      },
      editorState: {
        rotationDeg: 0,
        tiltDeg: 0,
        brightness: 100,
        contrast: 100,
        anonymizeBar: { enabled: false, yPct: 28, hPct: 12 },
        annotations: [],
      },
      isDerivedCopy: Boolean(linkedAdjPhoto?.isDerived || doc.parentDocumentId),
      parentMediaId: linkedAdjPhoto?.parentDocumentId
        ? `doc-${linkedAdjPhoto.parentDocumentId}`
        : doc.parentDocumentId
          ? `doc-${doc.parentDocumentId}`
          : undefined,
      sessionId: linkedAdjPhoto
        ? `adj-${linkedAdjPhoto.adjustmentId}`
        : doc.adjustmentId
          ? `adj-${doc.adjustmentId}`
          : undefined,
      visitId: linkedAdjPhoto?.visitId ?? doc.visitId ?? null,
      capturedAt: linkedAdjPhoto?.takenAt,
      capturedByName: linkedAdjPhoto?.uploadedBy ?? doc.uploadedBy,
      clientUploadKey: linkedAdjPhoto?.clientUploadKey ?? undefined,
    };
  });

  const retainerLabel = orthoCase.retainer && orthoCase.retainer !== "none" ? orthoCase.retainer : "";
  const clinicZone = dbMod.CLINIC_TIME_ZONE || CLINIC_ZONE_FALLBACK;

  return {
    id: `ortho-case-${orthoCase.id}`,
    workspaceVersion: version,
    caseNumber: patient.patientNumber ? `ORT-${patient.patientNumber}-${orthoCase.id}` : `ORT-${orthoCase.id}`,
    fullName: patient.fullName,
    fullNameEn: patient.fullName,
    gender: patient.gender === "female" ? "female" : "male",
    dateOfBirth: dob,
    phone: patient.phone ?? "",
    email: "",
    nationalId: "",
    address: patient.address ?? "",
    guardianName: "",
    guardianPhone: "",
    guardianRelation: "",
    referralSource: "",
    chiefComplaintPatientWords: orthoCase.note ?? "",
    patientExpectations: "",
    stage: mapPhaseToStage(orthoCase.phase, orthoCase.status),
    assignedDoctor: orthoCase.responsibleDoctorName ?? "الطبيب المعالج",
    nextAppointmentDate: snapshot.nextAppointmentDate,
    intakeToken: `case-${orthoCase.id}`,
    consents: {
      treatmentConsent: false,
      photoClinicalConsent: false,
      photoEducationalConsent: educationalPhotoConsent,
      shareConsent: false,
      externalAiConsent: false,
    },
    questionnaire: {
      medicalHistory: snapshot.medicalHistorySummary.medicalField,
      dentalHistory:
        snapshot.toothConditions.length > 0
          ? {
              status: "recorded",
              value: `مزامن من المخطط السني للمركز (${snapshot.toothConditions.length} أسنان موثّقة)`,
            }
          : unrecordedTriState(),
      medications: snapshot.medicalHistorySummary.medicationsField,
      allergies: snapshot.medicalHistorySummary.allergiesField,
      previousOrtho: unrecordedTriState(),
      oralHabits: unrecordedTriState(),
      functionalComplaints: unrecordedTriState(),
      customFields: [],
      revisions: [],
      lastReviewedBy: snapshot.medicalHistorySummary.reviewedBy,
      lastReviewedAt: snapshot.medicalHistorySummary.reviewedAt,
    },
    clinicalExam: {
      examDate: orthoCase.startDate || clinicDateString(new Date(), clinicZone),
      examiner: orthoCase.responsibleDoctorName ?? "",
      extraoral: {
        symmetry: unexaminedField(),
        facialProportions: unexaminedField(),
        profile: unexaminedField(),
        lipCompetence: unexaminedField(),
        smileArc: unexaminedField(),
        gingivalDisplay: unexaminedField(),
        tmjFunction: unexaminedField(),
        notes: "",
      },
      intraoral: {
        dentitionStage: unexaminedField(),
        gingivalHealth: unexaminedField(),
        molarRelRight: unexaminedField(),
        molarRelLeft: unexaminedField(),
        canineRelRight: unexaminedField(),
        canineRelLeft: unexaminedField(),
        overjetMm: unexaminedField(),
        overbiteMm: unexaminedField(),
        midlineUpper: unexaminedField(),
        midlineLower: unexaminedField(),
        crowdingUpper: unexaminedField(),
        crowdingLower: unexaminedField(),
        crossbite: unexaminedField(),
        openBite: unexaminedField(),
        deepBite: unexaminedField(),
        archFormUpper: unexaminedField(),
        archFormLower: unexaminedField(),
        notes: "",
      },
      fdiChart,
    },
    media,
    analyses: [...snapshot.nativeCephAnalyses],
    problems: [],
    diagnosis: {
      objectiveFindingsSummary: "",
      clinicalInterpretation: "",
      skeletalClass: "",
      dentalClass: "",
      verticalPattern: "",
      missingDataNotes: "",
    },
    treatmentPlan: {
      estimatedDurationMonths: orthoCase.plannedMonths || 18,
      cooperationRequirements: "",
      referrals: [],
      phases: [],
      goals: [],
      alternatives: [],
      mechanotherapy: {
        applianceType: mapApplianceType(orthoCase.appliance),
        slotSize: slotKey,
        bracketPrescription: orthoCase.bracketSystem || `Slot .${slotKey}`,
        arches: orthoCase.arches,
        orthoPhase: orthoCase.phase,
        bracketSlot: `.${slotKey}`,
        wireSequence: defaultWireSequence,
        wireSequenceUpper: defaultWireSequence,
        wireSequenceLower: defaultWireSequence,
        elasticsProtocol: "",
        anchoragePlan: "",
        auxiliaries: [],
        notes: "",
      },
      versions: [],
    },
    sessions,
    retention: {
      debondDate: orthoCase.retainerOn ?? "",
      finalOutcomeVsGoals: "",
      upperRetainerType: retainerLabel,
      lowerRetainerType: retainerLabel,
      deliveryDate: orthoCase.retainerOn ?? "",
      wearProtocol: "",
      cooperation: "",
      followUpSchedule: [],
      repairsAndReplacements: [],
      postTreatmentChanges: "",
    },
    timeline: [],
    customReports: [],
    createdAt: orthoCase.startDate || clinicDateString(new Date(), clinicZone),
    updatedAt: new Date().toISOString(),
  };
}
