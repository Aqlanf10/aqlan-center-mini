"use client";

import { useRef, useState } from "react";
import type { Point2D } from "@/lib/orthocore/orthoMath";
import { CephLoupeOverlay } from "./CephLoupeOverlay";
import { CephTracingSvg } from "./CephTracingSvg";
import type { LoupeState, MiniCephDocument } from "./types";

type CephViewportProps = {
  doc: MiniCephDocument;
  landmarks: Record<string, Point2D>;
  suggestedKeys: ReadonlySet<string>;
  tool: string;
  first: Point2D | null;
  second: Point2D | null;
  canAct: boolean;
  loaded: "loading" | "ok" | "bad";
  zoom: number;
  pan: { x: number; y: number };
  panMode: boolean;
  brightness: number;
  contrast: number;
  invertGray: boolean;
  showTracing: boolean;
  showTeethAndSoft: boolean;
  showLabels: boolean;
  showSuperimpose: boolean;
  alignedSuper: Record<string, Point2D> | null;
  loupeEnabled: boolean;
  loupePower: 2 | 3 | 4;
  loupeSize: 140 | 184 | 240 | 300;
  cursorLoupe: LoupeState | null;
  onCursorLoupeChange: (next: LoupeState | null) => void;
  onPanChange: (next: { x: number; y: number }) => void;
  onLoadedChange: (status: "loading" | "ok" | "bad") => void;
  onSelectTool: (key: string) => void;
  onPlaceAt: (pt: Point2D) => void;
  onDragLandmark: (key: string, pt: Point2D) => void;
  onDragCommit: (origin: Record<string, Point2D>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
};

function safeCapture(el: HTMLElement | null, pointerId: number) {
  try {
    el?.setPointerCapture?.(pointerId);
  } catch {}
}

function safeRelease(el: HTMLElement | null, pointerId: number) {
  try {
    if (el?.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
  } catch {}
}

export function CephViewport({
  doc,
  landmarks,
  suggestedKeys,
  tool,
  first,
  second,
  canAct,
  loaded,
  zoom,
  pan,
  panMode,
  brightness,
  contrast,
  invertGray,
  showTracing,
  showTeethAndSoft,
  showLabels,
  showSuperimpose,
  alignedSuper,
  loupeEnabled,
  loupePower,
  loupeSize,
  cursorLoupe,
  onCursorLoupeChange: setCursorLoupe,
  onPanChange,
  onLoadedChange,
  onSelectTool,
  onPlaceAt,
  onDragLandmark,
  onDragCommit,
  onKeyDown,
}: CephViewportProps) {
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const panStartRef = useRef<{ clientX: number; clientY: number; origX: number; origY: number } | null>(null);
  const dragOriginRef = useRef<Record<string, Point2D> | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const toNormalized = (clientX: number, clientY: number): Point2D | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const updateLoupeFromPointer = (clientX: number, clientY: number, pointerType: string) => {
    if (!loupeEnabled || panMode || !viewportRef.current || !stageRef.current) return;
    const vpRect = viewportRef.current.getBoundingClientRect();
    const stRect = stageRef.current.getBoundingClientRect();
    if (stRect.width <= 0 || stRect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (clientX - stRect.left) / stRect.width));
    const ny = Math.max(0, Math.min(1, (clientY - stRect.top) / stRect.height));
    setCursorLoupe({
      vx: clientX - vpRect.left,
      vy: clientY - vpRect.top,
      nx,
      ny,
      stageW: stRect.width,
      stageH: stRect.height,
      vpW: viewportRef.current.clientWidth,
      vpH: viewportRef.current.clientHeight,
      pointerType,
    });
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panMode || e.button === 1) {
      e.preventDefault();
      panStartRef.current = { clientX: e.clientX, clientY: e.clientY, origX: pan.x, origY: pan.y };
      setCursorLoupe(null);
      safeCapture(e.currentTarget, e.pointerId);
      return;
    }
    if (!canAct || e.button !== 0 || draggingKey) return;
    updateLoupeFromPointer(e.clientX, e.clientY, e.pointerType);
    const pt = toNormalized(e.clientX, e.clientY);
    if (!pt) return;
    e.currentTarget.focus();
    onPlaceAt(pt);
    if (e.pointerType === "touch") {
      // Allow sliding finger immediately after touch placement to fine-tune the landmark with the loupe!
      const placedKey = tool !== "cal1" && tool !== "cal2" ? tool : null;
      if (placedKey) {
        dragOriginRef.current = landmarks;
        setDraggingKey(placedKey);
        safeCapture(e.currentTarget, e.pointerId);
      }
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStartRef.current) {
      setCursorLoupe(null);
      const dx = e.clientX - panStartRef.current.clientX;
      const dy = e.clientY - panStartRef.current.clientY;
      onPanChange({ x: panStartRef.current.origX + dx, y: panStartRef.current.origY + dy });
      return;
    }
    updateLoupeFromPointer(e.clientX, e.clientY, e.pointerType);
    if (!draggingKey || !canAct) return;
    const pt = toNormalized(e.clientX, e.clientY);
    if (!pt) return;
    onDragLandmark(draggingKey, pt);
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    panStartRef.current = null;
    if (draggingKey) {
      if (dragOriginRef.current) {
        onDragCommit(dragOriginRef.current);
        dragOriginRef.current = null;
      }
      setDraggingKey(null);
      if (e.pointerType === "touch") {
        setCursorLoupe(null);
      }
    }
    safeRelease(e.currentTarget, e.pointerId);
  };

  const handleLandmarkPointerDown = (key: string, ev: React.PointerEvent<SVGCircleElement>) => {
    if (!canAct || panMode) return;
    ev.stopPropagation();
    onSelectTool(key);
    dragOriginRef.current = landmarks;
    setDraggingKey(key);
    updateLoupeFromPointer(ev.clientX, ev.clientY, ev.pointerType);
    safeCapture(stageRef.current, ev.pointerId);
  };

  return (
    <div className="min-w-0 rounded-xl bg-slate-950 p-2 border border-slate-800">
      <div
        ref={viewportRef}
        dir="ltr"
        onPointerLeave={() => {
          if (!draggingKey) setCursorLoupe(null);
        }}
        className="relative mx-auto w-full overflow-hidden rounded-lg bg-black select-none"
        style={{ aspectRatio: `${doc.width} / ${doc.height}`, maxWidth: (620 * doc.width) / doc.height }}
      >
        <div
          ref={stageRef}
          data-testid="mini-ceph-raster"
          tabIndex={0}
          role="application"
          aria-label={`أشعة السيفالو ${doc.title}`}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          onKeyDown={onKeyDown}
          className="relative size-full focus-visible:outline-none"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "center center",
            touchAction: "none",
            cursor: panMode ? "grab" : draggingKey ? "grabbing" : canAct ? "crosshair" : "default",
          }}
        >
          <img
            src={`/api/documents/${doc.documentId}`}
            alt={doc.title}
            draggable={false}
            className="pointer-events-none size-full block"
            style={{
              filter: `brightness(${brightness}%) contrast(${contrast}%) ${invertGray ? "invert(1)" : ""}`,
            }}
            onLoad={(e) =>
              onLoadedChange(
                e.currentTarget.naturalWidth === doc.width && e.currentTarget.naturalHeight === doc.height
                  ? "ok"
                  : "bad",
              )
            }
            onError={() => onLoadedChange("bad")}
          />
          <CephTracingSvg
            width={doc.width}
            height={doc.height}
            landmarks={landmarks}
            isLoupeCopy={false}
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
            onLandmarkPointerDown={handleLandmarkPointerDown}
          />
        </div>

        {/* Floating Local Magnifier Loupe (tracks mouse & touch accurately even under zoom/pan & non-square aspect ratios) */}
        {loupeEnabled && cursorLoupe && !panMode && loaded === "ok" && (
          <CephLoupeOverlay
            doc={doc}
            cursorLoupe={cursorLoupe}
            loupeSize={loupeSize}
            loupePower={loupePower}
            viewportWidth={cursorLoupe.vpW}
            viewportHeight={cursorLoupe.vpH}
            brightness={brightness}
            contrast={contrast}
            invertGray={invertGray}
            landmarks={landmarks}
            showSuperimpose={showSuperimpose}
            alignedSuper={alignedSuper}
            showTracing={showTracing}
            showTeethAndSoft={showTeethAndSoft}
            showLabels={showLabels}
            first={first}
            second={second}
            tool={tool}
            draggingKey={draggingKey}
            suggestedKeys={suggestedKeys}
            canAct={canAct}
            panMode={panMode}
          />
        )}
      </div>
      <p className="mt-1.5 text-center text-[11px] text-slate-400">
        انقر لوضع المعلم أو اسحب أي نقطة لتحريكها (مع العدسة الموضعية). الأسهم تحرّك النقطة بدقة 1px (أو 5px مع Shift)، وCtrl+Z/Y للتراجع والإعادة.
      </p>
    </div>
  );
}
