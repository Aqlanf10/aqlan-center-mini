"use client";

import { useEffect, useState } from "react";
import { resolveClinicZone } from "@/lib/clinicZone";
import { receptionHistoryLabels, type ReceptionHistoryEntry } from "@/lib/staff-reception-access-history";

export function ReceptionPermissionHistory({ employee }: { employee: number }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ReceptionHistoryEntry[] | null>(null);
  const [zone, setZone] = useState(() => resolveClinicZone());
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/staff-access/${employee}?view=audit`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || data?.staffId !== employee || !Array.isArray(data.audit))
          throw new Error(data?.message || "تعذّر تحميل سجل الأذونات.");
        setEntries(data.audit);
        setZone(resolveClinicZone(data.timeZone));
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "تعذّر تحميل سجل الأذونات.");
      }
    }
    void load();
    return () => controller.abort();
  }, [employee, open]);

  return <section className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
    <button type="button" aria-expanded={open} className="min-h-11 text-sm font-bold text-navy-800 underline underline-offset-4"
      onClick={() => { setError(""); setEntries(null); setOpen(!open); }}>
      {open ? "إخفاء سجل تغييرات الأذونات" : "عرض سجل تغييرات الأذونات"}
    </button>
    {open && <div className="mt-2 space-y-2 text-sm">
      <p className="text-slate-600">آخر ٢٠ تغييرًا في تحصيل المدفوعات وطباعة سندات الموظف.</p>
      {error ? <p role="alert">{error}</p> : entries === null ? <p role="status">جارٍ تحميل السجل…</p>
        : entries.length === 0 ? <p>لا توجد تغييرات مسجّلة لهذا الموظف.</p>
        : <ul aria-label="سجل تغييرات الأذونات" className="divide-y divide-slate-200">
          {entries.map(entry => <li key={entry.id} className="space-y-1 py-2">
            <p className="font-bold"><bdi>{entry.actor}</bdi> · <time dateTime={entry.createdAt}>
              {new Date(entry.createdAt).toLocaleString("ar-YE", { timeZone: zone })}</time></p>
            <ul>{(Object.keys(receptionHistoryLabels) as (keyof typeof receptionHistoryLabels)[]).filter(key => Object.hasOwn(entry.changes, key)).map(key =>
              <li key={key}>{entry.changes[key] === null ? "استعادة قالب الدور" : entry.changes[key] ? "منح" : "سحب"} · {receptionHistoryLabels[key]}</li>)}</ul>
          </li>)}
        </ul>}
    </div>}
  </section>;
}
