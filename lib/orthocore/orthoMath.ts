export {
  ORTHO_FORMULA_VERSION,
  CLINICAL_ANALYSIS_REFERENCES,
  angleThreePoints,
  angleBetweenLines,
  acuteAngleBetweenLines,
  pointToLineDistanceMm,
  distanceMm,
} from "./math/geometry";
export type { ClinicalAnalysisReference, Point2D } from "./math/geometry";

export {
  reportableCephMetrics,
  CEPH_LANDMARKS_CATALOG,
  REQUIRED_CEPH_LANDMARKS_BY_SYSTEM,
  CEPH_NORM_BANDS,
  normalizeCephLandmarks,
  computeCephalometricMetrics,
  resolveCephSystemFromLabel,
  validateAndRecomputeCephAnalysis,
} from "./math/cephalometrics";
export type { CephSystemId, LandmarkDef } from "./math/cephalometrics";

export {
  PHOTO_LANDMARKS_CATALOG,
  computePhotoMetrics,
} from "./math/photometrics";
export type { PhotoModeId, PhotoLandmarkDef } from "./math/photometrics";

export {
  EDUCATIONAL_EXAMPLE_TOOTH_WIDTHS,
  EDUCATIONAL_EXAMPLE_SPACE_AVAILABLE,
  computeBoltonAndSpace,
  createEmptyPermanentCastInputs,
  EDUCATIONAL_EXAMPLE_PERMANENT_CAST,
  computePermanentModelSuite,
  createEmptyMixedDentitionInputs,
  EDUCATIONAL_EXAMPLE_MIXED_INPUTS,
  computeMixedDentitionSuite,
} from "./math/castAnalysis";
export type {
  PermanentCastInputs,
  MoyersConfidence,
  MixedDentitionInputs,
} from "./math/castAnalysis";

export { getCaseCompleteness } from "./math/completeness";
