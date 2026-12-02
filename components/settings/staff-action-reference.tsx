"use client";

import { useState } from "react";
import {
  filterStaffActions, STAFF_ACTION_STATUS, STAFF_ACTION_UNITS, type StaffActionStatus,
} from "@/lib/staff-action-reference";

const statusStyle: Record<StaffActionStatus, string> = {
  editable: "bg-emerald-50 text-emerald-950",
  fixed: "bg-sky-50 text-sky-950",
  pending: "bg-slate-100 text-slate-700",
};

function ActionRows({ actions }: { actions: (typeof STAFF_ACTION_UNITS)[number]["actions"] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {actions.map((action) => (
        <li key={action.label} className="space-y-1 px-3 py-2.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-sm font-bold text-navy-900">{action.label}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${statusStyle[action.status]}`}>
              {STAFF_ACTION_STATUS[action.status]}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-600">{action.note}</p>
        </li>
      ))}
    </ul>
  );
}

/** View-only. It does not read the roster, inspect an employee or write grants. */
export function StaffActionReference() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StaffActionStatus | "all">("all");
  const [unitId, setUnitId] = useState("all");
  const hasFilters = Boolean(query.trim()) || status !== "all" || unitId !== "all";
  const groups = filterStaffActions(query, status, unitId);
  const count = groups.reduce((total, group) => total + group.actions.length, 0);

  return (
    <details className="mb-4 rounded-2xl border border-slate-200 bg-white">
      <summary className="min-h-11 cursor-pointer px-4 py-3 font-bold text-navy-900">
        دليل الصلاحيات حسب الوحدة والإجراء
      </summary>
      <div className="space-y-3 border-t border-slate-100 p-4">
        <p className="text-sm leading-relaxed text-slate-600">
          فهرس إرشادي للإجراءات المراجعة، وليس كل أذونات النظام. لا يعرض ما مُنح لموظف بعينه ولا يحفظ أي تغيير.
          عدّل البنود القابلة للتخصيص من محرر الدور المحدد في الوصف.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="block text-xs font-bold">ابحث عن إجراء</span>
            <input type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="مثل: طباعة إرسالية" className="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm" />
          </label>
          <label className="space-y-1">
            <span className="block text-xs font-bold">الوحدة</span>
            <select value={unitId} onChange={(event) => setUnitId(event.currentTarget.value)}
              className="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm">
              <option value="all">كل الوحدات</option>
              {STAFF_ACTION_UNITS.map((unit) => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-xs font-bold">نوع الصلاحية</span>
            <select value={status} onChange={(event) => setStatus(event.currentTarget.value as StaffActionStatus | "all")}
              className="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm">
              <option value="all">كل الأنواع</option>
              {Object.entries(STAFF_ACTION_STATUS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
        <p role="status" className="text-xs text-slate-600">{count ? `الإجراءات المطابقة: ${count}` : "لا توجد إجراءات مطابقة."}</p>
        {groups.map((unit) => hasFilters ? (
          <section key={unit.id} aria-label={unit.label} className="rounded-xl border border-slate-200">
            <h3 className="px-3 py-2 font-bold text-navy-900">{unit.label}</h3>
            <ActionRows actions={unit.actions} />
          </section>
        ) : (
          <details key={unit.id} className="rounded-xl border border-slate-200">
            <summary className="min-h-11 cursor-pointer px-3 py-2.5 font-bold text-navy-900">{unit.label}</summary>
            <ActionRows actions={unit.actions} />
          </details>
        ))}
      </div>
    </details>
  );
}
