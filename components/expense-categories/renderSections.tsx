import React from "react";
import { PageHeader } from "@/components/PageHeader";
import { Icon } from "@/components/Icon";
import { formatMoney, type Currency } from "@/lib/money";
import type { ExpenseCategoryDTO } from "@/lib/db";
import type { ExpenseCategoriesResponse } from "@/lib/expense-catalogue-visibility";
import type { BudgetFilter, ExpenseCategoriesSummary, HeaderLink } from "./types";

export function renderCatalogueOnlyView({
  links,
  loading,
  error,
  feed,
  onReload,
}: {
  links: HeaderLink[];
  loading: boolean;
  error: string | null;
  feed: ExpenseCategoriesResponse | null;
  onReload: () => void;
}) {
  return (
    <main className="mx-auto max-w-7xl p-4 sm:p-6 pb-28 text-slate-900" dir="rtl">
      <PageHeader
        title="دليل بنود المصروفات"
        subtitle="البنود والربط المحاسبي للاستخدام اليومي"
        links={links}
      />
      {loading && (
        <p role="status" className="mt-4 text-sm text-slate-600">
          جاري تحميل بنود المصروفات...
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-rose-700">
          {error}
        </p>
      )}
      {!loading && (
        <button
          type="button"
          onClick={onReload}
          className="mt-4 rounded-xl border border-slate-300 px-4 py-2 text-sm"
        >
          إعادة التحميل
        </button>
      )}
      {feed?.visibility === "catalogue" && (
        <section
          data-testid="expense-catalogue-only"
          className="mt-4 rounded-2xl border border-slate-200 p-4"
        >
          <p className="text-sm text-slate-600">
            يمكنك استخدام البنود في العمل اليومي. عرض الميزانيات وإجماليات المصروفات غير متاح لهذا الحساب.
          </p>
          <ul className="mt-4 space-y-3">
            {feed.categories.map((category) => (
              <li key={category.id} className="rounded-xl bg-slate-50 p-3 text-sm">
                <strong>{category.name}</strong>
                <span className="block text-slate-600">
                  {category.categoryGroup} · {category.accountCode} · {category.accountName}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

export function renderActionToolbar({
  selectedMonth,
  onMonthChange,
  includeInactive,
  onIncludeInactiveChange,
  readOnly,
  syncingAccounting,
  onOpenCreate,
  onSyncAccounting,
  onOpenReport,
  onExportExcel,
}: {
  selectedMonth: string;
  onMonthChange: (value: string) => void;
  includeInactive: boolean;
  onIncludeInactiveChange: (checked: boolean) => void;
  readOnly: boolean;
  syncingAccounting: boolean;
  onOpenCreate: () => void;
  onSyncAccounting: () => void;
  onOpenReport: () => void;
  onExportExcel: () => void;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-3">
        {/* Month Picker */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-700">شهر الميزانية:</span>
          <input
            type="month"
            value={selectedMonth}
            onChange={(e) => onMonthChange(e.target.value)}
            className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 shadow-2xs focus:border-teal-500 focus:bg-white focus:outline-none"
          />
        </div>

        {/* Include Inactive Toggle */}
        <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-100 transition">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => onIncludeInactiveChange(e.target.checked)}
            className="h-4 w-4 rounded text-teal-600 focus:ring-teal-500"
          />
          <span>إظهار البنود المعطّلة</span>
        </label>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2.5">
        {!readOnly && (
          <button
            onClick={onOpenCreate}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-teal-700 transition"
          >
            <Icon name="plus" className="h-4 w-4" />
            إضافة بند مصروف جديد
          </button>
        )}

        {!readOnly && (
          <button
            onClick={onSyncAccounting}
            disabled={syncingAccounting}
            title="فحص وضبط الربط المحاسبي المعياري لبنود المصروفات لضمان ترحيلها تلقائياً لدليل الحسابات"
            className="inline-flex items-center gap-2 rounded-xl border border-indigo-300 bg-indigo-50/90 px-3.5 py-2 text-xs font-bold text-indigo-900 shadow-2xs hover:bg-indigo-100 transition disabled:opacity-60"
          >
            <Icon
              name="refresh"
              className={`h-4 w-4 text-indigo-700 ${syncingAccounting ? "animate-spin" : ""}`}
            />
            {syncingAccounting ? "جاري الضبط والمزامنة..." : "ضبط وتأكيد الربط المحاسبي التلقائي"}
          </button>
        )}

        <button
          onClick={onOpenReport}
          className="inline-flex items-center gap-2 rounded-xl border border-teal-300 bg-teal-50/80 px-3.5 py-2 text-xs font-bold text-teal-800 shadow-2xs hover:bg-teal-100 transition"
        >
          <Icon name="file" className="h-4 w-4 text-teal-700" />
          تقرير وتدقيق الميزانية (PDF)
        </button>

        <button
          onClick={onExportExcel}
          className="inline-flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50/80 px-3.5 py-2 text-xs font-bold text-emerald-800 shadow-2xs hover:bg-emerald-100 transition"
        >
          <Icon name="download" className="h-4 w-4 text-emerald-700" />
          تصدير Excel
        </button>
      </div>
    </div>
  );
}

export function renderAccountingBanner({
  readOnly,
  syncingAccounting,
  onSyncAccounting,
}: {
  readOnly: boolean;
  syncingAccounting: boolean;
  onSyncAccounting: () => void;
}) {
  return (
    <div className="mb-6 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50/90 via-teal-50/50 to-white p-4 shadow-xs">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
            <Icon name="double-check" className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-black text-slate-900">
                إعدادات الربط المحاسبي والترحيل التلقائي لدليل الحسابات (مفعّلة ومربوطة)
              </h4>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 animate-pulse" />
                ترحيل فوري لدفتر اليومية العامة
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed max-w-4xl">
              كافة بنود المصروفات التشغيلية (الكهرباء، الصيانة، الإيجار، مستلزمات العيادة، الاتصالات، إلخ) مربوطة تلقائياً بحساباتها في دليل الحسابات. بمجرد تحرير أي سند صرف، يتم توليد قيد اليومية آلياً (مدين: حـ/ بند المصروف التشغيلي، دائن: حـ/ الصندوق أو البنك) ويُرحّل مباشرة إلى دفتر اليومية العامة، الأستاذ، ميزان المراجعة، وقائمة الدخل دون أي تدخل يدوي.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!readOnly && (
            <button
              onClick={onSyncAccounting}
              disabled={syncingAccounting}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 shadow-2xs transition"
            >
              <Icon
                name="refresh"
                className={`h-3.5 w-3.5 text-emerald-700 ${syncingAccounting ? "animate-spin" : ""}`}
              />
              <span>تأكيد المزامنة الآلية</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function renderAlertMessages(successMsg: string | null, error: string | null) {
  return (
    <>
      {successMsg && (
        <div className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs font-bold text-emerald-800 flex items-center gap-2 shadow-sm">
          <Icon name="check" className="h-5 w-5 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-xs font-bold text-rose-800 flex items-center gap-2 shadow-sm">
          <Icon name="alert" className="h-5 w-5 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </>
  );
}

export function renderKpiCards({
  summary,
  baseCurrency,
  budgetFilter,
  onToggleOverBudgetFilter,
}: {
  summary: ExpenseCategoriesSummary;
  baseCurrency: Currency;
  budgetFilter: BudgetFilter;
  onToggleOverBudgetFilter: () => void;
}) {
  return (
    <section className="mb-6 grid grid-cols-2 lg:grid-cols-5 gap-3.5">
      {/* Total Budget */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between text-slate-500">
          <span className="text-xs font-semibold">ميزانية الشهر التقديرية</span>
          <span className="rounded-lg bg-teal-50 p-1.5 text-teal-700">
            <Icon name="wallet" className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2">
          <div className="text-lg sm:text-xl font-black text-slate-900 font-mono">
            {formatMoney(summary.totalMonthlyBudgetMinor, baseCurrency)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {summary.activeCategories} بنداً تشغيلياً نشطاً
          </div>
        </div>
      </div>

      {/* Actual Spent */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between text-slate-500">
          <span className="text-xs font-semibold">المنصرف الفعلي بالشهر</span>
          <span className="rounded-lg bg-blue-50 p-1.5 text-blue-700">
            <Icon name="wallet" className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2">
          <div className="text-lg sm:text-xl font-black text-slate-900 font-mono">
            {formatMoney(summary.totalActualSpentMinor, baseCurrency)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            إجمالي {summary.totalExpensesCount} حركة صرف
          </div>
        </div>
      </div>

      {/* Variance / Surplus or Deficit */}
      <div
        className={`rounded-2xl border p-4 shadow-xs flex flex-col justify-between ${
          summary.totalVarianceMinor < 0
            ? "border-rose-200 bg-rose-50/40"
            : "border-emerald-200 bg-emerald-50/40"
        }`}
      >
        <div className="flex items-center justify-between">
          <span
            className={`text-xs font-bold ${
              summary.totalVarianceMinor < 0 ? "text-rose-800" : "text-emerald-800"
            }`}
          >
            {summary.totalVarianceMinor < 0 ? "صافي العجز (تجاوز)" : "صافي الوفر المتبقي"}
          </span>
          <span
            className={`rounded-lg p-1.5 ${
              summary.totalVarianceMinor < 0
                ? "bg-rose-100 text-rose-700"
                : "bg-emerald-100 text-emerald-700"
            }`}
          >
            <Icon
              name={summary.totalVarianceMinor < 0 ? "arrow" : "chart"}
              className="h-4 w-4"
            />
          </span>
        </div>
        <div className="mt-2">
          <div className="flex items-center justify-between gap-2">
            <div
              className={`text-lg sm:text-xl font-black font-mono ${
                summary.totalVarianceMinor < 0 ? "text-rose-700" : "text-emerald-700"
              }`}
            >
              {summary.totalVarianceMinor < 0 ? "-" : "+"}
              {formatMoney(Math.abs(summary.totalVarianceMinor), baseCurrency)}
            </div>
            {summary.overallVariancePercent !== undefined && (
              <span
                className={`rounded-lg px-2 py-0.5 text-xs font-mono font-black border ${
                  summary.overallVariancePercent > 0
                    ? "bg-rose-100/80 border-rose-300 text-rose-800"
                    : summary.overallVariancePercent < 0
                    ? "bg-emerald-100/80 border-emerald-300 text-emerald-800"
                    : "bg-slate-100 border-slate-300 text-slate-700"
                }`}
                title="نسبة الانحراف الإجمالية لكافة بنود المصروفات"
              >
                {summary.overallVariancePercent > 0
                  ? `+${summary.overallVariancePercent}% انحراف`
                  : `${summary.overallVariancePercent}% انحراف`}
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {summary.totalVarianceMinor >= 0
              ? "ضمن حدود الموازنة (وفر مالي)"
              : "تجاوز لسقف التقديرات (عجز)"}
          </div>
        </div>
      </div>

      {/* Overall Consumption % */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col justify-between">
        <div className="flex items-center justify-between text-slate-500">
          <span className="text-xs font-semibold">نسبة استهلاك الميزانية</span>
          <span className="rounded-lg bg-purple-50 p-1.5 text-purple-700">
            <Icon name="chart" className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2">
          <div className="flex items-baseline gap-2">
            <span
              className={`text-lg sm:text-xl font-black font-mono ${
                summary.overallConsumptionPercent > 100
                  ? "text-rose-700"
                  : summary.overallConsumptionPercent > 80
                  ? "text-amber-600"
                  : "text-slate-900"
              }`}
            >
              {summary.overallConsumptionPercent}%
            </span>
            <span className="text-xs text-slate-500">من السقف الشهري</span>
          </div>
          {/* Progress bar */}
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                summary.overallConsumptionPercent > 100
                  ? "bg-rose-500"
                  : summary.overallConsumptionPercent > 80
                  ? "bg-amber-500"
                  : "bg-teal-500"
              }`}
              style={{
                width: `${Math.min(100, summary.overallConsumptionPercent)}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Over Budget Count */}
      <div
        className={`col-span-2 lg:col-span-1 rounded-2xl border p-4 shadow-xs flex flex-col justify-between ${
          summary.overBudgetCount > 0
            ? "border-amber-200 bg-amber-50/50"
            : "border-slate-200 bg-white"
        }`}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700">تنبيهات التجاوز</span>
          <span
            className={`rounded-lg p-1.5 ${
              summary.overBudgetCount > 0
                ? "bg-amber-100 text-amber-700"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            <Icon name="alert" className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2">
          <div
            className={`text-lg sm:text-xl font-black font-mono ${
              summary.overBudgetCount > 0 ? "text-amber-700" : "text-slate-800"
            }`}
          >
            {summary.overBudgetCount}{" "}
            <span className="text-xs font-normal text-slate-500">بنداً متجاوزاً</span>
          </div>
          <button
            onClick={onToggleOverBudgetFilter}
            className="mt-1 text-[11px] font-bold text-amber-800 underline hover:text-amber-900 block"
          >
            {budgetFilter === "over" ? "عرض كافة البنود" : "تصفية البنود المتجاوزة ‹"}
          </button>
        </div>
      </div>
    </section>
  );
}

export function renderFilterBar({
  searchQuery,
  onSearchQueryChange,
  selectedGroup,
  onSelectGroup,
  groups,
  categories,
}: {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  groups: string[];
  categories: ExpenseCategoryDTO[];
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      {/* Search */}
      <div className="relative w-full sm:w-72">
        <Icon name="search" className="absolute start-3 top-2.5 h-4 w-4 text-slate-400" />
        <input
          type="text"
          placeholder="بحث بالبند، الحساب المحاسبي، أو المجموعة..."
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white py-2 ps-9 pe-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none shadow-2xs"
        />
        {searchQuery && (
          <button
            onClick={() => onSearchQueryChange("")}
            className="absolute end-2.5 top-2.5 text-slate-400 hover:text-slate-600"
          >
            <Icon name="close" className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Group Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <button
          onClick={() => onSelectGroup("all")}
          className={`rounded-lg px-3 py-1.5 font-bold transition ${
            selectedGroup === "all"
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
          }`}
        >
          كافة المجموعات ({categories.length})
        </button>
        {groups.map((grp) => {
          const count = categories.filter((c) => c.categoryGroup === grp).length;
          return (
            <button
              key={grp}
              onClick={() => onSelectGroup(grp)}
              className={`rounded-lg px-3 py-1.5 font-bold transition ${
                selectedGroup === grp
                  ? "bg-teal-700 text-white shadow-xs"
                  : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
              }`}
            >
              {grp} ({count})
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function renderBatchSaveBar({
  pendingCount,
  savingBatch,
  onSaveBatch,
  onDiscardBatch,
}: {
  pendingCount: number;
  savingBatch: boolean;
  onSaveBatch: () => void;
  onDiscardBatch: () => void;
}) {
  return (
    <div className="fixed bottom-6 start-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-2xl bg-slate-900/95 text-white px-5 py-3 shadow-2xl border border-slate-700 backdrop-blur-md animate-bounce">
      <div className="flex items-center gap-2">
        <span className="flex h-2.5 w-2.5 rounded-full bg-amber-400 animate-ping" />
        <span className="text-xs font-bold">
          لديك تعديلات غير محفوظة على {pendingCount} بنداً
        </span>
      </div>

      <div className="flex items-center gap-2 ms-4">
        <button
          onClick={onSaveBatch}
          disabled={savingBatch}
          className="inline-flex items-center gap-1.5 rounded-xl bg-teal-500 hover:bg-teal-600 px-4 py-1.5 text-xs font-black text-slate-950 transition shadow-sm disabled:opacity-50"
        >
          <Icon name="check" className="h-4 w-4" />
          {savingBatch ? "جاري الحفظ..." : "حفظ التعديلات الآن"}
        </button>

        <button
          onClick={onDiscardBatch}
          disabled={savingBatch}
          className="rounded-xl border border-slate-600 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 transition"
        >
          تراجع
        </button>
      </div>
    </div>
  );
}
