import type { OrthoWorkspaceRecord } from "./ortho-workspace-types";
import type { PresentationMediaAsset } from "./ortho-case-presentation";
import type { SavedMiniCastDraft } from "./mini-ortho-cast-draft";
import type { SavedMiniFacialDraft } from "./mini-ortho-facial-draft";
import type { SavedMiniFrontalDraft } from "./mini-ortho-frontal-draft";
import { describeMiniCastDraftTitle, extractUnifiedMiniCastMetrics } from "./mini-ortho-cast-results";
import { facialViewToPhotoMode } from "./mini-ortho-facial-trace";
import { isAnalysisOfficiallyApproved } from "./orthocore/approvalGovernance";
import { isScannerDraft } from "./mini-ortho-scanner";

// The route supplies the permission-filtered snapshot and the exact selected
// originals. A view, edited image or measurement from another version is not
// a substitute. Never update a clinical record while preparing an export.
export function presentationRecord(record: OrthoWorkspaceRecord, assets: PresentationMediaAsset[], review: boolean) {
  const oc = record.orthoCoreCase;
  if (!oc) return record;
  const sources = new Map(assets.map(asset => [`doc-${asset.docId}`, asset]));
  const seen = new Set<string>();
  const analyses: unknown[] = [];
  const active = (entry: { status?: string; archivedAt?: string; archived?: boolean }) =>
    !entry.archivedAt && !entry.archived && entry.status !== "archived";
  const rows = Array.isArray(oc.analyses) ? oc.analyses : [];
  for (const row of rows) {
    if (!row || !active(row) || row.approvalStatus === "archived") continue;
    // A saved trace never needs pending geometry. Do not export a partial
    // set of measurements with a different set of points.
    if (row.suggestedKeys?.length || row.unreviewedKeys?.length) continue;
    const signed = row.status !== "draft" && row.approvedBy && row.approvedAt && (row.analysisType === "cephalometric" && typeof row.id === "string" && row.id.startsWith("mini-ceph-") ? isAnalysisOfficiallyApproved(row) : (!row.approvalStatus || row.approvalStatus === "approved"));
    if (!signed && !(review && row.approvalStatus === "draft")) continue;
    if (row.analysisType === "cephalometric" || row.analysisType === "photo_analysis") {
      const asset = sources.get(row.linkedMediaId);
      const mode = row.analysisType === "cephalometric" ? "ceph" : row.photoViewMode;
      if (!asset || !mode || asset.mode !== mode || !asset.stage || asset.stage !== row.stage ||
          row.rasterWidth !== asset.width || row.rasterHeight !== asset.height) continue;
    } else if (!signed && !isScannerDraft(row)) continue;
    const key = [row.analysisType, row.linkedMediaId, row.stage, row.photoViewMode].join("/");
    if (seen.has(key)) continue;
    seen.add(key);
    analyses.push(row);
  }
  if (review) {
    const frontal: SavedMiniFrontalDraft[] = Array.isArray(oc.miniFrontalDrafts) ? oc.miniFrontalDrafts : [];
    const facial: SavedMiniFacialDraft[] = Array.isArray(oc.miniFacialDrafts) ? oc.miniFacialDrafts : [];
    for (const draft of [...frontal, ...facial]) {
      if (draft?.status !== "draft" || !active(draft)) continue;
      const mode = "view" in draft ? facialViewToPhotoMode(draft.view) : "frontal";
      const linkedMediaId = `doc-${draft.documentId}`;
      const asset = sources.get(linkedMediaId);
      if (!asset || asset.mode !== mode || asset.stage !== draft.stage ||
          asset.width !== draft.imageWidth || asset.height !== draft.imageHeight) continue;
      const key = ["photo_analysis", linkedMediaId, draft.stage, mode].join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      analyses.push({
        ...draft, analysisType: "photo_analysis", linkedMediaId, approvalStatus: "draft",
        photoViewMode: mode, calibrationValid: !!draft.calibration, templateName: asset.title,
      });
    }
    const casts: SavedMiniCastDraft[] = Array.isArray(oc.miniCastDrafts) ? oc.miniCastDrafts : [];
    for (const cast of casts) {
      if (cast?.status !== "draft" || !active(cast) || !cast.input || !cast.computed || seen.has(cast.input.stage)) continue;
      seen.add(cast.input.stage);
      analyses.push({
        analysisType: cast.input.stage === "mixed" ? "mixed_dentition" : "cast_bolton",
        approvalStatus: "draft", calibrationValid: true, metrics: extractUnifiedMiniCastMetrics(cast),
        ...(cast.input.stage === "permanent"
          ? { toothWidths: cast.input.toothWidths, spaceAvailableUpper: cast.input.spaceAvailableUpper,
              spaceAvailableLower: cast.input.spaceAvailableLower }
          : { mixedInputs: cast.input.measurements, castTitleAr: describeMiniCastDraftTitle(cast, "ar"), castTitleEn: describeMiniCastDraftTitle(cast, "en") }),
        createdAt: cast.createdAt,
      });
    }
  }
  return { ...record, orthoCoreCase: { ...oc, analyses } };
}
