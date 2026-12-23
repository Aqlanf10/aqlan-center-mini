import { randomUUID } from "node:crypto";
import type { DbClient } from "./db";
import {
  compileMiniFacialTrace,
  isMiniFacialView,
  verifyMiniFacialRaster,
  type MiniFacialDocumentRow,
} from "./mini-ortho-facial-trace";

export const MINI_FACIAL_DRAFTS_KEY = "miniFacialDrafts";

export type SavedMiniFacialDraft = Omit<Extract<ReturnType<typeof compileMiniFacialTrace>, { ok: true }>, "ok"> & {
  id: string;
  version: number;
  createdAt: string;
  status: "draft";
  imageWidth: number;
  imageHeight: number;
};

export async function prepareMiniFacialDraft(
  client: Pick<DbClient, "query">,
  scope: { patientId: number; caseId: number },
  current: Record<string, unknown> | null | undefined,
  input: unknown,
) {
  const payload = input as { documentId?: unknown; view?: unknown } | null | undefined;
  const documentId = payload?.documentId;
  const requestedView = isMiniFacialView(payload?.view) ? payload.view : undefined;
  if (typeof documentId !== "number" || !Number.isSafeInteger(documentId) || documentId <= 0 || documentId > 2147483647) {
    return { ok: false, status: 422, code: "FACIAL_DOCUMENT_REQUIRED", message: "اختر الصورة السريرية المطابقة." } as const;
  }

  const { rows: [document] } = await client.query<MiniFacialDocumentRow>(
    `SELECT id, patient_id AS "patientId", ortho_case_id AS "orthoCaseId", kind,
            photo_view AS "photoView", photo_stage AS "photoStage", mime_type AS "mimeType",
            width, height, removed_at AS "removedAt"
       FROM patient_documents
      WHERE id=$1 AND patient_id=$2 AND ortho_case_id=$3 AND removed_at IS NULL AND parent_document_id IS NULL
      FOR SHARE`,
    [documentId, scope.patientId, scope.caseId],
  );

  const raster = document && verifyMiniFacialRaster(scope, document, requestedView);
  if (!raster) {
    return {
      ok: false,
      status: 404,
      code: "FACIAL_SOURCE_UNAVAILABLE",
      message: "الصورة المطلوبة غير متاحة لهذه الحالة.",
    } as const;
  }

  const result = compileMiniFacialTrace(scope, raster, input);
  if (!result.ok) {
    return {
      ok: false,
      status: 422,
      code: `FACIAL_TRACE_${result.reason.toUpperCase()}`,
      message: "تعذّر حفظ مسودة تحليل الوجه. راجع الصورة والمعالم والمرجع المقاس.",
    } as const;
  }

  const found = current?.[MINI_FACIAL_DRAFTS_KEY];
  const prior = Array.isArray(found) ? found : [];
  if (prior.length >= 64) {
    return {
      ok: false,
      status: 422,
      code: "FACIAL_DRAFT_LIMIT",
      message: "بلغت الحالة حد المسودات؛ لم تُحذف أي مسودة.",
    } as const;
  }

  const version =
    prior.reduce<number>((max, row: Partial<SavedMiniFacialDraft> | null) => {
      if (
        row?.documentId === result.documentId &&
        row.stage === result.stage &&
        row.view === result.view &&
        typeof row.version === "number" &&
        Number.isSafeInteger(row.version) &&
        row.version > max
      ) {
        return row.version;
      }
      return max;
    }, 0) + 1;

  const { documentId: sourceId, stage, view, formulaVersion, metrics, landmarks, calibration } = result;
  const draft: SavedMiniFacialDraft = {
    documentId: sourceId,
    stage,
    view,
    formulaVersion,
    metrics,
    landmarks,
    calibration,
    imageWidth: raster.width,
    imageHeight: raster.height,
    id: `mini-facial-${randomUUID()}`,
    version,
    createdAt: new Date().toISOString(),
    status: "draft",
  };

  return {
    ok: true,
    orthoCoreCase: { ...current, [MINI_FACIAL_DRAFTS_KEY]: [draft, ...prior] },
    draftId: draft.id,
  } as const;
}
