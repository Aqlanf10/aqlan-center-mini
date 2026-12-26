import { AnalysisMetric } from "../types";
import {
  Point2D,
  angleBetweenLines,
  angleThreePoints,
  distanceMm,
  pointToLineDistanceMm,
} from "./geometry";

export type PhotoModeId =
  | 'frontal'
  | 'profile'
  | 'smile'
  | 'intraoral_frontal'
  | 'intraoral_right'
  | 'intraoral_left'
  | 'intraoral_upper'
  | 'intraoral_lower';

/**
 * Clinical Photo Analysis Catalog & Metrics Calculator
 */
export interface PhotoLandmarkDef {
  key: string;
  ar: string;
  en: string;
  hintAr: string;
}

export const PHOTO_LANDMARKS_CATALOG: Record<PhotoModeId, PhotoLandmarkDef[]> = {
  frontal: [
    { key: 'Tr', ar: 'Tr (منبت الشعر)', en: 'Tr (Trichion)', hintAr: 'حافة الجبهة العليا' },
    { key: 'G', ar: 'G (المقطب Glabella)', en: 'G (Glabella)', hintAr: 'منتصف ما بين الحاجبين' },
    { key: 'Sn', ar: 'Sn (تحت الأنف)', en: 'Sn (Subnasale)', hintAr: 'قاعدة الأنف' },
    { key: 'MeS', ar: "Me' (أسفل الذقن)", en: "Me' (Soft Menton)", hintAr: 'أدنى نقطة في الذقن' },
    { key: 'PuR', ar: 'PuR (حدقة اليمين)', en: 'Right Pupil', hintAr: 'مركز حدقة العين اليمنى' },
    { key: 'PuL', ar: 'PuL (حدقة اليسار)', en: 'Left Pupil', hintAr: 'مركز حدقة العين اليسرى' },
    { key: 'AlR', ar: 'AlR (جناح الأنف يمين)', en: 'Right Alare', hintAr: 'الحافة الخارجية اليمنى للأنف' },
    { key: 'AlL', ar: 'AlL (جناح الأنف يسار)', en: 'Left Alare', hintAr: 'الحافة الخارجية اليسرى للأنف' },
    { key: 'ChR', ar: 'ChR (زاوية الفم يمين)', en: 'Right Cheilion', hintAr: 'الزاوية اليمنى للشفتين' },
    { key: 'ChL', ar: 'ChL (زاوية الفم يسار)', en: 'Left Cheilion', hintAr: 'الزاوية اليسرى للشفتين' },
    { key: 'MidDental', ar: 'خط المنتصف السني', en: 'Upper Dental Midline', hintAr: 'خط التماس بين الثنيتين 11-21' },
  ],
  profile: [
    { key: 'G', ar: 'G (المقطب)', en: 'G (Glabella)', hintAr: 'أبرز نقطة جبهية بين الحاجبين' },
    { key: 'Pn', ar: 'Pn (ذروة الأنف)', en: 'Pn (Pronasale)', hintAr: 'طرف الأنف الأمامي' },
    { key: 'Col', ar: 'Col (عميد الأنف)', en: 'Col (Columella)', hintAr: 'الحافة السفلية لعميد الأنف' },
    { key: 'Sn', ar: 'Sn (تحت الأنف)', en: 'Sn (Subnasale)', hintAr: 'زاوية التقاء الأنف بالشفة' },
    { key: 'Ls', ar: 'Ls (الشفة العليا)', en: 'Ls (Upper Lip)', hintAr: 'أبرز نقطة بالشفة العليا' },
    { key: 'Li', ar: 'Li (الشفة السفلى)', en: 'Li (Lower Lip)', hintAr: 'أبرز نقطة بالشفة السفلى' },
    { key: 'BS', ar: "B' (ثنية الذقن)", en: "B' (Mentolabial Sulcus)", hintAr: 'أعمق نقطة بين الشفة السفلى والذقن' },
    { key: 'PogS', ar: "Pog' (ذقن رخوة)", en: "Pog' (Soft Pogonion)", hintAr: 'أبرز نقطة أمامية في الذقن' },
  ],
  smile: [
    { key: 'ChR', ar: 'ChR (زاوية الابتسامة يمين)', en: 'Right Smile Commissure', hintAr: 'أقصى زاوية فم يمين أثناء الابتسام' },
    { key: 'ChL', ar: 'ChL (زاوية الابتسامة يسار)', en: 'Left Smile Commissure', hintAr: 'أقصى زاوية فم يسار أثناء الابتسام' },
    { key: 'DentR', ar: 'DentR (آخر سن ظاهر يمين)', en: 'Right Buccal Tooth Edge', hintAr: 'الحافة الدهليزية لأبعد ضاحك/ضرس ظاهر يميناً' },
    { key: 'DentL', ar: 'DentL (آخر سن ظاهر يسار)', en: 'Left Buccal Tooth Edge', hintAr: 'الحافة الدهليزية لأبعد ضاحك/ضرس ظاهر يساراً' },
    { key: 'LipUpper', ar: 'الحافة السفلية للشفة العليا', en: 'Upper Lip Lower Border', hintAr: 'حد الشفة العليا فوق الثنية 11' },
    { key: 'Ging11', ar: 'السمت اللثوي 11', en: 'Gingival Zenith #11', hintAr: 'الحافة اللثوية للثنية 11' },
    { key: 'U1Edge', ar: 'الحافة القاطعة 11', en: 'Incisal Edge #11', hintAr: 'الحافة القاطعة للثنية العلوية 11' },
    { key: 'CanineL', ar: 'ذروة الناب 23', en: 'Canine Tip #23', hintAr: 'ذروة حدبة الناب العلوي لقوس الابتسامة' },
    { key: 'LipLower', ar: 'الشفة السفلى أسفل 11', en: 'Lower Lip Border', hintAr: 'الحافة العليا للشفة السفلى' },
    { key: 'FaceMid', ar: 'المنتصف الوجهي', en: 'Philtrum / Facial Midline', hintAr: 'منتصف النثرة الوجهية' },
    { key: 'DentMid', ar: 'المنتصف السني 11-21', en: 'Dental Midline 11-21', hintAr: 'خط التماس بين 11 و 21' },
  ],
  intraoral_frontal: [
    { key: 'UMid', ar: 'UMid (الخط المتوسط العلوي)', en: 'Upper Midline (11-21)', hintAr: 'نقطة التماس بين الثنيتين العلويتين 11-21' },
    { key: 'LMid', ar: 'LMid (الخط المتوسط السفلي)', en: 'Lower Midline (41-31)', hintAr: 'نقطة التماس بين الثنيتين السفليتين 41-31' },
    { key: 'UCanR', ar: 'UCanR (ذروة الناب #13)', en: 'Upper Right Canine #13', hintAr: 'ذروة الناب العلوي الأيمن لقياس ميلان مستوى الإطباق' },
    { key: 'UCanL', ar: 'UCanL (ذروة الناب #23)', en: 'Upper Left Canine #23', hintAr: 'ذروة الناب العلوي الأيسر لقياس ميلان مستوى الإطباق' },
    { key: 'Zen11', ar: 'Zen11 (السمت اللثوي #11)', en: 'Gingival Zenith #11', hintAr: 'أعلى نقطة في الهامش اللثوي للثنية #11' },
    { key: 'Zen21', ar: 'Zen21 (السمت اللثوي #21)', en: 'Gingival Zenith #21', hintAr: 'أعلى نقطة في الهامش اللثوي للثنية #21' },
    { key: 'U1Edge', ar: 'U1Edge (حافة #11 القاطعة)', en: 'Incisal Edge #11', hintAr: 'الحافة القاطعة للثنية العلوية #11' },
    { key: 'L1Edge', ar: 'L1Edge (حافة #41 القاطعة)', en: 'Incisal Edge #41', hintAr: 'الحافة القاطعة للثنية السفلية #41 (أو تقدير موضعها تحت #11)' },
    { key: 'Ging41', ar: 'Ging41 (لثة #41)', en: 'Gingival Margin #41', hintAr: 'الحافة اللثوية السفلية للثنية #41 لحساب نسبة التغطية' },
    { key: 'W11R', ar: 'W11R (وحشي #11)', en: 'Distal #11', hintAr: 'أعرض نقطة يمنى للثنية #11' },
    { key: 'W11L', ar: 'W11L (أنسي #11)', en: 'Mesial #11', hintAr: 'أعرض نقطة يسرى للثنية #11' },
    { key: 'W12R', ar: 'W12R (وحشي #12)', en: 'Distal #12', hintAr: 'الحافة الوحشية للرباعية #12' },
    { key: 'W12L', ar: 'W12L (أنسي #12)', en: 'Mesial #12', hintAr: 'الحافة الأنسية للرباعية #12' },
  ],
  intraoral_right: [
    { key: 'U6MB', ar: 'U6MB (حدبة الضرس #16)', en: 'Upper #16 MB Cusp', hintAr: 'الحدبة الأنسية الدهليزية للضرس العلوي الأول الأيمن #16' },
    { key: 'L6Groove', ar: 'L6Groove (ميزاب الضرس #46)', en: 'Lower #46 Buccal Groove', hintAr: 'الميزاب الدهليزي للضرس السفلي الأول الأيمن #46' },
    { key: 'U3Tip', ar: 'U3Tip (ذروة الناب #13)', en: 'Upper Canine #13 Tip', hintAr: 'ذروة حدبة الناب العلوي الأيمن #13' },
    { key: 'L34Embr', ar: 'L34Embr (بين 43 و 44)', en: 'Lower 43-44 Embrasure', hintAr: 'المسافة البينية بين الناب #43 والضاحك #44' },
    { key: 'U1Axis', ar: 'U1Axis (عنق #11)', en: 'Cervical Axis #11', hintAr: 'نقطة عنق التاج الدهليزي للثنية #11 لتحديد محور الميل' },
    { key: 'U1Lab', ar: 'U1Lab (حافة #11 الدهليزية)', en: 'Labial Edge #11', hintAr: 'أبرز نقطة في الحافة القاطعة للثنية #11' },
    { key: 'L1Lab', ar: 'L1Lab (حافة #41 الدهليزية)', en: 'Labial Edge #41', hintAr: 'الحافة القاطعة الدهليزية للثنية السفلية #41' },
  ],
  intraoral_left: [
    { key: 'U6MB', ar: 'U6MB (حدبة الضرس #26)', en: 'Upper #26 MB Cusp', hintAr: 'الحدبة الأنسية الدهليزية للضرس العلوي الأول الأيسر #26' },
    { key: 'L6Groove', ar: 'L6Groove (ميزاب الضرس #36)', en: 'Lower #36 Buccal Groove', hintAr: 'الميزاب الدهليزي للضرس السفلي الأول الأيسر #36' },
    { key: 'U3Tip', ar: 'U3Tip (ذروة الناب #23)', en: 'Upper Canine #23 Tip', hintAr: 'ذروة حدبة الناب العلوي الأيسر #23' },
    { key: 'L34Embr', ar: 'L34Embr (بين 33 و 34)', en: 'Lower 33-34 Embrasure', hintAr: 'المسافة البينية بين الناب #33 والضاحك #34' },
    { key: 'U1Axis', ar: 'U1Axis (عنق #21)', en: 'Cervical Axis #21', hintAr: 'نقطة عنق التاج الدهليزي للثنية #21 لتحديد محور الميل' },
    { key: 'U1Lab', ar: 'U1Lab (حافة #21 الدهليزية)', en: 'Labial Edge #21', hintAr: 'أبرز نقطة في الحافة القاطعة للثنية #21' },
    { key: 'L1Lab', ar: 'L1Lab (حافة #31 الدهليزية)', en: 'Labial Edge #31', hintAr: 'الحافة القاطعة الدهليزية للثنية السفلية #31' },
  ],
  intraoral_upper: [
    { key: 'IncMid', ar: 'IncMid (الخط المتوسط 11-21)', en: 'Incisive Papilla / 11-21', hintAr: 'منتصف الحليمة القاطعة بين 11 و 21' },
    { key: 'PalMid', ar: 'PalMid (الرفاء الحنكي الخلفي)', en: 'Posterior Palatal Raphe', hintAr: 'نقطة خلفية على الخط الناصف الحنكي' },
    { key: 'IncEdge', ar: 'IncEdge (ذروة قوس القواطع)', en: 'Anterior Incisal Arch Apex', hintAr: 'أمامي نقطة على قوس الحواف القاطعة 11-21' },
    { key: 'C3R', ar: 'C3R (ناب علوي يمين #13)', en: 'Upper Right Canine #13', hintAr: 'ذروة الناب العلوي الأيمن #13' },
    { key: 'C3L', ar: 'C3L (ناب علوي يسار #23)', en: 'Upper Left Canine #23', hintAr: 'ذروة الناب العلوي الأيسر #23' },
    { key: 'P4R', ar: 'P4R (ضاحك أول يمين #14)', en: 'Upper Right 1st Premolar #14', hintAr: 'الحفرة المركزية للضاحك العلوي #14' },
    { key: 'P4L', ar: 'P4L (ضاحك أول يسار #24)', en: 'Upper Left 1st Premolar #24', hintAr: 'الحفرة المركزية للضاحك العلوي #24' },
    { key: 'M6R', ar: 'M6R (ضرس أول يمين #16)', en: 'Upper Right 1st Molar #16', hintAr: 'الحفرة الأنسية المركزية للضرس #16' },
    { key: 'M6L', ar: 'M6L (ضرس أول يسار #26)', en: 'Upper Left 1st Molar #26', hintAr: 'الحفرة الأنسية المركزية للضرس #26' },
  ],
  intraoral_lower: [
    { key: 'IncMid', ar: 'IncMid (الخط المتوسط 41-31)', en: 'Lower Midline 41-31', hintAr: 'نقطة التماس بين الثنيتين السفليتين 41-31' },
    { key: 'PalMid', ar: 'PalMid (منتصف اللسان الخلفي)', en: 'Posterior Lingual Midline', hintAr: 'نقطة مرجعية خلفية على الخط الناصف لقاع الفم' },
    { key: 'IncEdge', ar: 'IncEdge (ذروة قوس القواطع)', en: 'Lower Incisal Arch Apex', hintAr: 'أمامي نقطة على قوس القواطع السفلية' },
    { key: 'C3R', ar: 'C3R (ناب سفلي يمين #43)', en: 'Lower Right Canine #43', hintAr: 'ذروة الناب السفلي الأيمن #43' },
    { key: 'C3L', ar: 'C3L (ناب سفلي يسار #33)', en: 'Lower Left Canine #33', hintAr: 'ذروة الناب السفلي الأيسر #33' },
    { key: 'P4R', ar: 'P4R (ضاحك أول يمين #44)', en: 'Lower Right 1st Premolar #44', hintAr: 'الحدبة الدهليزية للضاحك السفلي #44' },
    { key: 'P4L', ar: 'P4L (ضاحك أول يسار #34)', en: 'Lower Left 1st Premolar #34', hintAr: 'الحدبة الدهليزية للضاحك السفلي #34' },
    { key: 'M6R', ar: 'M6R (ضرس أول يمين #46)', en: 'Lower Right 1st Molar #46', hintAr: 'الحفرة المركزية للضرس السفلي #46' },
    { key: 'M6L', ar: 'M6L (ضرس أول يسار #36)', en: 'Lower Left 1st Molar #36', hintAr: 'الحفرة المركزية للضرس السفلي #36' },
  ],
};

export function computePhotoMetrics(
  mode: PhotoModeId,
  landmarks: Record<string, Point2D>,
  imgW = 1000,
  imgH = 1000,
  pixelsPerMm: number | null = null,
): AnalysisMetric[] {
  const px = (k: string): Point2D | null => {
    const p = landmarks[k];
    return p ? { x: p.x * imgW, y: p.y * imgH } : null;
  };

  if (mode === 'frontal') {
    const Tr = px('Tr');
    const G = px('G');
    const Sn = px('Sn');
    const MeS = px('MeS');
    const PuR = px('PuR');
    const PuL = px('PuL');
    const ChR = px('ChR');
    const ChL = px('ChL');
    const AlR = px('AlR');
    const AlL = px('AlL');
    const MidDental = px('MidDental');

    const totalH = Tr && MeS ? Math.abs(MeS.y - Tr.y) : null;
    const upperPct = Tr && G && totalH ? Number(((Math.abs(G.y - Tr.y) / totalH) * 100).toFixed(1)) : null;
    const midPct = G && Sn && totalH ? Number(((Math.abs(Sn.y - G.y) / totalH) * 100).toFixed(1)) : null;
    const lowerPct = Sn && MeS && totalH ? Number(((Math.abs(MeS.y - Sn.y) / totalH) * 100).toFixed(1)) : null;

    const cantAngle =
      PuR && PuL && ChR && ChL ? angleBetweenLines(PuR, PuL, ChR, ChL) : null;

    const midlineShiftMm =
      PuR && PuL && MidDental && pixelsPerMm && pixelsPerMm > 0
        ? Number(
            (
              Math.abs(MidDental.x - (PuR.x + PuL.x) / 2) /
              pixelsPerMm
            ).toFixed(1),
          )
        : null;

    const alarToCommissureRatio =
      AlR && AlL && ChR && ChL
        ? Number(((Math.hypot(ChR.x - ChL.x, ChR.y - ChL.y) / Math.max(1, Math.hypot(AlR.x - AlL.x, AlR.y - AlL.y))) * 100).toFixed(0))
        : null;

    return [
      {
        key: 'FACIAL_UPPER_THIRD',
        labelAr: 'نسبة الثلث الوجهي العلوي (Tr-G)',
        labelEn: 'Upper Facial Third (%)',
        value: upperPct,
        unit: '%',
        normRange: '33% ± 3%',
        formulaDesc: 'نسبة ارتفاع الجبهة إلى الارتفاع الوجهي الكلي',
        interpretation: upperPct === null ? 'حدد Tr, G, Me′' : Math.abs(upperPct - 33.3) <= 3.5 ? 'متناسق' : 'تفاوت نسبي بالثلث العلوي',
        requiresCalibration: false,
      },
      {
        key: 'FACIAL_MID_THIRD',
        labelAr: 'نسبة الثلث الوجهي الأوسط (G-Sn)',
        labelEn: 'Middle Facial Third (%)',
        value: midPct,
        unit: '%',
        normRange: '33% ± 3%',
        formulaDesc: 'نسبة الارتفاع بين الحاجبين وقاعدة الأنف',
        interpretation: midPct === null ? 'حدد G, Sn, Me′' : Math.abs(midPct - 33.3) <= 3.5 ? 'متناسق' : 'تفاوت بالثلث الأوسط',
        requiresCalibration: false,
      },
      {
        key: 'FACIAL_LOWER_THIRD',
        labelAr: 'نسبة الثلث الوجهي السفلي (Sn-Me′)',
        labelEn: 'Lower Facial Third (%)',
        value: lowerPct,
        unit: '%',
        normRange: '33% ± 3%',
        formulaDesc: 'نسبة ارتفاع الثلث الفكي السفلي إلى الارتفاع الكلي',
        interpretation:
          lowerPct === null
            ? 'حدد Sn, Me′'
            : lowerPct > 37
            ? 'زيادة في الثلث السفلي (نمط وجه طويل)'
            : lowerPct < 29
            ? 'نقص في الثلث السفلي (عضة عميقة محتملة)'
            : 'تناسق وجهي مثالي',
        requiresCalibration: false,
      },
      {
        key: 'COMMISSURE_CANT',
        labelAr: 'زاوية ميلان مستوى الشفتين (Cant Angle)',
        labelEn: 'Interpupillary vs Commissure Cant',
        value: cantAngle,
        unit: 'deg',
        normRange: '0° – 2°',
        formulaDesc: 'الزاوية بين الخط المار بالحدقتين والخط بين زاويتي الفم',
        interpretation: cantAngle === null ? 'حدد PuR/PuL و ChR/ChL' : cantAngle > 2.5 ? 'ميلان ملحوظ بمستوى الشفة/الإطباق' : 'توازي أفقي سليم',
        requiresCalibration: false,
      },
      {
        key: 'MIDLINE_SHIFT_PHOTO',
        labelAr: 'انحراف الخط المتوسط السني عن الوجهي',
        labelEn: 'Dental to Facial Midline Shift',
        value: midlineShiftMm,
        unit: 'mm',
        normRange: '0 – 1 mm',
        formulaDesc: 'المسافة الأفقية بين الخط المتوسط السني ومنتصف الحدقتين',
        interpretation: midlineShiftMm === null ? 'يتطلب معايرة الصورة' : midlineShiftMm > 1.5 ? 'انحراف خط متوسط سني' : 'تطابق جيد',
        requiresCalibration: true,
      },
      {
        key: 'NOSE_MOUTH_RATIO',
        labelAr: 'نسبة عرض الفم إلى عرض الأنف',
        labelEn: 'Commissure to Alar Width Ratio',
        value: alarToCommissureRatio,
        unit: '%',
        normRange: '140% – 160%',
        formulaDesc: 'عرض زاويتي الفم ÷ عرض جناحي الأنف × 100',
        interpretation: alarToCommissureRatio === null ? 'حدد AlR/AlL و ChR/ChL' : 'نسبة تناسق عرض الابتسامة',
        requiresCalibration: false,
      },
    ];
  }

  if (mode === 'profile') {
    const G = px('G');
    const Pn = px('Pn');
    const Col = px('Col');
    const Sn = px('Sn');
    const Ls = px('Ls');
    const Li = px('Li');
    const BS = px('BS');
    const PogS = px('PogS');

    const nasolabial = Col && Sn && Ls ? angleThreePoints(Col, Sn, Ls) : null;
    const mentolabial = Li && BS && PogS ? angleThreePoints(Li, BS, PogS) : null;
    const facialConvexity = G && Sn && PogS ? Number((180 - angleThreePoints(G, Sn, PogS)).toFixed(1)) : null;
    const lsE =
      landmarks.Ls && landmarks.Pn && landmarks.PogS
        ? pointToLineDistanceMm(landmarks.Ls, landmarks.Pn, landmarks.PogS, imgW, imgH, pixelsPerMm)
        : null;
    const liE =
      landmarks.Li && landmarks.Pn && landmarks.PogS
        ? pointToLineDistanceMm(landmarks.Li, landmarks.Pn, landmarks.PogS, imgW, imgH, pixelsPerMm)
        : null;

    return [
      {
        key: 'PHOTO_CONVEXITY',
        labelAr: 'زاوية تحدب البروفايل الرخو (G-Sn-Pog′)',
        labelEn: 'Soft-Tissue Facial Convexity',
        value: facialConvexity,
        unit: 'deg',
        normRange: '12° ± 4°',
        formulaDesc: 'انحراف زاوية G-Sn-Pog′ عن الاستقامة (180° − ∠G-Sn-Pog′)',
        interpretation:
          facialConvexity === null
            ? 'حدد G, Sn, Pog′'
            : facialConvexity > 16
            ? 'بروفايل محدب (Class II tendency)'
            : facialConvexity < 6
            ? 'بروفايل مستقيم / مقعر (Class III tendency)'
            : 'بروفايل متناسق',
        requiresCalibration: false,
      },
      {
        key: 'PHOTO_NASOLABIAL',
        labelAr: 'الزاوية الأنفية الشفوية (Nasolabial)',
        labelEn: 'Nasolabial Angle',
        value: nasolabial,
        unit: 'deg',
        normRange: '95° – 110°',
        formulaDesc: 'الزاوية بين Col و Sn و Ls',
        interpretation:
          nasolabial === null
            ? 'حدد Col, Sn, Ls'
            : nasolabial < 90
            ? 'زاوية حادة (تقدم شفة علوية)'
            : nasolabial > 112
            ? 'زاوية منفرجة (تجنب خلع يراجع الشفة)'
            : 'ضمن الحدود الجمالية',
        requiresCalibration: false,
      },
      {
        key: 'PHOTO_MENTOLABIAL',
        labelAr: 'الزاوية الذقنية الشفوية (Mentolabial)',
        labelEn: 'Mentolabial Fold Angle',
        value: mentolabial,
        unit: 'deg',
        normRange: '120° – 135°',
        formulaDesc: 'الزاوية بين Li و B′ و Pog′',
        interpretation:
          mentolabial === null
            ? 'حدد Li, B′, Pog′'
            : mentolabial < 112
            ? 'ثنية ذقنية عميقة (عضة عميقة)'
            : 'انسياب ذقني متزن',
        requiresCalibration: false,
      },
      {
        key: 'PHOTO_LS_E',
        labelAr: 'بروز الشفة العليا لخط Ricketts E',
        labelEn: 'Upper Lip to E-Line (Photo)',
        value: lsE,
        unit: 'mm',
        normRange: '-4 mm ± 2',
        formulaDesc: 'المسافة من Ls لخط Pn-Pog′',
        interpretation: lsE === null ? 'يتطلب معايرة الصورة' : lsE > -1 ? 'بروز شفة عليا' : 'متوازن',
        requiresCalibration: true,
      },
      {
        key: 'PHOTO_LI_E',
        labelAr: 'بروز الشفة السفلى لخط Ricketts E',
        labelEn: 'Lower Lip to E-Line (Photo)',
        value: liE,
        unit: 'mm',
        normRange: '-2 mm ± 2',
        formulaDesc: 'المسافة من Li لخط Pn-Pog′',
        interpretation: liE === null ? 'يتطلب معايرة الصورة' : liE > 1 ? 'بروز شفة سفلى' : 'متوازن',
        requiresCalibration: true,
      },
    ];
  }

  if (mode === 'smile') {
    const ChR = px('ChR');
    const ChL = px('ChL');
    const DentR = px('DentR');
    const DentL = px('DentL');
    const LipUpper = px('LipUpper');
    const Ging11 = px('Ging11');
    const U1Edge = px('U1Edge');
    const CanineL = px('CanineL');
    const LipLower = px('LipLower');
    const FaceMid = px('FaceMid');
    const DentMid = px('DentMid');

    const commW = ChR && ChL ? Math.hypot(ChR.x - ChL.x, ChR.y - ChL.y) : null;
    const dentW = DentR && DentL ? Math.hypot(DentR.x - DentL.x, DentR.y - DentL.y) : null;
    const buccalCorridorPct =
      commW && dentW && commW > 0 ? Number((((commW - dentW) / commW) * 100).toFixed(1)) : null;

    const crownH = Ging11 && U1Edge ? Math.abs(U1Edge.y - Ging11.y) : null;
    const incisorDisplayPct =
      LipUpper && U1Edge && crownH && crownH > 0
        ? Number(Math.min(130, Math.max(0, ((U1Edge.y - LipUpper.y) / crownH) * 100)).toFixed(0))
        : null;

    const gingivalDisplayMm =
      LipUpper && Ging11 && pixelsPerMm && pixelsPerMm > 0
        ? Number(((Ging11.y - LipUpper.y) / pixelsPerMm).toFixed(1))
        : null;

    const smileArcDiffDeg =
      U1Edge && CanineL && LipLower && ChL
        ? angleBetweenLines(U1Edge, CanineL, LipLower, ChL)
        : null;

    const smileMidShiftMm =
      FaceMid && DentMid && pixelsPerMm && pixelsPerMm > 0
        ? Number((Math.abs(DentMid.x - FaceMid.x) / pixelsPerMm).toFixed(1))
        : null;

    return [
      {
        key: 'BUCCAL_CORRIDOR',
        labelAr: 'نسبة الممر الشدقي (Buccal Corridor)',
        labelEn: 'Buccal Corridor Ratio',
        value: buccalCorridorPct,
        unit: '%',
        normRange: '10% – 16%',
        formulaDesc: '(عرض زاويتي الفم − عرض الأسنان الظاهرة) ÷ عرض زاويتي الفم × 100',
        interpretation:
          buccalCorridorPct === null
            ? 'حدد ChR/ChL و DentR/DentL'
            : buccalCorridorPct > 20
            ? 'ممر شدقي عريض (قوس علوي ضيق يحتاج توسيع)'
            : buccalCorridorPct < 6
            ? 'ابتسامة عريضة جداً (ممر شدقي ضيق)'
            : 'ممر شدقي مثالي',
        requiresCalibration: false,
      },
      {
        key: 'INCISOR_DISPLAY_PCT',
        labelAr: 'نسبة ظهور القاطع العلوي أثناء الابتسامة',
        labelEn: 'Maxillary Incisor Display (%)',
        value: incisorDisplayPct,
        unit: '%',
        normRange: '85% – 105%',
        formulaDesc: 'الجزء الظاهر من تاج #11 أسفل الشفة العليا مقارنة بارتفاع التاج',
        interpretation:
          incisorDisplayPct === null
            ? 'حدد LipUpper, Ging11, U1Edge'
            : incisorDisplayPct < 75
            ? 'ظهور قاطعي منخفض (ابتسامة منخفضة)'
            : 'ظهور قاطعي كامل وحيوي',
        requiresCalibration: false,
      },
      {
        key: 'GINGIVAL_DISPLAY_MM',
        labelAr: 'مقدار ظهور اللثة (Gingival Display)',
        labelEn: 'Gingival Display at Smile',
        value: gingivalDisplayMm,
        unit: 'mm',
        normRange: '0 – 2.0 mm',
        formulaDesc: 'المسافة العمودية بين الشفة العليا والسمت اللثوي #11',
        interpretation:
          gingivalDisplayMm === null
            ? 'يتطلب معايرة الصورة'
            : gingivalDisplayMm > 3
            ? 'ابتسامة لثوية (Gummy Smile)'
            : gingivalDisplayMm < 0
            ? 'تغطية جزئية للتيجان (0 مم لثة)'
            : 'ظهور لثوي مثالي',
        requiresCalibration: true,
      },
      {
        key: 'SMILE_ARC_PARALLEL',
        labelAr: 'توازي قوس الابتسامة مع الشفة السفلى',
        labelEn: 'Smile Arc Divergence',
        value: smileArcDiffDeg,
        unit: 'deg',
        normRange: '0° – 6°',
        formulaDesc: 'الفرق الزاوي بين منحنى القواطع-الأنياب وانحناء الشفة السفلى',
        interpretation:
          smileArcDiffDeg === null
            ? 'حدد U1Edge, CanineL, LipLower, ChL'
            : smileArcDiffDeg <= 7
            ? 'قوس ابتسامة متوافق ومحدب (Consonant)'
            : 'قوس ابتسامة مسطح نسبياً',
        requiresCalibration: false,
      },
      {
        key: 'SMILE_MIDLINE_SHIFT',
        labelAr: 'انحراف الخط المتوسط بالابتسامة',
        labelEn: 'Smile Dental-to-Philtrum Shift',
        value: smileMidShiftMm,
        unit: 'mm',
        normRange: '0 – 1.5 mm',
        formulaDesc: 'الإزاحة الأفقية بين النثرة الوجهية ومنتصف 11-21',
        interpretation: smileMidShiftMm === null ? 'يتطلب معايرة' : smileMidShiftMm > 2 ? 'انحراف ملحوظ' : 'تطابق جمالي جيد',
        requiresCalibration: true,
      },
    ];
  }

  if (mode === 'intraoral_frontal') {
    const UMid = px('UMid');
    const LMid = px('LMid');
    const UCanR = px('UCanR');
    const UCanL = px('UCanL');
    const Zen11 = px('Zen11');
    const Zen21 = px('Zen21');
    const U1Edge = px('U1Edge');
    const L1Edge = px('L1Edge');
    const Ging41 = px('Ging41');
    const W11R = px('W11R');
    const W11L = px('W11L');
    const W12R = px('W12R');
    const W12L = px('W12L');

    const midDevMm =
      UMid && LMid && pixelsPerMm && pixelsPerMm > 0
        ? Number((Math.abs(UMid.x - LMid.x) / pixelsPerMm).toFixed(1))
        : null;
    const w11Px = W11R && W11L ? Math.hypot(W11R.x - W11L.x, W11R.y - W11L.y) : null;
    const w12Px = W12R && W12L ? Math.hypot(W12R.x - W12L.x, W12R.y - W12L.y) : null;
    const midDevPct =
      UMid && LMid && w11Px && w11Px > 0
        ? Number(((Math.abs(UMid.x - LMid.x) / w11Px) * 100).toFixed(0))
        : null;

    const occlusalCant =
      UCanR && UCanL
        ? Number(((Math.atan2(Math.abs(UCanL.y - UCanR.y), Math.max(1, Math.abs(UCanL.x - UCanR.x))) * 180) / Math.PI).toFixed(1))
        : null;

    const zenithCant =
      Zen11 && Zen21
        ? Number(((Math.atan2(Math.abs(Zen21.y - Zen11.y), Math.max(1, Math.abs(Zen21.x - Zen11.x))) * 180) / Math.PI).toFixed(1))
        : null;

    const lowerCrownH = L1Edge && Ging41 ? Math.abs(Ging41.y - L1Edge.y) : null;
    const overbitePct =
      U1Edge && L1Edge && lowerCrownH && lowerCrownH > 0
        ? Number(Math.max(-50, Math.min(120, ((U1Edge.y - L1Edge.y) / lowerCrownH) * 100)).toFixed(0))
        : null;
    const overbiteMm =
      U1Edge && L1Edge && pixelsPerMm && pixelsPerMm > 0
        ? Number(((U1Edge.y - L1Edge.y) / pixelsPerMm).toFixed(1))
        : null;

    const goldenRatioPct =
      w11Px && w12Px && w11Px > 0 ? Number(((w12Px / w11Px) * 100).toFixed(1)) : null;

    return [
      {
        key: 'INTRA_MIDLINE_DEV_MM',
        labelAr: 'تطابق الخط المتوسط السني (علوي/سفلي)',
        labelEn: 'Upper-to-Lower Midline Deviation (mm)',
        value: midDevMm,
        unit: 'mm',
        normRange: '0 – 1.0 mm',
        formulaDesc: 'الإزاحة الأفقية بين الخط المتوسط العلوي 11-21 والسفلي 41-31',
        interpretation:
          midDevMm === null
            ? 'يتطلب معايرة الصورة وتحديد UMid/LMid'
            : midDevMm > 1.5
            ? 'انحراف خط متوسط بين الفكين'
            : 'تطابق خط متوسط سليم',
        requiresCalibration: true,
      },
      {
        key: 'INTRA_MIDLINE_DEV_PCT',
        labelAr: 'نسبة انحراف الخط المتوسط لعرض #11',
        labelEn: 'Midline Deviation (% of #11 Width)',
        value: midDevPct,
        unit: '%',
        normRange: '0% – 15%',
        formulaDesc: 'حساب نسبي لانحراف الخط المتوسط دون حاجة لمعايرة',
        interpretation:
          midDevPct === null
            ? 'حدد UMid/LMid و W11R/W11L'
            : midDevPct > 18
            ? 'انحراف خط متوسط واضح (>1.5 مم تقديرياً)'
            : 'متوافق سريرياً',
        requiresCalibration: false,
      },
      {
        key: 'INTRA_OCCLUSAL_CANT',
        labelAr: 'ميلان المستوى الإطباقي الأمامي (Occlusal Cant)',
        labelEn: 'Anterior Occlusal Plane Cant',
        value: occlusalCant,
        unit: 'deg',
        normRange: '0° – 2.0°',
        formulaDesc: 'الزاوية بين الخط الواصل لذروتي النابين #13-#23 والأفق',
        interpretation:
          occlusalCant === null
            ? 'حدد UCanR و UCanL'
            : occlusalCant > 2.5
            ? 'ميلان بالمستوى الإطباقي الأمامي'
            : 'استواء إطباقي متوازن',
        requiresCalibration: false,
      },
      {
        key: 'INTRA_OVERBITE_PCT',
        labelAr: 'نسبة التغطية العمودية (Overbite %)',
        labelEn: 'Overbite Coverage (%)',
        value: overbitePct,
        unit: '%',
        normRange: '15% – 35%',
        formulaDesc: 'نسبة تغطية الحافة القاطعة العلوية #11 لتاج الثنية السفلية #41',
        interpretation:
          overbitePct === null
            ? 'حدد U1Edge, L1Edge, Ging41'
            : overbitePct > 45
            ? 'عضة عميقة (Deep Bite)'
            : overbitePct < 5
            ? 'عضة مفتوحة / حد لحد (Open / Edge-to-Edge)'
            : 'تغطية عمودية طبيعية',
        requiresCalibration: false,
      },
      {
        key: 'INTRA_OVERBITE_MM',
        labelAr: 'التغطية العمودية بالملم (Overbite mm)',
        labelEn: 'Overbite (mm)',
        value: overbiteMm,
        unit: 'mm',
        normRange: '1.5 – 3.5 mm',
        formulaDesc: 'المسافة العمودية بين الحافة القاطعة #11 و #41',
        interpretation:
          overbiteMm === null
            ? 'يتطلب معايرة الصورة'
            : overbiteMm > 4.0
            ? 'عضة عميقة زائدة'
            : overbiteMm < 0.5
            ? 'نقص التغطية / عضة مفتوحة'
            : 'ضمن المعدل الطبيعي',
        requiresCalibration: true,
      },
      {
        key: 'INTRA_GOLDEN_RATIO',
        labelAr: 'نسبة عرض الرباعية إلى الثنية (#12 / #11)',
        labelEn: 'Lateral-to-Central Incisor Width Ratio',
        value: goldenRatioPct,
        unit: '%',
        normRange: '62% – 74%',
        formulaDesc: 'عرض #12 الظاهري ÷ عرض #11 × 100 (التناسب الجمالي الذهبي)',
        interpretation:
          goldenRatioPct === null
            ? 'حدد W11R/L و W12R/L'
            : goldenRatioPct < 58
            ? 'رباعية ضيقة / وتدية (Peg Lateral محتمل)'
            : goldenRatioPct > 80
            ? 'رباعية عريضة نسبياً'
            : 'تناسب جمالي متزن',
        requiresCalibration: false,
      },
      {
        key: 'INTRA_ZENITH_CANT',
        labelAr: 'تماثل السمت اللثوي (#11 مقابل #21)',
        labelEn: 'Gingival Zenith Level Symmetry',
        value: zenithCant,
        unit: 'deg',
        normRange: '0° – 2.0°',
        formulaDesc: 'تساوي مستوى الحافة اللثوية للثنيتين العلويتين',
        interpretation:
          zenithCant === null ? 'حدد Zen11 و Zen21' : zenithCant > 2.5 ? 'عدم تماثل بمستوى اللثة الأمامية' : 'تماثل لثوي جيد',
        requiresCalibration: false,
      },
    ];
  }

  if (mode === 'intraoral_right' || mode === 'intraoral_left') {
    const U6MB = px('U6MB');
    const L6Groove = px('L6Groove');
    const U3Tip = px('U3Tip');
    const L34Embr = px('L34Embr');
    const U1Axis = px('U1Axis');
    const U1Lab = px('U1Lab');
    const L1Lab = px('L1Lab');

    const refRear = U6MB;
    const refFront = U3Tip || U1Lab;
    let dirX = 0;
    let dirY = 0;
    let hasDir = false;
    if (refRear && refFront) {
      const dx = refFront.x - refRear.x;
      const dy = refFront.y - refRear.y;
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        dirX = dx / len;
        dirY = dy / len;
        hasDir = true;
      }
    }

    const molarOffsetMm =
      hasDir && U6MB && L6Groove && pixelsPerMm && pixelsPerMm > 0
        ? Number((((U6MB.x - L6Groove.x) * dirX + (U6MB.y - L6Groove.y) * dirY) / pixelsPerMm).toFixed(1))
        : null;

    const canineOffsetMm =
      hasDir && U3Tip && L34Embr && pixelsPerMm && pixelsPerMm > 0
        ? Number((((U3Tip.x - L34Embr.x) * dirX + (U3Tip.y - L34Embr.y) * dirY) / pixelsPerMm).toFixed(1))
        : null;

    const buccalOverjetMm =
      hasDir && U1Lab && L1Lab && pixelsPerMm && pixelsPerMm > 0
        ? Number((((U1Lab.x - L1Lab.x) * dirX + (U1Lab.y - L1Lab.y) * dirY) / pixelsPerMm).toFixed(1))
        : null;

    const u1OcclusalAngle =
      U1Axis && U1Lab && refRear && refFront
        ? angleBetweenLines(U1Lab, U1Axis, refFront, refRear)
        : null;

    const sideLabel = mode === 'intraoral_right' ? 'يمين' : 'يسار';

    return [
      {
        key: 'INTRA_MOLAR_SAGITTAL_MM',
        labelAr: `انحراف علاقة الأرحاء (${sideLabel})`,
        labelEn: `Sagittal Molar Relationship (${mode === 'intraoral_right' ? 'Right' : 'Left'})`,
        value: molarOffsetMm,
        unit: 'mm',
        normRange: '0 ± 1.5 mm (Class I)',
        formulaDesc: 'الإزاحة السهمية بين حدبة U6MB وميزاب L6 على محور الإطباق',
        interpretation:
          molarOffsetMm === null
            ? 'يتطلب معايرة وتحديد U6MB/L6Groove'
            : molarOffsetMm > 1.5
            ? 'ميل لصنف ثانٍ (Class II Molar)'
            : molarOffsetMm < -1.5
            ? 'ميل لصنف ثالث (Class III Molar)'
            : 'علاقة أرحاء صنف أول (Class I)',
        requiresCalibration: true,
      },
      {
        key: 'INTRA_CANINE_SAGITTAL_MM',
        labelAr: `انحراف علاقة الأنياب (${sideLabel})`,
        labelEn: `Sagittal Canine Relationship (${mode === 'intraoral_right' ? 'Right' : 'Left'})`,
        value: canineOffsetMm,
        unit: 'mm',
        normRange: '0 ± 1.0 mm (Class I)',
        formulaDesc: 'الإزاحة السهمية بين ذروة الناب العلوي والفراغ بين 3-4 السفلي',
        interpretation:
          canineOffsetMm === null
            ? 'يتطلب معايرة وتحديد U3Tip/L34Embr'
            : canineOffsetMm > 1.0
            ? 'علاقة أنياب صنف ثانٍ (Class II)'
            : canineOffsetMm < -1.0
            ? 'علاقة أنياب صنف ثالث (Class III)'
            : 'علاقة أنياب صنف أول (Class I)',
        requiresCalibration: true,
      },
      {
        key: 'INTRA_BUCCAL_OJ_MM',
        labelAr: 'البروز الأفقي (Overjet بالصورة الجانبية)',
        labelEn: 'Lateral Photo Overjet (mm)',
        value: buccalOverjetMm,
        unit: 'mm',
        normRange: '1.5 – 3.5 mm',
        formulaDesc: 'المسافة السهمية بين السطح الدهليزي للثنية العلوية والسفلية',
        interpretation:
          buccalOverjetMm === null
            ? 'يتطلب معايرة وتحديد U1Lab/L1Lab'
            : buccalOverjetMm > 4.0
            ? 'زيادة البروز الأفقي (Increased Overjet)'
            : buccalOverjetMm < 0.5
            ? 'عضة معكوسة أمامية / حد لحد (Reverse/Edge Overjet)'
            : 'بروز أفقي طبيعي',
        requiresCalibration: true,
      },
      {
        key: 'INTRA_U1_INCLINATION',
        labelAr: 'ميلان محور القاطع العلوي لمستوى الإطباق',
        labelEn: 'Upper Incisor Inclination to Occlusal Plane',
        value: u1OcclusalAngle,
        unit: 'deg',
        normRange: '56° – 66°',
        formulaDesc: 'الزاوية بين محور الثنية العلوية الظاهري ومستوى الإطباق',
        interpretation:
          u1OcclusalAngle === null
            ? 'حدد U1Axis, U1Lab, U6MB, U3Tip'
            : u1OcclusalAngle < 52
            ? 'ميلان أمامي زائد للقواطع (Proclined U1)'
            : u1OcclusalAngle > 70
            ? 'انكفاء / استقامة القواطع (Retroclined U1)'
            : 'ميلان إطباقي متوازن',
        requiresCalibration: false,
      },
    ];
  }

  // intraoral_upper or intraoral_lower (Occlusal Arch Analysis)
  const IncMid = px('IncMid');
  const PalMid = px('PalMid');
  const IncEdge = px('IncEdge');
  const C3R = px('C3R');
  const C3L = px('C3L');
  const P4R = px('P4R');
  const P4L = px('P4L');
  const M6R = px('M6R');
  const M6L = px('M6L');

  const isUpper = mode === 'intraoral_upper';
  const icwMm =
    landmarks.C3R && landmarks.C3L ? distanceMm(landmarks.C3R, landmarks.C3L, imgW, imgH, pixelsPerMm) : null;
  const ipwMm =
    landmarks.P4R && landmarks.P4L ? distanceMm(landmarks.P4R, landmarks.P4L, imgW, imgH, pixelsPerMm) : null;
  const imwMm =
    landmarks.M6R && landmarks.M6L ? distanceMm(landmarks.M6R, landmarks.M6L, imgW, imgH, pixelsPerMm) : null;

  const archDepthMm =
    landmarks.IncEdge && landmarks.M6R && landmarks.M6L && pixelsPerMm && pixelsPerMm > 0
      ? (() => {
          const d = pointToLineDistanceMm(landmarks.IncEdge, landmarks.M6R, landmarks.M6L, imgW, imgH, pixelsPerMm);
          return d !== null ? Number(Math.abs(d).toFixed(1)) : null;
        })()
      : null;

  const icwPx = C3R && C3L ? Math.hypot(C3R.x - C3L.x, C3R.y - C3L.y) : null;
  const imwPx = M6R && M6L ? Math.hypot(M6R.x - M6L.x, M6R.y - M6L.y) : null;
  const archRatioPct =
    icwPx && imwPx && imwPx > 0 ? Number(((icwPx / imwPx) * 100).toFixed(1)) : null;

  const transverseAsymPct = (() => {
    if (!IncMid || !PalMid || !M6R || !M6L) return null;
    const dx = PalMid.x - IncMid.x;
    const dy = PalMid.y - IncMid.y;
    const len = Math.hypot(dx, dy);
    if (len === 0) return null;
    const dR = Math.abs(((M6R.x - IncMid.x) * dy - (M6R.y - IncMid.y) * dx) / len);
    const dL = Math.abs(((M6L.x - IncMid.x) * dy - (M6L.y - IncMid.y) * dx) / len);
    const avg = (dR + dL) / 2;
    if (avg <= 0) return null;
    return Number(((Math.abs(dR - dL) / avg) * 100).toFixed(1));
  })();

  return [
    {
      key: 'OCC_INTERCANINE_W',
      labelAr: isUpper ? 'العرض بين الأنياب العلوية (13-23)' : 'العرض بين الأنياب السفلية (43-33)',
      labelEn: isUpper ? 'Upper Intercanine Width (3-3)' : 'Lower Intercanine Width (3-3)',
      value: icwMm,
      unit: 'mm',
      normRange: isUpper ? '32 – 37 mm' : '24 – 28 mm',
      formulaDesc: 'المسافة المباشرة بين ذروتي النابين يمين ويسار',
      interpretation:
        icwMm === null
          ? 'يتطلب معايرة وتحديد C3R/C3L'
          : icwMm < (isUpper ? 31 : 23)
          ? 'ضيق في المسافة بين الأنياب'
          : 'عرض أنياب مناسب',
      requiresCalibration: true,
    },
    {
      key: 'OCC_INTERPREMOLAR_W',
      labelAr: isUpper ? 'العرض بين الضواحك العلوية (14-24)' : 'العرض بين الضواحك السفلية (44-34)',
      labelEn: isUpper ? 'Upper Interpremolar Width (4-4)' : 'Lower Interpremolar Width (4-4)',
      value: ipwMm,
      unit: 'mm',
      normRange: isUpper ? '36 – 43 mm' : '29 – 35 mm',
      formulaDesc: 'المسافة العرضية على مستوى الضواحك الأولى',
      interpretation:
        ipwMm === null
          ? 'يتطلب معايرة وتحديد P4R/P4L'
          : ipwMm < (isUpper ? 35 : 28)
          ? 'تضيق عرضي عند الضواحك'
          : 'عرض ضواحك متوازن',
      requiresCalibration: true,
    },
    {
      key: 'OCC_INTERMOLAR_W',
      labelAr: isUpper ? 'العرض بين الأضراس الأولى (16-26)' : 'العرض بين الأضراس الأولى (46-36)',
      labelEn: isUpper ? 'Upper Intermolar Width (6-6)' : 'Lower Intermolar Width (6-6)',
      value: imwMm,
      unit: 'mm',
      normRange: isUpper ? '44 – 52 mm' : '38 – 46 mm',
      formulaDesc: 'المسافة العرضية بين الأرحاء الأولى يمين ويسار',
      interpretation:
        imwMm === null
          ? 'يتطلب معايرة وتحديد M6R/M6L'
          : imwMm < (isUpper ? 43 : 37)
          ? 'تضيق خلفي في القوس (يستدعي تقييم التوسيع)'
          : 'عرض خلفي طبيعي',
      requiresCalibration: true,
    },
    {
      key: 'OCC_ARCH_DEPTH',
      labelAr: 'طول / عمق القوس السني الأمامي',
      labelEn: 'Anterior Arch Depth (Incisal to 6-6)',
      value: archDepthMm,
      unit: 'mm',
      normRange: '26 – 34 mm',
      formulaDesc: 'البعد العمودي من ذروة القواطع إلى خط الأرحاء 6-6',
      interpretation: archDepthMm === null ? 'يتطلب معايرة وتحديد IncEdge و M6' : 'عمق القوس الإطباقي',
      requiresCalibration: true,
    },
    {
      key: 'OCC_ARCH_RATIO',
      labelAr: 'مؤشر شكل القوس (نسبة 3-3 / 6-6)',
      labelEn: 'Arch Form Ratio (Intercanine / Intermolar)',
      value: archRatioPct,
      unit: '%',
      normRange: '65% – 78%',
      formulaDesc: 'نسبة العرض بين الأنياب إلى العرض بين الأرحاء (بدون معايرة)',
      interpretation:
        archRatioPct === null
          ? 'حدد C3R/L و M6R/L'
          : archRatioPct < 62
          ? 'قوس مستدق الشكل (Tapered / V-Shaped Arch)'
          : archRatioPct > 81
          ? 'قوس عريض / مربع أمامياً (Square Arch)'
          : 'قوس بيضاوي متناسق (Ovoid Arch)',
      requiresCalibration: false,
    },
    {
      key: 'OCC_TRANSVERSE_SYMMETRY',
      labelAr: 'تفاوت التناظر العرضي يمين/يسار',
      labelEn: 'Transverse Arch Asymmetry (%)',
      value: transverseAsymPct,
      unit: '%',
      normRange: '0% – 6%',
      formulaDesc: 'الفرق النسبي لبعد الأرحاء يمين ويسار عن الخط الناصف',
      interpretation:
        transverseAsymPct === null
          ? 'حدد IncMid, PalMid, M6R, M6L'
          : transverseAsymPct > 8
          ? 'عدم تناظر عرضي ملحوظ في القوس'
          : 'تناظر عرضي سليم',
      requiresCalibration: false,
    },
  ];
}
