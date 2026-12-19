import type { Point2D } from "@/lib/orthocore/orthoMath";

export const MINI_CEPH_EDIT_LIMIT = 50;
export type MiniCephLandmarks = Record<string, Point2D>;

export function editMiniCephLandmark(
  landmarks: MiniCephLandmarks, key: string, point: Point2D | null,
): MiniCephLandmarks {
  const current = landmarks[key];
  if (point === null && !current) return landmarks;
  if (point && (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)) return landmarks;
  if (current && point && current.x === point.x && current.y === point.y) return landmarks;
  const updated = { ...landmarks };
  if (point) updated[key] = { x: point.x, y: point.y };
  else delete updated[key];
  return updated;
}

export function nudgeMiniCephLandmark(
  point: Point2D, horizontalPixels: number, verticalPixels: number, width: number, height: number,
): Point2D {
  const within = (value: number) => Math.max(0, Math.min(1, value));
  return {
    x: within(point.x + horizontalPixels / width),
    y: within(point.y + verticalPixels / height),
  };
}
