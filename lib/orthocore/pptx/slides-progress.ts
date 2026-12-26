import PptxGenJS from '../ooxmlPptxWriter';
import { MediaRecord, TreatmentSession } from '../types';
import { VIEW_TYPE_LABELS } from '../translations';
import {
  C,
  FONT,
  PptxSlideContext,
  ordinalEn,
} from './theme-and-helpers';

// ── 15. SEQUENTIAL SESSION PHOTOS, PROCEDURES & DEBONDING (EXACT CONFERENCE 5-PHOTO LAYOUT — PDF Slides 25–42!) ──
export async function renderAdjustmentsSlides(ctx: PptxSlideContext): Promise<void> {
  const {
    pptx,
    patient,
    isAr,
    t,
    excludeInternalNotes,
    tc,
    addHeaderFooter,
    addPhotoBox,
    paginateRows,
  } = ctx;

  const sortedSessions = [...patient.sessions].sort((a, b) => a.visitNumber - b.visitNumber);

  if (sortedSessions.length === 0) {
    const slide = pptx.addSlide();
    addHeaderFooter(
      slide,
      t('سجل الجلسات والشدات المتسلسلة (Sequential Adjustments)', 'Sequential Adjustments & Clinical Progress'),
      t('متابعة الجلسات العلاجية', 'SEQUENTIAL ADJUSTMENTS'),
    );
    slide.addText(t('لا توجد جلسات علاجية مسجلة حتى الآن.', 'No treatment adjustment sessions recorded yet.'), {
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
    // 15A: Chronological Master Summary Table covering ALL visits & procedures
    const sesRows: PptxGenJS.TableRow[] = sortedSessions.map((ses) => [
      tc(`#${ses.visitNumber}`, { bold: true, align: 'center' }),
      tc(ses.date, { align: 'center' }),
      tc(ses.orthoPhase || ses.visitType, { align: 'center', bold: true, color: C.teal }),
      tc(`U: ${ses.archwireUpper || '—'}\nL: ${ses.archwireLower || '—'}`),
      tc(
        [
          ses.proceduresDone,
          ses.activationDetails && `(${ses.activationDetails})`,
          ses.elasticsInstructed && `[Elastics: ${ses.elasticsInstructed}]`,
          !excludeInternalNotes && ses.progressNotes ? `• ${ses.progressNotes}` : '',
        ]
          .filter(Boolean)
          .join('\n') || '—',
      ),
      tc(`${ses.photoIds.length} ${t('صور', 'photos')}\n(${ses.cooperationLevel})`, { align: 'center' }),
    ]);

    const sesChunks = paginateRows(sesRows, 7);
    sesChunks.forEach((chunk, idx) => {
      const slide = pptx.addSlide();
      addHeaderFooter(
        slide,
        `${t('سجل الجلسات والإجراءات المتسلسل الكامل', 'Chronological Adjustments & Procedures Log')}${sesChunks.length > 1 ? ` (${idx + 1}/${sesChunks.length})` : ''}`,
        t('ملخص كافة الزيارات والإجراءات', 'COMPLETE SESSIONS LOG'),
      );
      const head: PptxGenJS.TableRow = [
        tc('#', { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('التاريخ', 'Date'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('المرحلة', 'Phase'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('الأسلاك (علوي / سفلي)', 'Archwires (U / L)'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('الإجراءات المنفذة والتنشيط والمطاطات', 'Procedures Done, Activation & Elastics'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('الصور / التعاون', 'Photos / Coop.'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
      ];
      slide.addTable([head, ...chunk], {
        x: 0.45,
        y: 0.96,
        w: 12.43,
        colW: [0.55, 1.25, 1.2, 2.35, 5.83, 1.25],
        fontSize: 9.0,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    });

    // 15B: Dedicated Individual Slide per Session (EXACT 5-Photo Conference Layout from PDF Pages 25–42!)
    let routineCounter = 0;
    for (const ses of sortedSessions) {
      // Resolve session photos across all patient.media so session photos are ALWAYS rendered!
      const rawVisitPhotos = ses.photoIds
        .map((pid) => patient.media.find((m) => m.id === pid))
        .filter((m): m is MediaRecord => Boolean(m));

      if (rawVisitPhotos.length === 0 && sortedSessions.length > 6) {
        // Text-only sessions are already documented in the chronological table above when there are many visits
        continue;
      }

      if (ses.visitType !== 'bonding' && ses.visitType !== 'debond') {
        routineCounter++;
      }

      const visitHeading =
        ses.visitType === 'bonding'
          ? t(`تركيب الأجهزة والحاصرات (Strap-Up) — ${ses.date}`, `Strap-Up (Appliance Bonding) — ${ses.date}`)
          : ses.visitType === 'debond'
          ? t(`إزالة الأجهزة وإنهاء العلاج (Debonding) — ${ses.date}`, `Debonding & Completion — ${ses.date}`)
          : t(`متابعة الشدّة رقم ${routineCounter} (الزيارة #${ses.visitNumber}) — ${ses.date}`, `${ordinalEn(routineCounter)} Adjustment (Visit #${ses.visitNumber}) — ${ses.date}`);

      const phaseSubtitle =
        ses.orthoPhase === 'aligning'
          ? t('المرحلة 1: الرصف والتسوية', 'Stage 1: Leveling and Alignment')
          : ses.orthoPhase === 'working'
          ? t('المرحلة 2: العمل وإغلاق المسافات', 'Stage 2: Space Closure & Working Phase')
          : ses.orthoPhase === 'finishing'
          ? t('المرحلة 3: الإنهاء الدقيق', 'Stage 3: Finishing & Detailing')
          : ses.orthoPhase === 'retention'
          ? t('مرحلة التثبيت', 'Retention Phase')
          : `${t('زيارة', 'Visit')} #${ses.visitNumber}`;

      const vSlide = pptx.addSlide();
      addHeaderFooter(vSlide, visitHeading, phaseSubtitle);

      const buildProcedureSummary = (s: TreatmentSession) =>
        [
          `${phaseSubtitle}  ·  ${s.date}`,
          `\n• ${t('القوس العلوي (Upper arch):', 'Upper arch:')} ${s.archwireUpper || '—'}`,
          `• ${t('القوس السفلي (Lower arch):', 'Lower arch:')} ${s.archwireLower || '—'}`,
          s.alignerStage ? `• ${t('مرحلة القالب:', 'Aligner:')} ${s.alignerStage}` : '',
          `\n• ${t('الإجراءات المنفذة:', 'Procedures:')}\n  ${s.proceduresDone || '—'}`,
          s.activationDetails ? `• ${t('التنشيط:', 'Activation:')} ${s.activationDetails}` : '',
          s.elasticsInstructed ? `• ${t('المطاطات:', 'Elastics:')} ${s.elasticsInstructed}` : '',
          s.auxiliariesUsed?.length ? `• ${t('مساعدات:', 'Auxiliaries:')} ${s.auxiliariesUsed.join(', ')}` : '',
          !excludeInternalNotes && s.progressNotes ? `• ${t('ملاحظات:', 'Notes:')} ${s.progressNotes}` : '',
          s.nextVisitPlan ? `• ${t('القادم:', 'Next:')} ${s.nextVisitPlan}` : '',
        ]
          .filter(Boolean)
          .join('\n');

      // Sort/assign photos into exact conference slots: Right Buccal, Frontal, Left Buccal (Top) + Upper Occlusal, Lower Occlusal (Bottom)
      const usedIds = new Set<string>();
      const takeByView = (vt: string): MediaRecord | undefined => {
        const found = rawVisitPhotos.find((m) => m.viewType === vt && !usedIds.has(m.id));
        if (found) usedIds.add(found.id);
        return found;
      };
      const pRight = takeByView('intraoral_right');
      const pFront = takeByView('intraoral_frontal') || takeByView('extraoral_smile');
      const pLeft = takeByView('intraoral_left');
      const pUpper = takeByView('intraoral_upper');
      const pLower = takeByView('intraoral_lower');
      const leftovers = rawVisitPhotos.filter((m) => !usedIds.has(m.id));

      if (rawVisitPhotos.length >= 4) {
        // EXACT 5-PHOTO ACADEMIC CONFERENCE LAYOUT (matching PDF Slides 25–42!)
        const slotTop1 = pRight || leftovers.shift();
        const slotTop2 = pFront || leftovers.shift();
        const slotTop3 = pLeft || leftovers.shift();
        const slotBotLeft = pUpper || leftovers.shift();
        const slotBotRight = pLower || leftovers.shift();

        const getCap = (m: MediaRecord | undefined, defAr: string, defEn: string) =>
          m && VIEW_TYPE_LABELS[m.viewType]
            ? isAr
              ? VIEW_TYPE_LABELS[m.viewType].ar
              : VIEW_TYPE_LABELS[m.viewType].en
            : t(defAr, defEn);

        // Top Row: 3 Intraoral Photos (Right | Frontal | Left)
        await addPhotoBox(vSlide, slotTop1, getCap(slotTop1, 'الجانب الأيمن', 'Right Buccal'), { x: 0.45, y: 0.94, w: 3.98, h: 2.86 });
        await addPhotoBox(vSlide, slotTop2, getCap(slotTop2, 'الأمامي', 'Frontal Occlusion'), { x: 4.67, y: 0.94, w: 3.98, h: 2.86 });
        await addPhotoBox(vSlide, slotTop3, getCap(slotTop3, 'الجانب الأيسر', 'Left Buccal'), { x: 8.89, y: 0.94, w: 3.98, h: 2.86 });

        // Bottom-Left: Upper Occlusal
        if (slotBotLeft) {
          await addPhotoBox(vSlide, slotBotLeft, getCap(slotBotLeft, 'القوس العلوي', 'Upper Occlusal'), { x: 0.45, y: 3.96, w: 3.72, h: 3.04 });
        }

        // Bottom-Center: Clinical Procedure & Archwire Card (Right between Upper & Lower Occlusal, just like the PDF!)
        const centerX = slotBotLeft ? 4.32 : 0.45;
        const centerW = slotBotLeft && slotBotRight ? 4.69 : slotBotLeft || slotBotRight ? 8.56 : 12.43;
        vSlide.addShape(pptx.ShapeType.rect, {
          x: centerX,
          y: 3.96,
          w: centerW,
          h: 3.04,
          fill: { color: C.white },
          line: { color: C.teal, width: 1.4 },
        });
        vSlide.addText(buildProcedureSummary(ses), {
          x: centerX + 0.16,
          y: 4.04,
          w: centerW - 0.32,
          h: 2.88,
          fontSize: 9.1,
          color: C.slate900,
          fontFace: FONT,
          valign: 'top',
          align: isAr ? 'right' : 'left',
        });

        // Bottom-Right: Lower Occlusal
        if (slotBotRight) {
          await addPhotoBox(vSlide, slotBotRight, getCap(slotBotRight, 'القوس السفلي', 'Lower Occlusal'), { x: 9.16, y: 3.96, w: 3.72, h: 3.04 });
        }
      } else {
        // Clean Split Layout for 0–3 Session Photos
        vSlide.addShape(pptx.ShapeType.rect, {
          x: 0.45,
          y: 0.96,
          w: rawVisitPhotos.length === 0 ? 12.43 : 4.35,
          h: 5.98,
          fill: { color: C.white },
          line: { color: C.teal, width: 1.4 },
        });
        vSlide.addText(buildProcedureSummary(ses), {
          x: 0.65,
          y: 1.12,
          w: rawVisitPhotos.length === 0 ? 12.0 : 3.95,
          h: 5.65,
          fontSize: 10.2,
          color: C.slate900,
          fontFace: FONT,
          valign: 'top',
          align: isAr ? 'right' : 'left',
        });

        if (rawVisitPhotos.length === 1) {
          const m = rawVisitPhotos[0];
          const lbl = VIEW_TYPE_LABELS[m.viewType] ? (isAr ? VIEW_TYPE_LABELS[m.viewType].ar : VIEW_TYPE_LABELS[m.viewType].en) : m.title;
          await addPhotoBox(vSlide, m, lbl, { x: 5.0, y: 0.96, w: 7.88, h: 5.98 });
        } else if (rawVisitPhotos.length === 2) {
          for (let pi = 0; pi < 2; pi++) {
            const m = rawVisitPhotos[pi];
            const lbl = VIEW_TYPE_LABELS[m.viewType] ? (isAr ? VIEW_TYPE_LABELS[m.viewType].ar : VIEW_TYPE_LABELS[m.viewType].en) : m.title;
            await addPhotoBox(vSlide, m, lbl, { x: 5.0 + pi * 4.0, y: 1.25, w: 3.88, h: 5.3 });
          }
        } else if (rawVisitPhotos.length === 3) {
          for (let pi = 0; pi < 2; pi++) {
            const m = rawVisitPhotos[pi];
            const lbl = VIEW_TYPE_LABELS[m.viewType] ? (isAr ? VIEW_TYPE_LABELS[m.viewType].ar : VIEW_TYPE_LABELS[m.viewType].en) : m.title;
            await addPhotoBox(vSlide, m, lbl, { x: 5.0 + pi * 4.0, y: 0.96, w: 3.88, h: 2.9 });
          }
          const m3 = rawVisitPhotos[2];
          const lbl3 = VIEW_TYPE_LABELS[m3.viewType] ? (isAr ? VIEW_TYPE_LABELS[m3.viewType].ar : VIEW_TYPE_LABELS[m3.viewType].en) : m3.title;
          await addPhotoBox(vSlide, m3, lbl3, { x: 6.95, y: 4.02, w: 4.0, h: 2.92 });
        }
      }
    }
  }
}

// ── 16. OUTCOMES, RETENTION PROTOCOL & CLOSING ("THANK YOU" — PDF Slide 43) ──
export function renderRetentionClosingSlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    excludeInternalNotes,
    clinicTitle,
    incrementSlideCounter,
    tc,
    trRow,
    addHeaderFooter,
  } = ctx;

  const slide = pptx.addSlide();
  addHeaderFooter(
    slide,
    t('بروتوكول التثبيت والنتائج النهائية وجدول المتابعة', 'Treatment Outcomes, Retention Protocol & Follow-Up'),
    t('التثبيت والنتائج النهائية', 'OUTCOMES & RETENTION'),
  );

  const ret = patient.retention;
  const retRows: PptxGenJS.TableRow[] = [
    [
      tc(t('بند التثبيت والنتائج', 'Retention & Outcome Parameter'), { bold: true, fill: { color: C.navy }, color: C.white }),
      tc(t('التفاصيل المعتمدة', 'Approved Protocol / Record'), { bold: true, fill: { color: C.navy }, color: C.white }),
    ],
    trRow(t('تاريخ إزالة الأجهزة (Debond Date)', 'Debonding Date'), ret.debondDate || '—'),
    trRow(t('المثبت العلوي (Upper Retainer)', 'Maxillary Retainer'), ret.upperRetainerType || '—'),
    trRow(t('المثبت السفلي (Lower Retainer)', 'Mandibular Retainer'), ret.lowerRetainerType || '—'),
    trRow(t('تاريخ التسليم وبروتوكول الارتداء', 'Delivery Date & Wear Protocol'), `${ret.deliveryDate || '—'}  |  ${ret.wearProtocol || '—'}`),
    trRow(t('النتائج النهائية مقارنة بالأهداف', 'Final Outcomes vs. Objectives'), ret.finalOutcomeVsGoals || t('قيد المتابعة نحو تحقيق كافة الأهداف المخططة', 'Active progress toward planned clinical objectives')),
  ];

  if (!excludeInternalNotes && ret.postTreatmentChanges?.trim()) {
    retRows.push(trRow(t('ملاحظات الاستقرار ما بعد العلاج', 'Post-Treatment Stability Notes'), ret.postTreatmentChanges));
  }

  slide.addTable(retRows, {
    x: 0.45,
    y: 0.98,
    w: 12.43,
    colW: [3.6, 8.83],
    fontSize: 10.2,
    fontFace: FONT,
    color: C.slate900,
    fill: { color: C.white },
    border: { pt: 0.5, color: C.slate200 },
    valign: 'middle',
  });

  if (ret.followUpSchedule.length > 0) {
    const fuRows: PptxGenJS.TableRow[] = [
      [
        tc(t('فترة المتابعة', 'Follow-Up Interval'), { bold: true, fill: { color: C.teal }, color: C.white }),
        tc(t('التاريخ المستحق', 'Due Date'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
        tc(t('الحالة', 'Status'), { bold: true, align: 'center', fill: { color: C.teal }, color: C.white }),
        tc(t('ملاحظات الفحص', 'Notes'), { bold: true, fill: { color: C.teal }, color: C.white }),
      ],
      ...ret.followUpSchedule.slice(0, 4).map((fu) =>
        trRow(fu.intervalLabel, fu.dueDate, fu.status, excludeInternalNotes ? '—' : fu.notes || '—'),
      ),
    ];
    slide.addTable(fuRows, {
      x: 0.45,
      y: 4.75,
      w: 12.43,
      colW: [3.0, 2.0, 1.8, 5.63],
      fontSize: 9.6,
      fontFace: FONT,
      color: C.slate900,
      fill: { color: C.white },
      border: { pt: 0.5, color: C.slate200 },
    });
  }

  // Closing Conference Slide (matching PDF Slide 43)
  incrementSlideCounter();
  const closing = pptx.addSlide();
  closing.background = { color: C.navy };
  closing.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 0.2, fill: { color: C.orange } });
  closing.addShape(pptx.ShapeType.rect, { x: 0, y: 7.3, w: 13.333, h: 0.2, fill: { color: C.teal } });

  closing.addText(
    t('شكراً لحسن استماعكم', 'THANK YOU FOR LISTENING'),
    {
      x: 0.8,
      y: 2.3,
      w: 11.73,
      h: 1.0,
      fontSize: 38,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: 'center',
    },
  );
  closing.addText(
    `${clinicTitle}\n${patient.assignedDoctor}  ·  ${patient.caseNumber}`,
    {
      x: 0.8,
      y: 3.6,
      w: 11.73,
      h: 1.0,
      fontSize: 15,
      color: C.tealLight,
      fontFace: FONT,
      align: 'center',
    },
  );
}
