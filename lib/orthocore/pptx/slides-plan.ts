import PptxGenJS from '../ooxmlPptxWriter';
import { TreatmentGoal } from '../types';
import {
  C,
  CATEGORY_LABELS,
  FONT,
  PptxSlideContext,
  synthesizePlanForProblem,
} from './theme-and-helpers';

// ── 11. FORMAL DIAGNOSIS & COMPLETE PROBLEM LIST (PDF Slide 17) ───────────
export function renderDiagnosisSlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    syncedProblems,
    tc,
    addHeaderFooter,
    paginateRows,
  } = ctx;

  const diag = patient.diagnosis;
  const probRows: PptxGenJS.TableRow[] = syncedProblems.map((p, idx) => {
    const catMeta = CATEGORY_LABELS[p.category] || CATEGORY_LABELS.other;
    const prioColor = p.priority === 'high' ? C.rose : p.priority === 'medium' ? C.amber : C.slate600;
    const evidenceStr = p.evidenceLinks.map((e) => e.label).join(' · ');
    return [
      tc(String(idx + 1), { bold: true, align: 'center' }),
      tc(isAr ? catMeta.ar : catMeta.en, { bold: true, align: 'center', fill: { color: catMeta.bg }, color: catMeta.color }),
      tc(p.title, { bold: true }),
      tc([p.description, evidenceStr].filter(Boolean).join(' — ') || '—'),
      tc(p.priority.toUpperCase(), { bold: true, align: 'center', color: prioColor }),
    ];
  });

  const firstPageCap = 6;
  const restPageCap = 11;
  const firstChunk = probRows.slice(0, firstPageCap);
  const restChunks = paginateRows(probRows.slice(firstPageCap), restPageCap);
  const allProblemPages = [firstChunk, ...restChunks];

  allProblemPages.forEach((chunk, pIdx) => {
    const slide = pptx.addSlide();
    addHeaderFooter(
      slide,
      `${t('التشخيص السريري الشامل وقائمة المشكلات', 'Formal Diagnosis & Complete Problem List')}${allProblemPages.length > 1 ? ` (${pIdx + 1}/${allProblemPages.length})` : ''}`,
      t('التشخيص وقائمة المشكلات', 'DIAGNOSIS & PROBLEM LIST'),
    );

    let tableStartY = 0.96;
    if (pIdx === 0) {
      const cards = [
        { label: t('التصنيف الهيكلي (Skeletal)', 'Skeletal Classification'), val: diag.skeletalClass || '—', border: C.rose },
        { label: t('التصنيف السني (Angle Dental)', 'Dental Malocclusion'), val: diag.dentalClass || '—', border: C.teal },
        { label: t('النمط العمودي (Vertical)', 'Vertical Growth Pattern'), val: diag.verticalPattern || '—', border: C.orange },
      ];
      cards.forEach((cItem, cIdx) => {
        const cx = 0.45 + cIdx * 4.22;
        slide.addShape(pptx.ShapeType.rect, {
          x: cx,
          y: 0.94,
          w: 3.98,
          h: 0.84,
          fill: { color: C.white },
          line: { color: cItem.border, width: 1.5 },
        });
        slide.addText(cItem.label, { x: cx + 0.12, y: 0.99, w: 3.74, h: 0.24, fontSize: 8.8, bold: true, color: C.slate600, fontFace: FONT, align: isAr ? 'right' : 'left' });
        slide.addText(cItem.val, { x: cx + 0.12, y: 1.25, w: 3.74, h: 0.44, fontSize: 10.6, bold: true, color: C.navy, fontFace: FONT, align: isAr ? 'right' : 'left' });
      });

      slide.addShape(pptx.ShapeType.rect, {
        x: 0.45,
        y: 1.9,
        w: 12.43,
        h: 1.06,
        fill: { color: C.tealBg },
        line: { color: C.teal, width: 1.2 },
      });
      const fullDiagNarrative = [diag.clinicalInterpretation, diag.objectiveFindingsSummary].filter(Boolean).join('  |  ') || '—';
      slide.addText(`${t('ملخص التشخيص السريري (DIAGNOSIS):', 'FORMAL CLINICAL DIAGNOSIS:')}\n${fullDiagNarrative}`, {
        x: 0.62,
        y: 1.97,
        w: 12.1,
        h: 0.92,
        fontSize: 9.8,
        color: C.slate900,
        fontFace: FONT,
        valign: 'top',
        align: isAr ? 'right' : 'left',
      });
      tableStartY = 3.08;
    }

    if (chunk.length > 0) {
      const headRow: PptxGenJS.TableRow = [
        tc('#', { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('الفئة', 'Category'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
        tc(t('المشكلة المسجلة / المستخرجة', 'Problem Statement'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('الوصف والدليل التشخيصي', 'Clinical Evidence & Findings'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('الأولوية', 'Priority'), { bold: true, align: 'center', fill: { color: C.navy }, color: C.white }),
      ];
      slide.addTable([headRow, ...chunk], {
        x: 0.45,
        y: tableStartY,
        w: 12.43,
        colW: [0.5, 1.35, 4.25, 5.28, 1.05],
        fontSize: 9.1,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    }
  });
}

// ── 12. NUMBERED TREATMENT OBJECTIVES (PDF Slide 18) ──────────────────────
export function renderObjectivesSlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    syncedProblems,
    addHeaderFooter,
    paginateRows,
  } = ctx;

  const goals = patient.treatmentPlan.goals;
  const coreObjectives: Array<{ title: string; detail: string }> = [
    ...goals.map((g) => ({
      title: g.title,
      detail: [
        g.targetMetric && `${t('المؤشر المستهدف', 'Target')}: ${g.targetMetric}`,
        g.executionStage && `${t('المرحلة', 'Stage')}: ${g.executionStage}`,
      ]
        .filter(Boolean)
        .join('   |   '),
    })),
  ];

  // Ensure comprehensive conference objectives covering Facial, Smile, Skeletal/Dental Class I, OJ/OB & Retention
  const stdAdditions = [
    {
      check: /profile|بروفايل|شفاه|lip/i,
      title: t('الحفاظ على توازن البروفايل الوجهي أو تحسينه مع دعم طبيعي للشفاه', 'Maintain or improve facial profile balance & harmonious lip support'),
      detail: t('تجنب الإرجاع المفرط أو البروز غير المرغوب للقواطع', 'Controlled incisor torque and anteroposterior lip posture'),
    },
    {
      check: /smile|ابتسام|midline|خط متوسط/i,
      title: t('تحسين جمالية قوس الابتسامة ومطابقة الخطوط المتوسطة السنية مع الوجه', 'Improve smile esthetics & align dental midlines with facial midline'),
      detail: t('قوس ابتسامة متناغم مع الشفة السفلى وامتلاء عرضي متوازن', 'Consonant smile arc & symmetric transverse buccal display'),
    },
    {
      check: /molar|canine|class i|أرحاء|أنياب|صنف أول/i,
      title: t('تحقيق علاقة أنياب وأرحاء صنف أول (Class I) ثنائية الجانب', 'Achieve bilateral Class I Molar and Canine relationships'),
      detail: t('تواشج حدبي مستقر وإرشاد نابي وظيفي دون تداخلات', 'Solid cusp-embrasure interdigitation & canine guidance'),
    },
    {
      check: /overjet|overbite|بروز|عميق|تغطية/i,
      title: t('تحقيق بروز أفقي (Overjet) وتغطية عمودية (Overbite) ضمن الحدود المثالية', 'Establish ideal Overjet (2–3 mm) and Overbite (20–30%)'),
      detail: t('تسطيح قوس سبي وتأمين إرشاد قاطعي أمامي سليم', 'Level Curve of Spee & establish functional anterior guidance'),
    },
    {
      check: /retent|تثبيت|استقرار|stabil/i,
      title: t('توازي الجذور شعاعياً وتحقيق استقرار طويل الأمد ببروتوكول التثبيت', 'Achieve radiographic root parallelism & long-term post-treatment stability'),
      detail: `${t('المثبتات المخططة:', 'Retention:')} ${patient.retention.upperRetainerType || '—'} / ${patient.retention.lowerRetainerType || '—'}`,
    },
  ];

  const combinedText = coreObjectives.map((o) => o.title).join(' ');
  for (const add of stdAdditions) {
    if (!add.check.test(combinedText)) {
      coreObjectives.push({ title: add.title, detail: add.detail });
    }
  }

  const objChunks = paginateRows(coreObjectives, 7);
  objChunks.forEach((chunk, pageIdx) => {
    const slide = pptx.addSlide();
    addHeaderFooter(
      slide,
      `${t('الأهداف العلاجية المرقّمة (Treatment Objectives)', 'Treatment Objectives')}${objChunks.length > 1 ? ` (${pageIdx + 1}/${objChunks.length})` : ''}`,
      t('الأهداف العلاجية', 'TREATMENT OBJECTIVES'),
    );

    chunk.forEach((item, idx) => {
      const globalNum = pageIdx * 7 + idx + 1;
      const yPos = 1.0 + idx * 0.84;
      slide.addShape(pptx.ShapeType.rect, {
        x: 0.45,
        y: yPos,
        w: 12.43,
        h: 0.72,
        fill: { color: C.white },
        line: { color: C.slate200, width: 1 },
      });
      slide.addShape(pptx.ShapeType.rect, {
        x: isAr ? 12.18 : 0.45,
        y: yPos,
        w: 0.7,
        h: 0.72,
        fill: { color: C.teal },
      });
      slide.addText(String(globalNum), {
        x: isAr ? 12.18 : 0.45,
        y: yPos + 0.14,
        w: 0.7,
        h: 0.44,
        fontSize: 15,
        bold: true,
        color: C.white,
        align: 'center',
        fontFace: FONT,
      });
      slide.addText(item.title, {
        x: isAr ? 0.65 : 1.32,
        y: item.detail ? yPos + 0.08 : yPos + 0.19,
        w: 10.7,
        h: 0.34,
        fontSize: 11.5,
        bold: true,
        color: C.navy,
        fontFace: FONT,
        align: isAr ? 'right' : 'left',
      });
      if (item.detail) {
        slide.addText(item.detail, {
          x: isAr ? 0.65 : 1.32,
          y: yPos + 0.41,
          w: 10.7,
          h: 0.24,
          fontSize: 9.2,
          color: C.slate600,
          fontFace: FONT,
          align: isAr ? 'right' : 'left',
        });
      }
    });
  });
}

// ── 13. COMPLETE TREATMENT PLAN MATRIX — EVERY PROBLEM MAPPED! (PDF Slides 19–20) ──
export function renderPlanMatrixSlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    syncedProblems,
    tc,
    addHeaderFooter,
    paginateRows,
  } = ctx;

  const plan = patient.treatmentPlan;
  const goalsByProbId = new Map<string, TreatmentGoal[]>();
  for (const g of plan.goals) {
    const list = goalsByProbId.get(g.problemId) || [];
    list.push(g);
    goalsByProbId.set(g.problemId, list);
  }

  const usedGoalIds = new Set<string>();
  const allMatrixRows: PptxGenJS.TableRow[] = [];

  // Guarantee a dedicated row for EVERY SINGLE active problem in syncedProblems!
  syncedProblems.forEach((prob, pIdx) => {
    const linkedGoals = goalsByProbId.get(prob.id) || [];
    const catMeta = CATEGORY_LABELS[prob.category] || CATEGORY_LABELS.other;
    if (linkedGoals.length > 0) {
      linkedGoals.forEach((lg) => {
        usedGoalIds.add(lg.id);
        allMatrixRows.push([
          tc(`${pIdx + 1}. ${prob.title}`, { bold: true, color: C.navy, fill: { color: catMeta.bg } }),
          tc(`${lg.title}${lg.targetMetric ? `\n(${lg.targetMetric})` : ''}`),
          tc(`${lg.plannedProcedure || '—'}${lg.executionStage ? `\n[${lg.executionStage}]` : ''}`),
        ]);
      });
    } else {
      const synth = synthesizePlanForProblem(prob, plan.mechanotherapy, isAr);
      allMatrixRows.push([
        tc(`${pIdx + 1}. ${prob.title}`, { bold: true, color: C.navy, fill: { color: catMeta.bg } }),
        tc(synth.planText),
        tc(synth.strategyText),
      ]);
    }
  });

  // Include any extra standalone TreatmentGoals whose problemId wasn't in syncedProblems
  for (const g of plan.goals) {
    if (!usedGoalIds.has(g.id)) {
      allMatrixRows.push([
        tc(g.problemId || t('هدف علاجي إضافي', 'Additional Clinical Goal'), { bold: true, color: C.navy }),
        tc(`${g.title}${g.targetMetric ? ` (${g.targetMetric})` : ''}`),
        tc(`${g.plannedProcedure || '—'}${g.executionStage ? ` [${g.executionStage}]` : ''}`),
      ]);
    }
  }

  const matrixPages = paginateRows(allMatrixRows, 6);
  const totalMatrixSlides = Math.max(1, matrixPages.length);

  for (let mIdx = 0; mIdx < totalMatrixSlides; mIdx++) {
    const slide = pptx.addSlide();
    const isLastPage = mIdx === totalMatrixSlides - 1;
    addHeaderFooter(
      slide,
      `${t('مصفوفة خطة العلاج والاستراتيجيات لكل مشكلة', 'Treatment Plan & Clinical Strategies Matrix')}${totalMatrixSlides > 1 ? ` (${mIdx + 1}/${totalMatrixSlides})` : ''}`,
      t('المشكلة ← الهدف العلاجي ← الاستراتيجية البيوميكانيكية', 'PROBLEM LIST → TREATMENT PLAN → STRATEGIES'),
    );

    const chunk = matrixPages[mIdx] || [];
    if (chunk.length > 0) {
      const head: PptxGenJS.TableRow = [
        tc(t('قائمة المشاكل (Problem List)', 'Problem List'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('خطة العلاج والهدف (Treatment Plan)', 'Treatment Plan / Goal'), { bold: true, fill: { color: C.navy }, color: C.white }),
        tc(t('الاستراتيجيات والبيوميكانيك (Strategies)', 'Clinical Strategies & Biomechanics'), { bold: true, fill: { color: C.navy }, color: C.white }),
      ];
      slide.addTable([head, ...chunk], {
        x: 0.45,
        y: 0.94,
        w: 12.43,
        colW: [3.65, 4.05, 4.73],
        fontSize: 9.2,
        fontFace: FONT,
        color: C.slate900,
        fill: { color: C.white },
        border: { pt: 0.5, color: C.slate200 },
        valign: 'middle',
      });
    }

    if (isLastPage) {
      const selectedAlt = plan.alternatives.find((a) => a.isSelected);
      const otherAlts = plan.alternatives.filter((a) => !a.isSelected).map((a) => a.title).join('  |  ');
      slide.addShape(pptx.ShapeType.rect, {
        x: 0.45,
        y: 5.75,
        w: 12.43,
        h: 1.24,
        fill: { color: C.tealBg },
        line: { color: C.teal, width: 1.2 },
      });
      slide.addText(
        [
          `${t('الخطة المعتمدة:', 'Approved Treatment Plan:')} ${selectedAlt ? selectedAlt.title : t('الخطة الأساسية الشاملة', 'Comprehensive Orthodontic Plan')}   ·   ${t('المدة التقديرية:', 'Est. Duration:')} ${plan.estimatedDurationMonths ?? '—'} ${t('شهراً', 'months')}`,
          selectedAlt?.rationale ? `${t('التعليل السريري:', 'Clinical Rationale:')} ${selectedAlt.rationale}` : '',
          otherAlts ? `${t('البدائل التي نوقشت:', 'Alternatives Considered:')} ${otherAlts}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        {
          x: 0.65,
          y: 5.83,
          w: 12.0,
          h: 1.08,
          fontSize: 9.4,
          color: C.slate900,
          fontFace: FONT,
          valign: 'top',
          align: isAr ? 'right' : 'left',
        },
      );
    }
  }
}

// ── 14. DETAILED BIOMECHANICS & MECHANOTHERAPY (3 CONFERENCE SLIDES — PDF Slides 21–24) ──
export function renderMechanotherapySlides(ctx: PptxSlideContext): void {
  const {
    pptx,
    patient,
    isAr,
    t,
    excludeInternalNotes,
    tc,
    addHeaderFooter,
  } = ctx;

  const mech = patient.treatmentPlan.mechanotherapy;
  const phases = patient.treatmentPlan.phases;
  const fdiEntries = Object.values(patient.clinicalExam.fdiChart || {});
  const plannedExtractions = fdiEntries.filter((e) => e.status === 'extract_planned').map((e) => `#${e.fdi}`);

  const uWires = mech.wireSequenceUpper?.length ? mech.wireSequenceUpper : mech.wireSequence;
  const lWires = mech.wireSequenceLower?.length ? mech.wireSequenceLower : mech.wireSequence;

  const secondaryNames = (mech.secondaryAppliances ?? []).map(
    (sa) => `${isAr ? sa.nameAr : sa.nameEn} (${sa.arch}) — ${sa.activationProtocol || sa.status}`,
  );
  const auxNames = [
    ...(mech.auxiliaryItems ?? []).map(
      (ax) => `${isAr ? ax.nameAr : ax.nameEn}${ax.site ? ` @ ${ax.site}` : ''}${ax.spec ? ` [${ax.spec}]` : ''}`,
    ),
    ...mech.auxiliaries,
  ];

  // ── Slide 14A: Case Prep / Extractions, Anchorage, Strap-Up & Stage 1 Leveling & Alignment (PDF Slide 21) ──
  const sBio1 = pptx.addSlide();
  addHeaderFooter(
    sBio1,
    t('البيوميكانيك والميكانيكا العلاجية (1/3): التجهيز، الارتكاز، والمرحلة الأولى', 'Mechanotherapy & Biomechanics (1/3) — Strap-Up, Anchorage & Leveling'),
    t('بروتوكول البيوميكانيك · التجهيز والرصف', 'BIOMECHANICS · STRAP-UP & STAGE 1'),
  );

  // Left Card: Extractions/Referrals, Anchorage & Strap-Up
  sBio1.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 0.96,
    w: 5.95,
    h: 5.98,
    fill: { color: C.white },
    line: { color: C.navy, width: 1.4 },
  });
  sBio1.addShape(pptx.ShapeType.rect, { x: 0.45, y: 0.96, w: 5.95, h: 0.48, fill: { color: C.navy } });
  sBio1.addText(t('التجهيز والارتكاز وتركيب الحاصرات (STRAP-UP & ANCHORAGE)', 'CASE PREP, ANCHORAGE & STRAP-UP'), {
    x: 0.6,
    y: 1.02,
    w: 5.65,
    h: 0.36,
    fontSize: 10.5,
    bold: true,
    color: C.white,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });

  const strapUpBody = [
    `• ${t('الإحالات / الخلع العلاجي:', 'Referrals & Extractions:')} ${
      plannedExtractions.length > 0
        ? `${t('خلع تقويمي مخطط لـ', 'Planned extraction of')} ${plannedExtractions.join(', ')}`
        : patient.treatmentPlan.referrals.join(' · ') || t('خطة بدون خلع (Non-extraction / Space management)', 'Non-extraction / Conservative arch management')
    }`,
    `\n• ${t('خطة الارتكاز البيوميكانيكي (ANCHORAGE):', 'ANCHORAGE PLAN:')}\n  ${mech.anchoragePlan || '—'}`,
    `\n• ${t('نظام الحاصرات والأنابيب (STRAP-UP):', 'STRAP-UP SPECIFICATION:')}\n  - ${t('الوصفة والشق:', 'Prescription & Slot:')} ${mech.bracketSlot || mech.bracketPrescription || '0.022" MBT'}\n  - ${t('الأقواس:', 'Arches:')} ${mech.arches || 'Upper & Lower Complete Bonding (7–7 / 6–6)'}`,
    secondaryNames.length > 0 ? `\n• ${t('الأجهزة الثانوية المساندة:', 'Secondary Appliances:')}\n  - ${secondaryNames.join('\n  - ')}` : '',
    auxNames.length > 0 ? `\n• ${t('الوسائل المساعدة والزرعات (TADs / Auxiliaries):', 'Auxiliaries & TADs:')}\n  - ${auxNames.slice(0, 4).join('\n  - ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  sBio1.addText(strapUpBody, {
    x: 0.65,
    y: 1.56,
    w: 5.55,
    h: 5.2,
    fontSize: 9.8,
    color: C.slate900,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });

  // Right Card: Stage 1 Leveling & Alignment (Upper arch & Lower arch)
  sBio1.addShape(pptx.ShapeType.rect, {
    x: 6.65,
    y: 0.96,
    w: 6.23,
    h: 5.98,
    fill: { color: C.white },
    line: { color: C.teal, width: 1.4 },
  });
  sBio1.addShape(pptx.ShapeType.rect, { x: 6.65, y: 0.96, w: 6.23, h: 0.48, fill: { color: C.teal } });
  sBio1.addText(
    phases[0]?.name || t('المرحلة الأولى: الرصف والتسوية (LEVELLING & ALIGNMENT)', 'STAGE 1: LEVELING AND ALIGNMENT'),
    {
      x: 6.8,
      y: 1.02,
      w: 5.9,
      h: 0.36,
      fontSize: 10.5,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );

  const levelWiresU = uWires.slice(0, Math.max(2, Math.ceil(uWires.length * 0.5))).join('  →  ') || '0.012 / 0.014 NiTi  →  0.016 NiTi  →  0.016×0.022 NiTi';
  const levelWiresL = lWires.slice(0, Math.max(2, Math.ceil(lWires.length * 0.5))).join('  →  ') || '0.012 / 0.014 NiTi  →  0.016 NiTi  →  0.016×0.022 NiTi';

  const stage1Body = [
    `${t('الأهداف المرحلية:', 'Stage Objectives:')}\n${phases[0]?.objectives || t('إلغاء الدورانات، فك التراكب الأولي، تنسيق القوسين، والبدء بتسطيح قوس سبي بقوى خفيفة مستمرة.', 'Derotation, initial decrowding, arch coordination, and initial Curve of Spee leveling with light continuous forces.')}`,
    `\n• ${t('القوس العلوي (Upper Arch):', 'Upper Arch:')}\n  - ${t('تسلسل الأسلاك:', 'Wire Progression:')} ${levelWiresU}\n  - ${t('الميكانيكا:', 'Biomechanics:')} ${t('ربط تدريجي للأسنان المنزاحة، ربط خلفي Figure-8 لحفظ الارتكاز، وثني النهايات الوحشية (Cinch-back) لمنع البروز الأمامي.', 'Progressive engagement of displaced teeth, posterior Figure-8 laceback/tie-back as indicated, and distal cinch-back.')}`,
    `\n• ${t('القوس السفلي (Lower Arch):', 'Lower Arch:')}\n  - ${t('تسلسل الأسلاك:', 'Wire Progression:')} ${levelWiresL}\n  - ${t('الميكانيكا:', 'Biomechanics:')} ${t('تسوية الحواف القاطعة، البدء بتسطيح قوس سبي، ورفع العضة عند وجود تداخل إطباقي أمامي مع الحاصرات.', 'Leveling incisal edges, progressive Curve of Spee leveling, and bite disclusion if deep overbite impinges on lower brackets.')}`,
  ].join('\n');

  sBio1.addText(stage1Body, {
    x: 6.85,
    y: 1.56,
    w: 5.83,
    h: 5.2,
    fontSize: 9.8,
    color: C.slate900,
    fontFace: FONT,
    valign: 'top',
    align: isAr ? 'right' : 'left',
  });

  // ── Slide 14B: Stage 2 Working Phase — Space Closure, Canine/Anterior Retraction & Sagittal Elastics (PDF Slides 22–23) ──
  const sBio2 = pptx.addSlide();
  addHeaderFooter(
    sBio2,
    t('البيوميكانيك والميكانيكا العلاجية (2/3): مرحلة العمل وإغلاق المسافات وتصحيح العلاقة السهمية', 'Mechanotherapy & Biomechanics (2/3) — Working Phase, Space Closure & Torque'),
    t('بروتوكول البيوميكانيك · مرحلة العمل وإغلاق المسافات', 'BIOMECHANICS · STAGE 2 WORKING & SPACE CLOSURE'),
  );

  const workWiresU = uWires.slice(Math.floor(uWires.length * 0.4)).join('  →  ') || '0.017×0.025 NiTi  →  0.017×0.025 SS  →  0.019×0.025 SS';
  const workWiresL = lWires.slice(Math.floor(lWires.length * 0.4)).join('  →  ') || '0.017×0.025 NiTi  →  0.017×0.025 SS  →  0.019×0.025 SS';

  sBio2.addShape(pptx.ShapeType.rect, { x: 0.45, y: 0.96, w: 6.05, h: 4.35, fill: { color: C.white }, line: { color: C.orange, width: 1.4 } });
  sBio2.addShape(pptx.ShapeType.rect, { x: 0.45, y: 0.96, w: 6.05, h: 0.46, fill: { color: C.orange } });
  sBio2.addText(t('بيوميكانيك القوس العلوي (UPPER ARCH MECHANICS)', 'UPPER ARCH WORKING BIOMECHANICS'), {
    x: 0.6,
    y: 1.01,
    w: 5.75,
    h: 0.36,
    fontSize: 10.5,
    bold: true,
    color: C.navy,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });
  sBio2.addText(
    `• ${t('أسلاك العمل الصلبة:', 'Working Archwires:')} ${workWiresU}\n\n` +
      `• ${t('إغلاق المسافات / الإرجاع الأمامي:', 'Space Closure & Retraction Mechanics:')}\n  ${phases[1]?.objectives || t('ميكانيكا انزلاقية مضبوطة الاحتكاك على سلك 0.019×0.025 SS مزود بخطاطيف مضغوطة (Crimpable Hooks) وحفظ عزم الجذور الحنكي (Palatal Root Torque).', 'Controlled sliding/loop mechanics on 0.019×0.025 SS archwire with crimpable hooks between lateral & canine, maintaining palatal root torque.')}\n\n` +
      `• ${t('وحدة الارتكاز العلوي:', 'Maxillary Anchorage Unit:')} ${mech.anchoragePlan || t('ربط الأضراس والضواحك Figure-8 مع دعم الارتكاز الخلفي.', 'Figure-8 posterior consolidation (6–5) & anchorage reinforcement.')}`,
    {
      x: 0.65,
      y: 1.54,
      w: 5.65,
      h: 3.62,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  sBio2.addShape(pptx.ShapeType.rect, { x: 6.83, y: 0.96, w: 6.05, h: 4.35, fill: { color: C.white }, line: { color: C.navy, width: 1.4 } });
  sBio2.addShape(pptx.ShapeType.rect, { x: 6.83, y: 0.96, w: 6.05, h: 0.46, fill: { color: C.navy } });
  sBio2.addText(t('بيوميكانيك القوس السفلي (LOWER ARCH MECHANICS)', 'LOWER ARCH WORKING BIOMECHANICS'), {
    x: 6.98,
    y: 1.01,
    w: 5.75,
    h: 0.36,
    fontSize: 10.5,
    bold: true,
    color: C.white,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });
  sBio2.addText(
    `• ${t('أسلاك العمل الصلبة:', 'Working Archwires:')} ${workWiresL}\n\n` +
      `• ${t('التحكم العمودي والسهمي:', 'Vertical & Sagittal Control:')}\n  ${t('تسطيح كامل لقوس سبي عبر Reverse Curve في سلك الفولاذ المستطيل، ضبط ميلان القواطع السفلية (IMPA)، وإغلاق المسافات المتبقية بسلسلة مرنة خفيفة القوة (150 غ).', 'Complete Curve of Spee leveling via flat/reverse-curve rectangular SS wire, IMPA axial control, and light elastomeric chain space consolidation (~150 g).')}\n\n` +
      `• ${t('حماية الارتكاز والنسج اللثوية:', 'Anchorage & Periodontal Control:')} ${t('ربط خلفي محكم ومنع الميلان الدهليزي المفرط للقواطع السفلية.', 'Posterior Figure-8 tie-back & prevention of excessive lower incisor proclination.')}`,
    {
      x: 7.03,
      y: 1.54,
      w: 5.65,
      h: 3.62,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  // Bottom Full-Width Force Vector & Intermaxillary Elastics Box
  sBio2.addShape(pptx.ShapeType.rect, {
    x: 0.45,
    y: 5.48,
    w: 12.43,
    h: 1.48,
    fill: { color: C.tealBg },
    line: { color: C.teal, width: 1.2 },
  });
  sBio2.addText(
    `${t('بروتوكول المطاط بين الفكي ومتجهات القوة (INTERMAXILLARY ELASTICS & FORCE VECTORS):', 'INTERMAXILLARY ELASTICS & BIOMECHANICAL NOTES:')}\n` +
      `• ${t('المطاط المعتمد:', 'Elastics Protocol:')} ${mech.elasticsProtocol || t('حسب استجابة الإطباق السهمي والخط المتوسط', 'Prescribed per sagittal molar/canine & midline response')}\n` +
      (!excludeInternalNotes && mech.notes ? `• ${t('ملاحظات بيوميكانيكية خاصة:', 'Clinician Biomechanics Notes:')} ${mech.notes}` : ''),
    {
      x: 0.65,
      y: 5.58,
      w: 12.0,
      h: 1.28,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  // ── Slide 14C: Stage 3 Finishing, Detailing & Retention Biomechanics (PDF Slide 24) ──
  const sBio3 = pptx.addSlide();
  addHeaderFooter(
    sBio3,
    t('البيوميكانيك والميكانيكا العلاجية (3/3): مرحلة الإنهاء الدقيق والتثبيت (Finishing & Retention)', 'Mechanotherapy & Biomechanics (3/3) — Finishing, Settling & Retention'),
    t('بروتوكول البيوميكانيك · الإنهاء والتثبيت', 'BIOMECHANICS · STAGE 3 FINISHING & RETENTION'),
  );

  sBio3.addShape(pptx.ShapeType.rect, { x: 0.45, y: 0.96, w: 6.05, h: 5.98, fill: { color: C.white }, line: { color: C.teal, width: 1.4 } });
  sBio3.addShape(pptx.ShapeType.rect, { x: 0.45, y: 0.96, w: 6.05, h: 0.48, fill: { color: C.teal } });
  sBio3.addText(
    phases[2]?.name || t('المرحلة الثالثة: الإنهاء وتواشج الإطباق (FINISHING & SETTLING)', 'STAGE 3: FINISHING & OCCLUSAL SETTLING'),
    {
      x: 0.6,
      y: 1.02,
      w: 5.75,
      h: 0.36,
      fontSize: 10.5,
      bold: true,
      color: C.white,
      fontFace: FONT,
      align: isAr ? 'right' : 'left',
    },
  );
  sBio3.addText(
    `• ${t('القوس العلوي (Upper Arch):', 'Upper Arch Finishing:')}\n  ${t('سلك 0.019×0.025 TMA / SS مع انحناءات التفصيل من الرتبة الأولى والثانية والثالثة (1st, 2nd & 3rd order artistic bends) لضبط السمت اللثوي وقوس الابتسامة.', '0.019×0.025 TMA / SS or 0.016 SS with 1st, 2nd & 3rd order detailing bends for gingival zeniths and consonant smile arc.')}\n\n` +
      `• ${t('القوس السفلي (Lower Arch):', 'Lower Arch Finishing:')}\n  ${t('تثبيت عرض القوس بين الأنياب (Intercanine Width)، ضبط نقاط التماس الأمامية، وتقييم البرد التجميلي الدقيق لفرق بولتون عند الحاجة.', 'Preserve original mandibular intercanine width, finalize anterior contact points, and perform final Bolton/IPR equilibration if needed.')}\n\n` +
      `• ${t('المطاطات العمودية للتواشج (Settling Elastics):', 'Vertical Settling & Root Parallelism:')}\n  ${phases[2]?.objectives || t('أخذ أشعة بانوراما مرحلية للتأكد من توازي الجذور (Panoramic Root Parallelism)، وتطبيق مطاطات مثلثية/صندوقية خفيفة لتعميق التواشج الحدبي الخلفي.', 'Progress panoramic X-ray to verify root parallelism, followed by light triangular/box settling elastics (3/16", 3.5 oz) for posterior interdigitation.')}`,
    {
      x: 0.65,
      y: 1.56,
      w: 5.65,
      h: 5.2,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );

  sBio3.addShape(pptx.ShapeType.rect, { x: 6.83, y: 0.96, w: 6.05, h: 5.98, fill: { color: C.white }, line: { color: C.navy, width: 1.4 } });
  sBio3.addShape(pptx.ShapeType.rect, { x: 6.83, y: 0.96, w: 6.05, h: 0.48, fill: { color: C.navy } });
  sBio3.addText(t('خطة التثبيت ومنع الانتكاس (RETENTION DESIGN)', 'RETENTION APPLIANCE & STABILITY PROTOCOL'), {
    x: 6.98,
    y: 1.02,
    w: 5.75,
    h: 0.36,
    fontSize: 10.5,
    bold: true,
    color: C.white,
    fontFace: FONT,
    align: isAr ? 'right' : 'left',
  });
  sBio3.addText(
    `• ${t('المثبت العلوي (Maxillary Retainer):', 'Maxillary Retainer:')}\n  ${patient.retention.upperRetainerType || t('مثبت شفاف (Essix) / هاولي مع تثبيت لساني عند وجود فلجة سابقة', 'Vacuum-formed Essix / Hawley retainer (plus bonded 2–2 if pre-treatment diastema)')}\n\n` +
      `• ${t('المثبت السفلي (Mandibular Retainer):', 'Mandibular Retainer:')}\n  ${patient.retention.lowerRetainerType || t('مثبت لساني ثابت ملصق من الناب للناب (3–3) + قالب شفاف ليلي', 'Fixed bonded lingual retainer (33–43) + Vacuum-formed overlay')}\n\n` +
      `• ${t('بروتوكول الارتداء والمتابعة:', 'Wear Regimen & Follow-Up:')}\n  ${patient.retention.wearProtocol || t('ارتداء كامل (22 ساعة/يوم) لأول 6 أشهر ثم ليلياً، مع زيارات متابعة دورية (1، 3، 6، 12 شهراً).', 'Full-time wear (22 hrs/day) for initial 6 months followed by nighttime wear; scheduled retention checks at 1, 3, 6 & 12 months.')}`,
    {
      x: 7.03,
      y: 1.56,
      w: 5.65,
      h: 5.2,
      fontSize: 9.8,
      color: C.slate900,
      fontFace: FONT,
      valign: 'top',
      align: isAr ? 'right' : 'left',
    },
  );
}
