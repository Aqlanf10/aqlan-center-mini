import { describe, expect, it } from "vitest";
import { createDefaultPhotoEditorState } from "@/lib/photo-editor-engine";
import { normalizePhotoAppearance, readStoredDocumentPhotoAppearance } from "@/lib/document-photo-appearance";
import { hasSavedPhotoAppearance, resolvePhotoEditorAppearance } from "@/lib/document-photo-appearance-client";

describe("document photo recipe boundary", () => {
  it("preserves a supported recipe and drops transport or clinical fields", () => {
    const state = createDefaultPhotoEditorState();
    expect(normalizePhotoAppearance({...state,sourceUrl:"https://example.invalid/img",patientId:1})).toEqual(state);
  });
  it("rejects invalid coordinates, enums and non-finite edits", () => {
    const state=createDefaultPhotoEditorState();
    expect(normalizePhotoAppearance({...state,crop:{x:0.8,y:0,w:0.4,h:0.5}})).toBeNull();
    expect(normalizePhotoAppearance({...state,rotationDeg:45})).toBeNull();
    expect(normalizePhotoAppearance({...state,filterIntensity:Infinity})).toBeNull();
  });
  it("distinguishes an untouched photo from an explicitly reset version", () => {
    expect(readStoredDocumentPhotoAppearance(null)).toEqual({revision:0,state:null});
    expect(readStoredDocumentPhotoAppearance({revision:2,state:null})).toEqual({revision:2,state:null});
    expect(()=>readStoredDocumentPhotoAppearance({revision:1,state:{}})).toThrow();
  });
  it("keeps legacy fallback only for untouched photos and resets the editor for a positive null revision", () => {
    const untouched = readStoredDocumentPhotoAppearance(null);
    expect(hasSavedPhotoAppearance(untouched)).toBe(false);
    expect(hasSavedPhotoAppearance(null)).toBe(false);
    expect(resolvePhotoEditorAppearance(untouched)).toBeNull();

    const reset = readStoredDocumentPhotoAppearance({revision:2,state:null});
    expect(hasSavedPhotoAppearance(reset)).toBe(true);
    expect(resolvePhotoEditorAppearance(reset)).toEqual(createDefaultPhotoEditorState());

    const edited = {...createDefaultPhotoEditorState(), rotationDeg:90 as const};
    const stored = readStoredDocumentPhotoAppearance({revision:3,state:edited});
    expect(hasSavedPhotoAppearance(stored)).toBe(true);
    expect(resolvePhotoEditorAppearance(stored)).toEqual(edited);
  });
});
