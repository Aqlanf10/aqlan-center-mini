import { describe, expect, it } from "vitest";
import { calculateMiniCastDraft, recordedMiniCastStage } from "@/lib/mini-ortho-cast-input";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import {
  describeMiniCastDraftTitle,
  extractUnifiedMiniCastMetrics,
  formatCastValue,
} from "@/lib/mini-ortho-cast-results";
import { buildOrthoCorePatientCase } from "@/components/ortho/orthocore/utils/caseAdapter";
import { createDefaultOrthoWorkspace } from "@/lib/ortho-workspace-types";

function makeSavedDraft(
  id: string,
  stage: "permanent" | "mixed",
  payload: Record<string, unknown>,
  recordedStage: "permanent" | "mixed",
): SavedMiniCastDraft {
  const res = calculateMiniCastDraft({ stage, ...payload }, recordedStage);
  if (!res.ok) {
    throw new Error(`Expected valid cast draft, got ${res.code}`);
  }
  return {
    id,
    createdAt: "2026-12-16T10:00:00.000Z",
    input: res.input,
    computed: res.computed,
  } as SavedMiniCastDraft;
}

describe("Unified Mini Cast Results & Print Projection (Permanent + Mixed)", () => {
  it("computes and projects ALL 8 Permanent analyses identically without clinical directives or T0 fabrication", () => {
    // Independently hand-computed Permanent synthetic case:
    // Upper 6 (13-23): 8 + 7 + 9 + 9 + 7 + 8 = 48.0 mm
    // Upper SI (12-22): 7 + 9 + 9 + 7 = 32.0 mm
    // Upper 10 (15-25): 48 + 7 + 7 + 7 + 7 = 76.0 mm
    // Upper 12 (16-26): 76 + 10 + 10 = 96.0 mm
    // Lower 6 (43-33): 7 + 6 + 5.5 + 5.5 + 6 + 7 = 37.0 mm
    // Lower 10 (45-35): 37 + 7 + 7 + 7 + 7 = 65.0 mm
    // Lower 12 (46-36): 65 + 11 + 11 = 87.0 mm
    // Bolton Anterior Ratio = 37 / 48 * 100 = 77.083... -> 77.1% (<=77.2 => upper excess: 48 - 37/0.772 = 0.1 mm)
    // Bolton Overall Ratio  = 87 / 96 * 100 = 90.625 -> 90.6% (<=91.3 => upper excess: 96 - 87/0.913 = 0.7 mm)
    // Space Available Upper = 72.5 => Upper Discrepancy = 72.5 - 76.0 = -3.5 mm
    // Space Available Lower = 63.0 => Lower Discrepancy = 63.0 - 65.0 = -2.0 mm
    // Curve of Spee = 3.0 => speeSpaceNeeded = (3.0 - 1) * 0.5 + 0.5 = 1.5 mm => Carey Net Lower = -2.0 - 1.5 = -3.5 mm
    // Pont: Premolar Ideal = 32*100/80 = 40.0, Diff(36.0 - 40.0) = -4.0; Molar Ideal = 32*100/64 = 50.0, Diff(47.0 - 50.0) = -3.0
    // Linder-Harth: Premolar Ideal = 32*100/85 = 37.6, Diff(36.0 - 37.6) = -1.6; Molar Ideal = 32*100/65 = 49.2, Diff(47.0 - 49.2) = -2.2
    // Korkhaus: Ideal Lu = 32*100/160 = 20.0, Diff(18.5 - 20.0) = -1.5
    // Ashley-Howe: PMBAW=43.2, PMD=40.0 => PMBAW% = 43.2/96*100 = 45.0%, PMBAW-PMD = +3.2
    // Little: 1.0 + 1.5 + 0.5 + 1.0 + 1.0 = 5.0 mm
    // Peck & Peck: #42 (6.0/6.4=93.8%), #41 (5.5/6.0=91.7%), #31 (5.5/6.0=91.7%), #32 (6.0/6.4=93.8%)
    const draft = makeSavedDraft(
      "cast-perm-1",
      "permanent",
      {
        toothWidths: {
          "16": 10, "15": 7, "14": 7, "13": 8, "12": 7, "11": 9,
          "21": 9, "22": 7, "23": 8, "24": 7, "25": 7, "26": 10,
          "46": 11, "45": 7, "44": 7, "43": 7, "42": 6, "41": 5.5,
          "31": 5.5, "32": 6, "33": 7, "34": 7, "35": 7, "36": 11,
        },
        spaceAvailableUpper: 72.5,
        spaceAvailableLower: 63.0,
        measurements: {
          overjet: 3.0,
          overbite: 2.5,
          intercanineU: 34.0,
          intercanineL: 26.0,
          interpremolarU: 36.0,
          premolarDiameterPmdU: 40.0,
          intermolarU: 47.0,
          intermolarL: 43.5,
          anteriorArchLenU: 18.5,
          premolarBasalWidthU: 43.2,
          curveOfSpee: 3.0,
          littleContacts: [1.0, 1.5, 0.5, 1.0, 1.0],
          flWidths: { "42": 6.4, "41": 6.0, "31": 6.0, "32": 6.4 },
        },
      },
      "permanent",
    );

    const metrics = extractUnifiedMiniCastMetrics(draft);
    const byKey = new Map(metrics.map((m) => [m.key, m]));

    expect(byKey.get("BOLTON_U6")?.value).toBe(48);
    expect(byKey.get("BOLTON_L6")?.value).toBe(37);
    expect(byKey.get("BOLTON_ANT_RATIO")?.value).toBe(77.1);
    expect(byKey.get("BOLTON_ANT_RATIO")?.unit).toBe("%");
    expect(byKey.get("BOLTON_ANT_EXCESS")?.value).toBe(0.1);
    expect(byKey.get("BOLTON_U12")?.value).toBe(96);
    expect(byKey.get("BOLTON_L12")?.value).toBe(87);
    expect(byKey.get("BOLTON_ALL_RATIO")?.value).toBe(90.6);
    expect(byKey.get("BOLTON_ALL_EXCESS")?.value).toBe(0.7);

    expect(byKey.get("SPACE_REQ_U10")?.value).toBe(76);
    expect(byKey.get("SPACE_DISC_U")?.value).toBe(-3.5);
    expect(byKey.get("SPACE_REQ_L10")?.value).toBe(65);
    expect(byKey.get("SPACE_DISC_L")?.value).toBe(-2);
    expect(byKey.get("CAREY_SPEE_NEEDED")?.value).toBe(1.5);
    expect(byKey.get("CAREY_NET_LOWER")?.value).toBe(-3.5);

    expect(byKey.get("PONT_PREMOLAR_IDEAL")?.value).toBe(40);
    expect(byKey.get("PONT_PREMOLAR_DIFF")?.value).toBe(-4);
    expect(byKey.get("PONT_MOLAR_IDEAL")?.value).toBe(50);
    expect(byKey.get("PONT_MOLAR_DIFF")?.value).toBe(-3);

    // Explicitly verify Linder-Harth & Peck & Peck reach unified metrics AND PrintView projection!
    expect(byKey.get("LINDER_PREMOLAR_IDEAL")?.value).toBe(37.6);
    expect(byKey.get("LINDER_PREMOLAR_DIFF")?.value).toBe(-1.6);
    expect(byKey.get("LINDER_MOLAR_IDEAL")?.value).toBe(49.2);
    expect(byKey.get("LINDER_MOLAR_DIFF")?.value).toBe(-2.2);

    expect(byKey.get("KORKHAUS_IDEAL_LU")?.value).toBe(20);
    expect(byKey.get("KORKHAUS_DIFF")?.value).toBe(-1.5);

    expect(byKey.get("ASHLEY_HOWE_PCT")?.value).toBe(45);
    expect(byKey.get("ASHLEY_EXPANSION_DIFF")?.value).toBe(3.2);

    expect(byKey.get("LITTLE_SUM")?.value).toBe(5);

    expect(byKey.get("PECK_42")?.value).toBe(93.8);
    expect(byKey.get("PECK_41")?.value).toBe(91.7);
    expect(byKey.get("PECK_31")?.value).toBe(91.7);
    expect(byKey.get("PECK_32")?.value).toBe(93.8);

    // Ensure ZERO automatic treatment directives (no extraction/expansion orders)
    for (const m of metrics) {
      const text = `${m.labelAr} ${m.interpretation} ${m.normRange}`;
      expect(text).not.toMatch(/يوصى بخلع|خلع ضواحك|توسيع القوس ممكن|يميل للخلع|بدون خلع/i);
    }

    // Project into PatientCase (used by PrintView) — 1:1 exact parity, no fabricated T0 stage
    const record = {
      ...createDefaultOrthoWorkspace(101, 1),
      orthoCoreCase: { miniCastDrafts: [draft] },
    };
    const projected = buildOrthoCorePatientCase({
      patientId: 101,
      patientName: "مريض دائم اختباري",
      patientCode: "A-0001",
      record,
      liveCase: {
        id: 1,
        status: "active",
        startDate: "2026-12-01",
        responsibleDoctorName: "Dr. Synthetic",
      },
    });

    const castAnalysis = projected.analyses.find((a) => a.id === "mini-proj-cast:cast-perm-1");
    expect(castAnalysis).toBeDefined();
    expect(castAnalysis?.analysisType).toBe("cast_bolton");
    expect(castAnalysis?.dentitionType).toBe("permanent");
    expect(castAnalysis?.stage).toBeUndefined();
    expect(castAnalysis?.metrics.length).toBe(metrics.length);
    for (const m of metrics) {
      const projectedMetric = castAnalysis?.metrics.find((pm) => pm.key === m.key);
      expect(projectedMetric?.value).toBe(m.value);
      expect(projectedMetric?.unit).toBe(m.unit);
    }
  });

  it("computes and projects ALL Mixed Dentition analyses with explicit sex/percentile, separated canines, and lower-only Hixon/Staley totals", () => {
    // Independently hand-computed Mixed synthetic case (Female, Moyers 75%, Radiographic canine):
    // Lower incisors: 6.0 + 5.5 + 5.5 + 6.0 = 23.0 mm (in valid Moyers 19.5..25.5 range)
    // Upper incisors: 7.0 + 8.5 + 8.5 + 7.0 = 31.0 mm
    // Primary incisors sums: U=24.0 => Upper Incisor Liability = 31.0 - 24.0 = +7.0 mm
    //                        L=18.5 => Lower Incisor Liability = 23.0 - 18.5 = +4.5 mm
    // Moyers Female 75% at 23.0 mm (index 7 of MOYERS_INCISOR_SUMS):
    //   MOYERS_TABLES.female.upper[75][7] = 21.3, lower[75][7] = 21.3
    // Tanaka-Johnston at 23.0 mm: Upper = 23/2 + 11.0 = 22.5 mm, Lower = 23/2 + 10.5 = 22.0 mm
    // Spaces: UR=21.5, UL=22.0, LR=20.5, LL=21.0
    //   Moyers Disc: UR=21.5-21.3=+0.2, UL=22.0-21.3=+0.7 => Total U=+0.9
    //                LR=20.5-21.3=-0.8, LL=21.0-21.3=-0.3 => Total L=-1.1
    //   TJ Disc:     UR=21.5-22.5=-1.0, UL=22.0-22.5=-0.5 => Total U=-1.5
    //                LR=20.5-22.0=-1.5, LL=21.0-22.0=-1.0 => Total L=-2.5
    // Huckaba calibration: M_true=9.0, M_xray=10.0 => exact factor = 0.900
    //   X-ray Canine: UR=8.0, UL=8.0, LR=7.0, LL=7.0 => Huckaba True Canine: UR=7.2, UL=7.2, LR=6.3, LL=6.3
    //   X-ray Pm 4+5: UR=16.0, UL=16.0, LR=15.5, LL=15.5 => Corrected Pm: UR=14.4, UL=14.4, LR=14.0, LL=14.0
    //   Huckaba Pred (radiographic): UR=21.6, UL=21.6, LR=20.3, LL=20.3
    //   Huckaba Disc: UR=21.5-21.6=-0.1, UL=22.0-21.6=+0.4 => Total U=+0.3
    //                 LR=20.5-20.3=+0.2, LL=21.0-20.3=+0.7 => Total L=+0.9
    //   Predicted Canine (Female, 23.0): U=0.25*23+1.8=7.6, L=0.24*23+1.1=6.6 (strictly distinct from X-ray 7.2 / 6.3!)
    // Hixon-Oldfather (Lower only): lowerSideInc = 5.5+6.0=11.5, xrayPm=15.5 => sum=27.0 => table[27] = 21.0
    //   Hixon Disc: LR=20.5-21.0=-0.5, LL=21.0-21.0=0.0 => Hixon Total L=-0.5
    // Staley-Kerber (Lower only): 0.7158 * 27.0 + 2.1267 = 21.4533 => 21.5
    //   Staley Disc: LR=20.5-21.5=-1.0, LL=21.0-21.5=-0.5 => Staley Total L=-1.5
    // Leeway: Primary c+d+e U=22.5/22.5, L=22.0/22.0
    //   UR=22.5-21.6=+0.9, UL=22.5-21.6=+0.9 => Total U=+1.8
    //   LR=22.0-20.3=+1.7, LL=22.0-20.3=+1.7 => Total L=+3.4
    const draft = makeSavedDraft(
      "cast-mixed-1",
      "mixed",
      {
        measurements: {
          sex: "female",
          moyersConfidence: 75,
          spaceMode: "quadrant",
          canineSource: "radiographic",
          w12: 7.0, w11: 8.5, w21: 8.5, w22: 7.0,
          w42: 6.0, w41: 5.5, w31: 5.5, w32: 6.0,
          primaryUpperIncisorsSum: 24.0,
          primaryLowerIncisorsSum: 18.5,
          spaceUR: 21.5, spaceUL: 22.0, spaceLR: 20.5, spaceLL: 21.0,
          primaryCdeUR: 22.5, primaryCdeUL: 22.5, primaryCdeLR: 22.0, primaryCdeLL: 22.0,
          castRefToothUR: 9.0, xrayRefToothUR: 10.0,
          castRefToothUL: 9.0, xrayRefToothUL: 10.0,
          castRefToothLR: 9.0, xrayRefToothLR: 10.0,
          castRefToothLL: 9.0, xrayRefToothLL: 10.0,
          xrayCanineUR: 8.0, xrayCanineUL: 8.0, xrayCanineLR: 7.0, xrayCanineLL: 7.0,
          xrayPmUR: 16.0, xrayPmUL: 16.0, xrayPmLR: 15.5, xrayPmLL: 15.5,
        },
      },
      "mixed",
    );

    const metrics = extractUnifiedMiniCastMetrics(draft);
    const byKey = new Map(metrics.map((m) => [m.key, m]));

    expect(describeMiniCastDraftTitle(draft, "ar")).toContain("جدول الإناث");
    expect(describeMiniCastDraftTitle(draft, "ar")).toContain("75%");
    expect(describeMiniCastDraftTitle(draft, "ar")).toContain("أشعة هوكابا");

    expect(byKey.get("MIX_SUM_LOWER_INC")?.value).toBe(23);
    expect(byKey.get("MIX_SUM_UPPER_INC")?.value).toBe(31);
    expect(byKey.get("MOYERS_PRED_U")?.value).toBe(21.3);
    expect(byKey.get("MOYERS_PRED_L")?.value).toBe(21.3);
    expect(byKey.get("MOYERS_DISC_UR")?.value).toBe(0.2);
    expect(byKey.get("MOYERS_DISC_UL")?.value).toBe(0.7);
    expect(byKey.get("MOYERS_TOTAL_U")?.value).toBe(0.9);
    expect(byKey.get("MOYERS_DISC_LR")?.value).toBe(-0.8);
    expect(byKey.get("MOYERS_DISC_LL")?.value).toBe(-0.3);
    expect(byKey.get("MOYERS_TOTAL_L")?.value).toBe(-1.1);

    expect(byKey.get("TJ_PRED_U")?.value).toBe(22.5);
    expect(byKey.get("TJ_PRED_L")?.value).toBe(22);
    expect(byKey.get("TJ_TOTAL_U")?.value).toBe(-1.5);
    expect(byKey.get("TJ_TOTAL_L")?.value).toBe(-2.5);

    expect(byKey.get("HUCKABA_PRED_UR")?.value).toBe(21.6);
    expect(byKey.get("HUCKABA_TOTAL_U")?.value).toBe(0.3);
    expect(byKey.get("HUCKABA_TOTAL_L")?.value).toBe(0.9);

    // Strictly separate predicted estimator canine from radiographic Huckaba canine
    // (0.25*23 + 1.8 = 7.55 -> IEEE-754 toFixed(1) = 7.5; 0.24*23 + 1.1 = 6.62 -> 6.6)
    expect(byKey.get("CANINE_PRED_U")?.value).toBe(7.5);
    expect(byKey.get("CANINE_XRAY_TRUE_UR")?.value).toBe(7.2);
    expect(byKey.get("CANINE_PRED_L")?.value).toBe(6.6);
    expect(byKey.get("CANINE_XRAY_TRUE_LR")?.value).toBe(6.3);

    expect(byKey.get("HIXON_PRED_LR")?.value).toBe(21);
    expect(byKey.get("HIXON_DISC_LR")?.value).toBe(-0.5);
    expect(byKey.get("HIXON_DISC_LL")?.value).toBe(0);
    expect(byKey.get("HIXON_TOTAL_L")?.value).toBe(-0.5);

    expect(byKey.get("STALEY_PRED_LR")?.value).toBe(21.5);
    expect(byKey.get("STALEY_DISC_LR")?.value).toBe(-1);
    expect(byKey.get("STALEY_DISC_LL")?.value).toBe(-0.5);
    expect(byKey.get("STALEY_TOTAL_L")?.value).toBe(-1.5);

    expect(byKey.get("LEEWAY_TOTAL_U")?.value).toBe(1.8);
    expect(byKey.get("LEEWAY_TOTAL_L")?.value).toBe(3.4);
    expect(byKey.get("INCISOR_LIAB_U")?.value).toBe(7);
    expect(byKey.get("INCISOR_LIAB_L")?.value).toBe(4.5);

    const record = {
      ...createDefaultOrthoWorkspace(102, 2),
      orthoCoreCase: { miniCastDrafts: [draft] },
    };
    const projected = buildOrthoCorePatientCase({
      patientId: 102,
      patientName: "مريض مختلط اختباري",
      patientCode: "A-0002",
      record,
      liveCase: {
        id: 2,
        status: "active",
        startDate: "2026-12-01",
        responsibleDoctorName: "Dr. Synthetic",
      },
    });
    const castAnalysis = projected.analyses.find((a) => a.id === "mini-proj-cast:cast-mixed-1");
    expect(castAnalysis?.analysisType).toBe("mixed_dentition");
    expect(castAnalysis?.dentitionType).toBe("mixed");
    expect(castAnalysis?.stage).toBeUndefined();
    expect(castAnalysis?.metrics.length).toBe(metrics.length);
  });

  it("never displays missing quadrants as zero and never sums an arch total when one quadrant is missing", () => {
    const draft = makeSavedDraft(
      "cast-mixed-missing-q",
      "mixed",
      {
        measurements: {
          sex: "male",
          moyersConfidence: 85,
          spaceMode: "quadrant",
          canineSource: "predicted",
          w42: 6.0, w41: 5.5, w31: 5.5, w32: 6.0,
          spaceUR: 21.5,
          spaceUL: null, // missing upper-left quadrant!
          spaceLR: 20.5,
          spaceLL: null, // missing lower-left quadrant!
          xrayPmLR: 15.5,
          xrayPmLL: 15.5,
        },
      },
      "mixed",
    );

    const metrics = extractUnifiedMiniCastMetrics(draft);
    const keys = new Set(metrics.map((m) => m.key));

    // Existing right quadrants are present
    expect(keys.has("MIX_SPACE_UR")).toBe(true);
    expect(keys.has("MOYERS_DISC_UR")).toBe(true);
    expect(keys.has("TJ_DISC_UR")).toBe(true);
    expect(keys.has("HIXON_DISC_LR")).toBe(true);
    expect(keys.has("STALEY_DISC_LR")).toBe(true);

    // Missing left quadrants AND both arch totals MUST NOT exist (never 0, never partial sum)
    for (const forbidden of [
      "MIX_SPACE_UL",
      "MIX_SPACE_LL",
      "MIX_POST_SPACE_U",
      "MIX_POST_SPACE_L",
      "MOYERS_DISC_UL",
      "MOYERS_DISC_LL",
      "MOYERS_TOTAL_U",
      "MOYERS_TOTAL_L",
      "TJ_DISC_UL",
      "TJ_DISC_LL",
      "TJ_TOTAL_U",
      "TJ_TOTAL_L",
      "HIXON_DISC_LL",
      "HIXON_TOTAL_L",
      "STALEY_DISC_LL",
      "STALEY_TOTAL_L",
      // Without X-ray magnification calibration, Huckaba & Leeway must also be absent
      "HUCKABA_PRED_UR",
      "LEEWAY_UR",
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it("flags Moyers out-of-range lower incisor sum (<19.5 or >25.5 mm) explicitly", () => {
    const lowDraft = makeSavedDraft(
      "cast-mixed-low",
      "mixed",
      {
        measurements: {
          sex: "female",
          moyersConfidence: 75,
          spaceMode: "quadrant",
          canineSource: "predicted",
          w42: 4.5, w41: 4.5, w31: 4.5, w32: 4.5, // sum = 18.0 < 19.5
        },
      },
      "mixed",
    );
    const lowMetrics = extractUnifiedMiniCastMetrics(lowDraft);
    const incMetric = lowMetrics.find((m) => m.key === "MIX_SUM_LOWER_INC");
    expect(incMetric?.value).toBe(18);
    expect(incMetric?.interpretation).toContain("19.5");

    const highDraft = makeSavedDraft(
      "cast-mixed-high",
      "mixed",
      {
        measurements: {
          sex: "male",
          moyersConfidence: 75,
          spaceMode: "quadrant",
          canineSource: "predicted",
          w42: 6.8, w41: 6.5, w31: 6.5, w32: 6.8, // sum = 26.6 > 25.5
        },
      },
      "mixed",
    );
    const highMetrics = extractUnifiedMiniCastMetrics(highDraft);
    const highInc = highMetrics.find((m) => m.key === "MIX_SUM_LOWER_INC");
    expect(highInc?.value).toBe(26.6);
    expect(highInc?.interpretation).toContain("25.5");
  });

  it("maps all canonical clinical dentition stages accurately and blocks Primary from saving cast drafts", () => {
    const mkExam = (value: string, status: "normal" | "finding" = "finding") => ({
      clinicalExam: { intraoral: { dentitionStage: { status, value } } },
    });
    expect(recordedMiniCastStage(mkExam("أسنان مختلطة مبكرة (Early Mixed Dentition)", "finding"))).toBe("mixed");
    expect(recordedMiniCastStage(mkExam("أسنان مختلطة متأخرة (Late Mixed Dentition)", "finding"))).toBe("mixed");
    expect(recordedMiniCastStage(mkExam("أسنان دائمة مكتملة (Permanent Dentition)", "normal"))).toBe("permanent");
    expect(recordedMiniCastStage(mkExam("أسنان دائمة بدون الأرحاء الثالثة", "normal"))).toBe("permanent");
    expect(recordedMiniCastStage(mkExam("أسنان لبنية (Primary Dentition)", "finding"))).toBe("primary");
    expect(calculateMiniCastDraft({ stage: "permanent", toothWidths: {}, measurements: {} }, "primary")).toEqual({
      ok: false,
      code: "CAST_STAGE_MISMATCH",
    });
    expect(
      calculateMiniCastDraft(
        { stage: "mixed", measurements: { sex: "female", spaceMode: "quadrant", canineSource: "predicted", moyersConfidence: 75 } },
        "primary",
      ),
    ).toEqual({
      ok: false,
      code: "CAST_STAGE_MISMATCH",
    });
  });

  it("formats signed discrepancies, percentages, genuine zero, and nulls cleanly", () => {
    expect(formatCastValue(2.4, "mm", true)).toBe("+2.4 mm");
    expect(formatCastValue(-3.5, "mm", true)).toBe("-3.5 mm");
    expect(formatCastValue(0, "mm", true)).toBe("0 mm");
    expect(formatCastValue(77.08, "%", false)).toBe("77.08%");
    expect(formatCastValue(null, "mm", true)).toBe("—");
    expect(formatCastValue(undefined, "%", false)).toBe("—");
  });
});
