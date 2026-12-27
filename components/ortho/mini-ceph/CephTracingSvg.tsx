"use client";

import type { Point2D } from "@/lib/orthocore/orthoMath";
import {
  CEPH_ANATOMICAL_PLANES,
  CEPH_SOFT_TISSUE_KEYS,
  CEPH_SUPERIMPOSE_SEGMENTS,
} from "./constants";
import { computeNPerpendicularSegment, toothPolygonPoints } from "./geometry";

export type CephTracingSvgProps = {
  width: number;
  height: number;
  landmarks: Record<string, Point2D>;
  isLoupeCopy: boolean;
  showSuperimpose: boolean;
  alignedSuper: Record<string, Point2D> | null;
  showTracing: boolean;
  showTeethAndSoft: boolean;
  showLabels: boolean;
  first: Point2D | null;
  second: Point2D | null;
  tool: string;
  suggestedKeys: ReadonlySet<string>;
  canAct: boolean;
  panMode: boolean;
  onLandmarkPointerDown?: (key: string, ev: React.PointerEvent<SVGCircleElement>) => void;
};

export function CephTracingSvg({
  width,
  height,
  landmarks,
  isLoupeCopy,
  showSuperimpose,
  alignedSuper,
  showTracing,
  showTeethAndSoft,
  showLabels,
  first,
  second,
  tool,
  suggestedKeys,
  canAct,
  panMode,
  onLandmarkPointerDown,
}: CephTracingSvgProps) {
  const scaleStroke = isLoupeCopy ? 1.5 : 1.9;
  const baseR = Math.max(3, width / 170);
  const nPerp = showTracing ? computeNPerpendicularSegment(landmarks, width, height) : null;
  const softPts =
    showTracing && showTeethAndSoft
      ? CEPH_SOFT_TISSUE_KEYS.map((k) => landmarks[k]).filter((p): p is Point2D => Boolean(p))
      : [];

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="absolute inset-0 size-full pointer-events-none"
      aria-hidden="true"
    >
      {/* S-N Registered Superimposition Layer (Reference Stage) */}
      {showSuperimpose && alignedSuper && landmarks.S && landmarks.N && (
        <g opacity="0.82" pointerEvents="none">
          {CEPH_SUPERIMPOSE_SEGMENTS.map(([a, b]) =>
            alignedSuper[a] && alignedSuper[b] ? (
              <line
                key={`sup-${a}-${b}`}
                x1={alignedSuper[a].x * width}
                y1={alignedSuper[a].y * height}
                x2={alignedSuper[b].x * width}
                y2={alignedSuper[b].y * height}
                stroke="#22d3ee"
                strokeWidth={scaleStroke}
                strokeDasharray="7 4"
                vectorEffect="non-scaling-stroke"
              />
            ) : null,
          )}
        </g>
      )}

      {/* Active Anatomical Planes */}
      {showTracing &&
        CEPH_ANATOMICAL_PLANES.map(([a, b, stroke, dashed]) =>
          landmarks[a] && landmarks[b] ? (
            <line
              key={`${a}-${b}`}
              x1={landmarks[a].x * width}
              y1={landmarks[a].y * height}
              x2={landmarks[b].x * width}
              y2={landmarks[b].y * height}
              stroke={stroke}
              strokeWidth={scaleStroke}
              strokeDasharray={dashed ? "6 4" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ) : null,
        )}

      {/* Fallback Anatomical Occlusal Plane (U6–U1Tip) when OcclP–OcclA is not yet placed */}
      {showTracing && !(landmarks.OcclP && landmarks.OcclA) && landmarks.U6 && landmarks.U1Tip && (
        <line
          x1={landmarks.U6.x * width}
          y1={landmarks.U6.y * height}
          x2={landmarks.U1Tip.x * width}
          y2={landmarks.U1Tip.y * height}
          stroke="#facc15"
          strokeWidth={scaleStroke}
          strokeDasharray="4 4"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {/* McNamara N-Perpendicular dropped from N orthogonal to Frankfort (Po–Or) */}
      {nPerp && (
        <line
          x1={nPerp.x1}
          y1={nPerp.y1}
          x2={nPerp.x2}
          y2={nPerp.y2}
          stroke="#c084fc"
          strokeWidth={1.4}
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {/* Tooth Silhouettes & Soft Tissue Contour */}
      {showTracing && showTeethAndSoft && landmarks.U1Apex && landmarks.U1Tip && (
        <polygon
          points={toothPolygonPoints(landmarks.U1Apex, landmarks.U1Tip, width, height)}
          fill="rgba(251,113,133,0.28)"
          stroke="#fb7185"
          strokeWidth={1.6}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {showTracing && showTeethAndSoft && landmarks.L1Apex && landmarks.L1Tip && (
        <polygon
          points={toothPolygonPoints(landmarks.L1Apex, landmarks.L1Tip, width, height)}
          fill="rgba(96,165,250,0.28)"
          stroke="#60a5fa"
          strokeWidth={1.6}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {softPts.length >= 3 && (
        <polyline
          points={softPts.map((p) => `${p.x * width},${p.y * height}`).join(" ")}
          fill="none"
          stroke="#fde68a"
          strokeWidth={2.2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}

      {/* Calibration Ruler Line */}
      {first && second && (
        <line
          x1={first.x * width}
          y1={first.y * height}
          x2={second.x * width}
          y2={second.y * height}
          stroke="#f59e0b"
          strokeWidth={2.2}
          strokeDasharray="5 3"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {first && (
        <circle cx={first.x * width} cy={first.y * height} r={baseR} fill="#f59e0b" stroke="#fff" strokeWidth={1} />
      )}
      {second && (
        <circle cx={second.x * width} cy={second.y * height} r={baseR} fill="#f59e0b" stroke="#fff" strokeWidth={1} />
      )}

      {/* Placed Landmarks */}
      {Object.entries(landmarks).map(([key, p]) => {
        const isSelected = key === tool;
        const isSuggested = suggestedKeys.has(key);
        const cx = p.x * width;
        const cy = p.y * height;
        return (
          <g key={key}>
            <circle
              data-landmark={isLoupeCopy ? undefined : key}
              cx={cx}
              cy={cy}
              r={isSelected ? baseR * 1.45 : baseR}
              fill={isSelected ? "#f59e0b" : isSuggested ? "#facc15" : "#38bdf8"}
              stroke={isSuggested ? "#713f12" : "#ffffff"}
              strokeWidth={isSelected ? 2 : 1.3}
              vectorEffect="non-scaling-stroke"
              style={{ pointerEvents: !isLoupeCopy && canAct && !panMode ? "all" : "none", cursor: "grab" }}
              onPointerDown={
                isLoupeCopy || !onLandmarkPointerDown ? undefined : (ev) => onLandmarkPointerDown(key, ev)
              }
            />
            {showLabels && (
              <text
                x={cx + baseR * 1.6}
                y={cy - baseR * 0.6}
                fill={isSelected ? "#fde047" : "#f8fafc"}
                stroke="#020617"
                strokeWidth={Math.max(1, baseR * 0.45)}
                paintOrder="stroke"
                fontSize={Math.max(11, width / 62)}
                fontWeight="bold"
              >
                {key === "PogS" ? "Pog'" : key}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
