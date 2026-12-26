export const ORTHO_FORMULA_VERSION = "2026.12.1";

export interface ClinicalAnalysisReference {
  citation: string;
  limitationsAr: string;
  limitationsEn: string;
}

export const CLINICAL_ANALYSIS_REFERENCES = {
  bolton_1958: {
    citation: "Bolton WA. Disharmony in tooth size and its relation to the analysis and treatment of malocclusion. Angle Orthod. 1958;28(3):113–130.",
    limitationsAr: "يُطبّق على الإطباق الدائم المكتمل فقط مع قياس جميع الأسنان المطلوبة (12 سناً أمامية أو 24 سناً كلية)؛ يتأثر بسمك الحواف القاطعة وزاوية الميل.",
    limitationsEn: "Applies strictly to permanent dentition with all required teeth measured (12 anterior or 24 overall); influenced by incisal edge thickness and inclination.",
  },
  carey_arch_perimeter_1949: {
    citation: "Carey CW. Linear arch dimension and tooth size. Am J Orthod. 1949;35(10):762–775; Nance HN. Am J Orthod Oral Surg. 1947.",
    limitationsAr: "يعتمد على دقة قياس محيط القوس السني (6M–6M) وتقييم قوس سبي (Curve of Spee)؛ الفارق المساحي لا يحدد وحده قرار الخلع دون تقييم البروفايل والانحدار القاطعي.",
    limitationsEn: "Depends on accurate arch perimeter (6M–6M) and Curve of Spee measurement; space discrepancy alone does not dictate extraction without profile & incisor inclination assessment.",
  },
  pont_1909_contextual: {
    citation: "Pont A. Der Zahn-Index in der Orthodontie. Z Zahnärztl Orthop. 1909;3:306–321; Linder-Harth (1931); Korkhaus (1939).",
    limitationsAr: "مؤشر سياقي واسترشادي فقط (Contextual Only): لا توجد له صلاحية تنبؤية مطلقة عبر المجموعات العرقية المختلفة ولا يُعتمد وحده كهدف للتوسيع.",
    limitationsEn: "Contextual reference only: lacks universal predictive accuracy across ethnic groups and must not be used in isolation to prescribe arch expansion.",
  },
  ashley_howe_1947: {
    citation: "Howes AE. Case analysis and treatment planning based upon the relationship of the tooth material to its supporting bone. Am J Orthod Oral Surg. 1947;33(8):499–533.",
    limitationsAr: "يقارن عرض القاعدة الذروية الضاحكية (PMBAW) بمجموع عرض الـ12 سناً العلوية؛ يتطلب دقة تحسس الحفرة النابية على النموذج السني.",
    limitationsEn: "Relates premolar basal arch width (PMBAW) to total 12-tooth maxillary material; sensitive to canine fossa palpation accuracy on study casts.",
  },
  little_1975_peck_1972: {
    citation: "Little RM. The Irregularity Index. Am J Orthod. 1975;68(5):554–563; Peck H, Peck S. Am J Orthod. 1972;61(4):384–401.",
    limitationsAr: "مؤشر ليتل يقيس الإزاحة الأفقية لنقاط التماس الأمامية السفلية فقط؛ نسبة بيك وبيك استرشادية قبل البرد الجانبي (IPR).",
    limitationsEn: "Little's Index captures linear contact displacements of lower anterior teeth only; Peck & Peck MD/FL ratio is adjunctive for IPR assessment.",
  },
  moyers_1988: {
    citation: "Moyers RE. Handbook of Orthodontics, 4th ed. Year Book Medical Publishers; 1988 (Table 11-4, Northern European probability tables).",
    limitationsAr: "جداول احتمالية مشتقة من عينة أورو-أمريكية؛ النطاق الجدولي المعتمد لمجموع القواطع السفلية الأربع هو 19.5–25.5 مم، وتقل الدقة خارجه.",
    limitationsEn: "Probability tables derived from North American/European cohort; validated tabulated lower incisor sum range is 19.5–25.5 mm.",
  },
  tanaka_johnston_1974: {
    citation: "Tanaka MM, Johnston LE. The prediction of the size of unerupted canines and premolars in a contemporary orthodontic population. JADA. 1974;88(4):798–801.",
    limitationsAr: "معادلة انحدار خطية سريعة للإطباق المختلط (L4/2 + 11.0 علوي و+ 10.5 سفلي) قد تبالغ قليلاً في التقدير لدى بعض المجموعات السكانية مقارنة بالجداول الخاصة.",
    limitationsEn: "Rapid mixed-dentition regression (L4/2 + 11.0 upper, + 10.5 lower); may slightly overestimate widths in certain non-European populations.",
  },
  nance_1947_huckaba_1964: {
    citation: "Nance HN. Limitations of orthodontic treatment I & II. Am J Orthod Oral Surg. 1947;33:177–223; Huckaba GW. Dent Clin North Am. 1964:431–440; Hixon & Oldfather (1958); Staley & Kerber (1980).",
    limitationsAr: "تحليل هاكابا يتطلب معايرة تكبير أشعة فعلية عبر سن مرجعي (نموذج مقابل أشعة) أو معامل تكبير موثق؛ لا يُقبل الافتراض الصامت لمعامل 1.0.",
    limitationsEn: "Huckaba correction requires explicit radiographic magnification calibration (cast vs radiograph reference tooth or verified factor); silent 1.0x fallback is prohibited.",
  },
  cephalometrics_multi_school: {
    citation: "Steiner (1953), Tweed (1954), Downs (1948), Ricketts (1961), McNamara (1984), Jarabak (1972), Kim ODI/APDI (1974/1978).",
    limitationsAr: "تتطلب القياسات الخطية معايرة مسطرة أشعة فعلية (pixels/mm) ووضع >= 24 علامة تشريحية على صورة السيفالومتري للمرحلة المطابقة واعتماد طبيبين مستقلين.",
    limitationsEn: "Linear metrics require verified ruler calibration (pixels/mm), >= 24 anatomical landmarks on the stage-matched lateral cephalogram, and dual independent clinician sign-off.",
  },
  facial_photogrammetry: {
    citation: "Arnett GW, Bergman RT. Facial keys to orthodontic diagnosis and treatment planning. Am J Orthod Dentofacial Orthop. 1993;103:299–312; Farkas LG. Anthropometry of the Head and Face.",
    limitationsAr: "القياسات الزاوية والنسبية تتطلب وضع الرأس الطبيعي (NHP)؛ القياسات الخطية غير صالحة ما لم تُعاير الصورة بمقياس معروف.",
    limitationsEn: "Angular and proportional measurements require Natural Head Position (NHP); linear values are invalid unless the photograph is physically calibrated.",
  },
} as const satisfies Record<string, ClinicalAnalysisReference>;

export interface Point2D {
  x: number;
  y: number;
}

export function rawAngleThreePoints(a: Point2D, b: Point2D, c: Point2D): number | null {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  if (mag1 === 0 || mag2 === 0) return null;
  const cosTheta = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (mag1 * mag2)));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

export function rawAngleBetweenLines(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): number | null {
  const v1x = p2.x - p1.x;
  const v1y = p2.y - p1.y;
  const v2x = p4.x - p3.x;
  const v2y = p4.y - p3.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 === 0 || m2 === 0) return null;
  const cosTheta = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/**
 * Computes angle (in degrees, 0..180) at vertex B formed by rays B->A and B->C
 */
export function angleThreePoints(a: Point2D, b: Point2D, c: Point2D): number {
  const raw = rawAngleThreePoints(a, b, c);
  return raw === null ? 0 : Number(raw.toFixed(1));
}

/**
 * Computes angle between two directed lines (p1->p2) and (p3->p4)
 */
export function angleBetweenLines(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): number {
  const raw = rawAngleBetweenLines(p1, p2, p3, p4);
  return raw === null ? 0 : Number(raw.toFixed(1));
}

/**
 * Acute angle (0..90°) between two undirected lines — invariant to landmark drawing direction
 * (matching `lib/ceph.ts` for U1-NA and L1-NB).
 */
export function acuteAngleBetweenLines(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): number | null {
  const raw = rawAngleBetweenLines(p1, p2, p3, p4);
  if (raw === null) return null;
  const acute = raw > 90 ? 180 - raw : raw;
  return Number(acute.toFixed(1));
}

/**
 * Perpendicular signed distance from point P to downward-directed line (lineUpper -> lineLower) in mm.
 * Positive = anterior (towards patient's face profile, determined from `anteriorSign`: +1 right-facing, -1 left-facing).
 * Matches `lateralOffset` in `lib/ceph.ts` while safely handling mirrored/left-facing cephalograms.
 */
export function pointToLineDistanceMm(
  p: Point2D,
  lineA: Point2D,
  lineB: Point2D,
  imgWidthPx: number,
  imgHeightPx: number,
  pixelsPerMm: number | null,
  anteriorSign: 1 | -1 = 1,
): number | null {
  if (!pixelsPerMm || !Number.isFinite(pixelsPerMm) || pixelsPerMm <= 0) return null;
  const px = p.x * imgWidthPx;
  const py = p.y * imgHeightPx;
  const ax = lineA.x * imgWidthPx;
  const ay = lineA.y * imgHeightPx;
  const bx = lineB.x * imgWidthPx;
  const by = lineB.y * imgHeightPx;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  // Ensure reference vector points inferiorly (+y) so cross-product sign is invariant
  const orient = dy >= 0 ? 1 : -1;
  const distPx = (((px - ax) * dy - (py - ay) * dx) / len) * orient * anteriorSign;
  return Number((distPx / pixelsPerMm).toFixed(1));
}

/**
 * Distance between two normalized landmarks in mm (requires valid calibration)
 */
export function distanceMm(
  p1: Point2D,
  p2: Point2D,
  imgWidthPx: number,
  imgHeightPx: number,
  pixelsPerMm: number | null,
): number | null {
  if (!pixelsPerMm || !Number.isFinite(pixelsPerMm) || pixelsPerMm <= 0) return null;
  const dx = (p2.x - p1.x) * imgWidthPx;
  const dy = (p2.y - p1.y) * imgHeightPx;
  return Number((Math.hypot(dx, dy) / pixelsPerMm).toFixed(1));
}
