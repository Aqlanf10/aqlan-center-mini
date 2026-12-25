"use client";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";

import type { OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import type { SavedMiniFrontalDraft } from "@/lib/mini-ortho-frontal-draft";
import type { SavedMiniFacialDraft } from "@/lib/mini-ortho-facial-draft";
import { isScannerDraft } from "@/lib/mini-ortho-scanner";
import { describeMiniCastDraftTitle, extractUnifiedMiniCastMetrics } from "@/lib/mini-ortho-cast-results";
import type { PhotoModeId } from "@/lib/orthocore/orthoMath";
import type { MeasurementAnalysis, MediaRecord, PatientCase, TreatmentSession } from "../types/ortho";

const MINI_PROJECTED_PREFIX = "mini-proj-";
const MINI_CAST_KEY = "miniCastDrafts";
const MINI_FRONTAL_KEY = "miniFrontalDrafts";
const MINI_FACIAL_KEY = "miniFacialDrafts";

function projectMiniDraftsToAnalyses(orthoCoreCase: Record<string, unknown> | null | undefined): MeasurementAnalysis[] {
  if (!orthoCoreCase || typeof orthoCoreCase !== "object") return [];
  const out: MeasurementAnalysis[] = [];

  const rawCast = orthoCoreCase[MINI_CAST_KEY];
  const castDrafts = Array.isArray(rawCast) ? (rawCast as SavedMiniCastDraft[]) : [];
  castDrafts.forEach((d, idx) => {
    if (!d || typeof d !== "object" || !d.input || !d.computed) return;
    const metrics = extractUnifiedMiniCastMetrics(d);
    out.push({
      id: `${MINI_PROJECTED_PREFIX}cast:${d.id}`,
      version: castDrafts.length - idx,
      dentitionType: d.input.stage,
      analysisType: d.input.stage === "mixed" ? "mixed_dentition" : "cast_bolton",
      analysisSystem:
        d.input.stage === "mixed"
          ? `mixed · Moyers ${d.input.measurements.moyersConfidence}% (${d.input.measurements.sex === "male" ? "ذكر" : "أنثى"})`
          : "permanent",
      templateName: describeMiniCastDraftTitle(d, "ar"),
      normSource: d.input.stage === "mixed"
        ? "Moyers (1988) / Tanaka-Johnston (1974) / Nance (1947) / Huckaba (1964) / Hixon-Oldfather (1958) / Staley-Kerber (1980)"
        : "Bolton / Carey / Pont / Linder-Harth / Korkhaus / Ashley-Howe / Little / Peck & Peck",
      calibrationValid: true,
      calibrationSource: "قياسات القوالب بالمليمتر",
      landmarks: {},
      metrics,
      toothWidths:
        d.input.stage === "permanent"
          ? Object.fromEntries(
              Object.entries(d.input.toothWidths).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])),
            )
          : undefined,
      spaceAvailableUpper:
        d.input.stage === "permanent" && typeof d.input.spaceAvailableUpper === "number" && Number.isFinite(d.input.spaceAvailableUpper)
          ? d.input.spaceAvailableUpper
          : undefined,
      spaceAvailableLower:
        d.input.stage === "permanent" && typeof d.input.spaceAvailableLower === "number" && Number.isFinite(d.input.spaceAvailableLower)
          ? d.input.spaceAvailableLower
          : undefined,
      examiner: "",
      createdAt: d.createdAt,
    });
  });

  const rawFrontal = orthoCoreCase[MINI_FRONTAL_KEY];
  const frontalDrafts = Array.isArray(rawFrontal) ? (rawFrontal as SavedMiniFrontalDraft[]) : [];
  frontalDrafts.forEach((d, idx) => {
    if (!d || typeof d !== "object" || !Array.isArray(d.metrics)) return;
    out.push({
      id: `${MINI_PROJECTED_PREFIX}frontal:${d.id}`,
      version: frontalDrafts.length - idx,
      stage: d.stage,
      analysisType: "photo_analysis",
      analysisSystem: "frontal",
      photoViewMode: "frontal",
      templateName: "تحليل صورة الوجه الأمامية",
      normSource: d.formulaVersion,
      linkedMediaId: `doc-${d.documentId}`,
      calibrationValid: Boolean(d.calibration),
      calibrationSource: d.calibration?.reference ?? "بدون معايرة",
      landmarks: d.landmarks,
      metrics: d.metrics.map((m) => ({
        key: m.key,
        labelAr: m.labelAr,
        labelEn: m.labelAr,
        value: m.value,
        unit: m.unit === "deg" || m.unit === "%" ? m.unit : "mm",
        normRange: "",
        interpretation: "",
        formulaDesc: "",
        requiresCalibration: m.unavailable === "calibration",
      })),
      examiner: "",
      createdAt: d.createdAt,
    });
  });

  const rawFacial = orthoCoreCase[MINI_FACIAL_KEY];
  const facialDrafts = Array.isArray(rawFacial) ? (rawFacial as SavedMiniFacialDraft[]) : [];
  for (const d of facialDrafts) {
    if (!d || typeof d !== "object" || !Array.isArray(d.metrics)) continue;
    const modeMap: Record<string, PhotoModeId> = {
      extraoral_profile: "profile",
      extraoral_smile: "smile",
      intraoral_frontal: "intraoral_frontal",
      intraoral_right: "intraoral_right",
      intraoral_left: "intraoral_left",
      intraoral_upper: "intraoral_upper",
      intraoral_lower: "intraoral_lower",
    };
    const mode = modeMap[d.view] ?? "profile";
    out.push({
      id: `${MINI_PROJECTED_PREFIX}facial:${d.id}`,
      version: d.version,
      stage: d.stage,
      analysisType: "photo_analysis",
      analysisSystem: mode,
      photoViewMode: mode,
      templateName: `تحليل الصور (${d.view})`,
      normSource: d.formulaVersion,
      linkedMediaId: `doc-${d.documentId}`,
      calibrationValid: Boolean(d.calibration),
      calibrationSource: d.calibration?.reference ?? "بدون معايرة",
      landmarks: d.landmarks,
      metrics: d.metrics.map((m) => ({
        key: m.key,
        labelAr: m.labelAr,
        labelEn: m.labelEn,
        value: m.value,
        unit: m.unit === "deg" || m.unit === "%" ? m.unit : "mm",
        normRange: m.normRange ?? "",
        interpretation: m.interpretation ?? "",
        formulaDesc: "",
        requiresCalibration: m.unavailable === "calibration",
      })),
      examiner: "",
      createdAt: d.createdAt,
    });
  }

  return out;
}

export interface LivePatientDocument {
  id: number;
  orthoCaseId?: number | null;
  parentDocumentId?: number | null;
  appearanceRevision?: number;
  kind: string;
  title: string;
  mimeType?: string;
  sizeBytes?: number;
  takenOn: string | null;
  uploadedBy?: string;
  uploadedAt?: string;
  photoStage: string | null;
  photoView: string | null;
  adjustmentId: number | null;
  width?: number | null;
  height?: number | null;
  removedAt?: string | null;
  note?: string | null;
}

export interface LiveOrthoCaseSummary {
  id: number;
  startDate?: string;
  phase?: string;
  status?: string;
  upperWire?: string | null;
  lowerWire?: string | null;
  responsibleDoctorName?: string | null;
  adjustments?: Array<{
    id: number;
    doneOn: string;
    phase?: TreatmentSession["orthoPhase"] | null;
    upperWire: string | null;
    lowerWire: string | null;
    elastics?: string | null;
    done: string | null;
    nextWeeks: number;
    note: string | null;
    recordedBy: string;
    photos?: Array<{ id: number }>;
  }>;
}

const BROWSER_PREVIEW_MIMES = new Set([
  "image/bmp",
  "image/x-ms-bmp",
  "image/tiff",
  "image/heic",
  "image/heif",
]);

export function needsDocumentBrowserPreview(mimeType?: string | null): boolean {
  if (!mimeType) return false;
  return BROWSER_PREVIEW_MIMES.has(mimeType.toLowerCase().split(";")[0].trim());
}

function mapDocToMediaRecord(doc: LivePatientDocument): MediaRecord {
  const lower = (doc.title || "").toLowerCase();
  const mime = (doc.mimeType || "").toLowerCase();
  const mediaKind: MediaRecord["mediaKind"] =
    mime === "application/dicom" || lower.endsWith(".dcm")
      ? "dicom"
      : mime === "model/stl" || mime === "model/obj" || lower.endsWith(".stl") || lower.endsWith(".obj")
        ? "model3d"
        : mime === "application/pdf" || lower.endsWith(".pdf")
          ? "document"
          : doc.kind === "xray" || doc.kind === "ceph"
            ? "radiograph"
            : "photo";

  const hasExplicitStage =
    doc.photoStage === "start" ||
    doc.photoStage === "initial" ||
    doc.photoStage === "T0" ||
    doc.photoStage === "progress" ||
    doc.photoStage === "T1" ||
    doc.photoStage === "final" ||
    doc.photoStage === "debond" ||
    doc.photoStage === "T2" ||
    doc.photoStage === "retention" ||
    doc.photoStage === "T3";

  const stage: MediaRecord["stage"] =
    doc.photoStage === "start" || doc.photoStage === "initial" || doc.photoStage === "T0"
      ? "T0"
      : doc.photoStage === "final" || doc.photoStage === "debond" || doc.photoStage === "T2"
        ? "T2"
        : doc.photoStage === "retention" || doc.photoStage === "T3"
          ? "T3"
          : "T1";

  const viewMap: Record<string, string> = {
    frontal: "intraoral_frontal",
    right_buccal: "intraoral_right",
    left_buccal: "intraoral_left",
    upper_occlusal: "intraoral_upper",
    lower_occlusal: "intraoral_lower",
    profile: "extraoral_profile",
    smile: "extraoral_smile",
    frontal_rest: "extraoral_frontal",
    extraoral_frontal_smile: "extraoral_smile",
    extraoral_frontal_rest: "extraoral_frontal",
    extraoral_frontal: "extraoral_frontal",
    extraoral_smile: "extraoral_smile",
    extraoral_profile: "extraoral_profile",
    profile_right: "extraoral_profile",
    ceph: "lateral_ceph",
    lateral_ceph: "lateral_ceph",
    ceph_lateral: "lateral_ceph",
    opg: "panoramic_opg",
    panoramic: "panoramic_opg",
    panoramic_opg: "panoramic_opg",
  };
  // Never guess X-ray type or view from free-text titles when photoView is unset.
  const viewType = (doc.photoView && viewMap[doc.photoView]) || doc.photoView || "unclassified";
  const today = doc.takenOn || doc.uploadedAt?.slice(0, 10) || clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const needsPreview = needsDocumentBrowserPreview(mime);

  return {
    id: `doc-${doc.id}`,
    orthoCaseId: doc.orthoCaseId ?? null,
    title: doc.title || `مستند #${doc.id}`,
    mediaKind,
    stage,
    viewType,
    captureDate: today,
    uploadDate: doc.uploadedAt?.slice(0, 10) || today,
    source: doc.uploadedBy || "الطاقم",
    notes: doc.note || (doc.adjustmentId ? `مرتبط بشدّة #${doc.adjustmentId}` : ""),
    originalUrl: `/api/documents/${doc.id}`,
    previewUrl: needsPreview ? `/api/documents/${doc.id}?variant=preview` : undefined,
    mimeType: doc.mimeType || "image/png",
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
      anonymizeBar: { enabled: false, yPct: 30, hPct: 12 },
      annotations: [],
    },
    isDerivedCopy: Boolean(doc.parentDocumentId || doc.note?.includes("[نسخة مشتقة]")),
    isUnclassified: !hasExplicitStage || !doc.photoView,
    parentMediaId: doc.parentDocumentId ? `doc-${doc.parentDocumentId}` : undefined,
    appearanceRevision: doc.appearanceRevision,
    isHiddenDocument: Boolean(doc.removedAt),
  };
}

function emptyTriState(value = ""): { status: "recorded" | "unrecorded"; value: string } {
  return value.trim() ? { status: "recorded", value } : { status: "unrecorded", value: "" };
}

function emptyExamField(value = ""): { status: "finding" | "not_examined"; value: string } {
  return value.trim() ? { status: "finding", value } : { status: "not_examined", value: "" };
}

function nativeStage(status?: string): PatientCase["stage"] | undefined {
  switch (status) {
    case "active": return "active_treatment";
    case "retention": return "retention";
    case "closed":
    case "completed": return "completed";
    case "discontinued": return "discontinued";
  }
}

export function buildOrthoCorePatientCase(input: {
  patientId: number;
  patientName: string;
  patientGender?: PatientCase["gender"];
  patientCode: string;
  record: OrthoWorkspaceRecord;
  liveDocs?: LivePatientDocument[];
  liveCase?: LiveOrthoCaseSummary | null;
  canViewPhotos?: boolean;
}): PatientCase {
  const { patientId, patientName, patientCode, record, liveDocs = [], liveCase = null, canViewPhotos = true } = input;
  const now = new Date().toISOString();
  const saved = (record.orthoCoreCase && typeof record.orthoCoreCase === "object"
    ? record.orthoCoreCase
    : null) as Partial<PatientCase> | null;

  const baseCase: PatientCase = {
    id: String(patientId),
    caseNumber: patientCode,
    fullName: patientName,
    fullNameEn: patientName,
    dateOfBirth: "",
    gender: input.patientGender ?? "unknown",
    phone: "",
    email: "",
    nationalId: "",
    address: "",
    guardianName: "",
    guardianPhone: "",
    guardianRelation: "",
    referralSource: "",
    chiefComplaintPatientWords: record.questionnaire.chiefComplaint || "",
    patientExpectations: record.questionnaire.patientExpectations || "",
    stage: nativeStage(liveCase?.status) ?? "intake",
    assignedDoctor: liveCase?.responsibleDoctorName || "",
    nextAppointmentDate: "",
    consents: {
      treatmentConsent: false,
      photoClinicalConsent: false,
      photoEducationalConsent: record.questionnaire.consentForEducationDeidentified,
      shareConsent: false,
      signedAt: record.questionnaire.consentSignedOn ?? undefined,
    },
    questionnaire: {
      medicalHistory: emptyTriState(record.questionnaire.medicalAlertsSummary),
      dentalHistory: emptyTriState(""),
      medications: emptyTriState(record.questionnaire.medications),
      allergies: emptyTriState(record.questionnaire.allergies),
      previousOrtho: emptyTriState(record.questionnaire.priorOrthoDetails),
      oralHabits: emptyTriState(
        [
          record.questionnaire.habits.thumbSucking && "مص الأصابع",
          record.questionnaire.habits.mouthBreathing && "تنفس فموي",
          record.questionnaire.habits.tongueThrust && "دفع اللسان",
          record.questionnaire.habits.bruxism && "صرير الأسنان",
          record.questionnaire.habits.other,
        ]
          .filter(Boolean)
          .join("، "),
      ),
      functionalComplaints: emptyTriState(record.questionnaire.tmjSymptoms.notes),
      customFields: [],
      revisions: [],
    },
    clinicalExam: {
      examDate: "",
      examiner: "",
      extraoral: {
        symmetry: emptyExamField(record.clinicalExam.extraoral.facialSymmetry),
        facialProportions: emptyExamField(record.clinicalExam.extraoral.facialForm),
        profile: emptyExamField(record.clinicalExam.extraoral.profileType),
        lipCompetence: emptyExamField(record.clinicalExam.extraoral.lipCompetence),
        smileArc: emptyExamField(record.clinicalExam.extraoral.smileArc),
        gingivalDisplay: emptyExamField(
          record.clinicalExam.extraoral.gingivalDisplayMm != null
            ? `${record.clinicalExam.extraoral.gingivalDisplayMm} mm`
            : "",
        ),
        tmjFunction: emptyExamField(record.questionnaire.tmjSymptoms.notes),
        notes: record.clinicalExam.extraoral.notes || "",
      },
      intraoral: {
        // The normalized store uses permanent as a schema default on every new workspace.
        // An explicitly documented advanced exam is restored from its saved section below.
        dentitionStage: emptyExamField(record.clinicalExam.dentitionStage === "permanent" ? "" : record.clinicalExam.dentitionStage),
        gingivalHealth: emptyExamField(record.clinicalExam.intraoral.gingivalHealth),
        molarRelRight: emptyExamField(record.clinicalExam.intraoral.molarRight),
        molarRelLeft: emptyExamField(record.clinicalExam.intraoral.molarLeft),
        canineRelRight: emptyExamField(record.clinicalExam.intraoral.canineRight),
        canineRelLeft: emptyExamField(record.clinicalExam.intraoral.canineLeft),
        overjetMm: emptyExamField(
          record.clinicalExam.intraoral.overjetMm != null ? String(record.clinicalExam.intraoral.overjetMm) : "",
        ),
        overbiteMm: emptyExamField(
          record.clinicalExam.intraoral.overbiteMm != null ? String(record.clinicalExam.intraoral.overbiteMm) : "",
        ),
        midlineUpper: emptyExamField(
          record.clinicalExam.intraoral.upperMidlineShiftMm != null
            ? `${record.clinicalExam.intraoral.upperMidlineShiftMm} mm`
            : "",
        ),
        midlineLower: emptyExamField(
          record.clinicalExam.intraoral.lowerMidlineShiftMm != null
            ? `${record.clinicalExam.intraoral.lowerMidlineShiftMm} mm`
            : "",
        ),
        crowdingUpper: emptyExamField(""),
        crowdingLower: emptyExamField(""),
        crossbite: emptyExamField(
          record.clinicalExam.intraoral.crossbitePosterior !== "none"
            ? record.clinicalExam.intraoral.crossbitePosterior
            : "",
        ),
        openBite: emptyExamField(
          record.clinicalExam.intraoral.openBiteAnteriorMm != null
            ? `${record.clinicalExam.intraoral.openBiteAnteriorMm} mm`
            : "",
        ),
        deepBite: emptyExamField(""),
        archFormUpper: emptyExamField(record.clinicalExam.intraoral.archFormUpper),
        archFormLower: emptyExamField(record.clinicalExam.intraoral.archFormLower),
        notes: record.clinicalExam.intraoral.notes || "",
      },
      fdiChart: Object.fromEntries(
        Object.entries(record.clinicalExam.teeth).map(([fdi, t]) => [
          fdi,
          {
            fdi,
            status:
              t.status === "extracted"
                ? "missing"
                : t.status === "deciduous_retained"
                  ? "present"
                  : (t.status as "present" | "missing" | "unerupted" | "impacted"),
            note: t.widthMm != null ? `${t.widthMm}mm${t.note ? ` · ${t.note}` : ""}` : t.note || "",
          },
        ]),
      ),
    },
    media: [],
    analyses: [],
    problems: record.problems.map((p) => ({
      id: p.id,
      category: p.category === "space" || p.category === "periodontal" ? "dental" : p.category,
      title: p.titleAr,
      description: p.detailsAr,
      evidenceLinks: [],
      priority: p.severity === "severe" ? "high" : p.severity === "moderate" ? "medium" : "low",
      status: "active",
    })),
    dismissedAutoProblemIds: [],
    diagnosis: {
      objectiveFindingsSummary: record.diagnosisSummary.softTissueSummary || "",
      clinicalInterpretation: record.diagnosisSummary.finalDiagnosisAr || "",
      skeletalClass: record.diagnosisSummary.skeletalClass || "",
      dentalClass: record.diagnosisSummary.dentalClass || "",
      verticalPattern: record.diagnosisSummary.verticalPattern || "",
      missingDataNotes: "",
      approvedBy: record.diagnosisSummary.approvedBy ?? undefined,
      approvedAt: record.diagnosisSummary.approvedAt ?? undefined,
    },
    treatmentPlan: {
      estimatedDurationMonths: record.treatmentPlan.estimatedDurationMonths,
      cooperationRequirements: record.treatmentPlan.risksDiscussed || "",
      referrals: [],
      phases: record.treatmentPlan.phaseBreakdown.map((ph, idx) => ({
        id: `ph-${idx}`,
        name: ph.phase,
        durationMonths: ph.estimatedMonths,
        objectives: `${ph.objective}${ph.wiresOrAppliance ? ` (${ph.wiresOrAppliance})` : ""}`,
      })),
      goals: record.treatmentPlan.primaryGoals.map((g, idx) => ({
        id: `g-${idx}`,
        problemId: "",
        title: g,
        targetMetric: "",
        plannedProcedure: "",
        executionStage: "",
        outcomeStatus: "in_progress",
      })),
      alternatives: [],
      mechanotherapy: {
        bracketSlot: record.treatmentPlan.bracketSystem || "",
        wireSequence: [],
        elasticsProtocol: "",
        anchoragePlan: record.treatmentPlan.anchoragePlan || "",
        auxiliaries: [],
        notes: record.treatmentPlan.mechanicsSummary || "",
      },
      versions: [],
      approvedBy: record.treatmentPlan.approvedBy ?? undefined,
      approvedAt: record.treatmentPlan.approvedAt ?? undefined,
    },
    sessions: [],
    retention: {
      debondDate: record.retention.debondDate || "",
      finalOutcomeVsGoals: "",
      upperRetainerType: record.retention.upperRetainerType || "",
      lowerRetainerType: record.retention.lowerRetainerType || "",
      deliveryDate: "",
      wearProtocol: record.retention.wearProtocol || "",
      cooperation: "",
      followUpSchedule: record.retention.followups.map((f) => ({
        id: f.id,
        intervalLabel: f.intervalLabel,
        dueDate: f.date,
        completedDate: f.date,
        status: "completed",
        notes: f.notes,
      })),
      repairsAndReplacements: [],
      postTreatmentChanges: "",
    },
    timeline: [],
    customReports: [],
    createdAt: record.updatedAt || now,
    updatedAt: record.updatedAt || now,
  };

  // Merge persisted OrthoCore snapshot cleanly over base defaults
  const merged: PatientCase = saved
    ? {
        ...baseCase,
        ...saved,
        stage: nativeStage(liveCase?.status) ?? saved.stage ?? baseCase.stage,
        id: String(patientId),
        caseNumber: patientCode || baseCase.caseNumber,
        fullName: patientName,
        assignedDoctor: liveCase?.responsibleDoctorName || saved.assignedDoctor || baseCase.assignedDoctor,
        questionnaire: saved.questionnaire ?? baseCase.questionnaire,
        // Clinical save commands may capture only one section of the exam.
        // Keep display defaults for omitted fields without treating them as recorded.
        clinicalExam: {
          ...baseCase.clinicalExam, ...saved.clinicalExam,
          extraoral: { ...baseCase.clinicalExam.extraoral, ...saved.clinicalExam?.extraoral },
          intraoral: { ...baseCase.clinicalExam.intraoral, ...saved.clinicalExam?.intraoral },
          fdiChart: saved.clinicalExam?.fdiChart ?? baseCase.clinicalExam.fdiChart,
        },
        diagnosis: saved.diagnosis ?? baseCase.diagnosis,
        treatmentPlan: saved.treatmentPlan ?? baseCase.treatmentPlan,
        retention: saved.retention ?? baseCase.retention,
        consents: saved.consents ?? baseCase.consents,
        analyses: [
          ...(Array.isArray(saved.analyses)
            ? saved.analyses
                .filter((a) => !a.id.startsWith(MINI_PROJECTED_PREFIX))
                .map((a) => {
                  if (a.analysisType === "model3d_mesh" && isScannerDraft(a)) {
                    return {
                      ...a,
                      scannerMetrics: a.scannerValues.map((v) => ({
                        key: `${v.kind}:${v.fdi ?? v.label}`,
                        labelAr: v.label,
                        labelEn: v.label,
                        value: v.valueMm,
                        unit: "mm",
                      })),
                    };
                  }
                  return a;
                })
            : baseCase.analyses),
          ...projectMiniDraftsToAnalyses(record.orthoCoreCase),
        ],
        problems: Array.isArray(saved.problems) ? saved.problems : baseCase.problems,
        timeline: Array.isArray(saved.timeline) ? saved.timeline : [],
        customReports: Array.isArray(saved.customReports) ? saved.customReports : [],
      }
    : baseCase;

  // Sync live PostgreSQL tightening sessions into merged.sessions (for Reports/Header/Timeline!)
  if (liveCase?.adjustments && liveCase.adjustments.length > 0) {
    const syncedSessions: TreatmentSession[] = liveCase.adjustments.map((a, idx) => ({
      id: `adj-${a.id}`,
      visitNumber: liveCase.adjustments!.length - idx,
      date: a.doneOn,
      clinician: a.recordedBy,
      orthoPhase: a.phase ?? undefined,
      progressNotes: a.note || "",
      proceduresDone: a.done || "",
      archwireUpper: a.upperWire || "",
      archwireLower: a.lowerWire || "",
      alignerStage: "",
      activationDetails: "",
      elasticsInstructed: a.elastics || "",
      symptomsOrBreakages: "",
      changesFromPrevious: "",
      nextVisitPlan: "",
      nextIntervalWeeks: a.nextWeeks,
      suggestedNextDate: "",
      photoIds: (a.photos ?? []).map((p) => `doc-${p.id}`),
    }));
    merged.sessions = syncedSessions;
  }

  // Sync live authenticated PostgreSQL patient documents strictly for the active ortho case (never mix previous cases or unassigned docs!)
  if (!canViewPhotos || !liveCase?.id) {
    merged.media = [];
  } else {
    const existingMedia = Array.isArray(merged.media) ? merged.media : [];
    const prevByUrl = new Map<string, MediaRecord>();
    for (const m of existingMedia) {
      if (m.originalUrl && m.originalUrl.startsWith("/api/documents/")) {
        prevByUrl.set(m.originalUrl, m);
      }
    }
    const currentCaseDocs = liveDocs.filter((doc) => doc.orthoCaseId === liveCase.id);
    const caseMedia: MediaRecord[] = [];
    const seenUrls = new Set<string>();
    for (const doc of currentCaseDocs) {
      const mapped = mapDocToMediaRecord(doc);
      if (seenUrls.has(mapped.originalUrl)) continue;
      seenUrls.add(mapped.originalUrl);
      const prev = prevByUrl.get(mapped.originalUrl);
      if (!prev) {
        caseMedia.push(mapped);
      } else {
        caseMedia.push({
          ...mapped,
          ...prev,
          previewUrl: mapped.previewUrl,
          appearanceRevision: mapped.appearanceRevision,
          isHiddenDocument: mapped.isHiddenDocument,
          editorState: {
            ...mapped.editorState,
            ...prev.editorState,
            anonymizeBar: { ...mapped.editorState.anonymizeBar, ...prev.editorState?.anonymizeBar },
            annotations: Array.isArray(prev.editorState?.annotations) ? prev.editorState.annotations : [],
          },
          orthoCaseId: liveCase.id,
          stage: doc.photoStage ? mapped.stage : prev.stage,
          viewType: doc.photoView ? mapped.viewType : prev.viewType,
          captureDate: doc.takenOn || prev.captureDate,
        });
      }
    }
    merged.media = caseMedia;
  }

  return merged;
}

export interface PreviousCaseMediaGroup {
  orthoCaseId: number;
  status?: string;
  startDate?: string;
  media: MediaRecord[];
}

export function buildPreviousCasesMedia(input: {
  liveDocs?: LivePatientDocument[];
  liveCases?: LiveOrthoCaseSummary[];
  activeCaseId?: number | null;
  canViewPhotos?: boolean;
}): PreviousCaseMediaGroup[] {
  const { liveDocs = [], liveCases = [], activeCaseId = null, canViewPhotos = false } = input;
  if (!canViewPhotos) return [];
  const otherCases = liveCases.filter((c) => c.id !== activeCaseId);
  const groups: PreviousCaseMediaGroup[] = [];
  for (const c of otherCases) {
    const docs = liveDocs.filter((d) => d.orthoCaseId === c.id);
    if (docs.length > 0) {
      groups.push({
        orthoCaseId: c.id,
        status: c.status,
        startDate: c.startDate,
        media: docs.map(mapDocToMediaRecord),
      });
    }
  }
  return groups;
}

/**
 * مرفقات المريض العامة غير المرتبطة بحالة تقويم بعد (orthoCaseId === null)،
 * مقتصرة حصريًا على الصور والأشعة (photo / xray) ذات نوع MIME صوري (image/*) —
 * مع استبعاد الإقرارات والتقارير والملفات النصية/PDF وغيرها دون خلط صور الحالات التقويمية السابقة.
 */
export function buildUnlinkedPatientMedia(input: {
  liveDocs?: LivePatientDocument[];
  canViewPhotos?: boolean;
}): LivePatientDocument[] {
  const { liveDocs = [], canViewPhotos = false } = input;
  if (!canViewPhotos) return [];
  return liveDocs.filter(
    (doc) =>
      !doc.removedAt &&
      !doc.parentDocumentId &&
      doc.orthoCaseId === null &&
      (doc.kind === "photo" || doc.kind === "xray") &&
      (doc.mimeType || "").toLowerCase().startsWith("image/"),
  );
}

export function applyOrthoCoreCaseToWorkspace(
  baseRecord: OrthoWorkspaceRecord,
  nextCase: PatientCase,
  displayedCase: PatientCase,
): OrthoWorkspaceRecord {
  // Live data and empty form fields are projected for display. Only clinician edits
  // belong in the stored case, including when optional documents have yet to load.
  const snapshot = { ...baseRecord.orthoCoreCase };
  for (const key of Object.keys(nextCase) as (keyof PatientCase)[]) {
    if (nextCase[key] !== displayedCase[key]) {
      snapshot[key] =
        key === "analyses"
          ? nextCase.analyses.filter((a) => !a.id.startsWith(MINI_PROJECTED_PREFIX))
          : nextCase[key];
    }
  }

  const approvedAnalyses = nextCase.analyses
    .filter((a) => Boolean(a.approvedAt))
    .map((a) => ({
      id: a.id,
      type: (a.analysisType === "cephalometric"
        ? "ceph"
        : a.analysisType === "cast_bolton"
          ? "bolton"
          : a.analysisType === "mixed_dentition"
            ? "moyers"
            : "facial_photo") as OrthoWorkspaceRecord["approvedAnalyses"][number]["type"],
      titleAr: a.templateName || a.analysisType,
      summaryAr: a.metrics.slice(0, 4).map((m) => `${m.labelAr}: ${m.value ?? "—"} ${m.unit}`).join(" · "),
      values: Object.fromEntries(a.metrics.map((m) => [m.key, m.value])),
      approvedBy: a.approvedBy || "الطبيب",
      approvedAt: a.approvedAt || new Date().toISOString(),
      referenceCitation: a.normSource || "Contemporary Orthodontics 7th Ed",
    }));

  return {
    ...baseRecord,
    questionnaire: {
      ...baseRecord.questionnaire,
      ...(nextCase.chiefComplaintPatientWords !== displayedCase.chiefComplaintPatientWords && {
        chiefComplaint: nextCase.chiefComplaintPatientWords,
      }),
      ...(nextCase.patientExpectations !== displayedCase.patientExpectations && {
        patientExpectations: nextCase.patientExpectations,
      }),
      ...(nextCase.questionnaire !== displayedCase.questionnaire && {
        medicalAlertsSummary: nextCase.questionnaire.medicalHistory.value,
        allergies: nextCase.questionnaire.allergies.value,
        medications: nextCase.questionnaire.medications.value,
      }),
      ...(nextCase.consents !== displayedCase.consents && {
        consentForEducationDeidentified: nextCase.consents.photoEducationalConsent,
        consentSignedOn: nextCase.consents.signedAt ?? null,
      }),
    },
    clinicalExam: nextCase.clinicalExam === displayedCase.clinicalExam ? baseRecord.clinicalExam : {
      ...baseRecord.clinicalExam,
      extraoral: {
        ...baseRecord.clinicalExam.extraoral,
        notes: nextCase.clinicalExam?.extraoral?.notes || baseRecord.clinicalExam.extraoral.notes,
      },
      intraoral: {
        ...baseRecord.clinicalExam.intraoral,
        notes: nextCase.clinicalExam?.intraoral?.notes || baseRecord.clinicalExam.intraoral.notes,
      },
    },
    retention: nextCase.retention === displayedCase.retention ? baseRecord.retention : {
      ...baseRecord.retention,
      debondDate: nextCase.retention?.debondDate || baseRecord.retention.debondDate,
      wearProtocol: nextCase.retention?.wearProtocol || baseRecord.retention.wearProtocol,
    },
    approvedAnalyses: nextCase.analyses !== displayedCase.analyses && approvedAnalyses.length > 0 ? approvedAnalyses : baseRecord.approvedAnalyses,
    diagnosisSummary: nextCase.diagnosis === displayedCase.diagnosis ? baseRecord.diagnosisSummary : {
      ...baseRecord.diagnosisSummary,
      skeletalClass: nextCase.diagnosis.skeletalClass || baseRecord.diagnosisSummary.skeletalClass,
      dentalClass: nextCase.diagnosis.dentalClass || baseRecord.diagnosisSummary.dentalClass,
      verticalPattern: nextCase.diagnosis.verticalPattern || baseRecord.diagnosisSummary.verticalPattern,
      finalDiagnosisAr: nextCase.diagnosis.clinicalInterpretation || baseRecord.diagnosisSummary.finalDiagnosisAr,
      approvedBy: nextCase.diagnosis.approvedBy ?? baseRecord.diagnosisSummary.approvedBy,
      approvedAt: nextCase.diagnosis.approvedAt ?? baseRecord.diagnosisSummary.approvedAt,
    },
    treatmentPlan: nextCase.treatmentPlan === displayedCase.treatmentPlan ? baseRecord.treatmentPlan : {
      ...baseRecord.treatmentPlan,
      primaryGoals:
        nextCase.treatmentPlan.goals.length > 0
          ? nextCase.treatmentPlan.goals.map((g) => g.title).filter(Boolean)
          : baseRecord.treatmentPlan.primaryGoals,
      mechanicsSummary: nextCase.treatmentPlan.mechanotherapy.notes || baseRecord.treatmentPlan.mechanicsSummary,
      estimatedDurationMonths:
        nextCase.treatmentPlan.estimatedDurationMonths ?? baseRecord.treatmentPlan.estimatedDurationMonths,
      approvedBy: nextCase.treatmentPlan.approvedBy ?? baseRecord.treatmentPlan.approvedBy,
      approvedAt: nextCase.treatmentPlan.approvedAt ?? baseRecord.treatmentPlan.approvedAt,
    },
    orthoCoreCase: snapshot,
  };
}
