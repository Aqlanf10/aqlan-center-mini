export const DOCUMENT_PRESENTATION_COPY_VIEW = "edited_copy";
const EDITABLE_RASTERS = new Set(["image/png", "image/jpeg", "image/webp"]);

interface PhotoSource {
  id: number;
  title: string;
  isImage: boolean;
  mimeType: string;
  removedAt: string | null;
  takenOn: string | null;
  orthoCaseId: number | null;
  parentDocumentId?: number | null;
  photoView?: string | null;
}

export function canEditDocumentRaster(source: PhotoSource): boolean {
  return source.isImage && EDITABLE_RASTERS.has(source.mimeType) && !source.removedAt
    && source.parentDocumentId == null && source.photoView !== DOCUMENT_PRESENTATION_COPY_VIEW
    && Number.isSafeInteger(source.id) && source.id > 0;
}

export function presentationCopyForm(file: Blob, source: PhotoSource, eyeAreaMasked: boolean): FormData {
  if (!canEditDocumentRaster(source) || !EDITABLE_RASTERS.has(file.type) || file.size === 0) {
    throw new Error("تعذّر تجهيز نسخة العرض.");
  }
  const form = new FormData();
  const extension = file.type === "image/jpeg" ? "jpg" : file.type.slice("image/".length);
  form.set("file", file, `presentation-copy.${extension}`);
  form.set("kind", "photo");
  form.set("title", eyeAreaMasked ? "نسخة عرض مع حجب العينين" : `${source.title.slice(0, 95)} (نسخة عرض معدلة)`);
  form.set("parentDocumentId", String(source.id));
  form.set("photoView", DOCUMENT_PRESENTATION_COPY_VIEW);
  if (source.orthoCaseId !== null) form.set("orthoCaseId", String(source.orthoCaseId));
  if (source.takenOn) form.set("takenOn", source.takenOn);
  // Never copy diagnostic view/stage, calibration, or a visit/adjustment link.
  return form;
}
