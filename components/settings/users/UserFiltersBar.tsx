import type { Dispatch, SetStateAction } from "react";
import type { StaffStatusFilter } from "@/lib/staff-list-view";

export type RoleTabFilter = "all" | "doctor" | "reception" | "admin";

export interface UserFiltersBarProps {
  tabFilter: RoleTabFilter;
  setTabFilter: Dispatch<SetStateAction<RoleTabFilter>>;
  searchQuery: string;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  statusFilter: StaffStatusFilter;
  setStatusFilter: Dispatch<SetStateAction<StaffStatusFilter>>;
  accountPageSize: "all" | 20;
  setAccountPageSize: Dispatch<SetStateAction<"all" | 20>>;
  setAccountPage: Dispatch<SetStateAction<number>>;
  loading: boolean;
  start: number;
  end: number;
  total: number;
  loadedCount: number;
}

export function renderUserFiltersBar({
  tabFilter,
  setTabFilter,
  searchQuery,
  setSearchQuery,
  statusFilter,
  setStatusFilter,
  accountPageSize,
  setAccountPageSize,
  setAccountPage,
  loading,
  start,
  end,
  total,
  loadedCount,
}: UserFiltersBarProps) {
  return (
    <>
      {/* Filter Tabs & Search */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl bg-slate-100 p-1">
          {(
            [
              { id: "all", label: "الجميع" },
              { id: "doctor", label: "الأطباء" },
              { id: "reception", label: "الاستقبال" },
              { id: "admin", label: "الإدارة" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setTabFilter(tab.id);
                setAccountPage(1);
              }}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all ${
                tabFilter === tab.id
                  ? "bg-white text-navy-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="w-full sm:w-64">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setAccountPage(1);
            }}
            placeholder="بحث بالاسم أو التخصص..."
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-brand-blue"
          />
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 text-xs">
        <label htmlFor="account-status-filter">حالة الحساب</label>
        <select
          id="account-status-filter"
          className="rounded-lg border p-2"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as StaffStatusFilter);
            setAccountPage(1);
          }}
        >
          <option value="all">كل الحالات</option>
          <option value="active">حساب نشط</option>
          <option value="inactive">موقوف</option>
        </select>
        <label htmlFor="account-page-size">الحسابات في الصفحة</label>
        <select
          id="account-page-size"
          className="rounded-lg border p-2"
          value={accountPageSize}
          onChange={(e) => {
            setAccountPageSize(e.target.value === "20" ? 20 : "all");
            setAccountPage(1);
          }}
        >
          <option value="all">كل الحسابات</option>
          <option value="20">20 حسابًا</option>
        </select>
        {!loading && (
          <p role="status" aria-label="نتائج حسابات المستخدمين">
            عرض {start}–{end} من {total} حساب مطابق (من {loadedCount} حساب محمّل)
          </p>
        )}
      </div>
    </>
  );
}
