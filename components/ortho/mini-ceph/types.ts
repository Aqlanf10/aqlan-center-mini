import type { CephSystemId, Point2D } from "@/lib/orthocore/orthoMath";
import type { compileMiniCephTrace, VerifiedMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";

export type Calibration = { first: Point2D; second: Point2D; mm: number };

export type MiniCephInput = {
  documentId: number;
  stage: VerifiedMiniCephRaster["stage"];
  system: CephSystemId;
  landmarks: Record<string, Point2D>;
  calibration: Calibration | null;
};

export type MiniCephDocument = VerifiedMiniCephRaster & { title: string };

export type MiniCephSavedTrace = MiniCephInput & {
  id: string;
  version: number;
  approvedBy?: string;
  secondaryApprovedBy?: string;
};

export type MiniCephAnalysisProps = {
  documents: MiniCephDocument[];
  traces: MiniCephSavedTrace[];
  canDraw: boolean;
  onSave: (input: MiniCephInput) => Promise<void>;
  onReview?: (trace: MiniCephSavedTrace, review: "first" | "second") => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
};

export type LoupeState = {
  vx: number;
  vy: number;
  nx: number;
  ny: number;
  stageW: number;
  stageH: number;
  vpW: number;
  vpH: number;
  pointerType: string;
};

export type SuperCandidate = {
  trace: MiniCephSavedTrace;
  doc: MiniCephDocument;
};

export type CephCompiledResult = ReturnType<typeof compileMiniCephTrace>;
