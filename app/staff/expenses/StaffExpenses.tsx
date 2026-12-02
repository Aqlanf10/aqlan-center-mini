"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ShiftExpenseForm } from "@/components/finance/CashShiftTab";
import { formatMoney, type Currency } from "@/lib/money";

type Row = {id:number; voucherNumber:string; amountMinor:number; currency:Currency; payeeText:string|null; partyName:string|null};
type Props = {view:boolean; create:boolean; mayVoid:boolean; mayPrint:boolean};
export function StaffExpenses({view, create, mayVoid, mayPrint}: Props) {
  const [rows,setRows] = useState<Row[]>([]);
  const [displayForm,setDisplayForm] = useState(false);
  const [target,setTarget] = useState<Row|null>(null);
  const [reason,setReason] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const load = useCallback(async () => {
    if (!view) return;
    try {
      const response = await fetch("/api/expenses",{cache:"no-store"});
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.expenses)) throw new Error(data.message ?? "تعذّر تحميل المصروفات.");
      setRows(data.expenses);
    } catch (error) { setRows([]); setNotice(error instanceof Error ? error.message : "تعذّر تحميل المصروفات."); }
  },[view]);
  useEffect(() => { void load(); }, [load]);
  async function write(method:"POST"|"DELETE", form:unknown) {
    if (lock.current) return;
    lock.current=true; setBusy(true); setNotice("");
    try {
      const response=await fetch("/api/expenses",{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});
      const result=await response.json();
      if (!response.ok) {setNotice(result.message ?? "تعذّر حفظ السند.");return;}
      setTarget(null);setReason("");setDisplayForm(false);
      setNotice(result.message ?? `صدر سند الصرف ${result.voucherNumber}.`);
      await load();
      return result.id as number | undefined;
    } catch {
      setDisplayForm(false);setTarget(null);
      setNotice("تعذّر تأكيد النتيجة. راجع سجل الصرف قبل إدخال عملية أخرى.");
    } finally {lock.current=false;setBusy(false);}
  }
  return <main dir="rtl" className="mx-auto max-w-3xl space-y-4 p-4">
    <h1 className="text-2xl font-bold">سندات الصرف</h1>
    {create && !displayForm && <button className="btn-primary" onClick={()=>setDisplayForm(true)}>إصدار سند صرف</button>}
    {create && displayForm && <ShiftExpenseForm parties={[]} baseCurrency="YER" isAdmin={false} busy={busy}
      submitLabel="سجّل سند الصرف" onCancel={()=>setDisplayForm(false)} onCreateExpense={form=>write("POST",form)} />}
    {view && <section><h2 className="font-bold">مصروفات اليوم</h2>
      <button onClick={()=>void load()}>تحديث السجل</button>
      <ul>{rows.map(row=><li key={row.id} className="flex flex-wrap items-center gap-3 border-b py-3">
        <strong>{row.voucherNumber}</strong><span>{row.partyName ?? row.payeeText}</span>
        <span>{formatMoney(row.amountMinor,row.currency)}</span>
        {mayPrint && <a href={`/print/voucher/${row.id}`}>طباعة السند</a>}
        {mayVoid && <button onClick={()=>{setTarget(row);setReason("");}}>إبطال السند</button>}
      </li>)}</ul></section>}
    {target && mayVoid && <form className="space-y-2" onSubmit={e=>{e.preventDefault();void write("DELETE",{id:target.id,reason});}}>
      <label>سبب إبطال {target.voucherNumber}<textarea required maxLength={300} value={reason} onChange={e=>setReason(e.target.value)} /></label>
      <button disabled={busy || !reason.trim()}>تأكيد قيد الإبطال</button>
      <button type="button" onClick={()=>setTarget(null)}>رجوع</button>
    </form>}
    {notice && <p role="status">{notice}</p>}
  </main>;
}
