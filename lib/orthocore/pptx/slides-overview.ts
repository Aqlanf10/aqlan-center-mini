import PptxGenJS from '../ooxmlPptxWriter';
import {
  C,
  FONT,
  PptxSlideContext,
  clinicTodayYmd,
  formatTriState,
} from './theme-and-helpers';

// ── 1. COVER SLIDE (PDF Slide 1) ──────────────────────────────────────────
export function renderCoverSlide(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    anonymize,
    finality,
    clinicTitle,
    patientNameDisplay,
    ageStr,
    sexStr,
    stageLabel,
    incrementSlideCounter,
  } = ctx;

  incrementSlideCounter();
  const slide = pptx.addSlide();
  slide.background = { color: C.navy };
  slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.28, h: 7.5, fill: { color: C.orange } });
  slide.addShape(pptx.ShapeType.rect, { x: 0.28, y: 0, w: 0.1, h: 7.5, fill: { color: C.teal } });

  slide.addText(clinicTitle.toUpperCase(), {
    x: 0.9,
    y: 0.85,
    w: 11.5,
    h: 0.4,
    fontSize: 13,
    bold: true,
    color: C.orange,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });

  slide.addText(
    t('عرض الحالة السريرية لتقويم الأسنان', 'CLINICAL ORTHODONTIC CASE PRESENTATION'),
    {
      x: 0.9,
      y: 1.4,
      w: 11.5,
      h: 1.05,
      fontSize: 31,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );

  slide.addText(
    t(
      'المقابلة · الفحص السريري · تحليل الصور والأشعة المرسومة · تحاليل السيفالو والأسنان · قائمة المشكلات · الخطة والبيوميكانيك · الجلسات',
      'Interview · Clinical Exam · Traced Photo & Ceph Analyses · Dental & Cast Suite · Problem List · Treatment Plan & Biomechanics · Progress',
    ),
    {
      x: 0.9,
      y: 2.45,
      w: 11.5,
      h: 0.45,
      fontSize: 12.2,
      color: C.tealLight,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );

  slide.addShape(pptx.ShapeType.rect, {
    x: 0.9,
    y: 3.25,
    w: 11.5,
    h: 2.4,
    fill: { color: C.navyDark },
    line: { color: C.teal, width: 1.5 },
  });

  slide.addText(patientNameDisplay, {
    x: 1.25,
    y: 3.5,
    w: 10.8,
    h: 0.55,
    fontSize: 24,
    bold: true,
    color: C.white,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });

  const metaLine = [
    `${t('رقم الملف', 'Case ID')}: ${patient.caseNumber}`,
    `${t('العمر / الجنس', 'Age / Sex')}: ${ageStr} / ${sexStr}`,
    `${t('المرحلة الحالية', 'Stage')}: ${stageLabel}`,
  ].join('    |    ');

  // Explicit Draft vs Official Final status banner on cover slide
  slide.addShape(pptx.ShapeType.rect, {
    x: 0.9,
    y: 5.95,
    w: 11.5,
    h: 0.45,
    fill: { color: finality.isOfficialFinal ? C.emerald : C.amber },
  });
  slide.addText(
    `${isAr ? finality.bannerAr : finality.bannerEn}${anonymize ? `  |  ${t('عرض مجهّل بدون صور', 'ANONYMIZED — NO MEDIA')}` : ''}`,
    {
      x: 1.05,
      y: 6.02,
      w: 11.2,
      h: 0.3,
      fontSize: 10.5,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );

  slide.addText(metaLine, {
    x: 1.25,
    y: 4.15,
    w: 10.8,
    h: 0.35,
    fontSize: 12,
    color: C.slate400,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });

  const diagSummary = [
    patient.diagnosis.skeletalClass && `${t('الهيكلي', 'Skeletal')}: ${patient.diagnosis.skeletalClass}`,
    patient.diagnosis.dentalClass && `${t('السني', 'Dental')}: ${patient.diagnosis.dentalClass}`,
    patient.diagnosis.verticalPattern && `${t('العمودي', 'Vertical')}: ${patient.diagnosis.verticalPattern}`,
  ]
    .filter(Boolean)
    .join('   ·   ');

  if (diagSummary) {
    slide.addText(diagSummary, {
      x: 1.25,
      y: 4.68,
      w: 10.8,
      h: 0.45,
      fontSize: 11.5,
      bold: true,
      color: C.orange,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    });
  }

  slide.addText(
    `${t('مقدّم الحالة / الطبيب المعالج', 'Presenter / Attending Orthodontist')}: ${patient.assignedDoctor}     ·     ${t('تاريخ العرض', 'Date')}: ${clinicTodayYmd()}`,
    {
      x: 0.9,
      y: 6.35,
      w: 11.5,
      h: 0.4,
      fontSize: 12,
      color: C.slate200,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );
}

// ── 2. I. INTERVIEW & QUESTIONNAIRE (PDF Slide 2) ─────────────────────────
export function renderInterviewSlide(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    anonymize,
    patientNameDisplay,
    ageStr,
    sexStr,
    stageLabel,
    tc,
    trRow,
    addHeaderFooter,
  } = ctx;

  const slide = pptx.addSlide();
  addHeaderFooter(
    slide,
    t('أولاً: المقابلة السريرية واستبيان المريض (Interview)', 'I. Interview & Patient Questionnaire'),
    t('القسم الأول · التاريخ الطبي والسني', 'SECTION I · INTERVIEW & HISTORY'),
  );

  slide.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 0.96,
    w: 12.43,
    h: 0.68,
    fill: { color: C.white },
    line: { color: C.slate200, width: 1 },
  });
  slide.addText(
    `${t('اسم المريض', 'Name')}: ${patientNameDisplay}    |    ${t('العمر / الجنس', 'Age / Sex')}: ${ageStr} / ${sexStr}    |    ${t('تاريخ الميلاد', 'DOB')}: ${anonymize ? '—' : patient.dateOfBirth || '—'}    |    ${t('الإحالة', 'Referral')}: ${anonymize ? '—' : patient.referralSource || '—'}`,
    {
      x: 0.65,
      y: 1.1,
      w: 12.0,
      h: 0.4,
      fontSize: 11,
      bold: true,
      color: C.navy,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );

  slide.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 1.8,
    w: 4.5,
    h: 5.12,
    fill: { color: C.tealBg },
    line: { color: C.teal, width: 1.2 },
  });
  slide.addText(t('الشكوى الرئيسية (Chief Complaint)', 'Chief Complaint (Patient Words)'), {
    x: 0.65,
    y: 1.96,
    w: 4.1,
    h: 0.35,
    fontSize: 12,
    bold: true,
    color: C.teal,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });
  slide.addText(`"${patient.chiefComplaintPatientWords || '—'}"`, {
    x: 0.65,
    y: 2.38,
    w: 4.1,
    h: 1.9,
    fontSize: 12,
    italic: true,
    color: C.slate900,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });

  slide.addShape(pptx.ShapeType.line, { x: 0.65, y: 4.42, w: 4.1, h: 0, line: { color: C.tealLight, width: 1 } });
  slide.addText(t('توقعات المريض ودافعه للعلاج', 'Patient Expectations & Motivation'), {
    x: 0.65,
    y: 4.56,
    w: 4.1,
    h: 0.35,
    fontSize: 11.5,
    bold: true,
    color: C.navy,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });
  slide.addText(patient.patientExpectations || '—', {
    x: 0.65,
    y: 4.95,
    w: 4.1,
    h: 1.8,
    fontSize: 10.8,
    color: C.slate800,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });

  const q = patient.questionnaire;
  const qRows: PptxGenJS.TableRow[] = [
    [
      tc(t('المحور السريري', 'Interview Domain'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('التفاصيل المسجلة', 'Recorded History'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('التاريخ الطبي العام (Medical History)', 'Medical History'), formatTriState(q.medicalHistory, isAr)),
    trRow(t('التاريخ السني (Dental History)', 'Dental History'), formatTriState(q.dentalHistory, isAr)),
    trRow(t('الأدوية الحالية (Medications)', 'Current Medications'), formatTriState(q.medications, isAr)),
    trRow(t('الحساسية الدوائية / المعدنية (Allergies)', 'Allergies (Latex / Nickel / Meds)'), formatTriState(q.allergies, isAr)),
    trRow(t('علاج تقويمي سابق / عائلي', 'Previous / Family Orthodontics'), formatTriState(q.previousOrtho, isAr)),
    trRow(t('العادات الفموية (Oral Habits)', 'Oral Habits'), formatTriState(q.oralHabits, isAr)),
    trRow(t('الوظيفة والمفصل الصدغي (TMJ / Function)', 'Functional & TMJ History'), formatTriState(q.functionalComplaints, isAr)),
    ...q.customFields.slice(0, 2).map((cf) => trRow(isAr ? cf.labelAr : cf.labelEn, formatTriState(cf.field, isAr))),
  ];

  slide.addTable(qRows, {
    x: 5.15,
    y: 1.8,
    w: 7.73,
    colW: [2.85, 4.88],
    fontSize: 10.2,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });
}

// ── 3. INITIAL DIAGNOSTIC RECORDS MONTAGE (PDF Slide 3) ───────────────────
export async function renderMontageSlide(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    patientNameDisplay,
    ageStr,
    sexStr,
    findMedia,
    addHeaderFooter,
    addPhotoBox,
  } = ctx;

  const slide = pptx.addSlide();
  addHeaderFooter(
    slide,
    t('مجمع السجلات الفوتوغرافية الأولية (Pre-Treatment Montage T0)', 'Initial Clinical Photographs Montage (Pre-Treatment T0)'),
    t('السجلات التشخيصية · الترتيب القياسي', 'INITIAL RECORDS MONTAGE'),
  );

  const eoFrontal = findMedia('extraoral_frontal');
  const eoSmile = findMedia('extraoral_smile');
  const eoProfile = findMedia('extraoral_profile');
  const ioUpper = findMedia('intraoral_upper');
  const ioLower = findMedia('intraoral_lower');
  const ioRight = findMedia('intraoral_right');
  const ioFront = findMedia('intraoral_frontal');
  const ioLeft = findMedia('intraoral_left');

  // Top Row: Frontal Rest | Frontal Smile | Lateral Profile + Case Plaque (matching PDF Slide 3)
  await addPhotoBox(slide, eoFrontal, t('وجهي أمامي (Frontal)', 'Frontal at Rest'), { x: 0.45, y: 0.96, w: 2.95, h: 2.78 });
  await addPhotoBox(slide, eoSmile, t('الابتسامة (Smile)', 'Frontal Smile'), { x: 3.55, y: 0.96, w: 2.95, h: 2.78 });
  await addPhotoBox(slide, eoProfile, t('بروفايل جانبي (Profile)', 'Lateral Profile'), { x: 6.65, y: 0.96, w: 2.95, h: 2.78 });

  slide.addShape(pptx.ShapeType.rect, {
    x: 9.75,
    y: 0.96,
    w: 3.13,
    h: 2.78,
    fill: { color: C.navy },
    line: { color: C.orange, width: 1.5 },
  });
  slide.addText(
    `${patientNameDisplay}\n${ageStr} · ${sexStr}\n${patient.caseNumber}\n\n${t('الطبيب المعالج:', 'Clinician:')}\n${patient.assignedDoctor}\n\n${patient.diagnosis.skeletalClass || ''}\n${patient.diagnosis.dentalClass || ''}`,
    {
      x: 9.92,
      y: 1.08,
      w: 2.8,
      h: 2.54,
      fontSize: 10,
      color: C.white,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  // Bottom Row: Right Buccal | Frontal Occlusion | Left Buccal | Upper Occlusal | Lower Occlusal
  const ioW = 2.38;
  const gap = 0.13;
  const startX = 0.45;
  await addPhotoBox(slide, ioRight, t('جانبي أيمن (Right)', 'Right Buccal'), { x: startX, y: 3.9, w: ioW, h: 3.04 });
  await addPhotoBox(slide, ioFront, t('أمامي (Frontal)', 'Intraoral Frontal'), { x: startX + (ioW + gap) * 1, y: 3.9, w: ioW, h: 3.04 });
  await addPhotoBox(slide, ioLeft, t('جانبي أيسر (Left)', 'Left Buccal'), { x: startX + (ioW + gap) * 2, y: 3.9, w: ioW, h: 3.04 });
  await addPhotoBox(slide, ioUpper, t('إطباقي علوي (Upper)', 'Maxillary Occlusal'), { x: startX + (ioW + gap) * 3, y: 3.9, w: ioW, h: 3.04 });
  await addPhotoBox(slide, ioLower, t('إطباقي سفلي (Lower)', 'Mandibular Occlusal'), { x: startX + (ioW + gap) * 4, y: 3.9, w: ioW, h: 3.04 });
}
