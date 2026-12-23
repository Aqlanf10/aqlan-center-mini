export const DOCUMENT_PHOTO_APPEARANCE_SQL = `-- A presentation recipe is metadata on the same protected document.
-- Its original bytes, raster dimensions and diagnostic source stay unchanged.
ALTER TABLE public.patient_documents ADD COLUMN presentation_state jsonb;
`;
