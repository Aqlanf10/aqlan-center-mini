/**
 * Single source of truth for formatting and projecting Mini cast/model analysis drafts
 * (Permanent 8-analysis suite & Mixed Dentition 8-method suite) across:
 *   - MiniCastAnalysis live preview & saved draft history
 *   - caseAdapter PatientCase projection
 *   - PrintView printable clinical dossier / PDF
 *
 * Strictly preserves exact numeric values, units, signs, and null-safety from
 * `lib/orthocore/orthoMath.ts` without inventing missing numbers or emitting
 * automatic treatment decisions (extraction/expansion).
 */

import type { SavedMiniCastDraft } from "./mini-ortho-cast-draft";
import type { AnalysisMetric } from "./orthocore/types";

export interface UnifiedCastMetric extends AnalysisMetric {
  groupId: string;
  groupAr: string;
  groupEn: string;
  signed?: boolean;
  /** Distinguishes recorded input, predicted/required tooth mass, and available-minus-required discrepancy. */
  kind: "recorded" | "predicted" | "discrepancy" | "index";
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function formatCastValue(value: number | null | undefined, unit: string, signed = false): string {
  if (!finite(value)) return "—";
  const prefix = signed && value > 0 ? "+" : "";
  const formatted = `${prefix}${value}`;
  if (!unit) return formatted;
  if (unit === "%") return `${formatted}%`;
  return `${formatted} ${unit}`;
}

export function describeMiniCastDraftTitle(draft: SavedMiniCastDraft, lang: "ar" | "en" = "ar"): string {
  if (draft.input.stage === "permanent") {
    return lang === "ar"
      ? "تحليل قياسات النماذج للأسنان الدائمة (بولتون · كاري · بونت · ليندر-هارث · كوركهاوس · آشلي-هاو · ليتل · بيك)"
      : "Permanent Dentition Model Analysis (Bolton · Carey · Pont · Linder-Harth · Korkhaus · Ashley-Howe · Little · Peck)";
  }
  const m = draft.input.measurements;
  const sexLabel = m.sex === "male"
    ? (lang === "ar" ? "جدول الذكور" : "Male Table")
    : (lang === "ar" ? "جدول الإناث" : "Female Table");
  const canineLabel = m.canineSource === "radiographic"
    ? (lang === "ar" ? "الناب: أشعة هوكابا" : "Canine: Huckaba X-ray")
    : (lang === "ar" ? "الناب: تقدير حسابي" : "Canine: Predicted");
  return lang === "ar"
    ? `تحليل قياسات النماذج للأسنان المختلطة (مويرز ${m.moyersConfidence}% · ${sexLabel} · ${canineLabel})`
    : `Mixed Dentition Model Analysis (Moyers ${m.moyersConfidence}% · ${sexLabel} · ${canineLabel})`;
}

export function extractUnifiedMiniCastMetrics(draft: SavedMiniCastDraft): UnifiedCastMetric[] {
  const out: UnifiedCastMetric[] = [];
  const push = (
    groupId: string,
    groupAr: string,
    groupEn: string,
    key: string,
    labelAr: string,
    labelEn: string,
    val: unknown,
    unit: AnalysisMetric["unit"],
    opts: {
      normRange?: string;
      interpretation?: string;
      formulaDesc?: string;
      signed?: boolean;
      kind?: UnifiedCastMetric["kind"];
    } = {},
  ) => {
    if (!finite(val)) return;
    out.push({
      groupId,
      groupAr,
      groupEn,
      key,
      labelAr,
      labelEn,
      value: val,
      unit,
      normRange: opts.normRange ?? "",
      interpretation: opts.interpretation ?? "",
      formulaDesc: opts.formulaDesc ?? "",
      requiresCalibration: false,
      signed: opts.signed,
      kind: opts.kind ?? "index",
    });
  };

  const meas = draft.input.measurements as Record<string, unknown>;
  const comp = draft.computed as Record<string, unknown>;

  // 0. Recorded Basic Occlusal & Arch Caliper Dimensions (when entered)
  const basicDims: Array<[string, string, string, boolean]> = [
    ["overjet", "التراكب الأفقي (Overjet)", "Overjet", true],
    ["overbite", "التراكب العمودي (Overbite)", "Overbite", true],
    ["intercanineU", "عرض بين الأنياب العلوي (3-3 U)", "Upper Intercanine Width (3-3)", false],
    ["intercanineL", "عرض بين الأنياب السفلي (3-3 L)", "Lower Intercanine Width (3-3)", false],
    ["intermolarU", "عرض بين الأضراس العلوي (6-6 U)", "Upper Intermolar Width (6-6)", false],
    ["intermolarL", "عرض بين الأضراس السفلي (6-6 L)", "Lower Intermolar Width (6-6)", false],
  ];
  for (const [k, ar, en, signed] of basicDims) {
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", `REC_${k.toUpperCase()}`, ar, en, meas[k], "mm", {
      signed,
      kind: "recorded",
    });
  }

  if (draft.input.stage === "permanent") {
    const bolton = (comp.bolton && typeof comp.bolton === "object" ? comp.bolton : {}) as Record<string, unknown>;
    const antArchAr = bolton.anteriorExcessArch === "lower" ? "فك سفلي" : bolton.anteriorExcessArch === "upper" ? "فك علوي" : "";
    const ovArchAr = bolton.overallExcessArch === "lower" ? "فك سفلي" : bolton.overallExcessArch === "upper" ? "فك علوي" : "";

    // Additional recorded permanent caliper inputs
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_SI_UPPER", "مجموع القواطع العلوية SI (12–22)", "Maxillary Incisor Sum SI (12–22)", comp.siUpper, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_SPACE_U", "المساحة العلوية المتاحة (6M–6M)", "Upper Space Available (6M–6M)", draft.input.spaceAvailableUpper, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_SPACE_L", "المساحة السفلية المتاحة (6M–6M)", "Lower Space Available (6M–6M)", draft.input.spaceAvailableLower, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_INTERPREMOLAR_U", "عرض الضواحك العلوي (4-4 Pont)", "Upper Premolar Width (4-4 Pont)", meas.interpremolarU, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_PMD_U", "قطر الضواحك العلوي (Ashley–Howe PMD)", "Upper Premolar Diameter (PMD)", meas.premolarDiameterPmdU, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_PMBAW_U", "العرض القاعدي عند الضواحك (PMBAW)", "Premolar Basal Arch Width (PMBAW)", meas.premolarBasalWidthU, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_LU", "طول القوس الأمامي العلوي (Lu)", "Anterior Arch Length (Lu)", meas.anteriorArchLenU, "mm", { kind: "recorded" });
    push("recorded", "القياسات المسجلة على القالب", "Recorded Cast Dimensions", "REC_SPEE", "عمق منحنى سبي (Curve of Spee)", "Curve of Spee Depth", meas.curveOfSpee, "mm", { kind: "recorded" });

    // 1. Bolton Anterior (6) & Overall (12)
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_U6", "مجموع الأمامية العلوية U6 (13–23)", "Upper Anterior 6 Sum (U6)", bolton.u6, "mm", { kind: "recorded" });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_L6", "مجموع الأمامية السفلية L6 (43–33)", "Lower Anterior 6 Sum (L6)", bolton.l6, "mm", { kind: "recorded" });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_ANT_RATIO", "نسبة بولتون الأمامية (6)", "Bolton Anterior Ratio (6)", bolton.anteriorRatio, "%", {
      normRange: "77.2 ± 1.65%",
      interpretation: finite(bolton.anteriorRatio)
        ? Math.abs(bolton.anteriorRatio - 77.2) <= 1.65
          ? "ضمن النطاق المرجعي (77.2 ± 1.65%)"
          : antArchAr
            ? `فائض سني أمامي في ${antArchAr}`
            : "خارج النطاق المرجعي"
        : "",
      formulaDesc: "L6 / U6 × 100",
      kind: "index",
    });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_ANT_EXCESS", antArchAr ? `فائض بولتون الأمامي (${antArchAr})` : "فائض بولتون الأمامي", "Bolton Anterior Excess", bolton.anteriorExcess, "mm", {
      normRange: "0.0 mm",
      interpretation: antArchAr ? `الفك المعني: ${antArchAr}` : "",
      kind: "discrepancy",
    });

    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_U12", "مجموع الكلي العلوي U12 (16–26)", "Upper Overall 12 Sum (U12)", bolton.u12, "mm", { kind: "recorded" });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_L12", "مجموع الكلي السفلي L12 (46–36)", "Lower Overall 12 Sum (L12)", bolton.l12, "mm", { kind: "recorded" });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_ALL_RATIO", "نسبة بولتون الكلية (12)", "Bolton Overall Ratio (12)", bolton.overallRatio, "%", {
      normRange: "91.3 ± 1.91%",
      interpretation: finite(bolton.overallRatio)
        ? Math.abs(bolton.overallRatio - 91.3) <= 1.91
          ? "ضمن النطاق المرجعي (91.3 ± 1.91%)"
          : ovArchAr
            ? `فائض سني كلي في ${ovArchAr}`
            : "خارج النطاق المرجعي"
        : "",
      formulaDesc: "L12 / U12 × 100",
      kind: "index",
    });
    push("bolton", "تحليل بولتون (Bolton 6 & 12)", "Bolton Tooth-Size Analysis", "BOLTON_ALL_EXCESS", ovArchAr ? `فائض بولتون الكلي (${ovArchAr})` : "فائض بولتون الكلي", "Bolton Overall Excess", bolton.overallExcess, "mm", {
      normRange: "0.0 mm",
      interpretation: ovArchAr ? `الفك المعني: ${ovArchAr}` : "",
      kind: "discrepancy",
    });

    // 2. Arch Space & Carey (5–5) — strictly objective values, NO treatment directives
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "SPACE_REQ_U10", "المساحة المطلوبة العلوية U10 (15–25)", "Upper Required Space U10 (15–25)", bolton.u10, "mm", { kind: "predicted" });
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "SPACE_DISC_U", "فارق المسافة العلوي (المتاح − المطلوب)", "Upper Arch Space Discrepancy", bolton.upperDiscrepancy, "mm", {
      normRange: "0 ± 1.0 mm",
      interpretation: finite(bolton.upperDiscrepancy)
        ? bolton.upperDiscrepancy < 0 ? "عجز مسافة علوي (التقدير السريري للطبيب)" : bolton.upperDiscrepancy > 1 ? "فائض مسافة علوي" : "مسافة علوية متوازنة"
        : "",
      signed: true,
      kind: "discrepancy",
    });
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "SPACE_REQ_L10", "المساحة المطلوبة السفلية L10 (45–35)", "Lower Required Space L10 (45–35)", bolton.l10, "mm", { kind: "predicted" });
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "SPACE_DISC_L", "فارق المسافة السفلي قبل سبي (المتاح − المطلوب)", "Lower Space Discrepancy (pre-Spee)", bolton.lowerDiscrepancy, "mm", {
      normRange: "0 ± 1.0 mm",
      signed: true,
      kind: "discrepancy",
    });
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "CAREY_SPEE_NEEDED", "مساحة تسوية منحنى سبي المطلوبة", "Curve of Spee Leveling Space", comp.speeSpaceNeeded, "mm", {
      normRange: "0.0 mm (Spee ≤ 1 mm)",
      kind: "predicted",
    });
    push("space_carey", "تحليل المسافة وكاري (Arch Space & Carey)", "Arch Space & Carey Analysis", "CAREY_NET_LOWER", "صافي فارق المسافة السفلي (Carey)", "Carey Net Lower Discrepancy", comp.careyNetLower, "mm", {
      normRange: "0 ± 1.0 mm",
      interpretation: finite(comp.careyNetLower)
        ? comp.careyNetLower < 0 ? "عجز مسافة سفلي بعد احتساب سبي (القرار للطبيب)" : comp.careyNetLower > 1 ? "فائض مسافة سفلي" : "مسافة سفلية متوازنة"
        : "",
      signed: true,
      kind: "discrepancy",
    });

    // 3. Pont's Index (Contextual Guidance)
    push("pont", "مؤشر بونت (Pont — استرشادي سياقي)", "Pont's Index (Contextual)", "PONT_PREMOLAR_IDEAL", "عرض الضواحك المرجعي (Pont 4-4)", "Pont Ideal Premolar Width (4-4)", comp.pontPremolarIdeal, "mm", {
      formulaDesc: "SI × 100 / 80",
      kind: "predicted",
    });
    push("pont", "مؤشر بونت (Pont — استرشادي سياقي)", "Pont's Index (Contextual)", "PONT_PREMOLAR_DIFF", "فارق عرض الضواحك (Pont 4-4)", "Pont Premolar Difference (4-4)", comp.pontPremolarDiff, "mm", {
      normRange: "0 ± 1.0 mm (استرشادي)",
      signed: true,
      kind: "discrepancy",
    });
    push("pont", "مؤشر بونت (Pont — استرشادي سياقي)", "Pont's Index (Contextual)", "PONT_MOLAR_IDEAL", "عرض الأرحاء المرجعي (Pont 6-6)", "Pont Ideal Molar Width (6-6)", comp.pontMolarIdeal, "mm", {
      formulaDesc: "SI × 100 / 64",
      kind: "predicted",
    });
    push("pont", "مؤشر بونت (Pont — استرشادي سياقي)", "Pont's Index (Contextual)", "PONT_MOLAR_DIFF", "فارق عرض الأرحاء (Pont 6-6)", "Pont Molar Difference (6-6)", comp.pontMolarDiff, "mm", {
      normRange: "0 ± 1.0 mm (استرشادي)",
      signed: true,
      kind: "discrepancy",
    });

    // 4. Linder–Harth Index
    push("linder", "مؤشر ليندر-هارث (Linder–Harth)", "Linder–Harth Index", "LINDER_PREMOLAR_IDEAL", "عرض الضواحك المرجعي (Linder–Harth 4-4)", "Linder–Harth Ideal Premolar (4-4)", comp.linderPremolarIdeal, "mm", {
      formulaDesc: "SI × 100 / 85",
      kind: "predicted",
    });
    push("linder", "مؤشر ليندر-هارث (Linder–Harth)", "Linder–Harth Index", "LINDER_PREMOLAR_DIFF", "فارق عرض الضواحك (Linder–Harth 4-4)", "Linder–Harth Premolar Diff (4-4)", comp.linderPremolarDiff, "mm", {
      normRange: "0 ± 1.0 mm (استرشادي)",
      signed: true,
      kind: "discrepancy",
    });
    push("linder", "مؤشر ليندر-هارث (Linder–Harth)", "Linder–Harth Index", "LINDER_MOLAR_IDEAL", "عرض الأرحاء المرجعي (Linder–Harth 6-6)", "Linder–Harth Ideal Molar (6-6)", comp.linderMolarIdeal, "mm", {
      formulaDesc: "SI × 100 / 65",
      kind: "predicted",
    });
    push("linder", "مؤشر ليندر-هارث (Linder–Harth)", "Linder–Harth Index", "LINDER_MOLAR_DIFF", "فارق عرض الأرحاء (Linder–Harth 6-6)", "Linder–Harth Molar Diff (6-6)", comp.linderMolarDiff, "mm", {
      normRange: "0 ± 1.0 mm (استرشادي)",
      signed: true,
      kind: "discrepancy",
    });

    // 5. Korkhaus Anterior Length
    push("korkhaus", "مؤشر كوركهاوس (Korkhaus Lu)", "Korkhaus Anterior Length", "KORKHAUS_IDEAL_LU", "طول القوس الأمامي المرجعي (Korkhaus Lu)", "Korkhaus Ideal Lu", comp.korkhausIdealLu, "mm", {
      formulaDesc: "SI × 100 / 160",
      kind: "predicted",
    });
    push("korkhaus", "مؤشر كوركهاوس (Korkhaus Lu)", "Korkhaus Anterior Length", "KORKHAUS_DIFF", "فارق طول القوس الأمامي (Korkhaus)", "Korkhaus Difference (Lu)", comp.korkhausDiff, "mm", {
      normRange: "0 ± 1.5 mm",
      interpretation: finite(comp.korkhausDiff)
        ? comp.korkhausDiff > 1.5 ? "طول أمامي أكبر من المرجع" : comp.korkhausDiff < -1.5 ? "طول أمامي أقل من المرجع" : "ضمن النطاق المرجعي"
        : "",
      signed: true,
      kind: "discrepancy",
    });

    // 6. Ashley–Howe Basal Index (Reference range ONLY — clinician decides)
    push("ashley", "مؤشر آشلي-هاو (Ashley–Howe)", "Ashley–Howe Basal Index", "ASHLEY_HOWE_PCT", "نسبة العرض القاعدي PMBAW% (Ashley–Howe)", "Ashley–Howe PMBAW%", comp.ashleyHowePct, "%", {
      normRange: "≥44% كافٍ · 37–44% حدّي · ≤37% ضيّق",
      interpretation: finite(comp.ashleyHowePct)
        ? comp.ashleyHowePct >= 44
          ? "نسبة قاعدية ≥44% (القرار السريري للطبيب)"
          : comp.ashleyHowePct <= 37
            ? "نسبة قاعدية ≤37% (القرار السريري للطبيب)"
            : "نسبة قاعدية ضمن النطاق الحدّي 37–44% (القرار للطبيب)"
        : "",
      formulaDesc: "PMBAW / TTM(16–26) × 100",
      kind: "index",
    });
    push("ashley", "مؤشر آشلي-هاو (Ashley–Howe)", "Ashley–Howe Basal Index", "ASHLEY_EXPANSION_DIFF", "فارق القاعدة عن القطر (PMBAW − PMD)", "Ashley–Howe (PMBAW − PMD)", comp.ashleyExpansionDiff, "mm", {
      normRange: "> 0 mm (PMBAW > PMD)",
      signed: true,
      kind: "discrepancy",
    });

    // 7. Little's Irregularity Index
    push("little", "مؤشر عدم الانتظام (Little's Index)", "Little's Irregularity Index", "LITTLE_SUM", "مجموع انزياح نقاط التماس الأمامية (Little)", "Little's Irregularity Sum", comp.littleSum, "mm", {
      normRange: "0–1 mm مثالي · 1–3 طفيف · 4–6 متوسط · ≥7 شديد",
      interpretation: typeof comp.littleSeverity === "string" ? comp.littleSeverity : "",
      kind: "index",
    });

    // 8. Peck & Peck Index (42, 41, 31, 32)
    const peckItems: Array<[string, string, string, string]> = [
      ["peck42", "PECK_42", "نسبة Peck & Peck للسن #42 (MD/FL)", "90–95%"],
      ["peck41", "PECK_41", "نسبة Peck & Peck للسن #41 (MD/FL)", "88–92%"],
      ["peck31", "PECK_31", "نسبة Peck & Peck للسن #31 (MD/FL)", "88–92%"],
      ["peck32", "PECK_32", "نسبة Peck & Peck للسن #32 (MD/FL)", "90–95%"],
    ];
    for (const [fieldKey, metricKey, labelAr, normRange] of peckItems) {
      const val = comp[fieldKey];
      const maxRef = normRange.startsWith("88") ? 92 : 95;
      const minRef = normRange.startsWith("88") ? 88 : 90;
      push("peck", "مؤشر بيك وبيك (Peck & Peck)", "Peck & Peck Index", metricKey, labelAr, `Peck & Peck #${fieldKey.slice(4)} (MD/FL)`, val, "%", {
        normRange,
        interpretation: finite(val)
          ? val > maxRef ? "أعلى من النطاق المرجعي" : val < minRef ? "أقل من النطاق المرجعي" : "ضمن النطاق المرجعي"
          : "",
        formulaDesc: "MD / FL × 100",
        kind: "index",
      });
    }

    return out;
  }

  // ==================== MIXED DENTITION SUITE ====================
  const mInp = draft.input.measurements;
  const sexAr = mInp.sex === "male" ? "جدول الذكور" : "جدول الإناث";
  const canineModeAr = mInp.canineSource === "radiographic" ? "ناب أشعة هوكابا" : "ناب تقديري حسابي";

  // 1. Incisor Sums & Effective Space Available
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_SUM_UPPER_INC", "مجموع القواطع العلوية الدائمة (12–22)", "Upper Permanent Incisors Sum (12–22)", comp.sumUpperIncisors, "mm", { kind: "recorded" });
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_SUM_LOWER_INC", "مجموع القواطع السفلية الدائمة (42–32)", "Lower Permanent Incisors Sum (42–32)", comp.sumLowerIncisors, "mm", {
    normRange: "19.5 – 25.5 mm (نطاق جدول مويرز)",
    interpretation: comp.incisorRangeValid === false && typeof comp.incisorRangeWarningAr === "string" ? comp.incisorRangeWarningAr : "",
    kind: "recorded",
  });
  for (const [q, qAr] of [["UR", "علوي أيمن UR"], ["UL", "علوي أيسر UL"], ["LR", "سفلي أيمن LR"], ["LL", "سفلي أيسر LL"]] as const) {
    push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", `MIX_SPACE_${q}`, `المساحة الخلفية المتاحة (${qAr})`, `Effective Posterior Space (${q})`, comp[`effectiveSpace${q}`], "mm", { kind: "recorded" });
  }
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_POST_SPACE_U", "إجمالي المساحة الخلفية العلوية (UR+UL)", "Total Upper Posterior Space", comp.totalPostSpaceUpper, "mm", { kind: "recorded" });
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_POST_SPACE_L", "إجمالي المساحة الخلفية السفلية (LR+LL)", "Total Lower Posterior Space", comp.totalPostSpaceLower, "mm", { kind: "recorded" });
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_ARCH_SPACE_U", "محيط القوس العلوي المتاح الكلي", "Total Upper Arch Space Available", comp.totalSpaceAvailUpper, "mm", { kind: "recorded" });
  push("mixed_space", "مجموع القواطع والمساحة المتاحة", "Incisors & Space Available", "MIX_ARCH_SPACE_L", "محيط القوس السفلي المتاح الكلي", "Total Lower Arch Space Available", comp.totalSpaceAvailLower, "mm", { kind: "recorded" });

  // 2. Moyers (explicit sex & confidence percentile)
  const moyersTitleAr = `مويرز (Moyers · ${mInp.moyersConfidence}% · ${sexAr})`;
  const moyersTitleEn = `Moyers (${mInp.moyersConfidence}% · ${mInp.sex === "male" ? "Male" : "Female"})`;
  push("moyers", moyersTitleAr, moyersTitleEn, "MOYERS_PRED_U", `المتوقع للربع العلوي 3+4+5 (Moyers ${mInp.moyersConfidence}%)`, `Moyers Predicted Upper Quad (${mInp.moyersConfidence}%)`, comp.moyersUpperQuad, "mm", { kind: "predicted" });
  push("moyers", moyersTitleAr, moyersTitleEn, "MOYERS_PRED_L", `المتوقع للربع السفلي 3+4+5 (Moyers ${mInp.moyersConfidence}%)`, `Moyers Predicted Lower Quad (${mInp.moyersConfidence}%)`, comp.moyersLowerQuad, "mm", { kind: "predicted" });
  for (const [q, qAr] of [["UR", "UR"], ["UL", "UL"], ["LR", "LR"], ["LL", "LL"]] as const) {
    push("moyers", moyersTitleAr, moyersTitleEn, `MOYERS_DISC_${q}`, `فارق مويرز (${qAr}) — المتاح − المتوقع`, `Moyers Discrepancy (${q})`, comp[`moyersDisc${q}`], "mm", { signed: true, kind: "discrepancy" });
  }
  push("moyers", moyersTitleAr, moyersTitleEn, "MOYERS_TOTAL_U", "إجمالي فارق مويرز العلوي (UR+UL)", "Moyers Total Upper Discrepancy", comp.moyersTotalUpperDisc, "mm", { signed: true, kind: "discrepancy" });
  push("moyers", moyersTitleAr, moyersTitleEn, "MOYERS_TOTAL_L", "إجمالي فارق مويرز السفلي (LR+LL)", "Moyers Total Lower Discrepancy", comp.moyersTotalLowerDisc, "mm", { signed: true, kind: "discrepancy" });

  // 3. Tanaka & Johnston (1974)
  push("tanaka", "تاناكا وجونستون (Tanaka–Johnston 1974)", "Tanaka–Johnston (1974)", "TJ_PRED_U", "المتوقع للربع العلوي 3+4+5 (Tanaka–Johnston)", "Tanaka–Johnston Predicted Upper Quad", comp.tjUpperQuad, "mm", { formulaDesc: "∑(42–32)/2 + 11.0", kind: "predicted" });
  push("tanaka", "تاناكا وجونستون (Tanaka–Johnston 1974)", "Tanaka–Johnston (1974)", "TJ_PRED_L", "المتوقع للربع السفلي 3+4+5 (Tanaka–Johnston)", "Tanaka–Johnston Predicted Lower Quad", comp.tjLowerQuad, "mm", { formulaDesc: "∑(42–32)/2 + 10.5", kind: "predicted" });
  for (const q of ["UR", "UL", "LR", "LL"] as const) {
    push("tanaka", "تاناكا وجونستون (Tanaka–Johnston 1974)", "Tanaka–Johnston (1974)", `TJ_DISC_${q}`, `فارق تاناكا وجونستون (${q})`, `Tanaka–Johnston Discrepancy (${q})`, comp[`tjDisc${q}`], "mm", { signed: true, kind: "discrepancy" });
  }
  push("tanaka", "تاناكا وجونستون (Tanaka–Johnston 1974)", "Tanaka–Johnston (1974)", "TJ_TOTAL_U", "إجمالي فارق تاناكا وجونستون العلوي (UR+UL)", "Tanaka–Johnston Total Upper Discrepancy", comp.tjTotalUpperDisc, "mm", { signed: true, kind: "discrepancy" });
  push("tanaka", "تاناكا وجونستون (Tanaka–Johnston 1974)", "Tanaka–Johnston (1974)", "TJ_TOTAL_L", "إجمالي فارق تاناكا وجونستون السفلي (LR+LL)", "Tanaka–Johnston Total Lower Discrepancy", comp.tjTotalLowerDisc, "mm", { signed: true, kind: "discrepancy" });

  // 4. Nance Radiographic (1947)
  for (const q of ["UR", "UL", "LR", "LL"] as const) {
    push("nance_rad", `نانس الشعاعي (Nance 1947 · ${canineModeAr})`, "Nance Radiographic (1947)", `NANCE_PRED_${q}`, `المطلوب الشعاعي الخام 3+4+5 (${q})`, `Nance Raw X-ray 3+4+5 (${q})`, comp[`nanceRadPred${q}`], "mm", { kind: "predicted" });
    push("nance_rad", `نانس الشعاعي (Nance 1947 · ${canineModeAr})`, "Nance Radiographic (1947)", `NANCE_DISC_${q}`, `فارق نانس الشعاعي (${q})`, `Nance Radiographic Discrepancy (${q})`, comp[`nanceRadDisc${q}`], "mm", { signed: true, kind: "discrepancy" });
  }
  push("nance_rad", `نانس الشعاعي (Nance 1947 · ${canineModeAr})`, "Nance Radiographic (1947)", "NANCE_TOTAL_U", "إجمالي فارق نانس الشعاعي العلوي (UR+UL)", "Nance Total Upper Discrepancy", comp.nanceRadTotalUpperDisc, "mm", { signed: true, kind: "discrepancy" });
  push("nance_rad", `نانس الشعاعي (Nance 1947 · ${canineModeAr})`, "Nance Radiographic (1947)", "NANCE_TOTAL_L", "إجمالي فارق نانس الشعاعي السفلي (LR+LL)", "Nance Total Lower Discrepancy", comp.nanceRadTotalLowerDisc, "mm", { signed: true, kind: "discrepancy" });

  // 5. Huckaba (1964) Magnification-Corrected + Separated Canine Values
  for (const q of ["UR", "UL", "LR", "LL"] as const) {
    push("huckaba", `هوكابا المصحّح للتكبير (Huckaba 1964 · ${canineModeAr})`, "Huckaba Corrected (1964)", `HUCKABA_PRED_${q}`, `العرض الحقيقي المصحّح 3+4+5 (${q})`, `Huckaba True 3+4+5 (${q})`, comp[`huckabaPred${q}`], "mm", { kind: "predicted" });
    push("huckaba", `هوكابا المصحّح للتكبير (Huckaba 1964 · ${canineModeAr})`, "Huckaba Corrected (1964)", `HUCKABA_DISC_${q}`, `فارق هوكابا المصحّح (${q})`, `Huckaba Discrepancy (${q})`, comp[`huckabaDisc${q}`], "mm", { signed: true, kind: "discrepancy" });
  }
  push("huckaba", `هوكابا المصحّح للتكبير (Huckaba 1964 · ${canineModeAr})`, "Huckaba Corrected (1964)", "HUCKABA_TOTAL_U", "إجمالي فارق هوكابا العلوي (UR+UL)", "Huckaba Total Upper Discrepancy", comp.huckabaTotalUpperDisc, "mm", { signed: true, kind: "discrepancy" });
  push("huckaba", `هوكابا المصحّح للتكبير (Huckaba 1964 · ${canineModeAr})`, "Huckaba Corrected (1964)", "HUCKABA_TOTAL_L", "إجمالي فارق هوكابا السفلي (LR+LL)", "Huckaba Total Lower Discrepancy", comp.huckabaTotalLowerDisc, "mm", { signed: true, kind: "discrepancy" });

  // Separated Canine Values (Predicted vs Huckaba Radiographic True — never mixed!)
  push("canine", "تقييم الناب غير البازغ (التنبؤ الحسابي مقابل قياس الأشعة)", "Unerupted Canine (Predicted vs X-ray)", "CANINE_PRED_U", "الناب العلوي بالتقدير الحسابي (ليس قياس أشعة)", "Predicted Upper Canine (Estimator)", comp.predictedCanineU, "mm", { kind: "predicted" });
  push("canine", "تقييم الناب غير البازغ (التنبؤ الحسابي مقابل قياس الأشعة)", "Unerupted Canine (Predicted vs X-ray)", "CANINE_PRED_L", "الناب السفلي بالتقدير الحسابي (ليس قياس أشعة)", "Predicted Lower Canine (Estimator)", comp.predictedCanineL, "mm", { kind: "predicted" });
  for (const [q, fdi] of [["UR", "#13"], ["UL", "#23"], ["LR", "#43"], ["LL", "#33"]] as const) {
    push("canine", "تقييم الناب غير البازغ (التنبؤ الحسابي مقابل قياس الأشعة)", "Unerupted Canine (Predicted vs X-ray)", `CANINE_XRAY_TRUE_${q}`, `الناب ${fdi} من الأشعة المصحّح بهوكابا (${q})`, `Huckaba True X-ray Canine ${fdi} (${q})`, comp[`huckabaTrueCanine${q}`], "mm", { kind: "recorded" });
  }

  // 6. Hixon & Oldfather (1958 — Lower Arch Only)
  const hixonLr = comp.hixonDiscLR;
  const hixonLl = comp.hixonDiscLL;
  const hixonTotalL = finite(hixonLr) && finite(hixonLl) ? Number((hixonLr + hixonLl).toFixed(1)) : null;
  push("hixon", "هيكسون وأولدفادر (Hixon–Oldfather 1958 — السفلي فقط)", "Hixon–Oldfather (1958 — Lower Only)", "HIXON_PRED_LR", "المتوقع السفلي الأيمن 3+4+5 (Hixon–Oldfather)", "Hixon–Oldfather Predicted LR", comp.hixonPredLR, "mm", { kind: "predicted" });
  push("hixon", "هيكسون وأولدفادر (Hixon–Oldfather 1958 — السفلي فقط)", "Hixon–Oldfather (1958 — Lower Only)", "HIXON_PRED_LL", "المتوقع السفلي الأيسر 3+4+5 (Hixon–Oldfather)", "Hixon–Oldfather Predicted LL", comp.hixonPredLL, "mm", { kind: "predicted" });
  push("hixon", "هيكسون وأولدفادر (Hixon–Oldfather 1958 — السفلي فقط)", "Hixon–Oldfather (1958 — Lower Only)", "HIXON_DISC_LR", "فارق هيكسون وأولدفادر السفلي الأيمن (LR)", "Hixon–Oldfather Discrepancy LR", hixonLr, "mm", { signed: true, kind: "discrepancy" });
  push("hixon", "هيكسون وأولدفادر (Hixon–Oldfather 1958 — السفلي فقط)", "Hixon–Oldfather (1958 — Lower Only)", "HIXON_DISC_LL", "فارق هيكسون وأولدفادر السفلي الأيسر (LL)", "Hixon–Oldfather Discrepancy LL", hixonLl, "mm", { signed: true, kind: "discrepancy" });
  push("hixon", "هيكسون وأولدفادر (Hixon–Oldfather 1958 — السفلي فقط)", "Hixon–Oldfather (1958 — Lower Only)", "HIXON_TOTAL_L", "إجمالي فارق هيكسون وأولدفادر السفلي (LR+LL)", "Hixon–Oldfather Total Lower Discrepancy", hixonTotalL, "mm", { signed: true, kind: "discrepancy" });

  // 7. Staley & Kerber (1980 — Lower Arch Only)
  const staleyLr = comp.staleyDiscLR;
  const staleyLl = comp.staleyDiscLL;
  const staleyTotalL = finite(staleyLr) && finite(staleyLl) ? Number((staleyLr + staleyLl).toFixed(1)) : null;
  push("staley", "ستالي وكيربر (Staley–Kerber 1980 — السفلي فقط)", "Staley–Kerber (1980 — Lower Only)", "STALEY_PRED_LR", "المتوقع السفلي الأيمن 3+4+5 (Staley–Kerber)", "Staley–Kerber Predicted LR", comp.staleyPredLR, "mm", { kind: "predicted" });
  push("staley", "ستالي وكيربر (Staley–Kerber 1980 — السفلي فقط)", "Staley–Kerber (1980 — Lower Only)", "STALEY_PRED_LL", "المتوقع السفلي الأيسر 3+4+5 (Staley–Kerber)", "Staley–Kerber Predicted LL", comp.staleyPredLL, "mm", { kind: "predicted" });
  push("staley", "ستالي وكيربر (Staley–Kerber 1980 — السفلي فقط)", "Staley–Kerber (1980 — Lower Only)", "STALEY_DISC_LR", "فارق ستالي وكيربر السفلي الأيمن (LR)", "Staley–Kerber Discrepancy LR", staleyLr, "mm", { signed: true, kind: "discrepancy" });
  push("staley", "ستالي وكيربر (Staley–Kerber 1980 — السفلي فقط)", "Staley–Kerber (1980 — Lower Only)", "STALEY_DISC_LL", "فارق ستالي وكيربر السفلي الأيسر (LL)", "Staley–Kerber Discrepancy LL", staleyLl, "mm", { signed: true, kind: "discrepancy" });
  push("staley", "ستالي وكيربر (Staley–Kerber 1980 — السفلي فقط)", "Staley–Kerber (1980 — Lower Only)", "STALEY_TOTAL_L", "إجمالي فارق ستالي وكيربر السفلي (LR+LL)", "Staley–Kerber Total Lower Discrepancy", staleyTotalL, "mm", { signed: true, kind: "discrepancy" });

  // 8. Nance Leeway Space & Incisor Liability
  for (const q of ["UR", "UL", "LR", "LL"] as const) {
    push("leeway", "مساحة Leeway وفارق القواطع (Incisor Liability)", "Nance Leeway & Incisor Liability", `LEEWAY_${q}`, `مساحة Leeway (${q}) — لبنية c+d+e − هوكابا 3+4+5`, `Nance Leeway (${q})`, comp[`leeway${q}`], "mm", { signed: true, kind: "discrepancy" });
  }
  push("leeway", "مساحة Leeway وفارق القواطع (Incisor Liability)", "Nance Leeway & Incisor Liability", "LEEWAY_TOTAL_U", "إجمالي مساحة Leeway العلوية (UR+UL)", "Total Upper Leeway Space", comp.totalUpperLeeway, "mm", { normRange: "~1.8 mm (0.9 mm / side)", signed: true, kind: "discrepancy" });
  push("leeway", "مساحة Leeway وفارق القواطع (Incisor Liability)", "Nance Leeway & Incisor Liability", "LEEWAY_TOTAL_L", "إجمالي مساحة Leeway السفلية (LR+LL)", "Total Lower Leeway Space", comp.totalLowerLeeway, "mm", { normRange: "~3.4 mm (1.7 mm / side)", signed: true, kind: "discrepancy" });
  push("leeway", "مساحة Leeway وفارق القواطع (Incisor Liability)", "Nance Leeway & Incisor Liability", "INCISOR_LIAB_U", "فارق عرض القواطع العلوية (Incisor Liability U)", "Upper Incisor Liability", comp.upperIncisorLiability, "mm", { normRange: "~+7.0 mm", signed: true, kind: "discrepancy" });
  push("leeway", "مساحة Leeway وفارق القواطع (Incisor Liability)", "Nance Leeway & Incisor Liability", "INCISOR_LIAB_L", "فارق عرض القواطع السفلية (Incisor Liability L)", "Lower Incisor Liability", comp.lowerIncisorLiability, "mm", { normRange: "~+5.0 mm", signed: true, kind: "discrepancy" });

  return out;
}
