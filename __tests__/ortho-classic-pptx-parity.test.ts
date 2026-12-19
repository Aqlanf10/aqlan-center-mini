import { describe, expect, it } from "vitest";
import { buildCasePresentationPptx, DEFAULT_SLIDES } from "@/lib/orthocore/pptxExport";
import { scrubCaseForAnonymizedExport } from "@/lib/orthocore/anonymizeExport";
import type { ClinicSettings, PatientCase } from "@/lib/orthocore/types";
import { buildOrthoCorePatientCase } from "@/components/ortho/orthocore/utils/caseAdapter";
import type { OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";

const SYNTHETIC_SETTINGS: ClinicSettings = {
  clinicNameAr: "مركز عقلان للتقويم — اختبار",
  clinicNameEn: "Aqlan Ortho Center — Synthetic Test",
  allowExternalAi: false,
  requiredViewsT0: [],
  sessionTemplates: [],
};

function syntheticPatient(overrides: Partial<PatientCase> = {}): PatientCase {
  return {
    id: "9001",
    caseNumber: "SYN-2026-9001",
    fullName: "مريض اصطناعي كامل الاسم",
    fullNameEn: "Synthetic Full Patient Name",
    dateOfBirth: "2008-05-10",
    gender: "female",
    phone: "777000111",
    email: "synthetic@example.invalid",
    nationalId: "ID-99887766",
    address: "Synthetic Street 10",
    guardianName: "ولي أمر اصطناعي",
    guardianPhone: "777000222",
    guardianRelation: "Parent",
    referralSource: "Self",
    chiefComplaintPatientWords: "تزاحم الأسنان الأمامية",
    patientExpectations: "تحسين ترتيب الأسنان والابتسامة",
    stage: "active_treatment",
    assignedDoctor: "د. اختبار",
    nextAppointmentDate: "2027-01-15",
    intakeToken: "tok-secret-999",
    internalStaffNotes: "ملاحظة داخلية خاصة لا تظهر عند الاستبعاد",
    consents: {
      treatmentConsent: true,
      photoClinicalConsent: true,
      photoEducationalConsent: true,
      shareConsent: false,
      externalAiConsent: false,
      signedAt: "2026-10-01T10:00:00Z",
    },
    questionnaire: {
      medicalHistory: { status: "none", value: "" },
      dentalHistory: { status: "recorded", value: "تنظيف دوري" },
      medications: { status: "none", value: "" },
      allergies: { status: "none", value: "" },
      previousOrtho: { status: "none", value: "" },
      oralHabits: { status: "none", value: "" },
      functionalComplaints: { status: "none", value: "" },
      customFields: [],
      revisions: [],
    },
    clinicalExam: {
      examDate: "2026-10-01",
      examiner: "د. اختبار",
      extraoral: {
        symmetry: { status: "normal", value: "متناظر" },
        facialProportions: { status: "normal", value: "متوازن" },
        profile: { status: "finding", value: "Convex" },
        lipCompetence: { status: "normal", value: "Competent" },
        smileArc: { status: "finding", value: "Flat" },
        gingivalDisplay: { status: "normal", value: "1 mm" },
        tmjFunction: { status: "normal", value: "بدون أصوات" },
        notes: "",
      },
      intraoral: {
        dentitionStage: { status: "finding", value: "Permanent" },
        gingivalHealth: { status: "normal", value: "Healthy" },
        molarRelRight: { status: "finding", value: "Class II" },
        molarRelLeft: { status: "finding", value: "Class I" },
        canineRelRight: { status: "finding", value: "Class II" },
        canineRelLeft: { status: "finding", value: "Class I" },
        overjetMm: { status: "finding", value: "5" },
        overbiteMm: { status: "finding", value: "4" },
        midlineUpper: { status: "normal", value: "Coincident" },
        midlineLower: { status: "finding", value: "2 mm left" },
        crowdingUpper: { status: "finding", value: "4 mm" },
        crowdingLower: { status: "finding", value: "5 mm" },
        crossbite: { status: "normal", value: "None" },
        openBite: { status: "normal", value: "None" },
        deepBite: { status: "finding", value: "Moderate" },
        archFormUpper: { status: "finding", value: "Ovoid" },
        archFormLower: { status: "finding", value: "Ovoid" },
        notes: "",
      },
      fdiChart: {
        "14": { fdi: "14", status: "extract_planned", note: "خلع علاجي مقترح" },
        "24": { fdi: "24", status: "extract_planned", note: "خلع علاجي مقترح" },
        "16": { fdi: "16", status: "bracketed", note: "" },
      },
    },
    media: [],
    analyses: [
      {
        id: "ceph-1",
        version: 1,
        stage: "T0",
        analysisType: "cephalometric",
        analysisSystem: "Steiner",
        templateName: "تحليل سيفالو T0",
        normSource: "Steiner",
        calibrationValid: true,
        calibrationSource: "Ruler",
        landmarks: {},
        metrics: [
          { key: "SNA", labelAr: "SNA", labelEn: "SNA", value: 82, unit: "deg", normRange: "82° ± 2°", interpretation: "طبيعي", formulaDesc: "", requiresCalibration: false },
          { key: "SNB", labelAr: "SNB", labelEn: "SNB", value: 77, unit: "deg", normRange: "80° ± 2°", interpretation: "تراجع فكي سفلي", formulaDesc: "", requiresCalibration: false },
          { key: "ANB", labelAr: "ANB", labelEn: "ANB", value: 5, unit: "deg", normRange: "2° ± 2°", interpretation: "صنف ثاني هيكلي", formulaDesc: "", requiresCalibration: false },
        ],
        examiner: "د. اختبار",
        createdAt: "2026-10-01T10:00:00Z",
      },
      {
        id: "cast-1",
        version: 1,
        dentitionType: "permanent",
        analysisType: "cast_bolton",
        analysisSystem: "permanent",
        templateName: "تحليل بولتون والمسافة",
        normSource: "Bolton",
        calibrationValid: true,
        calibrationSource: "Caliper",
        landmarks: {},
        toothWidths: {
          "13": 7.8, "12": 6.5, "11": 8.6, "21": 8.6, "22": 6.5, "23": 7.8,
          "43": 6.8, "42": 6.0, "41": 5.5, "31": 5.5, "32": 6.0, "33": 6.8,
          "16": 10.5, "15": 6.8, "14": 7.0, "24": 7.0, "25": 6.8, "26": 10.5,
          "46": 11.2, "45": 7.2, "44": 7.0, "34": 7.0, "35": 7.2, "36": 11.2,
        },
        spaceAvailableUpper: 68,
        spaceAvailableLower: 62,
        metrics: [],
        examiner: "د. اختبار",
        createdAt: "2026-10-01T10:00:00Z",
      },
      {
        id: "mesh-1",
        version: 1,
        analysisType: "model3d_mesh",
        analysisSystem: "scanner",
        templateName: "STL Arch Measurements",
        normSource: "STL",
        calibrationValid: true,
        calibrationSource: "Known 10mm",
        landmarks: {},
        metrics: [],
        scannerMetrics: [{ key: "ic_u", labelAr: "عرض ما بين الأنياب العلوي", labelEn: "Upper Intercanine Width", value: 34.2, unit: "mm" }],
        examiner: "د. اختبار",
        createdAt: "2026-10-01T10:00:00Z",
      },
    ],
    problems: [
      { id: "p-1", category: "skeletal", title: "صنف ثاني هيكلي", description: "ANB = 5°", evidenceLinks: [], priority: "high", status: "active" },
    ],
    dismissedAutoProblemIds: [],
    diagnosis: {
      objectiveFindingsSummary: "تراجع فكي سفلي وتزاحم متوسط",
      clinicalInterpretation: "Class II Skeletal Division 1",
      skeletalClass: "Class II",
      dentalClass: "Class II Div 1",
      verticalPattern: "Normodivergent",
      missingDataNotes: "",
    },
    treatmentPlan: {
      estimatedDurationMonths: 20,
      cooperationRequirements: "التزام بالمطاطات",
      referrals: [],
      phases: [{ id: "ph-1", name: "الترصيف والتسوية", durationMonths: 6, objectives: "حل التزاحم" }],
      goals: [{ id: "g-1", problemId: "p-1", title: "تصحيح Overjet", targetMetric: "2 mm", plannedProcedure: "Class II elastics", executionStage: "Working", outcomeStatus: "in_progress" }],
      alternatives: [],
      mechanotherapy: {
        applianceType: "fixed_mbt",
        bracketSlot: "0.022 MBT",
        wireSequence: ["0.014 NiTi", "0.018 NiTi", "0.019x0.025 SS"],
        elasticsProtocol: "Class II 3/16 4.5oz",
        anchoragePlan: "Moderate",
        auxiliaries: ["TPA"],
        notes: "سلسلة أسلاك قياسية",
      },
      versions: [],
    },
    sessions: [
      {
        id: "adj-1",
        visitNumber: 1,
        date: "2026-10-15",
        clinician: "د. اختبار",
        visitType: "bonding",
        orthoPhase: "aligning",
        cooperationLevel: "good",
        status: "approved",
        progressNotes: "تثبيت الحاصرات العلوية والسفلية",
        proceduresDone: "Bonding U/L",
        archwireUpper: "0.014 NiTi",
        archwireLower: "0.014 NiTi",
        alignerStage: "",
        activationDetails: "",
        elasticsInstructed: "",
        symptomsOrBreakages: "",
        changesFromPrevious: "",
        nextVisitPlan: "متابعة الترصيف",
        nextIntervalWeeks: 4,
        suggestedNextDate: "2026-11-12",
        photoIds: [],
      },
    ],
    retention: {
      debondDate: "",
      finalOutcomeVsGoals: "",
      upperRetainerType: "Essix",
      lowerRetainerType: "Fixed 3-3",
      deliveryDate: "",
      wearProtocol: "Full-time 6 months",
      cooperation: "",
      followUpSchedule: [],
      repairsAndReplacements: [],
      postTreatmentChanges: "",
    },
    timeline: [],
    customReports: [],
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-15T10:00:00Z",
    ...overrides,
  };
}

describe("Classic Conference PowerPoint parity in Mini", () => {
  it("exports all 16 Classic academic slide sections into a valid PPTX buffer with drafts included", async () => {
    const patient = syntheticPatient();
    const { pptx, filename, finality } = await buildCasePresentationPptx({
      patient,
      settings: SYNTHETIC_SETTINGS,
      lang: "ar",
      slides: DEFAULT_SLIDES,
      selectedMediaIds: [],
      anonymize: false,
      excludeInternalNotes: true,
      approvedOnly: false,
    });
    expect(DEFAULT_SLIDES).toHaveLength(16);
    expect(filename).toMatch(/\.pptx$/);
    expect(finality.isOfficialFinal).toBe(false);

    const buffer = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
    expect(buffer.byteLength).toBeGreaterThan(30_000);
    // ZIP/OOXML magic header PK\x03\x04
    expect(buffer[0]).toBe(0x50);
    expect(buffer[1]).toBe(0x4b);
    expect(buffer[2]).toBe(0x03);
    expect(buffer[3]).toBe(0x04);
  });

  it("scrubs PII completely for anonymized Classic exports", async () => {
    const patient = syntheticPatient();
    const { scrubbedPatient, anonymizedCaseCode } = scrubCaseForAnonymizedExport(patient);
    expect(anonymizedCaseCode).toMatch(/^EDU-\d{4}$/);
    expect(scrubbedPatient.fullName).not.toContain(patient.fullName);
    expect(scrubbedPatient.phone).toBe("");
    expect(scrubbedPatient.nationalId).toBe("");
    expect(scrubbedPatient.internalStaffNotes).toBe("");
    expect(scrubbedPatient.intakeToken).toBe("");

    const { filename } = await buildCasePresentationPptx({
      patient,
      settings: SYNTHETIC_SETTINGS,
      lang: "en",
      slides: DEFAULT_SLIDES,
      selectedMediaIds: [],
      anonymize: true,
      excludeInternalNotes: true,
      approvedOnly: false,
    });
    expect(filename).toContain("anonymized");
    expect(filename).not.toContain(patient.caseNumber);
  });

  it("projects Mini ceph, panoramic, cast space available, and 3D scanner measurements into Classic PatientCase", () => {
    const emptyRecord = {
      patientId: 9001,
      orthoCaseId: 12,
      revision: 3,
      updatedAt: "2026-10-01T10:00:00Z",
      questionnaire: {
        chiefComplaint: "",
        patientExpectations: "",
        medicalAlertsSummary: "",
        allergies: "",
        medications: "",
        priorOrthoDetails: "",
        habits: { thumbSucking: false, mouthBreathing: false, tongueThrust: false, bruxism: false, other: "" },
        tmjSymptoms: { clicking: false, pain: false, deviation: false, limitedOpening: false, notes: "" },
        consentForEducationDeidentified: false,
        consentSignedOn: null,
      },
      clinicalExam: {
        dentitionStage: "permanent",
        extraoral: { facialSymmetry: "", facialForm: "", profileType: "", lipCompetence: "", smileArc: "", gingivalDisplayMm: null, notes: "" },
        intraoral: { gingivalHealth: "", molarRight: "", molarLeft: "", canineRight: "", canineLeft: "", overjetMm: null, overbiteMm: null, upperMidlineShiftMm: null, lowerMidlineShiftMm: null, crossbitePosterior: "none", openBiteAnteriorMm: null, archFormUpper: "", archFormLower: "", notes: "" },
        teeth: {},
      },
      problems: [],
      diagnosisSummary: { softTissueSummary: "", finalDiagnosisAr: "", skeletalClass: "", dentalClass: "", verticalPattern: "", approvedBy: null, approvedAt: null },
      treatmentPlan: { estimatedDurationMonths: null, risksDiscussed: "", phaseBreakdown: [], primaryGoals: [], bracketSystem: "", anchoragePlan: "", mechanicsSummary: "", approvedBy: null, approvedAt: null },
      retention: { debondDate: "", upperRetainerType: "", lowerRetainerType: "", wearProtocol: "", followups: [] },
      orthoCoreCase: {
        analyses: [
          {
            id: "scan-1",
            version: 1,
            stage: "T0",
            linkedMediaId: "doc-12",
            analysisType: "model3d_mesh",
            scannerSchema: 1,
            examiner: "د. اختبار",
            createdAt: "2026-10-01T10:00:00Z",
            approvalStatus: "draft",
            calibrationValid: true,
            scannerValues: [{ kind: "intermolar", label: "Upper Molar Width", source: "mesh", valueMm: 46.5, calibration: { knownMm: 10, rawLength: 10, mmPerUnit: 1 } }],
          },
        ],
        miniCastDrafts: [
          {
            id: "mc-1",
            createdAt: "2026-10-01T10:00:00Z",
            status: "draft",
            input: {
              stage: "permanent",
              toothWidths: { "11": 8.5, "21": 8.5 },
              spaceAvailableUpper: 69,
              spaceAvailableLower: 61,
              measurements: {},
            },
            computed: { ok: true, results: [] },
          },
        ],
      },
    } as unknown as OrthoWorkspaceRecord;

    const mapped = buildOrthoCorePatientCase({
      patientId: 9001,
      patientName: "مريض اختبار",
      patientCode: "P-9001",
      record: emptyRecord,
      liveCase: { id: 12, status: "active", responsibleDoctorName: "د. اختبار" },
      liveDocs: [
        { id: 10, orthoCaseId: 12, kind: "xray", title: "Lateral Ceph T0", photoStage: "T0", photoView: "ceph", takenOn: "2026-10-01", adjustmentId: null },
        { id: 11, orthoCaseId: 12, kind: "xray", title: "OPG Panorama", photoStage: "T0", photoView: "opg", takenOn: "2026-10-01", adjustmentId: null },
      ],
    });

    expect(mapped.media.find((m) => m.id === "doc-10")?.viewType).toBe("lateral_ceph");
    expect(mapped.media.find((m) => m.id === "doc-11")?.viewType).toBe("panoramic_opg");
    const cast = mapped.analyses.find((a) => a.analysisType === "cast_bolton");
    expect(cast?.spaceAvailableUpper).toBe(69);
    expect(cast?.spaceAvailableLower).toBe(61);
    const mesh = mapped.analyses.find((a) => a.analysisType === "model3d_mesh");
    expect(mesh?.scannerMetrics?.[0]).toMatchObject({ labelEn: "Upper Molar Width", value: 46.5, unit: "mm" });
  });
});
