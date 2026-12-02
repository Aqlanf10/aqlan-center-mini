"use client";

import { useRef, useState } from "react";
import { formatMoney } from "@/lib/money";
import { LEGACY_TREATMENT_MESSAGE } from "@/lib/legacy-treatment";
import { parseLegacyVoidPreview, type LegacyVoidPreview } from "@/lib/legacy-treatment-void";

export function HistoryVoidByNumber({patientId}: {patientId: number}) {
  const [number, setNumber] = useState("");
  const [preview, setPreview] = useState<LegacyVoidPreview | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  async function submit() {
    const id = Number(number);
    if (sending.current || !Number.isSafeInteger(id) || id < 1) return;
    sending.current = true; setBusy(true); setMessage("");
    const path = `/api/patients/${patientId}/legacy-treatments/${id}/void`;
    try {
      if (!preview) {
        const response = await fetch(path + "?mode=ordinary", { cache: "no-store" });
        const data = await response.json();
        const checked = response.ok && parseLegacyVoidPreview(data.preview, {patientId, agreementId: id, mode: "ordinary"});
        if (!checked) { setMessage("تعذّرت معاينة أثر الإبطال لهذا الاتفاق."); return; }
        setPreview(checked);
      } else {
        if (!preview.canVoid || reason.trim().length < 3 || preview.agreementId !== id) return;
        const response = await fetch(path, { method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({ mode: "ordinary", reason: reason.trim(), previewToken: preview.previewToken }) });
        setPreview(null); setReason("");
        if (response.ok) { setNumber(""); setMessage("أُبطل الاتفاق وبقي في السجل."); }
        else setMessage("لم يؤكّد الخادم الإبطال. أعد معاينة الاتفاق.");
      }
    } catch {
      setPreview(null); setMessage("تعذّر تأكيد النتيجة. أعد معاينة الاتفاق قبل أي محاولة أخرى.");
    } finally { sending.current = false; setBusy(false); }
  }
  return <form aria-label="إبطال اتفاق سابق" className="space-y-3 rounded-xl border p-4"
    onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label className="block font-bold">رقم الاتفاق السابق
      <input type="number" min="1" required disabled={busy} value={number} className="block min-h-11 rounded-xl border px-3"
        onChange={event => { setNumber(event.target.value); setPreview(null); setReason(""); setMessage(""); }} /></label>
    {preview && <div>
      <p>المستحق بعد الإبطال <bdi>{formatMoney(preview.remainingDueAfterMinor, preview.currency)} {preview.currency}</bdi></p>
      {preview.refusal && <p role="status">{LEGACY_TREATMENT_MESSAGE[preview.refusal]}</p>}
      {preview.canVoid && <label className="block">سبب الإبطال
        <textarea required minLength={3} disabled={busy} value={reason} onChange={event => setReason(event.target.value)} className="block w-full rounded-xl border p-2" /></label>}
    </div>}
    <button disabled={busy || !!preview && (!preview.canVoid || reason.trim().length < 3)}
      className="min-h-11 rounded-xl border px-4 font-bold disabled:opacity-50">{preview ? "تأكيد إبطال الاتفاق" : "معاينة أثر الإبطال"}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
