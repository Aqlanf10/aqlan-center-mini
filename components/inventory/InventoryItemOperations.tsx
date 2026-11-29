"use client";

import { useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { canManageInventory, isAdmin } from "@/lib/roles";
import { staffActionVisible } from "@/lib/staff-access-types";
import { useDurablePurchaseAttempt } from "./useDurablePurchaseAttempt";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";

type Item = { id: number; name: string; unit: string; minLevel: number; isActive: boolean };
type Receipt = { movementId: number; name: string; unit: string; quantity: string; receivedAt: string };
const field = "rounded-lg border border-slate-300 p-2";
const button = "rounded-lg border border-navy-700 px-3 py-2 font-bold text-navy-800 disabled:opacity-50";

function ReceivePurchase({ item, reload }: { item: Item; reload: () => Promise<void> }) {
  const purchase = useDurablePurchaseAttempt(item.id);
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState("");

  async function submit() {
    const result = await purchase.run(purchase.attempt ? undefined : { kind: "in", qty: Number(qty), unitCost: price });
    if (!result || result.kind === "busy") return;
    if (result.kind !== "settled") { setMessage(result.message); return; }
    purchase.consume(result.attempt);
    if (result.receipt.status === "rejected") { setMessage(result.receipt.message); return; }
    setMessage(`سُجّل الاستلام رقم ${result.receipt.movementId}.`);
    setPrice(""); setQty("");
    await reload();
  }
  return <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {!purchase.attempt && <>
      <label>الكمية ({item.unit}) <input className={field} required type="number" min="0.001" step="0.001"
        value={qty} onChange={event => setQty(event.target.value)} /></label>
      <label>تكلفة الوحدة ({CLINIC_BASE_CURRENCY}) <input className={field} required inputMode="decimal"
        value={price} onChange={event => setPrice(event.target.value)} /></label>
    </>}
    <button disabled={!purchase.ready || purchase.attempt?.phase === "sending"} className={button}>
      {purchase.attempt ? "استعادة تأكيد طلب الشراء المحفوظ" : "تأكيد استلام الشراء"}
    </button>
    {(purchase.error || message) && <p role="status">{purchase.error || message}</p>}
  </form>;
}

function ItemChanges({ item, canEdit, canToggle, reload }: {
  item: Item; canEdit: boolean; canToggle: boolean; reload: () => Promise<void>;
}) {
  const [name, setName] = useState(item.name), [minLevel, setMinLevel] = useState(String(item.minLevel));
  const [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  async function change(patch: object) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/inventory/${item.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      if (!response.ok) throw new Error((await response.json()).message);
      setMessage("حُفظ التعديل."); await reload();
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذّر حفظ التعديل."); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-end gap-3">
    {canEdit && <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault(); void change({ name, minLevel: Number(minLevel) });
    }}>
      <label>اسم المادة <input className={field} value={name} required maxLength={120} onChange={event => setName(event.target.value)} /></label>
      <label>حد الطلب <input className={field} value={minLevel} type="number" min="0" step="any" required onChange={event => setMinLevel(event.target.value)} /></label>
      <button className={button} disabled={busy}>حفظ بيانات المادة</button>
    </form>}
    {canToggle && <button type="button" disabled={busy} className={button}
      onClick={() => void change({ isActive: !item.isActive })}>{item.isActive ? "تعطيل المادة" : "تفعيل المادة"}</button>}
    {message && <p role="status">{message}</p>}
  </div>;
}

export function InventoryItemOperations({ items, reload }: { items: Item[]; reload: () => Promise<void> }) {
  const session = useSession();
  const legacy = canManageInventory(session?.role);
  const canEdit = staffActionVisible(session, "inventory.items.edit", legacy);
  const canToggle = staffActionVisible(session, "inventory.items.set-active", legacy);
  const canReceiveHere = !legacy && staffActionVisible(session, "inventory.purchases.record", false);
  const canRead = staffActionVisible(session, "inventory.purchase-receipts.view", isAdmin(session?.role));
  const [selected, setSelected] = useState("");
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [readError, setReadError] = useState("");
  const selectedItem = items.find(item => String(item.id) === selected);
  async function read() {
    setReadError(""); setReceipts(null);
    try {
      const response = await fetch("/api/inventory/purchase-receipts", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setReceipts((await response.json()).receipts);
    } catch { setReadError("تعذّر عرض سجل استلام المشتريات."); }
  }
  if (!canEdit && !canToggle && !canReceiveHere && !canRead) return null;
  return <section aria-label="عمليات المخزون" className="my-4 space-y-4 rounded-xl border bg-white p-4 text-sm">
    {(canEdit || canToggle || canReceiveHere) && <label>اختر مادة <select className={field} value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">اختر المادة</option>{items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>}
    {selectedItem && (canEdit || canToggle) && <ItemChanges key={selectedItem.id} item={selectedItem} canEdit={canEdit} canToggle={canToggle} reload={reload} />}
    {selectedItem && canReceiveHere && <ReceivePurchase key={selectedItem.id} item={selectedItem} reload={reload} />}
    {canRead && <div><button type="button" className={button} onClick={() => void read()}>عرض آخر مئة استلام شراء</button>
      {readError && <p role="alert">{readError}</p>}
      {receipts && (receipts.length ? <ul>{receipts.map(receipt => <li key={receipt.movementId} className="border-b p-2">
        {receipt.name} · {receipt.quantity} {receipt.unit} · {new Date(receipt.receivedAt).toLocaleDateString("ar")}
      </li>)}</ul> : <p>لا توجد استلامات شراء مسجّلة.</p>)}</div>}
  </section>;
}
