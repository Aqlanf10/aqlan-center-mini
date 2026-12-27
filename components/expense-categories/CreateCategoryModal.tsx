"use client";

import React, { useState } from "react";
import { Icon } from "@/components/Icon";
import { MINOR_UNITS, type Currency } from "@/lib/money";
import type { StandardAccount } from "./types";

// CREATE MODAL COMPONENT
export function CreateCategoryModal({
  standardAccounts,
  groups,
  baseCurrency,
  onClose,
  onCreated,
}: {
  standardAccounts: StandardAccount[];
  groups: string[];
  baseCurrency: Currency;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [group, setGroup] = useState("تشغيلية ومرافق");
  const [customGroup, setCustomGroup] = useState("");
  const [accountCode, setAccountCode] = useState("5502");
  const [monthlyBudget, setMonthlyBudget] = useState("100000");
  const [annualBudget, setAnnualBudget] = useState("1200000");
  const [description, setDescription] = useState("");
  const [autoPostJournal, setAutoPostJournal] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleMonthlyChange = (val: string) => {
    setMonthlyBudget(val);
    const num = Number(val) || 0;
    setAnnualBudget(String(num * 12));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("يرجى إدخال اسم بند المصروف.");
      return;
    }
    if (!accountCode.trim()) {
      setError("يرجى تحديد الحساب المحاسبي المرتبط.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const finalGroup = group === "__custom__" ? customGroup.trim() || "عامة" : group;
      const res = await fetch("/api/finance/expense-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          categoryGroup: finalGroup,
          accountCode: accountCode.trim(),
          monthlyBudgetMinor: Math.round((Number(monthlyBudget) || 0) * MINOR_UNITS[baseCurrency]),
          annualBudgetMinor: Math.round((Number(annualBudget) || 0) * MINOR_UNITS[baseCurrency]),
          budgetCurrency: baseCurrency,
          description: description.trim() || undefined,
          autoPostJournal,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "تعذّر إنشاء البند.");

      onCreated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء حفظ البند.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
      <div className="relative w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-4">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-100 text-teal-700">
              <Icon name="plus" className="h-5 w-5" />
            </span>
            <h3 className="text-base font-bold text-slate-800">إضافة بند مصروف تشغيلي جديد</h3>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <Icon name="close" className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs font-bold text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <label className="block font-bold text-slate-700 mb-1">
              اسم البند التشغيلي <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="مثال: فواتير الكهرباء، صيانة الأجهزة الطبية، خدمات الإنترنت..."
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">المجموعة والتبويب</label>
              <select
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-semibold text-slate-800 focus:border-teal-500 focus:outline-none"
              >
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
                <option value="__custom__">+ مجموعة جديدة...</option>
              </select>
            </div>

            {group === "__custom__" && (
              <div>
                <label className="block font-bold text-slate-700 mb-1">اسم المجموعة الجديدة</label>
                <input
                  type="text"
                  placeholder="مثال: تسويق، تشغيل..."
                  value={customGroup}
                  onChange={(e) => setCustomGroup(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
                />
              </div>
            )}
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              الربط بدليل الحسابات المحاسبي <span className="text-rose-600">*</span>
            </label>
            <select
              value={accountCode}
              onChange={(e) => setAccountCode(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
            >
              {standardAccounts.map((acc) => (
                <option key={acc.code} value={acc.code}>
                  {acc.code} — {acc.name}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-400 mt-1">
              سيتم ترحيل أي سند صرف لهذا البند آلياً إلى هذا الحساب في دفتر اليومية وميزان المراجعة.
            </p>
          </div>

          {/* Auto-posting checkbox */}
          <label className="flex items-start gap-2.5 font-bold text-slate-700 cursor-pointer bg-emerald-50/60 p-3 rounded-xl border border-emerald-200">
            <input
              type="checkbox"
              checked={autoPostJournal}
              onChange={(e) => setAutoPostJournal(e.target.checked)}
              className="h-4 w-4 mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <span className="block text-xs font-bold text-emerald-950">
                ترحيل تلقائي لقيود اليومية في دليل الحسابات
              </span>
              <span className="block text-[11px] font-normal text-emerald-800 mt-0.5">
                توليد قيد يومية متوازن آلياً (مدين: حـ/ المصروف، دائن: حـ/ الصندوق) فور اعتماد السند.
              </span>
            </div>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                الميزانية التقديرية الشهرية ({baseCurrency})
              </label>
              <input
                type="number"
                min="0"
                step="1000"
                value={monthlyBudget}
                onChange={(e) => handleMonthlyChange(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-mono font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                الميزانية السنوية التقديرية ({baseCurrency})
              </label>
              <input
                type="number"
                min="0"
                step="1000"
                value={annualBudget}
                onChange={(e) => setAnnualBudget(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-mono font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">بيان ونطاق استخدام البند</label>
            <textarea
              rows={2}
              placeholder="وصف مختصر لمشتريات وسندات هذا البند..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-slate-800 focus:border-teal-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 px-4 py-2 font-bold text-slate-600 hover:bg-slate-100"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-teal-600 px-5 py-2 font-black text-white hover:bg-teal-700 disabled:opacity-50 shadow-sm"
            >
              {saving ? "جاري الحفظ..." : "إضافة البند"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
