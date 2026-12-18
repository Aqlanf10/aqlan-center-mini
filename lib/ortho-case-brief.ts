import type { PresentationSlideContent as Slide } from "./ortho-case-presentation";

// This is a display selection, never a score or a clinical ranking. A missing
// measure is not recomputed, and each analysis revision keeps its own table.
const core = new Set([
  "SNA","SNB","ANB","WITS_MM","FMA","YAXIS","IMPA","U1_SN","NASOLABIAL","NASOLABIAL_PN",
  "BOLTON_ANT_RATIO","BOLTON_ALL_RATIO","SPACE_DISC_U","SPACE_DISC_L","REC_OVERJET","REC_OVERBITE",
  "MOYERS_PRED_U","MOYERS_PRED_L","TJ_PRED_U","TJ_PRED_L","LEEWAY_TOTAL_L","LEEWAY_TOTAL_U",
]);
export function briefRows(rows: string[][], keys: string[]) {
  const selected = rows.filter((_,i)=>core.has(keys[i]));
  return selected.length ? selected : rows.slice(0,5);
}

// Operate on the already selected and permission-filtered slides only.
// Boards only contain the source pixels. A traced photo carries additional
// editable geometry and its review status, even for a single saved point.
// Keep that slide and retain the separate lateral original when requested.
export function caseBrief(slides: Slide[], cephIds: Set<number>): Slide[] {
  const comparisons = new Set(slides.filter(s=>s.id.startsWith("comparison-")).flatMap(s=>s.photoIds ?? []));
  const boards = slides.filter(s=>s.id.startsWith("montage-"));
  const grouped = new Set([...comparisons,...boards.flatMap(s=>s.photoIds ?? [])]);
  const hasExam = slides.some(s=>s.id==="clinical_exam");
  const hasPlan = slides.some(s=>s.id==="treatment_plan");
  const hasHistory = slides.some(s=>s.id==="case_history");
  const output: Slide[] = [];
  for (const slide of slides) {
    const id=slide.id;
    if (id.startsWith("photo-") && !slide.drawing && slide.photoIds?.length===1 &&
        grouped.has(slide.photoIds[0]) && !cephIds.has(slide.photoIds[0])) continue;
    if (/^montage-T[123]-/.test(id) && slide.photoIds?.every(n=>comparisons.has(n))) continue;
    if (/-(methods|source)-\d/.test(id)) continue;
    if (hasHistory && id.startsWith("case_history-")) continue;
    if (hasExam && /^clinical_exam-(extraoral|intraoral|details)/.test(id)) continue;
    if (/^problem_diagnosis-(detail|evidence)-/.test(id)) continue;
    if (/^treatment_plan-matrix-/.test(id) && hasPlan && slides.some(s=>s.id.startsWith("objectives-"))) continue;
    if (/^retention_plan-(schedule|repair|recalls)/.test(id) && slides.some(s=>s.id==="retention_plan")) continue;
    const last = output.at(-1);
    // Reassemble the main findings before the layout pass paginates by actual text length.
    if (last && ((id==="retention_plan-outcome" && last.id==="retention_plan") ||
        (id==="problem_diagnosis-findings" && last.id==="problem_diagnosis") ||
        (id==="treatment_plan-requirements" && last.id==="treatment_plan") ||
        (id.startsWith(last.id+"-more-") && !slide.tables && !last.tables))) {
      output[output.length-1]={...last,bulletsAr:[...last.bulletsAr,...slide.bulletsAr]};
    } else output.push(slide);
  }
  return output;
}
