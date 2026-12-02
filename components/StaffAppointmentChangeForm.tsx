"use client";

import { useRef, useState, type FormEvent } from "react";
import { useNearbyBooking } from "./useNearbyBooking";

const inputClass = "mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3";

export function StaffAppointmentChangeForm({ reschedule, cancel }: { reschedule: boolean; cancel: boolean }) {
  const [action, setAction] = useState(reschedule ? "reschedule" : "cancel");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { bookingFetch, nearbyBookingDialog } = useNearbyBooking(action);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const { id, ...fields } = Object.fromEntries(new FormData(form));
    const body = JSON.stringify({ ...fields, action });
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const url = "/api/appointments/" + encodeURIComponent(String(id)) + "?view=scheduling";
      const options = { method: "PATCH", headers: { "Content-Type": "application/json" }, body };
      const reply = action === "reschedule" ? await bookingFetch(url, options, () => form.isConnected) : await fetch(url, options);
      const result = await reply.json();
      if (!reply.ok || result.ok !== true) {
        setMessage(result.message || "لم يُعدّل الموعد. راجع بياناته الحالية.");
        return;
      }
      form.reset();
      setMessage(action === "reschedule" ? "نُقل الموعد." : "أُلغي الموعد.");
    } catch { setMessage("تعذّر تأكيد النتيجة. راجع الموعد قبل إعادة الإرسال."); }
    finally { lock.current = false; setBusy(false); }
  }
  return <section className="mt-5 rounded-2xl border bg-white p-5">
    <h2 className="mb-3 font-extrabold">تعديل موعد محجوز</h2>
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label>الإجراء<select className={inputClass} value={action} onChange={event => { setAction(event.target.value); setMessage(""); }}>
          {reschedule && <option value="reschedule">نقل وقت الموعد</option>}
          {cancel && <option value="cancel">إلغاء الموعد</option>}
        </select></label>
        <label>رقم ملف المريض<input name="patientNumber" className={inputClass} required maxLength={64}/></label>
        <label>رقم الموعد<input name="id" className={inputClass} required inputMode="numeric" pattern="[1-9][0-9]*" maxLength={10}/></label>
        <label>التاريخ الحالي<input name="fromDate" className={inputClass} type="date" required/></label>
        <label>الوقت الحالي<input name="fromTime" className={inputClass} type="time" required/></label>
        {action === "reschedule" && <>
          <label>التاريخ الجديد<input name="date" className={inputClass} type="date" required/></label>
          <label>الوقت الجديد<input name="time" className={inputClass} type="time" required/></label>
        </>}
        <label>سبب التعديل<input name="reason" className={inputClass} minLength={3} maxLength={300} required/></label>
        <button type="submit" className="min-h-11 rounded-lg bg-navy-900 px-4 font-bold text-white">
          {action === "reschedule" ? "تأكيد نقل الموعد" : "تأكيد إلغاء الموعد"}
        </button>
      </fieldset>
    </form>
    {message && <p role="status" className="mt-3">{message}</p>}
    {nearbyBookingDialog}
  </section>;
}
