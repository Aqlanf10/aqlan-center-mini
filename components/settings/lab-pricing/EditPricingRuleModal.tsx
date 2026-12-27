"use client";

import type { Dispatch, SetStateAction } from "react";
import { type Currency, CURRENCIES, CURRENCY_LABEL } from "@/lib/money";
import type { LabPricingRule } from "@/lib/lab";
import type { PricingFormData } from "./types";

export function EditPricingRuleModal({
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
          <h3 className="text-sm font-black text-navy-950">تعديل بيانات قاعدة التسعير</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-navy-900">
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          <div className="rounded-xl bg-slate-50 p-3 text-slate-700">
            <div className="font-bold text-xs">{editingRule.partyName}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">{editingRule.serviceName}</div>
          </div>

          {/* Price & Currency */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">المبلغ / التكلفة *</label>
              <input
                type="number"
                value={formData.cost}
                onChange={(e) => setFormData((prev) => ({ ...prev, cost: e.target.value }))}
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

          {/* Effective Dates */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">تاريخ بدء السريان</label>
              <input
                type="date"
                value={formData.effectiveFrom}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, effectiveFrom: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">تاريخ انتهاء السريان</label>
              <input
                type="date"
                value={formData.effectiveTo}
                onChange={(e) => setFormData((prev) => ({ ...prev, effectiveTo: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {/* Note */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">ملاحظات</label>
            <input
              type="text"
              value={formData.note}
              onChange={(e) => setFormData((prev) => ({ ...prev, note: e.target.value }))}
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
            className="rounded-xl bg-brand-blue px-5 py-2 text-xs font-black text-white hover:bg-brand-blue/90 disabled:opacity-50"
          >
            {busy ? "جاري التعديل..." : "حفظ التعديلات"}
          </button>
        </div>
      </div>
    </div>
  );
}
