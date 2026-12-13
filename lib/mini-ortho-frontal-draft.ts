import { randomUUID } from "node:crypto";
import type { DbClient } from "./db";
import { compileMiniFrontalTrace, verifyMiniFrontalRaster, type MiniFrontalDocumentRow } from "./mini-ortho-frontal-trace";

export const MINI_FRONTAL_DRAFTS_KEY = "miniFrontalDrafts";
export type SavedMiniFrontalDraft = Omit<Extract<ReturnType<typeof compileMiniFrontalTrace>, { ok: true }>, "ok"> & {
  id: string; createdAt: string; status: "draft"; imageWidth: number; imageHeight: number;
};

export async function prepareMiniFrontalDraft(
  client: Pick<DbClient, "query">,
  scope: { patientId: number; caseId: number },
  current: Record<string, unknown> | null | undefined,
  input: unknown,
) {
  const documentId = (input as { documentId?: unknown } | null | undefined)?.documentId;
  if (typeof documentId !== "number" || !Number.isSafeInteger(documentId) || documentId <= 0 || documentId > 2147483647) {
    return { ok: false, status: 422, code: "FRONTAL_DOCUMENT_REQUIRED", message: "اختر صورة الوجه الأمامية المطابقة." } as const;
  }
  const { rows: [document] } = await client.query<MiniFrontalDocumentRow>(
    `SELECT id, patient_id AS "patientId", ortho_case_id AS "orthoCaseId", kind,
            photo_view AS "photoView", photo_stage AS "photoStage", mime_type AS "mimeType",
            width, height, removed_at AS "removedAt"
       FROM patient_documents
      WHERE id=$1 AND patient_id=$2 AND ortho_case_id=$3 AND removed_at IS NULL AND parent_document_id IS NULL
      FOR SHARE`,
    [documentId, scope.patientId, scope.caseId],
  );
  const raster = document && verifyMiniFrontalRaster(scope, document);
  if (!raster) return { ok: false, status: 404, code: "FRONTAL_SOURCE_UNAVAILABLE",
    message: "الصورة المطلوبة غير متاحة في هذه الحالة." } as const;
  const result = compileMiniFrontalTrace(scope, raster, input);
  if (!result.ok) return { ok: false, status: 422, code: `FRONTAL_TRACE_${result.reason.toUpperCase()}`,
    message: "تعذّر حفظ المسودة. راجع الصورة والمعالم والمرجع المقاس." } as const;
  const found = current?.[MINI_FRONTAL_DRAFTS_KEY];
  const prior = Array.isArray(found) ? found : [];
  if (prior.length >= 64) return { ok: false, status: 422, code: "FRONTAL_DRAFT_LIMIT",
    message: "بلغت الحالة حد المسودات؛ لم تُحذف أي مسودة." } as const;
  const { documentId: sourceId, stage, formulaVersion, metrics, landmarks, calibration } = result;
  const draft: SavedMiniFrontalDraft = {
    documentId: sourceId, stage, formulaVersion, metrics, landmarks, calibration,
    imageWidth: raster.width, imageHeight: raster.height,
    id: `mini-frontal-${randomUUID()}`, createdAt: new Date().toISOString(), status: "draft",
  };
  return { ok: true, orthoCoreCase: { ...current, [MINI_FRONTAL_DRAFTS_KEY]: [draft, ...prior] }, draftId: draft.id } as const;
}
