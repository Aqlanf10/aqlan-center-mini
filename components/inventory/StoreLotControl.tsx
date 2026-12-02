"use client";

import { useEffect, useRef, useState } from "react";
type View = {
  lots: { id: string; lot_code: string | null; recalled: boolean; expiry_date: string | null }[];
  locations: { id: string; label: string }[];
  balances: { lot_id: string; location_id: string; qty: string }[];
  movements: {
    movement_id: number;
    lot_id: string;
    qty: string;
    kind: string;
    patient_id: number | null;
    visit_id: number | null;
  }[];
  historicalTraceIncomplete: boolean;
  canTrace: boolean;
  canDecompose: boolean;
  canCount: boolean;
  canIssue: boolean;
  canApproveWaste: boolean;
};

export function StoreLotControl({ itemId, onMovement }: { itemId: number; onMovement: () => void }) {
  const [data, setData] = useState<View | null>(null);
  const [revision, setRevision] = useState(0),
    [lot, setLot] = useState(""),
    [place, setPlace] = useState("");
  const [note, setNote] = useState(""),
    [qty, setQty] = useState(""),
    [command, setCommand] = useState("");
  const [documentId, setDocumentId] = useState(""),
    [message, setMessage] = useState("");
  const [packageRef, setPackageRef] = useState("");
  const [parts, setParts] = useState([
    { itemId: "", unitVersion: "", quantity: "", valueMinor: "", lotCode: "", expiryDate: "" },
  ]);
  const inFlight = useRef(false);
  useEffect(() => {
    let active = true;
    fetch(`/api/inventory/${itemId}/stock`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const view = (await response.json()) as View;
        if (active) setData(view);
      })
      .catch(() => {
        if (active) setMessage("تعذّر تحميل دفعات المخزون.");
      });
    return () => {
      active = false;
    };
  }, [itemId, revision]);
  if (!data?.lots.length) return null;
  const available = data.balances.filter((row) => row.lot_id === lot && Number(row.qty) > 0);
  const commands = [
    ...(data.canIssue ? [["package.open", "فتح عبوة دون استهلاك"]] : []),
    ...(data.canDecompose ? [["kit.decompose", "تفكيك طقم مفتوح"]] : []),
    ...(data.canCount
      ? [
          ["count.open", "بدء جرد الدفعة"],
          ["count.finish", "تثبيت نتيجة الجرد"],
        ]
      : []),
    ...(data.canTrace ? [["recall", "استدعاء الدفعة"]] : []),
    ...(data.canApproveWaste ? [["waste.approve", "اعتماد إتلاف الدفعة"]] : []),
    ...(data.canIssue ? [["waste.execute", "تنفيذ إتلاف معتمد"]] : []),
  ];
  async function post(event: React.FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const id = documentId || crypto.randomUUID();
      setDocumentId(id);
      const result = await fetch(`/api/inventory/${itemId}/stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command,
          id,
          lotId: lot,
          locationId: place,
          quantity: qty,
          reason: note,
          packageRef,
          ...(command === "kit.decompose"
            ? {
                components: parts.map((row) => ({
                  ...row,
                  itemId: Number(row.itemId),
                  unitVersion: Number(row.unitVersion),
                  valueMinor: Number(row.valueMinor),
                })),
              }
            : {}),
        }),
      });
      const body = await result.json();
      if (!result.ok) {
        setMessage(body.message);
        return;
      }
      setMessage(
        command === "package.open"
          ? `تم فتح العبوة دون خصم. مرجع الفتح ${id}`
          : command === "count.open"
            ? `بدأ العد عند ${body.baseline}. مرجع الجرد ${id}`
            : command === "waste.approve"
              ? `اعتماد الإتلاف ${id}`
              : "تم تسجيل العملية.",
      );
      if (command === "count.open") setCommand("count.finish");
      else {
        setCommand("");
        if (command !== "waste.approve") setDocumentId("");
      }
      setRevision((v) => v + 1);
      onMovement();
    } catch {
      setMessage("تعذر تأكيد النتيجة. أعد المحاولة بنفس المستند.");
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <details className="space-y-3 rounded-xl border border-slate-200 p-3">
      <summary className="cursor-pointer font-bold">تتبع دفعات المخزن والجرد والإتلاف</summary>
      <form className="grid gap-2" onSubmit={post}>
        <label>
          الدفعة{" "}
          <select
            required
            value={lot}
            onChange={(e) => {
              setLot(e.target.value);
              setPlace("");
              setDocumentId("");
            }}
          >
            <option value="">اختر الدفعة</option>
            {data.lots.map((row) => (
              <option key={row.id} value={row.id}>
                {row.lot_code ?? row.id} · {row.expiry_date ?? "دون تاريخ"} {row.recalled ? "· مستدعاة" : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          موقع المخزن{" "}
          <select
            required
            value={place}
            onChange={(e) => {
              setPlace(e.target.value);
              setDocumentId("");
            }}
          >
            <option value="">اختر الموقع</option>
            {data.locations
              .filter((row) =>
                data.balances.some((balance) => balance.lot_id === lot && balance.location_id === row.id),
              )
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.label} · {available.find((balance) => balance.location_id === row.id)?.qty ?? 0}
                </option>
              ))}
          </select>
        </label>
        <label>
          العملية{" "}
          <select
            required
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              setDocumentId("");
            }}
          >
            <option value="">اختر العملية</option>
            {commands.map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {["count.finish", "waste.execute", "kit.decompose"].includes(command) && (
          <label>
            مرجع المستند <input required value={documentId} onChange={(e) => setDocumentId(e.target.value)} />
          </label>
        )}
        {["count.finish", "waste.approve", "waste.execute", "package.open", "kit.decompose"].includes(command) && (
          <label>
            الكمية <input required inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
        )}
        {["package.open", "kit.decompose"].includes(command) && (
          <label>
            مرجع العبوة الفعلية{" "}
            <input required maxLength={120} value={packageRef} onChange={(e) => setPackageRef(e.target.value)} />
          </label>
        )}
        {command === "kit.decompose" && (
          <fieldset>
            <legend>المكونات المثبتة للعبوة</legend>
            {parts.map((part, index) => (
              <div key={index} className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    ["itemId", "رقم صنف المكوّن"],
                    ["unitVersion", "إصدار وحدة المكوّن"],
                    ["quantity", "عدد القطع"],
                    ["valueMinor", "حصة القيمة بأصغر وحدة من الريال اليمني"],
                    ["lotCode", "رمز دفعة المكوّن"],
                    ["expiryDate", "صلاحية المكوّن"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      required
                      type={key === "expiryDate" ? "date" : "text"}
                      value={part[key]}
                      onChange={(e) =>
                        setParts((rows) =>
                          rows.map((row, i) => (i === index ? { ...row, [key]: e.target.value } : row)),
                        )
                      }
                    />
                  </label>
                ))}
                <button type="button" onClick={() => setParts((rows) => rows.filter((_, i) => i !== index))}>
                  حذف المكوّن
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setParts((rows) => [
                  ...rows,
                  { itemId: "", unitVersion: "", quantity: "", valueMinor: "", lotCode: "", expiryDate: "" },
                ])
              }
            >
              إضافة مكوّن
            </button>
          </fieldset>
        )}
        {command && command !== "count.open" && (
          <label>
            سبب العملية <input required maxLength={1200} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        )}
        <button type="submit" disabled={!lot || !place || !command}>
          حفظ عملية الدفعة
        </button>
        {message && <p role="status">{message}</p>}
      </form>
      {data.canTrace && lot && (
        <div>
          <p>سجل الحركة المثبت للدفعة</p>
          <ul>
            {data.movements
              .filter((row) => row.lot_id === lot)
              .map((row) => (
                <li key={row.movement_id}>
                  #{row.movement_id} · {row.kind} · {row.qty}
                  {row.visit_id ? ` · زيارة #${row.visit_id}` : ""}
                </li>
              ))}
          </ul>
          {data.historicalTraceIncomplete && <p>لا تتوفر بيانات دفعة كاملة لبعض الحركات التاريخية.</p>}
        </div>
      )}
    </details>
  );
}
