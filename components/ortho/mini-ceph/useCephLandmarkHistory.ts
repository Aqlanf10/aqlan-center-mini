"use client";

import { useCallback, useMemo, useState } from "react";
import { CEPH_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
import { editMiniCephLandmark, nudgeMiniCephLandmark, MINI_CEPH_EDIT_LIMIT } from "@/lib/mini-ceph-landmark-edit";
import { suggestMiniCephLandmarks } from "@/lib/mini-ceph-landmark-suggest";

export function useCephLandmarkHistory({
  initialLandmarks,
  docWidth,
  docHeight,
  canAct,
  tool,
  setTool,
  setFirst,
  setSecond,
  onDirty,
  onNotice,
  onError,
}: {
  initialLandmarks: Record<string, Point2D>;
  docWidth: number;
  docHeight: number;
  canAct: boolean;
  tool: string;
  setTool: (next: string) => void;
  setFirst: (pt: Point2D | null) => void;
  setSecond: (pt: Point2D | null) => void;
  onDirty: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [landmarks, setLandmarks] = useState<Record<string, Point2D>>(initialLandmarks);
  const [suggestedKeys, setSuggestedKeys] = useState<Set<string>>(() => new Set());
  const [past, setPast] = useState<Record<string, Point2D>[]>([]);
  const [future, setFuture] = useState<Record<string, Point2D>[]>([]);

  // Exclude unreviewed geometric suggestions from all computed clinical metrics until explicitly reviewed/adjusted by the clinician.
  const reviewedLandmarks = useMemo(() => {
    if (suggestedKeys.size === 0) return landmarks;
    const filtered: Record<string, Point2D> = {};
    for (const [key, pt] of Object.entries(landmarks)) {
      if (!suggestedKeys.has(key)) filtered[key] = pt;
    }
    return filtered;
  }, [landmarks, suggestedKeys]);

  const commitLandmarks = useCallback(
    (next: Record<string, Point2D>, prevSnapshot: Record<string, Point2D>) => {
      setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), prevSnapshot]);
      setFuture([]);
      setLandmarks(next);
      onDirty();
      onNotice("");
      onError("");
    },
    [onDirty, onNotice, onError],
  );

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((stack) => stack.slice(0, -1));
    setFuture((stack) => [landmarks, ...stack.slice(0, MINI_CEPH_EDIT_LIMIT - 1)]);
    setLandmarks(previous);
    onDirty();
    onNotice("");
  }, [past, landmarks, onDirty, onNotice]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((stack) => stack.slice(1));
    setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), landmarks]);
    setLandmarks(next);
    onDirty();
    onNotice("");
  }, [future, landmarks, onDirty, onNotice]);

  const placeAt = (pt: Point2D) => {
    if (!canAct) return;
    if (tool === "cal1") {
      setFirst(pt);
      setTool("cal2");
      onDirty();
      return;
    }
    if (tool === "cal2") {
      setSecond(pt);
      setTool("S");
      onDirty();
      return;
    }
    const next = editMiniCephLandmark(landmarks, tool, pt);
    if (!next) return;
    commitLandmarks(next, landmarks);
    setSuggestedKeys((prev) => {
      if (!prev.has(tool)) return prev;
      const copy = new Set(prev);
      copy.delete(tool);
      return copy;
    });
    const currentIdx = CEPH_LANDMARKS_CATALOG.findIndex((item) => item.key === tool);
    const nextUnplaced = CEPH_LANDMARKS_CATALOG.slice(currentIdx + 1).find((item) => !next[item.key]);
    if (!landmarks[tool] && nextUnplaced) setTool(nextUnplaced.key);
  };

  const handleDragLandmark = (key: string, pt: Point2D) => {
    setLandmarks((prev) => ({ ...prev, [key]: pt }));
    setSuggestedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const copy = new Set(prev);
      copy.delete(key);
      return copy;
    });
    onDirty();
    onNotice("");
  };

  const handleDragCommit = (origin: Record<string, Point2D>) => {
    setPast((stack) => [...stack.slice(-MINI_CEPH_EDIT_LIMIT + 1), origin]);
    setFuture([]);
  };

  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canAct) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      handleRedo();
      return;
    }
    if (tool === "cal1" || tool === "cal2") return;
    const step = e.shiftKey ? 5 : 1;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = move[e.key];
    if (!delta || !landmarks[tool]) return;
    e.preventDefault();
    const nudged = nudgeMiniCephLandmark(landmarks[tool], delta[0], delta[1], docWidth, docHeight);
    const next = editMiniCephLandmark(landmarks, tool, nudged);
    if (next === landmarks) return;
    commitLandmarks(next, landmarks);
  };

  const removePoint = () => {
    if (!canAct || tool === "cal1" || tool === "cal2" || !landmarks[tool]) return;
    const next = editMiniCephLandmark(landmarks, tool, null);
    if (!next) return;
    commitLandmarks(next, landmarks);
    setSuggestedKeys((prev) => {
      const copy = new Set(prev);
      copy.delete(tool);
      return copy;
    });
  };

  const handleSuggestGeometricLandmarks = () => {
    if (!canAct) return;
    const result = suggestMiniCephLandmarks(docWidth, docHeight, landmarks);
    if (result.suggestedKeys.length === 0) {
      onNotice("جميع المعالم محددة بالفعل على هذه الأشعة.");
      return;
    }
    commitLandmarks(result.landmarks, landmarks);
    setSuggestedKeys((prev) => {
      const next = new Set(prev);
      for (const k of result.suggestedKeys) next.add(k);
      return next;
    });
    onNotice(
      result.usedAnchorFrame
        ? `تم وضع ${result.suggestedKeys.length} موضعًا هندسيًا أوليًا بالاعتماد على S و N. هذه مواضع استرشادية غير معتمدة — يرجى مراجعتها وتعديلها يدويًا قبل الحفظ.`
        : `تم وضع ${result.suggestedKeys.length} موضعًا هندسيًا أوليًا (يمكنك ضبط S و N أولًا لتحسين المحاذاة). يرجى مراجعة كل نقطة يدويًا قبل الحفظ.`,
    );
  };

  const confirmSuggestedLandmark = (key: string) => {
    if (!suggestedKeys.has(key)) return;
    setSuggestedKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    onDirty();
    onNotice(`تم تأكيد مراجعة النقطة (${key}) وإدراجها في الحسابات.`);
    onError("");
  };

  const discardUnreviewedSuggestions = () => {
    if (suggestedKeys.size === 0) return;
    const cleaned: Record<string, Point2D> = {};
    for (const [key, pt] of Object.entries(landmarks)) {
      if (!suggestedKeys.has(key)) cleaned[key] = pt;
    }
    setSuggestedKeys(new Set());
    commitLandmarks(cleaned, landmarks);
    onNotice("تم حذف جميع النقاط المقترحة غير المراجَعة.");
  };

  const resetLandmarks = (nextLandmarks: Record<string, Point2D>) => {
    setLandmarks(nextLandmarks);
    setSuggestedKeys(new Set());
    setPast([]);
    setFuture([]);
  };

  return {
    landmarks,
    reviewedLandmarks,
    suggestedKeys,
    pastLength: past.length,
    futureLength: future.length,
    handleUndo,
    handleRedo,
    placeAt,
    handleDragLandmark,
    handleDragCommit,
    handleKey,
    removePoint,
    handleSuggestGeometricLandmarks,
    confirmSuggestedLandmark,
    discardUnreviewedSuggestions,
    resetLandmarks,
  };
}
