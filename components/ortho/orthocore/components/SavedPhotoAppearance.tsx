"use client";

import { useEffect, useRef, useState } from "react";
import { renderPhotoToCanvas } from "@/lib/photo-editor-engine";
import { readPhotoAppearance } from "@/lib/document-photo-appearance-client";
import type { Language } from "../types/ortho";

type Props = {
  originalUrl: string; title: string; language: Language; expectedRevision: number; maxDimension?: number;
};

/** Album-only presentation. Neither this canvas nor its pixels are diagnostic input. */
export function SavedPhotoAppearance(props: Props) {
  // Never reuse a visible canvas or reset decision across documents or revisions.
  return <SavedPhotoAppearanceView key={JSON.stringify([props.originalUrl, props.expectedRevision, props.maxDimension])} {...props} />;
}

function SavedPhotoAppearanceView({ originalUrl, title, language, expectedRevision, maxDimension = 360 }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "rendered" | "reset" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    async function render() {
      try {
        const appearance = await readPhotoAppearance(originalUrl, controller.signal);
        if (controller.signal.aborted) return;
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision <= 0 || appearance.revision < expectedRevision) {
          throw Error("Saved appearance revision unavailable");
        }
        if (appearance.state === null) {
          setStatus("reset");
          return;
        }
        const image = new Image();
        image.src = originalUrl;
        await image.decode();
        if (controller.signal.aborted) return;
        if (!canvas.current) throw Error("Canvas unavailable");
        renderPhotoToCanvas(canvas.current, image, appearance.state, {
          previewMaxDim: maxDimension, requireCompleteRender: true,
        });
        setStatus("rendered");
      } catch {
        if (!controller.signal.aborted) setStatus("error");
      }
    }
    void render();
    return () => controller.abort();
  }, [originalUrl, expectedRevision, maxDimension]);
  return <>
    {status === "reset" && <img src={originalUrl} alt={title} className="w-full h-full object-contain" />}
    {(status === "loading" || status === "error") && (
      <div role="status" className="flex h-full w-full items-center justify-center p-2 text-center text-xs text-slate-300">
        {status === "loading"
          ? (language === "ar" ? "جارٍ تحميل المظهر المحفوظ…" : "Loading saved appearance…")
          : (language === "ar" ? "تعذّر عرض المظهر المحفوظ." : "Saved appearance unavailable.")}
      </div>
    )}
    <canvas ref={canvas} hidden={status !== "rendered"} role="img"
      aria-label={language === "ar" ? `مظهر محفوظ: ${title}` : `Saved appearance: ${title}`}
      className="max-h-full max-w-full object-contain" />
  </>;
}
