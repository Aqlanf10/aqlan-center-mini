import { DentitionStage } from "../types";

export const EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS: Record<string, number> = {
  "16": 10.2, "15": 6.8, "14": 7.0, "13": 7.8, "12": 6.6, "11": 8.6,
  "21": 8.6, "22": 6.6, "23": 7.8, "24": 7.0, "25": 6.8, "26": 10.2,
  "46": 11.0, "45": 7.1, "44": 7.0, "43": 6.8, "42": 5.9, "41": 5.4,
  "31": 5.4, "32": 5.9, "33": 6.8, "34": 7.0, "35": 7.1, "36": 11.0,
};

export const EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE = { upper: 70.5, lower: 62.5 } as const;

function isValidPos(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isValidNonNeg(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/**
 * Bolton Tooth-Size & Arch Space Discrepancy Analysis
 * - Empty is NEVER 0: missing any required tooth width or space input yields null.
 * - Strict 3-stage dentition guard ('primary' | 'mixed' | 'permanent'): valid ONLY in permanent dentition.
 */
export function computeBoltonAndSpace(
  toothWidths: Record<string, number>,
  spaceAvailableUpper: number | null,
  spaceAvailableLower: number | null,
  dentitionType: DentitionStage = 'permanent',
) {
  const dentitionGuardValid = dentitionType === 'permanent';
  const dentitionGuardWarningAr = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'تحذير مرحلة الإطباق: الإطباق اللبني (Primary) لا يخضع لتحليل بولتون أو معادلات الإطباق الدائم؛ يرجى التوثيق السريري دون تطبيق نسب الأسنان الدائمة.'
    : 'تحذير علمي: تحليل بولتون (77.2% للأمامية و91.3% للكلية) مخصص للإطباق الدائم المكتمل فقط ولا يطبّق على الإطباق المختلط قبل بزوغ الأنياب والضواحك الدائمة.';
  const dentitionGuardWarningEn = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'Dentition-stage guard: Primary dentition is incompatible with permanent Bolton and arch space ratios.'
    : 'Scientific guard: Bolton ratios (77.2% anterior / 91.3% overall) apply strictly to permanent dentition and must not be used in mixed dentition.';

  const upper6 = ['13', '12', '11', '21', '22', '23'];
  const lower6 = ['43', '42', '41', '31', '32', '33'];
  const upper10 = ['15', '14', '13', '12', '11', '21', '22', '23', '24', '25'];
  const lower10 = ['45', '44', '43', '42', '41', '31', '32', '33', '34', '35'];
  const upper12 = ['16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26'];
  const lower12 = ['46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36'];

  const safeWidths = toothWidths ?? {};
  const sumStrict = (keys: string[]): number | null => {
    let acc = 0;
    for (const k of keys) {
      const v = safeWidths[k];
      if (!isValidPos(v)) return null;
      acc += v;
    }
    return Number(acc.toFixed(1));
  };

  const u6 = sumStrict(upper6);
  const l6 = sumStrict(lower6);
  const u10 = sumStrict(upper10);
  const l10 = sumStrict(lower10);
  const u12 = sumStrict(upper12);
  const l12 = sumStrict(lower12);

  const anteriorRatio =
    dentitionGuardValid && u6 !== null && l6 !== null && u6 > 0
      ? Number(((l6 / u6) * 100).toFixed(1))
      : null;
  const overallRatio =
    dentitionGuardValid && u12 !== null && l12 !== null && u12 > 0
      ? Number(((l12 / u12) * 100).toFixed(1))
      : null;

  const anteriorExcess =
    anteriorRatio !== null && u6 !== null && l6 !== null
      ? anteriorRatio > 77.2
        ? Number((l6 - (u6 * 77.2) / 100).toFixed(1))
        : Number((u6 - (l6 * 100) / 77.2).toFixed(1))
      : null;

  const overallExcess =
    overallRatio !== null && u12 !== null && l12 !== null
      ? overallRatio > 91.3
        ? Number((l12 - (u12 * 91.3) / 100).toFixed(1))
        : Number((u12 - (l12 * 100) / 91.3).toFixed(1))
      : null;

  const upperDiscrepancy =
    dentitionGuardValid && isValidPos(spaceAvailableUpper) && u10 !== null
      ? Number((spaceAvailableUpper - u10).toFixed(1))
      : null;
  const lowerDiscrepancy =
    dentitionGuardValid && isValidPos(spaceAvailableLower) && l10 !== null
      ? Number((spaceAvailableLower - l10).toFixed(1))
      : null;

  return {
    dentitionType,
    dentitionGuardValid,
    dentitionGuardWarningAr,
    dentitionGuardWarningEn,
    u6,
    l6,
    u10,
    l10,
    u12,
    l12,
    anteriorRatio,
    overallRatio,
    anteriorExcess,
    anteriorExcessArch: anteriorRatio !== null ? (anteriorRatio > 77.2 ? ('lower' as const) : ('upper' as const)) : null,
    overallExcess,
    overallExcessArch: overallRatio !== null ? (overallRatio > 91.3 ? ('lower' as const) : ('upper' as const)) : null,
    upperDiscrepancy,
    lowerDiscrepancy,
  };
}

/**
 * Permanent Dentition Comprehensive Model Analyses Suite:
 * Bolton, Upper Arch Perimeter, Carey's Lower Discrepancy, Pont's Index (Contextual),
 * Linder-Harth, Korkhaus, Ashley-Howe (Inference I & II), Little's Index, Peck & Peck
 */
export interface PermanentCastInputs {
  intercanineU: number | null;
  intercanineL: number | null;
  interpremolarU: number | null;
  premolarDiameterPmdU: number | null;
  intermolarU: number | null;
  intermolarL: number | null;
  anteriorArchLenU: number | null;
  premolarBasalWidthU: number | null;
  curveOfSpee: number | null;
  overjet: number | null;
  overbite: number | null;
  littleContacts: [number | null, number | null, number | null, number | null, number | null];
  flWidths: Record<'42' | '41' | '31' | '32', number | null>;
}

export function createEmptyPermanentCastInputs(): PermanentCastInputs {
  return {
    intercanineU: null,
    intercanineL: null,
    interpremolarU: null,
    premolarDiameterPmdU: null,
    intermolarU: null,
    intermolarL: null,
    anteriorArchLenU: null,
    premolarBasalWidthU: null,
    curveOfSpee: null,
    overjet: null,
    overbite: null,
    littleContacts: [null, null, null, null, null],
    flWidths: { '42': null, '41': null, '31': null, '32': null },
  };
}

export const EDUCATIONAL_EXAMPLE_PERMANENT_CAST: PermanentCastInputs = {
  intercanineU: 34.0,
  intercanineL: 26.0,
  interpremolarU: 36.5,
  premolarDiameterPmdU: 41.0,
  intermolarU: 46.5,
  intermolarL: 43.0,
  anteriorArchLenU: 18.5,
  premolarBasalWidthU: 42.5,
  curveOfSpee: 2.0,
  overjet: 3.5,
  overbite: 2.5,
  littleContacts: [1.0, 1.5, 1.0, 1.5, 0.5],
  flWidths: { '42': 6.3, '41': 6.0, '31': 6.0, '32': 6.3 },
};

function classifyArchLengthDiscrepancy(disc: number | null): string | null {
  if (disc === null) return null;
  if (disc >= 0) return 'مسافة كافية / فراغات — بدون خلع';
  const deficit = Math.abs(disc);
  if (deficit <= 2.5) return 'عجز بسيط (0–2.5 مم) — برد جانبي (IPR / Stripping)';
  if (deficit <= 5.0) return 'عجز متوسط (2.5–5 مم) — حالة حدّية / خلع ضواحك ثانية';
  return 'عجز شديد (>5 مم) — يوصى بخلع الضواحك الأولى غالباً';
}

export function computePermanentModelSuite(
  toothWidths: Record<string, number>,
  spaceAvailableUpper: number | null,
  spaceAvailableLower: number | null,
  cast: PermanentCastInputs,
  dentitionType: DentitionStage = 'permanent',
) {
  const bolton = computeBoltonAndSpace(toothWidths, spaceAvailableUpper, spaceAvailableLower, dentitionType);
  const dentitionGuardValid = dentitionType === 'permanent';
  const dentitionGuardWarningAr = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'تحذير مرحلة الإطباق: الإطباق اللبني (Primary) لا يخضع لمؤشرات الإطباق الدائم (بولتون / بونت / آشلي هاو / كاري).'
    : 'تحذير مرحلة الإطباق: مؤشرات بولتون وبونت وآشلي هاو مخصصة للإطباق الدائم فقط؛ استعمل تبويب التحليل المختلط (Moyers / Tanaka & Johnston / Nance) لحالات الإطباق المختلط.';
  const dentitionGuardWarningEn = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'Dentition-stage guard: Permanent dentition model indices (Bolton, Pont, Ashley-Howe, Carey) are not applicable to primary dentition.'
    : 'Dentition-stage guard: Bolton, Pont, and Ashley-Howe indices apply strictly to permanent dentition; use Mixed Dentition analyses (Moyers / Tanaka & Johnston / Nance) for mixed dentition.';

  const safeWidths = toothWidths ?? {};
  const upperIncKeys = ['12', '11', '21', '22'] as const;
  const siUpper =
    dentitionGuardValid && upperIncKeys.every((k) => isValidPos(safeWidths[k]))
      ? Number(upperIncKeys.reduce((s, k) => s + safeWidths[k], 0).toFixed(1))
      : null;

  // 1. Pont's Index (Contextual only)
  const pontPremolarIdeal = siUpper !== null ? Number(((siUpper * 100) / 80).toFixed(1)) : null;
  const pontMolarIdeal = siUpper !== null ? Number(((siUpper * 100) / 64).toFixed(1)) : null;
  const pontPremolarDiff =
    pontPremolarIdeal !== null && isValidPos(cast.interpremolarU)
      ? Number((cast.interpremolarU - pontPremolarIdeal).toFixed(1))
      : null;
  const pontMolarDiff =
    pontMolarIdeal !== null && isValidPos(cast.intermolarU)
      ? Number((cast.intermolarU - pontMolarIdeal).toFixed(1))
      : null;

  // 2. Linder-Harth Index
  const linderPremolarIdeal = siUpper !== null ? Number(((siUpper * 100) / 85).toFixed(1)) : null;
  const linderMolarIdeal = siUpper !== null ? Number(((siUpper * 100) / 65).toFixed(1)) : null;
  const linderPremolarDiff =
    linderPremolarIdeal !== null && isValidPos(cast.interpremolarU)
      ? Number((cast.interpremolarU - linderPremolarIdeal).toFixed(1))
      : null;
  const linderMolarDiff =
    linderMolarIdeal !== null && isValidPos(cast.intermolarU)
      ? Number((cast.intermolarU - linderMolarIdeal).toFixed(1))
      : null;

  // 3. Korkhaus Analysis
  const korkhausIdealLu = siUpper !== null ? Number(((siUpper * 100) / 160).toFixed(1)) : null;
  const korkhausDiff =
    korkhausIdealLu !== null && isValidPos(cast.anteriorArchLenU)
      ? Number((cast.anteriorArchLenU - korkhausIdealLu).toFixed(1))
      : null;

  // 4. Ashley-Howe Analysis
  const ashleyExpansionDiff =
    dentitionGuardValid && isValidPos(cast.premolarBasalWidthU) && isValidPos(cast.premolarDiameterPmdU)
      ? Number((cast.premolarBasalWidthU - cast.premolarDiameterPmdU).toFixed(1))
      : null;
  const ashleyExpansionPossible = ashleyExpansionDiff !== null ? ashleyExpansionDiff > 0 : null;
  const ashleyInferenceI =
    ashleyExpansionPossible === null
      ? '—'
      : ashleyExpansionPossible
      ? `توسيع القوس ممكن (PMBAW ${cast.premolarBasalWidthU} > PMD ${cast.premolarDiameterPmdU})`
      : `توسيع القوس غير ممكن (PMBAW ${cast.premolarBasalWidthU} ≤ PMD ${cast.premolarDiameterPmdU})`;

  const ashleyHowePct =
    dentitionGuardValid && bolton.u12 !== null && bolton.u12 > 0 && isValidPos(cast.premolarBasalWidthU)
      ? Number(((cast.premolarBasalWidthU / bolton.u12) * 100).toFixed(1))
      : null;
  const ashleyHoweCategory =
    ashleyHowePct === null
      ? '—'
      : ashleyHowePct < 37
      ? 'عجز قاعدة ذروية (<37%) — يميل للخلع'
      : ashleyHowePct <= 44
      ? 'حدّي (37–44%) — Borderline'
      : 'قاعدة ذروية كافية (>44%) — بدون خلع غالباً';

  // 5. Little's Irregularity Index (requires all 5 contact points entered; 0 is valid if explicitly entered)
  const littleAllEntered =
    dentitionGuardValid && cast.littleContacts.every((v) => isValidNonNeg(v));
  const littleSum = littleAllEntered
    ? Number((cast.littleContacts as number[]).reduce((acc, v) => acc + v, 0).toFixed(1))
    : null;
  const littleSeverity =
    littleSum === null
      ? '—'
      : littleSum === 0
      ? 'اصطفاف مثالي (0)'
      : littleSum <= 3
      ? 'عدم انتظام بسيط (1–3)'
      : littleSum <= 6
      ? 'عدم انتظام متوسط (4–6)'
      : littleSum <= 9
      ? 'عدم انتظام شديد (7–9)'
      : 'عدم انتظام شديد جداً (>10)';

  // 6. Peck & Peck Ratio (MD / FL * 100)
  const peckRatio = (fdi: '42' | '41' | '31' | '32') => {
    if (!dentitionGuardValid) return null;
    const md = safeWidths[fdi];
    const fl = cast.flWidths[fdi];
    return isValidPos(md) && isValidPos(fl) ? Number(((md / fl) * 100).toFixed(1)) : null;
  };
  const peck41 = peckRatio('41');
  const peck31 = peckRatio('31');
  const peck42 = peckRatio('42');
  const peck32 = peckRatio('32');

  // 7. Upper Arch Perimeter (u10) & Lower Carey's Analysis (l10 + Curve of Spee compensation)
  const speeSpaceNeeded =
    dentitionGuardValid && isValidNonNeg(cast.curveOfSpee)
      ? cast.curveOfSpee > 1
        ? Number(((cast.curveOfSpee - 1) * 0.5 + 0.5).toFixed(1))
        : 0
      : null;
  const careyNetLower =
    bolton.lowerDiscrepancy !== null
      ? Number((bolton.lowerDiscrepancy - (speeSpaceNeeded ?? 0)).toFixed(1))
      : null;
  const upperArchPlan = classifyArchLengthDiscrepancy(bolton.upperDiscrepancy);
  const careyPlan = classifyArchLengthDiscrepancy(careyNetLower);

  const hasAnyCalculableResult =
    dentitionGuardValid &&
    [
      bolton.anteriorRatio,
      bolton.overallRatio,
      bolton.upperDiscrepancy,
      bolton.lowerDiscrepancy,
      pontPremolarIdeal,
      ashleyHowePct,
      littleSum,
      peck41,
      peck31,
      peck42,
      peck32,
      careyNetLower,
    ].some((v) => v !== null);

  return {
    dentitionType,
    dentitionGuardValid,
    dentitionGuardWarningAr,
    dentitionGuardWarningEn,
    hasAnyCalculableResult,
    bolton,
    siUpper,
    pontPremolarIdeal,
    pontMolarIdeal,
    pontPremolarDiff,
    pontMolarDiff,
    linderPremolarIdeal,
    linderMolarIdeal,
    linderPremolarDiff,
    linderMolarDiff,
    korkhausIdealLu,
    korkhausDiff,
    ashleyExpansionDiff,
    ashleyExpansionPossible,
    ashleyInferenceI,
    ashleyHowePct,
    ashleyHoweCategory,
    littleSum,
    littleSeverity,
    peck41,
    peck31,
    peck42,
    peck32,
    speeSpaceNeeded,
    careyNetLower,
    upperArchPlan,
    careyPlan,
  };
}

/**
 * Mixed Dentition Probability & Prediction Analyses Suite:
 * Moyers (1988) Probability Tables (M/F, 50/75/85/95%), Tanaka & Johnston (1974),
 * Nance Mixed Dentition Radiographic (1947), Huckaba (1964), Hixon & Oldfather (1958),
 * Staley & Kerber (1980), Nance Leeway Space, Incisor Liability
 */
export type MoyersConfidence = 50 | 75 | 85 | 95;

const MOYERS_INCISOR_SUMS = [19.5, 20.0, 20.5, 21.0, 21.5, 22.0, 22.5, 23.0, 23.5, 24.0, 24.5, 25.0, 25.5];

const MOYERS_TABLES: Record<'male' | 'female', Record<'upper' | 'lower', Record<MoyersConfidence, number[]>>> = {
  male: {
    upper: {
      50: [19.7, 19.9, 20.2, 20.4, 20.7, 20.9, 21.2, 21.5, 21.7, 22.0, 22.2, 22.5, 22.7],
      75: [20.3, 20.5, 20.8, 21.0, 21.3, 21.5, 21.8, 22.0, 22.3, 22.5, 22.8, 23.0, 23.3],
      85: [20.6, 20.9, 21.1, 21.3, 21.6, 21.8, 22.1, 22.3, 22.6, 22.8, 23.1, 23.3, 23.6],
      95: [21.2, 21.4, 21.6, 21.9, 22.1, 22.3, 22.6, 22.8, 23.1, 23.4, 23.6, 23.9, 24.1],
    },
    lower: {
      50: [19.5, 19.7, 20.0, 20.2, 20.4, 20.6, 20.9, 21.1, 21.3, 21.5, 21.7, 22.0, 22.2],
      75: [20.4, 20.6, 20.8, 21.0, 21.2, 21.4, 21.6, 21.9, 22.1, 22.3, 22.5, 22.8, 23.0],
      85: [20.8, 21.0, 21.2, 21.4, 21.6, 21.9, 22.1, 22.3, 22.5, 22.7, 23.0, 23.2, 23.4],
      95: [21.6, 21.8, 22.0, 22.2, 22.4, 22.6, 22.8, 23.0, 23.2, 23.5, 23.7, 23.9, 24.2],
    },
  },
  female: {
    upper: {
      50: [19.6, 19.8, 19.9, 20.1, 20.2, 20.3, 20.5, 20.6, 20.8, 20.9, 21.0, 21.2, 21.3],
      75: [20.4, 20.5, 20.6, 20.8, 20.9, 21.0, 21.2, 21.3, 21.5, 21.6, 21.8, 21.9, 22.0],
      85: [20.8, 20.9, 21.0, 21.1, 21.3, 21.4, 21.5, 21.7, 21.8, 22.0, 22.1, 22.3, 22.4],
      95: [21.4, 21.6, 21.7, 21.8, 21.9, 22.0, 22.2, 22.3, 22.5, 22.6, 22.8, 22.9, 23.1],
    },
    lower: {
      50: [18.7, 19.0, 19.2, 19.5, 19.8, 20.0, 20.3, 20.5, 20.8, 21.1, 21.3, 21.6, 21.8],
      75: [19.6, 19.8, 20.1, 20.3, 20.6, 20.8, 21.1, 21.3, 21.6, 21.9, 22.1, 22.4, 22.7],
      85: [20.0, 20.3, 20.5, 20.7, 21.0, 21.2, 21.5, 21.8, 22.0, 22.3, 22.6, 22.8, 23.1],
      95: [20.8, 21.0, 21.2, 21.5, 21.7, 22.0, 22.2, 22.5, 22.7, 23.0, 23.3, 23.6, 23.9],
    },
  },
};

function interpolateMoyers(
  sumLower4: number,
  sex: 'male' | 'female',
  arch: 'upper' | 'lower',
  confidence: MoyersConfidence,
): number {
  const arr = MOYERS_TABLES[sex][arch][confidence];
  if (sumLower4 <= MOYERS_INCISOR_SUMS[0]) {
    const slope = (arr[1] - arr[0]) / 0.5;
    return Number((arr[0] + (sumLower4 - MOYERS_INCISOR_SUMS[0]) * slope).toFixed(1));
  }
  const last = MOYERS_INCISOR_SUMS.length - 1;
  if (sumLower4 >= MOYERS_INCISOR_SUMS[last]) {
    const slope = (arr[last] - arr[last - 1]) / 0.5;
    return Number((arr[last] + (sumLower4 - MOYERS_INCISOR_SUMS[last]) * slope).toFixed(1));
  }
  for (let i = 0; i < last; i++) {
    const x0 = MOYERS_INCISOR_SUMS[i];
    const x1 = MOYERS_INCISOR_SUMS[i + 1];
    if (sumLower4 >= x0 && sumLower4 <= x1) {
      const t = (sumLower4 - x0) / (x1 - x0);
      return Number((arr[i] + t * (arr[i + 1] - arr[i])).toFixed(1));
    }
  }
  return arr[last];
}

const HIXON_MEASURED_KEYS = [23, 24, 25, 26, 27, 28, 29, 30];
const HIXON_ESTIMATED_345 = [18.4, 19.0, 19.7, 20.3, 21.0, 21.6, 22.3, 22.9];

function interpolateHixonOldfather(measuredVal: number): number {
  if (measuredVal <= HIXON_MEASURED_KEYS[0]) {
    const slope = HIXON_ESTIMATED_345[1] - HIXON_ESTIMATED_345[0];
    return Number((HIXON_ESTIMATED_345[0] + (measuredVal - HIXON_MEASURED_KEYS[0]) * slope).toFixed(1));
  }
  const last = HIXON_MEASURED_KEYS.length - 1;
  if (measuredVal >= HIXON_MEASURED_KEYS[last]) {
    const slope = HIXON_ESTIMATED_345[last] - HIXON_ESTIMATED_345[last - 1];
    return Number((HIXON_ESTIMATED_345[last] + (measuredVal - HIXON_MEASURED_KEYS[last]) * slope).toFixed(1));
  }
  for (let i = 0; i < last; i++) {
    const x0 = HIXON_MEASURED_KEYS[i];
    const x1 = HIXON_MEASURED_KEYS[i + 1];
    if (measuredVal >= x0 && measuredVal <= x1) {
      const t = (measuredVal - x0) / (x1 - x0);
      return Number((HIXON_ESTIMATED_345[i] + t * (HIXON_ESTIMATED_345[i + 1] - HIXON_ESTIMATED_345[i])).toFixed(1));
    }
  }
  return HIXON_ESTIMATED_345[last];
}

export interface MixedDentitionInputs {
  dentitionType?: DentitionStage;
  sex: 'male' | 'female';
  moyersConfidence: MoyersConfidence;
  spaceMode: 'quadrant' | 'arch_perimeter';
  archPerimeterU: number | null;
  archPerimeterL: number | null;
  canineSource: 'radiographic' | 'predicted';
  w12: number | null;
  w11: number | null;
  w21: number | null;
  w22: number | null;
  w42: number | null;
  w41: number | null;
  w31: number | null;
  w32: number | null;
  primaryUpperIncisorsSum: number | null;
  primaryLowerIncisorsSum: number | null;
  spaceUR: number | null;
  spaceUL: number | null;
  spaceLR: number | null;
  spaceLL: number | null;
  primaryCdeUR: number | null;
  primaryCdeUL: number | null;
  primaryCdeLR: number | null;
  primaryCdeLL: number | null;
  castRefToothUR: number | null;
  castRefToothUL: number | null;
  castRefToothLR: number | null;
  castRefToothLL: number | null;
  xrayRefToothUR: number | null;
  xrayRefToothUL: number | null;
  xrayRefToothLR: number | null;
  xrayRefToothLL: number | null;
  xrayCanineUR: number | null;
  xrayCanineUL: number | null;
  xrayCanineLR: number | null;
  xrayCanineLL: number | null;
  xrayPmUR: number | null;
  xrayPmUL: number | null;
  xrayPmLR: number | null;
  xrayPmLL: number | null;
  xrayMagFactor: number | null;
  intercanineU: number | null;
  intercanineL: number | null;
  intermolarU: number | null;
  intermolarL: number | null;
  overjet: number | null;
  overbite: number | null;
}

export function createEmptyMixedDentitionInputs(dentitionType: DentitionStage = 'mixed'): MixedDentitionInputs {
  return {
    dentitionType,
    sex: 'male',
    moyersConfidence: 75,
    spaceMode: 'quadrant',
    archPerimeterU: null,
    archPerimeterL: null,
    canineSource: 'predicted',
    w12: null, w11: null, w21: null, w22: null,
    w42: null, w41: null, w31: null, w32: null,
    primaryUpperIncisorsSum: null,
    primaryLowerIncisorsSum: null,
    spaceUR: null, spaceUL: null, spaceLR: null, spaceLL: null,
    primaryCdeUR: null, primaryCdeUL: null, primaryCdeLR: null, primaryCdeLL: null,
    castRefToothUR: null, castRefToothUL: null, castRefToothLR: null, castRefToothLL: null,
    xrayRefToothUR: null, xrayRefToothUL: null, xrayRefToothLR: null, xrayRefToothLL: null,
    xrayCanineUR: null, xrayCanineUL: null, xrayCanineLR: null, xrayCanineLL: null,
    xrayPmUR: null, xrayPmUL: null, xrayPmLR: null, xrayPmLL: null,
    xrayMagFactor: null,
    intercanineU: null, intercanineL: null, intermolarU: null, intermolarL: null,
    overjet: null, overbite: null,
  };
}

export const EDUCATIONAL_EXAMPLE_MIXED_INPUTS: MixedDentitionInputs = {
  dentitionType: 'mixed',
  sex: 'male',
  moyersConfidence: 75,
  spaceMode: 'quadrant',
  archPerimeterU: 72.0,
  archPerimeterL: 64.0,
  canineSource: 'predicted',
  w12: 6.5, w11: 8.5, w21: 8.5, w22: 6.5,
  w42: 5.8, w41: 5.2, w31: 5.2, w32: 5.8,
  primaryUpperIncisorsSum: 23.0,
  primaryLowerIncisorsSum: 17.5,
  spaceUR: 22.0, spaceUL: 22.0, spaceLR: 21.5, spaceLL: 21.5,
  primaryCdeUR: 23.2, primaryCdeUL: 23.2, primaryCdeLR: 23.8, primaryCdeLL: 23.8,
  castRefToothUR: 7.0, castRefToothUL: 7.0, castRefToothLR: 7.5, castRefToothLL: 7.5,
  xrayRefToothUR: 7.7, xrayRefToothUL: 7.7, xrayRefToothLR: 8.2, xrayRefToothLL: 8.2,
  xrayCanineUR: 8.4, xrayCanineUL: 8.4, xrayCanineLR: 7.6, xrayCanineLL: 7.6,
  xrayPmUR: 15.2, xrayPmUL: 15.2, xrayPmLR: 15.4, xrayPmLL: 15.4,
  xrayMagFactor: 0.91,
  intercanineU: 31.0, intercanineL: 24.0, intermolarU: 45.0, intermolarL: 41.0,
  overjet: 3.0, overbite: 2.0,
};

function subNull(a: number | null, b: number | null): number | null {
  return a !== null && b !== null ? Number((a - b).toFixed(1)) : null;
}

function addNull(a: number | null, b: number | null): number | null {
  return a !== null && b !== null ? Number((a + b).toFixed(1)) : null;
}

export function computeMixedDentitionSuite(inp: MixedDentitionInputs) {
  const dentitionType: DentitionStage = inp.dentitionType ?? 'mixed';
  const dentitionGuardValid = dentitionType === 'mixed';
  const dentitionGuardWarningAr = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'تحذير مرحلة الإطباق: الإطباق اللبني (Primary) قبل بزوغ القواطع السفلية الدائمة لا يخضع لجداول Moyers أو Tanaka & Johnston أو Nance.'
    : 'تحذير مرحلة الإطباق: جداول Moyers ومعادلات Tanaka & Johnston وNance التنبؤية مخصصة للإطباق المختلط فقط قبل بزوغ الأنياب والضواحك الدائمة.';
  const dentitionGuardWarningEn = dentitionGuardValid
    ? null
    : dentitionType === 'primary'
    ? 'Dentition-stage guard: Primary dentition (prior to permanent lower incisors eruption) cannot use Moyers, Tanaka & Johnston, or Nance mixed-dentition predictors.'
    : 'Dentition-stage guard: Moyers, Tanaka & Johnston, and Nance prediction equations apply strictly to mixed dentition before eruption of permanent canines and premolars.';

  const sumUpperIncisors =
    isValidPos(inp.w12) && isValidPos(inp.w11) && isValidPos(inp.w21) && isValidPos(inp.w22)
      ? Number((inp.w12 + inp.w11 + inp.w21 + inp.w22).toFixed(1))
      : null;
  const sumLowerIncisors =
    isValidPos(inp.w42) && isValidPos(inp.w41) && isValidPos(inp.w31) && isValidPos(inp.w32)
      ? Number((inp.w42 + inp.w41 + inp.w31 + inp.w32).toFixed(1))
      : null;

  const incisorRangeValid =
    sumLowerIncisors !== null ? sumLowerIncisors >= 19.5 && sumLowerIncisors <= 25.5 : true;
  const incisorRangeWarningAr =
    sumLowerIncisors !== null && !incisorRangeValid
      ? `تنبيه مدى جدول Moyers: مجموع القواطع السفلية الأربع (${sumLowerIncisors} مم) خارج النطاق الجدولي المعتمد (19.5 – 25.5 مم)؛ تم الحساب بالاستكمال الخطي بحذر.`
      : null;
  const incisorRangeWarningEn =
    sumLowerIncisors !== null && !incisorRangeValid
      ? `Moyers table range notice: Sum of 4 lower incisors (${sumLowerIncisors} mm) is outside standard tabulated range (19.5 – 25.5 mm); linear extrapolation used.`
      : null;

  const lowerRightInc =
    isValidPos(inp.w42) && isValidPos(inp.w41) ? Number((inp.w42 + inp.w41).toFixed(1)) : null;
  const lowerLeftInc =
    isValidPos(inp.w31) && isValidPos(inp.w32) ? Number((inp.w31 + inp.w32).toFixed(1)) : null;

  // 0. Effective Space Available per quadrant & full arch
  const derivedPostU =
    isValidPos(inp.archPerimeterU) && sumUpperIncisors !== null
      ? Number(Math.max(0, (inp.archPerimeterU - sumUpperIncisors) / 2).toFixed(1))
      : null;
  const derivedPostL =
    isValidPos(inp.archPerimeterL) && sumLowerIncisors !== null
      ? Number(Math.max(0, (inp.archPerimeterL - sumLowerIncisors) / 2).toFixed(1))
      : null;

  const effectiveSpaceUR = inp.spaceMode === 'arch_perimeter' ? derivedPostU : isValidPos(inp.spaceUR) ? inp.spaceUR : null;
  const effectiveSpaceUL = inp.spaceMode === 'arch_perimeter' ? derivedPostU : isValidPos(inp.spaceUL) ? inp.spaceUL : null;
  const effectiveSpaceLR = inp.spaceMode === 'arch_perimeter' ? derivedPostL : isValidPos(inp.spaceLR) ? inp.spaceLR : null;
  const effectiveSpaceLL = inp.spaceMode === 'arch_perimeter' ? derivedPostL : isValidPos(inp.spaceLL) ? inp.spaceLL : null;

  const totalPostSpaceUpper = addNull(effectiveSpaceUR, effectiveSpaceUL);
  const totalPostSpaceLower = addNull(effectiveSpaceLR, effectiveSpaceLL);
  const totalSpaceAvailUpper =
    inp.spaceMode === 'arch_perimeter'
      ? isValidPos(inp.archPerimeterU)
        ? Number(inp.archPerimeterU.toFixed(1))
        : null
      : addNull(sumUpperIncisors, totalPostSpaceUpper);
  const totalSpaceAvailLower =
    inp.spaceMode === 'arch_perimeter'
      ? isValidPos(inp.archPerimeterL)
        ? Number(inp.archPerimeterL.toFixed(1))
        : null
      : addNull(sumLowerIncisors, totalPostSpaceLower);

  const predictedCanineU =
    dentitionGuardValid && sumLowerIncisors !== null
      ? Number((inp.sex === 'male' ? 0.26 * sumLowerIncisors + 1.9 : 0.25 * sumLowerIncisors + 1.8).toFixed(1))
      : null;
  const predictedCanineL =
    dentitionGuardValid && sumLowerIncisors !== null
      ? Number((inp.sex === 'male' ? 0.25 * sumLowerIncisors + 1.2 : 0.24 * sumLowerIncisors + 1.1).toFixed(1))
      : null;

  // 1. Moyers Probability Prediction
  const moyersUpperQuad =
    dentitionGuardValid && sumLowerIncisors !== null
      ? interpolateMoyers(sumLowerIncisors, inp.sex, 'upper', inp.moyersConfidence)
      : null;
  const moyersLowerQuad =
    dentitionGuardValid && sumLowerIncisors !== null
      ? interpolateMoyers(sumLowerIncisors, inp.sex, 'lower', inp.moyersConfidence)
      : null;
  const moyersDiscUR = subNull(effectiveSpaceUR, moyersUpperQuad);
  const moyersDiscUL = subNull(effectiveSpaceUL, moyersUpperQuad);
  const moyersDiscLR = subNull(effectiveSpaceLR, moyersLowerQuad);
  const moyersDiscLL = subNull(effectiveSpaceLL, moyersLowerQuad);
  const moyersTotalUpperDisc = addNull(moyersDiscUR, moyersDiscUL);
  const moyersTotalLowerDisc = addNull(moyersDiscLR, moyersDiscLL);

  // 2. Tanaka & Johnston (1974)
  const tjUpperQuad =
    dentitionGuardValid && sumLowerIncisors !== null
      ? Number((sumLowerIncisors / 2 + 11.0).toFixed(1))
      : null;
  const tjLowerQuad =
    dentitionGuardValid && sumLowerIncisors !== null
      ? Number((sumLowerIncisors / 2 + 10.5).toFixed(1))
      : null;
  const tjDiscUR = subNull(effectiveSpaceUR, tjUpperQuad);
  const tjDiscUL = subNull(effectiveSpaceUL, tjUpperQuad);
  const tjDiscLR = subNull(effectiveSpaceLR, tjLowerQuad);
  const tjDiscLL = subNull(effectiveSpaceLL, tjLowerQuad);
  const tjTotalUpperDisc = addNull(tjDiscUR, tjDiscUL);
  const tjTotalLowerDisc = addNull(tjDiscLR, tjDiscLL);

  // 3A. Nance Mixed Dentition Radiographic Method (1947)
  const rawCanineUR = inp.canineSource === 'predicted' ? predictedCanineU : isValidPos(inp.xrayCanineUR) ? inp.xrayCanineUR : null;
  const rawCanineUL = inp.canineSource === 'predicted' ? predictedCanineU : isValidPos(inp.xrayCanineUL) ? inp.xrayCanineUL : null;
  const rawCanineLR = inp.canineSource === 'predicted' ? predictedCanineL : isValidPos(inp.xrayCanineLR) ? inp.xrayCanineLR : null;
  const rawCanineLL = inp.canineSource === 'predicted' ? predictedCanineL : isValidPos(inp.xrayCanineLL) ? inp.xrayCanineLL : null;

  const nanceRadPredUR = dentitionGuardValid && rawCanineUR !== null && isValidPos(inp.xrayPmUR) ? Number((rawCanineUR + inp.xrayPmUR).toFixed(1)) : null;
  const nanceRadPredUL = dentitionGuardValid && rawCanineUL !== null && isValidPos(inp.xrayPmUL) ? Number((rawCanineUL + inp.xrayPmUL).toFixed(1)) : null;
  const nanceRadPredLR = dentitionGuardValid && rawCanineLR !== null && isValidPos(inp.xrayPmLR) ? Number((rawCanineLR + inp.xrayPmLR).toFixed(1)) : null;
  const nanceRadPredLL = dentitionGuardValid && rawCanineLL !== null && isValidPos(inp.xrayPmLL) ? Number((rawCanineLL + inp.xrayPmLL).toFixed(1)) : null;
  const nanceRadDiscUR = subNull(effectiveSpaceUR, nanceRadPredUR);
  const nanceRadDiscUL = subNull(effectiveSpaceUL, nanceRadPredUL);
  const nanceRadDiscLR = subNull(effectiveSpaceLR, nanceRadPredLR);
  const nanceRadDiscLL = subNull(effectiveSpaceLL, nanceRadPredLL);
  const nanceRadTotalUpperDisc = addNull(nanceRadDiscUR, nanceRadDiscUL);
  const nanceRadTotalLowerDisc = addNull(nanceRadDiscLR, nanceRadDiscLL);

  // 3B. Huckaba (1964) Magnification-Corrected Radiographic Method — NEVER silently defaults to 1.0x
  const explicitMag = isValidPos(inp.xrayMagFactor) ? inp.xrayMagFactor : null;
  const calcHuckabaMag = (mTrue: number | null, mXray: number | null): number | null =>
    isValidPos(mTrue) && isValidPos(mXray) ? Number((mTrue / mXray).toFixed(3)) : explicitMag;

  const huckabaMagUR = dentitionGuardValid ? calcHuckabaMag(inp.castRefToothUR, inp.xrayRefToothUR) : null;
  const huckabaMagUL = dentitionGuardValid ? calcHuckabaMag(inp.castRefToothUL, inp.xrayRefToothUL) : null;
  const huckabaMagLR = dentitionGuardValid ? calcHuckabaMag(inp.castRefToothLR, inp.xrayRefToothLR) : null;
  const huckabaMagLL = dentitionGuardValid ? calcHuckabaMag(inp.castRefToothLL, inp.xrayRefToothLL) : null;

  const huckabaTrueCanineUR = huckabaMagUR !== null && isValidPos(inp.xrayCanineUR) ? Number((inp.xrayCanineUR * huckabaMagUR).toFixed(1)) : null;
  const huckabaTrueCanineUL = huckabaMagUL !== null && isValidPos(inp.xrayCanineUL) ? Number((inp.xrayCanineUL * huckabaMagUL).toFixed(1)) : null;
  const huckabaTrueCanineLR = huckabaMagLR !== null && isValidPos(inp.xrayCanineLR) ? Number((inp.xrayCanineLR * huckabaMagLR).toFixed(1)) : null;
  const huckabaTrueCanineLL = huckabaMagLL !== null && isValidPos(inp.xrayCanineLL) ? Number((inp.xrayCanineLL * huckabaMagLL).toFixed(1)) : null;

  const effCanineUR = inp.canineSource === 'predicted' ? predictedCanineU : huckabaTrueCanineUR;
  const effCanineUL = inp.canineSource === 'predicted' ? predictedCanineU : huckabaTrueCanineUL;
  const effCanineLR = inp.canineSource === 'predicted' ? predictedCanineL : huckabaTrueCanineLR;
  const effCanineLL = inp.canineSource === 'predicted' ? predictedCanineL : huckabaTrueCanineLL;

  const corrPmUR = huckabaMagUR !== null && isValidPos(inp.xrayPmUR) ? Number((inp.xrayPmUR * huckabaMagUR).toFixed(1)) : null;
  const corrPmUL = huckabaMagUL !== null && isValidPos(inp.xrayPmUL) ? Number((inp.xrayPmUL * huckabaMagUL).toFixed(1)) : null;
  const corrPmLR = huckabaMagLR !== null && isValidPos(inp.xrayPmLR) ? Number((inp.xrayPmLR * huckabaMagLR).toFixed(1)) : null;
  const corrPmLL = huckabaMagLL !== null && isValidPos(inp.xrayPmLL) ? Number((inp.xrayPmLL * huckabaMagLL).toFixed(1)) : null;

  const huckabaPredUR = addNull(effCanineUR, corrPmUR);
  const huckabaPredUL = addNull(effCanineUL, corrPmUL);
  const huckabaPredLR = addNull(effCanineLR, corrPmLR);
  const huckabaPredLL = addNull(effCanineLL, corrPmLL);

  const huckabaDiscUR = subNull(effectiveSpaceUR, huckabaPredUR);
  const huckabaDiscUL = subNull(effectiveSpaceUL, huckabaPredUL);
  const huckabaDiscLR = subNull(effectiveSpaceLR, huckabaPredLR);
  const huckabaDiscLL = subNull(effectiveSpaceLL, huckabaPredLL);
  const huckabaTotalUpperDisc = addNull(huckabaDiscUR, huckabaDiscUL);
  const huckabaTotalLowerDisc = addNull(huckabaDiscLR, huckabaDiscLL);

  // 4. Hixon & Oldfather (1958)
  const hixonPredLR =
    dentitionGuardValid && lowerRightInc !== null && isValidPos(inp.xrayPmLR)
      ? interpolateHixonOldfather(lowerRightInc + inp.xrayPmLR)
      : null;
  const hixonPredLL =
    dentitionGuardValid && lowerLeftInc !== null && isValidPos(inp.xrayPmLL)
      ? interpolateHixonOldfather(lowerLeftInc + inp.xrayPmLL)
      : null;
  const hixonDiscLR = subNull(effectiveSpaceLR, hixonPredLR);
  const hixonDiscLL = subNull(effectiveSpaceLL, hixonPredLL);

  // 5. Staley & Kerber (1980)
  const staleyPredLR =
    dentitionGuardValid && lowerRightInc !== null && isValidPos(inp.xrayPmLR)
      ? Number((0.7158 * (lowerRightInc + inp.xrayPmLR) + 2.1267).toFixed(1))
      : null;
  const staleyPredLL =
    dentitionGuardValid && lowerLeftInc !== null && isValidPos(inp.xrayPmLL)
      ? Number((0.7158 * (lowerLeftInc + inp.xrayPmLL) + 2.1267).toFixed(1))
      : null;
  const staleyDiscLR = subNull(effectiveSpaceLR, staleyPredLR);
  const staleyDiscLL = subNull(effectiveSpaceLL, staleyPredLL);

  // 6. Nance Leeway Space Analysis
  const leewayUR = isValidPos(inp.primaryCdeUR) ? subNull(inp.primaryCdeUR, huckabaPredUR) : null;
  const leewayUL = isValidPos(inp.primaryCdeUL) ? subNull(inp.primaryCdeUL, huckabaPredUL) : null;
  const leewayLR = isValidPos(inp.primaryCdeLR) ? subNull(inp.primaryCdeLR, huckabaPredLR) : null;
  const leewayLL = isValidPos(inp.primaryCdeLL) ? subNull(inp.primaryCdeLL, huckabaPredLL) : null;
  const totalUpperLeeway = addNull(leewayUR, leewayUL);
  const totalLowerLeeway = addNull(leewayLR, leewayLL);

  // 7. Incisor Liability
  const upperIncisorLiability =
    sumUpperIncisors !== null && isValidPos(inp.primaryUpperIncisorsSum)
      ? Number((sumUpperIncisors - inp.primaryUpperIncisorsSum).toFixed(1))
      : null;
  const lowerIncisorLiability =
    sumLowerIncisors !== null && isValidPos(inp.primaryLowerIncisorsSum)
      ? Number((sumLowerIncisors - inp.primaryLowerIncisorsSum).toFixed(1))
      : null;

  const hasAnyCalculableResult =
    dentitionGuardValid &&
    [
      moyersUpperQuad,
      moyersLowerQuad,
      tjUpperQuad,
      tjLowerQuad,
      nanceRadPredUR,
      huckabaPredUR,
      hixonPredLR,
      staleyPredLR,
      totalUpperLeeway,
      totalLowerLeeway,
      upperIncisorLiability,
      lowerIncisorLiability,
    ].some((v) => v !== null);

  return {
    dentitionType,
    dentitionGuardValid,
    dentitionGuardWarningAr,
    dentitionGuardWarningEn,
    hasAnyCalculableResult,
    incisorRangeValid,
    incisorRangeWarningAr,
    incisorRangeWarningEn,
    sumUpperIncisors,
    sumLowerIncisors,
    effectiveSpaceUR,
    effectiveSpaceUL,
    effectiveSpaceLR,
    effectiveSpaceLL,
    totalPostSpaceUpper,
    totalPostSpaceLower,
    totalSpaceAvailUpper,
    totalSpaceAvailLower,
    predictedCanineU,
    predictedCanineL,
    effCanineUR,
    effCanineUL,
    effCanineLR,
    effCanineLL,
    moyersUpperQuad,
    moyersLowerQuad,
    moyersDiscUR,
    moyersDiscUL,
    moyersDiscLR,
    moyersDiscLL,
    moyersTotalUpperDisc,
    moyersTotalLowerDisc,
    tjUpperQuad,
    tjLowerQuad,
    tjDiscUR,
    tjDiscUL,
    tjDiscLR,
    tjDiscLL,
    tjTotalUpperDisc,
    tjTotalLowerDisc,
    nanceRadPredUR,
    nanceRadPredUL,
    nanceRadPredLR,
    nanceRadPredLL,
    nanceRadDiscUR,
    nanceRadDiscUL,
    nanceRadDiscLR,
    nanceRadDiscLL,
    nanceRadTotalUpperDisc,
    nanceRadTotalLowerDisc,
    huckabaMagUR,
    huckabaMagUL,
    huckabaMagLR,
    huckabaMagLL,
    huckabaTrueCanineUR,
    huckabaTrueCanineUL,
    huckabaTrueCanineLR,
    huckabaTrueCanineLL,
    corrPmUR,
    corrPmUL,
    corrPmLR,
    corrPmLL,
    huckabaPredUR,
    huckabaPredUL,
    huckabaPredLR,
    huckabaPredLL,
    huckabaDiscUR,
    huckabaDiscUL,
    huckabaDiscLR,
    huckabaDiscLL,
    huckabaTotalUpperDisc,
    huckabaTotalLowerDisc,
    hixonPredLR,
    hixonPredLL,
    hixonDiscLR,
    hixonDiscLL,
    staleyPredLR,
    staleyPredLL,
    staleyDiscLR,
    staleyDiscLL,
    leewayUR,
    leewayUL,
    leewayLR,
    leewayLL,
    totalUpperLeeway,
    totalLowerLeeway,
    upperIncisorLiability,
    lowerIncisorLiability,
  };
}
