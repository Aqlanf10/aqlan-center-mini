"use client";

import { useEffect, useState } from "react";
import { useInventoryIssueRequest } from "@/lib/inventory-issue-request";

interface Site {
  branch_key: string;
  label: string;
  store_id: string;
  transit_id: string;
}
interface Grant {
  branch_key: string;
  can_send: boolean;
  can_receive: boolean;
}
interface Shipment {
  transfer_id: string;
  source_branch: string;
  destination_branch: string;
  qty: string;
  accepted: string;
  returned: string;
  in_transit: string;
}
interface View {
  manager: boolean;
  aggregate: boolean;
  grants: Grant[];
  sites: Site[];
  destinations: { branch_key: string; label: string }[];
  shipments: Shipment[];
  positions: { lot_id: string; location_id: string; qty: string }[];
  lots: { id: string; lot_code: string | null }[];
}

export function BranchStockTransfer({ itemId, onChange }: { itemId: number; onChange: () => void }) {
  const [data, setData] = useState<View | null>(null),
    [revision, setRevision] = useState(0);
  const [command, setCommand] = useState(""),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [lot, setLot] = useState("");
  const [quantity, setQuantity] = useState(""),
    [returned, setReturned] = useState("0"),
    [shipment, setShipment] = useState("");
  const [branch, setBranch] = useState(""),
    [name, setName] = useState(""),
    [store, setStore] = useState(""),
    [storeName, setStoreName] = useState("");
  const [transit, setTransit] = useState(""),
    [transitName, setTransitName] = useState(""),
    [user, setUser] = useState("");
  const [send, setSend] = useState(false),
    [receive, setReceive] = useState(false),
    [reason, setReason] = useState("");
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const attempt = useInventoryIssueRequest();
  useEffect(() => {
    let live = true;
    fetch(`/api/inventory/${itemId}/stock?view=branches`, { cache: "no-store" })
      .then(async (response) => {
        if (response.ok && live) {
          const view: View = await response.json();
          if (live) setData(view);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [itemId, revision]);
  if (!data || (!data.manager && !data.aggregate && !data.grants.some((g) => g.can_send || g.can_receive)))
    return null;
  const sendSites = data.sites.filter((s) => data.grants.some((g) => g.branch_key === s.branch_key && g.can_send));
  const receivable = data.shipments.filter(
    (s) =>
      Number(s.in_transit) > 0 && data.grants.some((g) => g.branch_key === s.destination_branch && g.can_receive),
  );
  const lots = data.lots.filter((l) =>
    data.positions.some(
      (p) =>
        p.lot_id === l.id &&
        p.location_id === sendSites.find((s) => s.branch_key === from)?.store_id &&
        Number(p.qty) > 0,
    ),
  );
  const field = (label: string, value: string, update: (v: string) => void) => (
    <label className="grid gap-1">
      {label}
      <input required value={value} onChange={(e) => update(e.target.value)} className="rounded border p-1" />
    </label>
  );
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const details =
      command === "branch.register"
        ? {
            branchKey: branch,
            label: name,
            storeId: store,
            storeLabel: storeName,
            transitId: transit,
            transitLabel: transitName,
          }
        : command === "branch.assign"
          ? { branchKey: branch, userId: Number(user), canSend: send, canReceive: receive }
          : command === "branch.dispatch"
            ? { sourceBranch: from, destinationBranch: to, lotId: lot, quantity }
            : { transferId: shipment, acceptedQuantity: quantity, returnedQuantity: returned };
    const payload = { command, reason, ...details };
    setBusy(true);
    try {
      const response = await fetch(`/api/inventory/${itemId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, id: attempt.forInput([itemId, payload]) }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message);
        return;
      }
      attempt.complete();
      setMessage(result.inTransit != null ? `المتبقي في النقل ${result.inTransit}` : "تم توثيق العملية.");
      setRevision((v) => v + 1);
      setReason("");
      setCommand("");
      onChange();
    } catch {
      setMessage("تعذر تأكيد النتيجة. أعد المحاولة بنفس البيانات.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-xl border p-3">
      <summary className="cursor-pointer font-bold">تحويل مخزون الفروع</summary>
      <form onSubmit={save} className="mt-2 grid gap-2">
        <label>
          عملية الفرع{" "}
          <select required value={command} onChange={(e) => setCommand(e.target.value)}>
            <option value="">اختر العملية</option>
            {data.manager && (
              <>
                <option value="branch.register">تسجيل فرع ومواقعه</option>
                <option value="branch.assign">تفويض موظف في فرع</option>
              </>
            )}
            {sendSites.length > 0 && <option value="branch.dispatch">إرسال دفعة</option>}
            {receivable.length > 0 && <option value="branch.receive">تسجيل الاستلام أو فرق النقل</option>}
          </select>
        </label>
        {command === "branch.register" && (
          <div className="grid gap-2 sm:grid-cols-2">
            {field("رمز الفرع المعتمد", branch, setBranch)}
            {field("اسم الفرع", name, setName)}
            {field("رمز مخزن الفرع", store, setStore)}
            {field("اسم مخزن الفرع", storeName, setStoreName)}
            {field("رمز موقع النقل", transit, setTransit)}
            {field("اسم موقع النقل", transitName, setTransitName)}
          </div>
        )}
        {command === "branch.assign" && (
          <>
            <label>
              الفرع{" "}
              <select required value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">اختر الفرع</option>
                {data.destinations.map((site) => (
                  <option key={site.branch_key} value={site.branch_key}>
                    {site.label}
                  </option>
                ))}
              </select>
            </label>
            {field("رقم حساب الموظف", user, setUser)}
            <label>
              <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> مخول بالإرسال
            </label>
            <label>
              <input type="checkbox" checked={receive} onChange={(e) => setReceive(e.target.checked)} /> مخول
              بالاستلام
            </label>
          </>
        )}
        {command === "branch.dispatch" && (
          <>
            <label>
              الفرع المصدر{" "}
              <select
                required
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setLot("");
                }}
              >
                <option value="">اختر المصدر</option>
                {sendSites.map((s) => (
                  <option value={s.branch_key} key={s.branch_key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              الفرع المستقبل{" "}
              <select required value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">اختر الوجهة</option>
                {data.destinations
                  .filter((s) => s.branch_key !== from)
                  .map((s) => (
                    <option value={s.branch_key} key={s.branch_key}>
                      {s.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              دفعة التحويل{" "}
              <select required value={lot} onChange={(e) => setLot(e.target.value)}>
                <option value="">اختر الدفعة</option>
                {lots.map((l) => (
                  <option value={l.id} key={l.id}>
                    {l.lot_code ?? l.id}
                  </option>
                ))}
              </select>
            </label>
            {field("الكمية المرسلة", quantity, setQuantity)}
          </>
        )}
        {command === "branch.receive" && (
          <>
            <label>
              مستند التحويل{" "}
              <select required value={shipment} onChange={(e) => setShipment(e.target.value)}>
                <option value="">اختر التحويل</option>
                {receivable.map((s) => (
                  <option key={s.transfer_id} value={s.transfer_id}>
                    {s.transfer_id} · المتبقي {s.in_transit}
                  </option>
                ))}
              </select>
            </label>
            {field("الكمية المقبولة", quantity, setQuantity)}
            {field("الكمية المعادة للمصدر", returned, setReturned)}
          </>
        )}
        {command && (
          <>
            {field("سبب عملية الفرع", reason, setReason)}
            <button disabled={busy} type="submit">
              تسجيل عملية الفرع
            </button>
          </>
        )}
        {message && <p role="status">{message}</p>}
      </form>
      {data.shipments.length > 0 && (
        <table className="mt-3 text-sm">
          <thead>
            <tr>
              <th>المصدر</th>
              <th>الوجهة</th>
              <th>المرسل</th>
              <th>المستلم</th>
              <th>المعاد</th>
              <th>قيد النقل</th>
            </tr>
          </thead>
          <tbody>
            {data.shipments.map((s) => (
              <tr key={s.transfer_id}>
                <td>{s.source_branch}</td>
                <td>{s.destination_branch}</td>
                <td>{s.qty}</td>
                <td>{s.accepted}</td>
                <td>{s.returned}</td>
                <td>{s.in_transit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
