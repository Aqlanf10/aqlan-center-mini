"use client";

import { useRef, useState, type FormEvent } from "react";
import { PatientLedger } from "@/components/PatientLedger";
import { formatMoney, isCurrency, type Currency } from "@/lib/money";

interface Settlement {
  id: number;
  invoiceNumber: string;
  patientName: string;
  currency: Currency;
  netMinor: number;
  status: string;
  locked: boolean;
}

export function StaffInvoiceMaintenance({action}: {action: "correct" | "mark-paid"}) {
  const correction = action === "correct";
  const [id, setId] = useState("");
  const [patient, setPatient] = useState<number | null>(null);
  const [review, setReview] = useState<Settlement | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  function clear() {
    setPatient(null); setReview(null); setNotice("");
  }
  async function open(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    busy.current = true;
    clear(); setPending(true);
    try {
      const path = correction ? "/correct" : "?view=manual-settlement";
      const response = await fetch(`/api/invoices/${id}${path}`, {cache:"no-store"});
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? "تعذّر قراءة الفاتورة.");
      if (correction && body.invoice?.id === Number(id) && Number.isInteger(body.invoice.patientId)) {
        setPatient(body.invoice.patientId);
      } else if (!correction && body.id === Number(id) && isCurrency(body.currency) && Number.isSafeInteger(body.netMinor)) {
        setReview(body);
      } else throw new Error("تعذّر التحقق من هوية الفاتورة.");
    } catch (err) { setNotice(err instanceof Error ? err.message : "تعذّر قراءة الفاتورة."); }
    finally { busy.current = false; setPending(false); }
  }
  async function markPaid() {
    if (busy.current || !review || review.status !== "open" || review.locked) return;
    busy.current = true;
    setPending(true); setNotice("");
    try {
      const response = await fetch(`/api/invoices/${review.id}`, {method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({status:"paid"})});
      const body = await response.json();
      if (!response.ok || body.id !== review.id || body.status !== "paid") throw new Error(body.message ?? "تعذّر تأكيد تغيير الحالة.");
      setNotice(`وُسمت الفاتورة ${review.invoiceNumber} مسددة يدويًا.`);
    } catch (err) { setNotice(err instanceof Error ? err.message : "تعذّر تأكيد تغيير الحالة."); }
    finally { setReview(null); busy.current = false; setPending(false); }
  }
  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="text-lg font-bold">{correction ? "تصحيح فاتورة وإصدار بديل" : "وسم فاتورة مسددة يدويًا"}</h2>
    {patient === null && <form onSubmit={open} className="flex flex-wrap gap-2">
      <label>معرّف الفاتورة <input className="min-h-11 rounded-lg border px-3" disabled={pending} required inputMode="numeric"
        pattern="[1-9][0-9]{0,9}" value={id} onChange={e=>{clear(); setId(e.target.value);}} /></label>
      <button disabled={pending} className="min-h-11 rounded-lg border px-4">مراجعة الفاتورة</button>
    </form>}
    {patient !== null && <PatientLedger key={id} patientId={patient} correctionOnly={{invoiceId:Number(id), onClose:clear,
      onDone:message=>{clear(); setNotice(message);}}}/>}
    {review && <div className="space-y-2"><p>{review.patientName} · <bdi>{review.invoiceNumber}</bdi> · {formatMoney(review.netMinor,review.currency)}</p>
      {review.status !== "open" || review.locked ? <p>تعذّر وسمها مسددة. يجب أن تكون الفاتورة مفتوحة وفي فترة مفتوحة.</p>
        : <><p>يغيّر هذا الإجراء حالة الفاتورة دون إصدار سند قبض أو تسجيل حركة نقدية.</p>
          <button type="button" className="min-h-11 rounded-lg bg-navy-800 px-4 text-white" disabled={pending} onClick={markPaid}>تأكيد وسم الفاتورة مسددة</button></>}
    </div>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
