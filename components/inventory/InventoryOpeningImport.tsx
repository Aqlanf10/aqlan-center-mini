"use client";
import { useState } from "react";
import { csvFile } from "@/lib/csv";
import { parseCsv } from "@/lib/patient-import";
import { readFirstSheet, browserInflateRaw } from "@/lib/xlsx-reader";
import { openingImportFields, type OpeningReport, type OpeningRow, type OpeningSheet } from "@/lib/inventory-domain/opening-import-fields";
import styles from "./inventory.module.css";

const fields:Record<keyof OpeningRow,[string,string]> = {
  rowKey:["مرجع السطر في المصدر","Source row reference"],mode:["نوع السطر","Row type"],itemId:["رقم المادة القائمة","Existing item ID"],
  name:["اسم المادة","Item name"],category:["فئة المادة الجديدة","New item category"],baseUnit:["وحدة الأساس","Base unit"],
  precision:["منازل الكمية العشرية","Quantity decimal places"],locationId:["معرف موقع الجرد","Count location ID"],doctorPartyId:["رقم الطبيب صاحب العهدة","Custody doctor party ID"],quantity:["الرصيد المعدود","Counted quantity"],
  lot:["دفعة التصنيع","Manufacturer lot"],expiry:["تاريخ الصلاحية","Expiry date"],unitCostMinor:["تكلفة وحدة الأساس بفلس يمني","Cost per base unit in YER minor units"],
};
const issues:Record<string,[string,string]> = {
  duplicate_row:["مرجع أو دفعة مكررة","Duplicate reference or physical lot"],duplicate_item:["المادة موجودة؛ حدد رقمها","Item already exists; select its ID"],
  invalid_mode:["نوع السطر غير صالح","Invalid row type"],invalid_document:["بيانات السطر غير مكتملة","Incomplete or incompatible row fields"],
  item_unit_mismatch:["الوحدة أو الدقة أو المادة لا تطابق السجل","Item, base unit or precision mismatch"],invalid_id:["مرجع المادة غير صالح","Invalid item reference"],
  location_forbidden:["مخزن غير متاح","Unavailable store"],opening_history_exists:["توجد حركات سابقة؛ راجع مطابقة التاريخ","Existing movements require historical reconciliation"],
  history_mismatch:["الرصيد لا يطابق الحركات التاريخية","Count differs from the signed historical balance"],invalid_date:["تاريخ غير صالح","Invalid date"],
  invalid_price:["تكلفة غير صالحة","Invalid cost"],invalid_decimal:["كمية غير صالحة","Invalid quantity"],quantity_precision:["دقة الكمية غير مقبولة","Invalid quantity precision"],
};
export function InventoryOpeningImport({locale}:{locale:"ar"|"en"}) {
  const lang=locale==="ar"?0:1,t=(ar:string,en:string)=>lang===0?ar:en;
  const [source,setSource]=useState(""),[cutover,setCutover]=useState("");
  const [table,setTable]=useState<string[][]>([]),[mapping,setMapping]=useState<Partial<Record<keyof OpeningRow,number>>>({});
  const [review,setReview]=useState<{report:OpeningReport;sheet:OpeningSheet;key:string}|null>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  async function open(file?:File){
    setReview(null);setTable([]);setMessage("");
    if(!file)return;
    try{
      if(file.size>2_000_000)throw new Error(t("الحد الأقصى للملف ٢ م.ب.","File size exceeds 2 MB."));
      const grid=/\.xlsx$/i.test(file.name) ? await readFirstSheet(new Uint8Array(await file.arrayBuffer()),browserInflateRaw)
        : /\.csv$/i.test(file.name) ? parseCsv((await file.text()).replace(/^\uFEFF/,"")) : [];
      if(grid.length<2 || grid.length>201 || !grid[0].length || grid[0].length>100)throw new Error(t("اختر ملف CSV أو XLSX ذا عنوان و١–٢٠٠ سطر.","Choose a CSV or XLSX file with a header and 1–200 data rows."));
      setTable(grid);setMapping(Object.fromEntries(openingImportFields.map(k=>[k,grid[0].indexOf(k)])));
    }catch(e){setMessage(e instanceof Error?e.message:t("تعذرت قراءة الملف","Unable to read file"));}
  }
  async function send(apply:boolean){
    if(busy)return;
    setBusy(true);setMessage("");
    try{
      const sheet=apply && review ? review.sheet : {source:source.trim(),cutover,rows:table.slice(1).map(row=>Object.fromEntries(
        openingImportFields.map(k=>[k,(row[mapping[k]??-1]??"").trim()])) as OpeningRow)};
      const operationKey=apply && review?review.key:crypto.randomUUID();
      const response=await fetch("/api/inventory/procurement",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({command:apply?"opening.apply":"opening.preview",operationKey,sheet,...(apply && review && {digest:review.report.digest})})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.message??t("تعذر حفظ الملف","Unable to process file"));
      if(apply){setMessage(t("تم تسجيل الدفعة","Recorded import")+" "+result.id);setReview(null);setTable([]);}
      else setReview({sheet,report:result,key:crypto.randomUUID()});
    }catch(e){setMessage(e instanceof Error?e.message:t("تعذر تأكيد النتيجة. أعد تأكيد نفس الدفعة.","Result unconfirmed. Retry the same batch."));}
    finally{setBusy(false);}
  }
  const issueLabel=(issue:string)=>issues[issue]?.[lang]??issue;
  function download(){
    if(!review)return;
    const neutral=(s:string)=>/^[=+\-@\t\r]/.test(s)?"'"+s:s;
    const content=csvFile(["row","sourceRow","issue"],review.report.rows.filter(r=>r.issue).map(r=>[r.number,neutral(r.rowKey),issueLabel(r.issue!)]));
    const url=URL.createObjectURL(new Blob([content],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download="inventory-import-rejections.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <details className={styles.panel} data-testid="opening-import"><summary className={styles.panelHeading}>{t("استيراد المواد والأرصدة الافتتاحية","Import items and opening balances")}</summary>
    <fieldset disabled={busy} className="grid gap-3 p-4">
      <p>{t("حدد نوع السطر: item لمادة جديدة بلا رصيد، opening لجرد فعلي، history لمطابقة الحركات القائمة. اترك التكلفة غير المعلومة فارغة.","Use item for a new catalog entry, opening for a physical count and history to reconcile an existing ledger. Leave unknown cost blank.")}</p>
      <label>{t("مرجع المصدر","Source register")}<input value={source} onChange={e=>{setSource(e.target.value);setReview(null);}}/></label>
      <label>{t("تاريخ الجرد الافتتاحي","Cutover count date")}<input type="date" value={cutover} onChange={e=>{setCutover(e.target.value);setReview(null);}}/></label>
      <label>{t("ملف CSV أو XLSX","CSV or XLSX file")}<input type="file" accept=".csv,.xlsx" onChange={e=>void open(e.target.files?.[0])}/></label>
      {table.length>0 && <><div className="grid gap-2 md:grid-cols-3">{openingImportFields.map(k=><label key={k}>{fields[k][lang]}
        <select aria-label={fields[k][lang]} value={mapping[k]??-1} onChange={e=>{setMapping({...mapping,[k]:Number(e.target.value)});setReview(null);}}>
          <option value={-1}>{t("غير مربوط","Unmapped")}</option>{table[0].map((h,i)=><option value={i} key={i}>{h}</option>)}
        </select></label>)}</div><button type="button" className={styles.button} onClick={()=>void send(false)}>{t("معاينة دون ترحيل","Preview without posting")}</button></>}
      {review && <><div className="overflow-x-auto"><table><thead><tr>{[t("السطر","Row"),t("مرجع المصدر","Source reference"),t("المادة والكمية","Item and quantity"),t("الموقع والدفعة","Location and lot"),t("تكلفة الوحدة","Unit cost"),t("النتيجة","Result")].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{review.report.rows.map(r=><tr key={r.number}><td>{r.number}</td><td>{r.rowKey}</td><td>{review.sheet.rows[r.number-2].name || review.sheet.rows[r.number-2].itemId} · {review.sheet.rows[r.number-2].quantity} {review.sheet.rows[r.number-2].baseUnit}</td><td>{[review.sheet.rows[r.number-2].locationId,review.sheet.rows[r.number-2].lot,review.sheet.rows[r.number-2].expiry].filter(Boolean).join(" · ")}</td><td>{review.sheet.rows[r.number-2].unitCostMinor!=="" ? review.sheet.rows[r.number-2].unitCostMinor+" YER "+t("وحدة صغرى","minor units") : "—"}</td><td>{r.issue?issueLabel(r.issue):r.effect==="opening"?t("رصيد جرد فعلي","Physical opening balance"):r.effect==="history"?t("تخصيص الحركات القائمة","Allocate existing movements"):t("مادة بلا رصيد","Catalog entry")}{r.costReview && " · "+t("تكلفة غير معلومة؛ راجعها","Unknown cost; review")}{r.quarantined && " · "+t("محجور","Quarantined")}</td></tr>)}</tbody></table></div>
        {review.report.applicable ? <button type="button" className={styles.button} onClick={()=>void send(true)}>{t("تأكيد الدفعة المراجعة","Confirm reviewed import")}</button>
          : <button type="button" className={styles.button} onClick={download}>{t("تنزيل تقرير الصفوف المرفوضة","Download rejected rows")}</button>}</>}
      {message && <p role="status">{message}</p>}
    </fieldset>
  </details>;
}
