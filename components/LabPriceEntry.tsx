"use client";
import { useState, type FormEvent } from "react";
import { CURRENCIES } from "@/lib/money";

export function LabPriceEntry() {
  const [mode, setMode] = useState("create");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const create = mode === "create", remove = mode === "delete";
    const ruleId = Number(values.get("rule"));
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(create ? "/api/lab/pricing" : `/api/lab/pricing/${ruleId}`, {
        method: create ? "POST" : remove ? "DELETE" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: remove ? undefined : JSON.stringify({
          cost: values.get("amount"), costCurrency: values.get("currency"),
          ...(create && { partyId: Number(values.get("lab")), labServiceId: Number(values.get("service")) }),
          ...(values.get("from") && { effectiveFrom: values.get("from") }),
        }),
      });
      const result = await response.json();
      setMessage(response.ok ? (remove ? "تم حذف القاعدة." : `تم حفظ قاعدة التسعير رقم ${result.rule.id}.`) : result.message);
    } catch {
      setMessage("تعذّر التحقق من الحفظ.");
    } finally {
      setBusy(false);
    }
  }
  return <main className="mx-auto max-w-xl p-5" dir="rtl">
    <h1 className="mb-4 text-xl font-bold">تعديل قواعد أسعار المختبر</h1>
    <form onSubmit={save} className="grid gap-4 rounded-xl border bg-white p-4">
      <label>الإجراء <select value={mode} onChange={event => { setMode(event.target.value); setMessage(""); }}>
        <option value="create">إضافة قاعدة</option><option value="edit">تعديل قاعدة</option><option value="delete">حذف قاعدة</option>
      </select></label>
      {mode === "create" ? <>
        <label>رقم المختبر <input type="number" name="lab" min="1" required /></label>
        <label>رقم الخدمة <input type="number" name="service" min="1" required /></label>
      </> : <label>رقم قاعدة التسعير <input type="number" name="rule" min="1" required /></label>}
      {mode !== "delete" && <>
        <label>السعر <input type="text" inputMode="decimal" name="amount" required /></label>
        <label>العملة <select name="currency" defaultValue="" required>
          <option value="">اختر العملة</option>{CURRENCIES.map(currency => <option key={currency}>{currency}</option>)}
        </select></label>
        <label>تاريخ بدء السريان <input type="date" name="from" /></label>
      </>}
      <button className="rounded-lg bg-navy-900 p-2 font-bold text-white" disabled={busy}>
        {mode === "delete" ? "تأكيد حذف القاعدة" : "حفظ القاعدة"}
      </button>
    </form>
    <p role="status" className="mt-3">{message}</p>
  </main>;
}
