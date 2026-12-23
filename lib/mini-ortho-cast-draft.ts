import { randomUUID } from "node:crypto";
import { calculateMiniCastDraft, recordedMiniCastStage } from "./mini-ortho-cast-input";

export const MINI_CAST_DRAFTS_KEY = "miniCastDrafts";
export type SavedMiniCastDraft = Extract<ReturnType<typeof calculateMiniCastDraft>, { ok: true }> & {
  id: string;
  createdAt: string;
  status: "draft";
};

export function prepareMiniCastDraft(current: Record<string, unknown> | null | undefined, input: unknown) {
  const checked = calculateMiniCastDraft(input, recordedMiniCastStage(current));
  if (!checked.ok) return {
    ok: false, status: 422, code: checked.code,
    message: checked.code === "CAST_STAGE_MISMATCH"
      ? "سجّل مرحلة الأسنان المطابقة في الفحص داخل هذه الحالة أولاً."
      : "مدخلات قياسات القوالب غير صالحة.",
  } as const;
  const stored = current?.[MINI_CAST_DRAFTS_KEY];
  const prior = Array.isArray(stored) ? stored : [];
  if (prior.length >= 64) return {
    ok: false, status: 422, code: "CAST_DRAFT_LIMIT",
    message: "بلغت الحالة الحد المسموح من مسودات القوالب؛ لم تُحذف أي مسودة.",
  } as const;
  const { measurements } = checked.input;
  const numericFields = Object.entries(measurements).filter(([key]) => key !== "moyersConfidence").map(([, v]) => v);
  const hasMeasurement = (value: unknown): boolean =>
    typeof value === "number" || (value !== null && typeof value === "object" &&
      Object.values(value).some(hasMeasurement));
  if (!numericFields.some(hasMeasurement) && !(checked.input.stage === "permanent" &&
      (Object.keys(checked.input.toothWidths).length > 0 ||
      checked.input.spaceAvailableUpper !== null || checked.input.spaceAvailableLower !== null))) return {
    ok: false, status: 422, code: "CAST_MEASUREMENTS_REQUIRED", message: "أدخل قياسًا واحدًا على الأقل قبل الحفظ.",
  } as const;

  const draft: SavedMiniCastDraft = {
    ...checked, id: `mini-cast-${randomUUID()}`, status: "draft", createdAt: new Date().toISOString(),
  };
  return { ok: true, draftId: draft.id, orthoCoreCase: { ...current, [MINI_CAST_DRAFTS_KEY]: [draft, ...prior] } } as const;
}
