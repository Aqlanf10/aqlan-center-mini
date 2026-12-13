"use client";

import { useEffect, useRef, useState } from "react";
import { renderPhotoToCanvas } from "@/lib/photo-editor-engine";
import { readPhotoAppearance } from "@/lib/document-photo-appearance-client";
import type { Language } from "../types/ortho";

/** Album-only presentation. Neither this canvas nor its pixels are diagnostic input. */
export function SavedPhotoAppearance({ originalUrl, title, language, maxDimension = 360 }: {
  originalUrl: string; title: string; language: Language; maxDimension?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!/^\/api\/documents\/[1-9]\d*$/.test(originalUrl)) return;
    const controller = new AbortController();
    async function render() {
      try {
        const appearance = await readPhotoAppearance(originalUrl, controller.signal);
        if (!appearance.state || controller.signal.aborted) return;
        const image = new Image();
        image.src = originalUrl;
        await image.decode();
        if (controller.signal.aborted || !canvas.current) return;
        renderPhotoToCanvas(canvas.current, image, appearance.state, { previewMaxDim: maxDimension });
        setReady(true);
      } catch { if (!controller.signal.aborted) setReady(false); }
    }
    void render();
    return () => controller.abort();
  }, [originalUrl, maxDimension]);
  return <>
    {!ready && <img src={originalUrl} alt={title} className="w-full h-full object-contain" />}
    <canvas ref={canvas} hidden={!ready} role="img"
      aria-label={language === "ar" ? `مظهر محفوظ: ${title}` : `Saved appearance: ${title}`}
      className="max-h-full max-w-full object-contain" />
  </>;
}
