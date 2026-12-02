"use client";
import {useEffect,useState} from "react";
import type {SupplierSources} from "@/lib/inventory-domain/stage-supplier";
import {SupplierFinancePanel} from "./SupplierFinancePanel";
export function SupplierWorkspace(){
  const [data,setData]=useState<SupplierSources|null>(null),[error,setError]=useState(false),
    [offset,setOffset]=useState(0),[version,setVersion]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError(false);setData(null);
    fetch("/api/inventory/supplier-commands?view=orders&offset="+offset,{cache:"no-store",signal:controller.signal})
      .then(async r=>{if(!r.ok)throw new Error();return r.json() as Promise<SupplierSources>;})
      .then(body=>{if(!controller.signal.aborted)setData(body);})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[offset,version]);
  return <main className="mx-auto max-w-5xl p-4" dir="rtl">
    <h1 className="mb-4 text-xl font-bold">فواتير الموردين</h1>
    {error?<p role="alert">تعذر التحقق من صلاحيات المورد أو قراءة المستندات.</p>
    :data?<SupplierFinancePanel key={offset} data={data} locale="ar" legacyPending={false} onChanged={()=>{}}/>
    :<p role="status">جارٍ تحميل أوامر الشراء…</p>}
    {error&&<button onClick={()=>setVersion(v=>v+1)}>إعادة المحاولة</button>}
    {offset>0&&<button onClick={()=>setOffset(o=>Math.max(0,o-20))}>السابق</button>}
    {data?.orders.length===20&&<button onClick={()=>setOffset(o=>o+20)}>التالي</button>}
  </main>;
}
