"use client";

import { useSession } from "@/components/SessionProvider";
import { canPrintSavedPrescription } from "@/lib/staff-prescription-print";
import { useRef, useState, type FormEvent } from "react";
import { PatientTagsPanel } from "@/components/PatientTagsPanel";
import { StaffMedicalRecord } from "@/components/StaffMedicalRecord";
import { WaitingStaffActions } from "@/components/WaitingStaffActions";
import type { ClinicSection } from "@/lib/staff-access-clinic";
import { CONDITION_LABEL, type ToothRecord } from "@/lib/dental";
import { LAB_STATUS_LABEL } from "@/lib/lab";
import { CASE_STATUS_LABEL } from "@/lib/ortho";
import { WAITING_STATUS_LABEL } from "@/lib/waiting-list";
import type { PrescriptionRecord } from "@/lib/db";

type WorkOption = { section: ClinicSection; label: string };
type Row = { id: number; title?: string; date?: string; status?: string; href?: string };
type Patient = { id: number; fullName: string; phone: string | null; patientNumber: string };
type Output = { patient?: Patient; patientId?: number; rows?: Row[] };
const statusLabels: Record<string, string> = {
  ...LAB_STATUS_LABEL, ...CASE_STATUS_LABEL, ...WAITING_STATUS_LABEL,
  booked: "محجوز", arrived: "وصل", done: "مكتمل", cancelled: "ملغى", no_show: "لم يحضر",
  waiting: "بانتظار الخدمة", in_chair: "على الكرسي", active: "نشط", void: "مبطل",
};
const inputClass = "block w-full rounded-lg border border-slate-300 p-2";
const buttonClass = "rounded-lg bg-navy-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50";

async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.message ?? "تعذّر إتمام العملية.");
  return data;
}

export function PatientWork({ options }: { options: WorkOption[] }) {
  const [section, setSection] = useState(options[0].section);
  return <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
    <label className="block font-bold">العملية
      <select className={inputClass} value={section} onChange={e => setSection(e.target.value as ClinicSection)}>
        {options.map(option => <option key={option.section} value={option.section}>{option.label}</option>)}
      </select>
    </label>
    <WorkForm key={section} section={section} />
  </div>;
}

function WorkForm({ section }: { section: ClinicSection }) {
  const canPrint = canPrintSavedPrescription(useSession());
  const formRef = useRef<HTMLFormElement>(null);
  const [number, setNumber] = useState("");
  const [output, setOutput] = useState<Output | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setOutput(null);
    setMessage("");
    try {
      const result = await read<Output>("/api/staff-clinic/patient?" + new URLSearchParams({ view: section, number: number.trim() }));
      const endpoint = `/api/patients/${result.patientId}`;
      if (section === "upload") {
        await read(endpoint + "/documents", { method: "POST", body: new FormData(form) });
        setMessage("تم رفع المستند.");
        form.reset();
        setNumber("");
      } else if (section === "arrive") {
        const appointmentId = Number(new FormData(form).get("appointmentId"));
        await read("/api/staff-clinic/patient", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appointmentId, patientId: result.patientId }) });
        setMessage("تم تسجيل وصول الموعد.");
      } else if (section === "documents") {
        const data = await read<{ documents: { id: number; title: string; takenOn: string | null }[] }>(endpoint + "/documents");
        setOutput({ rows: data.documents.map(d => ({ id: d.id, title: d.title, date: d.takenOn ?? "", href: `/api/documents/${d.id}` })) });
      } else if (section === "chart") {
        const data = await read<{ records: ToothRecord[] }>(endpoint + "/chart");
        setOutput({ rows: data.records.map(r => ({ id: r.id, title: `السن ${r.toothCode} — ${CONDITION_LABEL[r.condition]}`, date: r.recordedAt.slice(0, 10) })) });
      } else if (section === "prescriptions") {
        const data = await read<{ prescriptions: PrescriptionRecord[] }>(endpoint + "/prescriptions");
        setOutput({ patientId: result.patientId, rows: data.prescriptions.map(rx => ({ id: rx.id, title: rx.items.map(i => [i.name, i.dose].filter(Boolean).join(" ")).join("، "),
          date: rx.createdAt.slice(0, 10), status: rx.status })) });
      } else setOutput(result);
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذّر إتمام العملية."); }
    finally { setBusy(false); }
  }
  return <>
    <form ref={formRef} onSubmit={submit} className="space-y-3">
      <label className="block">رقم ملف المريض
        <input className={inputClass} required maxLength={64} value={number} disabled={busy}
          onChange={e => { setOutput(null); setMessage(""); setNumber(e.target.value); }} autoComplete="off" />
      </label>
      {section === "arrive" && <label className="block">رقم الموعد
        <input className={inputClass} type="number" required min={1} max={2147483647} name="appointmentId" />
      </label>}
      {section === "upload" && <>
        <label className="block">نوع المستند<select className={inputClass} name="kind">
          <option value="xray">أشعة</option><option value="report">تقرير خارجي</option><option value="other">مستند خارجي</option>
        </select></label>
        <label className="block">العنوان<input className={inputClass} name="title" maxLength={120} /></label>
        <label className="block">الملف<input className={inputClass} type="file" name="file" required accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
      </>}
      <button type="submit" disabled={busy} className={buttonClass}>{busy ? "جارٍ التنفيذ…" : section === "upload" ? "رفع المستند" : section === "arrive" ? "تسجيل الوصول" : "عرض"}</button>
    </form>
    {message && <p role="status">{message}</p>}
    {section === "tags" && output?.patientId && <PatientTagsPanel patientId={output.patientId} />}
    {(section === "history" || section === "vitals") && output?.patientId && <StaffMedicalRecord patientId={output.patientId} section={section} />}
    {section === "waiting" && output?.patientId && output.rows && <WaitingStaffActions patientId={output.patientId}
      entries={output.rows.flatMap(row => row.status ? [{ id: row.id, status: row.status }] : [])}
      onChange={() => formRef.current?.requestSubmit()} />}
    {output?.patient && <dl className="space-y-1 border-t pt-3">
      <dt>اسم المريض</dt><dd className="font-bold">{output.patient.fullName}</dd>
      <dt>رقم الملف</dt><dd>{output.patient.patientNumber}</dd><dt>الهاتف</dt><dd>{output.patient.phone || "غير مسجل"}</dd>
    </dl>}
    {output?.rows && (output.rows.length ? <ul className="divide-y border-t">
      {output.rows.map(row => <li className="flex flex-wrap items-center gap-3 py-3" key={row.id}>
        <span>#{row.id}</span>{row.href ? <a className="font-bold underline" href={row.href} target="_blank" rel="noreferrer">{row.title || "فتح المستند"}</a> : <strong>{row.title}</strong>}
        {section === "prescriptions" && canPrint && output.patientId && <a href={`/print/prescription/${output.patientId}?rx=${row.id}`}
          target="_blank" rel="noopener noreferrer" className="font-bold underline">طباعة الوصفة المحفوظة</a>}
        <span dir="ltr">{row.date}</span>{row.status && <span>{statusLabels[row.status] ?? row.status}</span>}
      </li>)}
    </ul> : <p role="status">لا توجد سجلات لهذا المريض.</p>)}
  </>;
}
