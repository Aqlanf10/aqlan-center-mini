"use client";

import { useEffect, useRef, useState } from "react";
import { formatMoney } from "@/lib/money";
import { formatClinicTimestamp } from "@/lib/clinic-clock";
import type { ShiftDailyRollforward } from "@/lib/shift-daily-rollforward";

export function ShiftDailyRollforwardPanel({ shiftId, clinicTimeZone }: { shiftId: number; clinicTimeZone: string }) {
  const [report, setReport] = useState<ShiftDailyRollforward | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limits, setLimits] = useState<{ min: string; max: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function changeRange(set: (value: string) => void, value: string) {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    set(value);
    setReport(null);
    setError(null);
  }

  async function load(event: React.FormEvent) {
    event.preventDefault();
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setReport(null);
    setError(null);
    setBusy(true);
    try {
      const params = new URLSearchParams({ view: "daily-shift", shiftId: String(shiftId) });
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const response = await fetch(`/api/finance/reconciliation?${params}`, {
        cache: "no-store", signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? "تعذّر إعداد المطابقة اليومية.");
      if (!data || data.shiftId !== shiftId || data.clinicTimeZone !== clinicTimeZone || !Array.isArray(data.rows)) {
        throw new Error("وصل كشف لا يطابق الوردية الحالية.");
      }
      if (controller.signal.aborted || pending.current !== controller) return;
      setReport(data);
      setFrom(data.from);
      setTo(data.to);
      setLimits({ min: data.openedDay, max: data.today });
    } catch (err) {
      if (controller.signal.aborted || pending.current !== controller) return;
      setError(err instanceof Error ? err.message : "تعذّر إعداد المطابقة اليومية.");
    } finally {
      if (!controller.signal.aborted && pending.current === controller) setBusy(false);
    }
  }

  return (
    <section data-testid="shift-daily-rollforward" className="mb-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
      <h3 className="text-base font-bold text-navy-900">مطابقة حركة الوردية حسب اليوم والعملة</h3>
      <p className="mt-1 text-xs text-slate-600">
        الوردية #{shiftId} — كشف للقراءة فقط. الأرصدة النظرية تُحسب من قيد الافتتاح والحركات السابقة؛ ليست جردًا فعليًا.
        التحويلات خارج الدرج وصافي الصرف يتضمن عكس السندات. لا يتطلب هذا الكشف إقفال الوردية.
      </p>
      <form onSubmit={load} className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-slate-700">
          من تاريخ
          <input type="date" value={from} min={limits?.min} max={limits?.max}
            onChange={(event) => changeRange(setFrom, event.target.value)}
            className="mt-1 block rounded-lg border border-slate-200 px-2 py-2" />
        </label>
        <label className="text-xs font-semibold text-slate-700">
          إلى تاريخ
          <input type="date" value={to} min={limits?.min} max={limits?.max}
            onChange={(event) => changeRange(setTo, event.target.value)}
            className="mt-1 block rounded-lg border border-slate-200 px-2 py-2" />
        </label>
        <button type="submit" disabled={busy}
          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-navy-900 disabled:opacity-50">
          {busy ? "جارٍ إعداد الكشف…" : "عرض كشف المطابقة اليومي"}
        </button>
      </form>
      <p className="mt-2 text-xs text-slate-500">افتراضيًا آخر 120 يومًا أو مدة الوردية إن كانت أقصر. يمكن اختيار فترة حتى 366 يومًا.</p>
      {error && <p role="alert" className="mt-3 text-xs text-rose-700">{error}</p>}
      {report && (
        <>
          <p className="mt-3 text-xs text-slate-600">لقطة عند <time dateTime={report.observedAt}>{formatClinicTimestamp(report.observedAt, clinicTimeZone)}</time>
            {" · "}من <bdi>{report.from}</bdi> إلى <bdi>{report.to}</bdi></p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full whitespace-nowrap text-right text-xs" data-testid="shift-daily-rollforward-table">
              <thead><tr className="border-b text-slate-600">
                <th scope="col" className="p-2">اليوم</th><th scope="col" className="p-2">العملة</th>
                <th scope="col" className="p-2">بداية الدرج (نظري)</th><th scope="col" className="p-2">قبض نقدي</th>
                <th scope="col" className="p-2">رد نقدي</th><th scope="col" className="p-2">صافي الصرف</th>
                <th scope="col" className="p-2">تحويل داخل</th><th scope="col" className="p-2">رد تحويل</th>
                <th scope="col" className="p-2">نهاية الدرج (نظري)</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {report.rows.map((row) => (
                  <tr key={`${row.date}:${row.currency}`}>
                    <th scope="row" className="p-2"><bdi>{row.date}</bdi></th><td className="p-2"><bdi>{row.currency}</bdi></td>
                    {[row.expectedStart, row.cashIn, row.cashRefunds, row.spent, row.nonCashIn, row.nonCashRefunds, row.expectedEnd].map((amount, index) =>
                      <td key={index} className="p-2"><bdi>{formatMoney(amount, row.currency)}</bdi></td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
