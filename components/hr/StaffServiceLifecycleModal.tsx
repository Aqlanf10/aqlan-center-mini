"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { clinicDateString } from "@/lib/schedule";
import type { StaffLifecyclePreview } from "@/lib/staff-lifecycle-policy";

export function StaffServiceLifecycleModal({
  staffId,
  fullName,
  onClose,
  onSaved,
}: {
  staffId: number;
  fullName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [state, setState] = useState<StaffLifecyclePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [timingMode, setTimingMode] = useState<"immediate" | "scheduled_date">("immediate");
  const [effectiveDate, setEffectiveDate] = useState(() => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewNote, setPreviewNote] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/hr/staff/${staffId}/lifecycle`, {
          cache: "no-store",
          signal: abort.signal,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.message ?? "تعذّر قراءة حالة الخدمة.");
        if (!abort.signal.aborted) {
          setState(data as StaffLifecyclePreview);
        }
      } catch (err) {
        if (!abort.signal.aborted) {
          setError(err instanceof Error ? err.message : "تعذّر قراءة حالة الخدمة.");
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    })();
    return () => abort.abort();
  }, [staffId]);

  const submitPreview = async () => {
    setBusy(true);
    setError(null);
    setPreviewNote(null);
    try {
      const payload =
        timingMode === "immediate"
          ? { action: "preview", immediate: true, reason: reason.trim() }
          : { action: "preview", effectiveDate, reason: reason.trim() };
      const res = await fetch(`/api/hr/staff/${staffId}/lifecycle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? "تعذّرت معاينة قرار الخدمة.");
      setPreviewNote(
        data?.plan?.status === "scheduled"
          ? `معاينة فقط: إنهاء خدمة مجدول بتاريخ ${data.plan.effectiveDate} (لا يقطع الوصول مبكرًا).`
          : `معاينة فقط: إنهاء خدمة فوري بتاريخ ${data?.plan?.effectiveDate ?? effectiveDate} مع حفظ الجهة المالية والمستحقات.`,
      );
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت معاينة قرار الخدمة.");
    } finally {
      setBusy(false);
    }
  };

  const termination = state?.termination ?? null;

  return (
    <Modal onClose={onClose} label={`إدارة خدمة ${fullName}`} alignTop>
      <div
        data-testid="staff-service-lifecycle-modal"
        className="mx-auto w-full max-w-lg min-w-0 overflow-x-hidden rounded-2xl bg-white p-4 shadow-raised sm:p-5"
        dir="rtl"
      >
        <h2 className="text-base font-bold text-navy-900 [overflow-wrap:anywhere] sm:text-lg">
          دورة حياة الخدمة: {fullName} (<bdi>#{staffId}</bdi>)
        </h2>
        <p className="mt-1 text-xs leading-6 text-navy-600 [overflow-wrap:anywhere]">
          إنهاء الخدمة إجراء موارد بشرية مستقل عن تعليق الدخول الأمني: يحفظ جميع المستحقات والعمولات السابقة والجهة المالية، والتاريخ المستقبلي لا يقطع الوصول مبكرًا.
        </p>

        {loading ? (
          <p className="py-6 text-center text-sm text-navy-500">جارٍ قراءة حالة الخدمة…</p>
        ) : (
          <div className="mt-4 space-y-3 text-sm">
            {state?.isProtectedOwner && (
              <div
                data-testid="protected-owner-banner"
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-800 [overflow-wrap:anywhere]"
              >
                حساب المالك الموثّق محمي ولا يجوز إنهاء خدمته أو تعليق دخوله عبر هذا المسار.
              </div>
            )}

            {state && !state.mutationEnabled && !state.isProtectedOwner && state.mutationBlockedMessage && (
              <div
                data-testid="lifecycle-readonly-banner"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900 [overflow-wrap:anywhere]"
              >
                {state.mutationBlockedMessage}
              </div>
            )}

            {termination ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs leading-6 text-amber-950 [overflow-wrap:anywhere]">
                <p className="font-bold">
                  {termination.isEffectiveNow
                    ? "حالة الخدمة: منتهية وسارية الآن"
                    : "حالة الخدمة: إنهاء خدمة مجدول بتاريخ مستقبلي (الوصول مستمر حتى حلول السريان)"}
                </p>
                <p>
                  تاريخ السريان بتوقيت المركز: <strong dir="ltr">{termination.effectiveDate}</strong>
                </p>
                <p>السبب المسجّل: {termination.reason}</p>
                <p className="mt-1 text-[11px] text-amber-800">
                  إعادة التفعيل قرار مخوّل ومدقّق ولا تعيد منح صلاحيات قديمة تلقائيًا ولا ترفع تعليقًا أمنيًا مستقلًا.
                </p>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-navy-100 p-3.5">
                <div className="flex flex-wrap gap-3 text-xs font-semibold text-navy-900">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="terminationTiming"
                      checked={timingMode === "immediate"}
                      onChange={() => setTimingMode("immediate")}
                    />
                    إنهاء خدمة فوري الآن
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="terminationTiming"
                      checked={timingMode === "scheduled_date"}
                      onChange={() => setTimingMode("scheduled_date")}
                    />
                    بتاريخ سريان محدد (توقيت المركز)
                  </label>
                </div>
                {timingMode === "scheduled_date" && (
                  <label className="grid min-w-0 gap-1 text-xs font-semibold text-navy-800">
                    تاريخ سريان إنهاء الخدمة
                    <input
                      type="date"
                      value={effectiveDate}
                      onChange={(e) => setEffectiveDate(e.target.value)}
                      className="min-w-0 w-full max-w-full rounded-xl border border-navy-200 px-3 py-2 text-sm font-normal ltr-nums"
                    />
                  </label>
                )}
              </div>
            )}

            <label className="grid min-w-0 gap-1 text-xs font-semibold text-navy-800">
              السبب الإلزامي (يُسجّل في سجل التدقيق) *
              <input
                aria-label="سبب قرار الخدمة"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                placeholder="اذكر سبب قرار الخدمة للمعاينة..."
                className="min-w-0 w-full max-w-full rounded-xl border border-navy-200 px-3 py-2 text-sm font-normal"
              />
            </label>

            {previewNote && (
              <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-bold text-emerald-800 [overflow-wrap:anywhere]">
                {previewNote}
              </p>
            )}

            {error && (
              <p role="alert" className="rounded-xl bg-danger-50 p-3 text-xs font-bold text-danger-700 [overflow-wrap:anywhere]">
                {error}
              </p>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-navy-100 px-4 py-2 text-xs font-semibold text-navy-800"
              >
                إغلاق
              </button>
              <button
                type="button"
                data-testid="preview-staff-lifecycle"
                disabled={busy || state?.isProtectedOwner || reason.trim().length < 3}
                onClick={() => void submitPreview()}
                className="rounded-xl bg-navy-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busy ? "جارٍ المعاينة…" : "معاينة أثر القرار"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
