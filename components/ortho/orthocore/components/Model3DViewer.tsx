"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, ZoomIn, ZoomOut, Box, Layers, Ruler, Save, Upload, X } from "lucide-react";
import type { Language } from "../types/ortho";
import { tr } from "../i18n/translations";

export const MAX_MODEL3D_TRIANGLES = 1_000_000;
const RENDER_TRIANGLE_BUDGET = 9000;

export type ScannerToolMode = "orbit" | "caliper" | "intercanine" | "intermolar" | "perimeter" | "tooth_width";
export type ScannerViewPreset = "isometric" | "occlusal_u" | "occlusal_l" | "frontal" | "right" | "left";

export interface ScannerMeasurementItem {
  id: string;
  kind: Exclude<ScannerToolMode, "orbit">;
  fdi?: string;
  labelAr: string;
  labelEn: string;
  valueMm: number;
}

interface Model3DViewerProps {
  open: boolean;
  embedded?: boolean;
  lang: Language;
  initialUrl?: string;
  title?: string;
  onClose?: () => void;
  onSaveMeasurement?: (distMm: number, label: string, mmPerUnit: number) => void;
  onToothWidthMeasured?: (fdi: string, widthMm: number) => void;
  onSaveSuite?: (items: ScannerMeasurementItem[], label: string, mmPerUnit: number) => void;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ParsedMesh3D {
  triangles: Array<[Vec3, Vec3, Vec3]>;
  totalTriangles: number;
  format: "stl_binary" | "stl_ascii" | "obj";
}

export function parseStlOrObjBuffer(buffer: ArrayBuffer, fileName = ""): ParsedMesh3D {
  if (buffer.byteLength < 16) {
    throw new Error("ملف النموذج الثلاثي الأبعاد فارغ أو تالف.");
  }
  const lower = fileName.toLowerCase();
  const dv = new DataView(buffer);
  const isBinaryStl =
    buffer.byteLength >= 84 &&
    (() => {
      const count = dv.getUint32(80, true);
      return count > 0 && count <= MAX_MODEL3D_TRIANGLES && 84 + count * 50 === buffer.byteLength;
    })();

  if (isBinaryStl && !lower.endsWith(".obj")) {
    const totalTriangles = dv.getUint32(80, true);
    const step = Math.max(1, Math.floor(totalTriangles / RENDER_TRIANGLE_BUDGET));
    const triangles: Array<[Vec3, Vec3, Vec3]> = [];
    for (let i = 0; i < totalTriangles; i += step) {
      const base = 84 + i * 50 + 12;
      const v1 = { x: dv.getFloat32(base, true), y: dv.getFloat32(base + 4, true), z: dv.getFloat32(base + 8, true) };
      const v2 = { x: dv.getFloat32(base + 12, true), y: dv.getFloat32(base + 16, true), z: dv.getFloat32(base + 20, true) };
      const v3 = { x: dv.getFloat32(base + 24, true), y: dv.getFloat32(base + 28, true), z: dv.getFloat32(base + 32, true) };
      if (
        Number.isFinite(v1.x) && Number.isFinite(v1.y) && Number.isFinite(v1.z) &&
        Number.isFinite(v2.x) && Number.isFinite(v2.y) && Number.isFinite(v2.z) &&
        Number.isFinite(v3.x) && Number.isFinite(v3.y) && Number.isFinite(v3.z)
      ) {
        triangles.push([v1, v2, v3]);
      }
    }
    if (triangles.length === 0) throw new Error("لم يتم العثور على مثلثات صالحة داخل ملف STL.");
    return { triangles, totalTriangles, format: "stl_binary" };
  }

  const text = new TextDecoder("utf-8").decode(buffer);
  if (/\bfacet\s+normal\b/i.test(text)) {
    const vRe = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
    const all: Array<[Vec3, Vec3, Vec3]> = [];
    const verts: Vec3[] = [];
    let m: RegExpExecArray | null;
    while ((m = vRe.exec(text)) !== null) {
      verts.push({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) });
      if (verts.length === 3) {
        if (all.length >= MAX_MODEL3D_TRIANGLES) {
          throw new Error(`يتجاوز النموذج الحد الأقصى المسموح (${MAX_MODEL3D_TRIANGLES.toLocaleString()} مثلث).`);
        }
        all.push([verts[0], verts[1], verts[2]]);
        verts.length = 0;
      }
    }
    if (all.length === 0) throw new Error("ملف ASCII STL لا يحتوي على أوجه صالحة.");
    const step = Math.max(1, Math.floor(all.length / RENDER_TRIANGLE_BUDGET));
    const triangles = step === 1 ? all : all.filter((_, idx) => idx % step === 0);
    return { triangles, totalTriangles: all.length, format: "stl_ascii" };
  }

  const verts: Vec3[] = [];
  const allObj: Array<[Vec3, Vec3, Vec3]> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          verts.push({ x, y, z });
        }
      }
    } else if (line.startsWith("f ")) {
      const indices = line
        .split(/\s+/)
        .slice(1)
        .map((p) => Number(p.split("/")[0]) - 1);
      for (let k = 1; k + 1 < indices.length; k++) {
        const a = verts[indices[0]];
        const b = verts[indices[k]];
        const c = verts[indices[k + 1]];
        if (a && b && c) {
          if (allObj.length >= MAX_MODEL3D_TRIANGLES) {
            throw new Error(`يتجاوز نموذج OBJ الحد الأقصى المسموح (${MAX_MODEL3D_TRIANGLES.toLocaleString()} مثلث).`);
          }
          allObj.push([a, b, c]);
        }
      }
    }
  }
  if (allObj.length === 0) {
    throw new Error("ملف النموذج غير صالح: يجب أن يكون STL (ثنائي أو نصي) أو OBJ سليم.");
  }
  const step = Math.max(1, Math.floor(allObj.length / RENDER_TRIANGLE_BUDGET));
  const triangles = step === 1 ? allObj : allObj.filter((_, idx) => idx % step === 0);
  return { triangles, totalTriangles: allObj.length, format: "obj" };
}

const PRESET_ROTATIONS: Record<ScannerViewPreset, { x: number; y: number }> = {
  isometric: { x: 0.45, y: 0.6 },
  occlusal_u: { x: 1.52, y: 0 },
  occlusal_l: { x: -1.52, y: 0 },
  frontal: { x: 0, y: 0 },
  right: { x: 0, y: 1.57 },
  left: { x: 0, y: -1.57 },
};

export const Model3DViewer: React.FC<Model3DViewerProps> = ({
  open,
  embedded = false,
  lang = "ar",
  initialUrl,
  title,
  onClose,
  onSaveMeasurement,
  onToothWidthMeasured,
  onSaveSuite,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [mesh, setMesh] = useState<ParsedMesh3D | null>(null);
  const [sourceName, setSourceName] = useState(title || "");
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [rot, setRot] = useState({ x: 0.45, y: 0.6 });
  const [zoom, setZoom] = useState(1);
  const [wireframe, setWireframe] = useState(false);
  const [toolMode, setToolMode] = useState<ScannerToolMode>("orbit");
  const [caliperPts, setCaliperPts] = useState<Vec3[]>([]);
  const [rawUnits, setRawUnits] = useState<number | null>(null);
  const [mmPerUnit, setMmPerUnit] = useState<number | null>(null);
  const [calKnownMm, setCalKnownMm] = useState("10");
  const [manualMm, setManualMm] = useState("");
  const [manualLabel, setManualLabel] = useState(tr(lang, "العرض بين الأنياب", "Intercanine Width"));
  const [fdiInput, setFdiInput] = useState("11");
  const [suiteLog, setSuiteLog] = useState<ScannerMeasurementItem[]>([]);
  const [localOnly, setLocalOnly] = useState(false);
  const [savedBanner, setSavedBanner] = useState("");
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
  const projectedVerticesRef = useRef<Array<{ sx: number; sy: number; v: Vec3 }>>([]);

  useEffect(() => {
    if (!open || !initialUrl || localOnly) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(initialUrl, { cache: "no-store" });
        if (!res.ok) throw new Error("تعذّر تحميل ملف النموذج الثلاثي الأبعاد من الخادم.");
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const parsed = parseStlOrObjBuffer(buf, title || initialUrl);
        setErrorMsg("");
        setSourceName(title || initialUrl.split("/").pop() || "3D Model");
        setMesh(parsed);
        setCaliperPts([]);
        setRawUnits(null);
        setMmPerUnit(null);
        setManualMm("");
        setStatus("ready");
      } catch (err) {
        if (!cancelled) {
          setStatus("error");
          setErrorMsg(err instanceof Error ? err.message : "تعذّر قراءة ملف النموذج.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, initialUrl, title, localOnly]);

  const bounds = useMemo(() => {
    if (!mesh || mesh.triangles.length === 0) return null;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const tri of mesh.triangles) {
      for (const v of tri) {
        if (v.x < minX) minX = v.x;
        if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.y > maxY) maxY = v.y;
        if (v.z < minZ) minZ = v.z;
        if (v.z > maxZ) maxZ = v.z;
      }
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    return { cx, cy, cz, span };
  }, [mesh]);

  const handleLocalFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setLocalOnly(true);
    setSavedBanner("");
    setSuiteLog([]);
    setMesh(null);
    setMmPerUnit(null);
    setManualMm("");
    setRawUnits(null);
    setStatus("loading");
    setErrorMsg("");
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseStlOrObjBuffer(buf, file.name);
      setMesh(parsed);
      setSourceName(file.name);
      setCaliperPts([]);
      setRawUnits(null);
      setMmPerUnit(null);
      setManualMm("");
      setStatus("ready");
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : "تعذّر قراءة الملف.");
    }
  };

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);

    if (!mesh || !bounds) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        status === "loading"
          ? tr(lang, "جارٍ تحميل النموذج ثلاثي الأبعاد…", "Loading 3D mesh…")
          : status === "error"
            ? errorMsg || tr(lang, "تعذّر قراءة ملف النموذج.", "Unable to parse 3D model.")
            : tr(lang, "اختر ملف STL أو OBJ للعرض والقياس ثلاثي الأبعاد", "Import an STL or OBJ dental cast to inspect and measure"),
        w / 2,
        h / 2,
      );
      projectedVerticesRef.current = [];
      return;
    }

    const { cx, cy, cz, span } = bounds;
    const scale = (Math.min(w, h) * 0.62 * zoom) / span;
    const cosX = Math.cos(rot.x), sinX = Math.sin(rot.x);
    const cosY = Math.cos(rot.y), sinY = Math.sin(rot.y);

    const project = (v: Vec3) => {
      const x0 = v.x - cx;
      const y0 = v.y - cy;
      const z0 = v.z - cz;
      const x1 = x0 * cosY + z0 * sinY;
      const z1 = -x0 * sinY + z0 * cosY;
      const y2 = y0 * cosX - z1 * sinX;
      const z2 = y0 * sinX + z1 * cosX;
      return { sx: w / 2 + x1 * scale, sy: h / 2 - y2 * scale, depth: z2 };
    };

    const drawList = mesh.triangles.map(([v1, v2, v3]) => {
      const p1 = project(v1);
      const p2 = project(v2);
      const p3 = project(v3);
      const ux = v2.x - v1.x, uy = v2.y - v1.y, uz = v2.z - v1.z;
      const wx = v3.x - v1.x, wy = v3.y - v1.y, wz = v3.z - v1.z;
      const nx = uy * wz - uz * wy;
      const ny = uz * wx - ux * wz;
      const nz = ux * wy - uy * wx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const light = Math.max(0.22, Math.min(1, ((nx / nLen) * 0.3 + (ny / nLen) * 0.4 + (nz / nLen) * 0.85 + 1) / 2));
      return {
        p1,
        p2,
        p3,
        v1, v2, v3,
        depth: (p1.depth + p2.depth + p3.depth) / 3,
        light,
      };
    });

    drawList.sort((a, b) => a.depth - b.depth);
    const sampled: Array<{ sx: number; sy: number; v: Vec3 }> = [];
    const sampleStride = Math.max(1, Math.floor(drawList.length / 2500));

    for (let i = 0; i < drawList.length; i++) {
      const item = drawList[i];
      ctx.beginPath();
      ctx.moveTo(item.p1.sx, item.p1.sy);
      ctx.lineTo(item.p2.sx, item.p2.sy);
      ctx.lineTo(item.p3.sx, item.p3.sy);
      ctx.closePath();
      if (wireframe) {
        ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
        ctx.lineWidth = 0.7;
        ctx.stroke();
      } else {
        const shade = Math.round(135 + item.light * 105);
        ctx.fillStyle = `rgb(${shade}, ${Math.min(255, shade + 6)}, ${Math.min(255, shade + 14)})`;
        ctx.fill();
      }
      if (i % sampleStride === 0) {
        sampled.push(
          { sx: item.p1.sx, sy: item.p1.sy, v: item.v1 },
          { sx: item.p2.sx, sy: item.p2.sy, v: item.v2 },
          { sx: item.p3.sx, sy: item.p3.sy, v: item.v3 },
        );
      }
    }
    projectedVerticesRef.current = sampled;

    if (caliperPts.length > 0) {
      const projPts = caliperPts.map(project);
      ctx.strokeStyle = toolMode === "perimeter" ? "#38bdf8" : "#f97316";
      ctx.lineWidth = 2.5;
      if (projPts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(projPts[0].sx, projPts[0].sy);
        for (let k = 1; k < projPts.length; k++) {
          ctx.lineTo(projPts[k].sx, projPts[k].sy);
        }
        ctx.stroke();
      }
      for (const p of projPts) {
        ctx.fillStyle = toolMode === "perimeter" ? "#38bdf8" : "#f97316";
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [open, mesh, bounds, rot, zoom, wireframe, caliperPts, toolMode, status, errorMsg, lang]);

  if (!open) return null;

  const validFdi = /^[1-4][1-6]$/.test(fdiInput.trim());
  const canRecord = mmPerUnit !== null && Number.isFinite(Number(manualMm)) && Number(manualMm) > 0
    && (toolMode !== "tooth_width" || validFdi);
  const resetPendingMeasurement = () => {
    setCaliperPts([]);
    setRawUnits(null);
    setManualMm("");
    setSavedBanner("");
  };
  const selectScannerTool = (nextMode: ScannerToolMode) => {
    setToolMode(nextMode);
    resetPendingMeasurement();
    if (nextMode === "intercanine") setManualLabel(tr(lang, "العرض بين الأنياب (3–3)", "Intercanine Width (3–3)"));
    else if (nextMode === "intermolar") setManualLabel(tr(lang, "العرض بين الأرحاء (6–6)", "Intermolar Width (6–6)"));
    else if (nextMode === "perimeter") setManualLabel(tr(lang, "محيط القوس السني", "Arch Perimeter"));
    else if (nextMode === "tooth_width") setManualLabel(tr(lang, `عرض السن #${fdiInput}`, `Tooth #${fdiInput} Width`));
    else if (nextMode === "caliper") setManualLabel(tr(lang, "مسافة خطية ثلاثية الأبعاد", "3D Linear Distance"));
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (toolMode === "orbit" || !canvasRef.current || projectedVerticesRef.current.length === 0) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * canvasRef.current.width;
    const cy = ((e.clientY - rect.top) / rect.height) * canvasRef.current.height;
    let best: Vec3 | null = null;
    let bestDist = Infinity;
    for (const item of projectedVerticesRef.current) {
      const d = Math.hypot(item.sx - cx, item.sy - cy);
      if (d < bestDist) {
        bestDist = d;
        best = item.v;
      }
    }
    if (!best || bestDist > 42) return;
    const isMulti = toolMode === "perimeter";
    const next = isMulti ? [...caliperPts, best] : caliperPts.length >= 2 ? [best] : [...caliperPts, best];
    setCaliperPts(next);
    if (next.length >= 2) {
      let totalRaw = 0;
      for (let i = 1; i < next.length; i++) {
        totalRaw += Math.hypot(next[i].x - next[i - 1].x, next[i].y - next[i - 1].y, next[i].z - next[i - 1].z);
      }
      const distRaw = totalRaw;
      setRawUnits(distRaw);
      if (mmPerUnit !== null && Number.isFinite(mmPerUnit) && mmPerUnit > 0) {
        setManualMm(String(Number((distRaw * mmPerUnit).toFixed(2))));
      } else {
        setManualMm("");
      }
    } else {
      setManualMm("");
      setRawUnits(null);
    }
  };

  const content = (
    <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden shadow-lg" data-testid="model3d-viewer">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-navy-900 px-3 py-2 text-xs text-white border-b border-navy-800">
        <div className="flex items-center gap-2 font-bold">
          <Box className="h-4 w-4 text-brand-orange shrink-0" />
          <span className="truncate max-w-[220px]">{sourceName || tr(lang, "عارض النماذج ثلاثية الأبعاد (STL / OBJ)", "3D Dental Model Viewer (STL / OBJ)")}</span>
          {mesh ? (
            <span className="font-mono text-[11px] text-slate-300">
              ({mesh.totalTriangles.toLocaleString()} Δ)
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="inline-flex items-center gap-1 rounded-lg bg-brand-orange/90 hover:bg-brand-orange px-2.5 py-1 font-semibold text-white cursor-pointer">
            <Upload className="h-3.5 w-3.5" />
            <span>{tr(lang, "استيراد STL/OBJ", "Import STL/OBJ")}</span>
            <input
              type="file"
              accept=".stl,.obj"
              className="hidden"
              onChange={(e) => void handleLocalFile(e.target.files)}
            />
          </label>
          <button
            type="button"
            onClick={() => selectScannerTool(toolMode === "orbit" ? "caliper" : "orbit")}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold ${
              toolMode !== "orbit" ? "bg-amber-500 text-slate-950" : "bg-white/10 hover:bg-white/20"
            }`}
          >
            <Ruler className="h-3.5 w-3.5" />
            <span>{toolMode !== "orbit" ? tr(lang, "وضع القياس 3D", "3D Measure On") : tr(lang, "أدوات القياس 3D", "3D Measure Tools")}</span>
          </button>
          <button
            type="button"
            onClick={() => setWireframe((v) => !v)}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title={tr(lang, "الشبكة الهندسية", "Wireframe")}
          >
            <Layers className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.2).toFixed(2))))}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title={tr(lang, "تكبير", "Zoom In")}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.2).toFixed(2))))}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title={tr(lang, "تصغير", "Zoom Out")}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setRot({ x: 0.45, y: 0.6 });
              setZoom(1);
              setCaliperPts([]);
            }}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title={tr(lang, "إعادة ضبط", "Reset")}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          {!embedded && onClose ? (
            <button type="button" onClick={onClose} className="rounded-lg bg-white/10 p-1.5 hover:bg-red-600" aria-label="Close">
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* View Presets & 5 Clinical 3D Measurement Modes */}
      <div className="flex flex-wrap items-center gap-1 bg-slate-900 px-3 py-1.5 text-[11px] text-slate-300 border-b border-slate-800">
        {(
          [
            ["isometric", "متساوي", "Isometric"],
            ["occlusal_u", "إطباقي علوي", "Upper Occlusal"],
            ["occlusal_l", "إطباقي سفلي", "Lower Occlusal"],
            ["frontal", "أمامي", "Frontal"],
            ["right", "يمين", "Right"],
            ["left", "يسار", "Left"],
          ] as const
        ).map(([presetKey, ar, en]) => (
          <button
            key={presetKey}
            type="button"
            onClick={() => setRot(PRESET_ROTATIONS[presetKey])}
            className="rounded bg-white/10 hover:bg-white/20 px-2 py-0.5 text-slate-100"
          >
            {lang === "ar" ? ar : en}
          </button>
        ))}
        <span className="mx-1 text-slate-600">|</span>
        {(
          [
            ["orbit", "دوران", "Orbit"],
            ["caliper", "مسافة نقطتين", "2-Pt Caliper"],
            ["intercanine", "بين الأنياب 3–3", "Intercanine"],
            ["intermolar", "بين الأرحاء 6–6", "Intermolar"],
            ["perimeter", "محيط القوس (متعدد)", "Arch Perimeter"],
            ["tooth_width", "عرض سن FDI", "FDI Tooth"],
          ] as const
        ).map(([modeId, ar, en]) => (
          <button
            key={modeId}
            type="button"
            aria-pressed={toolMode === modeId}
            onClick={() => selectScannerTool(modeId)}
            className={`rounded px-2 py-0.5 font-semibold transition-colors ${
              toolMode === modeId
                ? "bg-amber-500 text-slate-950"
                : "bg-slate-800 text-slate-200 hover:bg-slate-700"
            }`}
          >
            {lang === "ar" ? ar : en}
          </button>
        ))}
      </div>

      {/* Clinical Unit Calibration Status Banner */}
      {mesh && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] border-b ${
            mmPerUnit !== null
              ? "bg-emerald-950/90 text-emerald-100 border-emerald-800"
              : "bg-amber-950/90 text-amber-100 border-amber-800"
          }`}
          data-testid="model3d-calibration-status"
        >
          <span>
            {mmPerUnit !== null
              ? tr(
                  lang,
                  `معايرة فعّالة: ${mmPerUnit.toFixed(4)} مم/وحدة — القياسات السريرية بالمليمتر مفعّلة.`,
                  `Calibrated: ${mmPerUnit.toFixed(4)} mm/unit — clinical mm measurements enabled.`,
                )
              : tr(
                  lang,
                  "وحدة ملف STL/OBJ غير موثّقة في الملف — العرض متاح، لكن القياسات بالمليمتر معطّلة حتى تتم معايرة نقطتين على مسافة معلومة.",
                  "STL/OBJ physical unit is unverified — 3D viewing is enabled, but clinical mm measurements stay disabled until calibrated.",
                )}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {rawUnits !== null && (
              <span className="font-mono rounded bg-slate-900 px-2 py-0.5 text-amber-200" dir="ltr">
                {Number(rawUnits.toPrecision(7))} units (raw)
              </span>
            )}
            {mmPerUnit === null ? (
              <>
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  value={calKnownMm}
                  onChange={(e) => setCalKnownMm(e.target.value)}
                  dir="ltr"
                  aria-label={tr(lang, "الطول المعلوم بالملّيمتر للمعايرة", "Known calibration distance (mm)")}
                  className="w-16 rounded bg-slate-900 border border-amber-700 px-1.5 py-0.5 font-mono text-white"
                />
                <span className="text-amber-200">mm</span>
                <button
                  type="button"
                  disabled={rawUnits === null || rawUnits <= 0 || !(Number(calKnownMm) > 0)}
                  onClick={() => {
                    const known = Number(calKnownMm);
                    if (rawUnits && rawUnits > 0 && Number.isFinite(known) && known > 0) {
                      const ratio = known / rawUnits;
                      setMmPerUnit(ratio);
                      resetPendingMeasurement();
                      setSavedBanner(tr(lang, `تمت معايرة النموذج (${ratio.toFixed(4)} مم/وحدة).`, `Calibrated 3D model (${ratio.toFixed(4)} mm/unit).`));
                    }
                  }}
                  className="rounded bg-amber-500 px-2 py-0.5 font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                >
                  {tr(lang, "اعتماد المعايرة", "Apply Calibration")}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMmPerUnit(null);
                  resetPendingMeasurement();
                }}
                className="rounded border border-emerald-500/50 px-2 py-0.5 text-emerald-200 hover:bg-emerald-900"
              >
                {tr(lang, "إلغاء المعايرة", "Clear Calibration")}
              </button>
            )}
          </div>
        </div>
      )}

      {errorMsg ? (
        <div role="alert" className="bg-rose-950/90 text-rose-100 px-3 py-2 text-xs border-b border-rose-800">
          {errorMsg}
          {suiteLog.length > 0 && (
            <div className="w-full flex flex-wrap items-center gap-1.5 border-t border-navy-800 pt-2 text-[11px] text-slate-200">
              <span className="font-semibold text-amber-300">{tr(lang, "سجل قياسات النموذج:", "3D Measurements Log:")}</span>
              {suiteLog.map((item) => (
                <span key={item.id} className="rounded bg-navy-800 border border-navy-700 px-2 py-0.5 font-mono">
                  {item.labelAr}: {item.valueMm} mm
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <canvas
        ref={canvasRef}
        width={760}
        height={360}
        onClick={handleCanvasClick}
        onMouseDown={(e) => {
          if (toolMode !== "orbit") return;
          dragRef.current = { active: true, x: e.clientX, y: e.clientY };
        }}
        onMouseMove={(e) => {
          if (!dragRef.current.active) return;
          const dx = e.clientX - dragRef.current.x;
          const dy = e.clientY - dragRef.current.y;
          dragRef.current = { active: true, x: e.clientX, y: e.clientY };
          setRot((prev) => ({ x: prev.x + dy * 0.01, y: prev.y + dx * 0.01 }));
        }}
        onMouseUp={() => {
          dragRef.current.active = false;
        }}
        onMouseLeave={() => {
          dragRef.current.active = false;
        }}
        className={`w-full block ${toolMode === "caliper" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"}`}
      />

      {savedBanner ? (
        <div role="status" className="bg-emerald-950 text-emerald-100 px-3 py-1.5 text-xs border-t border-emerald-800">
          {savedBanner}
          {suiteLog.length > 0 && (
            <div className="w-full flex flex-wrap items-center gap-1.5 border-t border-navy-800 pt-2 text-[11px] text-slate-200">
              <span className="font-semibold text-amber-300">{tr(lang, "سجل قياسات النموذج:", "3D Measurements Log:")}</span>
              {suiteLog.map((item) => (
                <span key={item.id} className="rounded bg-navy-800 border border-navy-700 px-2 py-0.5 font-mono">
                  {item.labelAr}: {item.valueMm} mm
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {localOnly && <p role="status" className="p-2 text-sm text-amber-200">
        {tr(lang, "ملف محلي للمعاينة فقط. أرفقه بالحالة من الصور والأشعة قبل تسجيل القياس.", "Local preview only. Attach the model to this case before recording measurements.")}
      </p>}
      {!localOnly && (onSaveMeasurement || onToothWidthMeasured || onSaveSuite) ? (
        <div className="flex flex-wrap items-center gap-2 bg-navy-900/95 px-3 py-2.5 text-xs text-white border-t border-navy-800">
          <Ruler className="h-3.5 w-3.5 text-brand-orange shrink-0" />
          <input
            type="text"
            value={manualLabel}
            onChange={(e) => setManualLabel(e.target.value)}
            disabled={mmPerUnit === null}
            className="rounded-lg bg-navy-800 border border-navy-700 px-2 py-1 text-xs text-white w-40 disabled:opacity-40"
          />
          <input
            type="number"
            step="0.1"
            value={mmPerUnit !== null ? manualMm : ""}
            onChange={(e) => setManualMm(e.target.value)}
            disabled={mmPerUnit === null}
            placeholder={mmPerUnit !== null ? "mm" : tr(lang, "يلزم معايرة", "Calibrate first")}
            dir="ltr"
            className="rounded-lg bg-navy-800 border border-navy-700 px-2 py-1 text-xs text-white w-24 font-mono disabled:opacity-40"
          />
          <span className="text-slate-300">{mmPerUnit !== null ? "mm" : tr(lang, "(غير معاير)", "(uncalibrated)")}</span>
          {onSaveMeasurement ? (
            <button
              type="button"
              disabled={!canRecord}
              onClick={() => {
                if (mmPerUnit === null) return;
                const v = Number(manualMm);
                if (Number.isFinite(v) && v > 0) {
                  onSaveMeasurement(v, manualLabel, mmPerUnit);
                  setSuiteLog((prev) => [
                    {
                      id: `m3d-${Date.now()}`,
                      kind: toolMode === "orbit" ? "caliper" : toolMode,
                      labelAr: manualLabel,
                      labelEn: manualLabel,
                      valueMm: v,
                      fdi: toolMode === "tooth_width" ? fdiInput : undefined,
                    },
                    ...prev,
                  ]);
                  setSavedBanner(tr(lang, `أُضيف القياس إلى الملخص بانتظار تأكيد الحفظ (${manualLabel}: ${v} مم)`, `Added to summary, pending save (${manualLabel}: ${v} mm)`));
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-brand-orange px-2.5 py-1 font-bold text-white disabled:opacity-40"
            >
              <Save className="h-3 w-3" />
              {tr(lang, "حفظ القياس", "Save Measurement")}
            </button>
          ) : null}
          {onToothWidthMeasured ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={fdiInput}
                onChange={(e) => {
                  const next = e.target.value;
                  setFdiInput(next);
                  if (toolMode === "tooth_width") {
                    resetPendingMeasurement();
                    setManualLabel(tr(lang, `عرض السن #${next.trim()}`, `Tooth #${next.trim()} Width`));
                  }
                }}
                disabled={mmPerUnit === null}
                className="rounded-lg bg-navy-800 border border-navy-700 px-1.5 py-1 text-xs text-white w-12 font-mono disabled:opacity-40"
                placeholder="FDI"
                dir="ltr"
              />
              <button
                type="button"
                disabled={!canRecord || !validFdi}
                onClick={() => {
                  if (mmPerUnit === null) return;
                  const v = Number(manualMm);
                  if (canRecord && validFdi) {
                    onToothWidthMeasured(fdiInput.trim(), v);
                    setSavedBanner(tr(lang, `تم تسجيل عرض السن #${fdiInput.trim()} (${v} مم)`, `Recorded tooth #${fdiInput.trim()} width (${v} mm)`));
                  }
                }}
                className="rounded-lg bg-emerald-600 px-2 py-1 font-bold text-white disabled:opacity-40"
              >
                {tr(lang, "تسجيل عرض السن", "Save FDI Width")}
              </button>
            </div>
          ) : null}
          {onSaveSuite ? (
            <button
              type="button"
              disabled={!canRecord}
              onClick={() => {
                if (mmPerUnit === null) return;
                const v = Number(manualMm);
                if (Number.isFinite(v) && v > 0) {
                  onSaveSuite(
                    [
                      {
                        id: `m3d-${Date.now()}`,
                        kind: "caliper",
                        labelAr: manualLabel,
                        labelEn: manualLabel,
                        valueMm: v,
                      },
                    ],
                    manualLabel, mmPerUnit,
                  );
                  setSavedBanner(tr(lang, `أُضيف القياس إلى الملخص بانتظار تأكيد الحفظ (${v} مم)`, `Added to summary, pending save (${v} mm)`));
                }
              }}
              className="rounded-lg bg-sky-600 px-2.5 py-1 font-bold text-white disabled:opacity-40"
            >
              {tr(lang, "حفظ ضمن الحالة", "Save to Case")}
            </button>
          ) : null}
          {suiteLog.length > 0 && (
            <div className="w-full flex flex-wrap items-center gap-1.5 border-t border-navy-800 pt-2 text-[11px] text-slate-200">
              <span className="font-semibold text-amber-300">{tr(lang, "سجل قياسات النموذج:", "3D Measurements Log:")}</span>
              {suiteLog.map((item) => (
                <span key={item.id} className="rounded bg-navy-800 border border-navy-700 px-2 py-0.5 font-mono">
                  {item.labelAr}: {item.valueMm} mm
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );

  if (embedded) return content;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-3 md:p-6 overflow-y-auto">
      <div className="w-full max-w-4xl">{content}</div>
    </div>
  );
};
