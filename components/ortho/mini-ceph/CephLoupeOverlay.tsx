"use client";

import type { Point2D } from "@/lib/orthocore/orthoMath";
import { CephTracingSvg } from "./CephTracingSvg";
import type { LoupeState, MiniCephDocument } from "./types";

type CephLoupeOverlayProps = {
  doc: MiniCephDocument;
  cursorLoupe: LoupeState;
  loupeSize: 140 | 184 | 240 | 300;
  loupePower: 2 | 3 | 4;
  viewportWidth: number;
  viewportHeight: number;
  brightness: number;
  contrast: number;
  invertGray: boolean;
  landmarks: Record<string, Point2D>;
  showSuperimpose: boolean;
  alignedSuper: Record<string, Point2D> | null;
  showTracing: boolean;
  showTeethAndSoft: boolean;
  showLabels: boolean;
  first: Point2D | null;
  second: Point2D | null;
  tool: string;
  draggingKey: string | null;
  suggestedKeys: ReadonlySet<string>;
  canAct: boolean;
  panMode: boolean;
};

export function CephLoupeOverlay({
  doc,
  cursorLoupe,
  loupeSize,
  loupePower,
  viewportWidth,
  viewportHeight,
  brightness,
  contrast,
  invertGray,
  landmarks,
  showSuperimpose,
  alignedSuper,
  showTracing,
  showTeethAndSoft,
  showLabels,
  first,
  second,
  tool,
  draggingKey,
  suggestedKeys,
  canAct,
  panMode,
}: CephLoupeOverlayProps) {
  const loupeHalf = loupeSize / 2;
  const lensW = cursorLoupe.stageW * loupePower;
  const lensH = cursorLoupe.stageH * loupePower;
  const isTouch = cursorLoupe.pointerType === "touch";
  const rawLeft = cursorLoupe.vx - loupeHalf;
  const rawTop = isTouch ? cursorLoupe.vy - loupeHalf - 76 : cursorLoupe.vy - loupeHalf;
  const clampedLeft = Math.max(4, Math.min(viewportWidth - loupeSize - 4, rawLeft));
  const clampedTop = Math.max(4, Math.min(viewportHeight - loupeSize - 4, rawTop));

  return (
    <div
      data-testid="mini-ceph-loupe"
      data-loupe-power={loupePower}
      data-loupe-nx={cursorLoupe.nx.toFixed(4)}
      data-loupe-ny={cursorLoupe.ny.toFixed(4)}
      dir="ltr"
      className="pointer-events-none absolute z-30 rounded-full overflow-hidden border-2 border-amber-400 shadow-2xl bg-black"
      style={{
        width: `${loupeSize}px`,
        height: `${loupeSize}px`,
        left: `${clampedLeft}px`,
        top: `${clampedTop}px`,
      }}
    >
      <div
        className="absolute"
        style={{
          width: `${lensW}px`,
          height: `${lensH}px`,
          left: `${loupeHalf - cursorLoupe.nx * lensW}px`,
          top: `${loupeHalf - cursorLoupe.ny * lensH}px`,
        }}
      >
        <img
          src={`/api/documents/${doc.documentId}`}
          alt=""
          draggable={false}
          className="size-full block"
          style={{
            filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}`,
          }}
        />
        <CephTracingSvg
          width={doc.width}
          height={doc.height}
          landmarks={landmarks}
          isLoupeCopy={true}
          showSuperimpose={showSuperimpose}
          alignedSuper={alignedSuper}
          showTracing={showTracing}
          showTeethAndSoft={showTeethAndSoft}
          showLabels={showLabels}
          first={first}
          second={second}
          tool={tool}
          suggestedKeys={suggestedKeys}
          canAct={canAct}
          panMode={panMode}
        />
      </div>
      {/* Precision Crosshair inside Loupe */}
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="w-full h-px bg-amber-400/75" />
      </div>
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="h-full w-px bg-amber-400/75" />
      </div>
      <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 border border-amber-400/60 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
        {draggingKey ?? tool} · {loupePower}×
      </div>
    </div>
  );
}
