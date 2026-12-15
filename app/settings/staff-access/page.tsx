"use client";

import Link from "next/link";
import { Search, Shield, ShieldCheck, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { StaffFinanceEditor } from "@/components/settings/staff-finance-editor";

const permissionLabels = {
  canCollectPayments: "تحصيل مدفوعات المرضى",
  canPrintOwnReceipts: "طباعة سندات القبض التي أصدرها الموظف",
  canCancelMistakenInvoices: "إلغاء فاتورة صادرة بالخطأ",
};
type Key = keyof typeof permissionLabels;
type GrantView = { id: number; revision: string; grants: Record<Key, boolean> };
type Employee = { id: number; username: string; displayName: string; role: Role };
type Audit = { id: string; actor: string; createdAt: string; changes: Partial<Record<Key, boolean>> };
const keys = Object.keys(permissionLabels) as Key[];

export default function StaffAccessPage() {
  const [staff, setStaff] = useState<Employee[] | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [permissionQuery, setPermissionQuery] = useState("");
  const [view, setView] = useState<GrantView | null>(null);
  const [audit, setAudit] = useState<Audit[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [draft, setDraft] = useState<Record<Key, boolean> | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [financeNavigationBlocked, setFinanceNavigationBlocked] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const cancel = new AbortController();
    void fetch("/api/staff-access", { cache: "no-store", signal: cancel.signal }).then(async (res) => {
      const js = await res.json();
      if (!res.ok || !Array.isArray(js.staff)) throw new Error(js.message ?? "تعذّر تحميل الموظفين.");
      if (!cancel.signal.aborted) setStaff(js.staff);
    }).catch((e) => {
      if (!cancel.signal.aborted) setError(e instanceof Error ? e.message : "تعذّر تحميل الموظفين.");
    });
    return () => cancel.abort();
  }, []);

  const filteredStaff = (staff ?? []).filter((person) => (!roleFilter || person.role === roleFilter)
    && `${person.displayName} ${person.username} ${ROLE_LABEL[person.role]}`.toLowerCase().includes(query.trim().toLowerCase()));
  const visibleKeys = keys.filter((key) => permissionLabels[key].includes(permissionQuery.trim()) || key.toLowerCase().includes(permissionQuery.trim().toLowerCase()));
  const selected = staff?.find((person) => person.id === selectedId);
  const activeReceptionId = selected?.role === "reception" ? selected.id : null;
  const activeFinance = selected?.role === "cashier" || selected?.role === "accountant" ? selected : null;
  useEffect(() => {
    if (activeReceptionId === null) return;
    const cancel = new AbortController();
    void fetch(`/api/staff-access/${activeReceptionId}`, { cache: "no-store", signal: cancel.signal }).then(async (res) => {
      const js = await res.json();
      if (!res.ok || js.staff?.id !== activeReceptionId) throw new Error(js.message ?? "تعذّر تحميل الأذونات.");
      if (!cancel.signal.aborted) {
        setView(js.staff);
        setDraft(js.staff.grants);
      }
    }).catch((e) => {
      if (!cancel.signal.aborted) setError(e instanceof Error ? e.message : "تعذّر تحميل الأذونات.");
    });
    return () => cancel.abort();
  }, [activeReceptionId, reload]);

  const changes = view && draft && view.id === activeReceptionId ? keys.filter((key) => view.grants[key] !== draft[key]) : [];
  function select(id: number | null) {
    if (busy || auditLoading || changes.length || financeNavigationBlocked) return;
    setSelectedId(id);
    setPermissionQuery("");
    setView(null);
    setAudit(null);
    setDraft(null);
    setReason("");
    setError("");
    setStatus("");
  }
  function discardDraft() {
    setDraft(view?.grants ?? null);
    setReason("");
    setStatus("");
    setError("");
  }
  async function loadAudit() {
    if (!activeReceptionId || busy || auditLoading) return;
    setAuditLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/staff-access/${activeReceptionId}?view=audit`, { cache: "no-store" });
      const js = await res.json();
      if (!res.ok || js.staffId !== activeReceptionId || !Array.isArray(js.audit)) {
        throw new Error(js.message ?? "تعذّر تحميل سجل التغييرات.");
      }
      setAudit(js.audit);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر تحميل سجل التغييرات.");
    } finally {
      setAuditLoading(false);
    }
  }
  async function save() {
    if (busy || auditLoading || !view || !draft || view.id !== activeReceptionId || !changes.length || !reason.trim()) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const res = await fetch(`/api/staff-access/${view.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: view.revision, grants: Object.fromEntries(changes.map((key) => [key, draft[key]])), reason }),
      });
      const js = await res.json();
      if (res.status === 409) {
        setView(null);
        setDraft(null);
        setReason("");
        setReload((n) => n + 1);
      }
      if (!res.ok || js.staff?.id !== view.id) throw new Error(js.message ?? "تعذّر التحقق من الحفظ. حدّث الأذونات أولًا.");
      setView(js.staff);
      setDraft(js.staff.grants);
      setReason("");
      setAudit(null);
      setStatus("حُفظت الأذونات وسُجّل التغيير.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر التحقق من الحفظ.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main dir="rtl" className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <nav aria-label="أقسام الإعدادات" className="flex flex-wrap gap-2 text-sm font-bold">
        <Link href="/settings" className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-navy-900">العيادة والتشغيل والمالية</Link>
        <Link href="/settings/staff-access" aria-current="page" className="rounded-xl bg-navy-900 px-4 py-2 text-white">الطاقم والصلاحيات</Link>
      </nav>
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <Shield className="h-5 w-5 text-navy-900" aria-hidden="true" />
          <h1 className="text-lg font-black text-navy-900">صلاحيات الطاقم وحوكمة الوحدات</h1>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">إدارة المالك الموثّق</span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-600">اختر الموظف وراجع الأذونات الحالية حسب وحدته. يُراجع كل حفظ على الخادم ويُسجّل التغيير؛ صلاحيات المالك محمية.</p>
      </header>
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      {status && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{status}</p>}
      {staff === null && !error && <p role="status">جارٍ تحميل دليل الطاقم…</p>}
      {staff !== null && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]">
          <section aria-label="دليل الطاقم" className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-card">
            <div className="mb-3 space-y-2 border-b border-slate-100 pb-3">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="inline-flex items-center gap-1 font-bold text-navy-900"><Users className="h-3.5 w-3.5" aria-hidden="true" />دليل الطاقم</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono tabular-nums">{filteredStaff.length} / {staff.length}</span>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute right-2.5 top-3 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <input id="permission-staff-search" aria-label="بحث في دليل الطاقم" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث باسم الحساب أو الدور…" className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50/70 py-1.5 pl-3 pr-8 text-xs" />
              </div>
              <label className="block text-xs text-slate-700">الدور
                <select aria-label="الدور" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-2">
                  <option value="">كل الأدوار</option>
                  {Object.entries(ROLE_LABEL).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
                </select>
              </label>
              <p className="text-xs text-slate-500">الحسابات النشطة فقط، باستثناء حساب المالك الحالي.</p>
            </div>
            <ul className="divide-y divide-slate-100">
              {filteredStaff.map((person) => (
                <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="break-all text-sm font-bold text-navy-900"><bdi>{person.username}</bdi></p>
                    <p className="text-xs text-slate-600">{person.displayName} · {ROLE_LABEL[person.role]}</p>
                  </div>
                  <button type="button" aria-label={`صلاحيات ${person.displayName}`} aria-pressed={person.id === selectedId} disabled={busy || auditLoading || changes.length > 0 || financeNavigationBlocked} onClick={() => select(person.id)} className="min-h-11 shrink-0 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-navy-900 aria-pressed:bg-navy-900 aria-pressed:text-white disabled:opacity-50">الصلاحيات</button>
                </li>
              ))}
            </ul>
            {filteredStaff.length === 0 && <p className="p-3 text-sm text-slate-600">لا يوجد موظفون مطابقون للبحث.</p>}
          </section>
          <section aria-label="محرّر الصلاحيات" className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
            {!selected ? <div className="space-y-3 py-6 text-center">
              <ShieldCheck className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
              <p className="text-sm text-slate-600">اختر موظفًا لعرض صلاحياته حسب الوحدات.</p>
            </div> : <div className="border-b border-slate-100 pb-3">
              <h2 className="text-base font-black text-navy-900">{selected.displayName}</h2>
              <p className="text-xs text-slate-600"><bdi>{selected.username}</bdi> — {ROLE_LABEL[selected.role]}</p>
            </div>}
            {selected && (activeReceptionId !== null || activeFinance) && <div className="relative">
              <Search className="pointer-events-none absolute right-2.5 top-3 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <input aria-label="تصفية الصلاحيات" type="search" value={permissionQuery} onChange={(e) => setPermissionQuery(e.target.value)} placeholder="ابحث داخل الصلاحيات…" className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50/70 py-1.5 pl-3 pr-8 text-xs" />
            </div>}
            {selected && activeReceptionId === null && !activeFinance && <p className="text-sm text-slate-600">أذونات هذا الدور ما زالت في محرر المستخدمين إلى أن تكتمل مطابقتها هنا.</p>}
            {activeFinance && <StaffFinanceEditor key={activeFinance.id} staffId={activeFinance.id} role={activeFinance.role} displayName={activeFinance.displayName} permissionQuery={permissionQuery} onNavigationBlockedChange={setFinanceNavigationBlocked} />}
            {activeReceptionId !== null && !draft && !error && <p role="status" className="text-sm">جارٍ تحميل الأذونات…</p>}
            {view && draft && view.id === activeReceptionId && (
              <>
                <fieldset className="space-y-2 rounded-xl border border-slate-200 p-4" disabled={busy}>
                  <legend className="px-1 text-xs font-black text-navy-900">الاستقبال والفواتير <span className="rounded-full bg-slate-100 px-2 py-0.5">مفعّل: {keys.filter((key) => draft[key]).length} / {keys.length}</span></legend>
                  {visibleKeys.map((key) => (
                    <label key={key} className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                      <span>{permissionLabels[key]}</span>
                      <input type="checkbox" checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.currentTarget.checked })} />
                    </label>
                  ))}
                  {visibleKeys.length === 0 && <p className="text-xs text-slate-600">لا توجد صلاحيات مطابقة للبحث.</p>}
                </fieldset>
                <div className="space-y-2 border-t border-slate-200 pt-3">
                  <button type="button" disabled={busy || auditLoading} onClick={() => void loadAudit()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold">
                    {auditLoading ? "جارٍ التحميل…" : "عرض سجل تغييرات الأذونات"}
                  </button>
                  {audit?.length === 0 && <p className="text-sm text-slate-600">لا توجد تغييرات من هذه اللوحة لهذا الموظف.</p>}
                  {audit && audit.length > 0 && (
                    <ul aria-label="سجل تغييرات الأذونات" className="space-y-2">
                      {audit.map((entry) => (
                        <li key={entry.id} className="rounded-lg border border-slate-200 p-2 text-sm">
                          <p className="font-bold">{entry.actor} · <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK })}</time></p>
                          <ul className="mt-1 text-slate-700">
                            {keys.filter((key) => typeof entry.changes[key] === "boolean").map((key) => <li key={key}>{entry.changes[key] ? "منح" : "سحب"}: {permissionLabels[key]}</li>)}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {changes.length > 0 && (
                  <section className="space-y-2 rounded-xl border border-blue-200 bg-blue-50 p-4">
                    <h3 className="text-sm font-bold">مراجعة قبل الحفظ</h3>
                    <ul className="space-y-1 text-sm">
                      {changes.map((key) => <li key={key}>{draft[key] ? "منح" : "سحب"}: {permissionLabels[key]}</li>)}
                    </ul>
                    <label htmlFor="permission-change-reason" className="block text-sm font-bold">سبب التغيير</label>
                    <textarea id="permission-change-reason" disabled={busy} value={reason} maxLength={240} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy || auditLoading || !reason.trim()} onClick={() => void save()} className="rounded-lg bg-brand-blue px-4 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ الأذونات</button>
                      <button type="button" disabled={busy} onClick={discardDraft} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm">تجاهل التعديلات</button>
                    </div>
                  </section>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
