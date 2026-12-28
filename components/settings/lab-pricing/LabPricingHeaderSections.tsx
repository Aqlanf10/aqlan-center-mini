"use client";

import type { LabPricingStats, Laboratory, StatusFilter, ViewGrouping } from "./types";

export function LabPricingStatsCards({
  stats,
  laboratoriesCount,
  servicesCount,
}: {
  stats: LabPricingStats;
  laboratoriesCount: number;
  servicesCount: number;
}) {
  return (
    <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="text-[11px] font-bold text-slate-500">إجمالي قواعد التسعير</div>
        <div className="mt-1 text-2xl font-black text-navy-950">{stats.totalRules}</div>
        <div className="mt-1 text-[10px] text-slate-500">سجل شامل للأسعار الحالية والتاريخية</div>
      </div>

      <div className="rounded-2xl border border-emerald-100 bg-emerald-50/50 p-4 shadow-xs">
        <div className="text-[11px] font-bold text-emerald-800">الأسعار السارية اليوم</div>
        <div className="mt-1 text-2xl font-black text-emerald-900">{stats.activeRules}</div>
        <div className="mt-1 text-[10px] text-emerald-700">تُطبق آلياً عند إنشاء طلبات المعمل</div>
      </div>

      <div className="rounded-2xl border border-blue-100 bg-blue-50/50 p-4 shadow-xs">
        <div className="text-[11px] font-bold text-blue-800">المختبرات المسعرة</div>
        <div className="mt-1 text-2xl font-black text-blue-900">
          {stats.uniqueLabsPriced}{" "}
          <span className="text-xs font-normal text-blue-700">/ {laboratoriesCount} معمل</span>
        </div>
        <div className="mt-1 text-[10px] text-blue-700">مختبرات محددة بقوائم أسعار</div>
      </div>

      <div className="rounded-2xl border border-purple-100 bg-purple-50/50 p-4 shadow-xs">
        <div className="text-[11px] font-bold text-purple-800">الخدمات المغطاة</div>
        <div className="mt-1 text-2xl font-black text-purple-900">
          {stats.uniqueServicesPriced}{" "}
          <span className="text-xs font-normal text-purple-700">/ {servicesCount} خدمة</span>
        </div>
        <div className="mt-1 text-[10px] text-purple-700">تركيبات، زراعة، وتقويم مسعرة</div>
      </div>
    </section>
  );
}

export function LabPricingActionBanner({
  onOpenPrintReport,
  onOpenCreateModal,
}: {
  onOpenPrintReport: () => void;
  onOpenCreateModal: () => void;
}) {
  return (
    <section className="mb-6 rounded-2xl border border-brand-blue/20 bg-gradient-to-l from-brand-blue/10 via-brand-blue/5 to-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-blue text-xs text-white font-bold">
              🛡️
            </span>
            <h2 className="text-sm font-black text-navy-950">
              ضمان النزاهة المالية وعدم المساس بالطلبات السابقة
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            كل قاعدة تسعير تحمل <strong>تاريخ تفعيلها</strong>. عند تحديث الأسعار، يُسجل السعر الجديد مع تاريخ بدئه، بينما تظل كافة طلبات المختبر السابقة مسعرة بالتكلفة التاريخية التي كانت سارية وقت إرسالها دون أي تغيير.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onOpenPrintReport}
            className="flex items-center gap-2 rounded-xl border border-navy-900/30 bg-navy-900 px-4 py-2.5 text-xs font-black text-white shadow-md transition hover:bg-navy-800"
            title="توليد تقرير بصيغة A4 يعرض قائمة الأسعار الحالية والسارية لتقديمها للمختبر كمرجع رسمي"
          >
            <span>🖨️</span>
            <span>طباعة قائمة الأسعار السارية (A4)</span>
          </button>

          <button
            onClick={onOpenCreateModal}
            className="flex items-center gap-2 rounded-xl bg-brand-blue px-4 py-2.5 text-xs font-black text-white shadow-md transition hover:bg-brand-blue/90"
          >
            <span>+</span>
            <span>إضافة سعر خدمة جديد</span>
          </button>
        </div>
      </div>
    </section>
  );
}

export function LabPricingFilterToolbar({
  searchQuery,
  onSearchQueryChange,
  selectedLabId,
  onSelectedLabIdChange,
  selectedCategory,
  onSelectedCategoryChange,
  selectedStatus,
  onSelectedStatusChange,
  viewGrouping,
  onViewGroupingChange,
  laboratories,
  filteredCount,
  totalCount,
}: {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  selectedLabId: string;
  onSelectedLabIdChange: (value: string) => void;
  selectedCategory: string;
  onSelectedCategoryChange: (value: string) => void;
  selectedStatus: StatusFilter;
  onSelectedStatusChange: (value: StatusFilter) => void;
  viewGrouping: ViewGrouping;
  onViewGroupingChange: (value: ViewGrouping) => void;
  laboratories: Laboratory[];
  filteredCount: number;
  totalCount: number;
}) {
  return (
    <section className="mb-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Search */}
        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1">
            بحث في الأسعار والخدمات
          </label>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="اسم المختبر، الخدمة، الكود..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
          />
        </div>

        {/* Filter by Lab */}
        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1">المختبر</label>
          <select
            value={selectedLabId}
            onChange={(e) => onSelectedLabIdChange(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
          >
            <option value="all">جميع المختبرات ({laboratories.length})</option>
            {laboratories.map((lab) => (
              <option key={lab.id} value={lab.id}>
                {lab.name} ({lab.currency})
              </option>
            ))}
          </select>
        </div>

        {/* Filter by Category */}
        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1">تصنيف الخدمة</label>
          <select
            value={selectedCategory}
            onChange={(e) => onSelectedCategoryChange(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
          >
            <option value="all">جميع التصنيفات</option>
            <option value="prostho">تركيبات سنية</option>
            <option value="implant">زراعة أسنان</option>
            <option value="ortho">تقويم أسنان</option>
            <option value="restorative">ترميمات ومعمل</option>
            <option value="appliance">أجهزة وجبائر</option>
            <option value="other">تشخيص وقوالب</option>
          </select>
        </div>

        {/* Filter by Status */}
        <div>
          <label className="block text-[11px] font-bold text-slate-600 mb-1">حالة السريان</label>
          <select
            value={selectedStatus}
            onChange={(e) => onSelectedStatusChange(e.target.value as StatusFilter)}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
          >
            <option value="all">جميع الحالات</option>
            <option value="active">السارية حالياً</option>
            <option value="historical">المنتهية والتاريخية</option>
            <option value="future">تبدأ مستقبلاً</option>
          </select>
        </div>
      </div>

      {/* View Layout Tabs */}
      <div className="flex flex-wrap items-center justify-between border-t border-slate-100 pt-3 gap-2">
        <div className="flex items-center gap-1">
          <span className="text-xs text-slate-500 font-bold ml-2">طريقة العرض:</span>
          <button
            onClick={() => onViewGroupingChange("by_lab")}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
              viewGrouping === "by_lab"
                ? "bg-navy-900 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            مجمع حسب المختبر
          </button>
          <button
            onClick={() => onViewGroupingChange("flat")}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
              viewGrouping === "flat"
                ? "bg-navy-900 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            جدول مسطح شامل
          </button>
        </div>

        <div className="text-xs text-slate-500 font-medium">
          عرض {filteredCount} من أصل {totalCount} قاعدة تسعير
        </div>
      </div>
    </section>
  );
}
