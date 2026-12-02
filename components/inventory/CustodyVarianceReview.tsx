"use client";
import {useState} from "react";
import type { readDoctorCustody } from "@/lib/inventory-domain/custody-store";
import type { VarianceSource, VarianceStep } from "@/lib/inventory-domain/custody-variance";
import {useInventoryCommand} from "./useInventoryCommand";
import styles from "./inventory.module.css";

export function CustodyVarianceReview({data,canInvestigate,canDecide,locale,refresh}:{
  data:Awaited<ReturnType<typeof readDoctorCustody>>;canInvestigate:boolean;canDecide:boolean;locale:"ar"|"en";refresh:()=>void;
}) {
  const [selected,setSelected] = useState("");
  const [reason,setReason] = useState("");
  const command = useInventoryCommand();
  const text = (ar:string,en:string) => locale === "ar" ? ar : en;
  const sources = [
    ...data.stocktakes.filter(row => row.reviewRequired && row.differenceQuantity !== "0").map(row => ({
      source:"stocktake" as VarianceSource,id:row.id,name:row.name,
      label:text("فرق جرد","Count discrepancy")+" "+row.differenceQuantity+" "+row.unit,
    })),
    ...data.packageClosures.filter(row => row.unexplainedAtoms !== 0).map(row => ({
      source:"package" as VarianceSource,id:row.id,name:row.name,label:text("فرق إغلاق عبوة","Package discrepancy")+" "+row.unexplainedAtoms,
    })),
  ];
  if (!sources.length) return null;
  const source = sources.find(row => row.source+"/"+row.id === selected);
  const current = (data.varianceReviews ?? []).find(row => row.source === source?.source && row.sourceId === source?.id);
  const step:VarianceStep = current?.step === "investigate" ? "approve" : current?.step === "approve" ? "reopen" : "investigate";
  const canWrite = step === "investigate" ? canInvestigate : canDecide && (step === "reopen" || current?.independentReviewer);
  const submitLabel = step === "investigate" ? text("حفظ نتيجة التحقيق","Record investigation")
    : step === "approve" ? text("اعتماد السبب","Approve cause") : text("إعادة فتح التحقيق","Reopen investigation");
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if (!source || !reason.trim() || !canWrite || command.locked) return;
    if (await command.send("custody.variance."+step,{variance:{source:source.source,sourceId:source.id,
      expectedVersion:current?.version ?? 0,reason:reason.trim()}})) {setReason("");refresh();}
  }
  return <section className={styles.panel}>
    <h2 className={styles.panelHeading}>{text("تحقيق فروق العهدة","Custody discrepancy investigation")}</h2>
    <label>{text("مصدر الفرق","Discrepancy source")}<select value={selected} disabled={command.locked}
      onChange={event => {setSelected(event.target.value);setReason("");}}>
      <option value="">{text("اختر مستند الجرد أو الإغلاق","Choose a count or closure")}</option>
      {sources.map(row => <option key={row.source+"/"+row.id} value={row.source+"/"+row.id}>{row.name} · {row.label} · {row.id}</option>)}
    </select></label>
    {source && <div>
      {current && <p>{text("نتيجة التحقيق","Investigated cause")} · {current.investigationReason}<br/>
        {text("آخر قرار","Latest decision")} · {current.step === "approve" ? text("السبب معتمد","Cause approved")
          : current.step === "reopen" ? text("أعيد فتح التحقيق","Reopened") : text("بانتظار اعتماد مستقل","Awaiting independent approval")} · {current.decisionReason}</p>}
      {canWrite && <form onSubmit={submit}>
        <label>{step === "investigate" ? text("السبب المدعوم بالأدلة","Cause supported by evidence") : text("سبب القرار","Decision reason")}
          <textarea required maxLength={2000} value={reason} disabled={command.locked} onChange={e=>setReason(e.target.value)}/></label>
        <button className={styles.button} disabled={command.locked || !reason.trim()}>{submitLabel}</button>
      </form>}
      {command.status === "uncertain" && <button className={styles.button} type="button" onClick={async()=>{if(await command.retry())refresh();}}>
        {text("إعادة تأكيد الأمر","Confirm the same command")}</button>}
      {command.message && <p role="alert">{command.message}</p>}
    </div>}
  </section>;
}
