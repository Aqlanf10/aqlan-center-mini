"use client";

import { useCallback, useEffect, useState } from "react";
import { CURRENCY_LABEL, formatMoney } from "@/lib/money";
import type { TrialBalanceVerificationOutcome } from "@/lib/trial-balance-monitor";

interface TrialBalanceMonitorCardProps {
  canRunManualCheck: boolean;
  initialData?: TrialBalanceVerificationOutcome | null;
}

export function TrialBalanceMonitorCard({
  canRunManualCheck,
  initialData = null,
}: TrialBalanceMonitorCardProps) {
  const [data, setData] = useState<TrialBalanceVerificationOutcome | null>(initialData);
  const [loading, setLoading] = useState(initialData === null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/accounting/trial-balance-check", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(payload?.message ?? "تعذّرت قراءة حالة توازن الميزانية.");
        return;
      }
      setData(payload as TrialBalanceVerificationOutcome);
    } catch {
      setError("تعذّر الاتصال بالخادم لقراءة حالة توازن الميزانية.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialData !== null) return;
    void load();
  }, [initialData, load]);

  async function runManualCheck() {
    if (!canRunManualCheck || running) return;
    setRunning(true);
    setError(null);
    try {
      const response = await fetch("/api/accounting/trial-balance-check", { method: "POST" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(payload?.message ?? "تعذّر إتمام فحص التوازن الفوري.");
        return;
      }
      setData(payload as TrialBalanceVerificationOutcome);
    } catch {
      setError("تعذّر الاتصال بالخادم أثناء تنفيذ فحص التوازن.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section
      dir="rtl"
      data-testid="trial-balance-monitor-card"
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold text-slate-500">رقابة محاسبية · كل عملة مستقلة</p>
          <h2 className="text-base font-black text-navy-900">مراقبة توازن الميزان والقيود</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading || running}
            onClick={() => void load()}
            className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {loading ? "جارٍ التحديث…" : "تحديث القراءة"}
          </button>
          {canRunManualCheck ? (
            <button
              type="button"
              data-testid="trial-balance-run-check-btn"
              disabled={loading || running}
              onClick={() => void runManualCheck()}
              className="btn-primary min-h-10 rounded-xl px-3.5 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              {running ? "جارٍ الفحص…" : "فحص فوري وتسجيل"}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
          {error}
        </p>
      ) : null}

      {loading && !data ? (
        <p role="status" className="text-xs text-slate-500">جارٍ فحص توازن القيود المحاسبية…</p>
      ) : null}

      {data ? (
        <div className="space-y-4">
          <div
            role="status"
            data-testid="trial-balance-status-banner"
            className={`rounded-xl border px-4 py-3 text-xs font-bold ${
              data.balanced
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-red-200 bg-red-50 text-red-900"
            }`}
          >
            {data.summary}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {data.currencies.map((row) => (
              <article
                key={row.currency}
                data-testid={`trial-balance-currency-${row.currency}`}
                className={`rounded-xl border p-3 text-xs ${
                  row.balanced
                    ? "border-slate-200 bg-slate-50"
                    : "border-red-300 bg-red-50/70"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    {CURRENCY_LABEL[row.currency]} (<bdi>{row.currency}</bdi>)
                  </span>
                  <span className={row.balanced ? "font-extrabold text-emerald-700" : "font-extrabold text-red-700"}>
                    {row.balanced ? "متوازن" : "غير متوازن"}
                  </span>
                </div>
                <p className="mt-2 tabular-nums text-slate-600">
                  مدين: <bdi>{formatMoney(row.debitMinor, row.currency)}</bdi>
                </p>
                <p className="mt-0.5 tabular-nums text-slate-600">
                  دائن: <bdi>{formatMoney(row.creditMinor, row.currency)}</bdi>
                </p>
                {!row.balanced ? (
                  <p className="mt-1 font-bold tabular-nums text-red-800">
                    الفرق: <bdi>{formatMoney(row.differenceMinor, row.currency)}</bdi>
                  </p>
                ) : null}
              </article>
            ))}
          </div>

          {data.anomalies.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-red-200" data-testid="trial-balance-anomalies">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-red-200 bg-red-50 text-[11px] font-bold text-red-900">
                  <tr>
                    <th className="px-3 py-2">المرجع</th>
                    <th className="px-3 py-2">المصدر</th>
                    <th className="px-3 py-2">التاريخ</th>
                    <th className="px-3 py-2">التفصيل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-red-100 bg-white">
                  {data.anomalies.map((item, idx) => (
                    <tr key={`${item.kind}-${item.reference}-${item.currency ?? "all"}-${idx}`}>
                      <td className="px-3 py-2 font-mono font-bold text-red-900" dir="ltr">
                        {item.reference}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{item.source}</td>
                      <td className="px-3 py-2 tabular-nums text-slate-600">{item.date ?? "—"}</td>
                      <td className="px-3 py-2 text-slate-800">{item.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <p className="text-[11px] text-slate-500 tabular-nums">
            يوم العيادة: <bdi>{data.clinicDay}</bdi> · عدد القيود: <bdi>{data.entryCount}</bdi>
            {data.dailyCheckRecorded ? " · سُجّل الفحص اليومي" : " · قراءة فقط دون تسجيل"}
          </p>
        </div>
      ) : null}
    </section>
  );
}
