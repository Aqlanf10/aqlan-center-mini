"use client";
import { useEffect, useState, type FormEvent } from "react";
type Card = { id:number; fullName:string };
export function ReceptionNameEditor({patient,onSaved}:{patient:Card;onSaved:()=>void}) {
  const [allowed,setAllowed]=useState(false),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false);
  const [name,setName]=useState(patient.fullName),[notice,setNotice]=useState("");
  const [expected,setExpected]=useState({fullName:patient.fullName});
  useEffect(()=>{const controller=new AbortController();setAllowed(false);
    void fetch(`/api/patients/${patient.id}/administrative-name`,{cache:"no-store",signal:controller.signal})
      .then(async r=>{const data=await r.json();if(!controller.signal.aborted)setAllowed(r.ok&&data.canEdit===true);}).catch(()=>{});
    return ()=>controller.abort();
  },[patient.id]);
  function open(){setExpected({fullName:patient.fullName});setName(patient.fullName);setNotice("");setEditing(true);}
  async function save(event:FormEvent){event.preventDefault();if(busy)return;setBusy(true);setNotice("");
    const changes:Record<string,string>={};if(name!==expected.fullName)changes.fullName=name;
    if(!Object.keys(changes).length){setEditing(false);setBusy(false);return;}
    try {const r=await fetch(`/api/patients/${patient.id}/administrative-name`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({expected,changes})});
      const data=await r.json();if(!r.ok){setNotice(data.message??"تعذّر تأكيد الحفظ.");if(r.status===403)setAllowed(false);return;}
      if(data.id!==patient.id||typeof data.fullName!=="string")throw new Error();
      setEditing(false);setNotice("حُفظ اسم المريض.");onSaved();
    }catch{setNotice("تعذّر تأكيد الحفظ. أعد تحميل الملف قبل تكرار المحاولة.");}finally{setBusy(false);}
  }
  return <section aria-label="بيانات المريض الإدارية" className="space-y-2">
    {allowed&&!editing&&<button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={open}>تعديل اسم المريض</button>}
    {allowed&&editing&&<form className="space-y-2" onSubmit={save}>
      <p className="text-xs text-slate-600">اسم المريض فقط. لا يغيّر هذا الأمر الهاتف أو السجل الطبي أو رقم الملف.</p>
      <label className="block">اسم المريض<input className="block w-full rounded border p-2" value={name} onChange={e=>setName(e.target.value)} required maxLength={120} disabled={busy}/></label>
      <button className="rounded border px-3 py-2" disabled={busy}>حفظ اسم المريض</button>{" "}
      <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={()=>{setEditing(false);setNotice("");}}>إلغاء تعديل البيانات</button>
    </form>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
