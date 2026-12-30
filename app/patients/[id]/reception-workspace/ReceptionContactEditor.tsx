"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { ReceptionSummaryPatient } from "@/app/api/patients/[id]/reception-read";
import { btnNavy } from "./styles";

/* ─────────────────────────── محرر بيانات التواصل الإدارية ─────────────────────────── */

export function ReceptionContactEditor({
  patient,
  onSaved,
  onForbidden,
}: {
  patient: Pick<ReceptionSummaryPatient, "id" | "phone">;
  onSaved: () => void;
  onForbidden?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState(patient.phone ?? "");
  const [address, setAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    setPhone(patient.phone ?? "");
  }, [patient.id, patient.phone]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const nextPhone = phone.trim();
    const nextAddress = address.trim();
    const payload: Record<string, string> = {};
    if (nextPhone !== (patient.phone ?? "").trim()) payload.phone = nextPhone;
    if (nextAddress) payload.address = nextAddress;
    if (!Object.keys(payload).length) {
      setNotice("لم يتم تغيير أي حقل.");
      setIsError(false);
      return;
    }
    setBusy(true);
    setNotice("");
    setIsError(false);
    try {
      const response = await fetch(`/api/patients/${patient.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 403) onForbidden?.();
        setIsError(true);
        setNotice(typeof data?.message === "string" ? data.message : "تعذّر حفظ بيانات التواصل.");
        return;
      }
      setAddress("");
      setIsError(false);
      setNotice("حُفظت بيانات التواصل الإدارية.");
      onSaved();
    } catch {
      setIsError(true);
      setNotice("تعذّر الاتصال — أعد المحاولة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="تعديل بيانات التواصل الإدارية"
      data-testid="reception-edit-contact-form"
      className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
      onSubmit={save}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-black text-navy-900">تعديل بيانات التواصل الإدارية</h3>
        <span className="text-[11px] font-semibold text-slate-500">الهاتف والعنوان فقط — السجل الطبي محجوب دائمًا</span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>رقم الهاتف</span>
          <input
            type="text"
            dir="ltr"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={busy}
            maxLength={32}
            className="block min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-navy-900"
          />
        </label>
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>العنوان (اختياري)</span>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            disabled={busy}
            maxLength={200}
            placeholder="اتركه فارغًا للإبقاء على العنوان الحالي"
            className="block min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-navy-900"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" data-testid="reception-edit-contact-btn" className={btnNavy} disabled={busy}>
          {busy ? "جارٍ الحفظ…" : "حفظ بيانات التواصل"}
        </button>
        {notice && (
          <p
            role="status"
            className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
              isError ? "bg-danger-50 text-danger-900" : "bg-success-50 text-success-900"
            }`}
          >
            {notice}
          </p>
        )}
      </div>
    </form>
  );
}
