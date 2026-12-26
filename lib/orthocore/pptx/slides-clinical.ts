import PptxGenJS from '../ooxmlPptxWriter';
import { ToothStatus } from '../types';
import {
  C,
  FONT,
  PptxSlideContext,
  TOOTH_STATUS_STYLE,
  formatExamField,
} from './theme-and-helpers';

// ── 4. II. EXTRAORAL: OVERVIEW + TRACED PROFILE + TRACED SMILE (PDF Slides 4, 5, 6) ──
export async function renderExtraoralProfileSmileSlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    excludeInternalNotes,
    tc,
    trRow,
    addHeaderFooter,
    getLatestAnalysis,
    addTracedPhotoBox,
  } = ctx;

  const eo = patient.clinicalExam.extraoral;
  const io = patient.clinicalExam.intraoral;

  // Slide 4A: 3 Extraoral Overview with Traced Lines + General Evaluation (PDF Slide 4)
  const slideOv = pptx.addSlide();
  addHeaderFooter(
    slideOv,
    t('ثانياً: الفحص السريري خارج الفم — نظرة شاملة', 'II. Clinical Examination — Extraoral Overview'),
    t('القسم الثاني · خارج الفم (نظرة عامة)', 'SECTION II · EXTRAORAL OVERVIEW'),
  );

  await addTracedPhotoBox(slideOv, 'frontal', 'extraoral_frontal', t('الأمامي (Frontal)', 'Frontal View'), { x: 0.45, y: 0.96, w: 3.98, h: 3.85 }, 'overview');
  await addTracedPhotoBox(slideOv, 'smile', 'extraoral_smile', t('الابتسامة (Smile)', 'Smile View'), { x: 4.67, y: 0.96, w: 3.98, h: 3.85 });
  await addTracedPhotoBox(slideOv, 'profile', 'extraoral_profile', t('البروفايل (Profile)', 'Lateral Profile'), { x: 8.89, y: 0.96, w: 3.98, h: 3.85 });

  slideOv.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 4.98,
    w: 12.43,
    h: 1.98,
    fill: { color: C.white },
    line: { color: C.teal, width: 1.2 },
  });
  const ovSummary = [
    `• ${t('تناظر الوجه (Symmetry):', 'Facial Symmetry:')} ${formatExamField(eo.symmetry, isAr)}   |   ${t('النسب العمودية:', 'Facial Proportions:')} ${formatExamField(eo.facialProportions, isAr)}`,
    `• ${t('البروفايل الجانبي (Profile):', 'Facial Profile:')} ${formatExamField(eo.profile, isAr)}   |   ${t('كفاءة الشفتين:', 'Lip Competence:')} ${formatExamField(eo.lipCompetence, isAr)}`,
    `• ${t('قوس الابتسامة واللثة:', 'Smile Arc & Gingiva:')} ${formatExamField(eo.smileArc, isAr)} · ${formatExamField(eo.gingivalDisplay, isAr)}`,
    `• ${t('المفصل الفكي الصدغي (TMJ):', 'TMJ Assessment:')} ${formatExamField(eo.tmjFunction, isAr)}`,
  ].join('\n');
  slideOv.addText(ovSummary, {
    x: 0.68,
    y: 5.1,
    w: 12.0,
    h: 1.75,
    fontSize: 10.5,
    color: C.slate900,
    fontFace: FONT,
    valign: 'middle',
    align: isAr ? 'right' : 'left',
  });

  // Slide 4B: Traced Lateral Profile Photo + Profile Analysis Metrics (PDF Slide 5)
  const slideProf = pptx.addSlide();
  addHeaderFooter(
    slideProf,
    t('ثانياً: تحليل البروفايل الجانبي والأنسجة الرخوة (مع الرسم)', 'II. Clinical Examination — Lateral Profile Photogrammetry'),
    t('تحليل الصور خارج الفم · البروفايل', 'EXTRAORAL PHOTO ANALYSIS · PROFILE'),
  );

  await addTracedPhotoBox(
    slideProf,
    'profile',
    'extraoral_profile',
    t('تحليل البروفايل المرسوم (G–Sn–Pog′ / E-Line / NLA)', 'Traced Lateral Profile Analysis'),
    { x: 0.45, y: 0.96, w: 4.35, h: 5.98 },
  );

  const profAna = getLatestAnalysis('photo_analysis', 'profile');
  const profRows: PptxGenJS.TableRow[] = [
    [
      tc(t('معيار تحليل البروفايل', 'Profile Parameter / Metric'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('القيمة / الملاحظة', 'Value / Clinical Finding'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('المعيار / التفسير', 'Norm / Interpretation'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('تقييم البروفايل السريري', 'Clinical Facial Profile'), formatExamField(eo.profile, isAr), t('تقييم سريري مباشر', 'Clinical Exam')),
    trRow(t('كفاءة وإطباق الشفتين', 'Lip Competence & Posture'), formatExamField(eo.lipCompetence, isAr), t('استرخاء بدون إجهاد ذقني', 'Relaxed closure')),
    ...(profAna?.metrics ?? []).map((m) =>
      trRow(
        isAr ? m.labelAr : m.labelEn,
        m.value !== null ? `${m.value} ${m.unit}` : '—',
        `${m.normRange} · ${m.interpretation}`,
      ),
    ),
  ];

  slideProf.addTable(profRows, {
    x: 5.0,
    y: 0.96,
    w: 7.88,
    colW: [2.75, 2.35, 2.78],
    fontSize: 10,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  if (!excludeInternalNotes && eo.notes?.trim()) {
    slideProf.addShape(pptx.ShapeType.rect, {
      x: 5.0,
      y: 5.55,
      w: 7.88,
      h: 1.38,
      fill: { color: C.tealBg },
      line: { color: C.teal, width: 1 },
    });
    slideProf.addText(`${t('ملاحظات سريرية على البروفايل:', 'Clinical Profile Notes:')}\n${eo.notes}`, {
      x: 5.18,
      y: 5.65,
      w: 7.5,
      h: 1.2,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    });
  }

  // Slide 4C: Traced Smile & Midline Photo + Smile Photogrammetry Metrics (PDF Slide 6)
  const slideSmile = pptx.addSlide();
  addHeaderFooter(
    slideSmile,
    t('ثانياً: تحليل الابتسامة والخط المتوسط (مع الرسم)', 'II. Clinical Examination — Smile & Midline Analysis'),
    t('تحليل الصور خارج الفم · الابتسامة', 'EXTRAORAL PHOTO ANALYSIS · SMILE'),
  );

  await addTracedPhotoBox(
    slideSmile,
    'smile',
    'extraoral_smile',
    t('تحليل قوس الابتسامة والممر الشدقي والخط المتوسط', 'Traced Smile Arc, Buccal Corridor & Midline'),
    { x: 0.45, y: 0.96, w: 4.55, h: 5.98 },
  );

  const smileAna = getLatestAnalysis('photo_analysis', 'smile');
  const smileRows: PptxGenJS.TableRow[] = [
    [
      tc(t('معيار تحليل الابتسامة', 'Smile & Midline Parameter'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('النتيجة / القيمة', 'Measured / Recorded'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('المعيار / التفسير', 'Norm / Assessment'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('الخط المتوسط العلوي (Upper Midline)', 'Upper Dental Midline'), formatExamField(io.midlineUpper, isAr), t('منطبق على النثرة الوجهية', 'Coincident with Philtrum')),
    trRow(t('الخط المتوسط السفلي (Lower Midline)', 'Lower Dental Midline'), formatExamField(io.midlineLower, isAr), t('منطبق على العلوي والوجهي', 'Coincident with Upper')),
    trRow(t('قوس الابتسامة (Smile Arc)', 'Smile Arc Curvature'), formatExamField(eo.smileArc, isAr), t('موازٍ لانحناء الشفة السفلى', 'Consonant with lower lip')),
    trRow(t('الظهور اللثوي والقواطع', 'Gingival & Incisor Display'), formatExamField(eo.gingivalDisplay, isAr), '0 – 2.5 mm'),
    ...(smileAna?.metrics ?? []).map((m) =>
      trRow(
        isAr ? m.labelAr : m.labelEn,
        m.value !== null ? `${m.value} ${m.unit}` : '—',
        `${m.normRange} · ${m.interpretation}`,
      ),
    ),
  ];

  slideSmile.addTable(smileRows.slice(0, 10), {
    x: 5.2,
    y: 0.96,
    w: 7.68,
    colW: [2.7, 2.25, 2.73],
    fontSize: 9.8,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });
}

// ── 5. II. EXTRAORAL PROPORTIONS: RULE OF FIFTHS & FACIAL THIRDS (PDF Slides 7 & 8) ──
export async function renderExtraoralProportionsSlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    tc,
    trRow,
    addHeaderFooter,
    getLatestAnalysis,
    addTracedPhotoBox,
  } = ctx;

  const eo = patient.clinicalExam.extraoral;
  const frontAna = getLatestAnalysis('photo_analysis', 'frontal');
  const getFrontVal = (key: string) => {
    const m = frontAna?.metrics.find((x) => x.key === key);
    return m && m.value !== null ? `${m.value} ${m.unit} (${m.interpretation})` : null;
  };

  // Slide 5A: Transverse Facial Proportions — Rule of Fifths (PDF Slide 7)
  const slideFifths = pptx.addSlide();
  addHeaderFooter(
    slideFifths,
    t('ثانياً: التناسب العرضي للوجه — قاعدة الأخماس (Rule of Fifths)', 'II. Transverse Facial Proportions — Rule of Fifths'),
    t('تحليل الصورة الأمامية · الأخماس والتناظر', 'EXTRAORAL ANALYSIS · RULE OF FIFTHS'),
  );

  await addTracedPhotoBox(
    slideFifths,
    'frontal',
    'extraoral_frontal',
    t('خطوط الأخماس الوجهية وتوازي الحدقتين والشفتين', 'Traced Rule of Fifths & Transverse Symmetry'),
    { x: 0.45, y: 0.96, w: 4.35, h: 5.98 },
    'fifths',
  );

  const fifthsRows: PptxGenJS.TableRow[] = [
    [
      tc(t('معيار التناسب العرضي', 'Transverse Proportion Domain'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('التقييم السريري والفوتوغرافي', 'Clinical & Photogrammetric Evaluation'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('التناظر الوجهي العام (Symmetry)', 'Overall Facial Symmetry'), formatExamField(eo.symmetry, isAr)),
    trRow(
      t('الخُمس المركزي (جناحي الأنف / الموقين)', 'Central Fifth (Alar Base vs Intercanthal)'),
      getFrontVal('ALAR_TO_CH_RATIO') || t('يقارن عرض قاعدة الأنف بالمسافة بين الموقين الأنسيين', 'Alar base width evaluated against medial canthi'),
    ),
    trRow(
      t('الأخماس الإنسية (زوايا الفم / القزحية)', 'Medial Fifths (Oral Commissures vs Limbus)'),
      t('تقييم محاذاة صواري الفم (ChR–ChL) مع الحافة الإنسية للقزحية', 'Oral commissures evaluated relative to medial limbus of eyes'),
    ),
    trRow(
      t('توازي خط الشفتين مع الحدقتين (Cant)', 'Interpupillary vs Commissure Plane Cant'),
      getFrontVal('COMMISSURE_CANT') || t('ضمن التوازي الطبيعي سريرياً (0°–2°)', 'Within normal transverse parallelism (0°–2°)'),
    ),
    trRow(
      t('انحراف الخط المتوسط السني للوجهي', 'Dental-to-Facial Midline Offset'),
      getFrontVal('MIDLINE_SHIFT_PHOTO') || formatExamField(patient.clinicalExam.intraoral.midlineUpper, isAr),
    ),
  ];

  slideFifths.addTable(fifthsRows, {
    x: 5.0,
    y: 0.96,
    w: 7.88,
    colW: [3.1, 4.78],
    fontSize: 10.2,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  // Slide 5B: Vertical Facial Thirds & Lower-Third Lip Ratio (PDF Slide 8)
  const slideThirds = pptx.addSlide();
  addHeaderFooter(
    slideThirds,
    t('ثانياً: الأثلاث العمودية للوجه ونسبة الشفتين والذقن', 'II. Vertical Facial Thirds & Lower-Third Lip Proportions'),
    t('تحليل الصورة الأمامية · الأثلاث العمودية', 'EXTRAORAL ANALYSIS · VERTICAL THIRDS'),
  );

  await addTracedPhotoBox(
    slideThirds,
    'frontal',
    'extraoral_frontal',
    t('الأثلاث العمودية (Tr–G–Sn–Me′) ونسبة الشفة والذقن', 'Traced Vertical Thirds (Tr–G–Sn–Me′) & Lip Subdivision'),
    { x: 0.45, y: 0.96, w: 4.35, h: 5.98 },
    'thirds',
  );

  const thirdsRows: PptxGenJS.TableRow[] = [
    [
      tc(t('الثلث / النسبة العمودية', 'Vertical Facial Segment'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('القياس / التقييم السريري', 'Measured Ratio & Clinical Finding'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('المعيار القياسي', 'Standard Norm'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('التقييم العام للأثلاث العمودية', 'Clinical Vertical Proportions'), formatExamField(eo.facialProportions, isAr), '1 : 1 : 1'),
    trRow(
      t('الثلث الوجهي العلوي (Tr – G)', 'Upper Facial Third (Trichion – Glabella)'),
      getFrontVal('FACIAL_UPPER_THIRD') || '≈ 33.3%',
      '30% – 36%',
    ),
    trRow(
      t('الثلث الوجهي المتوسط (G – Sn)', 'Middle Facial Third (Glabella – Subnasale)'),
      getFrontVal('FACIAL_MID_THIRD') || '≈ 33.3%',
      '30% – 36%',
    ),
    trRow(
      t('الثلث الوجهي السفلي (Sn – Me′)', 'Lower Facial Third (Subnasale – Soft Menton)'),
      getFrontVal('FACIAL_LOWER_THIRD') || '≈ 33.3%',
      '30% – 36%',
    ),
    trRow(
      t('تقسيم الثلث السفلي (الشفة العليا : السفلى والذقن)', 'Lower Third: Upper Lip (Sn–Stms) : Lower Lip & Chin (Stmi–Me′)'),
      formatExamField(eo.lipCompetence, isAr),
      '1/3 (33%) : 2/3 (67%)',
    ),
  ];

  slideThirds.addTable(thirdsRows, {
    x: 5.0,
    y: 0.96,
    w: 7.88,
    colW: [3.15, 3.28, 1.45],
    fontSize: 10.2,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });
}

// ── 6. II. INTRAORAL PHOTOS & TRACED INTRAORAL PHOTO ANALYSES (PDF Slides 9, 10, 11) ──
export async function renderIntraoralExamSlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    tc,
    trRow,
    addHeaderFooter,
    getLatestAnalysis,
    addTracedPhotoBox,
  } = ctx;

  const io = patient.clinicalExam.intraoral;
  const fdiEntries = Object.values(patient.clinicalExam.fdiChart || {});

  // Slide 6A: 5 Intraoral Photos Composite WITH Traced Guide Lines (PDF Slide 9)
  const slideIoComp = pptx.addSlide();
  addHeaderFooter(
    slideIoComp,
    t('ثانياً: الفحص داخل الفم — الصور الخمس مع خطوط التحليل', 'II. Intraoral Examination — 5-View Traced Photographic Composite'),
    t('القسم الثاني · صور داخل الفم وتحليلها', 'SECTION II · TRACED INTRAORAL COMPOSITE'),
  );

  await addTracedPhotoBox(slideIoComp, 'intraoral_right', 'intraoral_right', t('الإطباق الأيمن (Right Buccal)', 'Right Buccal Occlusion'), { x: 0.45, y: 0.96, w: 3.98, h: 2.92 });
  await addTracedPhotoBox(slideIoComp, 'intraoral_frontal', 'intraoral_frontal', t('الإطباق الأمامي (Frontal)', 'Frontal Occlusion'), { x: 4.67, y: 0.96, w: 3.98, h: 2.92 });
  await addTracedPhotoBox(slideIoComp, 'intraoral_left', 'intraoral_left', t('الإطباق الأيسر (Left Buccal)', 'Left Buccal Occlusion'), { x: 8.89, y: 0.96, w: 3.98, h: 2.92 });
  await addTracedPhotoBox(slideIoComp, 'intraoral_upper', 'intraoral_upper', t('القوس العلوي الإطباقي (Upper Arch)', 'Maxillary Occlusal Arch'), { x: 2.0, y: 4.04, w: 4.45, h: 2.94 });
  await addTracedPhotoBox(slideIoComp, 'intraoral_lower', 'intraoral_lower', t('القوس السفلي الإطباقي (Lower Arch)', 'Mandibular Occlusal Arch'), { x: 6.88, y: 4.04, w: 4.45, h: 2.94 });

  // Slide 6B: Maxillary & Mandibular Occlusal Arch Analysis (PDF Slide 10)
  const slideArch = pptx.addSlide();
  addHeaderFooter(
    slideArch,
    t('ثانياً: تحليل القوس العلوي والسفلي الفوتوغرافي والسريري', 'II. Maxillary & Mandibular Occlusal Arch Evaluation'),
    t('تحليل الصور داخل الفم · الأقواس الإطباقية', 'INTRAORAL PHOTO ANALYSIS · OCCLUSAL ARCHES'),
  );

  await addTracedPhotoBox(slideArch, 'intraoral_upper', 'intraoral_upper', t('القوس العلوي المرسوم (3-3 / 4-4 / 6-6)', 'Traced Maxillary Arch'), { x: 0.45, y: 0.96, w: 4.1, h: 2.92 });
  await addTracedPhotoBox(slideArch, 'intraoral_lower', 'intraoral_lower', t('القوس السفلي المرسوم (3-3 / 4-4 / 6-6)', 'Traced Mandibular Arch'), { x: 0.45, y: 4.04, w: 4.1, h: 2.92 });

  const uOccAna = getLatestAnalysis('photo_analysis', 'intraoral_upper');
  const lOccAna = getLatestAnalysis('photo_analysis', 'intraoral_lower');
  const getOccPair = (key: string) => {
    const um = uOccAna?.metrics.find((x) => x.key === key);
    const lm = lOccAna?.metrics.find((x) => x.key === key);
    if ((!um || um.value === null) && (!lm || lm.value === null)) return null;
    return {
      u: um && um.value !== null ? `${um.value} ${um.unit}` : '—',
      l: lm && lm.value !== null ? `${lm.value} ${lm.unit}` : '—',
    };
  };

  const missingList = fdiEntries.filter((e) => e.status === 'missing').map((e) => `#${e.fdi}`).join(', ') || t('لا يوجد', 'None');
  const cariesRestored = fdiEntries
    .filter((e) => e.status === 'caries' || e.status === 'restored' || e.status === 'extract_planned' || e.status === 'impacted')
    .map((e) => `#${e.fdi} (${isAr ? TOOTH_STATUS_STYLE[e.status].labelAr : TOOTH_STATUS_STYLE[e.status].labelEn})`)
    .slice(0, 5)
    .join(' · ') || t('سليمة سريرياً', 'Intact / Sound');

  const archRows: PptxGenJS.TableRow[] = [
    [
      tc(t('معيار القوس السني', 'Occlusal Arch Parameter'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('القوس العلوي (Maxillary)', 'Maxillary Arch (Upper)'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('القوس السفلي (Mandibular)', 'Mandibular Arch (Lower)'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('شكل القوس وتناظره', 'Arch Form & Symmetry'), formatExamField(io.archFormUpper, isAr), formatExamField(io.archFormLower, isAr)),
    trRow(t('الازدحام / الفراغات السريرية', 'Clinical Crowding / Spacing'), formatExamField(io.crowdingUpper, isAr), formatExamField(io.crowdingLower, isAr)),
    trRow(t('حالة اللثة ومرحلة الإطباق', 'Gingival Health & Stage'), formatExamField(io.gingivalHealth, isAr), formatExamField(io.dentitionStage, isAr)),
    trRow(t('أسنان مفقودة / حالات خاصة', 'Missing / Special Teeth (FDI)'), missingList, cariesRestored),
  ];

  const occMetricKeys: Array<{ key: string; ar: string; en: string }> = [
    { key: 'OCC_INTERCANINE_W', ar: 'العرض بين الأنياب بالصورة (3–3)', en: 'Photo Intercanine Width (3–3)' },
    { key: 'OCC_INTERPREMOLAR_W', ar: 'العرض بين الضواحك بالصورة (4–4)', en: 'Photo Interpremolar Width (4–4)' },
    { key: 'OCC_INTERMOLAR_W', ar: 'العرض بين الأضراس بالصورة (6–6)', en: 'Photo Intermolar Width (6–6)' },
    { key: 'OCC_ARCH_DEPTH', ar: 'عمق القوس الإطباقي بالصورة', en: 'Photo Anterior Arch Depth' },
    { key: 'OCC_ARCH_RATIO', ar: 'مؤشر شكل القوس (3–3 / 6–6 %)', en: 'Arch Form Ratio (3–3 / 6–6 %)' },
    { key: 'OCC_TRANSVERSE_SYMMETRY', ar: 'التناظر العرضي يمين/يسار (%)', en: 'Transverse Asymmetry (%)' },
  ];
  for (const mk of occMetricKeys) {
    const pair = getOccPair(mk.key);
    if (pair) {
      archRows.push(trRow(isAr ? mk.ar : mk.en, pair.u, pair.l));
    }
  }

  slideArch.addTable(archRows, {
    x: 4.75,
    y: 0.96,
    w: 8.13,
    colW: [2.83, 2.65, 2.65],
    fontSize: 9.6,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  // Slide 6C: Sagittal & Frontal Occlusion (Right Buccal / Frontal / Left Buccal + Photo Metrics — PDF Slide 11)
  const slideOcc = pptx.addSlide();
  addHeaderFooter(
    slideOcc,
    t('ثانياً: تحليل الإطباق السهمي والأمامي (الأنياب، الأرحاء، Overjet / Overbite)', 'II. Sagittal & Frontal Occlusal Analysis (Traced Buccal & Frontal Views)'),
    t('تحليل الصور داخل الفم · الإطباق السهمي والأمامي', 'INTRAORAL PHOTO ANALYSIS · OCCLUSION'),
  );

  await addTracedPhotoBox(slideOcc, 'intraoral_right', 'intraoral_right', t('الجانب الأيمن المرسوم', 'Traced Right Buccal'), { x: 0.45, y: 0.94, w: 3.98, h: 2.38 });
  await addTracedPhotoBox(slideOcc, 'intraoral_frontal', 'intraoral_frontal', t('الأمامي المرسوم', 'Traced Frontal'), { x: 4.67, y: 0.94, w: 3.98, h: 2.38 });
  await addTracedPhotoBox(slideOcc, 'intraoral_left', 'intraoral_left', t('الجانب الأيسر المرسوم', 'Traced Left Buccal'), { x: 8.89, y: 0.94, w: 3.98, h: 2.38 });

  const ioFrontAna = getLatestAnalysis('photo_analysis', 'intraoral_frontal');
  const ioRightAna = getLatestAnalysis('photo_analysis', 'intraoral_right');
  const ioLeftAna = getLatestAnalysis('photo_analysis', 'intraoral_left');
  const extraPhotoMetrics = [
    ...(ioFrontAna?.metrics ?? []),
    ...(ioRightAna?.metrics ?? []),
    ...(ioLeftAna?.metrics ?? []),
  ].filter((m) => m.value !== null);

  const occRows: PptxGenJS.TableRow[] = [
    [
      tc(t('العلاقة الإطباقية', 'Occlusal Relationship'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('اليمين / العلوي', 'Right / Maxillary'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('اليسار / السفلي', 'Left / Mandibular'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('علاقة الأرحاء الأولى (Molar Rel.)', 'First Molar Relationship'), formatExamField(io.molarRelRight, isAr), formatExamField(io.molarRelLeft, isAr)),
    trRow(t('علاقة الأنياب (Canine Rel.)', 'Canine Relationship'), formatExamField(io.canineRelRight, isAr), formatExamField(io.canineRelLeft, isAr)),
    trRow(t('البروز الأفقي والعمودي (OJ / OB)', 'Overjet / Overbite'), formatExamField(io.overjetMm, isAr), `${formatExamField(io.overbiteMm, isAr)} · ${formatExamField(io.deepBite, isAr)}`),
    trRow(t('الخطوط المتوسطة والعضة المعكوسة', 'Midlines & Crossbite'), `${formatExamField(io.midlineUpper, isAr)} / ${formatExamField(io.midlineLower, isAr)}`, `${formatExamField(io.crossbite, isAr)} · ${formatExamField(io.openBite, isAr)}`),
  ];

  for (const pm of extraPhotoMetrics.slice(0, 4)) {
    occRows.push(
      trRow(
        isAr ? pm.labelAr : pm.labelEn,
        `${pm.value} ${pm.unit}`,
        `${pm.normRange} · ${pm.interpretation}`,
      ),
    );
  }

  slideOcc.addTable(occRows, {
    x: 0.45,
    y: 3.46,
    w: 12.43,
    colW: [3.63, 4.4, 4.4],
    fontSize: 9.4,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });
}

// ── 7. PANORAMIC X-RAY (OPG) & PALMER QUADRANT DENTAL FORMULA (PDF Slide 12) ──
export async function renderOpgSlide(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    excludeInternalNotes,
    findMedia,
    tc,
    addHeaderFooter,
    addPhotoBox,
  } = ctx;

  const slide = pptx.addSlide();
  addHeaderFooter(
    slide,
    t('أشعة البانوراما (OPG) والمخطط السني الرباعي (Palmer / FDI)', 'Panoramic X-Ray (OPG) & Dental Formula (Palmer Quadrant Cross)'),
    t('الفحوصات الشعاعية · OPG والمخطط السني', 'RADIOGRAPHS · PANORAMIC & DENTAL FORMULA'),
  );

  const opgMedia = findMedia('panoramic_opg');
  await addPhotoBox(
    slide,
    opgMedia,
    opgMedia ? `${opgMedia.title} (${opgMedia.stage} · ${opgMedia.captureDate})` : t('أشعة البانوراما (OPG)', 'Panoramic Radiograph (OPG)'),
    { x: 0.45, y: 0.96, w: 6.75, h: 4.55 },
    true,
  );

  // Right Panel: Palmer / Zsigmondy Cross (8 7 6 5 4 3 2 1 | 1 2 3 4 5 6 7 8) matching PDF Slide 12!
  slide.addShape(pptx.ShapeType.rect, {
    x: 7.4,
    y: 0.96,
    w: 5.48,
    h: 4.55,
    fill: { color: C.white },
    line: { color: C.slate200, width: 1 },
  });
  slide.addText(t('الصيغة السنية الرباعية (الأحمر = مفقود/مخلوع، البرتقالي = مخطط للخلع)', 'Dental Quadrant Formula (Red = Missing/Extracted, Orange = Planned Ext.)'), {
    x: 7.52,
    y: 1.06,
    w: 5.24,
    h: 0.34,
    fontSize: 9.8,
    bold: true,
    color: C.navy,
    fontFace: FONT,
    align: 'center',
  });

  const fdiChart = patient.clinicalExam.fdiChart || {};
  const urFdi = ['18', '17', '16', '15', '14', '13', '12', '11'];
  const ulFdi = ['21', '22', '23', '24', '25', '26', '27', '28'];
  const lrFdi = ['48', '47', '46', '45', '44', '43', '42', '41'];
  const llFdi = ['31', '32', '33', '34', '35', '36', '37', '38'];

  const makePalmerCell = (fdi: string): PptxGenJS.TableCell => {
    const palmerDigit = fdi.slice(1);
    const st: ToothStatus = fdiChart[fdi]?.status || 'present';
    const sty = TOOTH_STATUS_STYLE[st] || TOOTH_STATUS_STYLE.present;
    return tc(`${palmerDigit}\n(${fdi})`, {
      bold: st !== 'present',
      fontSize: 8.2,
      align: 'center',
      valign: 'middle',
      fill: { color: sty.fill },
      color: sty.text,
    });
  };

  const palmerUpperRow: PptxGenJS.TableRow = [
    ...urFdi.map(makePalmerCell),
    tc('│', { bold: true, align: 'center', fill: { color: C.navy }, color: C.orange, fontSize: 10 }),
    ...ulFdi.map(makePalmerCell),
  ];
  const palmerLowerRow: PptxGenJS.TableRow = [
    ...lrFdi.map(makePalmerCell),
    tc('│', { bold: true, align: 'center', fill: { color: C.navy }, color: C.orange, fontSize: 10 }),
    ...llFdi.map(makePalmerCell),
  ];

  slide.addTable([palmerUpperRow, palmerLowerRow], {
    x: 7.52,
    y: 1.48,
    w: 5.24,
    colW: [...Array(8).fill(0.305), 0.36, ...Array(8).fill(0.305)],
    rowH: [0.48, 0.48],
    border: { pt: 0.75, color: C.navy },
  });

  const allEntries = Object.values(fdiChart);
  const groupBy = (st: ToothStatus) => allEntries.filter((x) => x.status === st).map((x) => `#${x.fdi}`);
  const notableLines = [
    groupBy('missing').length > 0 && `• ${t('مفقودة / مخلوعة (Missing):', 'Missing / Extracted:')} ${groupBy('missing').join(', ')}`,
    groupBy('extract_planned').length > 0 && `• ${t('مخططة للخلع (Planned Ext.):', 'Planned Extraction:')} ${groupBy('extract_planned').join(', ')}`,
    groupBy('impacted').length > 0 && `• ${t('منطمرة (Impacted):', 'Impacted Teeth:')} ${groupBy('impacted').join(', ')}`,
    groupBy('unerupted').length > 0 && `• ${t('غير بازغة (Unerupted):', 'Unerupted Teeth:')} ${groupBy('unerupted').join(', ')}`,
    groupBy('caries').length > 0 && `• ${t('تسوس / نخور (Caries):', 'Carious Teeth:')} ${groupBy('caries').join(', ')}`,
    groupBy('restored').length > 0 && `• ${t('مرممة (Restored):', 'Restored Teeth:')} ${groupBy('restored').join(', ')}`,
  ].filter(Boolean) as string[];

  const toothNotes = allEntries
    .filter((x) => x.note?.trim())
    .slice(0, 5)
    .map((x) => `#${x.fdi}: ${x.note.trim()}`);

  slide.addText(
    [
      notableLines.length > 0
        ? notableLines.join('\n')
        : t('• صيغة سنية مكتملة دون فقد أو انطمار مسجل.', '• Complete dentition recorded without missing or impacted teeth.'),
      toothNotes.length > 0 ? `\n${t('ملاحظات الأسنان التفصيلية:', 'Tooth-Specific Notes:')}\n${toothNotes.join('  |  ')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    {
      x: 7.56,
      y: 2.6,
      w: 5.16,
      h: 2.78,
      fontSize: 9.4,
      color: C.slate800,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  // Radiographic OPG Evaluation Box
  const opgFindingsText =
    !excludeInternalNotes && opgMedia?.notes?.trim()
      ? opgMedia.notes
      : t(
          'تقييم أشعة البانوراما: تقييم مستوى العظم السنخي، توازي وطول الجذور، الجيوب الفكية، اللقمتين الفكيتين، ووضعية الأرحاء الثالثة.',
          'Panoramic Evaluation: Alveolar crest height, root morphology & parallelism, maxillary sinuses, condylar symmetry, and third molar status.',
        );

  slide.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 5.66,
    w: 12.43,
    h: 1.32,
    fill: { color: C.white },
    line: { color: C.teal, width: 1 },
  });
  slide.addText(`${t('التقييم الشعاعي للبانوراما (Radiographic Findings):', 'Panoramic Radiographic Evaluation:')}\n${opgFindingsText}`, {
    x: 0.65,
    y: 5.76,
    w: 12.0,
    h: 1.12,
    fontSize: 10.2,
    color: C.slate900,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });
}
