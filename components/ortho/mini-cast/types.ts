import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";

export type RecordedStage = "permanent" | "mixed" | "primary" | null;
export type ViewMode = "permanent" | "mixed";

export type MixedProtocolState = {
  sex: string;
  confidence: string;
  spaceMode: string;
  canineSource: string;
};

export type CastFormDraftState = MixedProtocolState & {
  values: Record<string, string>;
};

export type MiniCastAnalysisProps = {
  stage: RecordedStage;
  recordedStageLabel?: string;
  drafts: readonly SavedMiniCastDraft[];
  canEdit: boolean;
  onSave: (value: unknown) => Promise<void>;
  registerGuard: (guard: () => boolean) => () => void;
  scannerSource?: string;
  scannerToothWidths?: Readonly<Record<string, number>>;
  onSelectStage?: (option: { valueAr: string; status: "normal" | "finding" }) => Promise<void>;
};
