import PptxGenJS from './ooxmlPptxWriter';
import { DocumentFinalitySummary } from './approvalGovernance';
import {
  CasePresentationExportOptions,
  DEFAULT_SLIDES,
  PresentationSlideConfig,
  createPptxSlideContext,
} from './pptx/theme-and-helpers';
import {
  renderCoverSlide,
  renderInterviewSlide,
  renderMontageSlide,
} from './pptx/slides-overview';
import {
  renderExtraoralProfileSmileSlides,
  renderExtraoralProportionsSlides,
  renderIntraoralExamSlides,
  renderOpgSlide,
} from './pptx/slides-clinical';
import {
  renderCastBoltonSlides,
  renderCephAnalysisSlides,
  renderCephXraySlides,
} from './pptx/slides-analysis';
import {
  renderDiagnosisSlides,
  renderMechanotherapySlides,
  renderObjectivesSlides,
  renderPlanMatrixSlides,
} from './pptx/slides-plan';
import {
  renderAdjustmentsSlides,
  renderRetentionClosingSlides,
} from './pptx/slides-progress';

export { DEFAULT_SLIDES };
export type { PresentationSlideConfig, CasePresentationExportOptions };

export async function buildCasePresentationPptx(
  options: CasePresentationExportOptions,
): Promise<{ pptx: PptxGenJS; filename: string; finality: DocumentFinalitySummary }> {
  const ctx = createPptxSlideContext(options);

  // ═════════════════════════════════════════════════════════════════════════════
  // ACADEMIC CASE CONFERENCE SLIDE ENGINE
  // ═════════════════════════════════════════════════════════════════════════════
  for (const cfg of options.slides.filter((s) => s.enabled)) {
    if (cfg.id === 'cover') {
      renderCoverSlide(ctx);
    } else if (cfg.id === 'interview') {
      renderInterviewSlide(ctx);
    } else if (cfg.id === 'montage') {
      await renderMontageSlide(ctx);
    } else if (cfg.id === 'extraoral_profile_smile') {
      await renderExtraoralProfileSmileSlides(ctx);
    } else if (cfg.id === 'extraoral_proportions') {
      await renderExtraoralProportionsSlides(ctx);
    } else if (cfg.id === 'intraoral_exam') {
      await renderIntraoralExamSlides(ctx);
    } else if (cfg.id === 'opg') {
      await renderOpgSlide(ctx);
    } else if (cfg.id === 'ceph_xray') {
      await renderCephXraySlides(ctx);
    } else if (cfg.id === 'ceph_analysis') {
      renderCephAnalysisSlides(ctx);
    } else if (cfg.id === 'cast_bolton') {
      await renderCastBoltonSlides(ctx);
    } else if (cfg.id === 'diagnosis') {
      renderDiagnosisSlides(ctx);
    } else if (cfg.id === 'objectives') {
      renderObjectivesSlides(ctx);
    } else if (cfg.id === 'plan_matrix') {
      renderPlanMatrixSlides(ctx);
    } else if (cfg.id === 'mechanotherapy') {
      renderMechanotherapySlides(ctx);
    } else if (cfg.id === 'adjustments') {
      await renderAdjustmentsSlides(ctx);
    } else if (cfg.id === 'retention_closing') {
      renderRetentionClosingSlides(ctx);
    }
  }

  const langTag = ctx.isAr ? 'ar' : 'en';
  const statusTag = ctx.finality.isOfficialFinal ? 'final' : 'draft';
  const filename = `${ctx.patient.caseNumber}${ctx.anonymize ? '_anonymized' : ''}_${statusTag}_case_presentation_${langTag}.pptx`;
  return { pptx: ctx.pptx, filename, finality: ctx.finality };
}

export async function exportCaseToPowerPoint(options: CasePresentationExportOptions) {
  const { pptx, filename } = await buildCasePresentationPptx(options);
  await pptx.writeFile({ fileName: filename });
}
