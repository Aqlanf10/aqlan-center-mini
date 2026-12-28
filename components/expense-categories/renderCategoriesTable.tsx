import React from "react";
import { Icon } from "@/components/Icon";
import { formatMoney, MINOR_UNITS, type Currency } from "@/lib/money";
import type { ExpenseCategoryDTO } from "@/lib/db";
import { getEffectiveCategory } from "./helpers";
import type {
  EffectiveExpenseCategory,
  ExpenseCategoryDraftEdit,
  ExpenseCategoryDraftField,
  StandardAccount,
} from "./types";

function renderVarianceCell(cat: EffectiveExpenseCategory) {
  if (cat.monthlyBudgetMinor === 0 && cat.actualSpentMinor === 0) {
    return (
      <div className="flex flex-col items-center">
        <span className="inline-flex items-center gap-1 rounded-lg bg-slate-50 border border-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-400">
          0%
        </span>
        <span className="text-[10px] text-slate-400 mt-0.5 font-sans">لا حركة</span>
      </div>
    );
  }
  if (cat.monthlyBudgetMinor === 0 && cat.actualSpentMinor > 0) {
    return (
      <div className="flex flex-col items-center">
        <span
          className="inline-flex items-center gap-1 rounded-lg bg-rose-50 border border-rose-300 px-2.5 py-1 text-[11px] font-black text-rose-700 shadow-2xs"
          title="تم صرف مبالغ بدون اعتماد ميزانية تقديرية مسبقة لهذا البند"
        >
          <span>+100%</span>
          <span className="text-[10px]">▲</span>
        </span>
        <span className="text-[10px] text-rose-600 mt-0.5 font-sans font-bold">
          صرف بلا ميزانية
        </span>
      </div>
    );
  }
  if (cat.variancePercent > 0) {
    return (
      <div className="flex flex-col items-center">
        <span
          className="inline-flex items-center gap-1 rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1 text-[11px] font-black text-rose-700 shadow-2xs"
          title={`تجاوز المصروف الفعلي للميزانية التقديرية بنسبة +${cat.variancePercent}%`}
        >
          <span>+{cat.variancePercent}%</span>
          <span className="text-[10px]">▲</span>
        </span>
        <span className="text-[10px] text-rose-600 mt-0.5 font-sans font-bold">تجاوز عجز</span>
      </div>
    );
  }
  if (cat.variancePercent < 0) {
    return (
      <div className="flex flex-col items-center">
        <span
          className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-black text-emerald-700 shadow-2xs"
          title={`وفر المصروف الفعلي عن الميزانية التقديرية بنسبة ${cat.variancePercent}%`}
        >
          <span>{cat.variancePercent}%</span>
          <span className="text-[10px]">▼</span>
        </span>
        <span className="text-[10px] text-emerald-600 mt-0.5 font-sans font-bold">وفر مالي</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center">
      <span
        className="inline-flex items-center gap-1 rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 shadow-2xs"
        title="المنصرف الفعلي مطابق للميزانية التقديرية تماماً"
      >
        0%
      </span>
      <span className="text-[10px] text-slate-500 mt-0.5 font-sans">مطابق تماماً</span>
    </div>
  );
}

export function renderCategoriesTable({
  loading,
  filteredCategories,
  draftEdits,
  standardAccounts,
  baseCurrency,
  readOnly,
  onDraftChange,
  onEditCategory,
  onDeleteCategory,
}: {
  loading: boolean;
  filteredCategories: ExpenseCategoryDTO[];
  draftEdits: Record<number, ExpenseCategoryDraftEdit>;
  standardAccounts: StandardAccount[];
  baseCurrency: Currency;
  readOnly: boolean;
  onDraftChange: (
    id: number,
    field: ExpenseCategoryDraftField,
    value: string | number | boolean,
  ) => void;
  onEditCategory: (cat: ExpenseCategoryDTO) => void;
  onDeleteCategory: (cat: ExpenseCategoryDTO) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
      {loading ? (
        <div className="py-20 text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-teal-600 border-e-transparent" />
          <p className="mt-3 text-xs font-bold text-slate-500">
            جاري تحميل بنود المصروفات والميزانيات...
          </p>
        </div>
      ) : filteredCategories.length === 0 ? (
        <div className="py-16 text-center text-slate-500">
          <Icon name="inbox" className="mx-auto h-12 w-12 text-slate-300 mb-2" />
          <p className="text-sm font-bold">لم يتم العثور على أي بنود تطابق معايير البحث.</p>
          <p className="text-xs text-slate-400 mt-1">
            جرب تغيير معايير التصفية أو أضف بند مصروف جديد من الزر أعلاه.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-right text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                <th className="p-3.5 w-12 text-center">م</th>
                <th className="p-3.5">بند المصروف التشغيلي</th>
                <th className="p-3.5 text-center">المجموعة</th>
                <th className="p-3.5">الربط بدليل الحسابات</th>
                <th className="p-3.5 text-left font-mono">الميزانية الشهرية</th>
                <th className="p-3.5 text-left font-mono">المنصرف الفعلي</th>
                <th className="p-3.5 text-left font-mono">الوفر / العجز</th>
                <th
                  className="p-3.5 text-center font-mono w-28"
                  title="نسبة الانحراف اللحظية بين المنصرف الفعلي والميزانية التقديرية"
                >
                  نسبة الانحراف
                </th>
                <th className="p-3.5 text-center w-36">الاستهلاك %</th>
                <th className="p-3.5 text-center">الحالة</th>
                <th className="p-3.5 text-center w-28">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredCategories.map((rawCat, idx) => {
                const cat = getEffectiveCategory(rawCat, draftEdits[rawCat.id]);
                const hasDraft = !!draftEdits[rawCat.id];
                const isOver = cat.isOverBudget;

                return (
                  <tr
                    key={rawCat.id}
                    className={`hover:bg-slate-50/70 transition-colors ${
                      hasDraft ? "bg-amber-50/30" : idx % 2 === 1 ? "bg-slate-50/30" : "bg-white"
                    } ${!cat.isActive ? "opacity-60 bg-slate-100/50" : ""}`}
                  >
                    {/* Index */}
                    <td className="p-3.5 text-center font-mono text-slate-400">{idx + 1}</td>

                    {/* Name & Key */}
                    <td className="p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 text-sm">{cat.name}</span>
                        {cat.isSystem && (
                          <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            أساسي
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5 font-mono">
                        <span>كود: {cat.key}</span>
                        {cat.description && (
                          <span className="truncate max-w-xs text-slate-400 font-sans">
                            • {cat.description}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Group */}
                    <td className="p-3.5 text-center">
                      <span className="inline-block rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700">
                        {cat.categoryGroup}
                      </span>
                    </td>

                    {/* Account Mapping & Auto-posting */}
                    <td className="p-3.5">
                      <div className="relative">
                        <select
                          disabled={readOnly}
                          value={cat.accountCode}
                          onChange={(e) =>
                            onDraftChange(rawCat.id, "accountCode", e.target.value)
                          }
                          className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 shadow-2xs hover:border-teal-400 focus:border-teal-500 focus:outline-none"
                        >
                          {standardAccounts.map((acc) => (
                            <option key={acc.code} value={acc.code}>
                              {acc.code} — {acc.name}
                            </option>
                          ))}
                          {!standardAccounts.some((a) => a.code === cat.accountCode) && (
                            <option value={cat.accountCode}>
                              {cat.accountCode} — {cat.accountName}
                            </option>
                          )}
                        </select>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-1">
                        <label
                          className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer select-none"
                          title="تفعيل الترحيل التلقائي لقيود اليومية العامة عند تسجيل أي سند صرف لهذا البند"
                        >
                          <input
                            disabled={readOnly}
                            type="checkbox"
                            checked={cat.autoPostJournal !== false}
                            onChange={(e) =>
                              onDraftChange(rawCat.id, "autoPostJournal", e.target.checked)
                            }
                            className="h-3.5 w-3.5 rounded text-teal-600 focus:ring-teal-500"
                          />
                          <span
                            className={
                              cat.autoPostJournal !== false
                                ? "text-emerald-700 font-bold"
                                : "text-slate-400 font-normal"
                            }
                          >
                            {cat.autoPostJournal !== false ? "ترحيل تلقائي لليومية" : "إيقاف الترحيل"}
                          </span>
                        </label>
                        <span className="text-[10px] text-slate-400 font-mono">
                          حـ/ {cat.accountCode}
                        </span>
                      </div>
                    </td>

                    {/* Monthly Budget Input */}
                    <td className="p-3.5 text-left">
                      <div className="relative inline-flex items-center">
                        <input
                          disabled={readOnly}
                          type="number"
                          min="0"
                          step="1000"
                          /* الموازنة المخزّنة بوحدات العملة الأساس الصغرى — والريال
                             اليمني وحدته الكبرى=الصغرى، فالقسمة/الضرب بمئة ثابتة
                             كانت تضخّم الميزانية مئة ضعف مقابل المصروف الفعلي. */
                          value={cat.monthlyBudgetMinor / MINOR_UNITS[baseCurrency]}
                          onChange={(e) => {
                            const val =
                              Math.max(0, Number(e.target.value) || 0) * MINOR_UNITS[baseCurrency];
                            onDraftChange(rawCat.id, "monthlyBudgetMinor", val);
                          }}
                          className="w-32 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-left font-mono text-xs font-bold text-slate-900 shadow-2xs hover:border-teal-400 focus:border-teal-500 focus:outline-none"
                        />
                        <span className="ms-1.5 text-[10px] text-slate-400 font-mono">
                          {baseCurrency}
                        </span>
                      </div>
                    </td>

                    {/* Actual Spent */}
                    <td className="p-3.5 text-left font-mono">
                      <div className="font-bold text-slate-900 text-sm">
                        {formatMoney(cat.actualSpentMinor, baseCurrency)}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {cat.expensesCount} حركة صرف
                      </div>
                    </td>

                    {/* Variance */}
                    <td className="p-3.5 text-left font-mono">
                      <div
                        className={`font-black text-sm ${
                          cat.varianceMinor < 0 ? "text-rose-600" : "text-emerald-700"
                        }`}
                      >
                        {cat.varianceMinor < 0 ? "-" : "+"}
                        {formatMoney(Math.abs(cat.varianceMinor), baseCurrency)}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {cat.varianceMinor < 0 ? "تجاوز للموازنة" : "وفر متبقي"}
                      </div>
                    </td>

                    {/* Real-time Variance Percentage (نسبة الانحراف اللحظية) */}
                    <td className="p-3.5 text-center font-mono">{renderVarianceCell(cat)}</td>

                    {/* Consumption Progress */}
                    <td className="p-3.5 text-center">
                      <div className="flex items-center justify-between text-[11px] font-mono font-bold mb-1">
                        <span
                          className={
                            cat.consumptionPercent > 100
                              ? "text-rose-700"
                              : cat.consumptionPercent > 80
                              ? "text-amber-600"
                              : "text-slate-700"
                          }
                        >
                          {cat.consumptionPercent}%
                        </span>
                        <span className="text-[10px] text-slate-400 font-sans">
                          {isOver ? "تجاوز" : "متاح"}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            cat.consumptionPercent > 100
                              ? "bg-rose-500"
                              : cat.consumptionPercent > 80
                              ? "bg-amber-500"
                              : "bg-teal-500"
                          }`}
                          style={{
                            width: `${Math.min(100, cat.consumptionPercent)}%`,
                          }}
                        />
                      </div>
                    </td>

                    {/* Status */}
                    <td className="p-3.5 text-center">
                      {!readOnly ? (
                        <button
                          type="button"
                          onClick={() => onDraftChange(rawCat.id, "isActive", !cat.isActive)}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition shadow-2xs ${
                            cat.isActive
                              ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                              : "bg-slate-200 text-slate-600 hover:bg-slate-300"
                          }`}
                          title="اضغط لتغيير حالة التفعيل"
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              cat.isActive ? "bg-emerald-600" : "bg-slate-400"
                            }`}
                          />
                          {cat.isActive ? "نشط" : "معطّل"}
                        </button>
                      ) : (
                        <span>{cat.isActive ? "نشط" : "معطّل"}</span>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="p-3.5 text-center">
                      {!readOnly && (
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => onEditCategory(rawCat)}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-teal-700 transition"
                            title="تعديل التفاصيل الكاملة"
                          >
                            <Icon name="edit" className="h-4 w-4" />
                          </button>

                          <button
                            onClick={() => onDeleteCategory(rawCat)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition"
                            title={rawCat.isSystem ? "تعطيل البند" : "حذف البند"}
                          >
                            <Icon name="trash" className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
