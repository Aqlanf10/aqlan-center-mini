import { CEPH_LANDMARKS_CATALOG, PHOTO_LANDMARKS_CATALOG, type PhotoModeId } from "./orthocore/orthoMath";

export type TracingMode = PhotoModeId | "ceph";
export type Mark = { x: number; y: number; label: string };
export type Drawing = {
  marks: Mark[];
  segments: Array<[Mark, Mark]>;
};

// Connect only recorded points in the selected projection. All coordinates are
// normalized to the original raster, not to the card or the page.
const lateral = "U6MB-L6Groove U3Tip-L34Embr U1Lab-L1Lab";
const arch = "IncMid-PalMid C3R-C3L P4R-P4L M6R-M6L M6R-P4R-C3R-IncEdge-C3L-P4L-M6L";
const paths: Record<TracingMode, string> = {
  ceph: "S-N-A-B N-B N-Pog A-Pog S-Ar-Go-Me S-Go N-Me Po-Or PNS-ANS OcclP-OcclA U1Tip-U1Apex L1Tip-L1Apex Pn-PogS Co-A Co-Gn S-Gn Col-Sn-Ls",
  frontal: "Tr-G-Sn-MeS PuR-PuL AlR-AlL ChR-ChL Sn-MidDental",
  profile: "G-Pn-Col-Sn-Ls-Li-BS-PogS Pn-PogS G-Sn-PogS",
  smile: "ChR-ChL DentR-DentL LipUpper-Ging11-U1Edge-LipLower FaceMid-DentMid",
  intraoral_frontal: "UMid-LMid UCanR-UCanL Zen11-Zen21 U1Edge-L1Edge-Ging41 W11R-W11L W12R-W12L",
  intraoral_right: lateral, intraoral_left: lateral, intraoral_upper: arch, intraoral_lower: arch,
};

export function buildDrawing(mode: TracingMode, raw: unknown): Drawing | undefined {
  if (!raw || typeof raw !== "object" || !Object.hasOwn(paths, mode)) return;
  const source = raw as Record<string, { x?: number; y?: number }>;
  const points = new Map<string, Mark>();
  const catalogue = mode === "ceph" ? CEPH_LANDMARKS_CATALOG : PHOTO_LANDMARKS_CATALOG[mode];
  for (const { key } of catalogue) {
    const { x, y } = source[key] ?? {};
    if (typeof x === "number" && x >= 0 && x <= 1 && typeof y === "number" && y >= 0 && y <= 1) {
      points.set(key, { x, y, label: key });
    }
  }
  if (!points.size) return;
  const segments: Drawing["segments"] = [];
  for (const path of paths[mode].split(" ")) {
    const keys = path.split("-");
    for (let i = 1; i < keys.length; i++) {
      const a = points.get(keys[i - 1]), b = points.get(keys[i]);
      if (a && b) segments.push([a,b]);
    }
  }
  if (mode === "frontal") {
    // Reference guides only. No derived position is stored as a measured landmark.
    const guide = (x: number, y: number): Mark => ({ x, y, label: "" });
    const vertical = (x: number) => {
      if (x > 0 && x < 1) segments.push([guide(x,.06),guide(x,.94)]);
    };
    const right = points.get("AlR"), left = points.get("AlL");
    const pupilR = points.get("PuR"), pupilL = points.get("PuL");
    if (right && left && right.x !== left.x) {
      const span = Math.abs(left.x - right.x), start = Math.min(left.x, right.x);
      for (const offset of [-1.95,-.98,0,1,1.98,2.95]) vertical(start + offset * span);
    } else if (pupilR && pupilL) {
      vertical(pupilR.x);
      vertical(pupilL.x);
    }
    if (pupilR && pupilL) vertical((pupilR.x+pupilL.x)/2);
    for (const key of ["Tr","G","Sn","MeS"]) {
      const p = points.get(key);
      if (p) segments.push([guide(.12,p.y),guide(.88,p.y)]);
    }
    const cornerR = points.get("ChR"), cornerL = points.get("ChL");
    if (cornerR && cornerL) {
      const y = (cornerR.y + cornerL.y)/2;
      segments.push([guide(.18,y),guide(.82,y)]);
    }
  }
  return { marks: [...points.values()], segments };
}

// Editable DrawingML geometry. Keep the same fitted rectangle as the image.
// Labels are catalogue constants. Never interpolate free text into shape XML.
export function drawingXml(drawing: Drawing, image: { x: number; y: number; cx: number; cy: number }, id: () => number) {
  const pos = (p: Mark) => [image.x + Math.round(p.x * image.cx), image.y + Math.round(p.y * image.cy)];
  const shape = (name: string, geom: string, x: number, y: number, w: number, h: number, flip = "", text = "") =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id()}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm ${flip}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
    <a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>
    <a:solidFill><a:srgbClr val="${text ? "102C40" : "FFCA41"}"/></a:solidFill>
    <a:ln w="${text ? 0 : 14500}">${text ? "<a:noFill/>" : '<a:solidFill><a:srgbClr val="00CEC0"/></a:solidFill>'}</a:ln></p:spPr>
    ${text ? `<p:txBody><a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0" anchor="ctr" wrap="none"/><a:lstStyle/>
    <a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>
    <a:t>${text}</a:t></a:r></a:p></p:txBody>` : ""}</p:sp>`;
  const shapes = drawing.segments.map(([a,b]) => {
    const [x,y] = pos(a), [u,v] = pos(b);
    return shape("Trace", "line", Math.min(x,u), Math.min(y,v), Math.abs(x-u), Math.abs(y-v),
      (x > u) !== (y > v) ? 'flipV="1"' : "");
  });
  for (const mark of drawing.marks) {
    const [x,y] = pos(mark);
    shapes.push(shape("Point-" + mark.label, "ellipse", x-38000, y-38000, 76000, 76000));
    const width = 100000 + 70000 * mark.label.length;
    shapes.push(shape("Landmark-" + mark.label, "rect", Math.min(x+48000, 12100000-width), y-78000, width, 156000, "", mark.label));
  }
  return shapes.join("");
}
