"use client";

import { useRef, useState, type FormEvent } from "react";
import { EMPTY_PREVIOUS_BALANCE, PreviousBalanceFields, previousBalancePayload } from "../PreviousBalanceFields";

export function ReceptionOpeningBalance({ patientId, onSaved }: { patientId: number; onSaved: () => void }) {
  const [draft, setDraft] = useState(EMPTY_PREVIOUS_BALANCE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { openingBalance } = previousBalancePayload(draft);
    if (!openingBalance || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/opening-balances", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId, ...openingBalance }),
      });
      const saved = await response.json();
      if (!response.ok) {
        setNotice(saved.message || "تعذّر تسجيل الرصيد السابق.");
        return;
      }
      if (saved.patientId !== patientId || saved.currency !== draft.currency) throw new Error("Unexpected opening balance acknowledgment");
      setDraft(EMPTY_PREVIOUS_BALANCE);
      setNotice("سُجّل الرصيد السابق.");
      onSaved();
    } catch {
      setNotice("تعذّر تأكيد تسجيل الرصيد السابق. تحقّق من العملية قبل إعادة الإرسال.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={busy} className="space-y-2">
      <PreviousBalanceFields value={draft} showAccountHint={false} onChange={next => { setDraft(next); setNotice(""); }} />
      {draft.enabled && <button type="submit" disabled={!draft.amount.trim()}
        className="rounded-lg bg-navy-800 px-4 py-2 text-white">إضافة الرصيد السابق</button>}
    </fieldset>
    {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
  </form>;
}
