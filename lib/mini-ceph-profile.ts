// Local-only coarse registration. These are image features, never confirmed landmarks.
import type { Point2D } from "./orthocore/orthoMath";

export type Profile = { Pn: Point2D; PogS: Point2D };
export type ProfileRaster = { width: number; height: number; data: Uint8ClampedArray };

export function sampleCephImage(image: HTMLImageElement | null): ProfileRaster | undefined {
  if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return;
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    // If the browser denies pixel access, keep the manual/template path available.
    return;
  }
}

// Work in a right-facing frame, before display zoom, brightness and rotation.
export function detectProfile(raster: ProfileRaster, left: boolean): Profile | undefined {
  const { width: w, height: h, data } = raster;
  if (Math.min(w, h) < 96 || data.length !== w * h * 4) return;
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
  const edge: number[] = [];
  for (let y = 0; y < h; y++) {
    const pixel = (x: number) => data[4 * (y * w + (left ? w - 1 - x : x))];
    const bg = median([0.945, 0.955, 0.965, 0.975, 0.985].map(k => pixel(Math.floor(k * w))));
    // Require sustained contrast against the margin to reject isolated noise and text.
    const polarity = bg < 128 ? 1 : -1;
    let run = 0;
    let xEdge = 0;
    for (let x = Math.floor(w * 0.965); x > w * 0.32; x--) {
      run = (pixel(x) - bg) * polarity >= 14 ? run + 1 : 0;
      if (run >= Math.ceil(w * 0.021)) {
        xEdge = (x + run) / w;
        break;
      }
    }
    edge.push(xEdge);
  }
  const radius = Math.max(2, Math.round(h * 0.009));
  const xs = edge.map((_, i) => median(edge.slice(Math.max(0, i - radius), i + radius + 1)));
  const at = (y: number) => xs[Math.round(y * h)] ?? 0;
  let nose = 0;
  let best = 0;
  // The tip must project beyond the bridge and then recede toward the upper lip.
  for (let i = Math.ceil(h * 0.24); i < h * 0.60; i++) {
    const x = xs[i], y = i / h;
    const above = at(y - 0.09), below = at(y + 0.085);
    if (x < 0.60 || x > 0.95 || !above || !below || x - above < 0.025 || x - below < 0.025) continue;
    const score = x + Math.min(0.08, x - above, x - below);
    if (score > best) { best = score; nose = y; }
  }
  if (!nose) return;
  // Locate a sustained retreat below the chin. Reject crops without a lower border.
  let bottom = 0;
  for (let i = Math.floor(h * 0.97); i > h * (nose + 0.24); i--) {
    const y = i / h;
    const before = at(y - 0.05);
    if (before < at(nose) - 0.26 || before < 0.48 || before > at(nose) + 0.03) continue;
    if (before - at(y) > 0.07 && before - at(y + 0.02) > 0.09 && at(y - 0.02) > before - 0.07) {
      bottom = y;
      break;
    }
  }
  if (!bottom) return;
  const chin = bottom - (bottom - nose) * 0.20;
  const span = (chin - nose) * h / w;
  if (span < 0.18 || span > 0.66 || at(chin) < 0.45 || Math.abs(at(chin) - at(nose)) > span * 0.63) return;
  return { Pn: { x: at(nose), y: nose }, PogS: { x: at(chin), y: chin } };
}
