"use client";

import type { Dispatch, SetStateAction } from "react";
import { type Currency, CURRENCIES, CURRENCY_LABEL, CURRENCY_SHORT, formatAmount } from "@/lib/money";
import type { LabPricingRule } from "@/lib/lab";
import type { PricingFormData } from "./types";

export function NewRateVersionModal({
  editingRule,
  formData,
  setFormData,
  busy,
  onClose,
  onSave,
}: {
  editingRule: LabPricingRule;
  formData: PricingFormData;
  setFormData: Dispatch<SetStateAction<PricingFormData>>;
  busy: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-black text-navy-950">تحديث سعر الخدمة (تسجيل سعر جديد)</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              المختبر: <strong>{editingRule.partyName}</strong> · الخدمة:{" "}
              <strong>{editingRule.serviceName}</strong>
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-navy-900">
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-amber-900">
            <div className="font-bold text-[11px] flex items-center gap-1.5">
              <span>💡</span>
              <span>
                السعر الساري حالياً: {formatAmount(editingRule.costMinor, editingRule.costCurrency)}{" "}
                {CURRENCY_SHORT[editingRule.costCurrency]} (منذ {editingRule.effectiveFrom})
              </span>
            </div>
            <p className="text-[10px] text-amber-800 mt-1">
              إدخال السعر الجديد سيحفظ السعر القديم كما هو لكافة الطلبات السابقة، وسيبدأ تطبيق السعر الجديد فقط للطلبات المرسلة ابتداءً من تاريخ التفعيل المختار أدناه.
            </p>
          </div>

          {/* Price & Currency */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">السعر الجديد *</label>
              <input
                type="number"
                value={formData.cost}
                onChange={(e) => setFormData((prev) => ({ ...prev, cost: e.target.value }))}
                placeholder="المبلغ الجديد"
                min="0"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">العملة</label>
              <select
                value={formData.costCurrency}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, costCurrency: e.target.value as Currency }))
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
              >
                {CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {CURRENCY_LABEL[cur]} ({cur})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Effective From */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              تاريخ سريان وتطبيق السعر الجديد *
            </label>
            <input
              type="date"
              value={formData.effectiveFrom}
              onChange={(e) => setFormData((prev) => ({ ...prev, effectiveFrom: e.target.value }))}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            />
            <span className="text-[10px] text-slate-500">
              الطلبات المنشأة قبل هذا التاريخ ستعتمد السعر القديم تلقائياً
            </span>
          </div>

          {/* Note */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">سبب أو ملاحظة التعديل</label>
            <input
              type="text"
              value={formData.note}
              onChange={(e) => setFormData((prev) => ({ ...prev, note: e.target.value }))}
              placeholder="مثال: زيادة في تكلفة المواد، تسعيرة سنوية جديدة..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={busy}
            className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? "جاري الاعتماد..." : "اعتماد السعر الجديد"}
          </button>
        </div>
      </div>
    </div>
  );
}
