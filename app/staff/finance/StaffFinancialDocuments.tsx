"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatMoney, type Currency } from "@/lib/money";

type Row = { id: number; number: string; amount: number; currency: Currency; label: string };
type Invoice = {id:number; invoiceNumber:string; totalMinor:number; discountMinor:number; baseCurrency:Currency; status:string};
type Receipt = {id:number; receiptNumber:string; amountMinor:number; currency:Currency; patientName:string};
const card = "space-y-3 rounded-xl border border-slate-200 bg-white p-4";
function Documents({kind, mayPrint}: {kind:"invoices"|"payments"; mayPrint:boolean}) {
  const invoices = kind === "invoices";
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [status, setStatus] = useState("");
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function load(e: FormEvent) {
    e.preventDefault();
    pending.current?.abort();
    const req = new AbortController();
    pending.current=req;
    setRows(null); setStatus("جارٍ تحميل السجلات…");
    try {
      const res=await fetch(`/api/${kind}?${new URLSearchParams(invoices ? {patientId:query} : {date:query})}`,{cache:"no-store",signal:req.signal});
      const data=await res.json();
      if (!res.ok) throw new Error(data.message || "تعذّر تحميل المستندات.");
      if (req.signal.aborted) return;
      setRows(invoices ? (data as Invoice[]).map(i=>({id:i.id,number:i.invoiceNumber,amount:i.totalMinor-i.discountMinor,currency:i.baseCurrency,
        label:i.status==="cancelled" ? "ملغاة" : i.status==="paid" ? "مسددة" : "مفتوحة"})) :
        (data.payments as Receipt[]).map(r=>({id:r.id,number:r.receiptNumber,amount:r.amountMinor,currency:r.currency,label:r.patientName})));
      setStatus("");
    } catch (error) {
      if (!req.signal.aborted) setStatus(error instanceof Error ? error.message : "تعذّر تحميل المستندات.");
    }
  }
  return <section className={card}><h2 className="font-bold">{invoices ? "فواتير المريض" : "سندات القبض اليومية"}</h2>
    <form onSubmit={load} className="flex flex-wrap items-end gap-3"><label>{invoices ? "معرّف المريض" : "تاريخ السند"}
      <input type={invoices?"number":"date"} min={invoices?1:undefined} value={query} required className="mx-2 rounded border p-2"
        onChange={e=>{pending.current?.abort();setRows(null);setStatus("");setQuery(e.target.value);}}/></label>
      <button type="submit" className="rounded border px-3 py-2">عرض</button></form>
    {status && <p role="status">{status}</p>}
    {rows?.length===0 && <p>لا توجد مستندات ضمن النطاق المحدد.</p>}
    {!!rows?.length && <ul className="divide-y">{rows.map(row=><li className="flex flex-wrap gap-3 py-2" key={row.id}><bdi>{row.number}</bdi><span>{row.label}</span>
      <bdi>{formatMoney(row.amount,row.currency)}</bdi>{invoices&&mayPrint&&<a className="underline" href={`/print/invoice/${row.id}`}>طباعة الفاتورة</a>}</li>)}</ul>}
  </section>;
}
export function StaffFinancialDocuments({allowed}:{allowed:readonly string[]}) {
  return <>{allowed.includes("finance.invoices.view") && <Documents kind="invoices" mayPrint={allowed.includes("finance.invoices.print")}/>}
    {allowed.includes("finance.payments.view") && <Documents kind="payments" mayPrint={false}/>}</>;
}
