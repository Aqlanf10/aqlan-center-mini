export const MAX_MODEL3D_TRIANGLES = 1_000_000;
const RENDER_TRIANGLE_BUDGET = 9000;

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
