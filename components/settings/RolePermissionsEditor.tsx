"use client";

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { classicPermissionSections, type ClassicPermissionSectionId } from "@/lib/staff-permissions-workspace";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import { ROLE_LABEL } from "@/lib/roles";
import {
  ACTION_KIND_LABEL_AR,
  ROLE_PERMISSION_SPECS,
  findMissingRolePrerequisites,
  rolePermissionDefaults,
  rolePermissionSpecMap,
  type ManagedStaffRole,
} from "@/lib/staff-role-permissions-catalog";
import { PERMISSION_ORIGIN_LABEL_AR, type PermissionOriginState } from "@/lib/permission-origin-state";

type RoleGrantView = { id: number; role: ManagedStaffRole; revision: string; grants: Record<string, boolean>; origins?: Partial<Record<string, PermissionOriginState>> };
type RoleAuditEntry = {
  id: string;
  actor: string;
  createdAt: string;
  reason?: string | null;
  changes: Record<string, boolean>;
};

const ORIGIN_BADGE_CLASS = {
  inherited: "bg-slate-200 text-slate-800",
  explicit_grant: "bg-emerald-100 text-emerald-900 font-bold",
  explicit_deny: "bg-rose-100 text-rose-900 font-bold",
} as const;

export default function RolePermissionsEditor({
  staffId,
  role,
  tab,
  onNavigationBlockedChange,
  moduleExtras,
  onSaved,
  historyActive = false,
  refreshHistory = false,
}: {
  staffId: number;
  role: ManagedStaffRole;
  tab: "permissions" | "history";
  onNavigationBlockedChange?: (blocked: boolean) => void;
  moduleExtras?: Partial<Record<ClassicPermissionSectionId, ReactNode>>;
  onSaved?: () => void;
  historyActive?: boolean;
  refreshHistory?: boolean;
}) {
  const [view, setView] = useState<RoleGrantView | null>(null);
  const [draft, setDraft] = useState<Record<string, boolean> | null>(null);
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [auditPendingNotice, setAuditPendingNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [audit, setAudit] = useState<RoleAuditEntry[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditRequest, setAuditRequest] = useState(0);

  const specs = ROLE_PERMISSION_SPECS[role];
  const specMap = rolePermissionSpecMap(role);
  const defaults = rolePermissionDefaults(role);
  const url = `/api/staff-access/${staffId}/role-grants`;

  useEffect(() => {
    if (tab !== "permissions") return;
    const cancel = new AbortController();
    setView(null);
    setDraft(null);
    setAudit(null);
    setError("");
    setStatus("");
    setAuditPendingNotice(false);
    setReason("");
    void fetch(url, { cache: "no-store", signal: cancel.signal })
      .then(async (res) => {
        const js = await res.json();
        if (!res.ok || js.staff?.id !== staffId || js.staff?.role !== role) {
          throw new Error(js.message ?? "تعذّر تحميل صلاحيات الدور.");
        }
        if (!cancel.signal.aborted) {
          setView(js.staff);
          setDraft({ ...js.staff.grants });
        }
      })
      .catch((e) => {
        if (!cancel.signal.aborted) {
          setError(e instanceof Error ? e.message : "تعذّر تحميل صلاحيات الدور.");
        }
      });
    return () => cancel.abort();
  }, [staffId, role, url, reload, tab]);

  const changes =
    view && draft && view.id === staffId
      ? specs.map((s) => s.key).filter((key) => view.grants[key] !== draft[key])
      : [];
  const missingPrerequisites = draft ? findMissingRolePrerequisites(role, draft) : [];
  const hasDefaultDiff = draft ? specs.some((s) => draft[s.key] !== s.defaultGranted) : false;
  const normalizedQuery = search.trim().toLowerCase();

  useLayoutEffect(() => {
    onNavigationBlockedChange?.(busy || auditLoading || changes.length > 0);
    return () => onNavigationBlockedChange?.(false);
  }, [busy, auditLoading, changes.length, onNavigationBlockedChange]);

  function discardDraft() {
    setDraft(view ? { ...view.grants } : null);
    setReason("");
    setError("");
    setStatus("");
    setAuditPendingNotice(false);
  }

  useEffect(() => {
    if (tab !== "history" || !historyActive || (!refreshHistory && auditRequest === 0)) {
      setAuditLoading(false);
      return;
    }
    const request = new AbortController();
    setAuditLoading(true);
    setError("");
    void fetch(`${url}?view=audit`, { cache: "no-store", signal: request.signal })
      .then(async (res) => {
        const js = await res.json();
        if (!res.ok || js.staffId !== staffId || !Array.isArray(js.audit)) {
          throw new Error(js.message ?? "تعذّر تحميل سجل تغييرات الصلاحيات.");
        }
        if (!request.signal.aborted) setAudit(js.audit);
      })
      .catch((e) => {
        if (!request.signal.aborted) {
          setAudit(null);
          setError(e instanceof Error ? e.message : "تعذّر تحميل سجل تغييرات الصلاحيات.");
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setAuditLoading(false);
      });
    return () => request.abort();
  }, [auditRequest, historyActive, refreshHistory, staffId, tab, url]);

  async function save() {
    if (busy || auditLoading || !view || !draft || !changes.length || !reason.trim() || missingPrerequisites.length > 0) {
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    setAuditPendingNotice(false);
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: view.revision,
          grants: Object.fromEntries(changes.map((key) => [key, draft[key]])),
          reason,
        }),
      });
      const js = await res.json();
      if (res.status === 409) {
        setView(null);
        setDraft(null);
        setReason("");
        setReload((n) => n + 1);
      }
      if (!res.ok || js.staff?.id !== staffId) {
        throw new Error(js.message ?? "تعذّر حفظ الصلاحيات.");
      }
      setView(js.staff);
      setDraft({ ...js.staff.grants });
      setReason("");
      notifyStaffAccessUpdated(staffId);
      onSaved?.();
      if (js.auditPending === true) {
        setAuditPendingNotice(true);
        setStatus("حُفظ السحب العاجل للصلاحيات؛ سيكتمل إثبات السجل تلقائيًا عند توفر التدقيق.");
      } else {
        setStatus("حُفظت الصلاحيات وسُجّل التغيير.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر حفظ الصلاحيات.");
    } finally {
      setBusy(false);
    }
  }

  if (tab === "history") {
    return (
      <section aria-label={`سجل صلاحيات ${ROLE_LABEL[role]}`} className="space-y-3 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-bold">سجل صلاحيات {ROLE_LABEL[role]} التفصيلية</h3>
        <p className="text-xs text-slate-600">
          يعرض آخر 20 تغييرًا مسجّلًا من اللوحة المركزية لهذا الموظف فقط (الفاعل والوقت والسبب والتعديلات).
        </p>
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
        <button
          type="button"
          disabled={busy || auditLoading}
          onClick={() => setAuditRequest((n) => n + 1)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold"
        >
          {auditLoading ? "جارٍ التحميل…" : "تحميل سجل صلاحيات الدور"}
        </button>
        {audit?.length === 0 && (
          <p className="text-sm text-slate-600">لا توجد تغييرات صلاحيات تفصيلية مسجّلة لهذا الموظف بعد.</p>
        )}
        {audit && audit.length > 0 && (
          <ul aria-label="سجل صلاحيات الموظف التفصيلية" className="space-y-2">
            {audit.map((entry) => (
              <li key={entry.id} className="rounded-lg border border-slate-200 p-2.5 text-sm">
                <p className="font-bold">
                  {entry.actor} ·{" "}
                  <time dateTime={entry.createdAt}>
                    {new Date(entry.createdAt).toLocaleString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK })}
                  </time>
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">
                  سبب التغيير: {entry.reason || "غير مسجّل في هذا الحدث"}
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-slate-700">
                  {Object.entries(entry.changes)
                    .filter(([, val]) => typeof val === "boolean")
                    .map(([key, val]) => {
                      const financeLabels: Record<string, string> = {
                        operateShift: "تشغيل وردية الصندوق",
                        collectPayments: "تحصيل المدفوعات",
                        createExpenses: "إصدار سندات الصرف",
                        viewPatientLedger: "عرض كشف حساب المريض",
                        viewReports: "عرض التقارير المالية",
                        viewSuppliers: "عرض حسابات الموردين",
                        viewCommissions: "عرض العمولات",
                        viewReconciliation: "عرض المطابقة المالية",
                      };
                      return (
                        <li key={key}>
                          {val ? "منح" : "سحب"}: {specMap[key]?.labelAr ?? financeLabels[key] ?? key}
                        </li>
                      );
                    })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <section aria-label={`صلاحيات الوحدات لدور ${ROLE_LABEL[role]}`} className="space-y-4">
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      {status && (
        <p
          role="status"
          className={
            auditPendingNotice
              ? "rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
              : "rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900"
          }
        >
          {status}
        </p>
      )}
      {!draft && !error && <p role="status" className="text-sm">جارٍ تحميل صلاحيات {ROLE_LABEL[role]}…</p>}
      {view && draft && (
        <>
          <fieldset className="space-y-4 rounded-xl border border-slate-200 p-4" disabled={busy}>
            <legend className="px-1 text-sm font-bold">
              صلاحيات {ROLE_LABEL[role]} القابلة للتفويض ({specs.length} صلاحية حسب الوحدات)
            </legend>
            <p className="text-xs text-slate-600">القيمة المحفوظة لا تتغير قبل الحفظ. يظل الوصول الفعلي خاضعًا لنطاق الموظف وضوابط العملية.</p>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                <label htmlFor={`role-permission-search-${staffId}`} className="block text-xs font-bold text-slate-700">
                  بحث في صلاحيات {ROLE_LABEL[role]}
                </label>
                <input
                  id={`role-permission-search-${staffId}`}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                  placeholder="ابحث بالصلاحية أو الوحدة أو المعرّف"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <button
                type="button"
                disabled={busy || !hasDefaultDiff}
                onClick={() => setDraft({ ...defaults })}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                استعادة افتراضي الدور
              </button>
            </div>
            {missingPrerequisites.length > 0 && (
              <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                <p className="font-bold">توجد صلاحيات تتطلب متطلبًا مسبقًا قبل الحفظ (لا يتم المنح تلقائيًا):</p>
                <ul className="mt-1 list-disc space-y-0.5 ps-5 text-xs">
                  {missingPrerequisites.map((issue) => (
                    <li key={issue.key}>
                      «{issue.labelAr}» تتطلب تفعيل: {issue.missing.map((m) => `«${m.labelAr}»`).join("، ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-3">
              {classicPermissionSections(specs).map((mod) => {
                const modSpecs = mod.entries;
                const extra = moduleExtras?.[mod.id];
                const visibleSpecs = normalizedQuery
                  ? modSpecs.filter((spec) => {
                      const hay = `${mod.titleAr} ${spec.labelAr} ${spec.descriptionAr} ${spec.scopeNoteAr ?? ""} ${spec.classicCapability} ${spec.key}`.toLowerCase();
                      return hay.includes(normalizedQuery);
                    })
                  : modSpecs;
                if (normalizedQuery && !visibleSpecs.length && !extra && !mod.titleAr.toLowerCase().includes(normalizedQuery)) return null;
                const grantedCount = modSpecs.filter((s) => view.grants[s.key] === true).length;
                const draftCount = modSpecs.filter((s) => draft[s.key] !== view.grants[s.key]).length;
                return (
                  <details key={mod.id} data-permission-module={mod.id} open className="rounded-xl border border-slate-200 bg-white p-3">
                    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-bold text-navy-900">
                      <span>{mod.titleAr}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                          {grantedCount} / {modSpecs.length} مفعّل محفوظ
                        </span>
                        {draftCount > 0 && (
                          <span className="rounded-full bg-blue-100 px-2 py-0.5 font-bold text-blue-900">
                            {draftCount} في المسودة
                          </span>
                        )}
                      </span>
                    </summary>
                    <div className="mt-3 space-y-2">
                      {extra && <div className="space-y-3">{extra}</div>}
                      {!modSpecs.length && !extra && <p className="text-xs text-slate-600">لا يوجد تحكم فردي في هذه الوحدة من هنا؛ تبقى ضوابط النظام والدور سارية.</p>}
                      {visibleSpecs.map((spec) => {
                        const checked = draft[spec.key];
                        const saved = view.grants[spec.key] === true;
                        const origin = view.origins?.[spec.key];
                        const isDraftChange = checked !== saved;
                        const inputId = `role-perm-${role}-${spec.key}`;
                        return (
                          <div key={spec.key} data-permission-key={spec.key} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2.5 text-sm">
                            <div className="flex items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <label htmlFor={inputId} className="cursor-pointer font-bold text-navy-900">
                                    {spec.labelAr}
                                  </label>
                                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-900">
                                    {ACTION_KIND_LABEL_AR[spec.actionKind]}
                                  </span>
                                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${ORIGIN_BADGE_CLASS[origin ?? "inherited"]}`}>
                                    {saved ? "محفوظ: مفعّل" : "محفوظ: غير مفعّل"}
                                    {origin ? ` · ${PERMISSION_ORIGIN_LABEL_AR[origin]}` : ""}
                                  </span>
                                  {isDraftChange && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                                    مسودة: {checked ? "منح" : "سحب"}
                                  </span>}
                                  {spec.sensitive && (
                                    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-900">
                                      حساس
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-600">{spec.descriptionAr}</p>
                                {spec.scopeNoteAr && (
                                  <p className="text-[11px] font-medium text-slate-700">النطاق: {spec.scopeNoteAr}</p>
                                )}
                                {spec.prerequisites && spec.prerequisites.length > 0 && (
                                  <p className="text-[11px] text-amber-800">
                                    يتطلب مسبقًا: {spec.prerequisites.map((req) => specMap[req]?.labelAr ?? req).join("، ")}
                                  </p>
                                )}
                              </div>
                              <input
                                id={inputId}
                                type="checkbox"
                                aria-label={spec.labelAr}
                                checked={checked}
                                onChange={(e) => setDraft({ ...draft, [spec.key]: e.currentTarget.checked })}
                                className="mt-1 h-4 w-4 shrink-0"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                );
              })}
            </div>
          </fieldset>
          {changes.length > 0 && (
            <section className="space-y-2 rounded-xl border border-blue-200 bg-blue-50 p-4">
              <h3 className="text-sm font-bold">مراجعة قبل الحفظ ({ROLE_LABEL[role]})</h3>
              <ul className="space-y-1 text-sm">
                {changes.map((key) => (
                  <li key={key}>
                    {draft[key] ? "منح" : "سحب"}: {specMap[key]?.labelAr ?? key}
                  </li>
                ))}
              </ul>
              <label htmlFor={`role-change-reason-${staffId}`} className="block text-sm font-bold">
                سبب تغيير صلاحيات {ROLE_LABEL[role]}
              </label>
              <textarea
                id={`role-change-reason-${staffId}`}
                disabled={busy}
                value={reason}
                maxLength={240}
                onChange={(e) => setReason(e.currentTarget.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy || auditLoading || !reason.trim() || missingPrerequisites.length > 0}
                  onClick={() => void save()}
                  className="rounded-lg bg-brand-blue px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                >
                  حفظ صلاحيات {ROLE_LABEL[role]}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={discardDraft}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm"
                >
                  تجاهل التعديلات
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </section>
  );
}
