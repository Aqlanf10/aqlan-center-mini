"use client";

import { useRef, useState } from "react";
import { formatAmount, isCurrency } from "@/lib/money";

export function LabOrderCostForm() {
  const [orderId, setOrderId] = useState("");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);

  async function lookup(event: React.FormEvent) {
    event.preventDefault();
    const request = ++revision.current;
    setError("");
    setResult("");
    setLoading(true);
    try {
      const response = await fetch("/api/lab?" + new URLSearchParams({ view: "order-cost", id: orderId }), { cache: "no-store" });
      const data = await response.json();
      if (revision.current !== request) return;
      if (!response.ok) throw new Error(data.message || "تعذّر تحميل تكلفة الطلب.");
      if (data.costMinor === null && data.costCurrency === null) setResult("لم تُسجّل تكلفة لهذا الطلب.");
      else if (Number.isSafeInteger(data.costMinor) && data.costMinor >= 0 && isCurrency(data.costCurrency)) {
        setResult(formatAmount(data.costMinor, data.costCurrency) + " " + data.costCurrency);
      } else throw new Error("تعذّر التحقق من تكلفة الطلب.");
    } catch (failure) {
      if (revision.current === request) setError(failure instanceof Error ? failure.message : "تعذّر تحميل تكلفة الطلب.");
    } finally {
      if (revision.current === request) setLoading(false);
    }
  }

  return <form onSubmit={lookup} className="my-4 rounded-xl border bg-white p-4">
    <label className="block font-bold">رقم أمر المختبر لعرض تكلفته
      <input required inputMode="numeric" pattern="[1-9][0-9]*" maxLength={10} value={orderId}
        className="mt-1 block min-h-11 w-full rounded-xl border px-3"
        onChange={event => {
          revision.current++;
          setOrderId(event.target.value);
          setLoading(false);
          setResult("");
          setError("");
        }} />
    </label>
    <button type="submit" disabled={loading || !/^[1-9]\d*$/.test(orderId) || Number(orderId) > 2147483647}
      className="mt-2 min-h-11 rounded-lg border px-3 font-bold disabled:opacity-50">
      {loading ? "جارٍ التحميل…" : "عرض تكلفة الطلب"}
    </button>
    {result && <output className="ms-3" dir="auto">{result}</output>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
