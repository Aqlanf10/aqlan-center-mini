"use client";

import React, { useState } from "react";
import { Icon } from "@/components/Icon";
import { MINOR_UNITS, type Currency } from "@/lib/money";
import type { ExpenseCategoryDTO } from "@/lib/db";
import type { StandardAccount } from "./types";

// EDIT MODAL COMPONENT
export function EditCategoryModal({
  category,
  standardAccounts,
  baseCurrency,
  onClose,
  onUpdated,
}: {
  category: ExpenseCategoryDTO;
  standardAccounts: StandardAccount[];
  groups: string[];
  baseCurrency: Currency;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [name, setName] = useState(category.name);
  const [group, setGroup] = useState(category.categoryGroup);
  const [accountCode, setAccountCode] = useState(category.accountCode);
  const [monthlyBudget, setMonthlyBudget] = useState(
    String(category.monthlyBudgetMinor / MINOR_UNITS[baseCurrency]),
  );
  const [annualBudget, setAnnualBudget] = useState(
    String(category.annualBudgetMinor / MINOR_UNITS[baseCurrency]),
  );
  const [description, setDescription] = useState(category.description || "");
  const [isActive, setIsActive] = useState(category.isActive);
  const [autoPostJournal, setAutoPostJournal] = useState(category.autoPostJournal !== false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/finance/expense-categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: category.id,
          name: name.trim(),
          categoryGroup: group.trim(),
          accountCode: accountCode.trim(),
          monthlyBudgetMinor: Math.round((Number(monthlyBudget) || 0) * MINOR_UNITS[baseCurrency]),
          annualBudgetMinor: Math.round((Number(annualBudget) || 0) * MINOR_UNITS[baseCurrency]),
          description: description.trim() || null,
          isActive,
          autoPostJournal,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "تعذّر حفظ التعديلات.");

      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء حفظ التعديلات.");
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
              <Icon name="edit" className="h-5 w-5" />
            </span>
            <h3 className="text-base font-bold text-slate-800">تعديل بند المصروف: {category.name}</h3>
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
            <label className="block font-bold text-slate-700 mb-1">اسم البند</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">المجموعة</label>
              <input
                type="text"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-semibold text-slate-800 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">الحساب المحاسبي</label>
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
            </div>
          </div>

          {/* Auto-posting checkbox in edit modal */}
          <label className="flex items-start gap-2.5 font-bold text-slate-700 cursor-pointer bg-emerald-50/60 p-3 rounded-xl border border-emerald-200">
            <input
              type="checkbox"
              checked={autoPostJournal}
              onChange={(e) => setAutoPostJournal(e.target.checked)}
              className="h-4 w-4 mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <span className="block text-xs font-bold text-emerald-950">
                ترحيل تلقائي لقيود اليومية العامة
              </span>
              <span className="block text-[11px] font-normal text-emerald-800 mt-0.5">
                توليد قيد اليومية تلقائياً وترحيله لدفتر اليومية والأستاذ العام وميزان المراجعة فور تسجيل الصرف.
              </span>
            </div>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                الميزانية الشهرية ({baseCurrency})
              </label>
              <input
                type="number"
                min="0"
                step="1000"
                value={monthlyBudget}
                onChange={(e) => setMonthlyBudget(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white p-2.5 font-mono font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                الميزانية السنوية ({baseCurrency})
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
            <label className="block font-bold text-slate-700 mb-1">الوصف والملاحظات</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-slate-800 focus:border-teal-500 focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-4 w-4 rounded text-teal-600 focus:ring-teal-500"
            />
            <span>البند نشط ويظهر في قائمة تسجيل المصروفات</span>
          </label>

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
              {saving ? "جاري الحفظ..." : "حفظ التعديلات"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
