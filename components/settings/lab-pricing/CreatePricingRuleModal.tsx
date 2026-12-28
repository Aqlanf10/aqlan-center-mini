"use client";

import type { Dispatch, SetStateAction } from "react";
import { type Currency, CURRENCIES, CURRENCY_LABEL, formatAmount, parseAmount } from "@/lib/money";
import {
  type LabService,
  type LabServiceCategory,
  LAB_SERVICE_CATEGORY_META,
  LAB_TOOTH_SCOPE_META,
} from "@/lib/lab";
import {
  SERVICE_CATEGORY_OPTGROUPS,
  getFirstDayOfCurrentMonth,
  getFirstDayOfNextMonth,
} from "./helpers";
import type { Laboratory, PricingFormData } from "./types";

export function CreatePricingRuleModal({
  formData,
  setFormData,
  services,
  laboratories,
  groupedServicesByCategory,
  today,
  busy,
  onClose,
  onSave,
}: {
  formData: PricingFormData;
  setFormData: Dispatch<SetStateAction<PricingFormData>>;
  services: LabService[];
  laboratories: Laboratory[];
  groupedServicesByCategory: Record<LabServiceCategory, LabService[]>;
  today: string;
  busy: boolean;
  onClose: () => void;
  onSave: () => void;
}) {
  const selectedSvc = services.find((s) => String(s.id) === formData.labServiceId);
  const selectedLab = laboratories.find((l) => String(l.id) === formData.partyId);
  const costNum = Number(formData.cost);
  const isValidCost = !isNaN(costNum) && costNum >= 0 && formData.cost.trim() !== "";
  const svcCatMeta = selectedSvc ? LAB_SERVICE_CATEGORY_META[selectedSvc.category] : null;
  const svcScopeMeta = selectedSvc ? LAB_TOOTH_SCOPE_META[selectedSvc.toothScope] : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="my-8 w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-blue/10 text-brand-blue font-black text-sm">
              🏷️
            </div>
            <div>
              <h3 className="text-sm font-black text-navy-950">إضافة قاعدة تسعير جديدة</h3>
              <p className="text-[11px] text-slate-500">
                تحديد سعر خدمة سنية لمعمل محدد مع تاريخ بدء السريان والعملة
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-navy-900"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          {/* Lab Picker */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block font-bold text-slate-700">المختبر أو المعمل السني *</label>
              {selectedLab && (
                <span className="text-[10px] text-slate-500 font-semibold">
                  مدة التسليم المعتادة: {selectedLab.deliveryDays} أيام
                </span>
              )}
            </div>
            <select
              value={formData.partyId}
              onChange={(e) => {
                const partyId = e.target.value;
                const lab = laboratories.find((l) => l.id === Number(partyId));
                setFormData((prev) => ({
                  ...prev,
                  partyId,
                  costCurrency: lab ? lab.currency : prev.costCurrency,
                }));
              }}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            >
              <option value="">-- اختر المختبر من القائمة المتاحة --</option>
              {laboratories.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.name} — العملة الافتراضية: ({CURRENCY_LABEL[lab.currency]}){" "}
                  {!lab.isActive ? " [غير نشط]" : ""}
                </option>
              ))}
            </select>
          </div>

          {/* Service Picker (Categorized by Dental Specialty) */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              الخدمة السنية من الدليل المتاح *
            </label>
            <select
              value={formData.labServiceId}
              onChange={(e) => setFormData((prev) => ({ ...prev, labServiceId: e.target.value }))}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            >
              <option value="">-- اختر الخدمة السنية من الدليل المتاح --</option>

              {SERVICE_CATEGORY_OPTGROUPS.map(({ key, label }) => {
                const list = groupedServicesByCategory[key];
                if (list.length === 0) return null;
                return (
                  <optgroup key={key} label={label}>
                    {list.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} {svc.code ? `[#${svc.code}]` : ""} — (
                        {LAB_TOOTH_SCOPE_META[svc.toothScope]?.shortLabel})
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>

            {/* Selected Service Quick Specifications Card */}
            {selectedSvc && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50 p-2.5">
                <span className="font-bold text-navy-950">{selectedSvc.name}</span>
                {selectedSvc.code && (
                  <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 font-bold">
                    #{selectedSvc.code}
                  </span>
                )}
                {svcCatMeta && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${svcCatMeta.bg} ${svcCatMeta.text}`}
                  >
                    {svcCatMeta.label}
                  </span>
                )}
                {svcScopeMeta && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${svcScopeMeta.badgeBg}`}
                  >
                    {svcScopeMeta.label}
                  </span>
                )}
                <span className="text-[10px] text-slate-500 font-semibold">
                  ⏱️ مدة الإنجاز القياسية: {selectedSvc.defaultDays} أيام
                </span>
              </div>
            )}
          </div>

          {/* Price (Amount) & Currency */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">سعر التكلفة (المبلغ) *</label>
              <input
                type="number"
                value={formData.cost}
                onChange={(e) => setFormData((prev) => ({ ...prev, cost: e.target.value }))}
                placeholder="مثال: 15000"
                min="0"
                step="any"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs font-bold text-navy-950 focus:border-brand-blue focus:bg-white focus:outline-none"
              />
              {isValidCost && parseAmount(formData.cost, formData.costCurrency) !== null && (
                <div className="mt-1 text-[11px] font-bold text-emerald-700 font-mono">
                  القيمة:{" "}
                  {formatAmount(
                    parseAmount(formData.cost, formData.costCurrency) ?? 0,
                    formData.costCurrency,
                  )}{" "}
                  {CURRENCY_LABEL[formData.costCurrency]}
                </div>
              )}
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">العملة *</label>
              <select
                value={formData.costCurrency}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, costCurrency: e.target.value as Currency }))
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
              >
                {CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {CURRENCY_LABEL[cur]} ({cur})
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-slate-500 block mt-1">
                العملة المعتمدة لمحاسبة المختبر على هذا البند
              </span>
            </div>
          </div>

          {/* Effective Dates (تاريخ السريان) */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800 flex items-center gap-1.5">
                <span>📅</span>
                <span>فترة سريان السعر</span>
              </span>
              {/* Quick Date Presets */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setFormData((p) => ({ ...p, effectiveFrom: today }))}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-navy-900 hover:bg-slate-100"
                >
                  اليوم
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFormData((p) => ({ ...p, effectiveFrom: getFirstDayOfCurrentMonth() }))
                  }
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-navy-900 hover:bg-slate-100"
                >
                  أول الشهر
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFormData((p) => ({ ...p, effectiveFrom: getFirstDayOfNextMonth() }))
                  }
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-navy-900 hover:bg-slate-100"
                >
                  الشهر القادم
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  تاريخ بدء السريان (سارٍ من) *
                </label>
                <input
                  type="date"
                  value={formData.effectiveFrom}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, effectiveFrom: e.target.value }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:outline-none"
                />
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  الطلبات المرسلة ابتداءً من هذا التاريخ ستعتمد هذا السعر
                </span>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  تاريخ الانتهاء (اختياري)
                </label>
                <input
                  type="date"
                  value={formData.effectiveTo}
                  onChange={(e) =>
                    setFormData((prev) => ({ ...prev, effectiveTo: e.target.value }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-xs text-navy-900 focus:border-brand-blue focus:outline-none"
                />
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  اتركه فارغاً ليستمر السعر سارياً بلا نهاية
                </span>
              </div>
            </div>

            {/* Auto close previous rule option */}
            <label className="flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.closePreviousRule}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, closePreviousRule: e.target.checked }))
                }
                className="rounded text-brand-blue"
              />
              <span className="text-xs text-slate-700">
                إغلاق السعر السابق تلقائياً بتاريخ اليوم السابق لمنع تداخل الفترات والحفاظ على سجل الأسعار التاريخية
              </span>
            </label>
          </div>

          {/* Note */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">ملاحظات وشروط الاتفاقية</label>
            <input
              type="text"
              value={formData.note}
              onChange={(e) => setFormData((prev) => ({ ...prev, note: e.target.value }))}
              placeholder="مثال: خصم كميات، يشمل الطبعة الرقمية، ضمان 5 سنوات..."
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
            className="rounded-xl bg-brand-blue px-5 py-2 text-xs font-black text-white shadow-xs hover:bg-brand-blue/90 disabled:opacity-50"
          >
            {busy ? "جاري الحفظ..." : "حفظ وتفعيل قاعدة التسعير"}
          </button>
        </div>
      </div>
    </div>
  );
}
