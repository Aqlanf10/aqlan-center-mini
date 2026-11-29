"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MedicalHistoryPanel } from "./MedicalHistoryPanel";
import type { VitalsInput } from "@/lib/medical-history";

const measurements = [
  ["bpSystolic", "الضغط الانقباضي (mmHg)"], ["bpDiastolic", "الضغط الانبساطي (mmHg)"], ["pulse", "النبض (نبضة/دقيقة)"],
  ["temperature", "الحرارة (°C)"], ["spo2", "تشبع الأكسجين (%)"], ["glucose", "سكر الدم (mg/dL)"], ["weightKg", "الوزن (kg)"],
] as const;
type Reading = VitalsInput & { id: number; recordedAt: string; recordedBy: string };

export function StaffMedicalRecord({ patientId, section }: { patientId: number; section: "history" | "vitals" }) {
  return section === "history" ? <MedicalHistoryPanel key={patientId} patientId={patientId} /> : <VitalsJournal key={patientId} patientId={patientId} />;
}

function VitalsJournal({ patientId }: { patientId: number }) {
  const [data, setData] = useState<{ vitals: Reading[]; canRecord: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const requestKey = useRef<string | null>(null);
  const url = `/api/patients/${patientId}/vitals`;
  const load = useCallback(async () => {
    try {
      const response = await fetch(url, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message);
      setData(body);
    } catch (error) { setData(null); setMessage(error instanceof Error ? error.message : "تعذّر تحميل سجل القياسات."); }
  }, [url]);
  useEffect(() => { void load(); }, [load]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true); setMessage("");
    try {
      requestKey.current ??= crypto.randomUUID();
      const input = Object.fromEntries(measurements.map(([key]) => [key, values.get(key) || null]));
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, requestKey: requestKey.current }) });
      const body = await response.json();
      if (!response.ok) {
        if (response.status < 500) requestKey.current = null;
        throw new Error(body.message);
      }
      requestKey.current = null;
      form.reset();
      await load();
      setMessage("حُفظت قراءة العلامات الحيوية.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذّر حفظ القراءة."); }
    finally { setBusy(false); }
  }
  return <section aria-label="سجل العلامات الحيوية" className="space-y-3">
    {message && <p role="status">{message}</p>}
    {data && (data.vitals.length ? <ul>{data.vitals.map(row => <li key={row.id} className="border-b py-2">
      <strong>{new Date(row.recordedAt).toLocaleDateString("ar-YE")} · {row.recordedBy}</strong>
      <p>{measurements.flatMap(([key, label]) => row[key] == null ? [] : [`${label} ${row[key]}`]).join("، ")}</p>
    </li>)}</ul> : <p>لا توجد قياسات مسجلة.</p>)}
    {data?.canRecord && <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
      {measurements.map(([key, label]) => <label key={key}>{label}<input className="block w-full rounded border p-2"
        name={key} type="number" step={key === "temperature" || key === "weightKg" ? "0.1" : "1"} /></label>)}
      <button disabled={busy} className="rounded bg-navy-800 p-2 font-bold text-white">تسجيل القراءة</button>
    </form>}
  </section>;
}
