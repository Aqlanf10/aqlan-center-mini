"use client";

import { useEffect, useRef, useState } from "react";
import { flagClass } from "@/lib/patient-identity";

interface TagView { id: number; flags: string[]; options: string[]; editable: boolean }
const list = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string");
function valid(value: unknown, id: number): value is TagView {
  if (!value || typeof value !== "object") return false;
  const view = value as Partial<TagView>;
  return view.id === id && list(view.flags) && list(view.options) && typeof view.editable === "boolean";
}

export function PatientTagsPanel({ patientId, onChange }: { patientId: number; onChange?: (flags: string[]) => void }) {
  return <TagEditor key={patientId} id={patientId} onChange={onChange} />;
}

function TagEditor({ id, onChange }: { id: number; onChange?: (flags: string[]) => void }) {
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<TagView | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const url = `/api/patients/${id}/tags`;
  useEffect(() => {
    const request = new AbortController();
    setView(null);
    setMessage("");
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: request.signal });
        const body = await response.json();
        if (!response.ok || !valid(body, id)) throw new Error();
        if (!request.signal.aborted) setView(body);
      } catch {
        if (!request.signal.aborted) setMessage("تعذّر تحميل أعلام المريض.");
      }
    })();
    return () => { request.abort(); pending.current?.abort(); };
  }, [id, url, version]);

  async function toggle(flag: string) {
    if (!view?.editable || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setMessage("");
    const next = view.flags.includes(flag) ? view.flags.filter(value => value !== flag) : [...view.flags, flag];
    try {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flags: next, expectedFlags: view.flags }), signal: request.signal });
      const body = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error(body?.message ?? "تعذّر حفظ الأعلام.");
      if (!valid(body, id)) throw new Error("تعذّر التحقق من الأعلام المحفوظة.");
      setView(body);
      onChange?.(body.flags);
    } catch (error) {
      if (!request.signal.aborted) {
        setView(null);
        setMessage(error instanceof Error ? error.message : "تعذّر حفظ الأعلام.");
      }
    } finally {
      if (!request.signal.aborted) { pending.current = null; setBusy(false); }
    }
  }

  return <section aria-label="أعلام المريض" className="rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="mb-2 text-sm font-black text-navy-900">أعلام المريض</h2>
    {message ? <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-amber-900">{message}</p>
      <button type="button" className="min-h-11 text-sm font-bold text-navy-800 underline" onClick={() => setVersion(v => v + 1)}>إعادة تحميل الأعلام</button>
    </div> : !view ? <p role="status" className="text-sm">جارٍ تحميل الأعلام…</p> : <div className="flex flex-wrap gap-2">
      {(view.editable ? [...new Set([...view.options, ...view.flags])] : view.flags).map(flag => {
        const active = view.flags.includes(flag);
        return <button key={flag} type="button" aria-pressed={active} disabled={busy || !view.editable} onClick={() => toggle(flag)}
          className={`min-h-10 rounded-lg border px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-navy-900 disabled:cursor-default ${active ? flagClass(flag, view.options) : "border-dashed border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
          {active ? "✓ " : "+ "}{flag}
        </button>;
      })}
      {!view.flags.length && (!view.editable || !view.options.length) && <p className="text-sm text-slate-600">لا توجد أعلام.</p>}
    </div>}
  </section>;
}
