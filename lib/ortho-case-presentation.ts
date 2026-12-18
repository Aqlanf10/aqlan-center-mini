import { readFileSync } from "node:fs";
import { join } from "node:path";
import { caseBrief, briefRows } from "./ortho-case-brief";
import { mixedTables, scannerTable } from "./ortho-model-slides";
import { isScannerDraft } from "./mini-ortho-scanner";
import { layoutSlides, photoBoards, photoLabel } from "./ortho-slide-layout";
import type { PatientCase } from "../components/ortho/orthocore/types/ortho";
import { type Drawing, type TracingMode, buildDrawing, drawingXml } from "./ortho-presentation-drawing";
import { deflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { imageSize } from "./imageSize";
import { PHASE_LABEL, type OrthoPhase } from "./ortho";
import type { OrthoWorkspaceRecord } from "./ortho-workspace-types";

export interface EmbeddedSlideImage {
  bytes: Uint8Array;
  ext: "png" | "jpg";
  /** Position and size in EMUs (1 inch = 914400 EMU; 16:9 slide = 12192000 x 6858000) */
  x: number;
  y: number;
  cx: number;
  cy: number;
  caption?: string;
  captionBox?: { x: number; y: number; cx: number };
}

export interface EmbeddedSlideTable {
  x: number;
  y: number;
  cx: number;
  cy: number;
  colWidths: number[];
  heights?: number[];
  headers: string[];
  rows: string[][];
  rtl?: boolean;
  fontSizePt?: number;
}

export interface EmbeddedSlideCard {
  x: number;
  y: number;
  cx: number;
  cy: number;
  title?: string;
  bullets: string[];
  accentHex?: string;
  rtl?: boolean;
  fontSizePt?: number;
}

export interface PresentationSlideContent {
  id: string;
  titleAr: string;
  subtitleAr: string;
  bulletsAr: string[];
  approvalBadgeAr: string;
  footerAr: string;
  rtl?: boolean;
  isCover?: boolean;
  images?: EmbeddedSlideImage[];
  photoIds?: number[];
  photoAspect?: number;
  drawing?: Drawing;
  tables?: EmbeddedSlideTable[];
  cards?: EmbeddedSlideCard[];
}

export interface PresentationDeck {
  clinicName: string;
  generatedAt: string;
  anonymized: boolean;
  displayPatientLabel: string;
  slides: PresentationSlideContent[];
  omittedUnapprovedNotes: string[];
}

export interface PresentationMediaAsset {
  initialPhoto?: boolean;
  takenOn?: string;
  derived?: boolean;
  width?: number;
  height?: number;
  stage?: string;
  mode?: TracingMode;
  adjustmentId?: number | null;
  panoramic?: boolean;
  docId: number;
  title: string;
  bytes: Uint8Array;
  ext: "png" | "jpg";
}

export interface PresentationSessionInput {
  id?: number;
  visitNumber?: number;
  date: string;
  phase?: string | null;
  upperWire?: string | null;
  lowerWire?: string | null;
  elastics?: string | null;
  done?: string | null;
  clinician?: string | null;
  nextWeeks?: number | null;
  progressNotes?: string | null;
}

const EMU_INCH = 914400;
const inEmu = (inches: number) => Math.round(inches * EMU_INCH);

// Display order from Classic. Unclassified measurements are still reported.
const cephGroups = [
  ["قاعدة الجمجمة", "Cranial base", "SADDLE_ANGLE"],
  ["الفك العلوي لقاعدة الجمجمة", "Maxilla to cranial base", "SNA CO_A"],
  ["الفك السفلي لقاعدة الجمجمة", "Mandible to cranial base", "SNB CO_GN ARTICULAR_ANGLE GONIAL_ANGLE"],
  ["العلاقة بين الفكين", "Jaw relationship", "ANB WITS_MM"],
  ["الارتفاع العمودي ونمط النمو", "Vertical height and growth", "FMA SN_GOGN LAFH JARABAK_SUM FACIAL_AXIS"],
  ["موضع القواطع", "Incisors", "U1_SN U1_NA_DEG U1_NA_MM IMPA FMIA L1_NB_DEG L1_NB_MM INTERINCISAL"],
  ["الأنسجة الرخوة والبروفايل", "Soft tissue profile", "NASOLABIAL NASOLABIAL_PN LS_ELINE LI_ELINE"],
];
const cephGroupIndex = new Map(cephGroups.flatMap(([, , keys], i) =>
  keys.split(" ").map(key => [key, i] as const)));

export function buildCasePresentationDeck(input: {
  clinicName: string;
  patientName: string;
  patientCode: string;
  patientAgeGender?: string;
  doctorName?: string;
  record: OrthoWorkspaceRecord;
  selectedSlideIds?: string[];
  lang?: "ar" | "en";
  sessionSummaries?: PresentationSessionInput[];
  scannerFormats?: ReadonlyMap<string, "STL" | "OBJ">;
  mediaAssets?: PresentationMediaAsset[];
  includeCephOriginal?: boolean;
  studio?: boolean;
  brief?: boolean;
  clinicalNotes?: boolean;
  reviewDrafts?: boolean;
}): PresentationDeck {
  const { record } = input;
  const brief = input.studio && input.brief && (!input.selectedSlideIds ||
    new Set(input.selectedSlideIds.filter(id=>id!=="cover" && id!=="selected_photos")).size>1);
  const rtl = input.lang !== "en";
  const tr = (ar: string, en: string) => rtl ? ar : en;
  const patientLabel = [input.patientName, input.patientCode].filter(Boolean).join(" · ");
  const caseLabel = input.studio ? tr("تقويم الأسنان", "Orthodontics") : record.orthoCaseId == null ? tr("الاستقبال السريري", "Clinical intake")
    : `${tr("حالة تقويم", "Orthodontic case")} #${record.orthoCaseId}`;
  const grouped = new Map<string, PresentationSlideContent[]>();
  const value = (ar: string, en: string, data: unknown) => {
    if (typeof data !== "string" || !data.trim()) return "";
    return `${tr(ar, en)} · ${data.trim()}`;
  };
  const add = (section: string, title: string, fields: string[], suffix = "") => {
    const lines = input.studio ? fields.filter(Boolean) : fields.filter(Boolean).flatMap(field => field.match(/[\s\S]{1,165}/gu) ?? []);
    if (lines.length === 0) return;
    const slides = grouped.get(section) ?? [];
    // Paginate a visit by its actual rendered line count; a fixed five-item
    // batch can leave the return interval alone on a new slide.
    const batch = input.studio && section==="sessions_timeline" ? lines.length : 5;
    for (let start = 0; start < lines.length; start += batch) {
      slides.push({
        id: section + suffix + (start ? "-more-" + start : ""), titleAr: title, subtitleAr: caseLabel,
        bulletsAr: lines.slice(start, start + batch), approvalBadgeAr: "", footerAr: input.clinicName, rtl,
      });
    }
    grouped.set(section, slides);
  };

  add("cover", tr("عرض حالة تقويم الأسنان", "Orthodontic case presentation"), [
    patientLabel, value("الطبيب المسؤول", "Responsible doctor", input.doctorName), input.patientAgeGender ?? "",
  ]);
  const core = record.orthoCoreCase as Partial<PatientCase> | undefined;
  const history = record.questionnaire;
  const q = core?.questionnaire;
  const answer = (field?: PatientCase["questionnaire"]["medicalHistory"], legacy = "") => {
    if (!field) return legacy;
    if (field.status === "none") return tr("لا يوجد", "None");
    if (field.status === "unknown") return tr("غير معروف", "Unknown");
    return field.status === "recorded" ? field.value : "";
  };
  add("case_history", tr("تاريخ الحالة", "Case history"), [
    value("الشكوى الرئيسية", "Chief complaint", history.chiefComplaint),
    value("توقعات المريض", "Patient expectations", history.patientExpectations),
    value("التاريخ الطبي", "Medical history", answer(q?.medicalHistory, history.medicalAlertsSummary)),
    value("الحساسية", "Allergies", answer(q?.allergies, history.allergies)),
    value("الأدوية", "Medications", answer(q?.medications, history.medications)),
    value("علاج تقويمي سابق", "Prior orthodontic treatment", answer(q?.previousOrtho, history.priorOrthoDetails)),
  ]);
  const exam = record.clinicalExam;
  // A cleared studio finding supersedes any legacy value. Only absent fields fall back.
  type ExamSection = Record<string, { status?: string; value?: unknown }>;
  const studio = record.orthoCoreCase?.clinicalExam as { intraoral?: ExamSection; extraoral?: ExamSection } | undefined;
  const finding = (field: ExamSection[string] | undefined, ar: string, en: string, legacy: string) =>
    field === undefined ? legacy : field?.status === "normal" ? value(ar, en, field.value) || value(ar, en, tr("طبيعي", "Normal"))
      : field?.status === "finding" ? value(ar, en, field.value) : "";
  const numLine = (ar: string, en: string, num: unknown, unit = "mm") =>
    typeof num === "number" && Number.isFinite(num) ? `${tr(ar, en)} · ${num} ${unit}` : "";
  add("clinical_exam", tr("ملخص الفحص السريري", "Clinical examination"), [
    value("شكل الوجه", "Facial form", exam.extraoral.facialForm),
    finding(studio?.extraoral?.profile, "البروفايل", "Profile", value("البروفايل", "Profile", exam.extraoral.profileType)),
    finding(studio?.extraoral?.symmetry, "التناظر الوجهي", "Facial symmetry", value("التناظر الوجهي", "Facial symmetry", exam.extraoral.facialSymmetry)),
    finding(studio?.intraoral?.molarRelRight, "العلاقة الرحوية يمين", "Right molar", value("العلاقة الرحوية يمين", "Right molar", exam.intraoral.molarRight)),
    finding(studio?.intraoral?.molarRelLeft, "العلاقة الرحوية يسار", "Left molar", value("العلاقة الرحوية يسار", "Left molar", exam.intraoral.molarLeft)),
    finding(studio?.intraoral?.overjetMm, "البروز الأفقي (Overjet)", "Overjet", numLine("البروز الأفقي (Overjet)", "Overjet", exam.intraoral.overjetMm)),
    finding(studio?.intraoral?.overbiteMm, "التراكب العمودي (Overbite)", "Overbite", numLine("التراكب العمودي (Overbite)", "Overbite", exam.intraoral.overbiteMm)),
    !input.studio ? value("ملاحظات الفحص", "Exam notes", exam.intraoral.notes || exam.extraoral.notes) : "",
  ]);
  const review = input.reviewDrafts === true;
  function table(section: string, suffix: string, title: string, headers: string[], rows: string[][], widths: number[]) {
    const pages = grouped.get(section) ?? [];
    for (let start = 0; start < rows.length; start += 5) {
      const page = rows.slice(start, start + 5);
      pages.push({
        id: `${section}-${suffix}-${start}`, titleAr: title, subtitleAr: caseLabel,
        approvalBadgeAr: "", footerAr: input.clinicName, rtl, bulletsAr: page.map(row => row.join(" · ")),
        tables: [{ x: inEmu(.65), y: inEmu(1.6), cx: inEmu(12), cy: inEmu(4.65),
          colWidths: widths.map(inEmu), headers, rows: page, rtl, fontSizePt: 12 }],
      });
    }
    if (pages.length) grouped.set(section, pages);
  }
  const interview = [
    [tr("التاريخ السني", "Dental history"), answer(q?.dentalHistory)],
    [tr("العادات الفموية", "Oral habits"), answer(q?.oralHabits)],
    [tr("الوظيفة والمفصل", "Function and TMJ"), answer(q?.functionalComplaints)],
  ];
  if (Array.isArray(q?.customFields)) {
    for (const item of q.customFields) {
      const label = rtl ? item?.labelAr : item?.labelEn;
      if (typeof label === "string" && label.trim()) interview.push([label, answer(item.field)]);
    }
  }
  table("case_history", "interview", tr("الاستبيان", "Questionnaire"),
    [tr("البند", "Domain"), tr("الإجابة", "Response")], interview.filter(row => typeof row[1] === "string" && row[1].trim()), [4, 8]);
  const examTable = (section: "intraoral" | "extraoral", title: string, fields: string[][]) => {
    const rows = fields.flatMap(([key, ar, en]) => {
      const field = studio?.[section]?.[key];
      if (!field || !["finding", "normal"].includes(field.status ?? "")) return [];
      const result = typeof field.value === "string" ? field.value.trim() : "";
      return result || field.status === "normal" ? [[tr(ar, en), result || tr("طبيعي", "Normal")]] : [];
    });
    table("clinical_exam", section, title, [tr("الفحص", "Exam"), tr("النتيجة", "Finding")], rows, [4, 8]);
  };
  examTable("extraoral", tr("فحص خارج الفم", "Extraoral examination"), [
    ["facialProportions", "نسب الوجه", "Facial proportions"], ["lipCompetence", "انطباق الشفتين", "Lip competence"],
    ["smileArc", "قوس الابتسامة", "Smile arc"], ["gingivalDisplay", "ظهور اللثة", "Gingival display"],
    ["tmjFunction", "وظيفة المفصل", "TMJ function"],
  ]);
  examTable("intraoral", tr("فحص داخل الفم", "Intraoral examination"), [
    ["dentitionStage", "مرحلة التسنين", "Dentition"], ["gingivalHealth", "صحة اللثة", "Gingival health"],
    ["canineRelRight", "الأنياب يمينًا", "Right canine"], ["canineRelLeft", "الأنياب يسارًا", "Left canine"],
    ["midlineUpper", "الخط المتوسط العلوي", "Upper midline"], ["midlineLower", "الخط المتوسط السفلي", "Lower midline"],
    ["crowdingUpper", "التزاحم العلوي", "Upper crowding"], ["crowdingLower", "التزاحم السفلي", "Lower crowding"],
    ["crossbite", "العضة المعكوسة", "Crossbite"], ["openBite", "العضة المفتوحة", "Open bite"],
    ["deepBite", "العضة العميقة", "Deep bite"], ["archFormUpper", "شكل القوس العلوي", "Upper arch form"],
    ["archFormLower", "شكل القوس السفلي", "Lower arch form"],
  ]);
  if (input.studio) {
    const h = history.habits, t = history.tmjSymptoms;
    add("case_history",tr("السيرة الوظيفية والنمو","Function and growth"),[
      value("النمو","Growth",history.growthStatus),
      value("العادات","Habits",[h.thumbSucking && tr("مص الإصبع","Thumb sucking"),h.mouthBreathing && tr("التنفس الفموي","Mouth breathing"),
        h.tongueThrust && tr("دفع اللسان","Tongue thrust"),h.bruxism && tr("الصرير","Bruxism"),
        h.nailBiting && tr("قضم الأظافر","Nail biting"),h.other].filter(Boolean).join(" · ")),
      value("المفصل","TMJ",[t.clicking && tr("طقطقة","Clicking"),t.pain && tr("ألم","Pain"),
        t.limitedOpening && tr("فتح محدود","Limited opening"),t.deviation && tr("انحراف","Deviation"),input.clinicalNotes && t.notes].filter(Boolean).join(" · ")),
    ],"-function");
    const e=exam.extraoral, i=exam.intraoral, active=core?.clinicalExam;
    add("clinical_exam",tr("تفاصيل الفحص","Examination details"),[
      value("تاريخ الفحص","Exam date",active?.examDate),
      value("خارج الفم","Extraoral",input.clinicalNotes && (active?.extraoral?.notes ?? e.notes)),
      value("داخل الفم","Intraoral",input.clinicalNotes && (active?.intraoral?.notes ?? i.notes)),
      value("الزاوية الأنفية الشفوية","Nasolabial angle",e.nasolabialAngle),
      value("الممر الشدقي","Buccal corridor",e.buccalCorridor),
      !studio?.extraoral?.lipCompetence ? value("انطباق الشفتين","Lip competence",e.lipCompetence) : "",
      !studio?.extraoral?.smileArc ? value("قوس الابتسامة","Smile arc",e.smileArc) : "",
      !studio?.extraoral?.gingivalDisplay ? numLine("ظهور اللثة","Gingival display",e.gingivalDisplayMm) : "",
      !studio?.intraoral?.gingivalHealth ? value("صحة اللثة","Gingival health",i.gingivalHealth) : "",
      !studio?.intraoral?.canineRelRight ? value("الأنياب يمينًا","Right canine",i.canineRight) : "",
      !studio?.intraoral?.canineRelLeft ? value("الأنياب يسارًا","Left canine",i.canineLeft) : "",
      !studio?.intraoral?.crossbite && i.crossbiteAnterior ? tr("عضة معكوسة أمامية","Anterior crossbite") : "",
      !studio?.intraoral?.crossbite && i.crossbitePosterior!=="none" ? value("عضة معكوسة خلفية","Posterior crossbite",i.crossbitePosterior) : "",
      !studio?.intraoral?.archFormUpper ? value("القوس العلوي","Upper arch",i.archFormUpper) : "",
      !studio?.intraoral?.archFormLower ? value("القوس السفلي","Lower arch",i.archFormLower) : "",
      value("العناية الفموية","Oral hygiene",i.oralHygiene),
      numLine("التراكب","Overbite",i.overbitePercent,"%"), numLine("عمق منحنى سبي","Curve of Spee",i.curveOfSpeeMm),
      numLine("المسافة المتاحة علوي","Upper available space",i.upperAvailableSpaceMm),
      numLine("المسافة المتاحة سفلي","Lower available space",i.lowerAvailableSpaceMm),
      !studio?.intraoral?.openBite ? numLine("عضة مفتوحة أمامية","Anterior open bite",i.openBiteAnteriorMm) : "",
      !studio?.intraoral?.midlineUpper ? numLine("انحراف علوي","Upper midline shift",i.upperMidlineShiftMm) : "",
      !studio?.intraoral?.midlineLower ? numLine("انحراف سفلي","Lower midline shift",i.lowerMidlineShiftMm) : "",
      ...Object.entries(active?.fdiChart ?? exam.teeth).map(([f,entry])=>/^[1-8][1-8]$/.test(f)?value("سن "+f,"FDI "+f,input.clinicalNotes && entry?.note):""),
    ],"-details");
  }
  const chart = (record.orthoCoreCase?.clinicalExam as { fdiChart?: Record<string, {status: string}> } | undefined)?.fdiChart
    ?? record.clinicalExam.teeth;
  if (chart) {
    const statuses = new Map([
      ["extract_planned", tr("خلع مخطط", "Planned extraction")], ["present", tr("موجود", "Present")], ["restored", tr("ترميم", "Restored")],
      ["bracketed", tr("حاصرة", "Bracketed")], ["missing", tr("مفقود", "Missing")],
      ["unerupted", tr("غير بازغ", "Unerupted")], ["caries", tr("تسوس", "Caries")], ["impacted", tr("منطمر", "Impacted")],
    ]);
    for (const first of [1, 5]) {
      const n = first === 1 ? 8 : 5;
      const quadrants = [first, first+1, first+3, first+2];
      const rows = quadrants.map(q => Array.from({ length: n }, (_, i) => {
        const fdi = String(10*q + (q === first || q === first+3 ? n-i : i+1));
        const status = statuses.get(chart[fdi]?.status);
        return status ? fdi + " · " + status : "—";
      }));
      if (rows.flat().every(cell => cell === "—")) continue;
      table("opg", `fdi-${first}`, tr("مخطط الأسنان المسجل · FDI", "Recorded dental chart · FDI"),
        [tr("الفك والجهة", "Quadrant"), ...Array(n).fill("FDI")],
        rows.map((row, i) => [[tr("علوي أيمن", "Upper R"), tr("علوي أيسر", "Upper L"),
          tr("سفلي أيمن", "Lower R"), tr("سفلي أيسر", "Lower L")][i], ...row]), Array(n+1).fill(12/(n+1)));
    }
  }
  const traces = new Map<number, { drawing: Drawing; tag: string }>();
  // The route admits only the matching original, recorded stage and raster dimensions.
  // Never infer approval from calculated values or convert a draft to a final result.
  let scannerNumber = 0;
  const analyses = record.orthoCoreCase?.analyses;
  if (Array.isArray(analyses)) {
    const sections = new Map([
      ["cephalometric", "ceph_results"], ["photo_analysis", "photo_results"],
      ["cast_bolton", "model_results"], ["mixed_dentition", "model_results"], ["model3d_mesh", "model_results"],
    ]);
    for (const [index, analysis] of analyses.entries()) {
      const mode = analysis?.photoViewMode;
      const section = mode === "frontal" ? "proportions" : String(mode).startsWith("intraoral_") ? "clinical_exam" : sections.get(analysis?.analysisType);
      const signed = analysis?.approvedAt && analysis.approvedBy && (!analysis.approvalStatus || analysis.approvalStatus === "approved");
      if (!section || !(signed || (review && analysis.approvalStatus === "draft")) || !Array.isArray(analysis.metrics)) continue;
      const badge = signed ? tr("معتمد", "Approved") : tr("مسودة", "Draft");
      const source = input.mediaAssets?.find(asset => analysis.linkedMediaId === `doc-${asset.docId}`);
      if (source?.mode && source.stage === analysis.stage && !traces.has(source.docId)) {
        const drawing = buildDrawing(source.mode, analysis.landmarks);
        if (drawing) traces.set(source.docId, { drawing, tag: [badge, analysis.version && `v${analysis.version}`].filter(Boolean).join(" · ") });
      }
      if (input.studio && isScannerDraft(analysis)) {
        const t = scannerTable(analysis, rtl);
        const format = input.scannerFormats?.get(analysis.linkedMediaId);
        const heading = [t.heading + " " + (++scannerNumber),format,analysis.stage,"v"+analysis.version,badge].filter(Boolean).join(" · ");
        table(section,`scanner-${index}`,heading,t.headers,t.rows,t.widths);
        if (t.rows.length) add(section,heading,[
          value("تاريخ القياس","Measured",analysis.createdAt?.slice(0,10)),
          value("الفاحص","Examiner",analysis.examiner),
        ],`-source-${index}`);
        continue;
      }
      if (input.studio && (!brief || !analysis.metrics.length) && analysis.analysisType === "mixed_dentition" && analysis.mixedInputs) {
        mixedTables(analysis.mixedInputs,rtl).forEach((t,i) => {
          table(section,`mixed-${index}-${i}`,[t.heading,badge,analysis.createdAt?.slice(0,10)].filter(Boolean).join(" · "),t.headers,t.rows,t.widths);
        });
      }
      if (brief && analysis.analysisType==="photo_analysis" && source && source.initialPhoto &&
          (!input.selectedSlideIds || input.selectedSlideIds.includes("initial_montage")) &&
          (input.mediaAssets ?? []).filter(a=>a.initialPhoto && a.stage==="T0").length>1) continue;
      const keys: string[]=[];
      let rows: string[][] = [];
      const classified = section === "ceph_results" && analysis.metrics.some(
        (metric: {key?: string} | null) => metric?.key && cephGroupIndex.has(metric.key));
      const groupFor = (key: string) => cephGroupIndex.get(key) ?? cephGroups.length;
      const annotated = analysis.metrics.some((m: {normRange?: string; interpretation?: string}) =>
        m && (m.normRange || m.interpretation)) && analysis.analysisType !== "model3d_mesh";
      const metrics = classified
        ? [...analysis.metrics].sort((a, b) => groupFor(a?.key) - groupFor(b?.key))
        : analysis.metrics;
      for (const metric of metrics) {
        if (metric?.key === "KIM_EI" || metric?.key === "EXT_INDEX") continue;
        if (!Number.isFinite(metric?.value) || ((metric.requiresCalibration || metric.unit === "mm") && analysis.calibrationValid !== true)) continue;
        const label = (rtl ? metric.labelAr : metric.labelEn) || (input.studio ? metric.labelEn || metric.labelAr : "") || metric.key;
        if (typeof label !== "string" || typeof metric.unit !== "string") continue;
        const origin = analysis.analysisType === "model3d_mesh" && metric.formulaDesc
          ? ` (${rtl ? metric.interpretation : metric.formulaDesc})` : "";
        const modelFormula = (analysis.analysisType === "cast_bolton" || analysis.analysisType === "mixed_dentition") &&
          typeof metric.formulaDesc === "string" && metric.formulaDesc.trim() ? " · " + metric.formulaDesc : "";
        const group = input.studio && analysis.mixedInputs && (rtl ? metric.groupAr : metric.groupEn);
        const row = [label + origin + modelFormula, String(metric.value), metric.unit];
        if (group) row[0] = group + " · " + row[0];
        if (classified) row.unshift(cephGroups[groupFor(metric.key)]?.[rtl ? 0 : 1] ?? tr("قياسات إضافية", "Additional measurements"));
        if (annotated) row.push(...[metric.normRange, metric.interpretation].map(text =>
          typeof text === "string" && text.trim() ? text : "—"));
        rows.push(row);
        keys.push(metric.key);
      }
      if (brief) rows=briefRows(rows,keys);
      const fallback = analysis.analysisType === "cast_bolton" ? tr("قياسات الأسنان الدائمة", "Permanent dentition")
        : analysis.analysisType === "mixed_dentition" ? tr("قياسات الأسنان المختلطة", "Mixed dentition") : analysis.analysisType === "cephalometric" ? tr("السيفالو","Cephalometry") : analysis.analysisType === "model3d_mesh" ? tr("النموذج ثلاثي الأبعاد","3D model") : tr("تحليل الصور","Photo analysis");
      const caption = rtl ? analysis.castTitleAr : analysis.castTitleEn;
      const title = [caption || analysis.templateName || fallback, analysis.stage, analysis.version && `v${analysis.version}`].filter(Boolean).join(" · ");
      // Keep the original FDI measurements alongside their own version. Do
      // not derive sums, estimates or a new Bolton result from historical data.
      if ((!brief || !rows.length) && analysis.analysisType === "cast_bolton" && analysis.calibrationValid === true) {
        const widths = analysis.toothWidths;
        const quadrants = [[16,15,14,13,12,11], [21,22,23,24,25,26], [46,45,44,43,42,41], [31,32,33,34,35,36]];
        const labels = [tr("علوي أيمن", "Upper R"), tr("علوي أيسر", "Upper L"),
          tr("سفلي أيمن", "Lower R"), tr("سفلي أيسر", "Lower L")];
        const entries = quadrants.flatMap((codes, i) => codes.some(code => Number.isFinite(widths?.[code]))
          ? [[labels[i], ...codes.map(code => Number.isFinite(widths[code]) ? `${code} · ${widths[code]}` : "—")]] : []);
        table(section, `widths-${index}`, [tr("عروض الأسنان", "Tooth widths"), title, badge].join(" · "),
          [tr("الجهة", "Quadrant"), ...Array(6).fill("FDI · mm")], entries, [1.8,1.7,1.7,1.7,1.7,1.7,1.7]);
        const available = [analysis.spaceAvailableUpper, analysis.spaceAvailableLower].flatMap((space, i) =>
          Number.isFinite(space) ? [[i ? tr("السفلي", "Lower") : tr("العلوي", "Upper"), String(space)]] : []);
        table(section, `space-${index}`, [title, badge].join(" · "),
          [tr("الفك", "Arch"), tr("المسافة المتاحة بالملليمتر", "Available space (mm)")], available, [4,8]);
      }
      if (input.studio && !brief && rows.length) {
        // Methods belong to the saved revision. Never rebuild a signed row
        // from today's catalogue, calibration or reference ranges.
        const reference = analysis.normSource || analysis.scientificSource;
        const methodRows: string[][] = [];
        for (const metric of metrics) {
          if (!Number.isFinite(metric?.value) || ["KIM_EI","EXT_INDEX"].includes(metric.key) ||
              ((metric.requiresCalibration || metric.unit==="mm") && analysis.calibrationValid!==true)) continue;
          const method = analysis.analysisType==="cephalometric" || analysis.analysisType==="photo_analysis" ? metric.formulaDesc : "";
          const citation = metric.referenceCitation !== reference ? metric.referenceCitation : "";
          const detail = [method,citation].filter(v=>typeof v==="string" && v.trim()).join(" · ");
          if (detail) methodRows.push([(rtl ? metric.labelAr : metric.labelEn) || metric.key, detail]);
        }
        const notes = [value("مصدر المرجع","Reference source",reference),
          analysis.calibrationValid ? value("المعايرة","Calibration",analysis.calibrationSource || analysis.calibration?.reference) : "",
          analysis.calibrationValid ? numLine("طول المسطرة","Ruler",analysis.calibrationPoints?.mm ?? analysis.calibration?.measuredMm) : "",
          analysis.calibrationValid && typeof analysis.pixelsPerMm === "number"
            ? numLine("المقياس","Scale",Number(analysis.pixelsPerMm.toPrecision(12)),"px/mm") : "",
          value("طريقة القياس","Method",analysis.measurementMethod),
          value("نظام التحليل","Analysis system",analysis.analysisSystem),
          value("حدود المرجع","Reference limitations",rtl && metrics.find((item:{limitationsAr?:string})=>item?.limitationsAr)?.limitationsAr),
          value("تاريخ القياس","Measured",analysis.createdAt?.slice(0,10)),
          value("تاريخ الاعتماد","Approved",signed && analysis.approvedAt?.slice(0,10)),
        ].filter(Boolean);
        if (notes.length || methodRows.length) {
          add(section,title+" · "+badge,notes,`-source-${index}`);
          table(section,`methods-${index}`,title+" · "+badge,
            [tr("القياس","Measure"),tr("الطريقة والمرجع المسجلان","Recorded method and reference")],methodRows,[4,8]);
        }
      }
      const slides = grouped.get(section) ?? [];
      const perPage = annotated ? (brief && rows.length===6 ? 6 : 5) : 8;
      for (let start = 0; start < rows.length; start += perPage) {
        const page = rows.slice(start, start + perPage);
        slides.push({
          id: `${section}-${index}-${start}`, titleAr: title, subtitleAr: caseLabel,
          approvalBadgeAr: [badge, input.studio ? source && photoLabel(source,rtl) : analysis.linkedMediaId, (!input.studio || source?.takenOn !== analysis.createdAt?.slice(0,10)) && analysis.createdAt?.slice(0,10)].filter(Boolean).join(" · "), footerAr: input.clinicName, rtl,
          bulletsAr: page.map(row => row.slice(classified ? 1 : 0).join(" · ")),
          tables: [{
            x: inEmu(0.7), y: inEmu(1.6), cx: inEmu(12), cy: inEmu(4.6),
            colWidths: (annotated
              ? (classified ? [1.75, 3.2, 1, .8, 1.85, 3.4] : [4, 1.2, 1, 2, 3.8])
              : (classified ? [3.7, 5.3, 1.5, 1.5] : [8, 2, 2])).map(inEmu), fontSizePt: annotated ? 11 : 14, rtl,
            headers: [...(classified ? [tr("المجال", "Area")] : []), tr("القياس", "Measurement"), tr("القيمة", "Value"), tr("الوحدة", "Unit"),
              ...(annotated ? [tr("المرجع", "Reference"), tr("التفسير", "Interpretation")] : [])], rows: page,
          }],
        });
      }
      if (slides.length) grouped.set(section, slides);
    }
  }
  const diagnosis = record.diagnosisSummary;
  const diagnosisSigned = diagnosis.approvedAt && diagnosis.approvedBy;
  const problems = Array.isArray(record.orthoCoreCase?.problems)
    ? record.orthoCoreCase.problems.filter(p => p?.title && (review || (diagnosisSigned && p.approved === true))) : [];
  if (review || diagnosisSigned) {
    if (problems.length) {
      table("problem_diagnosis", "problems", tr("المشكلات", "Problems"),
        [tr("المشكلة", "Problem"), tr("الأولوية", "Priority"), tr("الحالة", "Status")],
        problems.map(p => [p.title, p.priority || "—", p.status || "—"]), [8,2,2]);
    }
    if (input.studio) {
      const descriptions = problems.filter(p => typeof p.description==="string" && p.description.trim() && p.description!==p.title);
      table("problem_diagnosis","detail",tr("وصف المشكلات","Problem details"),
        [tr("المشكلة","Problem"),tr("الوصف","Description")],descriptions.map(p=>[p.title,p.description]),[4,8]);
      const evidence: string[][] = [];
      for (const problem of problems) {
        if (!Array.isArray(problem.evidenceLinks)) continue;
        for (const link of problem.evidenceLinks) {
          if (link?.type==="exam" && link.refId==="manual" && typeof link.label==="string" && link.label.trim())
            evidence.push([problem.title,link.label]);
        }
      }
      table("problem_diagnosis","evidence",tr("القرائن المسجلة","Recorded evidence"),
        [tr("المشكلة","Problem"),tr("الدليل","Evidence")],evidence,[4,8]);
      if (!Array.isArray(core?.problems)) add("problem_diagnosis",tr("المشكلات المسجلة","Recorded problems"),
        record.problems.filter(p=>p.approved || review).map(p=>[p.titleAr,p.detailsAr,p.severity].filter(Boolean).join(" · ")),"-record");
    }
    add("problem_diagnosis", !diagnosisSigned ? tr("التشخيص للمراجعة", "Diagnosis for review") : tr("التشخيص المعتمد", "Approved diagnosis"), [
      value("التشخيص", "Diagnosis", diagnosis.finalDiagnosisAr),
      value("التصنيف الهيكلي", "Skeletal class", diagnosis.skeletalClass),
      value("التصنيف السني", "Dental class", diagnosis.dentalClass),
      value("النمط العمودي", "Vertical pattern", diagnosis.verticalPattern),
      value("النمط العرضي", "Transverse pattern", diagnosis.transversePattern),
      value("الأنسجة الرخوة", "Soft tissue", diagnosis.softTissueSummary),
    ]);
  }
  const details = core?.diagnosis;
  if (review || (diagnosisSigned && details?.approvedAt && details.approvedBy)) {
    add("problem_diagnosis", tr("ملخص الموجودات", "Findings summary"), [
      value("الموجودات الموضوعية", "Objective findings", details?.objectiveFindingsSummary),
      value("البيانات الناقصة", "Missing records", details?.missingDataNotes),
    ], "-findings");
  }
  const plan = record.treatmentPlan;
  const planSigned = plan.approvedAt && plan.approvedBy;
  if (review || planSigned) {
    add("treatment_plan", !planSigned ? tr("خطة العلاج للمراجعة", "Plan for review") : tr("خطة العلاج المعتمدة", "Approved treatment plan"), [
      ...plan.primaryGoals.map(goal => value("الهدف", "Goal", goal)),
      !input.studio || !core?.treatmentPlan?.mechanotherapy ? value("خطة العلاج", "Treatment mechanics", plan.mechanicsSummary) : "",
      ...(input.studio ? [
        value("أسلوب العلاج","Modality",plan.treatmentModality),
        value("القلع","Extraction",plan.extractionPlan),
        value("أسنان القلع","Extraction FDI",plan.extractionTeethFdi.join(" · ")),
        value("المخاطر التي نوقشت","Discussed risks",plan.risksDiscussed),
        !core?.treatmentPlan?.mechanotherapy?.anchoragePlan ? value("الارتكاز","Anchorage",plan.anchoragePlan) : "",
        !core?.treatmentPlan?.mechanotherapy?.bracketPrescription ? value("نظام الحاصرات","Bracket system",plan.bracketSystem) : "",
      ] : []),
      numLine("المدة المتوقعة", "Duration", plan.estimatedDurationMonths, tr("شهر", "months")),
    ]);
  }
  if (input.studio && (review || planSigned) && !core?.treatmentPlan?.phases?.length && Array.isArray(plan.phaseBreakdown)) {
    add("mechanics",tr("مراحل الخطة","Plan phases"),plan.phaseBreakdown.map(p =>
      [p?.phase,p?.objective,p?.wiresOrAppliance,numLine("المدة","Duration",p?.estimatedMonths,tr("شهر","months"))].filter(Boolean).join(" · ")),"-legacy");
  }
  const signedPlan = record.orthoCoreCase?.treatmentPlan as import("../components/ortho/orthocore/types/ortho").TreatmentPlan | undefined;
  if (signedPlan && (review || (planSigned && signedPlan.approvedAt && signedPlan.approvedBy))) {
    if (Array.isArray(signedPlan.alternatives)) {
      table("treatment_plan", "options", tr("مصفوفة خيارات العلاج", "Treatment alternatives"),
        [tr("الخيار", "Option"), tr("تفاصيل", "Summary"), tr("المزايا", "Benefits"), tr("القيود", "Limitations"), tr("المبررات", "Rationale")],
        signedPlan.alternatives.filter(a => a?.title).map(a => [(a.isSelected ? "✓ " : "") + a.title,
          a.summary || "—", a.pros || "—", a.cons || "—", a.rationale || "—"]), [2.5,2.5,2,2,3]);
    }
    const objectives: string[] = [];
    if (Array.isArray(signedPlan.goals)) {
      for (const goal of signedPlan.goals) {
        if (!goal?.title) continue;
        objectives.push(`${objectives.length + 1}. ${[goal.title, goal.plannedProcedure, goal.executionStage].filter(Boolean).join(" · ")}`);
      }
    }
    // Show unaddressed problems and standalone objectives explicitly. A missing
    // linkage is never used to infer a clinical strategy.
    const matrix: string[][] = [];
    const goals = Array.isArray(signedPlan.goals) ? signedPlan.goals.filter(g => g?.title) : [];
    const linked = new Set<string>();
    for (const problem of problems) {
      const matches = goals.filter(g => problem.id && g.problemId === problem.id);
      if (!matches.length) matrix.push([problem.title, "—", "—", "—", "—"]);
      for (const goal of matches) {
        linked.add(goal.id);
        matrix.push([problem.title, [goal.title, goal.targetMetric].filter(Boolean).join(" · "),
          goal.plannedProcedure || "—", goal.executionStage || "—", goal.outcomeStatus || "—"]);
      }
    }
    for (const goal of goals) {
      if (linked.has(goal.id)) continue;
      matrix.push(["—", [goal.title, goal.targetMetric].filter(Boolean).join(" · "),
        goal.plannedProcedure || "—", goal.executionStage || "—", goal.outcomeStatus || "—"]);
    }
    table("treatment_plan", "matrix", tr("ربط المشكلات بالأهداف والإجراءات", "Problem and objective matrix"),
      [tr("المشكلة", "Problem"), tr("الهدف", "Objective"), tr("الإجراء", "Procedure"),
        tr("المرحلة", "Phase"), tr("المتابعة", "Outcome")], matrix, [3,3,2.5,1.75,1.75]);
    add("treatment_plan", tr("متطلبات الخطة", "Plan requirements"), [
      value("التعاون المطلوب", "Cooperation", signedPlan.cooperationRequirements),
      ...(Array.isArray(signedPlan.referrals) ? signedPlan.referrals.map(r => value("الإحالة", "Referral", r)) : []),
    ], "-requirements");
    const spec = signedPlan.mechanotherapy;
    const mechanics = [
      value("نوع الجهاز", "Appliance",input.studio ? spec?.applianceType?.replaceAll("_"," ") : spec?.applianceType),
      input.studio ? value("مقاس الفتحة","Slot size",spec?.slotSize) : "",
      input.studio && spec?.orthoPhase ? value("مرحلة الخطة","Plan phase",rtl ? PHASE_LABEL[spec.orthoPhase] : spec.orthoPhase) : "",
      input.studio && input.clinicalNotes ? value("ملاحظات الميكانيكا","Mechanics notes",spec?.notes) : "",
      value("وصفة الحاصرات", "Bracket prescription", spec?.bracketPrescription),
      value("الأقواس", "Arches", spec?.arches),
      value("الأجهزة المساعدة", "Auxiliaries", Array.isArray(spec?.auxiliaries) && spec.auxiliaries.join(" · ")),
      value("مقاس الحاصرات", "Bracket slot", spec?.bracketSlot),
      value("الارتكاز", "Anchorage", spec?.anchoragePlan),
      value("المطاطات", "Elastics", spec?.elasticsProtocol),
      value("أسلاك الفك العلوي", "Upper wires", Array.isArray(spec?.wireSequenceUpper) && spec.wireSequenceUpper.join(" → ")),
      value("أسلاك الفك السفلي", "Lower wires", Array.isArray(spec?.wireSequenceLower) && spec.wireSequenceLower.join(" → ")),
      value("تسلسل الأسلاك", "Wire sequence", Array.isArray(spec?.wireSequence) && spec.wireSequence.join(" → ")),
    ].filter(Boolean);
    for (const device of [...(Array.isArray(spec?.secondaryAppliances) ? spec.secondaryAppliances : []),
      ...(Array.isArray(spec?.auxiliaryItems) ? spec.auxiliaryItems : [])]) {
      if (!device) continue;
      const info = "activationProtocol" in device ? device.activationProtocol : [device.site, device.spec].filter(Boolean).join(" · ");
      mechanics.push([rtl ? device.nameAr : device.nameEn, device.arch, info, input.studio && device.placedDate, device.status].filter(Boolean).join(" · "));
    }
    if (Array.isArray(signedPlan.phases)) {
      if (brief && signedPlan.phases.some(phase=>phase?.name)) mechanics.length=0;
      for (const phase of signedPlan.phases) {
        if (phase?.name) mechanics.push([phase.name, phase.objectives,
          numLine("المدة", "Duration", phase.durationMonths, tr("شهر", "months"))].filter(Boolean).join(" · "));
      }
    }
    for (let i = 0; i < objectives.length; i += 4) {
      add("objectives", review ? tr("الأهداف والإجراءات", "Objectives and procedures") : tr("الأهداف والإجراءات المعتمدة", "Approved objectives and procedures"), objectives.slice(i, i + 4), `-${i}`);
    }
    for (let i = 0; i < mechanics.length; i += 4) {
      add("mechanics", review ? tr("الميكانيكا والمراحل", "Mechanics and phases") : tr("الميكانيكا والمراحل المعتمدة", "Approved mechanics and phases"), mechanics.slice(i, i + 4), `-${i}`);
    }
  }
  // Retainers in the studio are free text. Legacy columns hold only fixed codes.
  const savedRetention = record.orthoCoreCase?.retention as Record<string, unknown> | undefined;
  const retention = { ...record.retention, ...savedRetention };
  add("retention_plan", tr("التثبيت والاستبقاء", "Retention & stability"), [
    value("تاريخ فك التقويم", "Debond date", retention.debondDate),
    value("المثبت العلوي", "Upper retainer", retention.upperRetainerType),
    value("المثبت السفلي", "Lower retainer", retention.lowerRetainerType),
    value("بروتوكول الارتداء", "Wear protocol", retention.wearProtocol),
  ]);
  const follow = core?.retention;
  add("retention_plan", tr("نتيجة العلاج والمتابعة", "Treatment outcome and follow-up"), [
    value("المحصلة مقابل الأهداف", "Outcome vs goals", follow?.finalOutcomeVsGoals),
    value("تاريخ التسليم", "Delivery", follow?.deliveryDate),
    value("التعاون", "Cooperation", follow?.cooperation),
    value("تغيرات بعد العلاج", "Post-treatment changes", follow?.postTreatmentChanges),
  ], "-outcome");
  if (Array.isArray(follow?.followUpSchedule)) {
    table("retention_plan", "schedule", tr("جدول المتابعة", "Follow-up schedule"),
      [tr("الفترة", "Interval"), tr("الموعد", "Due"), tr("الإنجاز", "Completed"), tr("الحالة", "Status")],
      follow.followUpSchedule.filter(item => item && (item.intervalLabel || item.dueDate || item.completedDate))
        .map(item => [item.intervalLabel || "—", item.dueDate || "—", item.completedDate || "—", item.status || "—"]), [4,3,3,2]);
  }
  if (input.studio) {
    if (input.clinicalNotes && Array.isArray(follow?.followUpSchedule)) {
      add("retention_plan",tr("متابعة التثبيت","Follow-up observations"),
        follow.followUpSchedule.map(v=>value(v?.intervalLabel,v?.intervalLabel,v?.notes)),"-observations");
    }
    const repairs = Array.isArray(follow?.repairsAndReplacements) ? follow.repairsAndReplacements : [];
    table("retention_plan","repair",tr("الإصلاحات والاستبدال","Repairs and replacements"),
      [tr("التاريخ","Date"),tr("الفك","Arch"),tr("المشكلة","Issue"),tr("الإجراء","Action")],
      repairs.filter(v=>v?.date || v?.issue || v?.actionTaken).map(v=>[v.date,v.jaw,v.issue,v.actionTaken].map(x=>x||"—")),[2,2,4,4]);
    table("retention_plan","recalls",tr("زيارات التثبيت","Retention reviews"),
      [tr("التاريخ","Date"),tr("الفترة","Interval"),tr("التعاون","Compliance"),tr("المثبت","Integrity"),tr("ملاحظات","Observations")],
      record.retention.followups.filter(v=>v?.date).map(v=>[v.date,v.intervalLabel,v.compliance,v.retainerIntegrity,
        [v.relapseObserved && tr("انتكاس مسجل","Recorded relapse"),input.clinicalNotes && v.notes].filter(Boolean).join(" · ")].map(x=>x||"—")),[2,2,2,2,4]);
  }
  const displayPhase = (phase: PresentationSessionInput["phase"]) =>
    rtl && phase && Object.hasOwn(PHASE_LABEL, phase) ? PHASE_LABEL[phase as OrthoPhase] : phase;
  const visits = input.sessionSummaries ?? [];
  const timelineOnly = brief && visits.length > 2;
  if (timelineOnly) {
    table("sessions_timeline","timeline",tr("سير العلاج","Treatment course"),
      [tr("التاريخ","Date"),tr("المرحلة","Phase"),tr("الإجراء","Procedure"),tr("العلوي","Upper wire"),tr("السفلي","Lower wire")],
      visits.map(v=>[v.date,displayPhase(v.phase)||"—",v.done||"—",v.upperWire||"—",v.lowerWire||"—"]),[1.7,2.2,4.5,1.8,1.8]);
  } else if (!brief && visits.length > 1 && visits.every(visit => visit.visitNumber && visit.date)) {
    table("sessions_timeline", "overview", tr("سجل الشدات", "Adjustment history"),
      [tr("الجلسة", "Visit"), tr("التاريخ", "Date"), tr("المرحلة", "Phase"), tr("العلوي", "Upper wire"),
        tr("السفلي", "Lower wire"), tr("المطاطات", "Elastics")],
      visits.map(v => [String(v.visitNumber), v.date, displayPhase(v.phase) || "—", v.upperWire || "—",
        v.lowerWire || "—", v.elastics || "—"]), [1,2,2,2.25,2.25,2.5]);
  }
  for (const session of timelineOnly ? [] : visits) {
    const heading = [tr("جلسة الشدّ", "Adjustment visit"),input.studio && session.visitNumber,
      input.studio && session.date].filter(Boolean).join(" · ");
    add("sessions_timeline", heading, [
      input.studio ? "" : value("التاريخ", "Date", session.date),
      value("المرحلة", "Phase", displayPhase(session.phase)),
      value("الإجراء", "Procedure", session.done),
      ...(input.studio && input.clinicalNotes && session.progressNotes
        ? session.progressNotes.split(/\r?\n/).filter(line => line.trim()).map((line,i) =>
          i ? line : value("تفاصيل المتابعة","Visit details",line)) : []),
      value("السلك العلوي", "Upper wire", session.upperWire),
      value("السلك السفلي", "Lower wire", session.lowerWire),
      value("المطاطات", "Elastics", session.elastics),
      brief ? "" : value("دوّنها", "Recorded by", session.clinician),
      numLine("العودة بعد", "Return in", session.nextWeeks, tr("أسابيع", "weeks")),
    ], `-${session.id}`);
  }

  // Photo admission and source/crop ownership are checked by the export route.
  // Preserve each selected document's actual pixels, aspect ratio and ID.
  const initial: EmbeddedSlideImage[] = [];
  const initialIds: number[] = [];
  const photos: PresentationSlideContent[] = [];
  const seen = new Set<number>();
  const selectedAssets = input.studio ? [...input.mediaAssets ?? []].sort((a,b) =>
    (a.stage ?? "Z").localeCompare(b.stage ?? "Z") || (a.takenOn ?? "").localeCompare(b.takenOn ?? "")) : input.mediaAssets ?? [];
  for (const asset of selectedAssets) {
    if (seen.has(asset.docId)) continue;
    seen.add(asset.docId);
    const size = imageSize(Buffer.from(asset.bytes.buffer, asset.bytes.byteOffset, asset.bytes.byteLength));
    if (!size) throw new Error("Unreadable dimensions for selected clinical photograph");
    if (asset.initialPhoto) {
      const cell = initial.length % 6;
      const scale = Math.min(inEmu(3.95) / size.width, inEmu(2.25) / size.height);
      const cx = Math.round(size.width * scale), cy = Math.round(size.height * scale);
      const column = rtl ? 2 - cell % 3 : cell % 3;
      initialIds.push(asset.docId);
      initial.push({
        bytes: asset.bytes, ext: asset.ext, cx, cy,
        x: inEmu(0.5 + column * 4.12) + Math.round((inEmu(3.95) - cx) / 2),
        y: inEmu(1.6 + Math.floor(cell / 3) * 2.42) + Math.round((inEmu(2.25) - cy) / 2),
      });
    }
    const scale = Math.min(inEmu(11.5) / size.width, inEmu(4.65) / size.height);
    const cx = Math.round(size.width * scale), cy = Math.round(size.height * scale);
    const label = input.studio ? photoLabel(asset,rtl) : `${tr("مستند", "Document")} #${asset.docId}`;
    const section = asset.adjustmentId ? "sessions_timeline" : asset.panoramic ? "opg" : asset.mode === "ceph" ? "ceph_trace"
      : asset.mode === "frontal" ? "proportions" : asset.mode?.startsWith("intraoral_") ? "clinical_exam" : "photo_results";
    const target = grouped.get(section) ?? [];
    const trace = traces.get(asset.docId);
    const photo: PresentationSlideContent = {
      id: `photo-${asset.docId}`, titleAr: asset.title || tr("صورة الحالة", "Case photograph"),
      subtitleAr: input.studio ? "" : [caseLabel, asset.stage, asset.panoramic && "OPG", asset.adjustmentId && `#${asset.adjustmentId}`].filter(Boolean).join(" · "),
      approvalBadgeAr: [label, trace?.tag].filter(Boolean).join(" · "), bulletsAr: [], footerAr: input.clinicName, rtl,
      photoIds: [asset.docId], photoAspect: size.width / size.height, drawing: trace?.drawing,
      images: [{ bytes: asset.bytes, ext: asset.ext, x: Math.round((12192000 - cx) / 2),
        y: inEmu(1.6) + Math.round((inEmu(4.65) - cy) / 2), cx, cy }],
    };
    const visit = asset.adjustmentId ? target.findIndex(slide => slide.id === `sessions_timeline-${asset.adjustmentId}`) : -1;
    if (visit >= 0) {
      let after = visit + 1;
      while (target[after]?.id.startsWith(`sessions_timeline-${asset.adjustmentId}-more-`) || target[after]?.photoIds) after++;
      target.splice(after, 0, photo);
    } else {
      const firstTable = target.findIndex(slide => !slide.photoIds);
      const original = input.includeCephOriginal && trace && asset.mode === "ceph"
        ? [{ ...photo, id: `original-${asset.docId}`, drawing: undefined, approvalBadgeAr: label,
            titleAr: tr("الأشعة الجانبية الأصلية", "Original lateral radiograph") }]
        : [];
      target.splice(firstTable < 0 ? target.length : firstTable, 0, ...original, photo);
    }
    grouped.set(section, target);
    if (input.selectedSlideIds && !input.selectedSlideIds.includes(section)) {
      // A selected document is still a photograph, without its excluded analysis.
      photos.push({ ...photo, drawing: undefined, approvalBadgeAr: label });
    }
  }
  if (initial.length > 1) {
    const montage: PresentationSlideContent[] = [];
    for (let i = 0; i < initial.length; i += 6) {
      montage.push({
        id: `initial_montage-${i}`, titleAr: tr("مجمع الصور الأولية المختارة (T0)", "Selected initial photos (T0)"),
        subtitleAr: caseLabel, approvalBadgeAr: "", footerAr: input.clinicName, rtl,
        images: initial.slice(i, i + 6), photoIds: initialIds.slice(i, i + 6), bulletsAr: [],
      });
    }
    grouped.set("initial_montage", montage);
  }
  if (input.studio) {
    const boards=photoBoards([...new Map((input.mediaAssets ?? []).map(a=>[a.docId,a])).values()],rtl,input.clinicName);
    grouped.set("initial_montage",boards.filter(b=>b.id.startsWith("montage-T0")));
    const progress=boards.filter(b=>!b.id.startsWith("montage-T0"));
    if (!input.selectedSlideIds || input.selectedSlideIds.includes("sessions_timeline")) {
      const later = new Map(selectedAssets.filter(a=>a.stage && ["T1","T2","T3"].includes(a.stage) && !a.adjustmentId)
        .map(a=>[a.docId,a.stage!]));
      const byStage = new Map<string,PresentationSlideContent[]>();
      for (const section of ["photo_results","proportions","clinical_exam","opg","ceph_trace"]) {
        if (input.selectedSlideIds && !input.selectedSlideIds.includes(section)) continue;
        const remaining=(grouped.get(section) ?? []).filter(s=>{
          const stage=s.photoIds?.length===1 && later.get(s.photoIds[0]);
          if (!stage) return true;
          const existing=byStage.get(stage) ?? [];
          existing.push(s);
          byStage.set(stage,existing);
          return false;
        });
        grouped.set(section,remaining);
      }
      const visits=grouped.get("sessions_timeline") ?? [];
      for (const stage of ["T1","T2","T3"]) {
        visits.push(...progress.filter(b=>b.id.startsWith("montage-"+stage)),...byStage.get(stage) ?? []);
      }
      grouped.set("sessions_timeline",visits);
    }
    if (progress.length) grouped.set("sessions_timeline",[...grouped.get("sessions_timeline") ?? [],...progress.filter(b=>b.id.startsWith("comparison-"))]);
  }
  grouped.set("selected_photos", photos);
  const ordered = new Set(input.selectedSlideIds ?? grouped.keys());
  // A positive, explicit photo selection always gets one slide per document.
  ordered.add("selected_photos");
  let slides = [...ordered].flatMap(id => grouped.get(id) ?? []);
  if (input.studio) {
    // Keep the clinical narrative uninterrupted. Move supporting material,
    // not numerical results, to a labelled appendix in the same selection.
    const appendix = slides.filter(s=>/-(?:methods|source)-[0-9]/.test(s.id));
    if (appendix.length) {
      const details = new Set(appendix);
      slides = slides.filter(s=>!details.has(s));
      slides.push(...appendix.map(s=>({...s,subtitleAr:tr("ملحق الطرق والمراجع","Methods and references")})));
    }
  }
  if (input.studio && slides[0]?.id==="cover") {
    // Pull the opening brief exclusively from selected, already gated sections.
    const summary: string[]=[];
    for (const id of ["case_history","problem_diagnosis-findings","problem_diagnosis","treatment_plan"]) {
      const pos=slides.findIndex(s=>s.id===id);
      if(pos<0) continue;
      const line=slides[pos].bulletsAr[0];
      if (!line || line.length>170) continue;
      summary.push(line);
      if (slides[pos].bulletsAr.length===1) slides.splice(pos,1);
      else slides[pos]={...slides[pos],bulletsAr:slides[pos].bulletsAr.slice(1)};
    }
    if (summary.length) slides.splice(1,0,{id:"summary", titleAr:tr("الملخص السريري","Clinical summary"),
      subtitleAr:caseLabel,approvalBadgeAr:"",footerAr:input.clinicName,bulletsAr:summary,rtl});
  }
  if (brief) slides = caseBrief(slides,new Set(selectedAssets.filter(a=>a.mode==="ceph").map(a=>a.docId)));
  if (!slides.length) {
    slides.push({
      id: "case", titleAr: caseLabel, subtitleAr: patientLabel, bulletsAr: [tr("لا توجد بيانات محددة للعرض.", "No recorded content was selected.")],
      approvalBadgeAr: "", footerAr: input.clinicName, rtl,
    });
  }
  if (review) {
    for (const slide of slides) {
      slide.approvalBadgeAr = [tr("مسودة للمراجعة", "Draft for review"), slide.approvalBadgeAr].filter(Boolean).join(" · ");
    }
  }
  return { clinicName: input.clinicName, generatedAt: new Date().toISOString(), anonymized: false,
    displayPatientLabel: patientLabel, slides, omittedUnapprovedNotes: [] };
}

/* ─────────────────────────── Pure-TS Editable OpenXML (.pptx) Builder ─────────────────────────── */

function xmlEscape(text: string): string {
  return String(text ?? "")
    // Strip illegal XML 1.0 control characters so pasted clinical text never corrupts OOXML
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
}

function buildStoredZip(files: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const entries = files.map((f) => {
    const nameBytes = encoder.encode(f.name);
    const rawBytes = typeof f.content === "string" ? encoder.encode(f.content) : f.content;
    const crc = crc32(rawBytes);
    // Compress XML/rels parts with standard DEFLATE (method 8) for 100% compatibility with
    // PowerPoint Desktop, PowerPoint for the Web (Edge Office Viewer), Google Slides, and OPC validators.
    // Binary PNG/JPEG media are already compressed and may also be deflated or stored cleanly.
    const isAlreadyCompressedMedia = /\.(png|jpg|jpeg)$/i.test(f.name);
    const compressedBytes = isAlreadyCompressedMedia ? rawBytes : new Uint8Array(deflateRawSync(rawBytes, { level: 6 }));
    const method = isAlreadyCompressedMedia ? 0 : 8;
    return { nameBytes, rawBytes, compressedBytes, method, crc };
  });

  let offset = 0;
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];

  for (const e of entries) {
    const isAsciiName = e.nameBytes.every((b) => b < 0x80);
    const zipFlags = isAsciiName ? 0x0000 : 0x0800;
    const localHeader = new Uint8Array(30 + e.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, zipFlags, true);
    lv.setUint16(8, e.method, true);
    lv.setUint16(10, 0x0000, true);
    lv.setUint16(12, 0x5941, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.compressedBytes.length, true);
    lv.setUint32(22, e.rawBytes.length, true);
    lv.setUint16(26, e.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(e.nameBytes, 30);

    localParts.push(localHeader, e.compressedBytes);

    const centralHeader = new Uint8Array(46 + e.nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, zipFlags, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(12, 0x0000, true);
    cv.setUint16(14, 0x5941, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.compressedBytes.length, true);
    cv.setUint32(24, e.rawBytes.length, true);
    cv.setUint16(28, e.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(e.nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + e.compressedBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildTableGraphicFrameXml(tbl: EmbeddedSlideTable, shapeId: number): string {
  const rtlAttr = tbl.rtl ? ' rtl="1"' : ' rtl="0"';
  const algn = tbl.rtl ? "r" : "l";
  const sz = Math.round((tbl.fontSizePt ?? 11) * 100);
  const totalGridW = tbl.colWidths.reduce((s, w) => s + w, 0) || tbl.cx;
  const gridCols = tbl.colWidths.map((w) => `<a:gridCol w="${w}"/>`).join("");
  const rowCount = Math.max(1, tbl.rows.length + 1);
  const rowH = Math.max(280000, Math.floor(tbl.cy / rowCount));

  const cellBorder = `<a:lnL w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnL><a:lnR w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnR><a:lnT w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnT><a:lnB w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnB>`;

  const headerCells = tbl.headers
    .map(
      (h) =>
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${algn}"${rtlAttr}/><a:r><a:rPr lang="ar-SA" sz="${sz}" b="1" dirty="0"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${xmlEscape(h)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="70000" marR="70000" marT="45000" marB="45000" anchor="ctr">${cellBorder}<a:solidFill><a:srgbClr val="0D2137"/></a:solidFill></a:tcPr></a:tc>`,
    )
    .join("");

  const bodyRows = tbl.rows
    .map((row, rIdx) => {
      const fill = rIdx % 2 === 0 ? "FFFFFF" : "F1F5F9";
      const cells = tbl.headers
        .map((_, cIdx) => {
          const val = row[cIdx] ?? "—";
          const rtl = /[\u0621-\u064A]/.test(val);
          const algn = rtl ? "r" : "l";
          const rtlAttr = rtl ? ' rtl="1"' : ' rtl="0"';
          return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${algn}"${rtlAttr}/><a:r><a:rPr lang="ar-SA" sz="${sz}" dirty="0"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${xmlEscape(val)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="70000" marR="70000" marT="40000" marB="40000" anchor="ctr">${cellBorder}<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill></a:tcPr></a:tc>`;
        })
        .join("");
      return `<a:tr h="${tbl.heights?.[rIdx+1] ?? rowH}">${cells}</a:tr>`;
    })
    .join("");

  return `<p:graphicFrame>
    <p:nvGraphicFramePr><p:cNvPr id="${shapeId}" name="Table${shapeId}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="${tbl.x}" y="${tbl.y}"/><a:ext cx="${totalGridW}" cy="${tbl.cy}"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl>
        <a:tblPr firstRow="1" bandRow="1" rtl="${tbl.rtl ? 1 : 0}"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>
        <a:tblGrid>${gridCols}</a:tblGrid>
        <a:tr h="${tbl.heights?.[0] ?? Math.max(340000, rowH)}">${headerCells}</a:tr>
        ${bodyRows}
      </a:tbl>
    </a:graphicData></a:graphic>
  </p:graphicFrame>`;
}

function buildCardShapeXml(card: EmbeddedSlideCard, shapeId: number): string {
  const rtl = card.rtl !== false;
  const rtlAttr = rtl ? ' algn="r" rtl="1"' : ' algn="l" rtl="0"';
  const sz = Math.round((card.fontSizePt ?? 14) * 100);
  const accent = card.accentHex || "1A3A5C";
  const titlePara = card.title
    ? `<a:p><a:pPr${rtlAttr}><a:spcAft><a:spcPts val="800"/></a:spcAft><a:buNone/></a:pPr><a:r><a:rPr lang="ar-SA" sz="${sz + 200}" b="1" dirty="0"><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${xmlEscape(card.title)}</a:t></a:r></a:p>`
    : "";
  const bodyParas = (card.bullets.length > 0 ? card.bullets : ["—"])
    .map(
      (b) =>
        `<a:p><a:pPr${rtlAttr}><a:spcAft><a:spcPts val="600"/></a:spcAft><a:buNone/></a:pPr><a:r><a:rPr lang="ar-SA" sz="${sz}" dirty="0"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>• ${xmlEscape(b)}</a:t></a:r></a:p>`,
    )
    .join("");

  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${shapeId}" name="Card${shapeId}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${card.x}" y="${card.y}"/><a:ext cx="${card.cx}" cy="${card.cy}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
      <a:ln w="12700"><a:solidFill><a:srgbClr val="C5D5E7"/></a:solidFill></a:ln>
    </p:spPr>
    <p:txBody>
      <a:bodyPr wrap="square" lIns="180000" rIns="180000" tIns="150000" bIns="120000"/>
      <a:lstStyle/>
      ${titlePara}${bodyParas}
    </p:txBody>
  </p:sp>`;
}

function buildPicShapeXml(img: EmbeddedSlideImage, rId: string, shapeId: number): string {
  const captionShape = img.caption
    ? `<p:sp>
        <p:nvSpPr><p:cNvPr id="${shapeId + 1}" name="Cap${shapeId}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${img.captionBox?.x ?? img.x}" y="${img.captionBox?.y ?? img.y+img.cy-240000}"/><a:ext cx="${img.captionBox?.cx ?? img.cx}" cy="${img.captionBox ? 354000 : 240000}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="0D2137"/></a:solidFill>
          <a:ln><a:noFill/></a:ln>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" lIns="60000" rIns="60000" tIns="30000" bIns="30000" anchor="ctr"/>
          <a:lstStyle/>
          <a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="ar-SA" sz="950" b="1" dirty="0"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${xmlEscape(img.caption)}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>`
    : "";

  return `<p:pic>
    <p:nvPicPr><p:cNvPr id="${shapeId}" name="Img${shapeId}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="${rId}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr>
      <a:xfrm><a:off x="${img.x}" y="${img.y}"/><a:ext cx="${img.cx}" cy="${img.cy}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
    </p:spPr>
  </p:pic>${captionShape}`;
}

function buildNineLevelsXml(opts: { sz: number; rtl: boolean; schemeClr?: string }): string {
  const algn = opts.rtl ? "r" : "l";
  const rtlBit = opts.rtl ? "1" : "0";
  const clr = opts.schemeClr ?? "tx1";
  const parts: string[] = [`<a:defPPr><a:defRPr lang="ar-SA"/></a:defPPr>`];
  for (let lvl = 1; lvl <= 9; lvl++) {
    const marL = (lvl - 1) * 457200;
    parts.push(
      `<a:lvl${lvl}pPr marL="${marL}" algn="${algn}" defTabSz="914400" rtl="${rtlBit}" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="${opts.sz}" kern="1200"><a:solidFill><a:schemeClr val="${clr}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${lvl}pPr>`,
    );
  }
  return parts.join("");
}

function buildSlideXmlAndRels(
  slide: PresentationSlideContent,
  slideNum: number,
  totalSlides: number,
  mediaCollector: Array<{ fileName: string; bytes: Uint8Array }>,
  mediaByDigest: Map<string, string>,
  branded: boolean,
): { slideXml: string; relsXml: string } {
  const rtl = slide.rtl !== false;
  let shapeId = 10;
  const relEntries: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
  ];
  const slideRelByFile = new Map<string, string>();
  let nextRelIdx = 2;
  const extraShapes: string[] = [];

  // Render embedded images (deduplicated across the package by SHA-256)
  if (slide.images && slide.images.length > 0) {
    for (const img of slide.images) {
      const digest = `${img.ext}:${createHash("sha256").update(img.bytes).digest("hex")}`;
      let fileName = mediaByDigest.get(digest);
      if (!fileName) {
        const mediaIdx = mediaCollector.length + 1;
        fileName = `image${mediaIdx}.${img.ext}`;
        mediaCollector.push({ fileName, bytes: img.bytes });
        mediaByDigest.set(digest, fileName);
      }
      let rId = slideRelByFile.get(fileName);
      if (!rId) {
        rId = `rId${nextRelIdx++}`;
        slideRelByFile.set(fileName, rId);
        relEntries.push(
          `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${fileName}"/>`,
        );
      }
      extraShapes.push(buildPicShapeXml(img, rId, shapeId));
      shapeId += 2;
    }
  }

  if (slide.drawing && slide.images?.length === 1) {
    extraShapes.push(drawingXml(slide.drawing, slide.images[0], () => shapeId++));
  }

  // Render native tables
  if (slide.tables && slide.tables.length > 0) {
    for (const tbl of slide.tables) {
      extraShapes.push(buildTableGraphicFrameXml(tbl, shapeId++));
    }
  }

  // Render cards
  if (slide.cards && slide.cards.length > 0) {
    for (const card of slide.cards) {
      extraShapes.push(buildCardShapeXml(card, shapeId++));
    }
  }

  // A dedicated brand relationship keeps the logo independent of clinical
  // pictures, their dimensions, tracing and the teaching export.
  const cover = slide.isCover;
  const brand = "0D2137", accent = "F5922E";
  if (branded) relEntries.push('<Relationship Id="rBrand" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../branding/center.png"/>');
  const shape = (x:number,y:number,w:number,h:number,fill:string,text="",size=14,color=brand,
    bold=false,align=rtl?"r":"l",name="Panel") => {
    const id=shapeId++;
    const direction=/[\u0621-\u064A]/.test(text);
    const bg=fill==="logo" ? '<a:blipFill><a:blip r:embed="rBrand"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>'
      : fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : "<a:noFill/>";
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}-${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${inEmu(x)}" y="${inEmu(y)}"/><a:ext cx="${inEmu(w)}" cy="${inEmu(h)}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${bg}<a:ln><a:noFill/></a:ln></p:spPr>
      ${text ? `<p:txBody><a:bodyPr anchor="ctr" wrap="square" lIns="0" rIns="0" tIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>
      <a:p><a:pPr algn="${align}" rtl="${direction ? 1 : 0}"/><a:r><a:rPr lang="${direction?"ar-SA":"en-US"}" b="${bold?1:0}" sz="${Math.round(size*100)}">
      <a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Arial"/><a:cs typeface="Arial"/></a:rPr>
      <a:t>${xmlEscape(text)}</a:t></a:r></a:p></p:txBody>` : ""}</p:sp>`;
  };
  const art:string[]=[];
  const align=rtl?"r":"l";
  if (cover) {
    const x=rtl?4.85:.74;
    const side=rtl?0:9.11;
    art.push(shape(side,0,4.22,7.5,"1A3A5C"),shape(rtl?4.17:9.11,0,.055,7.5,accent),
      shape(x,.63,7.72,.65,"",slide.footerAr,16,"FFFFFF",true),
      shape(rtl?11.55:x,1.78,1.04,.055,accent),
      shape(x,2.12,7.72,1.12,"",slide.titleAr,33,"FFFFFF",true),
      shape(x,6.5,7.72,.55,"",slide.approvalBadgeAr,14,accent,true));
    if (branded) art.push(shape(side+.55,2.36,3.11,2.631,"logo"));
    let y=3.56;
    for(const [i,line] of slide.bulletsAr.entries()) {
      const h=.47*Math.max(1,Math.ceil(line.length/38));
      art.push(shape(x,y,7.72,h,"",line,i?15:19,i?"CBD5E1":"FFFFFF",!i));
      y+=h+.08;
    }
  } else {
    const x=rtl?.55:1.89;
    art.push(shape(0,0,13.334,1.24,brand),shape(0,1.24,13.334,.042,accent));
    if (branded) art.push(shape(rtl?.45:11.94,.18,1.02,.863,"logo"));
    const title=slide.titleAr;
    art.push(shape(x,.10,10.9,.66,"",title,title.length>77?14:title.length>55?18:23,"FFFFFF",true),
      shape(x,.79,10.9,.31,"",[slide.subtitleAr,slide.approvalBadgeAr].filter(Boolean).join("   ·   "),11.5,"F8B56D"),
      shape(.55,6.85,12.23,.015,"CBD5E1"),
      shape(rtl?1.75:.55,6.97,11,.3,"",slide.footerAr,10,"475569",false,align),
      shape(rtl?.52:11.55,6.96,1.24,.32,"",slideNum+" / "+totalSlides,11,brand,true,"ctr"),
      shape(.55,6.833,12.23*slideNum/totalSlides,.043,accent));
    if (!extraShapes.length) {
      const costs=slide.bulletsAr.map(t=>Math.ceil(t.length/78)+.5);
      const available=4.97/(costs.reduce((a,b)=>a+b,0)||1);
      const heights=costs.map(c=>Math.min(available*c,Math.max(1.04,c*.47)));
      let y=1.5+(5.03-heights.reduce((a,b)=>a+b,0))/2;
      slide.bulletsAr.forEach((line,i)=>{
        const h=heights[i]-.08;
        const sep=line.indexOf(" · ");
        // Separate Latin wire codes from the RTL label; some readers otherwise
        // display the alloy ahead of its gauge (NiTi 016 rather than 016 NiTi).
        const wire = slide.id.startsWith("sessions_timeline-") && /^(السلك العلوي|السلك السفلي) · /.test(line);
        const labelled=(slide.id==="summary" || wire) && sep>0 && sep<=30 && line.length<76;
        art.push(shape(.65,y,12.03,h,"FFFFFF"),shape(rtl?12.62:.65,y,.06,h,i===0?accent:"3D7AB5"));
        if(labelled){
          art.push(shape(rtl?9.48:.95,y,2.9,h,"",line.slice(0,sep),13,"1A3A5C",true),
            shape(rtl?9.29:4,y+h*.18,.015,h*.64,"CBD5E1"),
            shape(rtl?.95:4.25,y,8.13,h,"",line.slice(sep+3),15,brand));
        } else art.push(shape(.95,y,11.44,h,"",line,15,brand));
        y+=heights[i];
      });
    }
  }

  const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld name="Slide ${slideNum}">
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${cover?brand:"F2F6FB"}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${art.join("")}
      ${extraShapes.join("")}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${relEntries.join("\n  ")}
</Relationships>`;

  return { slideXml, relsXml };
}

const THEME1_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AQLAN Ortho Theme">
  <a:themeElements>
    <a:clrScheme name="AQLAN">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="0D2137"/></a:dk2>
      <a:lt2><a:srgbClr val="F2F6FB"/></a:lt2>
      <a:accent1><a:srgbClr val="1A3A5C"/></a:accent1>
      <a:accent2><a:srgbClr val="F5922E"/></a:accent2>
      <a:accent3><a:srgbClr val="3D7AB5"/></a:accent3>
      <a:accent4><a:srgbClr val="10B981"/></a:accent4>
      <a:accent5><a:srgbClr val="64748B"/></a:accent5>
      <a:accent6><a:srgbClr val="0F294A"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:majorFont>
      <a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>`;

export function generateEditablePptxBytes(deck: PresentationDeck): Uint8Array {
  const slides = layoutSlides(
    deck.slides.length > 0
      ? deck.slides
      : [
          {
            id: "cover",
            titleAr: "عرض حالة تقويم الأسنان",
            subtitleAr: deck.displayPatientLabel,
            bulletsAr: [deck.clinicName],
            approvalBadgeAr: "سجل تقويم",
            footerAr: deck.clinicName,
          },
        ]);

  const mediaCollector: Array<{ fileName: string; bytes: Uint8Array }> = [];
  const mediaByDigest = new Map<string, string>();
  const builtSlides = slides.map((slide, i) =>
    buildSlideXmlAndRels(slide, i + 1, slides.length, mediaCollector, mediaByDigest, !deck.anonymized),
  );

  const slideOverrides = slides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )
    .join("");

  const slideRels = slides
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 6}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
    )
    .join("");

  const slideIdLst = slides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 6}"/>`)
    .join("");

  const slideTitlesVector = slides
    .map((s, i) => `<vt:lpstr>${xmlEscape(s.titleAr || `Slide ${i + 1}`)}</vt:lpstr>`)
    .join("");

  const isoNow = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const safeTitle = deck.anonymized ? "Orthodontics" : "عرض حالة تقويم الأسنان";
  const safeCreator = deck.anonymized ? "" : xmlEscape(deck.clinicName);
  const defaultRtl = slides[0]?.rtl !== false;

  const files: ZipEntryInput[] = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${slideOverrides}
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
    },
    {
      name: "docProps/core.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${safeTitle}</dc:title>
  <dc:creator>${safeCreator}</dc:creator>
  <cp:lastModifiedBy>${safeCreator}</cp:lastModifiedBy>
  <cp:revision>1</cp:revision>
  ${deck.anonymized ? "" : `<dcterms:created xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:modified>`}
</cp:coreProperties>`,
    },
    {
      name: "docProps/app.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <TotalTime>0</TotalTime>
  <Words>0</Words>
  <Application>Microsoft Office PowerPoint</Application>
  <PresentationFormat>Widescreen</PresentationFormat>
  <Paragraphs>0</Paragraphs>
  <Slides>${slides.length}</Slides>
  <Notes>0</Notes>
  <HiddenSlides>0</HiddenSlides>
  <MMClips>0</MMClips>
  <ScaleCrop>false</ScaleCrop>
  <HeadingPairs>
    <vt:vector size="6" baseType="variant">
      <vt:variant><vt:lpstr>Fonts Used</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>1</vt:i4></vt:variant>
      <vt:variant><vt:lpstr>Theme</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>1</vt:i4></vt:variant>
      <vt:variant><vt:lpstr>Slide Titles</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>${slides.length}</vt:i4></vt:variant>
    </vt:vector>
  </HeadingPairs>
  <TitlesOfParts>
    <vt:vector size="${slides.length + 2}" baseType="lpstr">
      <vt:lpstr>Arial</vt:lpstr>
      <vt:lpstr>AQLAN Ortho Theme</vt:lpstr>
      ${slideTitlesVector}
    </vt:vector>
  </TitlesOfParts>
  <LinksUpToDate>false</LinksUpToDate>
  <SharedDoc>false</SharedDoc>
  <HyperlinksChanged>false</HyperlinksChanged>
  <AppVersion>16.0000</AppVersion>
</Properties>`,
    },
    {
      name: "ppt/presentation.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1" autoCompressPictures="0">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slideIdLst}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
  <p:defaultTextStyle>${buildNineLevelsXml({ sz: 1800, rtl: defaultRtl })}</p:defaultTextStyle>
</p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${slideRels}
</Relationships>`,
    },
    {
      name: "ppt/presProps.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    },
    {
      name: "ppt/viewProps.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:normalViewPr horzBarState="maximized"><p:restoredLeft sz="15611" autoAdjust="0"/><p:restoredTop sz="94610" autoAdjust="0"/></p:normalViewPr><p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr><p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr><p:sorterViewPr><p:cViewPr><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:sorterViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`,
    },
    {
      name: "ppt/tableStyles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
    },
    {
      name: "ppt/theme/theme1.xml",
      content: THEME1_XML,
    },
    {
      name: "ppt/slideMasters/slideMaster1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>${buildNineLevelsXml({ sz: 3200, rtl: defaultRtl })}</p:titleStyle>
    <p:bodyStyle>${buildNineLevelsXml({ sz: 1800, rtl: defaultRtl })}</p:bodyStyle>
    <p:otherStyle>${buildNineLevelsXml({ sz: 1800, rtl: defaultRtl })}</p:otherStyle>
  </p:txStyles>
</p:sldMaster>`,
    },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/slideLayouts/slideLayout1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`,
    },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
    },
  ];

  if (!deck.anonymized) files.push({name:"ppt/branding/center.png",
    content:readFileSync(join(process.cwd(),"public","logo-white.png"))});
  // Add binary image parts inside ppt/media/
  for (const m of mediaCollector) {
    files.push({
      name: `ppt/media/${m.fileName}`,
      content: m.bytes,
    });
  }

  builtSlides.forEach(({ slideXml, relsXml }, i) => {
    const idx = i + 1;
    files.push({ name: `ppt/slides/slide${idx}.xml`, content: slideXml });
    files.push({ name: `ppt/slides/_rels/slide${idx}.xml.rels`, content: relsXml });
  });

  return buildStoredZip(files);
}
