"use client";
import { useEffect, useState, type FormEvent } from "react";
import type { UnitConversionSnapshot } from "@/lib/inventory-domain/quantities";
import type { readDoctorCustody } from "@/lib/inventory-domain/custody-store";
import { useInventoryCommand } from "./useInventoryCommand";
import styles from "./inventory.module.css";

type Statement = Awaited<ReturnType<typeof readDoctorCustody>>;
type CatalogItem = { itemId: number; name: string; conversion: UnitConversionSnapshot };

export function CustodyReplenishment({ data, canSetTarget, canRequest, locale, refresh }: {
  data: Statement; canSetTarget: boolean; canRequest: boolean; locale: "ar" | "en"; refresh: () => void;
}) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [locationId, setLocationId] = useState(""), [itemId, setItemId] = useState("");
  const [target, setTarget] = useState(""), [quantity, setQuantity] = useState("");
  const [emergency, setEmergency] = useState(false), [reason, setReason] = useState("");
  const [message, setMessage] = useState(""), [failed, setFailed] = useState(false);
  const command = useInventoryCommand();
  const text = (ar: string, en: string) => locale === "ar" ? ar : en;
  useEffect(() => {
    if (!canSetTarget && !canRequest) return;
    const controller = new AbortController();
    fetch("/api/inventory/procurement?view=catalog", {cache:"no-store",signal:controller.signal})
      .then(async response => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setItems(result.items);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [canRequest, canSetTarget]);
  const material = items.find(item => String(item.itemId) === itemId);
  const policy = data.replenishmentTargets?.find(row => row.locationId === locationId && String(row.itemId) === itemId);
  const places = data.locations.filter(place => place.kind === "custody");
  const selected = !!material && !!locationId && !!reason.trim();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!material || !selected || command.locked) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const changingTarget = submitter?.value === "target";
    let result;
    if (changingTarget && canSetTarget) {
      result = await command.send("custody.target.set", {target:{locationId,itemId:material.itemId,
        expectedVersion:policy?.version ?? 0,targetQuantity:target.trim(),reason:reason.trim()}});
    } else if (!changingTarget && canRequest) {
      result = await command.send("request.submit", {document:{id:crypto.randomUUID(),version:1,branchId:data.scope,
        requestedBy:0,reason:reason.trim(),value:null,proposedSupplierPartyId:null,
        custodyReplenishment:{locationId,emergency,reason:reason.trim()},
        lines:[{id:crypto.randomUUID(),itemId:material.itemId,quantity:quantity.trim(),conversion:material.conversion}]}});
    }
    if (result) {
      setMessage(changingTarget ? text("حُفظ الهدف.", "Target saved.") : text("أُرسل الطلب للمراجعة.", "Request sent for review."));
      refresh();
    }
  }
  if (!canSetTarget && !canRequest) return null;
  return <form className={`${styles.panel} ${styles.screenControls} space-y-3 p-4`} onSubmit={submit}>
    <h2 className={styles.panelHeading}>{text("إعادة تزويد العهدة", "Replenish custody stock")}</h2>
    {failed && <p role="alert">{text("تعذّر تحميل دليل المواد.", "The material catalog could not be loaded.")}</p>}
    <fieldset disabled={command.locked} className="grid gap-3 sm:grid-cols-2">
      <label>{text("موقع العهدة", "Custody location")}<select required value={locationId} onChange={e => setLocationId(e.target.value)}>
        <option value="">{text("اختر الموقع", "Choose location")}</option>
        {places.map(place => <option key={place.id} value={place.id}>{place.label}</option>)}</select></label>
      <label>{text("المادة", "Material")}<select required value={itemId} onChange={e => setItemId(e.target.value)}>
        <option value="">{text("اختر المادة", "Choose material")}</option>
        {items.filter((item,index) => items.findIndex(candidate => candidate.itemId === item.itemId) === index).map(item =>
          <option key={item.itemId} value={item.itemId}>{item.name}</option>)}</select></label>
      <label>{text("سبب الطلب أو تعديل الهدف", "Reason for request or target change")}
        <input required maxLength={2000} value={reason} onChange={e => setReason(e.target.value)}/></label>
      {canSetTarget && <label>{text("الهدف بوحدة الأساس", "Target in base units")} {material?.conversion.baseUnit}
        <input inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)}/></label>}
      {canRequest && <><label>{text("الكمية المطلوبة", "Requested quantity")} {material?.conversion.enteredUnit}
        <input inputMode="decimal" value={quantity} onChange={e => setQuantity(e.target.value)}/></label>
        <label><input type="checkbox" checked={emergency} onChange={e => setEmergency(e.target.checked)}/>
          {text("طلب طارئ يحتاج إلى اعتماد مستقل", "Emergency request requiring independent approval")}</label></>}
    </fieldset>
    {material && locationId && <p>{policy ? text(`الهدف المعتمد ${policy.targetQuantity} ${material.conversion.baseUnit}`, `Approved target ${policy.targetQuantity} ${material.conversion.baseUnit}`)
      : text("لم يُحدد هدف لهذه المادة في هذا الموقع.", "This material has no approved target at this location.")}</p>}
    <div className={styles.actions}>
      {canSetTarget && <button className={styles.button} value="target" disabled={!selected || !target.trim() || command.locked}>
        {text("حفظ الهدف", "Save target")}</button>}
      {canRequest && <button className={styles.button} value="request" disabled={!selected || !quantity.trim() || !policy || command.locked}>
        {text("إرسال طلب تزويد", "Request replenishment")}</button>}
      {command.status === "uncertain" && <button type="button" className={styles.button} onClick={async () => { if (await command.retry()) refresh(); }}>
        {text("إعادة تأكيد الطلب نفسه", "Retry the same command")}</button>}
    </div>
    {(message || command.message) && <p role="status">{command.message || message}</p>}
  </form>;
}
