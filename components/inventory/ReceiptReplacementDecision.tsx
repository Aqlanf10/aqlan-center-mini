"use client";
import { useState } from "react";
import type { readProcurementWorkbench } from "@/lib/inventory-domain/procurement-store";
import { quantityAtoms, quantityText } from "@/lib/inventory-domain/quantities";
import styles from "./inventory.module.css";

type Workbench = Awaited<ReturnType<typeof readProcurementWorkbench>>;
export function ReceiptReplacementDecision({ data, order, locale, locked, write }: {
  data: Workbench; order: Workbench["orders"][number]; locale: "ar"|"en"; locked: boolean;
  write: (command: string, document: object) => Promise<boolean>;
}) {
  const [source, setSource] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const t = (ar: string, en: string) => locale === "ar" ? ar : en;
  const decisions = (data.replacementDecisions ?? []).filter(row => row.decision.orderId === order.id);
  const choices = data.receipts.filter(row => row.order_id === order.id).map(row => {
    const d = row.document;
    const returned = (data.quarantineDispositions ?? []).filter(q => q.receipt_line_id === row.id && q.action === "reject_return")
      .reduce((sum,q) => sum + quantityAtoms(q.base_qty),0n);
    const eligible = d.disposition === "rejected" ? quantityAtoms(d.replaceableBaseQuantity ?? d.baseQuantity,3,true)
      : d.disposition === "quarantined" ? quantityAtoms(d.baseQuantity) - quantityAtoms(d.heldForOrderAmendmentBaseQuantity ?? "0",3,true) : 0n;
    const rejected = d.disposition === "quarantined" && returned < eligible ? returned : eligible;
    const approved = decisions.filter(r => r.decision.originalReceiptLineId === row.id).reduce((sum,r) => sum + quantityAtoms(r.decision.quantity),0n);
    return { row, remaining: rejected - approved };
  }).filter(source => source.remaining > 0n);
  if (!choices.length && !decisions.length) return null;
  return <section className={styles.panel} data-testid="replacement-decision">
    <h2 className={styles.panelHeading}>{t("استبدال توريد مرفوض","Rejected delivery replacement")}</h2>
    {choices.length > 0 && <form className="grid gap-3 p-4" onSubmit={async event => {
      event.preventDefault();
      if (await write("receipt.replacement.approve", { orderId: order.id, orderVersion: order.document.version, originalReceiptLineId: source, quantity, reason })) {
        setSource(""); setReason(""); setQuantity("");
      }
    }}>
      <label>{t("بند الاستلام الأصلي","Original receipt line")}<select required disabled={locked} value={source} onChange={event => setSource(event.target.value)}>
        <option value="">{t("اختر بنداً","Select a line")}</option>
        {choices.map(({row,remaining}) => <option key={row.id} value={row.id}>{data.itemNames[row.document.itemId]} · {row.id} · {quantityText(remaining)} {row.document.conversion.baseUnit}</option>)}
      </select></label>
      <label>{t("كمية الاستبدال بوحدة الأساس","Replacement quantity in base units")}<input required inputMode="decimal" disabled={locked} value={quantity} onChange={event => setQuantity(event.target.value)}/></label>
      <label>{t("سبب الاستبدال","Replacement reason")}<input minLength={3} maxLength={240} required disabled={locked} value={reason} onChange={event => setReason(event.target.value)}/></label>
      <button disabled={locked} className={styles.button}>{t("اعتماد الاستبدال","Authorize replacement")}</button>
    </form>}
    {decisions.map(({decision,remaining}) => <p className="p-2" key={decision.id}><bdi>{decision.originalReceiptLineId}</bdi> · {decision.reason} · {t("الكمية المعتمدة","Authorized")} {decision.quantity} · {t("متبقي للاستبدال","Remaining")} {remaining}</p>)}
  </section>;
}
