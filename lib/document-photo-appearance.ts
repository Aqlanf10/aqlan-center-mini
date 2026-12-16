import { ASPECT_PRESET_LABELS, DEFAULT_ADJUSTMENTS, PHOTO_FILTER_PRESETS, type PhotoEditorState } from "./photo-editor-engine";
import type { AnnotationItem } from "@/components/ortho/orthocore/types/ortho";
export const PHOTO_APPEARANCE_BODY_LIMIT = 64 * 1024;
export type DocumentPhotoAppearance = { revision: number; state: PhotoEditorState | null };

const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw Error("object");
  return value as Record<string, unknown>;
};
function n(v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw Error("range");
  return v;
}
function b(v: unknown): boolean {
  if (typeof v !== "boolean") throw Error("boolean");
  return v;
}
function str(v: unknown, max: number): string {
  if (typeof v !== "string" || v.length > max) throw Error("string");
  return v;
}
function choice<T extends string | number>(v: unknown, valid: readonly T[]): T {
  const item = valid.find(x => x === v);
  if (item === undefined) throw Error("enum");
  return item;
}
function list<T>(v: unknown, cap: number, transform: (item: unknown) => T): T[] {
  if (!Array.isArray(v) || v.length > cap) throw Error("list");
  return v.map(transform);
}
function point(value: unknown) {
  const p = object(value);
  return { x: n(p.x, 0, 1), y: n(p.y, 0, 1) };
}
const color = (v: unknown) => {
  const text = str(v, 7);
  if (!/^#[a-f0-9]{6}$/i.test(text)) throw Error("color");
  return text;
};
const points = (v: unknown) => list(v, 500, point);
function annotation(v: unknown): AnnotationItem {
  const a = object(v);
  return { id: str(a.id, 64),
    type: choice(a.type, ["arrow", "line", "point", "angle", "text", "freehand", "highlighter", "rect", "ellipse"] as const),
    x1:n(a.x1,0,1), y1:n(a.y1,0,1), color:color(a.color),
    ...(a.x2 !== undefined ? { x2:n(a.x2,0,1),y2:n(a.y2,0,1) } : {}),
    ...(a.x3 !== undefined ? { x3:n(a.x3,0,1),y3:n(a.y3,0,1) } : {}),
    ...(a.points !== undefined ? { points:points(a.points) } : {}),
    ...(a.strokeWidth !== undefined ? { strokeWidth:n(a.strokeWidth,1,80) } : {}),
    ...(a.opacity !== undefined ? { opacity:n(a.opacity,0,1) } : {}),
    ...(a.fontSize !== undefined ? { fontSize:n(a.fontSize,8,120) } : {}),
    ...(a.text !== undefined ? { text:str(a.text,240) } : {}),
  };
}
/** Reconstruct fields only: no client URLs, HTML, data URI, raw pixels or original metadata. */
export function normalizePhotoAppearance(v: unknown): PhotoEditorState | null {
  try {
    const s = object(v), crop = object(s.crop), a = object(s.adjustments);
    const bg = object(s.backgroundBlur), mask = object(s.anonymizeBar);
    const rect = { ...point(crop), w:n(crop.w,0.05,1),h:n(crop.h,0.05,1) };
    if (rect.x+rect.w>1.001 || rect.y+rect.h>1.001) throw Error("crop");
    const adjustments = { ...DEFAULT_ADJUSTMENTS };
    for (const key of Object.keys(adjustments) as Array<keyof typeof adjustments>) {
      adjustments[key] = n(a[key], key === "clarity" || key === "vignette" ? 0 : -100, 100);
    }
    return {
      crop: rect, aspectPreset:choice(s.aspectPreset, ASPECT_PRESET_LABELS.map(x=>x.id)),
      aspectOrientation:choice(s.aspectOrientation,["portrait","landscape"] as const),
      rotationDeg:choice(s.rotationDeg,[0,90,180,270]), straightenDeg:n(s.straightenDeg,-45,45),
      flipH:b(s.flipH), flipV:b(s.flipV), lockAspect:b(s.lockAspect),
      resizeWidth:s.resizeWidth===null?null:n(s.resizeWidth,16,8000),
      resizeHeight:s.resizeHeight===null?null:n(s.resizeHeight,16,8000),
      adjustments,
      filterPreset:choice(s.filterPreset,PHOTO_FILTER_PRESETS.map(x=>x.id)),filterIntensity:n(s.filterIntensity,0,100),
      annotations:list(s.annotations,120,annotation),
      retouchSpots:list(s.retouchSpots,120,v=>{const r=object(v);return {id:str(r.id,64),...point(r),radius:n(r.radius,0,1)};}),
      blurStrokes:list(s.blurStrokes,80,v=>{const r=object(v);return {id:str(r.id,64),mode:choice(r.mode,["blur","mosaic"] as const),
        radius:n(r.radius,0,1),strength:n(r.strength,0,100),points:points(r.points)};}),
      backgroundBlur:{enabled:b(bg.enabled),intensity:n(bg.intensity,0,100),focusX:n(bg.focusX,0,1),focusY:n(bg.focusY,0,1),
        focusRx:n(bg.focusRx,0.08,0.6),focusRy:n(bg.focusRy,0.08,0.6)},
      anonymizeBar:{enabled:b(mask.enabled),yPct:n(mask.yPct,0,100),hPct:n(mask.hPct,0,100)},
      exportFormat:choice(s.exportFormat,["image/jpeg","image/png","image/webp"] as const),exportQuality:n(s.exportQuality,0.5,1),
    };
  } catch { return null; }
}

export function readStoredDocumentPhotoAppearance(value: unknown): DocumentPhotoAppearance {
  if (value === null || value === undefined) return {revision:0,state:null};
  const row = object(value);
  if (!Number.isSafeInteger(row.revision) || (row.revision as number) <= 0) throw Error("appearance revision");
  const state = normalizePhotoAppearance(row.state);
  if (row.state !== null && !state) throw Error("appearance state");
  return { revision:row.revision as number,state };
}
