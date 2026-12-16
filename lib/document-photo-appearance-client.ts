import { normalizePhotoAppearance, type DocumentPhotoAppearance } from "./document-photo-appearance";
import { createDefaultPhotoEditorState, type PhotoEditorState } from "./photo-editor-engine";

/** Revision zero permits legacy initialization; a positive revision supersedes it, even on reset. */
export function hasSavedPhotoAppearance(appearance: DocumentPhotoAppearance | null): boolean {
  return appearance !== null && appearance.revision > 0;
}

export function resolvePhotoEditorAppearance(appearance: DocumentPhotoAppearance): PhotoEditorState | null {
  if (!hasSavedPhotoAppearance(appearance)) return null;
  return appearance.state ?? createDefaultPhotoEditorState();
}

function endpoint(originalUrl: string): string {
  if (!/^\/api\/documents\/[1-9]\d*$/.test(originalUrl)) throw Error("لم يتم تحديد الصورة الأصلية.");
  return originalUrl + "/appearance";
}

export async function readPhotoAppearance(originalUrl: string, signal?: AbortSignal): Promise<DocumentPhotoAppearance> {
  const response = await fetch(endpoint(originalUrl),{cache:"no-store",signal});
  if (!response.ok) throw Error("تعذّر تحميل مظهر الصورة المحفوظ.");
  const value=await response.json() as DocumentPhotoAppearance;
  if (!Number.isSafeInteger(value.revision) || value.revision<0) throw Error("تعذّر تحديد نسخة العرض.");
  if (value.state === null) return { revision: value.revision, state: null };
  const state = normalizePhotoAppearance(value.state);
  if (!state || value.revision === 0) throw Error("تعذّر التحقق من مظهر الصورة المحفوظ.");
  return { revision: value.revision, state };
}
/** Read the authoritative presentation recipe, even for revision-zero list entries. */
export async function readVerifiedPhotoAppearance(originalUrl: string, expectedRevision: number, signal?: AbortSignal): Promise<DocumentPhotoAppearance> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw Error("Saved appearance revision unavailable");
  const appearance = await readPhotoAppearance(originalUrl, signal);
  if (appearance.revision < expectedRevision) throw Error("Saved appearance revision unavailable");
  return appearance;
}

/** Recheck rendered revisions before persisting a composite. This narrows, but cannot eliminate, a concurrent edit race. */
export async function assertRenderedPhotoAppearancesCurrent(sources: readonly { originalUrl: string; revision: number }[]): Promise<void> {
  await Promise.all(sources.map(async ({ originalUrl, revision }) => {
    const current = await readVerifiedPhotoAppearance(originalUrl, revision);
    if (current.revision !== revision) throw Error("تغيّر مظهر إحدى الصور؛ أعد إنشاء اللوحة.");
  }));
}

export async function savePhotoAppearance(originalUrl:string,expectedRevision:number,state:PhotoEditorState|null) {
  const response=await fetch(endpoint(originalUrl),{method:"PUT",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({expectedRevision,state})});
  const result=await response.json().catch(()=>null);
  if (!response.ok || result?.revision!==expectedRevision+1) throw Error(result?.message??"تعذّر تأكيد الحفظ. أعد فتح الصورة قبل المحاولة.");
}
