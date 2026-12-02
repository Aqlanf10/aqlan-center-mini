"use client";
import {useEffect,useState,type FormEvent} from "react";
import type {SupplierFinanceView} from "@/lib/inventory-domain/supplier-transport";
import type {SupplierDocument} from "@/lib/inventory-domain/supplier-documents";
import type {SupplierDocumentKind} from "@/lib/inventory-domain/supplier-document-actions";
import {parseAmount,formatMoney} from "@/lib/money";
const titles:Record<SupplierDocumentKind,string>={
  "supplier.advance.apply":"تخصيص دفعة مقدمة",
  "supplier.return.stock":"إرجاع كمية إلى المورد",
  "supplier.return.credit":"إثبات إشعار دائن",
  "supplier.payment.reverse":"عكس سند الصرف الكامل",
};
export function SupplierDocumentForm({view,invoice,onChange}:{view:SupplierFinanceView;invoice:SupplierFinanceView["invoices"][number];onChange:()=>void}){
  const kinds=view.documentActions??[];
  const [kind,setKind]=useState<SupplierDocumentKind|"">(""),[source,setSource]=useState(""),[amount,setAmount]=useState(""),[reason,setReason]=useState("");
  const [pending,setPending]=useState<SupplierDocument|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const storageKey=["supplier.document.v1",view.authority.realmId,view.authority.subjectId,invoice.invoiceId].join(":");
  useEffect(()=>{
    try{const prior=localStorage.getItem(storageKey);if(prior)setPending(JSON.parse(prior));}
    catch{setError("تعذرت قراءة العملية المحفوظة.");}
  },[storageKey]);
  if (!kinds.length || invoice.status!=="posted") return null;
  const choices=view.choices;
  const options=kind==="supplier.advance.apply"?(choices?.advances??[]).filter(a=>a.currency===invoice.document.currency).map(a=>({value:String(a.id),label:a.voucher+" · "+formatMoney(a.availableMinor,invoice.document.currency)}))
    :kind==="supplier.return.stock"?invoice.document.lines.flatMap(line=>line.receiptAllocations.map(a=>({value:JSON.stringify([line.id,a.receiptLineId]),label:a.receiptLineId+" · "+a.baseQuantity})))
    :kind==="supplier.return.credit"?(choices?.returns??[]).filter(r=>r.invoice===invoice.invoiceId).map(r=>({value:r.id,label:r.id+" · "+formatMoney(r.amountMinor,invoice.document.currency)}))
    :(choices?.payments??[]).filter(p=>p.invoice===invoice.invoiceId).map(p=>({value:String(p.id),label:p.voucher}));
  async function submit(e:FormEvent){
    e.preventDefault();setError("");
    if(busy)return;
    let doc=pending;
    if(!doc){
      if(!kind||!source||reason.trim().length<3)return;
      doc={kind,id:crypto.randomUUID(),authority:view.authority,invoiceId:invoice.invoiceId,reason:reason.trim()};
      if(kind==="supplier.advance.apply"||kind==="supplier.return.credit")doc.expectedRemainingMinor=(invoice.effectiveMinor??0)-(invoice.settledMinor??0);
      if(kind==="supplier.advance.apply"){doc.expenseId=Number(source);const minor=parseAmount(amount,invoice.document.currency);if(!minor||minor<=0){setError("أدخل مبلغاً موجباً.");return;}doc.amountMinor=minor;}
      if(kind==="supplier.return.stock"){[doc.lineId,doc.receiptLineId]=JSON.parse(source);doc.quantity=amount;}
      if(kind==="supplier.return.credit")doc.returnId=source;
      if(kind==="supplier.payment.reverse")doc.expenseId=Number(source);
      try{localStorage.setItem(storageKey,JSON.stringify(doc));setPending(doc);}catch{setError("تعذر حفظ معرّف المستند قبل الإرسال.");return;}
    }
    setBusy(true);
    try{
      const res=await fetch("/api/inventory/supplier-commands",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({command:doc.kind,document:doc})});
      if(!res.ok){
        const problem=await res.json().catch(()=>null);
        // These failures precede any write and are reported under the original document lock.
        if (res.status===409 && ["stale_quote","advance_exceeds_balance","return_exceeds_source","return_credit_unavailable",
            "credit_exceeds_payable","payment_reversal_unavailable","advance_source_missing","return_source_missing",
            "advance_fx_evidence_required","payment_source_mismatch","invoice_cancelled"].includes(problem?.code)){
          localStorage.removeItem(storageKey);setPending(null);onChange();
          throw new Error("لم يُنفذ المستند. راجع الكمية أو الرصيد المتاح والمصدر ثم أكد من جديد.");
        }
        throw new Error("تعذر تأكيد المستند. راجع المصدر والصلاحية قبل إعادة الإرسال.");
      }
      localStorage.removeItem(storageKey);setPending(null);setSource("");setAmount("");setReason("");setKind("");onChange();
    }catch(e){setError(e instanceof Error?e.message:"تعذرت قراءة نتيجة المستند.");}finally{setBusy(false);}
  }
  return <form onSubmit={submit} className="grid gap-2 rounded border border-slate-300 p-3 text-sm">
    <label>مستند المورد<select value={kind} disabled={!!pending} onChange={e=>{setKind(e.target.value as SupplierDocumentKind);setSource("");setAmount("");}}>
      <option value="">اختر العملية</option>{kinds.map(k=><option value={k} key={k}>{titles[k]}</option>)}</select></label>
    {kind&&<><label>المصدر<select value={source} disabled={!!pending} required onChange={e=>setSource(e.target.value)}><option value="">اختر المستند الأصلي</option>
      {options.map(o=><option value={o.value} key={o.value}>{o.label}</option>)}</select></label>
      {(kind==="supplier.advance.apply"||kind==="supplier.return.stock")&&<label>{kind==="supplier.advance.apply"?"المبلغ بعملة الفاتورة":"الكمية بوحدة الأساس"}<input required disabled={!!pending} inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label>}
      <label>سبب العملية<input required minLength={3} maxLength={2000} disabled={!!pending} value={reason} onChange={e=>setReason(e.target.value)}/></label></>}
    {(kind||pending)&&<button type="submit" disabled={busy}>{pending?"إعادة تأكيد المستند المحفوظ":"تأكيد المستند"}</button>}
    {error&&<p role="alert">{error}</p>}
  </form>;
}
