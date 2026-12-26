import PptxGenJS from '../ooxmlPptxWriter';
import { clinicDateString } from "../../schedule";
import { CLINIC_ZONE_FALLBACK } from "../../clinicZone";
import {
  ClinicSettings,
  ExamField,
  Language,
  MeasurementAnalysis,
  MechanotherapySpec,
  MediaRecord,
  PatientCase,
  ProblemCategory,
  ProblemItem,
  ToothStatus,
  TriStateField,
} from "../types";
import { STAGE_LABELS } from "../translations";
import { PhotoModeId } from "../orthoMath";
import { syncAutoProblems } from "../problemExtractor";
import { scrubCaseForAnonymizedExport } from "../anonymizeExport";
import {
  DocumentFinalitySummary,
  evaluateDocumentFinality,
  filterCaseToOfficiallyApprovedOnly,
} from "../approvalGovernance";
import {
  FrontalOverlayVariant,
  renderMediaForSlide,
  renderPhotoAnalysisImage,
} from '../canvasTracingRenderer';

export const clinicTodayYmd = () => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

export interface PresentationSlideConfig {
  id: string;
  labelAr: string;
  labelEn: string;
  enabled: boolean;
}

export const DEFAULT_SLIDES: PresentationSlideConfig[] = [
  { id: 'cover', labelAr: '1. الغلاف وبيانات الحالة والطبيب', labelEn: '1. Title & Conference Cover Slide', enabled: true },
  { id: 'interview', labelAr: '2. المقابلة السريرية والاستبيان (Interview)', labelEn: '2. I. Interview & Patient Questionnaire', enabled: true },
  { id: 'montage', labelAr: '3. مجمع الصور التشخيصية الأولية (T0 Montage)', labelEn: '3. Initial Diagnostic Records Montage (T0)', enabled: true },
  {
    id: 'extraoral_profile_smile',
    labelAr: '4. خارج الفم: النظرة العامة + تحليل البروفايل والابتسامة بالرسم',
    labelEn: '4. II. Extraoral: Overview, Traced Profile & Smile Analysis',
    enabled: true,
  },
  {
    id: 'extraoral_proportions',
    labelAr: '5. خارج الفم: الأخماس العرضية والأثلاث العمودية بالرسم',
    labelEn: '5. II. Extraoral: Traced Rule of Fifths & Facial Thirds',
    enabled: true,
  },
  {
    id: 'intraoral_exam',
    labelAr: '6. داخل الفم: الصور المرسومة وتحليل الأقواس والإطباق',
    labelEn: '6. II. Intraoral: Traced Occlusal & Buccal Photo Analyses',
    enabled: true,
  },
  {
    id: 'opg',
    labelAr: '7. أشعة البانوراما (OPG) ومخطط بالمر / FDI السني',
    labelEn: '7. Panoramic X-Ray (OPG) & Palmer / FDI Dental Chart',
    enabled: true,
  },
  {
    id: 'ceph_xray',
    labelAr: '8. أشعة السيفالومتري + السيفالو المرسومة (Traced Ceph)',
    labelEn: '8. Lateral Cephalogram & Traced Cephalometric Overlay',
    enabled: true,
  },
  {
    id: 'ceph_analysis',
    labelAr: '9. جدول تحاليل السيفالومتري الشامل (مصنّف علمياً)',
    labelEn: '9. Cephalometric Analysis Table (Grouped by Area of Study)',
    enabled: true,
  },
  {
    id: 'cast_bolton',
    labelAr: '10. قياسات الأسنان والنماذج (بولتون + الدائمة + المختلطة + 3D)',
    labelEn: '10. Dental & Cast Analyses (Bolton, Permanent, Mixed & 3D)',
    enabled: true,
  },
  {
    id: 'diagnosis',
    labelAr: '11. التشخيص السريري وقائمة المشكلات الكاملة',
    labelEn: '11. Formal Diagnosis & Complete Problem List',
    enabled: true,
  },
  {
    id: 'objectives',
    labelAr: '12. الأهداف العلاجية المرقّمة (Treatment Objectives)',
    labelEn: '12. Numbered Treatment Objectives',
    enabled: true,
  },
  {
    id: 'plan_matrix',
    labelAr: '13. الخطة العلاجية والاستراتيجيات لكل مشكلة موجودة',
    labelEn: '13. Complete Treatment Plan Matrix (Every Problem Mapped)',
    enabled: true,
  },
  {
    id: 'mechanotherapy',
    labelAr: '14. البيوميكانيك وبروتوكول العلاج التفصيلي (3 مراحل)',
    labelEn: '14. Detailed Biomechanics & Mechanotherapy (3 Stages)',
    enabled: true,
  },
  {
    id: 'adjustments',
    labelAr: '15. صور الجلسات المتسلسلة والإجراءات والإنهاء (Debonding)',
    labelEn: '15. Sequential Session Photos, Procedures & Debonding',
    enabled: true,
  },
  {
    id: 'retention_closing',
    labelAr: '16. بروتوكول التثبيت والمتابعة وشريحة الختام',
    labelEn: '16. Retention Protocol, Follow-Up & Closing Slide',
    enabled: true,
  },
];

// Theme Palette (Academic Orthodontic Conference Identity)
export const C = {
  navy: '0B1F3A',
  navyDark: '071529',
  slate900: '0F172A',
  slate800: '1E293B',
  slate600: '475569',
  slate400: '94A3B8',
  slate200: 'E2E8F0',
  slate100: 'F1F5F9',
  bgLight: 'F8FAFC',
  white: 'FFFFFF',
  teal: '0F766E',
  tealLight: 'CCFBF1',
  tealBg: 'F0FDFA',
  orange: 'F5922E',
  orangeBg: 'FFF7ED',
  rose: 'BE123C',
  roseBg: 'FFF1F2',
  amber: 'B45309',
  amberBg: 'FFFBEB',
  emerald: '047857',
  emeraldBg: 'ECFDF5',
};

export const FONT = 'Arial';

export function calcAgeText(dob: string, isAr: boolean): string {
  if (!dob) return '—';
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return '—';
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--;
  return isAr ? `${age} سنة` : `${age} yrs`;
}

export function formatTriState(f: TriStateField | undefined, isAr: boolean): string {
  if (!f) return '—';
  if (f.value?.trim()) return f.value.trim();
  if (f.status === 'none') return isAr ? 'لا يوجد / سليم' : 'None / Negative';
  if (f.status === 'unknown') return isAr ? 'غير معروف' : 'Unknown';
  return isAr ? 'غير مسجل' : 'Not recorded';
}

export function formatExamField(f: ExamField | undefined, isAr: boolean): string {
  if (!f) return '—';
  if (f.value?.trim()) return f.value.trim();
  if (f.status === 'normal') return isAr ? 'طبيعي' : 'Normal / Within normal limits';
  if (f.status === 'not_applicable') return isAr ? 'لا ينطبق' : 'N/A';
  return isAr ? 'غير مفحوص' : 'Not examined';
}

export function parseNormRange(normStr: string): { min: number; max: number } | null {
  if (!normStr) return null;
  const pmMatch = normStr.match(/(-?\d+(?:\.\d+)?)\s*(?:°|deg|mm|%)?\s*±\s*(\d+(?:\.\d+)?)/i);
  if (pmMatch) {
    const mid = parseFloat(pmMatch[1]);
    const tol = parseFloat(pmMatch[2]);
    return { min: mid - tol, max: mid + tol };
  }
  const rangeMatch = normStr.match(/(-?\d+(?:\.\d+)?)\s*(?:°|deg|mm|%)?\s*[–\-~]\s*(-?\d+(?:\.\d+)?)/i);
  if (rangeMatch) {
    const a = parseFloat(rangeMatch[1]);
    const b = parseFloat(rangeMatch[2]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  return null;
}

export function isMetricOutOfNorm(val: number | null, normStr: string): 'high' | 'low' | 'normal' | 'unknown' {
  if (val === null || Number.isNaN(val)) return 'unknown';
  const r = parseNormRange(normStr);
  if (!r) return 'unknown';
  if (val > r.max) return 'high';
  if (val < r.min) return 'low';
  return 'normal';
}

export function ordinalEn(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

export const CEPH_DOMAIN_GROUPS: Array<{
  id: string;
  labelAr: string;
  labelEn: string;
  keys: string[];
}> = [
  { id: 'cranial', labelAr: 'قاعدة الجمجمة', labelEn: 'Cranial Base', keys: ['SADDLE_ANGLE'] },
  { id: 'maxilla', labelAr: 'الفك العلوي لقاعدة الجمجمة', labelEn: 'Maxillary to Cranial Base', keys: ['SNA', 'CO_A'] },
  {
    id: 'mandible',
    labelAr: 'الفك السفلي لقاعدة الجمجمة',
    labelEn: 'Mandible to Cranial Base',
    keys: ['SNB', 'CO_GN', 'ARTICULAR_ANGLE', 'GONIAL_ANGLE'],
  },
  { id: 'max_mand', labelAr: 'العلاقة بين الفكين', labelEn: 'Maxillo-Mandibular Rel.', keys: ['ANB', 'WITS_MM'] },
  {
    id: 'vertical',
    labelAr: 'الارتفاع العمودي ونمط النمو',
    labelEn: 'Vertical Height & Growth',
    keys: ['FMA', 'SN_GOGN', 'LAFH', 'JARABAK_SUM', 'FACIAL_AXIS'],
  },
  {
    id: 'dental',
    labelAr: 'موضع القواطع العلوية والسفلية',
    labelEn: 'Max. & Mand. Incisors',
    keys: ['U1_SN', 'U1_NA_DEG', 'U1_NA_MM', 'IMPA', 'FMIA', 'L1_NB_DEG', 'L1_NB_MM', 'INTERINCISAL'],
  },
  { id: 'soft', labelAr: 'الأنسجة الرخوة والبروفايل', labelEn: 'Soft Tissue Profile', keys: ['NASOLABIAL', 'LS_ELINE', 'LI_ELINE'] },
];

export const CATEGORY_LABELS: Record<ProblemCategory, { ar: string; en: string; color: string; bg: string }> = {
  skeletal: { ar: 'هيكلي', en: 'Skeletal', color: C.rose, bg: C.roseBg },
  dental: { ar: 'سني', en: 'Dental', color: C.teal, bg: C.tealBg },
  soft_tissue: { ar: 'أنسجة رخوة', en: 'Soft Tissue', color: C.amber, bg: C.amberBg },
  functional: { ar: 'وظيفي / TMJ', en: 'Functional', color: '4338CA', bg: 'EEF2FF' },
  other: { ar: 'أخرى', en: 'Other', color: C.slate600, bg: C.slate100 },
};

export const TOOTH_STATUS_STYLE: Record<ToothStatus, { labelAr: string; labelEn: string; fill: string; text: string }> = {
  present: { labelAr: 'سليم / موجود', labelEn: 'Present', fill: C.white, text: C.slate900 },
  missing: { labelAr: 'مفقود / مخلوع', labelEn: 'Missing / Extracted', fill: 'FECDD3', text: '9F1239' },
  unerupted: { labelAr: 'غير بازغ', labelEn: 'Unerupted', fill: C.slate100, text: C.slate600 },
  impacted: { labelAr: 'منطمر', labelEn: 'Impacted', fill: 'FDE68A', text: '92400E' },
  restored: { labelAr: 'مرمم', labelEn: 'Restored', fill: 'E0F2FE', text: '0369A1' },
  caries: { labelAr: 'نخر / تسوس', labelEn: 'Caries', fill: 'FFE4E6', text: C.rose },
  extract_planned: { labelAr: 'مخطط للخلع', labelEn: 'Planned Ext.', fill: 'FED7AA', text: '9A3412' },
  bracketed: { labelAr: 'مثبت حاصرة', labelEn: 'Bracketed', fill: C.tealBg, text: C.teal },
};

/**
 * Generates an accurate clinical orthodontic Treatment Goal + Biomechanical Strategy
 * for any ProblemItem that doesn't yet have a manually linked TreatmentGoal row,
 * ensuring 100% of problems in the Problem List appear in the Treatment Plan Matrix!
 */
export function synthesizePlanForProblem(
  prob: ProblemItem,
  mech: MechanotherapySpec,
  isAr: boolean,
): { planText: string; strategyText: string } {
  const hay = `${prob.id} ${prob.title} ${prob.description}`.toLowerCase();
  const bracketInfo = mech.bracketSlot || mech.bracketPrescription || (isAr ? 'جهاز تقويم ثابت' : 'Fixed orthodontic appliance');
  const elasticsInfo = mech.elasticsProtocol || (isAr ? 'مطاط بين فكي موجه' : 'Intermaxillary elastics');
  const anchorInfo = mech.anchoragePlan || (isAr ? 'تحكم بالارتكاز الخلفي' : 'Posterior anchorage control');

  // 1. Skeletal Class II / III / Vertical / Asymmetry
  if (prob.category === 'skeletal') {
    if (/iii|ثالث|مقعر|concave/.test(hay)) {
      return {
        planText: isAr
          ? 'تمويه تقويمي/تعديل نمو لعلاقة الصنف الثالث وتحسين التوازن السهمي'
          : 'Orthodontic camouflage / orthopedic modification of Class III sagittal discrepancy',
        strategyText: isAr
          ? `ضبط محاور القواطع، مطاط Class III (${elasticsInfo})، مع تعزيز الارتكاز (${anchorInfo})`
          : `Incisor torque control, Class III elastics (${elasticsInfo}), and anchorage control (${anchorInfo})`,
      };
    }
    if (/ii|ثان|تراجع|convex|محدب/.test(hay)) {
      return {
        planText: isAr
          ? 'تحسين العلاقة السهمية بين الفكين وتقليل التفاوت الهيكلي للصنف الثاني'
          : 'Correct sagittal maxillo-mandibular discrepancy & harmonize Class II profile',
        strategyText: isAr
          ? `إرجاع موجه للقوس العلوي مع ارتكاز (${anchorInfo}) ومطاط Class II (${elasticsInfo})`
          : `Controlled maxillary retraction with ${anchorInfo} & Class II mechanics (${elasticsInfo})`,
      };
    }
    if (/عمودي|vertical|high angle|عالي|ثلث|lower/.test(hay)) {
      return {
        planText: isAr
          ? 'التحكم بالبعد العمودي ومنع الدوران الخلفي للفك السفلي أثناء الرصف'
          : 'Control vertical dimension & prevent clockwise mandibular rotation',
        strategyText: isAr
          ? 'تجنب البزوغ الخلفي للأرحاء، استخدام TPA / زرعات TAD عند الحاجة، وميكانيكا غرز موجهة'
          : 'Prevent molar extrusion, utilize vertical anchorage (TPA / TADs as needed), and controlled intrusion mechanics',
      };
    }
    return {
      planText: isAr ? 'تحسين التناظر والتناسب الهيكلي الوجهي المتاح' : 'Optimize facial skeletal symmetry & proportions',
      strategyText: isAr ? `تنسيق الأقواس السنية وضبط مستوى الإطباق عبر (${bracketInfo})` : `Coordinate dental arches & occlusal plane via ${bracketInfo}`,
    };
  }

  // 2. Dental Specific Findings
  if (/molar|أرحاء/.test(hay)) {
    return {
      planText: isAr
        ? 'تحقيق علاقة أرحاء صنف أول (Class I Molar) مستقرة ثنائية الجانب'
        : 'Achieve stable bilateral Class I first molar relationship',
      strategyText: isAr
        ? `ميكانيكا انزلاقية على أسلاك مستطيلة SS، مطاط بين فكي (${elasticsInfo})، وضبط الارتكاز (${anchorInfo})`
        : `Sliding mechanics on rectangular SS wires, ${elasticsInfo}, and ${anchorInfo}`,
    };
  }
  if (/canine|أنياب/.test(hay)) {
    return {
      planText: isAr
        ? 'تحقيق علاقة أنياب صنف أول (Class I Canine) وإرشاد نابي وظيفي'
        : 'Achieve bilateral Class I canine relationship & canine guidance',
      strategyText: isAr
        ? `إرجاع/تعديل موضع الأنياب بسلسلة مرنة/نوابض NiTi على أسلاك SS مع (${elasticsInfo})`
        : `Canine retraction/positioning via power chain / NiTi coil springs on SS archwires & ${elasticsInfo}`,
    };
  }
  if (/deep bite|overbite|عميقة|قوس سبي|spee/.test(hay)) {
    return {
      planText: isAr
        ? 'فتح العضة العميقة وتسطيح قوس سبي لتحقيق تغطية عمودية مثالية (2–3 مم)'
        : 'Correct deep overbite & level Curve of Spee to ideal 2–3 mm (20–30%) overlap',
      strategyText: isAr
        ? 'تسوية تدريجية بأسلاك NiTi ثم أسلاك SS ذات قوس سبي معكوس (Reverse Curve of Spee) وغرز أمامي نسبي'
        : 'Sequential NiTi leveling followed by Reverse Curve of Spee SS archwires, bite turbos & relative incisor intrusion',
    };
  }
  if (/open bite|مفتوحة/.test(hay)) {
    return {
      planText: isAr
        ? 'إغلاق العضة المفتوحة وتحقيق تغطية أمامية وظيفية موجبة'
        : 'Close anterior/posterior open bite & establish positive incisor overlap',
      strategyText: isAr
        ? 'إيقاف العادات اللسانية، التحكم العمودي الخلفي، ومطاطات عمودية أمامية (Box / Vertical Elastics) بمرحلة الإنهاء'
        : 'Eliminate tongue habit, posterior vertical control, and anterior box/vertical settling elastics',
    };
  }
  if (/overjet|بروز أفقي|proclin|ميلان أمامي/.test(hay)) {
    return {
      planText: isAr
        ? 'إنقاص البروز الأفقي (Overjet) وتصحيح ميلان القواطع إلى 2–3 مم'
        : 'Reduce excessive overjet & normalize incisor inclination to 2–3 mm',
      strategyText: isAr
        ? `إرجاع كتلي أمامي (En-masse / Two-step retraction) على سلك 0.019×0.025 SS مع خطاطيف وضبط عزم الجذور (Torque)`
        : `Controlled anterior retraction on 0.019×0.025 SS wire with crimpable hooks, power chains/coils & lingual root torque`,
    };
  }
  if (/crossbite|معكوس/.test(hay)) {
    return {
      planText: isAr
        ? 'تصحيح العضة المعكوسة وتحقيق تراكب عرضي/أمامي سليم'
        : 'Correct anterior/posterior crossbite & establish normal transverse/labial overlap',
      strategyText: isAr
        ? 'رفع العضة مؤقتاً (Bite Turbos)، توسيع متناسق للقوس العلوي، ومطاط متصالب (Cross Elastics) عند اللزوم'
        : 'Temporary occlusal disclusion (bite turbos), coordinated maxillary arch expansion & cross-elastics as needed',
    };
  }
  if (/midline|خط متوسط|الخط المتوسط/.test(hay)) {
    return {
      planText: isAr
        ? 'مطابقة الخط المتوسط السني العلوي والسفلي مع الخط الناصف الوجهي'
        : 'Coincide maxillary and mandibular dental midlines with facial midline',
      strategyText: isAr
        ? 'إغلاق مسافات تفاضلي غير متناظر مع مطاطات خط متوسط مائلة (Asymmetric / Midline Elastics)'
        : 'Differential asymmetric space mechanics & diagonal midline intermaxillary elastics',
    };
  }
  if (/spacing|diastema|فراغ|فلجة/.test(hay)) {
    return {
      planText: isAr
        ? 'إغلاق الفراغات السنية وتوحيد نقاط التماس الداني مع تثبيت دائم'
        : 'Consolidate arch spaces, establish tight proximal contacts & prevent relapse',
      strategyText: isAr
        ? 'رصف الأسنان ثم شد متسلسل بسلسلة مطاطية مستمرة (Continuous Power Chain) على سلك SS مستطيل + مثبت ثابت'
        : 'Leveling followed by elastomeric chain space consolidation on rectangular SS wire + bonded lingual retainer',
    };
  }
  if (/crowd|ازدحام|تراكب|عجز مسافة|discrepancy|little/.test(hay)) {
    return {
      planText: isAr
        ? 'حل الازدحام السني ورصف الأسنان ضمن القاعدة العظمية السنخية'
        : 'Resolve dental crowding & align teeth stably within basal alveolar bone',
      strategyText: isAr
        ? `تسلسل أسلاك NiTi الحرارية (0.014 → 0.016 → 0.018 → مستطيل) مع توفير المسافة المقررة بالخطة (توسيع لطيف / IPR / خلع عند الاستطباب)`
        : `Sequential thermal NiTi archwires (0.014 → 0.016 → 0.018 → rectangular) with planned space creation (arch development / IPR / extraction if indicated)`,
    };
  }
  if (/bolton|بولتون|peg|رباعية ضيقة/.test(hay)) {
    return {
      planText: isAr
        ? 'معادلة تفاوت أحجام الأسنان (Bolton) لتحقيق إطباق أمامي وتواشج مثالي'
        : 'Compensate Bolton tooth-size discrepancy for ideal interdigitation & overjet/overbite',
      strategyText: isAr
        ? 'برد المينا المبرمج المحسوب بالمليمتر (IPR / Stripping) في القوس ذي الزيادة أو بناء تجميلي للأسنان الضيقة'
        : 'Calibrated interproximal enamel reduction (IPR) in the arch with tooth-mass excess or restorative buildup of narrow incisors',
    };
  }
  if (/constrict|tapered|ضيق|مستدق|corridor|ممر شدقي/.test(hay)) {
    return {
      planText: isAr
        ? 'تطوير وتوسيع شكل القوس السني وتحسين امتلاء الابتسامة العرضي'
        : 'Develop ovoid arch form, relieve transverse constriction & improve buccal smile fullness',
      strategyText: isAr
        ? 'تنسيق شكل الأقواس بأسلاك NiTi/SS عريضة متناظرة (أو موسع حنكي عند الاستطباب)'
        : 'Coordinated broad ovoid NiTi/SS archwires (or maxillary expander when indicated)',
    };
  }
  if (/impacted|منطمر/.test(hay)) {
    return {
      planText: isAr
        ? 'تأمين مسار بزوغ وجر تقويمي آمن للأسنان المنطمرة إلى القوس'
        : 'Create arch space & guide surgical-orthodontic traction of impacted tooth into alignment',
      strategyText: isAr
        ? 'فتح المسافة بنابض مفتوح (NiTi Open Coil Spring) على سلك صلب، ثم كشف جراحي وجر خفيف موجه'
        : 'Space creation via NiTi open-coil spring on rigid basewire, surgical exposure & light guided elastic traction',
    };
  }
  if (/extract|خلع/.test(hay)) {
    return {
      planText: isAr
        ? 'تنفيذ الخلع العلاجي المخطط واستثمار مسافته لحل الازدحام/البروز'
        : 'Execute planned therapeutic extractions & utilize space for alignment and retraction',
      strategyText: isAr
        ? `إحالة للخلع غير الراض، ربط ارتكاز خلفي Figure-8 (${anchorInfo})، وإغلاق مبرمج للمسافة على أسلاك SS`
        : `Atraumatic extraction referral, Figure-8 posterior anchorage consolidation (${anchorInfo}) & controlled space closure`,
    };
  }
  if (/missing|مفقود/.test(hay)) {
    return {
      planText: isAr
        ? 'إدارة مسافات الأسنان المفقودة (إغلاق تقويمي أو تهيئة مسافة تعويضية متناظرة)'
        : 'Manage edentulous/missing tooth space (orthodontic space closure vs prosthetic site preparation)',
      strategyText: isAr
        ? 'تعديل محاور الجذور المجاورة وتوازيها شعاعياً مع حفظ/إغلاق المسافة حسب الخطة المعتمدة'
        : 'Upright adjacent roots to radiographic parallelism & maintain/close space per approved plan',
    };
  }
  if (/caries|نخور|تسوس|gingiv|لث/.test(hay)) {
    return {
      planText: isAr
        ? 'استعادة الصحة اللثوية وترميم الآفات النخرية قبل وأثناء العلاج التقويمي'
        : 'Establish periodontal health & complete restorative caries control prior to/during bonding',
      strategyText: isAr
        ? 'إحالة تحفظية/لثوية، تقليح وتلميع، وبروتوكول عناية فموية مكثفة بالفلوريد'
        : 'Restorative/periodontal clearance, scaling & prophylaxis, and strict fluoride oral hygiene protocol',
    };
  }
  if (/مختلط|mixed|leeway|moyers|huckaba/.test(hay)) {
    return {
      planText: isAr
        ? 'إدارة المسافة في الإطباق المختلط وحفظ مسافة الانسياق (Leeway Space)'
        : 'Intercept mixed-dentition space deficiency & preserve Leeway space during transition',
      strategyText: isAr
        ? 'حافظ مسافة (قوس لساني LLA / حنكي Nance أو TPA) ومتابعة بزوغ الأنياب والضواحك الدائمة'
        : 'Lingual arch / Nance / TPA space maintenance & guided eruption supervision of permanent canines and premolars',
    };
  }
  if (prob.category === 'soft_tissue') {
    return {
      planText: isAr
        ? 'تحسين تناسق البروفايل الرخو وكفاءة إطباق الشفتين وجمالية قوس الابتسامة'
        : 'Harmonize soft-tissue lip profile, lip competence & consonant smile arc',
      strategyText: isAr
        ? 'ضبط موضع وميل القواطع العلوية والسفلية عمودياً وسهمياً وتحديد ارتفاع إلصاق الحاصرات بدقة'
        : 'Controlled sagittal/vertical incisor positioning & smile-arc-guided bracket placement heights',
    };
  }
  if (prob.category === 'functional') {
    return {
      planText: isAr
        ? 'تحقيق إطباق وظيفي مستقر خالٍ من التداخلات الإطباقية وحماية المفصل الفكي (TMJ)'
        : 'Establish stable functional occlusion free of interferences & protect TMJ comfort',
      strategyText: isAr
        ? 'قوى تقويمية خفيفة مستمرة، إلغاء التماس المبكر، ومراقبة حركة المفصل الفكي بكل زيارة'
        : 'Light continuous orthodontic forces, elimination of occlusal prematurities & routine TMJ monitoring',
    };
  }

  return {
    planText: isAr ? `معالجة وتصحيح: ${prob.title}` : `Address & correct: ${prob.title}`,
    strategyText: isAr
      ? `تطبيق بروتوكول الميكانيكا المعتمد (${bracketInfo}) والمتابعة السريرية المرحلية`
      : `Phased biomechanics via ${bracketInfo} & sequential clinical adjustments`,
  };
}

export interface CasePresentationExportOptions {
  patient: Omit<PatientCase, 'gender' | 'stage'> & {
    gender: PatientCase['gender'] | 'unknown';
    stage: PatientCase['stage'] | 'discontinued';
  };
  settings: ClinicSettings;
  lang: Language;
  slides: PresentationSlideConfig[];
  selectedMediaIds: string[];
  anonymize: boolean;
  excludeInternalNotes: boolean;
  approvedOnly?: boolean;
}

export interface PptxSlideContext {
  pptx: PptxGenJS;
  patient: PatientCase;
  sourcePatient: PatientCase;
  settings: ClinicSettings;
  lang: Language;
  isAr: boolean;
  t: (ar: string, en: string) => string;
  anonymize: boolean;
  excludeInternalNotes: boolean;
  approvedOnly: boolean;
  finality: DocumentFinalitySummary;
  finalityShort: string;
  syncedProblems: ProblemItem[];
  clinicTitle: string;
  patientNameDisplay: string;
  ageStr: string;
  sexStr: string;
  stageLabel: string;
  imgCache: Map<string, string | null>;
  mediaPool: MediaRecord[];
  findMedia: (
    viewType: string,
    stagePref?: Array<'T0' | 'T1' | 'T2' | 'T3'>,
    linkedMediaId?: string,
  ) => MediaRecord | undefined;
  incrementSlideCounter: () => void;
  tc: (text: string, cellOpts?: PptxGenJS.TableCellProps) => PptxGenJS.TableCell;
  trRow: (...cells: string[]) => PptxGenJS.TableRow;
  addHeaderFooter: (slide: PptxGenJS.Slide, title: string, sectionTag?: string) => void;
  addDataUrlBox: (
    slide: PptxGenJS.Slide,
    b64: string | null,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    darkMatte?: boolean,
  ) => void;
  addPhotoBox: (
    slide: PptxGenJS.Slide,
    media: MediaRecord | undefined,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    darkMatte?: boolean,
  ) => Promise<void>;
  getLatestAnalysis: (
    type: MeasurementAnalysis['analysisType'],
    viewMode?: string,
  ) => MeasurementAnalysis | undefined;
  addTracedPhotoBox: (
    slide: PptxGenJS.Slide,
    mode: PhotoModeId,
    fallbackViewType: string,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    frontalVariant?: FrontalOverlayVariant,
  ) => Promise<void>;
  paginateRows: <T>(items: T[], perPage: number) => T[][];
}

export function createPptxSlideContext(options: CasePresentationExportOptions): PptxSlideContext {
  const { settings, lang, slides, selectedMediaIds, anonymize } = options;
  const approvedOnly = options.approvedOnly ?? true;
  const excludeInternalNotes = anonymize || options.excludeInternalNotes;
  const sourcePatient = options.patient as PatientCase;
  const finality = evaluateDocumentFinality(sourcePatient, approvedOnly, lang);
  const approvedScoped = approvedOnly
    ? filterCaseToOfficiallyApprovedOnly(sourcePatient, lang)
    : sourcePatient;
  const patient = anonymize ? scrubCaseForAnonymizedExport(approvedScoped).scrubbedPatient : approvedScoped;
  const isAr = lang === 'ar';
  const t = (ar: string, en: string) => (isAr ? ar : en);

  // Synchronize complete Problem List (Manual + Active Auto-Extracted from Diagnosis, Exam, Photo Analysis & Measurements)
  const syncedProblems =
    approvedOnly && !sourcePatient.diagnosis.approvedBy ? [] : syncAutoProblems(patient, lang).nextProblems;

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 in
  pptx.rtlMode = isAr;
  pptx.author = patient.assignedDoctor || (isAr ? settings.clinicNameAr : settings.clinicNameEn);
  pptx.title = `${patient.caseNumber} - Orthodontic Case Presentation`;

  const imgCache = new Map<string, string | null>();
  const clinicTitle = isAr ? settings.clinicNameAr : settings.clinicNameEn;
  const patientNameDisplay = anonymize
    ? t(`حالة سريرية مجهّلة (${patient.caseNumber})`, `Anonymized Clinical Case (${patient.caseNumber})`)
    : isAr
    ? patient.fullName
    : patient.fullNameEn || patient.fullName;
  const ageStr = anonymize ? '—' : calcAgeText(patient.dateOfBirth, isAr);
  const sexStr =
    options.patient.gender === 'female'
      ? t('أنثى', 'Female')
      : options.patient.gender === 'male'
      ? t('ذكر', 'Male')
      : t('غير محدد', 'Not specified');
  const stageEntry =
    options.patient.stage === 'discontinued'
      ? { ar: 'متوقّفة', en: 'Discontinued' }
      : STAGE_LABELS[options.patient.stage];
  const stageLabel = isAr ? stageEntry.ar : stageEntry.en;
  const finalityShort = finality.isOfficialFinal
    ? t('نسخة سريرية نهائية معتمدة', 'OFFICIAL FINAL')
    : t('مسودة غير نهائية', 'DRAFT — NOT FINAL');

  // Strict anonymization rule: NEVER include any clinical photographs or radiographs in an anonymized deck.
  // Do NOT fall back to patient.media when selectedMediaIds is explicitly empty.
  const chosenMedia = anonymize ? [] : patient.media.filter((m) => selectedMediaIds.includes(m.id));
  const mediaPool = anonymize ? [] : chosenMedia;

  const findMedia = (
    viewType: string,
    stagePref: Array<'T0' | 'T1' | 'T2' | 'T3'> = ['T0', 'T1', 'T2', 'T3'],
    linkedMediaId?: string,
  ): MediaRecord | undefined => {
    if (anonymize || mediaPool.length === 0) return undefined;
    if (linkedMediaId) {
      const linked = mediaPool.find((m) => m.id === linkedMediaId);
      if (linked) return linked;
    }
    for (const st of stagePref) {
      const m = mediaPool.find((x) => x.viewType === viewType && x.stage === st);
      if (m) return m;
    }
    return mediaPool.find((x) => x.viewType === viewType);
  };

  let slideCounter = 0;

  const tc = (text: string, cellOpts?: PptxGenJS.TableCellProps): PptxGenJS.TableCell => ({
    text,
    options: { fontFace: FONT, ...cellOpts },
  });
  const trRow = (...cells: string[]): PptxGenJS.TableRow => cells.map((c) => tc(c));

  const addHeaderFooter = (slide: PptxGenJS.Slide, title: string, sectionTag?: string) => {
    slideCounter++;
    slide.background = { color: C.bgLight };

    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.76, fill: { color: C.navy } });
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0.76, w: 13.333, h: 0.05, fill: { color: C.orange } });

    if (sectionTag) {
      slide.addText(sectionTag, {
        x: isAr ? 9.1 : 0.45,
        y: 0.11,
        w: 3.78,
        h: 0.22,
        fontSize: 8.8,
        bold: true,
        color: C.orange,
        fontFace: FONT,
        align: isAr ? 'right' : 'left',
      });
    }

    slide.addText(title, {
      x: isAr ? 3.8 : 0.45,
      y: sectionTag ? 0.32 : 0.16,
      w: 9.05,
      h: 0.4,
      fontSize: 17,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    });

    slide.addText(`${clinicTitle}  |  ${patient.caseNumber}`, {
      x: isAr ? 0.45 : 8.55,
      y: 0.23,
      w: 4.33,
      h: 0.34,
      fontSize: 9.2,
      color: C.slate400,
      fontFace: FONT,
      align: isAr ? 'left' : 'right',
    });

    slide.addShape(pptx.ShapeType.line, { x: 0.45, y: 7.14, w: 12.43, h: 0, line: { color: C.slate200, width: 0.75 } });
    slide.addText(`${finalityShort} · ${patientNameDisplay} · ${ageStr} · ${sexStr} · ${patient.assignedDoctor}`, {
      x: isAr ? 3.5 : 0.45,
      y: 7.18,
      w: 9.3,
      h: 0.24,
      fontSize: 8.5,
      color: finality.isOfficialFinal ? C.slate600 : C.amber,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    });
    slide.addText(`${slideCounter}`, {
      x: isAr ? 0.45 : 12.1,
      y: 7.18,
      w: 0.78,
      h: 0.24,
      fontSize: 8.5,
      bold: true,
      color: C.navy,
      fontFace: FONT,
      align: isAr ? 'left' : 'right',
    });
  };

  const addDataUrlBox = (
    slide: PptxGenJS.Slide,
    b64: string | null,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    darkMatte = false,
  ) => {
    slide.addShape(pptx.ShapeType.rect, {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      fill: { color: darkMatte ? C.slate900 : C.white },
      line: { color: darkMatte ? C.slate800 : C.slate200, width: 1 },
    });

    const capH = caption ? 0.28 : 0;
    const imgH = rect.h - capH;
    if (b64 && !anonymize) {
      slide.addImage({
        data: b64,
        x: rect.x + 0.04,
        y: rect.y + 0.04,
        w: rect.w - 0.08,
        h: imgH - 0.08,
        sizing: { type: 'contain', w: rect.w - 0.08, h: imgH - 0.08 },
      });
    } else {
      slide.addText(
        anonymize
          ? t('تم استبعاد الصورة لحماية الخصوصية (عرض مجهّل)', 'Clinical media omitted in anonymized export')
          : t('لا توجد صورة مرفقة', 'No Image Attached'),
        {
          x: rect.x + 0.1,
          y: rect.y + imgH / 2 - 0.18,
          w: rect.w - 0.2,
          h: 0.36,
          fontSize: 9.5,
          color: C.slate400,
          fontFace: FONT,
          align: 'center',
        },
      );
    }

    if (caption) {
      slide.addShape(pptx.ShapeType.rect, {
        x: rect.x,
        y: rect.y + rect.h - capH,
        w: rect.w,
        h: capH,
        fill: { color: darkMatte ? C.navy : C.slate100 },
      });
      slide.addText(caption, {
        x: rect.x + 0.05,
        y: rect.y + rect.h - capH + 0.02,
        w: rect.w - 0.1,
        h: capH - 0.04,
        fontSize: 8.6,
        bold: true,
        color: darkMatte ? C.white : C.slate800,
        fontFace: FONT,
        align: 'center',
      });
    }
  };

  const addPhotoBox = async (
    slide: PptxGenJS.Slide,
    media: MediaRecord | undefined,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    darkMatte = false,
  ) => {
    if (anonymize || !media) {
      addDataUrlBox(slide, null, caption, rect, darkMatte);
      return;
    }
    const b64 = await renderMediaForSlide(media, imgCache, { anonymize: false, darkMatte });
    addDataUrlBox(slide, b64, caption, rect, darkMatte);
  };

  const getLatestAnalysis = (type: MeasurementAnalysis['analysisType'], viewMode?: string) => {
    const matches = patient.analyses.filter((a) => a.analysisType === type && (!viewMode || a.photoViewMode === viewMode));
    return matches[0];
  };

  const addTracedPhotoBox = async (
    slide: PptxGenJS.Slide,
    mode: PhotoModeId,
    fallbackViewType: string,
    caption: string,
    rect: { x: number; y: number; w: number; h: number },
    frontalVariant?: FrontalOverlayVariant,
  ) => {
    if (anonymize) {
      addDataUrlBox(slide, null, caption, rect, false);
      return;
    }
    const ana = getLatestAnalysis('photo_analysis', mode);
    const media = findMedia(fallbackViewType, ['T0', 'T1', 'T2', 'T3'], ana?.linkedMediaId);
    const hasLm = Boolean(ana?.landmarks && Object.keys(ana.landmarks).length > 0);
    const b64 = await renderPhotoAnalysisImage(media, mode, ana, imgCache, {
      anonymize: false,
      frontalVariant,
    });
    const badgeSuffix = hasLm ? (isAr ? ' [مرسومة]' : ' [Traced]') : '';
    addDataUrlBox(slide, b64, `${caption}${badgeSuffix}`, rect, hasLm);
  };

  const paginateRows = <T,>(items: T[], perPage: number): T[][] => {
    if (items.length === 0) return [];
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += perPage) {
      chunks.push(items.slice(i, i + perPage));
    }
    return chunks;
  };

  const incrementSlideCounter = () => {
    slideCounter++;
  };

  return {
    pptx,
    patient,
    sourcePatient,
    settings,
    lang,
    isAr,
    t,
    anonymize,
    excludeInternalNotes,
    approvedOnly,
    finality,
    finalityShort,
    syncedProblems,
    clinicTitle,
    patientNameDisplay,
    ageStr,
    sexStr,
    stageLabel,
    imgCache,
    mediaPool,
    findMedia,
    incrementSlideCounter,
    tc,
    trRow,
    addHeaderFooter,
    addDataUrlBox,
    addPhotoBox,
    getLatestAnalysis,
    addTracedPhotoBox,
    paginateRows,
  };
}
