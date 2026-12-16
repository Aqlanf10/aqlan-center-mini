import { expect, it } from "vitest";
import { parseStlOrObjBuffer } from "@/lib/mini-ortho-mesh";
import { measureScannerEntry, scannerStage, type ScannerEntry } from "@/lib/mini-ortho-scanner";
import { calculateMiniCastDraft } from "@/lib/mini-ortho-cast-input";
import { clinicalWorkspaceAccess } from "@/lib/ortho-privacy";
import { createDefaultOrthoWorkspace } from "@/lib/ortho-workspace-types";
import { filterWorkspaceByPrivacy } from "@/lib/ortho-workspace-store";

// Independent physical reference: a half-inch gauge and a perpendicular one-inch edge.
it.each([
  ["inch.obj", "v 0 0 0\nv 0.5 0 0\nv 0 1 0\nf 1 2 3\n", 25.4],
  ["metric.stl", "solid mm\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 12.7 0 0\nvertex 0 25.4 0\nendloop\nendfacet\nendsolid mm", 1],
  ["metre.obj", "v 0 0 0\nv .0127 0 0\nv 0 .0254 0\nf 1 2 3\n", 1000],
] as const)("measures 25.4 mm on %s with independent reference units", (name, file, scale) => {
  const mesh = parseStlOrObjBuffer(new TextEncoder().encode(file).buffer, name);
  const [a, b, c] = mesh.triangles[0];
  const entry: ScannerEntry = { kind: "caliper", label: "Edge", calibration: { knownMm: 12.7, points: [a, b] }, points: [a, c] };
  const result = measureScannerEntry(mesh, entry, []);
  expect(result).toMatchObject({ valueMm: 25.4, source: "mesh" });
  expect(result?.calibration.mmPerUnit).toBeCloseTo(scale, 8);
  expect(measureScannerEntry(mesh, { ...entry, points: undefined, manualMm: 25.4 }, []))
    .toMatchObject({ valueMm: 25.4, source: "manual" });
  expect(measureScannerEntry(mesh, { ...entry, calibration: { points: [a, a], knownMm: 12.7 } }, [])).toBeNull();
});

it("projects only a new scanner draft for the current authorized model and stage", () => {
  const record = createDefaultOrthoWorkspace(7, 11);
  const row = { id: "syn", analysisType: "model3d_mesh", linkedMediaId: "doc-3", stage: "T0", version: 1,
    approvalStatus: "draft", scannerSchema: 1, calibrationValid: true, scannerValues: [{ label: "Edge", valueMm: 25.4 }] };
  record.orthoCoreCase = { analyses: [row, { id: "old", analysisType: "model3d_mesh" }] };
  const grants = { canViewXrays: true, canUploadXrays: false, canViewPlans: false, canEditPlans: false, canEditPatient: true };
  const allowed = clinicalWorkspaceAccess("doctor", grants);
  const sources = new Map([["doc-3", scannerStage("initial")]]);
  const view = (access = allowed, visible = sources) => filterWorkspaceByPrivacy(record, access, visible).filtered.orthoCoreCase?.analyses;
  expect(view()).toEqual([row]);
  expect(view(allowed, new Map())).toEqual([]);
  expect(view(allowed, new Map([["doc-3", scannerStage("progress")]]))).toEqual([]);
  expect(view(clinicalWorkspaceAccess("doctor", { ...grants, canViewXrays: false }))).toEqual([]);
  expect(view(clinicalWorkspaceAccess("admin", { ...grants, canEditPatient: false }))).toEqual([]);
  expect(allowed.sections.model3d).toBe(false);
  expect(allowed.permissions["measurements.approve"]).toBe(false);
});

it("checks raw bilateral Bolton sums before ratios and leaves only anterior Bolton with a missing molar", () => {
  // One side U = (8+8+9) + (7+8+10), L = (6+6.5+7) + (8+8+10).
  const teeth: Record<string, number> = {};
  for (const q of [1, 2, 3, 4]) {
    (q < 3 ? [8, 8, 9, 7, 8, 10] : [6, 6.5, 7, 8, 8, 10]).forEach((v, i) => { teeth[10 * q + i + 1] = v; });
  }
  const compute = () => calculateMiniCastDraft({ stage: "permanent", toothWidths: teeth, measurements: {} }, "permanent");
  expect(compute()).toMatchObject({ computed: { bolton: { u6: 50, l6: 39, u12: 100, l12: 91,
    anteriorRatio: 78, overallRatio: 91 } } });
  delete teeth[16];
  expect(compute()).toMatchObject({ computed: { bolton: { u6: 50, l6: 39, u12: null, l12: 91,
    anteriorRatio: 78, overallRatio: null, overallExcess: null } } });
});
