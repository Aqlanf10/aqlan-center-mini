"use client";

import { Redo2, Save, Sparkles, Undo2 } from "lucide-react";
import { CEPH_LANDMARKS_CATALOG, type Point2D } from "@/lib/orthocore/orthoMath";
import type { CephCompiledResult, MiniCephDocument } from "./types";

type CephActionBarProps = {
  doc: MiniCephDocument;
  canDraw: boolean;
  canAct: boolean;
  saving: boolean;
  dirty: boolean;
  loaded: "loading" | "ok" | "bad";
  tool: string;
  landmarks: Record<string, Point2D>;
  suggestedKeys: ReadonlySet<string>;
  pastLength: number;
  futureLength: number;
  computed: CephCompiledResult;
  notice: string;
  error: string;
  onConfirmSuggested: (key: string) => void;
  onDiscardSuggested: () => void;
  onSuggestGeometric: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onRemovePoint: () => void;
  onSave: () => void;
};

export function CephActionBar({
  doc,
  canDraw,
  canAct,
  saving,
  dirty,
  loaded,
  tool,
  landmarks,
  suggestedKeys,
  pastLength,
  futureLength,
  computed,
  notice,
  error,
  onConfirmSuggested,
  onDiscardSuggested,
  onSuggestGeometric,
  onUndo,
  onRedo,
  onRemovePoint,
  onSave,
}: CephActionBarProps) {
  const placedCount = Object.keys(landmarks).length;

  return (
    <>
      {/* Geometric Suggestion & Calibration Notices */}
      {suggestedKeys.size > 0 && (
        <div
          role="status"
          data-testid="mini-ceph-unreviewed-guard"
          className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 space-y-2"
        >
          <p>
            <strong>حاجز أمان سريري:</strong> توجد {suggestedKeys.size} نقطة مقترحة هندسيًا غير مراجَعة (باللون الأصفر) — هذه مواضع هندسية أولية وليست تحليلًا آليًا للصورة. <strong>تُستبعد تلقائيًا من جميع الحسابات ويُمنع الحفظ</strong> حتى تحرّك/تؤكد كل نقطة أو تحذف النقاط غير المراجَعة.
          </p>
          {canDraw && (
            <div className="flex flex-wrap items-center gap-2">
              {suggestedKeys.has(tool) && (
                <button
                  type="button"
                  data-testid="mini-ceph-confirm-suggested-point"
                  onClick={() => onConfirmSuggested(tool)}
                  className="rounded-lg bg-emerald-700 px-2.5 py-1 font-semibold text-white hover:bg-emerald-800"
                >
                  تأكيد مراجعة النقطة المحددة ({tool})
                </button>
              )}
              <button
                type="button"
                data-testid="mini-ceph-discard-suggested-btn"
                onClick={onDiscardSuggested}
                className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 font-semibold text-rose-800 hover:bg-rose-50"
              >
                حذف جميع النقاط غير المراجَعة ({suggestedKeys.size})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Action Strip: Geometric Suggestion, Undo, Redo, Delete, Save */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canDraw && (
            <>
              <button
                type="button"
                data-testid="mini-ceph-suggest-btn"
                disabled={!canAct}
                onClick={onSuggestGeometric}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-700" />
                <span>اقتراح مواضع هندسية أولية</span>
              </button>
              <button
                type="button"
                aria-label="تراجع عن تعديل المعلم"
                disabled={!canAct || pastLength === 0}
                onClick={onUndo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
                title="تراجع (Ctrl+Z)"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>تراجع عن تعديل المعلم</span>
              </button>
              <button
                type="button"
                disabled={!canAct || futureLength === 0}
                onClick={onRedo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
                title="إعادة (Ctrl+Y)"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span>إعادة</span>
              </button>
              <button
                type="button"
                aria-label="إزالة المعلم المحدد"
                disabled={!canAct || tool === "cal1" || tool === "cal2" || !landmarks[tool]}
                onClick={onRemovePoint}
                className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-40"
              >
                إزالة المعلم المحدد ({tool})
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-slate-100 px-2 py-1 font-mono text-slate-700">
            {placedCount}/{CEPH_LANDMARKS_CATALOG.length} معلم
          </span>
          {canDraw && (
            <button
              type="button"
              disabled={!canAct || !dirty || !computed.ok || suggestedKeys.size > 0}
              onClick={onSave}
              title={suggestedKeys.size > 0 ? "راجع أو احذف النقاط المقترحة هندسيًا قبل الحفظ" : undefined}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 px-3.5 py-1.5 font-semibold text-white disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "جارٍ الحفظ…" : "حفظ مسودة السيفالو"}</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900">
          {error}
        </p>
      )}
      {loaded === "bad" && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900">
          تعذّر التحقق من أبعاد الصورة المسجلة ({doc.width}×{doc.height}). الحفظ والرسم متوقفان لحماية الدقة.
        </p>
      )}
    </>
  );
}
