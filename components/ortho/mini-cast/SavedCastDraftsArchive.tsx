"use client";

import { useMemo } from "react";
import type { SavedMiniCastDraft } from "@/lib/mini-ortho-cast-draft";
import {
  describeMiniCastDraftTitle,
  extractUnifiedMiniCastMetrics,
  formatCastValue,
  type UnifiedCastMetric,
} from "@/lib/mini-ortho-cast-results";
import type { RecordedStage } from "./types";

/** Unified metrics table shared identically between Saved Draft History and PrintView. */
function UnifiedDraftMetricsTable({ draft }: { draft: SavedMiniCastDraft }) {
  const metrics = useMemo(() => extractUnifiedMiniCastMetrics(draft), [draft]);
  const grouped = useMemo(() => {
    const map = new Map<string, { title: string; items: UnifiedCastMetric[] }>();
    for (const m of metrics) {
      const existing = map.get(m.groupId);
      if (existing) existing.items.push(m);
      else map.set(m.groupId, { title: m.groupAr, items: [m] });
    }
    return [...map.entries()];
  }, [metrics]);

  if (metrics.length === 0) {
    return <p className="mt-2 text-xs text-slate-600">المدخلات الحالية لا تكفي لحساب مؤشر.</p>;
  }

  return (
    <div className="mt-3 space-y-3">
      {draft.input.stage === "mixed" &&
        (draft.computed as Record<string, unknown>).incisorRangeValid === false &&
        typeof (draft.computed as Record<string, unknown>).incisorRangeWarningAr === "string" && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {String((draft.computed as Record<string, unknown>).incisorRangeWarningAr)}
          </p>
        )}
      {grouped.map(([gId, group]) => (
        <div key={gId} className="rounded-lg border border-slate-200 overflow-hidden">
          <div className="bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-800">{group.title}</div>
          <dl className="grid grid-cols-1 gap-px bg-slate-200 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            {group.items.map((m) => (
              <div key={m.key} data-cast-metric={m.key} className="bg-white p-2.5 space-y-0.5">
                <dt className="font-medium text-slate-700">{m.labelAr}</dt>
                <dd className="font-mono font-bold text-slate-950" dir="ltr">
                  {formatCastValue(m.value, m.unit, m.signed)}
                </dd>
                {(m.normRange || m.interpretation) && (
                  <p className="text-[11px] text-slate-500">
                    {m.normRange ? (
                      <span dir="ltr" className="font-mono">
                        {m.normRange}
                      </span>
                    ) : null}
                    {m.normRange && m.interpretation ? " · " : null}
                    {m.interpretation}
                  </p>
                )}
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

type SavedCastDraftsArchiveProps = {
  drafts: readonly SavedMiniCastDraft[];
  stage: RecordedStage;
  canEdit: boolean;
  busy: boolean;
  onResume: (draftId: string) => void;
};

export function SavedCastDraftsArchive({
  drafts,
  stage,
  canEdit,
  busy,
  onResume,
}: SavedCastDraftsArchiveProps) {
  return (
    <ul aria-label="مسودات القوالب المحفوظة" className="mt-4 space-y-3">
      {drafts.map((draft, i) => (
        <li key={draft.id} data-testid={`saved-cast-draft-${i}`} className="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
          <details open={i === 0}>
            <summary className="cursor-pointer font-semibold text-sm text-navy-900">
              {describeMiniCastDraftTitle(draft, "ar")} ·{" "}
              <time dateTime={draft.createdAt}>{draft.createdAt.slice(0, 10)}</time> · v{drafts.length - i}
            </summary>
            <UnifiedDraftMetricsTable draft={draft} />
            {canEdit && stage === draft.input.stage && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onResume(draft.id)}
                className="mt-3 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                متابعة من هذه المسودة
              </button>
            )}
          </details>
        </li>
      ))}
    </ul>
  );
}
