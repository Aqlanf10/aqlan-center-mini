"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

interface TrashPreview {
  id: number; label: string; version: string; eligible: boolean; message: string | null;
}
interface TrashItem {
  trashId: string; entityId: number; entityLabel: string; expiresAt: string; restoredAt: string | null;
}

export function OwnerContractTrashPanel({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [entityKind, setEntityKind] = useState<"hr_contract" | "hr_staff">("hr_contract");
  const [id, setId] = useState("");
  const [preview, setPreview] = useState<TrashPreview | null>(null);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);

  useEffect(() => () => { current.current?.abort(); }, []);
  const request = async (body?: object) => {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/owner/hr-trash", {
        cache: "no-store", signal: controller.signal,
        ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(result.message || "تعذّر التحقق من السلة.");
      if (!body) setTrash(result.items);
      else if ("operation" in body && body.operation === "preview") setPreview(result);
      else {
        const saved = result as TrashItem;
        setTrash(items => [saved, ...items.filter(item => item.trashId !== saved.trashId)]);
        setPreview(null);
        setReason("");
        setMessage(saved.restoredAt ? "استُعيدت المسودة برقمها الأصلي." : "نُقلت المسودة إلى السلة دون حذف نهائي.");
        onChange();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "تعذّر تنفيذ الإجراء.");
    } finally {
      if (current.current === controller) current.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const inspect = (event: FormEvent) => {
    event.preventDefault();
    const entityId = Number(id);
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(entityId)) return;
    setPreview(null);
    void request({ operation: "preview", entityKind, entityId });
  };
  const button = "rounded-lg border border-slate-300 px-3 py-2 font-bold disabled:opacity-50";

  return <section className="mb-4 w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white p-3 text-sm" dir="rtl" aria-label="سلة الموارد البشرية">
    <button type="button" className={button} aria-expanded={open} disabled={busy} onClick={() => {
      setOpen(!open);
      if (!open) void request();
    }}>سلة الموارد البشرية للمالك</button>
    {open && <>
      <p className="my-2 text-slate-600">يمكن استعادة المسودة خلال ٣٠ يومًا. لا يُحذف أي عقد نهائيًا.</p>
      <form className="grid min-w-0 grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={inspect}>
        <label className="grid min-w-0 gap-1">نوع السجل
          <select value={entityKind} disabled={busy} className="w-full min-w-0 rounded-lg border p-2" onChange={event => {
            setEntityKind(event.target.value === "hr_staff" ? "hr_staff" : "hr_contract"); setId(""); setPreview(null);
          }}>
            <option value="hr_contract">مسودة عقد</option>
            <option value="hr_staff">ملف موظف (معاينة فقط)</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1">معرّف السجل
          <input value={id} onChange={event => { setId(event.target.value); setPreview(null); }} inputMode="numeric"
            required disabled={busy} className="w-full min-w-0 max-w-full rounded-lg border p-2" />
        </label>
        <button className={button} disabled={busy}>معاينة الأثر</button>
      </form>
      {preview && <p className="my-2 [overflow-wrap:anywhere]">{preview.label} · {preview.eligible ? "مسودة قابلة للنقل" : preview.message}</p>}
      <label className="my-2 grid min-w-0 gap-1">سبب النقل أو الاستعادة
        <input value={reason} onChange={event => setReason(event.target.value)} maxLength={240} disabled={busy}
          className="w-full min-w-0 max-w-md rounded-lg border p-2" />
      </label>
      {preview?.eligible && <button type="button" className={button} disabled={busy || !reason.trim()} onClick={() => void request({
        operation: "trash", entityKind: "hr_contract", entityId: preview.id, version: preview.version, reason,
      })}>نقل المسودة إلى السلة</button>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {message && <p role="status">{message}</p>}
      <ul className="my-2 divide-y">
        {trash.map(item => <li key={item.trashId} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">{item.entityLabel} · <bdi>{item.entityId}</bdi></span>
          {item.restoredAt ? <span>مستعادة</span> : Date.parse(item.expiresAt) > Date.now() ?
            <button type="button" className={button} disabled={busy || !reason.trim()} onClick={() => void request({
              operation: "restore", trashId: item.trashId, reason,
            })}>استعادة المسودة</button> : <span>انتهت مدة الاستعادة</span>}
        </li>)}
      </ul>
    </>}
  </section>;
}
