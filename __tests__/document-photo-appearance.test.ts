import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SavedPhotoAppearance } from "@/components/ortho/orthocore/components/SavedPhotoAppearance";
import { createDefaultPhotoEditorState, toLegacyMediaEditorState } from "@/lib/photo-editor-engine";
import { PhotoEditorModal } from "@/components/ortho/orthocore/components/PhotoEditorModal";
import type { MediaRecord } from "@/components/ortho/orthocore/types/ortho";
import { normalizePhotoAppearance, readStoredDocumentPhotoAppearance } from "@/lib/document-photo-appearance";
import { assertRenderedPhotoAppearancesCurrent, hasSavedPhotoAppearance, resolvePhotoEditorAppearance, readPhotoAppearance, readVerifiedPhotoAppearance } from "@/lib/document-photo-appearance-client";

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


describe("saved appearance presentation privacy", () => {
  it("does not emit the original image while the saved appearance is loading", () => {
    const html = renderToStaticMarkup(createElement(SavedPhotoAppearance, {
      originalUrl: "/api/documents/123", title: "Synthetic", language: "en", expectedRevision: 2,
    }));
    expect(html).toContain("Loading saved appearance");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("/api/documents/123");
    expect(html).toMatch(/<canvas[^>]*hidden/);
  });
  it("does not expose an unverified revision-zero thumbnail", () => {
    const html = renderToStaticMarkup(createElement(SavedPhotoAppearance, {
      originalUrl: "/api/documents/123", title: "Synthetic", language: "en", expectedRevision: 0,
    }));
    expect(html).toContain("Loading saved appearance");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("/api/documents/123");
  });
  it("checks current presentation even when the list has revision zero and rejects stale responses", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      const state = createDefaultPhotoEditorState();
      state.backgroundBlur.enabled = true;
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({revision: 3, state})));
      await expect(readVerifiedPhotoAppearance("/api/documents/123", 0)).resolves.toEqual({revision: 3, state});
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({revision: 2, state: null})));
      await expect(readVerifiedPhotoAppearance("/api/documents/123", 3)).rejects.toThrow();
      fetch.mockResolvedValueOnce(new Response(null, {status: 503}));
      await expect(readVerifiedPhotoAppearance("/api/documents/123", 0)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([4, 5, 3, 503])("requires all rendered revisions to remain current before composite upload (%s)", async (second) => {
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/documents/123/appearance") return new Response(JSON.stringify({revision: 2, state: null}));
      if (url !== "/api/documents/456/appearance") throw Error("unexpected URL");
      return second === 503 ? new Response(null, {status: 503}) : new Response(JSON.stringify({revision: second, state: null}));
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const result = assertRenderedPhotoAppearancesCurrent([
        {originalUrl: "/api/documents/123", revision: 2},
        {originalUrl: "/api/documents/456", revision: 4},
      ]);
      if (second === 4) await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/documents/123/appearance", "/api/documents/456/appearance"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("rejects malformed recipe responses instead of treating them as a reset", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      for (const value of [{revision: 2}, {revision: 2, state: {}}, {revision: 0, state: createDefaultPhotoEditorState()}]) {
        fetch.mockResolvedValueOnce(new Response(JSON.stringify(value)));
        await expect(readPhotoAppearance("/api/documents/123")).rejects.toThrow();
      }
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({revision: 2, state: null})));
      await expect(readPhotoAppearance("/api/documents/123")).resolves.toEqual({revision: 2, state: null});
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("photo editor appearance gate", () => {
  const media: MediaRecord = {
    id: "doc-123", title: "Synthetic", stage: "T0", mediaKind: "photo",
    viewType: "document", captureDate: "", uploadDate: "", source: "synthetic", notes: "",
    originalUrl: "/api/documents/123", appearanceRevision: 2,
    calibration: { isCalibrated: false, pixelsPerMm: null, source: "", unit: "mm" },
    editorState: toLegacyMediaEditorState(createDefaultPhotoEditorState()),
  };

  it.each([true, false])("blocks the initial editor and export whether or not same-image saving is enabled (%s)", (canSave) => {
    const html = renderToStaticMarkup(createElement(PhotoEditorModal, {
      open: true, media, allMedia: [], lang: "en", onClose: () => {},
      onSaveDerived: () => {}, onAppearanceSaved: canSave ? () => {} : undefined,
    }));
    expect(html).toContain("Loading saved appearance");
    expect(html).not.toContain("photo-editor-canvas");
    expect(html).not.toContain("/api/documents/123");
    expect(html).not.toContain("Save Derived Copy");
    expect(html).not.toContain("Download");
  });
});
