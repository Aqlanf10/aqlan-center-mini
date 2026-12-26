"use client";

import { useState } from "react";
import { CURRENCIES, CURRENCY_LABEL, formatAmount, type Currency } from "@/lib/money";
import { OpeningBalanceGuidance } from "../LegacyMoneyGuidance";
import { OpeningCorrectionPreview } from "../OpeningCorrectionPreview";
import type { OpeningBalance } from "./patientLedgerTypes";

/**
 * الرصيد الافتتاحي: ما كان على المريض قبل تشغيل النظام.
 *
 * شاشة صغيرة عمدًا وللمدير وحده — تُستعمل أيام إدخال البيانات القديمة ثم لا تكاد
 * تُفتح. والتاريخ حقلٌ لأنه هو ما يُؤرّخ به القيد وعمر الدَّين: «الأول من الشهر»
 * ليس كـ«قبل سنتين» في قائمة المتأخرين.
 */
export function OpeningForm({ patientId, base, busy, canEdit, openings, onSubmit, onClear }: {
  patientId: number;
  base: Currency;
  busy: boolean;
  /** (DAY1) المدير يعدّل ويحذف؛ غيره يضيف لعملةٍ بلا رصيد فقط. */
  canEdit: boolean;
  /** (P1-5ب) الأرصدة القائمة بعملاتها — صفٌّ لكل عملة. */
  openings: OpeningBalance[];
  onSubmit: (body: Record<string, unknown>) => void;
  onClear: (reason: string, currency: Currency) => void;
}) {
  /* (P1-5ب) الرصيد بعملته — قرار المالك: السعودي يبقى سعوديًا والدولار دولارًا. */
  const [currency, setCurrency] = useState<Currency>(openings[0]?.currency ?? base);
  const existing = openings.find((opening) => (opening.currency ?? base) === currency) ?? null;
  const [amount, setAmount] = useState(
    existing ? formatAmount(existing.amountMinor, currency) : "",
  );
  const [asOfDate, setAsOfDate] = useState(existing?.asOfDate ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const chooseCurrency = (next: Currency) => {
    setCurrency(next);
    const found = openings.find((opening) => (opening.currency ?? base) === next) ?? null;
    setAmount(found ? formatAmount(found.amountMinor, next) : "");
    setAsOfDate(found?.asOfDate ?? "");
    setNote(found?.note ?? "");
  };
  /* (P2-5) تعديل رصيدٍ قائم أو حذفه يحتاج سببًا يُحفظ في سجلّه. */
  const [reason, setReason] = useState("");

  return (
    <section className="mb-4 rounded-2xl border border-slate-300 bg-white p-4" aria-label="رصيد افتتاحي">
      <h3 className="mb-1 text-sm font-bold">الرصيد السابق المتبقي</h3>
      <div className="mb-3"><OpeningBalanceGuidance /></div>
      {existing ? (
        <p role="note" className="mb-3 text-[11px] font-semibold leading-5 text-slate-600">
          عند التصحيح، راجع مبلغ البداية فقط. الدفعات المسجّلة داخل البرنامج تُخصم تلقائيًا؛ لا تطرحها مرة أخرى من الرصيد السابق.
        </p>
      ) : null}

      <div className="mb-3 flex flex-wrap gap-2">
        <select value={currency} onChange={(event) => chooseCurrency(event.target.value as Currency)}
          aria-label="عملة الرصيد"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold">
          {CURRENCIES.map((option) => (
            <option key={option} value={option}>{CURRENCY_LABEL[option]}</option>
          ))}
        </select>
        <input value={amount} onChange={(event) => setAmount(event.target.value)}
          placeholder={`المتبقي فقط (${CURRENCY_LABEL[currency]})`} aria-label="المبلغ"
          inputMode="decimal" dir="ltr" autoFocus
          className="min-w-[8rem] flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-base font-bold outline-none focus:border-brand-blue" />
        <input type="date" value={asOfDate} onChange={(event) => setAsOfDate(event.target.value)}
          aria-label="تاريخ الرصيد"
          className="w-44 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm" />
      </div>

      <input value={note} onChange={(event) => setNote(event.target.value)}
        placeholder="ملاحظة (اختياري) — مثل: متبقٍ من تقويم بدأ 2024" aria-label="ملاحظة"
        className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-blue" />

      {existing && !canEdit ? (
        <p className="mb-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-600">
          للمريض رصيدٌ سابق بهذه العملة ({formatAmount(existing.amountMinor, currency)}) — تعديله أو حذفه للمدير.
          اختر عملة أخرى لإضافة رصيدٍ بها.
        </p>
      ) : null}
      {existing && canEdit ? (
        <input value={reason} onChange={(event) => setReason(event.target.value)}
          placeholder="سبب التعديل أو الحذف (مطلوب) — يُحفظ في سجل الرصيد"
          aria-label="سبب التعديل"
          className="mb-3 w-full rounded-xl border border-warning-300 bg-warning-50 px-3 py-2 text-sm outline-none focus:border-brand-blue" />
      ) : null}
      {existing && canEdit ? <OpeningCorrectionPreview key={`${currency}:${amount}`} patientId={patientId} currency={currency} amount={amount} /> : null}

      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => onSubmit({ amount, currency, asOfDate: asOfDate || undefined, note: note.trim() || undefined, reason: reason.trim() || undefined })}
          disabled={busy || !amount.trim() || (existing !== null && (!canEdit || reason.trim().length < 3))}
          className="flex-1 rounded-xl bg-navy-800 py-2.5 text-sm font-extrabold text-white disabled:opacity-50"
        >
          احفظ الرصيد الافتتاحي
        </button>
        {existing && canEdit ? (
          <button onClick={() => onClear(reason.trim(), currency)} disabled={busy || reason.trim().length < 3}
            className="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-bold text-red-700 disabled:opacity-50">
            احذفه
          </button>
        ) : null}
      </div>
    </section>
  );
}
