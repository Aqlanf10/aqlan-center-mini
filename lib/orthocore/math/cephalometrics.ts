import { AnalysisMetric } from "../types";
import {
  Point2D,
  acuteAngleBetweenLines,
  angleBetweenLines,
  angleThreePoints,
  distanceMm,
  pointToLineDistanceMm,
  rawAngleBetweenLines,
  rawAngleThreePoints,
} from "./geometry";

/** Do not carry the disputed extraction index from archived snapshots into new reports. */
export function reportableCephMetrics(metrics: AnalysisMetric[]) {
  return metrics.filter(metric => metric.key !== 'KIM_EI' && metric.key !== 'EXT_INDEX');
}

export type CephSystemId = 'all' | 'steiner' | 'tweed' | 'downs' | 'ricketts' | 'mcnamara' | 'jarabak' | 'kim';

export interface LandmarkDef {
  key: string;
  ar: string;
  en: string;
  group: 'cranial' | 'skeletal' | 'dental' | 'soft';
  hintAr: string;
  hintEn: string;
}

export const CEPH_LANDMARKS_CATALOG: LandmarkDef[] = [
  // Cranial Base
  { key: 'S', ar: 'S (السرج التركي)', en: 'S (Sella)', group: 'cranial', hintAr: 'مركز الحفرة النخامية Sella Turcica', hintEn: 'Center of sella turcica' },
  { key: 'N', ar: 'N (الأنفي العظمي)', en: 'N (Nasion)', group: 'cranial', hintAr: 'أعمق نقطة أمامية عند الدرز الجبهي الأنفي', hintEn: 'Most anterior point of frontonasal suture' },
  { key: 'Po', ar: 'Po (المسم السمعي)', en: 'Po (Porion)', group: 'cranial', hintAr: 'أعلى نقطة في الصماخ السمعي الظاهر', hintEn: 'Superior border of external auditory meatus' },
  { key: 'Or', ar: 'Or (الحجاج)', en: 'Or (Orbitale)', group: 'cranial', hintAr: 'أدنى نقطة في الحافة السفلية للحجاج', hintEn: 'Lowest point on inferior orbital rim' },
  { key: 'Ba', ar: 'Ba (البازيون)', en: 'Ba (Basion)', group: 'cranial', hintAr: 'أدنى نقطة أمامية في الثقبة العظمى', hintEn: 'Most inferior-posterior point of occipital base' },
  { key: 'Ar', ar: 'Ar (المفصلي)', en: 'Ar (Articulare)', group: 'cranial', hintAr: 'تقاطع قاعدة الجمجمة مع الحافة الخلفية للعنق اللقمي', hintEn: 'Intersection of cranial base and posterior ramus' },
  { key: 'Co', ar: 'Co (اللقمي)', en: 'Co (Condylion)', group: 'cranial', hintAr: 'أعلى وأخلف نقطة في رأس لقمة الفك السفلي', hintEn: 'Most superior-posterior point of condylar head' },

  // Maxilla & Mandible
  { key: 'ANS', ar: 'ANS (الشوكة الأنفية الأمامية)', en: 'ANS (Ant. Nasal Spine)', group: 'skeletal', hintAr: 'طرف الشوكة الأنفية الأمامية للفك العلوي', hintEn: 'Tip of anterior nasal spine' },
  { key: 'PNS', ar: 'PNS (الشوكة الأنفية الخلفية)', en: 'PNS (Post. Nasal Spine)', group: 'skeletal', hintAr: 'الطرف الخلفي للحنك الصلب', hintEn: 'Posterior tip of hard palate' },
  { key: 'A', ar: 'A (نقطة A)', en: 'A (Subspinale)', group: 'skeletal', hintAr: 'أعمق نقطة في تقعر الفك العلوي تحت ANS', hintEn: 'Deepest point on anterior maxillary concavity' },
  { key: 'B', ar: 'B (نقطة B)', en: 'B (Supramentale)', group: 'skeletal', hintAr: 'أعمق نقطة في تقعر الفك السفلي فوق الذقن', hintEn: 'Deepest point on anterior mandibular concavity' },
  { key: 'Pog', ar: 'Pog (البوغونيون)', en: 'Pog (Pogonion)', group: 'skeletal', hintAr: 'أبرز نقطة أمامية في الارتفاق الذقني العظمي', hintEn: 'Most anterior point on bony chin symphysis' },
  { key: 'D', ar: 'D (مركز الارتفاق الذقني)', en: 'D (Symphysis Center)', group: 'skeletal', hintAr: 'مركز الارتفاق العظمي للذقن (Steiner SND)', hintEn: 'Geometric center of mandibular symphysis' },
  { key: 'Gn', ar: 'Gn (الغناثيون)', en: 'Gn (Gnathion)', group: 'skeletal', hintAr: 'أدنى وأمام نقطة في الذقن العظمي بين Pog و Me', hintEn: 'Most anterior-inferior point of bony chin' },
  { key: 'Me', ar: 'Me (الذقن السفلي)', en: 'Me (Menton)', group: 'skeletal', hintAr: 'أدنى نقطة في الارتفاق الذقني العظمي', hintEn: 'Lowest point on mandibular symphysis' },
  { key: 'Go', ar: 'Go (زاوية الفك)', en: 'Go (Gonion)', group: 'skeletal', hintAr: 'منصّف الزاوية بين الفرع الصاعد وجسم الفك', hintEn: 'Most posterior-inferior point of mandibular angle' },

  // Dentition
  { key: 'U1Tip', ar: 'U1 Tip (حد القاطع العلوي)', en: 'U1 Incisal Edge', group: 'dental', hintAr: 'الحافة القاطعة للثنية العلوية الأكثر بروزاً', hintEn: 'Incisal edge of most prominent upper central incisor' },
  { key: 'U1Apex', ar: 'U1 Apex (ذروة العلوي)', en: 'U1 Root Apex', group: 'dental', hintAr: 'ذروة جذر الثنية العلوية', hintEn: 'Root apex of upper central incisor' },
  { key: 'L1Tip', ar: 'L1 Tip (حد القاطع السفلي)', en: 'L1 Incisal Edge', group: 'dental', hintAr: 'الحافة القاطعة للثنية السفلية الأكثر بروزاً', hintEn: 'Incisal edge of most prominent lower central incisor' },
  { key: 'L1Apex', ar: 'L1 Apex (ذروة السفلي)', en: 'L1 Root Apex', group: 'dental', hintAr: 'ذروة جذر الثنية السفلية', hintEn: 'Root apex of lower central incisor' },
  { key: 'U6', ar: 'U6 (الضرس العلوي الأول)', en: 'U6 (Upper Molar Cusp)', group: 'dental', hintAr: 'حدبة الإطباق المتوسطة للضرس العلوي الأول', hintEn: 'Mesial occlusal cusp contact of upper first molar' },
  { key: 'L6', ar: 'L6 (الضرس السفلي الأول)', en: 'L6 (Lower Molar Cusp)', group: 'dental', hintAr: 'حدبة الإطباق المتوسطة للضرس السفلي الأول', hintEn: 'Mesial occlusal cusp contact of lower first molar' },
  { key: 'OcclA', ar: 'OcclA (الإطباقية الأمامية)', en: 'Anterior Occlusal Point', group: 'dental', hintAr: 'منتصف التغطية القاطعية لتعريف مستوى الإطباق', hintEn: 'Midpoint of incisal overbite for occlusal plane' },
  { key: 'OcclP', ar: 'OcclP (الإطباقية الخلفية)', en: 'Posterior Occlusal Point', group: 'dental', hintAr: 'نقطة تماس الأرحاء الأولى لتعريف مستوى الإطباق الوظيفي', hintEn: 'First molar occlusal contact point' },

  // Soft Tissue
  { key: 'Pn', ar: 'Pn (ذروة الأنف)', en: 'Pn (Pronasale)', group: 'soft', hintAr: 'أبرز نقطة أمامية في أرنبة الأنف', hintEn: 'Most prominent anterior tip of the nose' },
  { key: 'Col', ar: 'Col (عميد الأنف)', en: 'Col (Columella)', group: 'soft', hintAr: 'النقطة السفلية لعميد الأنف لحساب الزاوية الأنفية الشفوية', hintEn: 'Inferior border of nasal columella' },
  { key: 'Sn', ar: 'Sn (تحت الأنف)', en: 'Sn (Subnasale)', group: 'soft', hintAr: 'التقاء قاعدة الأنف مع الشفة العليا', hintEn: 'Junction of nasal columella and upper lip' },
  { key: 'Ls', ar: 'Ls (الشفة العليا)', en: 'Ls (Labrale Superius)', group: 'soft', hintAr: 'أبرز نقطة أمامية في حافة الشفة العليا', hintEn: 'Most anterior point of upper lip vermilion' },
  { key: 'Li', ar: 'Li (الشفة السفلى)', en: 'Li (Labrale Inferius)', group: 'soft', hintAr: 'أبرز نقطة أمامية في حافة الشفة السفلى', hintEn: 'Most anterior point of lower lip vermilion' },
  { key: 'PogS', ar: "Pog' (ذقن رخوة)", en: "Pog' (Soft Pogonion)", group: 'soft', hintAr: 'أبرز نقطة أمامية في الأنسجة الرخوة للذقن', hintEn: 'Most anterior point on soft tissue chin' },
];

export const REQUIRED_CEPH_LANDMARKS_BY_SYSTEM: Record<CephSystemId, readonly string[]> = {
  steiner: ['S', 'N', 'A', 'B', 'Pog', 'Go', 'Gn', 'U1Tip', 'U1Apex', 'L1Tip', 'L1Apex'],
  tweed: ['Po', 'Or', 'Go', 'Me', 'L1Tip', 'L1Apex'],
  downs: ['S', 'N', 'Po', 'Or', 'A', 'B', 'Pog', 'Gn', 'Go', 'Me', 'U1Tip', 'U1Apex', 'L1Tip', 'L1Apex'],
  mcnamara: ['N', 'Po', 'Or', 'Co', 'A', 'ANS', 'Me', 'Gn', 'Pog'],
  ricketts: ['Ba', 'S', 'N', 'Po', 'Or', 'A', 'Pog', 'Go', 'Me', 'U1Tip', 'U1Apex', 'L1Tip', 'L1Apex', 'Pn', 'Sn', 'Ls', 'Li', 'PogS'],
  jarabak: ['S', 'N', 'Ar', 'Go', 'Me'],
  kim: ['Po', 'Or', 'ANS', 'PNS', 'A', 'B', 'Go', 'Me', 'U1Tip', 'U1Apex', 'L1Tip', 'L1Apex'],
  all: ['S', 'N', 'Po', 'Or', 'A', 'B', 'Pog', 'Gn', 'Me', 'Go', 'U1Tip', 'U1Apex', 'L1Tip', 'L1Apex'],
};

export const CEPH_NORM_BANDS: Record<string, { min: number; max: number; scaleMin: number; scaleMax: number }> = {
  SNA: { min: 80, max: 84, scaleMin: 70, scaleMax: 94 },
  SNB: { min: 78, max: 82, scaleMin: 68, scaleMax: 92 },
  ANB: { min: 0, max: 4, scaleMin: -6, scaleMax: 10 },
  WITS_MM: { min: -2, max: 2, scaleMin: -8, scaleMax: 10 },
  FMA: { min: 22, max: 28, scaleMin: 12, scaleMax: 42 },
  SN_GOGN: { min: 28, max: 36, scaleMin: 18, scaleMax: 48 },
  U1_SN: { min: 100, max: 108, scaleMin: 85, scaleMax: 125 },
  U1_NA_DEG: { min: 18, max: 26, scaleMin: 6, scaleMax: 40 },
  U1_NA_MM: { min: 2, max: 6, scaleMin: -4, scaleMax: 12 },
  IMPA: { min: 85, max: 95, scaleMin: 75, scaleMax: 112 },
  FMIA: { min: 62, max: 70, scaleMin: 45, scaleMax: 85 },
  L1_NB_DEG: { min: 21, max: 29, scaleMin: 10, scaleMax: 42 },
  L1_NB_MM: { min: 2, max: 6, scaleMin: -4, scaleMax: 12 },
  INTERINCISAL: { min: 125, max: 135, scaleMin: 105, scaleMax: 155 },
  FACIAL_ANGLE: { min: 84.2, max: 91.4, scaleMin: 75, scaleMax: 100 },
  CONVEXITY_DEG: { min: -5.1, max: 5.1, scaleMin: -12, scaleMax: 16 },
  AB_PLANE: { min: -8.5, max: -0.7, scaleMin: -15, scaleMax: 8 },
  A_NPERP: { min: 0, max: 1, scaleMin: -6, scaleMax: 8 },
  POG_NPERP: { min: -4, max: 0, scaleMin: -12, scaleMax: 8 },
  ODI: { min: 68.5, max: 80.5, scaleMin: 55, scaleMax: 95 },
  APDI: { min: 77.6, max: 85.2, scaleMin: 68, scaleMax: 96 },
  KIM_CF: { min: 148.8, max: 163.0, scaleMin: 135, scaleMax: 178 },
  KIM_EI: { min: 146.0, max: 161.6, scaleMin: 130, scaleMax: 175 },
  JARABAK_SUM: { min: 390, max: 402, scaleMin: 375, scaleMax: 415 },
  GONIAL_ANGLE: { min: 120, max: 134, scaleMin: 105, scaleMax: 148 },
  NASOLABIAL: { min: 90, max: 110, scaleMin: 70, scaleMax: 135 },
  LS_ELINE: { min: -6, max: -2, scaleMin: -10, scaleMax: 6 },
  LI_ELINE: { min: -4, max: 0, scaleMin: -8, scaleMax: 8 },
};

/**
 * Computes Wits Appraisal (AO - BO along Functional Occlusal Plane) in mm (Jacobson 1975).
 * Positive when AO is anterior to BO (Class II skeletal tendency); negative in Class III.
 */
function computeWitsMm(
  A: Point2D,
  B: Point2D,
  opP1: Point2D,
  opP2: Point2D,
  N: Point2D,
  S: Point2D,
  pixelsPerMm: number | null,
): number | null {
  if (!pixelsPerMm || !Number.isFinite(pixelsPerMm) || pixelsPerMm <= 0) return null;
  let dirX = opP2.x - opP1.x;
  let dirY = opP2.y - opP1.y;
  const len = Math.hypot(dirX, dirY);
  if (len === 0) return null;
  dirX /= len;
  dirY /= len;
  const snX = N.x - S.x;
  const snY = N.y - S.y;
  if (dirX * snX + dirY * snY < 0) {
    dirX = -dirX;
    dirY = -dirY;
  }
  const projA = (A.x - opP1.x) * dirX + (A.y - opP1.y) * dirY;
  const projB = (B.x - opP1.x) * dirX + (B.y - opP1.y) * dirY;
  return Number(((projA - projB) / pixelsPerMm).toFixed(1));
}

/**
 * Normalizes landmark aliases between OrthoCore (`U1Tip`, `U1Apex`, `L1Tip`, `L1Apex`, `Pn`)
 * and AQLAN WebCeph (`U1`, `U1A`, `L1`, `L1A`, `Prn`).
 */
export function normalizeCephLandmarks(raw: Record<string, Point2D>): Record<string, Point2D> {
  const out: Record<string, Point2D> = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) {
      out[k] = { x: Number(v.x), y: Number(v.y) };
    }
  }
  if (!out.U1Tip && out.U1) out.U1Tip = out.U1;
  if (!out.U1Apex && out.U1A) out.U1Apex = out.U1A;
  if (!out.L1Tip && out.L1) out.L1Tip = out.L1;
  if (!out.L1Apex && out.L1A) out.L1Apex = out.L1A;
  if (!out.Pn && out.Prn) out.Pn = out.Prn;
  return out;
}

/**
 * Computes multi-system cephalometric metrics aligned with `lib/ceph.ts` and
 * Proffit's *Contemporary Orthodontics (7th Edition)*:
 * Steiner, Tweed, Downs, McNamara, Ricketts, Jarabak/Björk, Wits, and Kim's Indicators (ODI, APDI, CF, EI).
 */
export function computeCephalometricMetrics(
  rawLandmarks: Record<string, Point2D>,
  imgW = 1000,
  imgH = 1000,
  pixelsPerMm: number | null = null,
  system: CephSystemId = 'all',
): AnalysisMetric[] {
  const landmarks = normalizeCephLandmarks(rawLandmarks);
  const px = (key: string): Point2D | null => {
    const pt = landmarks[key];
    return pt ? { x: pt.x * imgW, y: pt.y * imgH } : null;
  };

  const S = px('S');
  const N = px('N');
  const Po = px('Po');
  const Or = px('Or');
  const Ba = px('Ba');
  const Ar = px('Ar');
  const Co = px('Co');
  const ANS = px('ANS');
  const PNS = px('PNS');
  const A = px('A');
  const B = px('B');
  const Pog = px('Pog');
  const D = px('D');
  const Gn = px('Gn');
  const Me = px('Me');
  const Go = px('Go');
  const U1Tip = px('U1Tip');
  const U1Apex = px('U1Apex');
  const L1Tip = px('L1Tip');
  const L1Apex = px('L1Apex');
  const U6 = px('U6');
  const L6 = px('L6');
  const OcclA = px('OcclA');
  const OcclP = px('OcclP');
  const Pn = px('Pn');
  const Col = px('Col');
  const Sn = px('Sn');
  const Ls = px('Ls');
  const Li = px('Li');
  const PogS = px('PogS');

  // Detect radiograph facing direction (+1 standard right-facing where N.x >= S.x; -1 left-facing)
  const anteriorSign: 1 | -1 =
    S && N ? (N.x >= S.x ? 1 : -1) : Po && Or ? (Or.x >= Po.x ? 1 : -1) : 1;

  // Steiner Sagittal
  const snaRaw = S && N && A ? rawAngleThreePoints(S, N, A) : null;
  const snbRaw = S && N && B ? rawAngleThreePoints(S, N, B) : null;
  const sna = snaRaw !== null ? Number(snaRaw.toFixed(1)) : null;
  const snb = snbRaw !== null ? Number(snbRaw.toFixed(1)) : null;
  const anb = sna !== null && snb !== null ? Number((sna - snb).toFixed(1)) : null;
  const snd = S && N && D ? angleThreePoints(S, N, D) : null;

  // Functional Occlusal Plane & Wits Appraisal (Jacobson 1975)
  const occRear = OcclP ?? (U6 && L6 ? { x: (U6.x + L6.x) / 2, y: (U6.y + L6.y) / 2 } : U6 || L6);
  const occFront = OcclA ?? (U1Tip && L1Tip ? { x: (U1Tip.x + L1Tip.x) / 2, y: (U1Tip.y + L1Tip.y) / 2 } : U1Tip || L1Tip);
  const witsMm =
    A && B && S && N && occRear && occFront
      ? computeWitsMm(A, B, occRear, occFront, N, S, pixelsPerMm)
      : null;

  // Tweed Diagnostic Triangle (FMA + IMPA + FMIA = 180.0° exact identity)
  const fmaRaw = Po && Or && Go && Me ? rawAngleBetweenLines(Po, Or, Go, Me) : null;
  // IMPA: inner posterior-superior angle between lower incisor axis (L1Apex->L1Tip) and mandibular plane (Me->Go)
  const impaRaw = L1Apex && L1Tip && Me && Go ? rawAngleBetweenLines(L1Apex, L1Tip, Me, Go) : null;
  const fma = fmaRaw !== null ? Number(fmaRaw.toFixed(1)) : null;
  const impa = impaRaw !== null ? Number(impaRaw.toFixed(1)) : null;
  const fmia = fma !== null && impa !== null ? Number((180 - fma - impa).toFixed(1)) : null;

  const snGoGn = S && N && Go && (Gn || Me) ? angleBetweenLines(S, N, Go, (Gn || Me)!) : null;

  // Dental Inclinations & Signed Linear Positions (Steiner)
  // U1-SN: posterior-inferior angle between N->S and U1Apex->U1Tip (matches lib/ceph.ts)
  const u1Sn = U1Apex && U1Tip && S && N ? angleBetweenLines(N, S, U1Apex, U1Tip) : null;
  const u1NaDeg = U1Apex && U1Tip && N && A ? acuteAngleBetweenLines(N, A, U1Apex, U1Tip) : null;
  const u1NaMm =
    landmarks.U1Tip && landmarks.N && landmarks.A
      ? pointToLineDistanceMm(landmarks.U1Tip, landmarks.N, landmarks.A, imgW, imgH, pixelsPerMm, anteriorSign)
      : null;

  const l1NbDeg = L1Apex && L1Tip && N && B ? acuteAngleBetweenLines(N, B, L1Apex, L1Tip) : null;
  const l1NbMm =
    landmarks.L1Tip && landmarks.N && landmarks.B
      ? pointToLineDistanceMm(landmarks.L1Tip, landmarks.N, landmarks.B, imgW, imgH, pixelsPerMm, anteriorSign)
      : null;

  const interincisal =
    U1Tip && U1Apex && L1Tip && L1Apex
      ? Number((180 - (rawAngleBetweenLines(U1Apex, U1Tip, L1Apex, L1Tip) ?? 180)).toFixed(1))
      : null;

  // Downs Analysis (1948)
  const facialAngle =
    Po && Or && N && Pog ? angleBetweenLines(Or, Po, N, Pog) : null;
  const convexityDeg = (() => {
    if (!N || !A || !Pog || !landmarks.N || !landmarks.A || !landmarks.Pog) return null;
    const rawVertex = rawAngleThreePoints(N, A, Pog);
    if (rawVertex === null) return null;
    const dev = 180 - rawVertex;
    // Determine whether A is anterior or posterior to N->Pog without requiring calibration
    const signCheck = pointToLineDistanceMm(landmarks.A, landmarks.N, landmarks.Pog, imgW, imgH, 1, anteriorSign) ?? 0;
    return Number(((signCheck >= 0 ? 1 : -1) * dev).toFixed(1));
  })();
  const abPlaneAngle = (() => {
    if (!N || !Pog || !A || !B) return null;
    const vNPx = (Pog.x - N.x) * anteriorSign;
    const vNPy = Pog.y - N.y;
    const vABx = (B.x - A.x) * anteriorSign;
    const vABy = B.y - A.y;
    let signed = (-Math.atan2(vNPx * vABy - vNPy * vABx, vNPx * vABx + vNPy * vABy) * 180) / Math.PI;
    if (signed <= -180) signed += 360;
    else if (signed > 180) signed -= 360;
    return Number(signed.toFixed(1));
  })();
  const yAxisFh = Po && Or && S && (Gn || Pog) ? angleBetweenLines(Po, Or, S, (Gn || Pog)!) : null;
  const cantOcclusal = Po && Or && occRear && occFront ? angleBetweenLines(Or, Po, occFront, occRear) : null;
  const l1ToOcclusal = (() => {
    if (!L1Apex || !L1Tip || !occRear || !occFront) return null;
    const raw = rawAngleBetweenLines(L1Apex, L1Tip, occFront, occRear);
    return raw === null ? null : Number(Math.abs(90 - raw).toFixed(1));
  })();

  // McNamara Analysis (1984): Co-A, Co-Gn, Maxillomandibular Diff, A to N-Perp, Pog to N-Perp, LAFH
  const coA =
    landmarks.Co && landmarks.A ? distanceMm(landmarks.Co, landmarks.A, imgW, imgH, pixelsPerMm) : null;
  const coGn =
    landmarks.Co && (landmarks.Gn || landmarks.Me)
      ? distanceMm(landmarks.Co, (landmarks.Gn || landmarks.Me)!, imgW, imgH, pixelsPerMm)
      : null;
  const mmDiff = coA !== null && coGn !== null ? Number((coGn - coA).toFixed(1)) : null;
  const lafh =
    landmarks.ANS && landmarks.Me ? distanceMm(landmarks.ANS, landmarks.Me, imgW, imgH, pixelsPerMm) : null;

  const computeNPerpMm = (targetPt: Point2D | null): number | null => {
    if (!targetPt || !N || !Po || !Or || !pixelsPerMm || pixelsPerMm <= 0) return null;
    const fhx = Or.x - Po.x;
    const fhy = Or.y - Po.y;
    const fhLen = Math.hypot(fhx, fhy);
    if (fhLen === 0) return null;
    // Downward perpendicular to FH from N
    let downX = -fhy / fhLen;
    let downY = fhx / fhLen;
    if (downY < 0) {
      downX = -downX;
      downY = -downY;
    }
    const cross = ((targetPt.x - N.x) * downY - (targetPt.y - N.y) * downX) * anteriorSign;
    return Number((cross / pixelsPerMm).toFixed(1));
  };
  const aNPerp = computeNPerpMm(A);
  const pogNPerp = computeNPerpMm(Pog);

  // Jarabak / Björk Polygon
  const saddleAngle = N && S && Ar ? angleThreePoints(N, S, Ar) : null;
  const articularAngle = S && Ar && Go ? angleThreePoints(S, Ar, Go) : null;
  const gonialAngle = Ar && Go && Me ? angleThreePoints(Ar, Go, Me) : null;
  const jarabakSum =
    saddleAngle !== null && articularAngle !== null && gonialAngle !== null
      ? Number((saddleAngle + articularAngle + gonialAngle).toFixed(1))
      : null;

  // Ricketts & Soft Tissue
  const facialAxis =
    Ba && N && S && (Gn || Pog || Me)
      ? Number((angleBetweenLines(Ba, N, S, (Gn || Pog || Me)!)).toFixed(1))
      : null;
  // Pronasale is a different construction. Never reuse the Col norm band for it.
  const nasalPoint = Col ?? Pn;
  const nasalMethod = Col ? 'Col–Sn–Ls' : Pn ? 'Pn–Sn–Ls' : '';
  const nasalAngle = nasalPoint && Sn && Ls ? rawAngleThreePoints(nasalPoint, Sn, Ls) : null;
  const nasolabial = nasalAngle === null ? null : Number(nasalAngle.toFixed(1));
  const lowerLipELine =
    landmarks.Li && landmarks.Pn && landmarks.PogS
      ? pointToLineDistanceMm(landmarks.Li, landmarks.Pn, landmarks.PogS, imgW, imgH, pixelsPerMm, anteriorSign)
      : null;
  const upperLipELine =
    landmarks.Ls && landmarks.Pn && landmarks.PogS
      ? pointToLineDistanceMm(landmarks.Ls, landmarks.Pn, landmarks.PogS, imgW, imgH, pixelsPerMm, anteriorSign)
      : null;

  // Kim's Analysis (1974 / 1978 / 1994): ODI, APDI, Combination Factor (CF), and Extraction Index (EI - Advisory Only)
  // Palatal plane angle to FH: positive when palatal plane slopes downward-anteriorly, negative when upward-anteriorly
  const ppFhSigned = (() => {
    if (!Po || !Or || !PNS || !ANS) return null;
    const fhx = (Or.x - Po.x) * anteriorSign;
    const fhy = Or.y - Po.y;
    const ppx = (ANS.x - PNS.x) * anteriorSign;
    const ppy = ANS.y - PNS.y;
    const m1 = Math.hypot(fhx, fhy);
    const m2 = Math.hypot(ppx, ppy);
    if (m1 === 0 || m2 === 0) return null;
    return (Math.atan2(fhx * ppy - fhy * ppx, fhx * ppx + fhy * ppy) * 180) / Math.PI;
  })();
  const abToMp = A && B && Go && Me ? acuteAngleBetweenLines(A, B, Go, Me) : null;
  const odi = abToMp !== null && ppFhSigned !== null ? Number((abToMp + ppFhSigned).toFixed(1)) : null;
  const apdi =
    facialAngle !== null && abPlaneAngle !== null && ppFhSigned !== null
      ? Number((facialAngle + abPlaneAngle + ppFhSigned).toFixed(1))
      : null;
  const kimCf = odi !== null && apdi !== null ? Number((odi + apdi).toFixed(1)) : null;
  const allMetrics: Array<AnalysisMetric & { systems: CephSystemId[] }> = [
    {
      key: 'SNA',
      systems: ['all', 'steiner'],
      labelAr: 'زاوية SNA (وضع الفك العلوي)',
      labelEn: 'SNA Angle (Maxillary Position)',
      value: sna,
      unit: 'deg',
      normRange: '82° ± 2°',
      formulaDesc: 'Steiner: الزاوية عند N بين خط S-N وخط N-A',
      interpretation:
        sna === null ? 'ناقص معالم (S, N, A)' : sna > 84 ? 'تقدم فك علوي' : sna < 80 ? 'تراجع فك علوي' : 'ضمن المعدل الطبيعي',
      requiresCalibration: false,
    },
    {
      key: 'SNB',
      systems: ['all', 'steiner'],
      labelAr: 'زاوية SNB (وضع الفك السفلي)',
      labelEn: 'SNB Angle (Mandibular Position)',
      value: snb,
      unit: 'deg',
      normRange: '80° ± 2°',
      formulaDesc: 'Steiner: الزاوية عند N بين خط S-N وخط N-B',
      interpretation:
        snb === null ? 'ناقص معالم (S, N, B)' : snb > 82 ? 'تقدم فك سفلي' : snb < 78 ? 'تراجع فك سفلي' : 'ضمن المعدل الطبيعي',
      requiresCalibration: false,
    },
    {
      key: 'ANB',
      systems: ['all', 'steiner'],
      labelAr: 'زاوية ANB (العلاقة الهيكلية)',
      labelEn: 'ANB Angle (Skeletal Class)',
      value: anb,
      unit: 'deg',
      normRange: '2° ± 2°',
      formulaDesc: 'Steiner: الفرق الحسابي الموقّع SNA − SNB',
      interpretation:
        anb === null ? 'ناقص معالم' : anb > 4 ? 'صنف هيكلي ثانٍ (Class II)' : anb < 0 ? 'صنف هيكلي ثالث (Class III)' : 'صنف هيكلي أول (Class I)',
      requiresCalibration: false,
    },
    ...(snd !== null
      ? [
          {
            key: 'SND',
            systems: ['steiner'] as CephSystemId[],
            labelAr: 'زاوية SND (مركز الارتفاق الذقني)',
            labelEn: 'SND Angle (Symphysis Center)',
            value: snd,
            unit: 'deg' as const,
            normRange: '76° – 78°',
            formulaDesc: 'Steiner: الزاوية بين S-N و N-D',
            interpretation: snd > 79 ? 'تقدم ذقني' : snd < 74 ? 'تراجع ذقني' : 'موضع ذقني متوازن',
            requiresCalibration: false,
          },
        ]
      : []),
    {
      key: 'WITS_MM',
      systems: ['all', 'steiner', 'ricketts'],
      labelAr: 'تقييم ويتس (Wits Appraisal AO-BO)',
      labelEn: 'Wits Appraisal (AO-BO)',
      value: witsMm,
      unit: 'mm',
      normRange: '-1 to +1 mm (± 2 mm)',
      formulaDesc: 'Jacobson (1975): المسافة الموقّعة AO − BO على مستوى الإطباق الوظيفي',
      interpretation:
        witsMm === null
          ? 'يتطلب مستوى الإطباق ومعايرة mm/px'
          : witsMm > 2
          ? 'تقدم نسبي علوي (Class II)'
          : witsMm < -2
          ? 'تقدم نسبي سفلي (Class III)'
          : 'علاقة إطباقية متوازنة',
      requiresCalibration: true,
    },
    {
      key: 'FMA',
      systems: ['all', 'tweed', 'downs', 'ricketts'],
      labelAr: 'زاوية FMA (المستوى الفكي السفلي)',
      labelEn: 'FMA (Frankfort Mandibular Plane)',
      value: fma,
      unit: 'deg',
      normRange: '25° ± 3°',
      formulaDesc: 'Tweed / Downs: الزاوية بين مستوى فرانكفورت Po-Or والمستوى الفكي Go-Me',
      interpretation:
        fma === null ? 'ناقص معالم' : fma > 28 ? 'نمو عمودي زائد (Hyperdivergent)' : fma < 22 ? 'نمو أفقي (Hypodivergent)' : 'نمط عمودي متوازن',
      requiresCalibration: false,
    },
    {
      key: 'IMPA',
      systems: ['all', 'tweed', 'downs'],
      labelAr: 'ميل القواطع السفلية IMPA',
      labelEn: 'IMPA (Lower Incisor to Mandibular Plane)',
      value: impa,
      unit: 'deg',
      normRange: '90° ± 5°',
      formulaDesc: 'مثلث تويد: الزاوية الداخلية بين محور القاطع السفلي والمستوى الفكي Go-Me',
      interpretation:
        impa === null ? 'ناقص معالم' : impa > 95 ? 'بروز/ميلان أمامي للسفلي' : impa < 85 ? 'انكفاء للسفلي' : 'ميلان طبيعي',
      requiresCalibration: false,
    },
    {
      key: 'FMIA',
      systems: ['all', 'tweed'],
      labelAr: 'زاوية FMIA (مثلث تويد)',
      labelEn: 'FMIA (Frankfort Mandibular Incisor)',
      value: fmia,
      unit: 'deg',
      normRange: '65° ± 4°',
      formulaDesc: 'تكميلي مثلث تويد المحقّق للهوية (FMA + IMPA + FMIA = 180°)',
      interpretation:
        fmia === null ? 'ناقص معالم' : fmia < 60 ? 'بروز قاطعي سفلي' : fmia > 70 ? 'تراجع قاطعي سفلي' : 'توازن مثالي (Tweed)',
      requiresCalibration: false,
    },
    {
      key: 'SN_GOGN',
      systems: ['all', 'steiner', 'jarabak'],
      labelAr: 'زاوية SN-GoGn (ميلان الفك لقاعدة الجمجمة)',
      labelEn: 'SN to Go-Gn Angle',
      value: snGoGn,
      unit: 'deg',
      normRange: '32° ± 4°',
      formulaDesc: 'Steiner: الزاوية بين خط S-N ومستوى الفك السفلي Go-Gn/Me',
      interpretation:
        snGoGn === null ? 'ناقص معالم' : snGoGn > 36 ? 'زاوية عالية (High Angle)' : snGoGn < 28 ? 'زاوية منخفضة (Low Angle)' : 'متوازن',
      requiresCalibration: false,
    },
    {
      key: 'U1_SN',
      systems: ['all', 'steiner'],
      labelAr: 'ميل القواطع العلوية U1-SN',
      labelEn: 'U1 to SN Inclination',
      value: u1Sn,
      unit: 'deg',
      normRange: '104° ± 4°',
      formulaDesc: 'Steiner: الزاوية الخلفية السفلية لمحور القاطع العلوي مع خط S-N',
      interpretation:
        u1Sn === null ? 'ناقص معالم' : u1Sn > 108 ? 'بروز/ميلان أمامي للعلوي' : u1Sn < 100 ? 'انكفاء للعلوي' : 'ميلان طبيعي',
      requiresCalibration: false,
    },
    {
      key: 'U1_NA_DEG',
      systems: ['all', 'steiner'],
      labelAr: 'زاوية U1-NA (ميل القاطع العلوي)',
      labelEn: 'U1 to NA (deg)',
      value: u1NaDeg,
      unit: 'deg',
      normRange: '22° ± 4°',
      formulaDesc: 'Steiner: الزاوية الحادة بين محور الثنية العلوية ومستقيم N-A',
      interpretation:
        u1NaDeg === null ? 'ناقص معالم' : u1NaDeg > 26 ? 'بروز محوري علوي' : u1NaDeg < 18 ? 'تراجع محوري علوي' : 'ميل طبيعي',
      requiresCalibration: false,
    },
    {
      key: 'U1_NA_MM',
      systems: ['all', 'steiner'],
      labelAr: 'بروز U1-NA (مم موقّع)',
      labelEn: 'U1 to NA (mm, signed)',
      value: u1NaMm,
      unit: 'mm',
      normRange: '+4 mm ± 2',
      formulaDesc: 'Steiner: المسافة الخطية الموقّعة من حافة القاطع العلوي إلى خط N-A (الأمام موجب)',
      interpretation:
        u1NaMm === null ? 'يتطلب معايرة mm/px' : u1NaMm > 6 ? 'تقدم بدني للقاطع العلوي' : u1NaMm < 2 ? 'تراجع بدني للقاطع العلوي' : 'موضع طبيعي',
      requiresCalibration: true,
    },
    {
      key: 'L1_NB_DEG',
      systems: ['all', 'steiner'],
      labelAr: 'زاوية L1-NB (ميل القاطع السفلي)',
      labelEn: 'L1 to NB (deg)',
      value: l1NbDeg,
      unit: 'deg',
      normRange: '25° ± 4°',
      formulaDesc: 'Steiner: الزاوية الحادة بين محور الثنية السفلية ومستقيم N-B',
      interpretation:
        l1NbDeg === null ? 'ناقص معالم' : l1NbDeg > 29 ? 'بروز محوري سفلي' : l1NbDeg < 21 ? 'انكفاء محوري سفلي' : 'ميل طبيعي',
      requiresCalibration: false,
    },
    {
      key: 'L1_NB_MM',
      systems: ['all', 'steiner'],
      labelAr: 'بروز L1-NB (مم موقّع)',
      labelEn: 'L1 to NB (mm, signed)',
      value: l1NbMm,
      unit: 'mm',
      normRange: '+4 mm ± 2',
      formulaDesc: 'Steiner: المسافة الخطية الموقّعة من حافة القاطع السفلي إلى خط N-B (الأمام موجب)',
      interpretation:
        l1NbMm === null ? 'يتطلب معايرة mm/px' : l1NbMm > 6 ? 'تقدم بدني للقواطع السفلية' : l1NbMm < 2 ? 'تراجع بدني للقواطع السفلية' : 'ضمن النطاق الطبيعي',
      requiresCalibration: true,
    },
    {
      key: 'INTERINCISAL',
      systems: ['all', 'steiner', 'downs', 'ricketts'],
      labelAr: 'الزاوية بين القواطع (Interincisal)',
      labelEn: 'Interincisal Angle',
      value: interincisal,
      unit: 'deg',
      normRange: '130° ± 5°',
      formulaDesc: 'Steiner / Downs: الزاوية الداخلية بين المحور الطولي للقاطع العلوي والسفلي',
      interpretation:
        interincisal === null ? 'ناقص معالم' : interincisal < 125 ? 'بروز ثنائي القواطع' : interincisal > 136 ? 'انكفاء القواطع (عضة عميقة محتملة)' : 'زاوية متوازنة',
      requiresCalibration: false,
    },
    // Downs Analysis Metrics
    {
      key: 'FACIAL_ANGLE',
      systems: ['all', 'downs'],
      labelAr: 'الزاوية الوجهية لداونز (FH to N-Pog)',
      labelEn: 'Downs Facial Angle (FH to N-Pog)',
      value: facialAngle,
      unit: 'deg',
      normRange: '87.8° ± 3.6°',
      formulaDesc: 'Downs (1948): الزاوية الخلفية السفلية بين مستوى فرانكفورت والمستوى الوجهي N-Pog',
      interpretation:
        facialAngle === null ? 'يتطلب Po, Or, N, Pog' : facialAngle > 91.4 ? 'تقدم ذقني هيكلي (Prognathic)' : facialAngle < 84.2 ? 'تراجع ذقني (Retrognathic)' : 'توضع ذقني متوازن',
      requiresCalibration: false,
    },
    {
      key: 'CONVEXITY_DEG',
      systems: ['all', 'downs'],
      labelAr: 'زاوية التحدب الهيكلي لداونز (N-A-Pog)',
      labelEn: 'Downs Angle of Convexity (N-A-Pog)',
      value: convexityDeg,
      unit: 'deg',
      normRange: '0° ± 5.1°',
      formulaDesc: 'Downs (1948): انحراف نقطة A الموقّع عن خط N-Pog (+ محدب Class II، − مقعر Class III)',
      interpretation:
        convexityDeg === null ? 'يتطلب N, A, Pog' : convexityDeg > 5.1 ? 'تحدب هيكلي (Class II)' : convexityDeg < -5.1 ? 'تقعر هيكلي (Class III)' : 'استقامة هيكلية متوازنة',
      requiresCalibration: false,
    },
    {
      key: 'AB_PLANE',
      systems: ['downs'],
      labelAr: 'زاوية مستوى A-B مع N-Pog (Downs)',
      labelEn: 'Downs A-B Plane Angle',
      value: abPlaneAngle,
      unit: 'deg',
      normRange: '-4.6° ± 3.9°',
      formulaDesc: 'Downs (1948): الزاوية الموقّعة بين خط A-B والمستوى الوجهي N-Pog',
      interpretation:
        abPlaneAngle === null ? 'يتطلب N, Pog, A, B' : abPlaneAngle < -8.5 ? 'تراجع B بالنسبة لـ A (Class II)' : abPlaneAngle > -0.7 ? 'تقدم B بالنسبة لـ A (Class III)' : 'علاقة قاعدتين متوازنة',
      requiresCalibration: false,
    },
    {
      key: 'Y_AXIS_FH',
      systems: ['downs'],
      labelAr: 'محور النمو Y-Axis مع FH (Downs)',
      labelEn: 'Downs Y-Axis (S-Gn to FH)',
      value: yAxisFh,
      unit: 'deg',
      normRange: '59.4° ± 3.8°',
      formulaDesc: 'Downs (1948): الزاوية الأمامية السفلية بين S-Gn ومستوى فرانكفورت',
      interpretation:
        yAxisFh === null ? 'يتطلب Po, Or, S, Gn' : yAxisFh > 63.2 ? 'اتجاه نمو عمودي هابط' : yAxisFh < 55.6 ? 'اتجاه نمو أفقي أمامي' : 'اتجاه نمو طبيعي',
      requiresCalibration: false,
    },
    {
      key: 'CANT_OCCLUSAL',
      systems: ['downs'],
      labelAr: 'ميل مستوى الإطباق مع FH (Downs)',
      labelEn: 'Cant of Occlusal Plane (to FH)',
      value: cantOcclusal,
      unit: 'deg',
      normRange: '9.3° ± 3.8°',
      formulaDesc: 'Downs (1948): ميل مستوى الإطباق الوظيفي بالنسبة لمستوى فرانكفورت',
      interpretation:
        cantOcclusal === null ? 'يتطلب Po, Or ومستوى الإطباق' : cantOcclusal > 13.1 ? 'انحدار إطباقي حاد' : 'ميل إطباقي متوازن',
      requiresCalibration: false,
    },
    {
      key: 'L1_OP_DOWNS',
      systems: ['downs'],
      labelAr: 'انحراف القاطع السفلي عن عمود الإطباق (Downs)',
      labelEn: 'L1 to Occlusal Plane (Downs)',
      value: l1ToOcclusal,
      unit: 'deg',
      normRange: '14.5° ± 5.5°',
      formulaDesc: 'Downs (1948): انحراف محور القاطع السفلي عن العمود المقام على مستوى الإطباق',
      interpretation:
        l1ToOcclusal === null ? 'يتطلب L1 ومستوى الإطباق' : l1ToOcclusal > 20 ? 'بروز قاطعي سفلي على الإطباق' : 'ضمن المدى المرجعي',
      requiresCalibration: false,
    },
    // McNamara Analysis Metrics
    {
      key: 'A_NPERP',
      systems: ['all', 'mcnamara'],
      labelAr: 'بُعد A عن عمود نازيون (A to N-Perp)',
      labelEn: 'Point A to Nasion-Perpendicular',
      value: aNPerp,
      unit: 'mm',
      normRange: '0 to +1 mm',
      formulaDesc: 'McNamara (1984): البعد الموقّع لنقطة A عن العمود النازل من N على FH',
      interpretation:
        aNPerp === null ? 'يتطلب N, Po, Or, A ومعايرة mm/px' : aNPerp > 2 ? 'تقدم فك علوي' : aNPerp < -2 ? 'تراجع فك علوي' : 'موضع علوي متوازن',
      requiresCalibration: true,
    },
    {
      key: 'POG_NPERP',
      systems: ['all', 'mcnamara'],
      labelAr: 'بُعد Pog عن عمود نازيون (Pog to N-Perp)',
      labelEn: 'Pogonion to Nasion-Perpendicular',
      value: pogNPerp,
      unit: 'mm',
      normRange: '-4 to 0 mm (Adults)',
      formulaDesc: 'McNamara (1984): البعد الموقّع لـ Pog عن العمود النازل من N على FH',
      interpretation:
        pogNPerp === null ? 'يتطلب N, Po, Or, Pog ومعايرة mm/px' : pogNPerp > 2 ? 'بروز فك سفلي' : pogNPerp < -6 ? 'تراجع فك سفلي' : 'موضع ذقني متوازن',
      requiresCalibration: true,
    },
    {
      key: 'CO_A',
      systems: ['all', 'mcnamara'],
      labelAr: 'الطول الفعال للفك العلوي Co-A',
      labelEn: 'Effective Maxillary Length (Co-A)',
      value: coA,
      unit: 'mm',
      normRange: '85–95 mm',
      formulaDesc: 'McNamara (1984): المسافة الخطية من اللقمة Co إلى نقطة A',
      interpretation: coA === null ? 'يتطلب Co و A ومعايرة' : coA < 83 ? 'قصور علوي هيكلي' : coA > 98 ? 'زيادة طول علوي' : 'طول علوي متناسب',
      requiresCalibration: true,
    },
    {
      key: 'CO_GN',
      systems: ['all', 'mcnamara'],
      labelAr: 'الطول الفعال للفك السفلي Co-Gn',
      labelEn: 'Effective Mandibular Length (Co-Gn)',
      value: coGn,
      unit: 'mm',
      normRange: '110–126 mm',
      formulaDesc: 'McNamara (1984): المسافة الخطية من اللقمة Co إلى الذقن Gn',
      interpretation: coGn === null ? 'يتطلب Co و Gn ومعايرة' : coGn < 108 ? 'صغر فك سفلي' : coGn > 130 ? 'ضخامة فك سفلي' : 'طول سفلي متناسب',
      requiresCalibration: true,
    },
    {
      key: 'MM_DIFF',
      systems: ['mcnamara'],
      labelAr: 'التفاضل الفكي (Co-Gn − Co-A)',
      labelEn: 'Maxillomandibular Differential',
      value: mmDiff,
      unit: 'mm',
      normRange: '24–30 mm',
      formulaDesc: 'McNamara (1984): الفرق بين الطول الفعلي للفك السفلي والعلوي',
      interpretation: mmDiff === null ? 'يتطلب Co, A, Gn ومعايرة' : mmDiff > 32 ? 'زيادة تفاضل الفك السفلي' : mmDiff < 22 ? 'نقص تفاضل الفك السفلي' : 'تفاضل فكي متناسق',
      requiresCalibration: true,
    },
    {
      key: 'LAFH',
      systems: ['all', 'mcnamara'],
      labelAr: 'ارتفاع الوجه الأمامي السفلي ANS-Me',
      labelEn: 'Lower Anterior Facial Height (ANS-Me)',
      value: lafh,
      unit: 'mm',
      normRange: '62–70 mm',
      formulaDesc: 'McNamara (1984): المسافة بين الشوكة الأنفية الأمامية ANS والذقن Me',
      interpretation: lafh === null ? 'يتطلب ANS و Me ومعايرة' : lafh > 72 ? 'زيادة ارتفاع الثلث السفلي' : lafh < 60 ? 'نقص ارتفاع الثلث السفلي' : 'ارتفاع سفلي متوازن',
      requiresCalibration: true,
    },
    // Jarabak / Björk
    {
      key: 'SADDLE_ANGLE',
      systems: ['all', 'jarabak'],
      labelAr: 'زاوية السرج التركي (N-S-Ar)',
      labelEn: 'Saddle Angle (N-S-Ar)',
      value: saddleAngle,
      unit: 'deg',
      normRange: '123° ± 5°',
      formulaDesc: 'Björk / Jarabak: علاقة المفصل بقاعدة الجمجمة الخلفية',
      interpretation: saddleAngle === null ? 'يتطلب N, S, Ar' : saddleAngle > 128 ? 'توضع خلفي للمفصل (نمو خلفي)' : 'ضمن المعدل',
      requiresCalibration: false,
    },
    {
      key: 'ARTICULAR_ANGLE',
      systems: ['all', 'jarabak'],
      labelAr: 'الزاوية المفصلية (S-Ar-Go)',
      labelEn: 'Articular Angle (S-Ar-Go)',
      value: articularAngle,
      unit: 'deg',
      normRange: '143° ± 6°',
      formulaDesc: 'Björk / Jarabak: زاوية ميل الفرع الصاعد بالنسبة لقاعدة الجمجمة',
      interpretation: articularAngle === null ? 'يتطلب S, Ar, Go' : articularAngle > 149 ? 'ميل خلفي للفك' : 'ميل متوازن',
      requiresCalibration: false,
    },
    {
      key: 'GONIAL_ANGLE',
      systems: ['all', 'jarabak'],
      labelAr: 'زاوية الفك السفلي (Ar-Go-Me)',
      labelEn: 'Gonial Angle (Ar-Go-Me)',
      value: gonialAngle,
      unit: 'deg',
      normRange: '128° ± 6°',
      formulaDesc: 'Björk / Jarabak: الزاوية بين الفرع الصاعد وجسم الفك السفلي',
      interpretation: gonialAngle === null ? 'يتطلب Ar, Go, Me' : gonialAngle > 134 ? 'منفرجة (اتجاه عمودي)' : gonialAngle < 120 ? 'حادة (عضة عميقة)' : 'طبيعية',
      requiresCalibration: false,
    },
    {
      key: 'JARABAK_SUM',
      systems: ['all', 'jarabak'],
      labelAr: 'مجموع زوايا جاراباك (Sum of Björk)',
      labelEn: 'Jarabak / Björk Sum',
      value: jarabakSum,
      unit: 'deg',
      normRange: '396° ± 6°',
      formulaDesc: 'مجموع (N-S-Ar + S-Ar-Go + Ar-Go-Me) للتنبؤ باتجاه النمو',
      interpretation:
        jarabakSum === null
          ? 'يتطلب N, S, Ar, Go, Me'
          : jarabakSum > 402
          ? 'نمو عمودي مع عقارب الساعة (CW)'
          : jarabakSum < 390
          ? 'نمو أفقي عكس عقارب الساعة (CCW)'
          : 'نمو متوازن',
      requiresCalibration: false,
    },
    // Kim's Analysis & Advisory Extraction Index
    {
      key: 'ODI',
      systems: ['all', 'kim'],
      labelAr: 'مؤشر عمق العضة لكيم (ODI)',
      labelEn: 'Kim Overbite Depth Indicator (ODI)',
      value: odi,
      unit: 'deg',
      normRange: '74.5° ± 6.0°',
      formulaDesc: 'Kim (1974): زاوية AB-MP مضافاً إليها ميل المستوى الحنكي PP-FH الموقّع',
      interpretation:
        odi === null ? 'يتطلب A, B, Go, Me, ANS, PNS, Po, Or' : odi < 68 ? 'ميل هيكلي لعضة مفتوحة' : odi > 80.5 ? 'ميل هيكلي لعضة عميقة' : 'توازن عمودي لعمق العضة',
      requiresCalibration: false,
    },
    {
      key: 'APDI',
      systems: ['all', 'kim'],
      labelAr: 'مؤشر الخلل السهمي لكيم (APDI)',
      labelEn: 'Kim Anteroposterior Dysplasia Indicator (APDI)',
      value: apdi,
      unit: 'deg',
      normRange: '81.4° ± 3.8°',
      formulaDesc: 'Kim (1978): مجموع الزاوية الوجهية + زاوية AB-Plane الموقّعة + ميل المستوى الحنكي PP-FH',
      interpretation:
        apdi === null ? 'يتطلب Po, Or, N, Pog, A, B, ANS, PNS' : apdi < 77.5 ? 'ميل لصنف ثانٍ هيكلي (Class II)' : apdi > 85.5 ? 'ميل لصنف ثالث هيكلي (Class III)' : 'توازن سهمي (Class I)',
      requiresCalibration: false,
    },
    {
      key: 'KIM_CF',
      systems: ['all', 'kim'],
      labelAr: 'عامل الدمج لكيم (Combination Factor CF)',
      labelEn: 'Kim Combination Factor (ODI + APDI)',
      value: kimCf,
      unit: 'deg',
      normRange: '155.9° ± 7.1°',
      formulaDesc: 'Kim (1979): حاصل جمع ODI + APDI',
      interpretation:
        kimCf === null ? 'يتطلب ODI و APDI' : kimCf < 150 ? 'انخفاض CF (يرتبط بزيادة الحاجة للمسافة)' : kimCf > 163 ? 'ارتفاع CF (يفضل المحافظة على القوس غالباً)' : 'عامل دمج متوسط متوازن',
      requiresCalibration: false,
    },
    {
      key: 'KIM_EI',
      systems: ['all', 'kim'],
      labelAr: 'مؤشر كيم للقلع (EI — مؤشر استرشادي فقط)',
      labelEn: 'Kim Extraction Index (EI — Advisory Indicator Only)',
      value: null,
      unit: 'deg',
      normRange: '—',
      formulaDesc: 'الحساب موقوف إلى حين اعتماد تعريف موحد.',
      interpretation: 'قرار القلع يتطلب تقييم الطبيب للحالة والفحص السريري.',
      requiresCalibration: false,
    },
    // Ricketts & Soft Tissue
    {
      key: 'FACIAL_AXIS',
      systems: ['all', 'ricketts'],
      labelAr: 'محور الوجه Ricketts (Ba-N / S-Gn)',
      labelEn: 'Ricketts Facial Axis',
      value: facialAxis,
      unit: 'deg',
      normRange: '90° ± 3°',
      formulaDesc: 'زاوية محور النمو الوجهي نسبة لخط Ba-N',
      interpretation: facialAxis === null ? 'يتطلب Ba و Gn' : facialAxis < 86 ? 'دوران سفلي خلفي' : 'اتجاه نمو متوازن',
      requiresCalibration: false,
    },
    {
      key: !Col && Pn ? 'NASOLABIAL_PN' : 'NASOLABIAL',
      systems: ['all', 'ricketts'],
      labelAr: 'الزاوية الأنفية الشفوية' + (nasalMethod ? ' (' + nasalMethod + ')' : ''),
      labelEn: 'Nasolabial Angle' + (nasalMethod ? ' (' + nasalMethod + ')' : ''),
      value: nasolabial,
      unit: 'deg',
      normRange: Col ? '95° – 110°' : '',
      formulaDesc: nasalMethod ? 'الزاوية عند Sn وفق ' + nasalMethod : 'يتطلب Col أو Pn مع Sn وLs',
      interpretation: nasolabial === null ? 'يلزم تحديد Col أو Pn مع Sn وLs دون تطابق طرف مع الرأس'
        : !Col ? 'قياس وصفي دون نطاق مرجعي'
        : nasolabial < 90 ? 'حادة (بروز شفوي علوي)' : nasolabial > 112 ? 'منفرجة (تراجع شفوي)' : 'متناسقة',
      requiresCalibration: false,
    },
    {
      key: 'LS_ELINE',
      systems: ['all', 'ricketts'],
      labelAr: 'الشفة العليا لخط Ricketts E',
      labelEn: 'Upper Lip to E-Line',
      value: upperLipELine,
      unit: 'mm',
      normRange: '-4 mm ± 2',
      formulaDesc: 'المسافة العمودية الموقّعة من Ls إلى خط Pn-Pog′ (تتطلب معايرة mm/px)',
      interpretation:
        upperLipELine === null ? 'يتطلب معايرة مقياس الصورة' : upperLipELine > -1 ? 'بروز الشفة العليا' : 'ضمن الحدود الجمالية',
      requiresCalibration: true,
    },
    {
      key: 'LI_ELINE',
      systems: ['all', 'ricketts'],
      labelAr: 'الشفة السفلى لخط Ricketts E',
      labelEn: 'Lower Lip to E-Line',
      value: lowerLipELine,
      unit: 'mm',
      normRange: '-2 mm ± 2',
      formulaDesc: 'المسافة العمودية الموقّعة من Li إلى خط Pn-Pog′ (تتطلب معايرة mm/px)',
      interpretation:
        lowerLipELine === null ? 'يتطلب معايرة مقياس الصورة' : lowerLipELine > 1 ? 'بروز الشفة السفلى' : 'ضمن الحدود الجمالية',
      requiresCalibration: true,
    },
  ];

  if (system === 'all') {
    return allMetrics.map(({ systems: _s, ...m }) => m);
  }
  return allMetrics.filter((m) => m.systems.includes(system)).map(({ systems: _s, ...m }) => m);
}

export function resolveCephSystemFromLabel(raw?: string | null): CephSystemId {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('steiner')) return 'steiner';
  if (s.includes('tweed')) return 'tweed';
  if (s.includes('downs')) return 'downs';
  if (s.includes('mcnamara')) return 'mcnamara';
  if (s.includes('ricketts')) return 'ricketts';
  if (s.includes('jarabak') || s.includes('bjork') || s.includes('björk')) return 'jarabak';
  if (s.includes('kim')) return 'kim';
  return 'all';
}

/**
 * Server-side & client-side scientific validation + metric recomputation for OrthoCore cephalometrics.
 * Guarantees:
 * - Valid finite landmark coordinates (no NaN/Infinity/out-of-bounds).
 * - Valid calibration (`pixelsPerMm > 0` or `calibrationValid === true`).
 * - At least 24 valid anatomical landmarks AND all required landmarks for the chosen school before approval.
 * - Server-authoritative recomputation of metrics when normalized coordinates are supplied.
 */
export function validateAndRecomputeCephAnalysis(input: {
  landmarks: Record<string, Point2D>;
  calibrationValid: boolean;
  pixelsPerMm?: number | null;
  analysisSystem?: string | null;
  imgW?: number;
  imgH?: number;
  minLandmarksForApproval?: number;
}): {
  validForApproval: boolean;
  validLandmarkCount: number;
  missingRequiredLandmarks: string[];
  reasonAr?: string;
  recomputedMetrics: AnalysisMetric[];
} {
  const normalized = normalizeCephLandmarks(input.landmarks || {});
  const validEntries = Object.entries(normalized).filter(
    ([, pt]) =>
      pt &&
      Number.isFinite(pt.x) &&
      Number.isFinite(pt.y) &&
      pt.x >= 0 &&
      pt.x <= 10000 &&
      pt.y >= 0 &&
      pt.y <= 10000,
  );
  const validLandmarkCount = validEntries.length;
  const sys = resolveCephSystemFromLabel(input.analysisSystem);
  const reqKeys = REQUIRED_CEPH_LANDMARKS_BY_SYSTEM[sys];
  const validMap = Object.fromEntries(validEntries);
  const missingRequiredLandmarks = reqKeys.filter((k) => !validMap[k]);
  const minCount = input.minLandmarksForApproval ?? 24;

  // Detect whether coordinates are normalized [0..1] or raw pixels
  const isNormalized = validEntries.every(([, pt]) => pt.x <= 1.5 && pt.y <= 1.5);
  const effW = isNormalized ? (input.imgW ?? 1000) : 1;
  const effH = isNormalized ? (input.imgH ?? 1000) : 1;
  const effPxPerMm =
    input.pixelsPerMm && input.pixelsPerMm > 0
      ? input.pixelsPerMm
      : input.calibrationValid
      ? 10 // default 0.1 mm/px normalized scale when media pixelsPerMm is resolved separately
      : null;

  const recomputedMetrics = computeCephalometricMetrics(validMap, effW, effH, effPxPerMm, sys);

  if (!input.calibrationValid || !effPxPerMm || effPxPerMm <= 0) {
    return {
      validForApproval: false,
      validLandmarkCount,
      missingRequiredLandmarks,
      reasonAr: 'لا يمكن اعتماد التحليل السيفالومتري قبل معايرة المقياس بدقة (mm/pixel > 0).',
      recomputedMetrics,
    };
  }
  if (validLandmarkCount < minCount) {
    return {
      validForApproval: false,
      validLandmarkCount,
      missingRequiredLandmarks,
      reasonAr: `لا يمكن اعتماد التحليل السيفالومتري قبل تثبيت ${minCount} نقطة تشريحية صالحة على الأقل (المثبّت حالياً: ${validLandmarkCount}).`,
      recomputedMetrics,
    };
  }
  if (missingRequiredLandmarks.length > 0) {
    return {
      validForApproval: false,
      validLandmarkCount,
      missingRequiredLandmarks,
      reasonAr: `نقاط أساسية ناقصة للتحليل المختار: ${missingRequiredLandmarks.join('، ')}`,
      recomputedMetrics,
    };
  }
  return {
    validForApproval: true,
    validLandmarkCount,
    missingRequiredLandmarks: [],
    recomputedMetrics,
  };
}
