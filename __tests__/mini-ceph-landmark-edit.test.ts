import { describe, expect, it } from "vitest";
import { editMiniCephLandmark, nudgeMiniCephLandmark } from "../lib/mini-ceph-landmark-edit";

describe("in-case cephalometric landmark corrections", () => {
  it("changes only the selected point and retains an untouched version for undo", () => {
    const original = { S: { x: 0.4, y: 0.5 }, N: { x: 0.6, y: 0.1 } };
    const corrected = editMiniCephLandmark(original, "S", { x: 0.41, y: 0.52 });
    expect(corrected).toEqual({ S: { x: 0.41, y: 0.52 }, N: original.N });
    expect(original.S).toEqual({ x: 0.4, y: 0.5 });
    expect(editMiniCephLandmark(corrected, "S", null)).toEqual({ N: original.N });
  });
  it("does not record no-op or invalid edits", () => {
    const original = { S: { x: 0.4, y: 0.5 } };
    expect(editMiniCephLandmark(original, "S", { ...original.S })).toBe(original);
    expect(editMiniCephLandmark(original, "S", { x: NaN, y: 0.5 })).toBe(original);
    expect(editMiniCephLandmark(original, "S", { x: 1.01, y: 0.5 })).toBe(original);
    expect(editMiniCephLandmark(original, "N", null)).toBe(original);
  });
  it("moves in intrinsic pixels on non-square images and respects raster edges", () => {
    const moved = nudgeMiniCephLandmark({ x: 0.25, y: 0.5 }, 1, -5, 1000, 500);
    expect(moved).toEqual({ x: 0.251, y: 0.49 });
    expect(nudgeMiniCephLandmark({ x: 0, y: 1 }, -1, 5, 1000, 500)).toEqual({ x: 0, y: 1 });
  });
});
