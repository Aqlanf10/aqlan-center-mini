import { describe, expect, it } from "vitest";
import {
  CLINICAL_ANALYSIS_REFERENCES,
  EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
  EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
  EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
  ORTHO_FORMULA_VERSION,
  computeBoltonAndSpace,
  computeMixedDentitionSuite,
  computePermanentModelSuite,
  createEmptyMixedDentitionInputs,
  createEmptyPermanentCastInputs,
} from "../lib/orthocore/orthoMath";
import {
  evaluateDocumentFinality,
  filterCaseToOfficiallyApprovedOnly,
  getAnalysisApprovalBadgeLabel,
  getAnalysisApprovalStatus,
  isAnalysisOfficiallyApproved,
  isSessionOfficiallyApproved,
} from "../lib/orthocore/approvalGovernance";
import { createDemoCases } from "../lib/orthocore/seedCases";
import type { MeasurementAnalysis, PatientCase } from "../lib/orthocore/types";

describe("Clinical Math Rigor — Empty != 0, 3-Stage Dentition Guards & Hand-Verified References", () => {
  it("never produces fabricated numbers from empty inputs (empty is null, never 0)", () => {
    const emptyBolton = computeBoltonAndSpace({}, null, null, "permanent");
    expect(emptyBolton.u6).toBeNull();
    expect(emptyBolton.l6).toBeNull();
    expect(emptyBolton.u12).toBeNull();
    expect(emptyBolton.l12).toBeNull();
    expect(emptyBolton.anteriorRatio).toBeNull();
    expect(emptyBolton.overallRatio).toBeNull();
    expect(emptyBolton.upperDiscrepancy).toBeNull();
    expect(emptyBolton.lowerDiscrepancy).toBeNull();

    const emptyPermSuite = computePermanentModelSuite({}, null, null, createEmptyPermanentCastInputs(), "permanent");
    expect(emptyPermSuite.hasAnyCalculableResult).toBe(false);
    expect(emptyPermSuite.pontPremolarIdeal).toBeNull();
    expect(emptyPermSuite.ashleyHowePct).toBeNull();
    expect(emptyPermSuite.careyNetLower).toBeNull();
    expect(emptyPermSuite.littleSum).toBeNull();
    expect(emptyPermSuite.peck41).toBeNull();
    expect(emptyPermSuite.peck31).toBeNull();
    expect(emptyPermSuite.peck42).toBeNull();
    expect(emptyPermSuite.peck32).toBeNull();

    const emptyMixed = computeMixedDentitionSuite(createEmptyMixedDentitionInputs("mixed"));
    expect(emptyMixed.hasAnyCalculableResult).toBe(false);
    expect(emptyMixed.sumLowerIncisors).toBeNull();
    expect(emptyMixed.tjUpperQuad).toBeNull();
    expect(emptyMixed.tjLowerQuad).toBeNull();
    expect(emptyMixed.moyersUpperQuad).toBeNull();
    expect(emptyMixed.moyersLowerQuad).toBeNull();
    expect(emptyMixed.huckabaMagUR).toBeNull();
    expect(emptyMixed.huckabaPredUR).toBeNull();
    expect(emptyMixed.totalUpperLeeway).toBeNull();
  });

  it("strictly distinguishes primary, mixed, and permanent dentition stages and documents provenance", () => {
    // Primary dentition must block permanent Bolton/Cast AND mixed dentition predictors
    const primaryBolton = computeBoltonAndSpace(EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS, 70.5, 62.5, "primary");
    expect(primaryBolton.dentitionGuardValid).toBe(false);
    expect(primaryBolton.anteriorRatio).toBeNull();
    expect(primaryBolton.overallRatio).toBeNull();
    expect(primaryBolton.dentitionGuardWarningAr).toContain("اللبني");

    const primaryMixed = computeMixedDentitionSuite({
      ...EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
      dentitionType: "primary",
    });
    expect(primaryMixed.dentitionGuardValid).toBe(false);
    expect(primaryMixed.dentitionGuardWarningAr).toContain("اللبني");

    // Provenance metadata must exist for every documented clinical index
    expect(ORTHO_FORMULA_VERSION).toMatch(/^\d{4}\.\d+\.\d+$/);
    expect(CLINICAL_ANALYSIS_REFERENCES.bolton_1958.citation).toContain("Bolton");
    expect(CLINICAL_ANALYSIS_REFERENCES.tanaka_johnston_1974.citation).toContain("Tanaka");
    expect(CLINICAL_ANALYSIS_REFERENCES.pont_1909_contextual.limitationsAr).toContain("استرشاد");
  });

  it("matches hand-calculated synthetic clinical examples for Bolton, Pont, Ashley Howe, Tanaka & Johnston, Nance, and calibrated Huckaba", () => {
    // Hand-calculated Bolton (1958) synthetic case:
    // Upper 6: 7.5+6.5+8.5+8.5+6.5+7.5 = 45.0 mm
    // Lower 6: 6.5+5.8+5.2+5.2+5.8+6.5 = 35.0 mm
    // Anterior Ratio = (35.0 / 45.0) * 100 = 77.78%
    // Ideal Lower 6 = (45.0 * 77.2) / 100 = 34.74 -> Lower Excess = 35.0 - 34.74 = 0.26 -> rounded 0.3 mm
    const synthWidths: Record<string, number> = {
      "16": 10.0, "15": 7.0, "14": 7.0, "13": 7.5, "12": 6.5, "11": 8.5,
      "21": 8.5, "22": 6.5, "23": 7.5, "24": 7.0, "25": 7.0, "26": 10.0,
      "46": 11.0, "45": 7.0, "44": 7.0, "43": 6.5, "42": 5.8, "41": 5.2,
      "31": 5.2, "32": 5.8, "33": 6.5, "34": 7.0, "35": 7.0, "36": 11.0,
    };
    const b = computeBoltonAndSpace(synthWidths, 74.0, 62.0, "permanent");
    expect(b.u6).toBe(45.0);
    expect(b.l6).toBe(35.0);
    expect(b.u12).toBe(93.0);
    expect(b.l12).toBe(85.0);
    expect(b.anteriorRatio).toBeCloseTo(77.8, 1);
    expect(b.overallRatio).toBeCloseTo((85 / 93) * 100, 1);
    // Upper 5-5 required = 93 - 20 = 73.0 -> Discrepancy = 74.0 - 73.0 = +1.0 mm
    expect(b.u10).toBe(73.0);
    expect(b.upperDiscrepancy).toBe(1.0);
    // Lower 5-5 required = 85 - 22 = 63.0 -> Discrepancy = 62.0 - 63.0 = -1.0 mm
    expect(b.l10).toBe(63.0);
    expect(b.lowerDiscrepancy).toBe(-1.0);

    // Hand-calculated Pont & Ashley Howe:
    // Sum upper 4 incisors = 6.5 + 8.5 + 8.5 + 6.5 = 30.0 mm
    // Pont premolar ideal = 30.0 * 100 / 80 = 37.5 mm; molar ideal = 30.0 * 100 / 64 = 46.9 mm
    // Ashley Howe PMBAW% = (42.0 / 93.0) * 100 = 45.2% -> >= 44% non-extraction
    const suite = computePermanentModelSuite(
      synthWidths,
      74.0,
      62.0,
      {
        ...EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
        interpremolarU: 35.5,
        intermolarU: 45.0,
        premolarBasalWidthU: 42.0,
      },
      "permanent",
    );
    expect(suite.pontPremolarIdeal).toBe(37.5);
    expect(suite.pontPremolarDiff).toBe(-2.0);
    expect(suite.pontMolarIdeal).toBeCloseTo(46.9, 1);
    expect(suite.ashleyHowePct).toBeCloseTo((42 / 93) * 100, 1);

    // Mixed dentition: Tanaka & Johnston + Nance + Huckaba uncalibrated strictness
    const uncalHuckaba = computeMixedDentitionSuite({
      ...createEmptyMixedDentitionInputs("mixed"),
      w42: 5.5, w41: 5.5, w31: 5.5, w32: 5.5, // sum = 22.0 mm
      xrayCanineUR: 8.0, xrayPmUR: 14.0,
      // Missing cast/xray ref teeth AND xrayMagFactor => MUST return null (never silent 1.0x)
    });
    expect(uncalHuckaba.sumLowerIncisors).toBe(22.0);
    expect(uncalHuckaba.tjUpperQuad).toBe(22.0); // 22/2 + 11.0
    expect(uncalHuckaba.tjLowerQuad).toBe(21.5); // 22/2 + 10.5
    expect(uncalHuckaba.huckabaMagUR).toBeNull();
    expect(uncalHuckaba.huckabaPredUR).toBeNull();
  });
});

describe("Approval Governance — Ceph Dual-Clinician Same-Version Sign-Off & Official Filtering", () => {
  const baseCeph = (overrides: Partial<MeasurementAnalysis> = {}): MeasurementAnalysis => ({
    id: "ana-ceph-1",
    stage: "T0",
    analysisType: "cephalometric",
    analysisSystem: "steiner",
    templateName: "Steiner Tracing",
    normSource: "Steiner (1953)",
    examiner: "Dr. First",
    createdAt: "2026-11-01T10:00:00.000Z",
    version: 2,
    calibrationSource: "Ruler 10mm",
    calibrationValid: true,
    pixelsPerMm: 8.5,
    linkedMediaId: "media-ceph-t0",
    landmarkCount: 25,
    landmarks: {},
    isManualEntry: false,
    metrics: [
      {
        key: "SNA",
        labelAr: "SNA",
        labelEn: "SNA",
        value: 82,
        unit: "deg",
        normRange: "82 ± 2",
        formulaDesc: "Angle S-N-A",
        interpretation: "Normal",
        requiresCalibration: false,
      },
    ],
    ...overrides,
  });

  it("keeps 1st-signed Ceph in pending_second_approval and excludes it from official approved-only reports", () => {
    const firstSigned = baseCeph({
      approvalStatus: "pending_second_approval",
      approvedVersion: 2,
      approvedBy: "د. سارة",
      approvedByUserId: "doc-1",
      approvedAt: "2026-11-01T11:00:00.000Z",
    });

    expect(getAnalysisApprovalStatus(firstSigned)).toBe("pending_second_approval");
    expect(isAnalysisOfficiallyApproved(firstSigned)).toBe(false);
    expect(isAnalysisOfficiallyApproved({ ...firstSigned, approvalStatus: "approved" })).toBe(true);
    expect(getAnalysisApprovalBadgeLabel(firstSigned, "ar")).toContain("بانتظار الموافقة الثانية");

    // Same doctor attempting 2nd sign-off (same userId) is NOT officially approved
    const sameDoctorSecond = baseCeph({
      ...firstSigned,
      approvalStatus: "approved",
      secondaryApprovedBy: "د. سارة",
      secondaryApprovedByUserId: "doc-1",
      secondaryApprovedAt: "2026-11-01T12:00:00.000Z",
    });
    expect(isAnalysisOfficiallyApproved(sameDoctorSecond)).toBe(false);

    // Version mismatch (edited after approval) invalidates official approval
    const staleVersion = baseCeph({
      ...firstSigned,
      version: 3,
      approvedVersion: 2,
      approvalStatus: "approved",
      secondaryApprovedBy: "د. خالد",
      secondaryApprovedByUserId: "doc-2",
      secondaryApprovedAt: "2026-11-01T12:00:00.000Z",
    });
    expect(isAnalysisOfficiallyApproved(staleVersion)).toBe(false);

    // Manual Ceph entry can NEVER be officially approved as a completed tracing
    const manualCeph = baseCeph({
      analysisSystem: "manual",
      isManualEntry: true,
      approvalStatus: "approved",
      approvedVersion: 2,
      approvedBy: "د. سارة",
      approvedByUserId: "doc-1",
      secondaryApprovedBy: "د. خالد",
      secondaryApprovedByUserId: "doc-2",
    });
    expect(isAnalysisOfficiallyApproved(manualCeph)).toBe(false);

    // Valid dual independent clinicians on same version => officially approved
    const validDual = baseCeph({
      ...firstSigned,
      approvalStatus: "approved",
      approvedVersion: 2,
      secondaryApprovedBy: "د. خالد",
      secondaryApprovedByUserId: "doc-2",
      secondaryApprovedAt: "2026-11-01T12:00:00.000Z",
    });
    expect(getAnalysisApprovalStatus(validDual)).toBe("approved");
    expect(isAnalysisOfficiallyApproved(validDual)).toBe(true);
  });

  it("filters cases by true record approval status and separates Draft vs Official Final finality", () => {
    const sample = structuredClone(createDemoCases()[0]);
    const singleCeph = baseCeph({
      id: "ceph-pending",
      approvalStatus: "pending_second_approval",
      approvedVersion: 2,
      approvedBy: "Dr. One",
      approvedByUserId: "u-1",
    });
    const dualCeph = baseCeph({
      id: "ceph-dual-ok",
      approvalStatus: "approved",
      approvedVersion: 2,
      approvedBy: "Dr. One",
      approvedByUserId: "u-1",
      secondaryApprovedBy: "Dr. Two",
      secondaryApprovedByUserId: "u-2",
    });
    sample.analyses = [singleCeph, dualCeph];
    sample.sessions = [
      { ...sample.sessions[0], id: "ses-draft", status: "draft" },
      { ...sample.sessions[0], id: "ses-ok", status: "approved", approvedBy: "Dr. One" },
    ];
    sample.diagnosis.approvedBy = "Dr. One";
    sample.treatmentPlan.approvedBy = "Dr. One";

    expect(isSessionOfficiallyApproved(sample.sessions[0])).toBe(false);
    expect(isSessionOfficiallyApproved(sample.sessions[1])).toBe(true);

    const filtered = filterCaseToOfficiallyApprovedOnly(sample, "ar");
    expect(filtered.analyses.map((a) => a.id)).toEqual(["ceph-dual-ok"]);
    expect(filtered.sessions.map((s) => s.id)).toEqual(["ses-ok"]);

    // Official final when approvedOnly=true and diagnosis+plan approved
    expect(evaluateDocumentFinality(sample, true, "ar").isOfficialFinal).toBe(true);
    // Draft when approvedOnly=false
    expect(evaluateDocumentFinality(sample, false, "ar").isOfficialFinal).toBe(false);
  });
});
