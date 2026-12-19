import type { PresentationDeck, PresentationSlideContent } from "./ortho-case-presentation";
import type { OrthoWorkspaceRecord } from "./ortho-workspace-types";

// Separate output model: no patient object, media, user-supplied captions,
// filenames, dates, clinical narrative, identifiers or drawing coordinates.
const codes = new Set(`SNA SNB ANB SND CONV FH_AB JARABAK AB_MAND PP_FH SN_OCCL POG_NB_D U1_APOG YAXIS Y_AXIS_FH AB_PLANE A_NPERP CANT_OCCLUSAL CONVEXITY_DEG FACIAL_ANGLE KIM_CF L1_OP_DOWNS MM_DIFF POG_NPERP
  INTRA_BUCCAL_OJ_MM INTRA_CANINE_SAGITTAL_MM INTRA_GOLDEN_RATIO INTRA_MOLAR_SAGITTAL_MM INTRA_OCCLUSAL_CANT INTRA_OVERBITE_MM
  INTRA_OVERBITE_PCT INTRA_U1_INCLINATION INTRA_ZENITH_CANT OCC_ARCH_DEPTH OCC_ARCH_RATIO OCC_INTERCANINE_W OCC_INTERMOLAR_W
  OCC_INTERPREMOLAR_W OCC_TRANSVERSE_SYMMETRY BOLTON_ANT WITS_MM FMA SN_GOGN IMPA FMIA INTERINCISAL U1_SN U1_NA_DEG U1_NA_MM
  L1_NB_DEG L1_NB_MM LAFH LAFH_RATIO JARABAK_SUM ARTICULAR_ANGLE GONIAL_ANGLE SADDLE_ANGLE FACIAL_AXIS
  NASOLABIAL NASOLABIAL_PN LS_ELINE LI_ELINE ODI APDI CO_A CO_GN OVERJET OVERBITE
  FACIAL_UPPER_THIRD FACIAL_MID_THIRD FACIAL_LOWER_THIRD COMMISSURE_CANT MIDLINE_SHIFT_PHOTO NOSE_MOUTH_RATIO
  PHOTO_CONVEXITY PHOTO_NASOLABIAL PHOTO_MENTOLABIAL PHOTO_LS_E PHOTO_LI_E BUCCAL_CORRIDOR INCISOR_DISPLAY_PCT
  GINGIVAL_DISPLAY_MM SMILE_ARC_PARALLEL SMILE_MIDLINE_SHIFT INTRA_MIDLINE_DEV_MM INTRA_MIDLINE_DEV_PCT
  BOLTON_U6 BOLTON_L6 BOLTON_ANT_RATIO BOLTON_ANT_EXCESS BOLTON_U12 BOLTON_L12 BOLTON_ALL_RATIO BOLTON_ALL_EXCESS
  SPACE_REQ_U10 SPACE_DISC_U SPACE_REQ_L10 SPACE_DISC_L CAREY_NET_LOWER PONT_PREMOLAR_IDEAL PONT_MOLAR_IDEAL
  LITTLE_SUM MIX_SUM_UPPER_INC MIX_SUM_LOWER_INC MOYERS_PRED_U MOYERS_PRED_L TJ_PRED_U TJ_PRED_L`.split(/\s+/));
const units = new Set(["deg", "mm", "%", "ratio", "°"]);

// Use only the route's permission-filtered, stage/image-matched projection.
export function teachingPresentation(record: OrthoWorkspaceRecord, lang: "ar" | "en", review: boolean,
  selected?: string[]): PresentationDeck | null {
  const rtl = lang === "ar";
  const tr = (ar: string, en: string) => rtl ? ar : en;
  const title = tr("نسخة تعليمية بلا هوية", "De-identified teaching copy");
  const groups = new Map([
    ["cephalometric", ["ceph_results", tr("السيفالو", "Cephalometry")]],
    ["photo_analysis", ["photo_results", tr("قياسات الصور", "Photo measurements")]],
    ["cast_bolton", ["model_results", tr("الأسنان الدائمة", "Permanent dentition")]],
    ["mixed_dentition", ["model_results", tr("الأسنان المختلطة", "Mixed dentition")]],
  ]);
  const views = new Map([
    ["intraoral_left",tr("يسار","Left")],["intraoral_right",tr("يمين","Right")],
    ["intraoral_upper",tr("علوي","Upper")],["intraoral_lower",tr("سفلي","Lower")],
    ["intraoral_frontal",tr("أمامي","Frontal occlusion")],["frontal",tr("الوجه الأمامي","Frontal")],
    ["profile",tr("الجانب","Profile")],["smile",tr("الابتسامة","Smile")],
  ]);
  const slides: PresentationSlideContent[] = [];
  const analyses = record.orthoCoreCase?.analyses;
  if (!Array.isArray(analyses)) return null;
  for (const a of analyses) {
    const group = groups.get(a?.analysisType);
    if (!group || !Array.isArray(a.metrics)) continue;
    const section = a.photoViewMode === "frontal" ? "proportions"
      : String(a.photoViewMode).startsWith("intraoral_") ? "clinical_exam" : group[0];
    if (selected && !selected.includes(section)) continue;
    const draft = a.approvalStatus === "draft";
    if (draft ? !review : (!a.approvedAt || !a.approvedBy || (a.approvalStatus && a.approvalStatus !== "approved"))) continue;
    const rows: string[][] = [];
    for (const metric of a.metrics) {
      if (!codes.has(metric?.key) || !units.has(metric.unit) || !Number.isFinite(metric.value) ||
        ((metric.requiresCalibration || metric.unit === "mm") && a.calibrationValid !== true)) continue;
      rows.push([metric.key, String(metric.value), metric.unit]);
    }
    const stage = ["T0", "T1", "T2", "T3"].includes(a.stage) ? a.stage : "";
    for (let i = 0; i < rows.length; i += 7) {
      const page = rows.slice(i, i + 7);
      slides.push({
        id: `teaching-${slides.length + 1}`, titleAr: [group[1], views.get(a.photoViewMode), stage].filter(Boolean).join(" · "),
        subtitleAr: title, footerAr: title, rtl, bulletsAr: [],
        approvalBadgeAr: draft ? tr("مسودة للمراجعة", "Draft for review") : tr("معتمد", "Approved"),
        tables: [{ x: 610000, y: 1450000, cx: 10972800, cy: 4200000, colWidths: [6400800, 2286000, 2286000],
          headers: [tr("القياس", "Measurement"), tr("القيمة", "Value"), tr("الوحدة", "Unit")], rows: page, rtl }],
      });
    }
  }
  return slides.length ? { clinicName: "", displayPatientLabel: title, generatedAt: new Date().toISOString(),
    anonymized: true, slides, omittedUnapprovedNotes: [] } : null;
}
