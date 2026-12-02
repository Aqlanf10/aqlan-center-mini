"use client";

import { useState } from "react";
import { useSession } from "./SessionProvider";
import { staffActionVisible } from "@/lib/staff-access-types";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import { PERIOD_LABEL, type PreferredPeriod } from "@/lib/waiting-list";

type Entry = { id: number; status: string };
type Props = { patientId: number; entries: Entry[]; onChange: () => void };
const control = "rounded-lg border border-slate-300 p-2";
const button = "rounded-lg border border-navy-700 px-3 py-2 font-bold text-navy-800 disabled:opacity-50";

export function WaitingStaffActions(props: Props) {
  return <WaitingCommands key={props.patientId} {...props} />;
}

function WaitingCommands({ patientId, entries, onChange }: Props) {
  const session = useSession(), legacy = clinicOperationsRole(session?.role);
  const create = staffActionVisible(session, "waiting.entries.create", legacy);
  const edit = staffActionVisible(session, "waiting.entries.edit-preferences", legacy);
  const close = staffActionVisible(session, "waiting.entries.close", legacy);
  const open = entries.filter(entry => entry.status === "waiting" || entry.status === "offered");
  const [selected, setSelected] = useState("");
  const [period, setPeriod] = useState<PreferredPeriod>("any");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const id = open.find(entry => String(entry.id) === selected)?.id;
  async function write(command: "new" | "preferences" | "cancelled") {
    if (busy || (command !== "new" && !id)) return;
    setBusy(true); setMessage("");
    try {
      const body = command === "new" ? { patientId, preferredPeriod: period }
        : command === "preferences" ? { action: command, preferredPeriod: period } : { action: command, reason };
      const response = await fetch(command === "new" ? "/api/waiting-list" : `/api/waiting-list/${id}`, {
        method: command === "new" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error((await response.json()).message);
      setReason(""); setMessage("حُفظ طلب الانتظار."); onChange();
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذّر حفظ طلب الانتظار."); }
    finally { setBusy(false); }
  }
  if (!create && !edit && !close) return null;
  return <section aria-label="إدارة طلبات الانتظار" className="space-y-3 rounded-xl border p-4">
    {(create || edit) && <label className="block">الفترة المطلوبة <select className={control} value={period}
      onChange={event => setPeriod(event.target.value as PreferredPeriod)}>
      {Object.entries(PERIOD_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>}
    {create && <button type="button" className={button} disabled={busy} onClick={() => void write("new")}>إضافة طلب انتظار للمريض</button>}
    {(edit || close) && open.length > 0 && <>
      <label className="block">الطلب المفتوح <select className={control} value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">اختر رقم الطلب</option>{open.map(entry => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
      </select></label>
      {edit && <button type="button" className={button} disabled={busy || !id} onClick={() => void write("preferences")}>حفظ الفترة المطلوبة</button>}
      {close && <div className="flex flex-wrap gap-2"><label>سبب إغلاق الطلب <input className={control} value={reason}
        maxLength={300} onChange={event => setReason(event.target.value)} /></label>
        <button type="button" className={button} disabled={busy || !id || !reason.trim()} onClick={() => void write("cancelled")}>إلغاء طلب الانتظار</button></div>}
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
