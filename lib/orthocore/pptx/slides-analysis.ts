import PptxGenJS from '../ooxmlPptxWriter';
import { computeBoltonAndSpace, reportableCephMetrics } from '../orthoMath';
import { renderCephalometricTracingImage } from '../canvasTracingRenderer';
import {
  C,
  CEPH_DOMAIN_GROUPS,
  FONT,
  PptxSlideContext,
  formatExamField,
  isMetricOutOfNorm,
} from './theme-and-helpers';

// ── 8. LATERAL CEPHALOGRAM + TRACED CEPHALOMETRIC OVERLAY (PDF Slide 13 + Traced Ceph!) ──
export async function renderCephXraySlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    isAr,
    t,
    anonymize,
    excludeInternalNotes,
    imgCache,
    findMedia,
    tc,
    trRow,
    addHeaderFooter,
    addDataUrlBox,
    addPhotoBox,
    getLatestAnalysis,
  } = ctx;

  const cephAna = getLatestAnalysis('cephalometric');
  const cephMedia = findMedia('lateral_ceph', ['T0', 'T1', 'T2', 'T3'], cephAna?.linkedMediaId);

  // Slide 8A: Clean Lateral Cephalometric X-Ray (matching PDF Slide 13)
  const slideRaw = pptx.addSlide();
  addHeaderFooter(
    slideRaw,
    t('أشعة السيفالومتري الجانبية (Lateral Cephalometric X-Ray)', 'Lateral Cephalometric X-Ray'),
    t('الفحوصات الشعاعية · السيفالومتري', 'RADIOGRAPHS · LATERAL CEPHALOGRAM'),
  );

  await addPhotoBox(
    slideRaw,
    cephMedia,
    cephMedia
      ? `${cephMedia.title} (${cephMedia.stage} · ${cephMedia.captureDate})`
      : t('أشعة السيفالومتري الجانبية', 'Lateral Cephalometric Radiograph'),
    { x: 0.45, y: 0.96, w: 8.5, h: 5.98 },
    true,
  );

  slideRaw.addShape(pptx.ShapeType.rect, {
    x: 9.15,
    y: 0.96,
    w: 3.73,
    h: 5.98,
    fill: { color: C.white },
    line: { color: C.slate200, width: 1 },
  });
  slideRaw.addText(t('بيانات السجل والمعايرة', 'Radiographic Record & Calibration'), {
    x: 9.32,
    y: 1.12,
    w: 3.4,
    h: 0.38,
    fontSize: 11.8,
    bold: true,
    color: C.navy,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });

  const rawDetails = [
    `${t('المرحلة:', 'Stage:')} ${cephMedia?.stage || 'T0'}`,
    `${t('تاريخ التصوير:', 'Capture Date:')} ${cephMedia?.captureDate || '—'}`,
    `${t('المصدر / الجهاز:', 'Imaging Unit:')} ${cephMedia?.source || '—'}`,
    `${t('المعايرة الخطية:', 'Calibration:')} ${cephMedia?.calibration?.isCalibrated ? `${cephMedia.calibration.pixelsPerMm} px/mm` : t('غير معايرة', 'Uncalibrated')}`,
    `${t('عدد المعالم المرسومة:', 'Placed Landmarks:')} ${Object.keys(cephAna?.landmarks || {}).length}`,
    !excludeInternalNotes && cephMedia?.notes ? `\n${t('ملاحظات الأشعة:', 'Radiograph Notes:')}\n${cephMedia.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  slideRaw.addText(rawDetails, {
    x: 9.32,
    y: 1.62,
    w: 3.4,
    h: 5.1,
    fontSize: 10.2,
    color: C.slate800,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });

  // Slide 8B: Full Traced Cephalometric Radiograph with Landmarks, Planes & Tooth Silhouettes!
  const slideTraced = pptx.addSlide();
  addHeaderFooter(
    slideTraced,
    t('الرسم والتتبع السيفالومتري التشريحي (Cephalometric Tracing)', 'Cephalometric Anatomical Tracing & Planes Overlay'),
    t('تحليل السيفالومتري · الصورة المرسومة', 'CEPHALOMETRIC TRACING OVERLAY'),
  );

  const tracedB64 = anonymize ? null : await renderCephalometricTracingImage(cephMedia, cephAna, imgCache, isAr);
  addDataUrlBox(
    slideTraced,
    tracedB64,
    t(
      'التتبع السيفالومتري المرسوم (S-N · FH · ANS-PNS · Go-Me · U1/L1 · E-Line · البروفايل الرخو)',
      'Rendered Cephalometric Tracing (S-N · FH · Palatal · Go-Me · U1/L1 Silhouettes · E-Line · Soft Profile)',
    ),
    { x: 0.45, y: 0.96, w: 7.45, h: 5.98 },
    true,
  );

  // Right Key Summary & Color Legend Card
  const getCephStr = (key: string) => {
    const m = cephAna?.metrics.find((x) => x.key === key);
    return m && m.value !== null ? `${m.value}${m.unit === 'deg' ? '°' : ' mm'} (${m.interpretation})` : '—';
  };

  const keySummaryRows: PptxGenJS.TableRow[] = [
    [
      tc(t('الزاوية / المستوى', 'Key Ceph Metric'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('القيمة والتفسير', 'Value & Reading'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow('SNA', getCephStr('SNA')),
    trRow('SNB', getCephStr('SNB')),
    trRow('ANB', getCephStr('ANB')),
    trRow('Wits (AO–BO)', getCephStr('WITS_MM')),
    trRow('FMA / SN-GoGn', `${getCephStr('FMA').split(' ')[0]} / ${getCephStr('SN_GOGN').split(' ')[0]}`),
    trRow('U1–SN / U1–NA', `${getCephStr('U1_SN').split(' ')[0]} / ${getCephStr('U1_NA_DEG').split(' ')[0]}`),
    trRow('IMPA / L1–NB', `${getCephStr('IMPA').split(' ')[0]} / ${getCephStr('L1_NB_DEG').split(' ')[0]}`),
    trRow('Interincisal', getCephStr('INTERINCISAL')),
    trRow('Upper / Lower E-Line', `${getCephStr('LS_ELINE').split(' ')[0]} / ${getCephStr('LI_ELINE').split(' ')[0]}`),
  ];

  slideTraced.addTable(keySummaryRows, {
    x: 8.1,
    y: 0.96,
    w: 4.78,
    colW: [1.68, 3.1],
    fontSize: 9.3,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  slideTraced.addShape(pptx.ShapeType.rect, {
    x: 8.1,
    y: 5.58,
    w: 4.78,
    h: 1.36,
    fill: { color: C.navyDark },
    line: { color: C.orange, width: 1 },
  });
  slideTraced.addText(
    t(
      'دليل ألوان المستويات المرسومة:\n• الأزرق السماوي: قاعدة الجمجمة (S–N)   • البنفسجي: فرانكفورت (Po–Or)\n• التركواز: المستوى الحنكي (ANS–PNS)   • الوردي: المستوى الفكي (Go–Me)\n• الأصفر: الإطباق والبروفايل   • الأخضر المتقطع: خط التجميل Ricketts E',
      'Tracing Planes Color Legend:\n• Sky Blue: Cranial Base (S–N)   • Violet: Frankfort (Po–Or)\n• Teal: Palatal (ANS–PNS)   • Pink: Mandibular (Go–Me)\n• Coral/Blue Teeth: U1 & L1   • Green Dashed: Ricketts E-Line',
    ),
    {
      x: 8.24,
      y: 5.66,
      w: 4.5,
      h: 1.2,
      fontSize: 8.6,
      color: C.white,
      fontFace: FONT,
      valign: 'middle',
      align: isAr ? 'right' : 'left',
    },
  );
}

// ── 9. CEPHALOMETRIC ANALYSIS TABLE (GROUPED BY AREA OF STUDY — PDF Slide 14) ──
export function renderCephAnalysisSlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    tc,
    addHeaderFooter,
    paginateRows,
  } = ctx;

  const cephAnalyses = patient.analyses.filter((a) => a.analysisType === 'cephalometric');
  const cephT0 = cephAnalyses.find((a) => a.stage === 'T0') || cephAnalyses[0];
  const cephProgress = cephAnalyses.find((a) => a.id !== cephT0?.id);
  const allGroupedRows: PptxGenJS.TableRow[] = [];

  if (cephT0 && cephT0.metrics.length > 0) {
    const usedKeys = new Set<string>();
    for (const grp of CEPH_DOMAIN_GROUPS) {
      const grpMetrics = reportableCephMetrics(cephT0.metrics).filter((m) => grp.keys.includes(m.key));
      for (const m of grpMetrics) {
        usedKeys.add(m.key);
        const dev = isMetricOutOfNorm(m.value, m.normRange);
        const valBg = dev === 'high' ? C.roseBg : dev === 'low' ? C.amberBg : C.white;
        const valColor = dev === 'high' ? C.rose : dev === 'low' ? C.amber : C.slate900;
        const progMetric = cephProgress?.metrics.find((pm) => pm.key === m.key);
        const rowCells: PptxGenJS.TableCell[] = [
          tc(isAr ? grp.labelAr : grp.labelEn, { bold: true, color: C.navy, fill: { color: C.slate100 } }),
          tc(isAr ? m.labelAr : m.labelEn),
          tc(m.normRange || '—', { align: 'center', color: C.slate600 }),
          tc(m.value !== null ? `${m.value} ${m.unit}` : '—', {
            bold: true,
            align: 'center',
            fill: { color: valBg },
            color: valColor,
          }),
        ];
        if (cephProgress) {
          rowCells.push(
            tc(progMetric && progMetric.value !== null ? `${progMetric.value} ${progMetric.unit}` : '—', {
              bold: true,
              align: 'center',
              color: C.teal,
            }),
          );
        }
        rowCells.push(tc(m.interpretation || '—', { color: valColor }));
        allGroupedRows.push(rowCells);
      }
    }
    for (const m of reportableCephMetrics(cephT0.metrics).filter((x) => !usedKeys.has(x.key))) {
      const dev = isMetricOutOfNorm(m.value, m.normRange);
      const valBg = dev === 'high' ? C.roseBg : dev === 'low' ? C.amberBg : C.white;
      const valColor = dev === 'high' ? C.rose : dev === 'low' ? C.amber : C.slate900;
      const progMetric = cephProgress?.metrics.find((pm) => pm.key === m.key);
      const rowCells: PptxGenJS.TableCell[] = [
        tc(t('قياسات إضافية', 'Additional'), { bold: true, fill: { color: C.slate100 } }),
        tc(isAr ? m.labelAr : m.labelEn),
        tc(m.normRange || '—', { align: 'center', color: C.slate600 }),
        tc(m.value !== null ? `${m.value} ${m.unit}` : '—', {
          bold: true,
          align: 'center',
          fill: { color: valBg },
          color: valColor,
        }),
      ];
      if (cephProgress) {
        rowCells.push(
          tc(progMetric && progMetric.value !== null ? `${progMetric.value} ${progMetric.unit}` : '—', {
            bold: true,
            align: 'center',
            color: C.teal,
          }),
        );
      }
      rowCells.push(tc(m.interpretation || '—', { color: valColor }));
      allGroupedRows.push(rowCells);
    }
  }

  const pages = paginateRows(allGroupedRows, 13);
  if (pages.length === 0) {
    const slide = pptx.addSlide();
    addHeaderFooter(
      slide,
      t('جدول التحليل السيفالومتري المصنّف (Cephalometric Analysis)', 'Cephalometric Analysis (Grouped by Area of Study)'),
      t('تحاليل السيفالومتري', 'CEPHALOMETRIC ANALYSIS'),
    );
    slide.addText(t('لا يوجد تحليل سيفالومتري محفوظ لهذه الحالة بعد.', 'No cephalometric analysis saved for this case yet.'), {
      x: 0.6,
      y: 3.0,
      w: 12.1,
      h: 0.8,
      fontSize: 14,
      color: C.slate600,
      align: 'center',
      fontFace: FONT,
    });
  } else {
    pages.forEach((chunk, pIdx) => {
      const slide = pptx.addSlide();
      addHeaderFooter(
        slide,
        `${t('التحليل السيفالومتري الشامل حسب مجال الدراسة', 'Cephalometric Analysis (Area of Study)')}${pages.length > 1 ? ` (${pIdx + 1}/${pages.length})` : ''}`,
        `${cephT0?.templateName || 'Steiner / Tweed / Ricketts / McNamara / Jarabak'}`,
      );

      const headerRow: PptxGenJS.TableRow = [
        tc(t('مجال الدراسة (Area of Study)', 'Area of Study'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('القياس (Measurement)', 'Measurement'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('المعيار (Standard)', 'Standard'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(`${t('القيمة', 'Initial')} (${cephT0?.stage || 'T0'})`, { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        ...(cephProgress
          ? [tc(`${cephProgress.stage}`, { bold: true, align: 'center', fill: { color: C.teal }, color: C.white })]
          : []),
        tc(t('التفسير السريري (Interpretation)', 'Clinical Interpretation'), { bold: true, fill: { color: C.navy }, color: C.white }),
      ];

      slide.addTable([headerRow, ...chunk], {
        x: 0.45,
        y: 0.94,
        w: 12.43,
        colW: cephProgress ? [2.25, 2.85, 1.45, 1.2, 1.15, 3.53] : [2.45, 3.15, 1.55, 1.35, 3.93],
        fontSize: 9.2,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    });
  }
}

// ── 10. COMPLETE DENTAL, CAST, BOLTON, PERMANENT, MIXED & 3D ANALYSES (PDF Slides 15–16+) ──
export async function renderCastBoltonSlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    findMedia,
    tc,
    trRow,
    addHeaderFooter,
    addPhotoBox,
    getLatestAnalysis,
    paginateRows,
  } = ctx;

  const castAna = getLatestAnalysis('cast_bolton');
  const mixedAna = getLatestAnalysis('mixed_dentition');
  const meshAna = getLatestAnalysis('model3d_mesh');
  const cbctAna = getLatestAnalysis('cbct_3d');
  const io = patient.clinicalExam.intraoral;

  // ── Slide 10A: Cast Occlusal Relationship (Right | Parameter | Left — matching PDF Slide 15) ──
  const slideCastRel = pptx.addSlide();
  addHeaderFooter(
    slideCastRel,
    t('تحليل النماذج الجبسية والعلاقات الإطباقية (Cast Occlusal Analysis)', 'Cast Analysis — Bilateral Occlusal Relationships'),
    t('قياسات الأسنان والنماذج · العلاقات الإطباقية', 'CAST MODEL ANALYSIS · OCCLUSAL'),
  );

  await addPhotoBox(slideCastRel, findMedia('intraoral_upper'), t('النموذج / القوس العلوي', 'Maxillary Cast / Arch'), { x: 0.45, y: 0.96, w: 3.9, h: 2.92 });
  await addPhotoBox(slideCastRel, findMedia('intraoral_lower'), t('النموذج / القوس السفلي', 'Mandibular Cast / Arch'), { x: 0.45, y: 4.02, w: 3.9, h: 2.92 });

  const speeMetric = castAna?.metrics.find((m) => m.key === 'CAST_SPEE');
  const ojMetric = castAna?.metrics.find((m) => m.key === 'CAST_OJ');
  const obMetric = castAna?.metrics.find((m) => m.key === 'CAST_OB');

  // Bilateral Right | Parameter | Left Table (matching Page 15 of PDF!)
  const bilateralRows: PptxGenJS.TableRow[] = [
    [
      tc(t('اليمين / العلوي (Right / Upper)', 'Right / Upper'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
      tc(t('المعيار الإطباقي (Parameter)', 'Cast Occlusal Parameter'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
      tc(t('اليسار / السفلي (Left / Lower)', 'Left / Lower'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
    ],
    [
      tc(obMetric?.value !== null && obMetric ? `${obMetric.value} mm` : formatExamField(io.overbiteMm, isAr), { align: 'center' }),
      tc(t('العضة العميقة / التغطية العمودية (Deep Bite / OB)', 'Deep Bite / Overbite'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(formatExamField(io.deepBite, isAr), { align: 'center' }),
    ],
    [
      tc(formatExamField(io.canineRelRight, isAr), { align: 'center', bold: true }),
      tc(t('علاقة الأنياب (Canine Relationship)', 'Canine Relationship'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(formatExamField(io.canineRelLeft, isAr), { align: 'center', bold: true }),
    ],
    [
      tc(formatExamField(io.molarRelRight, isAr), { align: 'center', bold: true }),
      tc(t('علاقة الأرحاء الأولى (Molar Relationship)', 'Molar Relationship'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(formatExamField(io.molarRelLeft, isAr), { align: 'center', bold: true }),
    ],
    [
      tc(speeMetric?.value !== null && speeMetric ? `${speeMetric.value} mm` : formatExamField(io.deepBite, isAr), { align: 'center' }),
      tc(t('قوس سبي (Curve of Spee)', 'Curve of Spee'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(speeMetric?.interpretation || (speeMetric?.value ? `${speeMetric.value} mm` : '—'), { align: 'center' }),
    ],
    [
      tc(formatExamField(io.crossbite, isAr), { align: 'center' }),
      tc(t('العضة المعكوسة الخلفية / الأمامية (Crossbite)', 'Posterior / Anterior Crossbite'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(formatExamField(io.openBite, isAr), { align: 'center' }),
    ],
    [
      tc(ojMetric?.value !== null && ojMetric ? `${ojMetric.value} mm` : formatExamField(io.overjetMm, isAr), { align: 'center', bold: true }),
      tc(t('البروز الأفقي (Overjet)', 'Overjet'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc('Norm: 2 – 3 mm', { align: 'center', color: C.slate600 }),
    ],
    [
      tc(formatExamField(io.crowdingUpper, isAr), { align: 'center' }),
      tc(t('ازدحام / فراغات القوس (Crowding / Spacing)', 'Arch Crowding / Spacing'), { bold: true, align: 'center', fill: { color: C.slate100 } }),
      tc(formatExamField(io.crowdingLower, isAr), { align: 'center' }),
    ],
  ];

  slideCastRel.addTable(bilateralRows, {
    x: 4.55,
    y: 0.96,
    w: 8.33,
    colW: [2.75, 2.83, 2.75],
    fontSize: 9.8,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  // ── Slide 10B: Bolton's Tooth-Size Discrepancy Analysis (matching PDF Slide 16!) ──
  if (castAna?.toothWidths && Object.keys(castAna.toothWidths).length > 0) {
    const slideBolton = pptx.addSlide();
    addHeaderFooter(
      slideBolton,
      t("تحليل بولتون لتناسب أحجام الأسنان (Bolton's Analysis)", "Bolton's Tooth-Size Discrepancy Analysis"),
      t('تحاليل الأسنان الدائمة · بولتون', 'CAST ANALYSIS · BOLTON'),
    );

    const tw = castAna.toothWidths;
    const bolton = computeBoltonAndSpace(
      tw,
      castAna.spaceAvailableUpper ?? null,
      castAna.spaceAvailableLower ?? null,
    );

    const upper12 = ['16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26'];
    const lower12 = ['46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36'];

    const twTable: PptxGenJS.TableRow[] = [
      [
        tc(t('السن العلوي', 'Maxillary 12'), { bold: true, fill: { color: C.navy }, color: C.white }),
        ...upper12.map((f) =>
          tc(`#${f}`, {
            bold: true,
            align: 'center',
            fill: { color: ['13', '12', '11', '21', '22', '23'].includes(f) ? C.teal : C.navy },
            color: C.white,
          }),
        ),
        tc(t('المجموع', 'Sum'), { bold: true, align: 'center', fill: { color: C.orange }, color: C.navy }),
      ],
      [
        tc(t('العرض (مم)', 'Width (mm)'), { bold: true, fill: { color: C.slate100 } }),
        ...upper12.map((f) => tc(tw[f] ? String(tw[f]) : '—', { align: 'center', bold: ['13', '12', '11', '21', '22', '23'].includes(f) })),
        tc(`${bolton.u12 ?? '—'}`, { bold: true, align: 'center', fill: { color: C.orangeBg }, color: C.navy }),
      ],
      [
        tc(t('السن السفلي', 'Mandibular 12'), { bold: true, fill: { color: C.navy }, color: C.white }),
        ...lower12.map((f) =>
          tc(`#${f}`, {
            bold: true,
            align: 'center',
            fill: { color: ['43', '42', '41', '31', '32', '33'].includes(f) ? C.teal : C.navy },
            color: C.white,
          }),
        ),
        tc(t('المجموع', 'Sum'), { bold: true, align: 'center', fill: { color: C.orange }, color: C.navy }),
      ],
      [
        tc(t('العرض (مم)', 'Width (mm)'), { bold: true, fill: { color: C.slate100 } }),
        ...lower12.map((f) => tc(tw[f] ? String(tw[f]) : '—', { align: 'center', bold: ['43', '42', '41', '31', '32', '33'].includes(f) })),
        tc(`${bolton.l12 ?? '—'}`, { bold: true, align: 'center', fill: { color: C.orangeBg }, color: C.navy }),
      ],
    ];

    slideBolton.addTable(twTable, {
      x: 0.45,
      y: 0.95,
      w: 12.43,
      colW: [1.55, ...Array(12).fill(9.98 / 12), 0.9],
      fontSize: 9.2,
      fontFace: FONT,
      color: C.slate900,
      fill: { color: C.white },
      border: { pt: 0.5, color: C.slate200 },
    });

    const idealL6 = bolton.u6 !== null ? Number(((bolton.u6 * 77.2) / 100).toFixed(2)) : null;
    const idealU6 = bolton.l6 !== null ? Number(((bolton.l6 * 100) / 77.2).toFixed(2)) : null;
    const antStepEquation =
      bolton.anteriorRatio !== null && bolton.u6 !== null && bolton.l6 !== null && bolton.anteriorExcess !== null
        ? bolton.anteriorRatio > 77.2
          ? `${t('المثالي للسفلي 6', 'Ideal Mand. 6')} = (${bolton.u6} × 77.2) / 100 = ${idealL6} mm\n${t('الزيادة الأمامية السفلية (Mandibular Anterior Excess)', 'Mandibular Anterior Excess')} = ${bolton.l6} − ${idealL6} = +${bolton.anteriorExcess} mm`
          : `${t('المثالي للعلوي 6', 'Ideal Max. 6')} = (${bolton.l6} × 100) / 77.2 = ${idealU6} mm\n${t('الزيادة الأمامية العلوية (Maxillary Anterior Excess)', 'Maxillary Anterior Excess')} = ${bolton.u6} − ${idealU6} = +${bolton.anteriorExcess} mm`
        : t('بيانات ناقصة — لا يمكن حساب الزيادة الأمامية', 'Incomplete tooth widths — anterior excess unavailable');

    const idealL12 = bolton.u12 !== null ? Number(((bolton.u12 * 91.3) / 100).toFixed(2)) : null;
    const idealU12 = bolton.l12 !== null ? Number(((bolton.l12 * 100) / 91.3).toFixed(2)) : null;
    const ovStepEquation =
      bolton.overallRatio !== null && bolton.u12 !== null && bolton.l12 !== null && bolton.overallExcess !== null
        ? bolton.overallRatio > 91.3
          ? `${t('المثالي للسفلي 12', 'Ideal Mand. 12')} = (${bolton.u12} × 91.3) / 100 = ${idealL12} mm\n${t('الزيادة الكلية السفلية (Mandibular Overall Excess)', 'Mandibular Overall Excess')} = ${bolton.l12} − ${idealL12} = +${bolton.overallExcess} mm`
          : `${t('المثالي للعلوي 12', 'Ideal Max. 12')} = (${bolton.l12} × 100) / 91.3 = ${idealU12} mm\n${t('الزيادة الكلية العلوية (Maxillary Overall Excess)', 'Maxillary Overall Excess')} = ${bolton.u12} − ${idealU12} = +${bolton.overallExcess} mm`
        : t('بيانات ناقصة — لا يمكن حساب الزيادة الكلية', 'Incomplete tooth widths — overall excess unavailable');

    slideBolton.addShape(pptx.ShapeType.rect, {
      x: 0.45,
      y: 3.05,
      w: 6.05,
      h: 3.9,
      fill: { color: C.white },
      line: { color: C.navy, width: 1.4 },
    });
    slideBolton.addText(
      `${t('نسبة بولتون الأمامية (Anterior Ratio — 6 Teeth)', 'Anterior Bolton Analysis (Canine to Canine)')}\n\n` +
        `• Maxillary 6 (13–23): ${['13', '12', '11', '21', '22', '23'].map((k) => tw[k] ?? '—').join(' + ')} = ${bolton.u6 ?? '—'} mm\n` +
        `• Mandibular 6 (43–33): ${['43', '42', '41', '31', '32', '33'].map((k) => tw[k] ?? '—').join(' + ')} = ${bolton.l6 ?? '—'} mm\n` +
        `• Anterior Ratio = (${bolton.l6 ?? '—'} / ${bolton.u6 ?? '—'}) × 100 = ${bolton.anteriorRatio ?? '—'}%  (Norm: 77.2% ± 1.65%)\n\n` +
        `${antStepEquation}`,
      {
        x: 0.65,
        y: 3.2,
        w: 5.65,
        h: 3.55,
        fontSize: 10.2,
        color: C.slate900,
        fontFace: FONT,
        valign: 'top',
        align: isAr ? 'right' : 'left',
      },
    );

    slideBolton.addShape(pptx.ShapeType.rect, {
      x: 6.83,
      y: 3.05,
      w: 6.05,
      h: 3.9,
      fill: { color: C.white },
      line: { color: C.teal, width: 1.4 },
    });
    slideBolton.addText(
      `${t('نسبة بولتون الكلية (Overall Ratio — 12 Teeth) والمسافة', 'Overall Bolton Analysis (12 Teeth) & Arch Space')}\n\n` +
        `• Sum Maxillary 12 (16–26) = ${bolton.u12 ?? '—'} mm   |   Sum Mandibular 12 (46–36) = ${bolton.l12 ?? '—'} mm\n` +
        `• Overall Ratio = (${bolton.l12 ?? '—'} / ${bolton.u12 ?? '—'}) × 100 = ${bolton.overallRatio ?? '—'}%  (Norm: 91.3% ± 1.91%)\n` +
        `${ovStepEquation}\n\n` +
        `• ${t('فارق المسافة العلوي (Arch Perimeter 5–5):', 'Upper Arch Discrepancy (5–5):')} ${castAna.spaceAvailableUpper ?? '—'} − ${bolton.u10 ?? '—'} = ${bolton.upperDiscrepancy ?? '—'} mm\n` +
        `• ${t('فارق المسافة السفلي (Carey 5–5):', 'Lower Carey Discrepancy (5–5):')} ${castAna.spaceAvailableLower ?? '—'} − ${bolton.l10 ?? '—'} = ${bolton.lowerDiscrepancy ?? '—'} mm`,
      {
        x: 7.03,
        y: 3.2,
        w: 5.65,
        h: 3.55,
        fontSize: 10.0,
        color: C.slate900,
        fontFace: FONT,
        valign: 'top',
        align: isAr ? 'right' : 'left',
      },
    );
  }

  // ── Slide 10C: Complete Permanent Dentition Cast Analyses (Pont, Linder-Harth, Korkhaus, Ashley-Howe, Little, Peck, Carey) ──
  if (castAna && castAna.metrics.length > 0) {
    const permRows: PptxGenJS.TableRow[] = castAna.metrics.map((m) => {
      const dev = isMetricOutOfNorm(m.value, m.normRange);
      const col = dev === 'high' ? C.rose : dev === 'low' ? C.amber : C.slate900;
      const bg = dev === 'high' ? C.roseBg : dev === 'low' ? C.amberBg : C.white;
      return [
        tc(isAr ? m.labelAr : m.labelEn, { bold: true, color: C.navy }),
        tc(m.formulaDesc || '—', { color: C.slate600 }),
        tc(m.normRange || '—', { align: 'center', color: C.slate600 }),
        tc(m.value !== null ? `${m.value} ${m.unit}` : '—', { bold: true, align: 'center', fill: { color: bg }, color: col }),
        tc(m.interpretation || '—', { color: col }),
      ];
    });

    const permChunks = paginateRows(permRows, 12);
    permChunks.forEach((chunk, cIdx) => {
      const sPerm = pptx.addSlide();
      addHeaderFooter(
        sPerm,
        `${t('تحاليل الأسنان الدائمة والنماذج التفصيلية (Permanent Cast Suite)', 'Comprehensive Permanent Dentition Model Analyses')}${permChunks.length > 1 ? ` (${cIdx + 1}/${permChunks.length})` : ''}`,
        'Bolton · Carey · Pont · Linder-Harth · Korkhaus · Ashley-Howe · Little · Peck & Peck',
      );
      const head: PptxGenJS.TableRow = [
        tc(t('التحليل / المؤشر', 'Model Analysis / Index'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('المعادلة / الأساس العلمي', 'Formula / Reference'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('المعيار', 'Standard'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('القيمة', 'Measured'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('التفسير والخطة السريرية', 'Clinical Interpretation'), { bold: true, fill: { color: C.navy }, color: C.white }),
      ];
      sPerm.addTable([head, ...chunk], {
        x: 0.45,
        y: 0.95,
        w: 12.43,
        colW: [3.05, 2.75, 1.55, 1.35, 3.73],
        fontSize: 9.1,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    });
  }

  // ── Slide 10D: Complete Mixed Dentition Analyses Suite (Space Available, Moyers, Tanaka-Johnston, Huckaba, Nance, Hixon-Oldfather, Staley-Kerber, Leeway) ──
  if (mixedAna && mixedAna.metrics.length > 0) {
    const mixedRows: PptxGenJS.TableRow[] = mixedAna.metrics.map((m) => {
      const isDeficit = typeof m.value === 'number' && m.value < 0 && m.key.includes('DISC');
      return [
        tc(isAr ? m.labelAr : m.labelEn, { bold: true, color: C.navy }),
        tc(m.formulaDesc || '—', { color: C.slate600 }),
        tc(m.normRange || '—', { align: 'center', color: C.slate600 }),
        tc(m.value !== null ? `${m.value} ${m.unit}` : '—', {
          bold: true,
          align: 'center',
          fill: { color: isDeficit ? C.roseBg : C.emeraldBg },
          color: isDeficit ? C.rose : C.emerald,
        }),
        tc(m.interpretation || '—', { color: isDeficit ? C.rose : C.slate900 }),
      ];
    });

    const mixedChunks = paginateRows(mixedRows, 12);
    mixedChunks.forEach((chunk, mIdx) => {
      const sMix = pptx.addSlide();
      addHeaderFooter(
        sMix,
        `${t('تحاليل الإطباق المختلط الشاملة (Mixed Dentition Analyses)', 'Mixed Dentition Space & Radiographic Prediction Suite')}${mixedChunks.length > 1 ? ` (${mIdx + 1}/${mixedChunks.length})` : ''}`,
        'Space Available · Moyers · Tanaka-Johnston · Huckaba · Nance · Hixon-Oldfather · Staley-Kerber · Leeway',
      );
      const head: PptxGenJS.TableRow = [
        tc(t('تحليل الإطباق المختلط', 'Mixed Dentition Method'), { bold: true, fill: { color: C.teal }, color: C.white }),
        tc(t('المعادلة / المرجع', 'Formula / Quadrants'), { bold: true, fill: { color: C.teal }, color: C.white }),
        tc(t('المتوقع / المرجع', 'Predicted / Norm'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
        tc(t('القيمة / الفرق', 'Result / Disc.'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
        tc(t('الاستنتاج السريري', 'Clinical Interpretation'), { bold: true, fill: { color: C.teal }, color: C.white }),
      ];
      sMix.addTable([head, ...chunk], {
        x: 0.45,
        y: 0.95,
        w: 12.43,
        colW: [3.15, 2.75, 1.85, 1.3, 3.38],
        fontSize: 9.0,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    });
  }

  // ── Slide 10E: 3D Digital Scanner & CBCT 3D Measurements (if present) ──
  if (meshAna?.scannerMetrics?.length || cbctAna?.cbctFindings?.measurements?.length) {
    const s3d = pptx.addSlide();
    addHeaderFooter(
      s3d,
      t('قياسات النماذج الرقمية ثلاثية الأبعاد والأشعة المقطعية (3D / CBCT)', '3D Digital Model Scanner & CBCT Volumetric Measurements'),
      t('التحاليل الرقمية ثلاثية الأبعاد', '3D SCANNER & CBCT ANALYSES'),
    );
    const rows3d: PptxGenJS.TableRow[] = [
      [
        tc(t('المصدر', 'Modality'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('القياس', 'Measurement'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('القيمة', 'Value'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('المستوى / التفاصيل', 'Plane / Notes'), { bold: true, fill: { color: C.navy }, color: C.white }),
      ],
      ...(meshAna?.scannerMetrics ?? []).map((sm) =>
        trRow(t('الماسح 3D', '3D Mesh Scanner'), isAr ? sm.labelAr : sm.labelEn, `${sm.value} ${sm.unit}`, meshAna?.templateName || 'STL/OBJ'),
      ),
      ...(cbctAna?.cbctFindings?.measurements ?? []).map((cm) =>
        trRow(`CBCT (${cm.plane})`, cm.label, `${cm.value} ${cm.unit}`, `${cm.kind} · ${cbctAna?.cbctFindings?.region || ''}`),
      ),
    ];
    s3d.addTable(rows3d.slice(0, 13), {
      x: 0.45,
      y: 0.96,
      w: 12.43,
      colW: [2.2, 4.5, 1.8, 3.93],
      fontSize: 9.6,
      fontFace: FONT,
      color: C.slate900,
      fill: { color: C.white },
      border: { pt: 0.5, color: C.slate200 },
    });
  }
}
