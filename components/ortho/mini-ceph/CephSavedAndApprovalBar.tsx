"use client";

import type { CephCompiledResult, MiniCephSavedTrace } from "./types";

type CephSavedAndApprovalBarProps = {
  saved: MiniCephSavedTrace[];
  canDraw: boolean;
  canAct: boolean;
  saving: boolean;
  dirty: boolean;
  openedId: string | null;
  computed: CephCompiledResult;
  suggestedCount: number;
  onStartFresh: () => void;
  onOpenSaved: (trace: MiniCephSavedTrace) => void;
  onReviewTrace?: (trace: MiniCephSavedTrace) => Promise<void>;
};

export function CephSavedAndApprovalBar({
  saved,
  canDraw,
  canAct,
  saving,
  dirty,
  openedId,
  computed,
  suggestedCount,
  onStartFresh,
  onOpenSaved,
  onReviewTrace,
}: CephSavedAndApprovalBarProps) {
  const openedTrace =
    onReviewTrace && !dirty && !saving && computed.ok && computed.readyForApproval && suggestedCount === 0
      ? saved.find((row) => row.id === openedId) ?? null
      : null;

  return (
    <>
      {/* Saved Drafts Reopen Bar */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs">
        <span className="font-semibold text-slate-700">مسودات هذه الأشعة ({saved.length}):</span>
        {canDraw && (
          <button
            type="button"
            disabled={saving}
            onClick={onStartFresh}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 hover:bg-slate-50"
          >
            رسم جديد
          </button>
        )}
        {saved.map((trace) => (
          <button
            key={trace.id}
            type="button"
            aria-label={`فتح مسودة ${trace.version}`}
            aria-pressed={openedId === trace.id && !dirty}
            disabled={saving}
            onClick={() => onOpenSaved(trace)}
            className={`rounded-lg border px-2.5 py-1 transition-colors ${
              openedId === trace.id && !dirty
                ? "border-navy-900 bg-navy-900 text-white font-semibold"
                : "border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100"
            }`}
          >
            فتح {trace.approvedBy ? "رسم معتمد" : "مسودة"} {trace.version}
          </button>
        ))}
      </div>

      {openedTrace && onReviewTrace && (
        <div className="rounded-lg border border-teal-200 p-3 text-xs space-y-2">
          <p>{openedTrace.approvedBy ? `معتمد بواسطة ${openedTrace.approvedBy}` : "الرسم المحفوظ جاهز لمراجعة الطبيب المسؤول."}</p>
          {openedTrace.secondaryApprovedBy ? (
            <p>مراجعة ثانية: {openedTrace.secondaryApprovedBy}</p>
          ) : (
            <button
              type="button"
              disabled={!canAct}
              className="rounded-md border px-3 py-1.5"
              onClick={() => void onReviewTrace(openedTrace)}
            >
              {openedTrace.approvedBy ? "مراجعة ثانية اختيارية" : "اعتماد الطبيب المسؤول"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
