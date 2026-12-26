"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Clock, Search, Shield, Users } from "lucide-react";
import { classicPermissionSections } from "@/lib/staff-permissions-workspace";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import DoctorPatientCreationPermission from "@/components/settings/DoctorPatientCreationPermission";
import DoctorOrthoPermissions from "./DoctorOrthoPermissions";
import DoctorDocumentPermissions from "@/components/settings/DoctorDocumentPermissions";
import DoctorFinancePermissions from "@/components/settings/DoctorFinancePermissions";
import DoctorLabCostPermissions from "@/components/settings/DoctorLabCostPermissions";
import { useDoctorEditors } from "./DoctorPermissionEditor";
import DoctorSchedulingPermissions from "@/components/settings/DoctorSchedulingPermissions";
import { StaffFinanceEditor } from "@/components/settings/staff-finance-editor";
import RolePermissionsEditor from "@/components/settings/RolePermissionsEditor";
import ModuleVisibilitySection from "@/components/settings/ModuleVisibilitySection";
import FullBackupDownloadPermission from "@/components/settings/FullBackupDownloadPermission";
import {
  RECEPTION_DEFERRED_OR_BLOCKED_NOTES,
  RECEPTION_EDITOR_KEYS,
  RECEPTION_PERMISSION_DEFAULTS,
  RECEPTION_PERMISSION_SPECS,
  RECEPTION_SPEC_MAP,
  findMissingReceptionPrerequisites,
  type ReceptionEditorKey,
  type ReceptionGrants,
} from "@/lib/reception-permissions-catalog";
import {
  ACTION_KIND_LABEL_AR,
  CLASSIC_TO_MINI_GAP_NOTES,
  OWNER_RESERVED_OPERATIONS,
  RECEPTION_ACTION_KINDS,
  type ManagedStaffRole,
} from "@/lib/staff-role-permissions-catalog";
import { PERMISSION_ORIGIN_LABEL_AR, type PermissionOriginState } from "@/lib/permission-origin-state";

type Key = ReceptionEditorKey;
type GrantView = { id: number; revision: string; grants: ReceptionGrants; origins?: Partial<Record<Key, PermissionOriginState>> };
type Employee = { id: number; username: string; displayName: string; role: Role };
type Audit = { id: string; actor: string; createdAt: string; reason?: string | null; changes: Partial<Record<Key, boolean>> };
const keys = RECEPTION_EDITOR_KEYS;

export default function StaffPermissionsSection({ onClose, onEditReception, onNavigationBlockedChange, initialSelectedId = null }: {
  onClose: () => void;
  onNavigationBlockedChange?: (blocked: boolean) => void;
  onEditReception: (id: number, intent: "profile" | "password") => Promise<void>;
  initialSelectedId?: number | null;
}) {
  const [staff, setStaff] = useState<Employee[] | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [query, setQuery] = useState("");
  const permissionPanel = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"permissions" | "history">("permissions");
  const [view, setView] = useState<GrantView | null>(null);
  const [audit, setAudit] = useState<Audit[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [draft, setDraft] = useState<ReceptionGrants | null>(null);
  const [capabilityQuery, setCapabilityQuery] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [auditPendingNotice, setAuditPendingNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [patientNavigationBlocked, setPatientNavigationBlocked] = useState(false);
  const [orthoBlocked, setOrthoBlocked] = useState(false);
  const [documentNavigationBlocked, setDocumentNavigationBlocked] = useState(false);
  const [doctorFinanceBlocked, setDoctorFinanceBlocked] = useState(false);
  const [labNavigationBlocked, setLabNavigationBlocked] = useState(false);
  const [financeNavigationBlocked, setFinanceNavigationBlocked] = useState(false);
  const [roleGrantsBlocked, setRoleGrantsBlocked] = useState(false);
  const [moduleVisibilityBlocked, setModuleVisibilityBlocked] = useState(false);
  const [moduleVisibilityRevision, setModuleVisibilityRevision] = useState(0);
  const [visibilityExternalRefresh, setVisibilityExternalRefresh] = useState(0);
  const [roleAuditRevision, setRoleAuditRevision] = useState(0);
  const [reload, setReload] = useState(0);
  const [openingProfile, setOpeningProfile] = useState(false);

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

  const selected = staff?.find((person) => person.id === selectedId);
  const doctorEditors = useDoctorEditors(selected?.role === "doctor" ? selected.id : null);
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
  const missingPrerequisites = draft && view?.id === activeReceptionId ? findMissingReceptionPrerequisites(draft) : [];
  const hasDefaultDiff = draft && view?.id === activeReceptionId ? keys.some((key) => draft[key] !== RECEPTION_PERMISSION_DEFAULTS[key]) : false;
  const normalizedCapQuery = capabilityQuery.trim().toLowerCase();
  // Visibility and operational grants share one raw permission document/revision.
  // Keep only one editor dirty at a time so refreshing the other revision cannot
  // silently discard an unsaved draft (including reception and role-specific grants).
  const operationalDraftPending = openingProfile || busy || auditLoading || changes.length > 0 ||
    roleGrantsBlocked || financeNavigationBlocked || labNavigationBlocked || doctorFinanceBlocked ||
    orthoBlocked || documentNavigationBlocked || patientNavigationBlocked;
  const navigationBlocked = operationalDraftPending || moduleVisibilityBlocked;
  useLayoutEffect(() => {
    onNavigationBlockedChange?.(navigationBlocked);
    return () => onNavigationBlockedChange?.(false);
  }, [navigationBlocked, onNavigationBlockedChange]);
  const normalizedStaffQuery = query.trim().toLowerCase();
  const filteredStaff = staff?.filter((person) =>
    `${person.displayName} ${person.username} ${ROLE_LABEL[person.role]}`.toLowerCase().includes(normalizedStaffQuery));
  function select(id: number | null) {
    if (id === selectedId || navigationBlocked) return;
    setSelectedId(id);
    setRoleAuditRevision(0);
    setModuleVisibilityRevision(0);
    setVisibilityExternalRefresh(0);
    setView(null);
    setAudit(null);
    setDraft(null);
    setCapabilityQuery("");
    setReason("");
    setError("");
    setStatus("");
    setAuditPendingNotice(false);
  }
  function discardDraft() {
    setDraft(view?.grants ?? null);
    setReason("");
    setStatus("");
    setAuditPendingNotice(false);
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
    if (busy || auditLoading || !view || !draft || view.id !== activeReceptionId || !changes.length || !reason.trim() || missingPrerequisites.length > 0) return;
    setBusy(true);
    setError("");
    setStatus("");
    setAuditPendingNotice(false);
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
      setVisibilityExternalRefresh((n) => n + 1);
      notifyStaffAccessUpdated(view.id);
      if (js.auditPending === true) {
        setAuditPendingNotice(true);
        setStatus("حُفظ السحب العاجل للأذونات؛ سيكتمل إثبات السجل تلقائيًا عند توفر التدقيق.");
      } else {
        setAuditPendingNotice(false);
        setStatus("حُفظت الأذونات وسُجّل التغيير.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر التحقق من الحفظ.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="staff-permissions" aria-label="صلاحيات الطاقم حسب الوحدات" dir="rtl" className="mb-6 scroll-mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onClose} disabled={navigationBlocked} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <ArrowRight aria-hidden="true" className="h-4 w-4" />قائمة الحسابات
          </button>
          <div>
            <h2 className="text-base font-black text-navy-900">صلاحيات الطاقم حسب الوحدات</h2>
            <p className="text-xs text-slate-500">اختر الموظف بالاسم. ما تعدّله يبقى مسودة حتى الحفظ، والوصول الفعلي يخضع لنطاق الموظف وضوابط العملية.</p>
          </div>
        </div>
      <div role="tablist" aria-label="عرض أذونات الموظف" className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-bold">
        {(["permissions", "history"] as const).map(value => <button key={value} type="button" role="tab"
          id={`staff-${value}-tab`} aria-controls={`staff-${value}-panel`} aria-selected={tab === value} tabIndex={tab === value ? 0 : -1}
          onClick={() => setTab(value)} onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? "permissions" : event.key === "End" ? "history" : value === "permissions" ? "history" : "permissions";
            setTab(next);
            document.getElementById(`staff-${next}-tab`)?.focus();
          }}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 py-2 text-slate-600 aria-selected:bg-white aria-selected:text-navy-900 aria-selected:shadow-sm">
          {value === "permissions" ? <><Shield aria-hidden="true" className="h-4 w-4" />الصلاحيات</> : <><Clock aria-hidden="true" className="h-4 w-4" />سجل التغييرات</>}
        </button>)}
      </div>
      </header>
      {navigationBlocked && <p role="status" className="px-4 py-2 text-xs text-amber-900">أكمل العملية الحالية أو احفظ المسودة أو تجاهلها قبل تغيير الموظف أو إغلاق اللوحة.</p>}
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
      {staff !== null && (
        <div className="grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)]">
          <aside className="space-y-3 border-b border-slate-200 bg-slate-50/50 p-4 lg:border-b-0 lg:border-l">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
              <span className="inline-flex items-center gap-1.5"><Users aria-hidden="true" className="h-4 w-4" />اختر الموظف</span>
              <span className="tabular-nums text-slate-500">{staff.length}</span>
            </div>
            <select aria-label="اختيار الموظف" value={selectedId ?? ""} disabled={navigationBlocked}
              onChange={(event) => select(event.target.value ? Number(event.target.value) : null)}
              className="min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-bold text-navy-900 lg:hidden">
              <option value="">اختر موظفًا</option>
              {staff.map(person => <option key={person.id} value={person.id}>{person.displayName} — {ROLE_LABEL[person.role]}</option>)}
            </select>
            <div className="hidden space-y-2 lg:block">
              <label htmlFor="permission-staff-search" className="sr-only">اختر الموظف</label>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-slate-400" />
                <input id="permission-staff-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
                  placeholder="بحث عن موظف…" className="min-h-11 w-full rounded-lg border border-slate-200 bg-white pe-3 ps-9 text-sm" />
              </div>
              <ul className="max-h-[34rem] space-y-1 overflow-y-auto">
                {filteredStaff?.map(person => <li key={person.id}>
                  <button type="button" aria-pressed={person.id === selectedId} disabled={navigationBlocked}
                    onClick={() => select(person.id)}
                    className="w-full rounded-lg border border-transparent px-3 py-2 text-start text-sm hover:bg-white aria-pressed:border-brand-blue aria-pressed:bg-brand-blue/5 disabled:opacity-70">
                    <span className="block break-words font-bold text-navy-900">{person.displayName}</span>
                    <span className="flex flex-wrap justify-between gap-1 text-xs text-slate-600"><span>{ROLE_LABEL[person.role]}</span><span dir="ltr">@{person.username}</span></span>
                  </button>
                </li>)}
              </ul>
              {filteredStaff?.length === 0 && <p className="text-xs text-slate-600">لا يوجد موظف مطابق للبحث.</p>}
            </div>
          </aside>
          <section className="min-w-0 space-y-4 p-3 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-black text-navy-900">{selected?.displayName ?? "اختر موظفًا لمراجعة أذوناته"}</h3>
                {selected && <p className="text-xs text-slate-600">الدور الحالي: {ROLE_LABEL[selected.role]} · <span dir="ltr">@{selected.username}</span></p>}
              </div>
              {activeReceptionId !== null && <button type="button" disabled={navigationBlocked} onClick={() => {
                setView(null); setDraft(null); setAudit(null); setStatus(""); setError(""); setReload(n => n + 1); setVisibilityExternalRefresh(n => n + 1);
              }} className="min-h-11 rounded-lg border border-slate-200 px-3 text-xs font-bold disabled:opacity-50">تحديث الأذونات</button>}
            </div>
            {activeReceptionId !== null && <div className="space-y-1">
              <button type="button" disabled={openingProfile || busy || auditLoading || changes.length > 0}
                onClick={async () => {
                  setOpeningProfile(true);
                  try { await onEditReception(activeReceptionId, "profile"); }
                  finally { setOpeningProfile(false); }
                }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:opacity-50">
                {openingProfile ? "جارٍ فتح الحساب…" : "تعديل ملف حساب الاستقبال"}
              </button>
              <button type="button" disabled={openingProfile || busy || auditLoading || changes.length > 0}
                onClick={async () => {
                  setOpeningProfile(true);
                  try { await onEditReception(activeReceptionId, "password"); }
                  finally { setOpeningProfile(false); }
                }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:opacity-50">
                إعادة تعيين كلمة مرور الاستقبال
              </button>
              <p className="text-xs text-slate-500">إعادة التعيين للمالك فقط؛ يفتح الأمر حقل كلمة المرور في محرر الحساب ولا يحفظ قبل تأكيدك هناك. لا يعرض سجل الأذونات تغييرات كلمة المرور.</p>
              <p className="text-xs text-slate-500">يفتح محرر الحساب الحالي. احفظ مسودة الأذونات أو تجاهلها أولًا. تعديل الملف لا يظهر في سجل أذونات الاستقبال.</p>
            </div>}
            <div ref={permissionPanel} id="staff-permissions-panel" role="tabpanel" aria-labelledby="staff-permissions-tab" hidden={tab !== "permissions"} className="space-y-4">
            {selected && <FullBackupDownloadPermission key={selected.id} staffId={selected.id} />}
            {selected && <div className="flex flex-wrap gap-2">
              {([["توسيع الوحدات", true], ["طيّ الوحدات", false]] as const).map(([label, open]) => (
                <button key={label} type="button" onClick={() => {
                  permissionPanel.current?.querySelectorAll<HTMLDetailsElement>("details[data-permission-module], details[data-backup-download-permission], #staff-ortho-permissions").forEach(details => { details.open = open; });
                }} className="min-h-11 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700">{label}</button>
              ))}
            </div>}
            {operationalDraftPending && <p role="status" className="text-xs text-amber-800">احفظ أو تجاهل مسودة الأذونات قبل تعديل إظهار الوحدات.</p>}
            {selected && (
              <fieldset disabled={operationalDraftPending} className="m-0 min-w-0 border-0 p-0">
                <legend className="sr-only">إعدادات إظهار الوحدات</legend>
              <ModuleVisibilitySection
                key={`module-visibility-${selected.id}`}
                staffId={selected.id}
                role={selected.role}
                displayName={selected.displayName}
                tab="permissions"
                effectivePermissions={activeReceptionId !== null ? (view?.id === selected.id ? view.grants : null) : undefined}
                refreshRevision={visibilityExternalRefresh}
                onNavigationBlockedChange={setModuleVisibilityBlocked}
                onSaved={() => {
                  setModuleVisibilityRevision((n) => n + 1);
                  if (activeReceptionId !== null) setReload((n) => n + 1);
                }}
              />
              </fieldset>
            )}
            {moduleVisibilityBlocked && <p role="status" className="text-xs text-amber-800">احفظ أو تجاهل مسودة إظهار الوحدات قبل تعديل الأذونات.</p>}
            <fieldset disabled={moduleVisibilityBlocked} className="m-0 min-w-0 space-y-4 border-0 p-0">
              <legend className="sr-only">أذونات التشغيل</legend>
            {selected && (
              <details open id="staff-ortho-permissions" className="scroll-mt-4 rounded-xl border border-blue-200 bg-white p-4">
                <summary className="cursor-pointer font-bold text-navy-900">صلاحيات وحدة تقويم الأسنان</summary>
                <div className="mt-3">
                  {selected.role === "doctor" ? (
                    <DoctorOrthoPermissions key={selected.id} staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setOrthoBlocked} />
                  ) : (
                    <p className="text-sm text-slate-600">التحكم الفردي بقيود استديو التقويم متاح لحساب الطبيب فقط. لا يغيّر هذا القسم صلاحيات هذا الدور. اختر حساب طبيب من قائمة الموظفين لعرض القيود.</p>
                  )}
                </div>
              </details>
            )}
            {selected && activeReceptionId === null && (
              <RolePermissionsEditor
                key={`role-grants-${selected.id}-${moduleVisibilityRevision}`}
                staffId={selected.id}
                role={selected.role as ManagedStaffRole}
                tab="permissions"
                onNavigationBlockedChange={setRoleGrantsBlocked}
                onSaved={() => {
                  setRoleAuditRevision((n) => n + 1);
                  setVisibilityExternalRefresh((n) => n + 1);
                }}
                moduleExtras={selected.role === "doctor" ? {
                  patients: <>
                    <DoctorPatientCreationPermission staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setPatientNavigationBlocked} />
                    <DoctorDocumentPermissions staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setDocumentNavigationBlocked} />
                  </>,
                  appointments: <DoctorSchedulingPermissions staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setFinanceNavigationBlocked} />,
                  lab: <DoctorLabCostPermissions staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setLabNavigationBlocked} />,
                  finance: <DoctorFinancePermissions staffId={selected.id} editors={doctorEditors} onNavigationBlockedChange={setDoctorFinanceBlocked} />,
                } : activeFinance ? {
                  finance: <StaffFinanceEditor staffId={activeFinance.id} role={activeFinance.role} displayName={activeFinance.displayName} onNavigationBlockedChange={setFinanceNavigationBlocked} />,
                } : undefined}
              />
            )}
            {activeReceptionId !== null && !draft && !error && <p role="status" className="text-sm">جارٍ تحميل الأذونات…</p>}
            {view && draft && view.id === activeReceptionId && (
              <>
                <fieldset className="space-y-4 rounded-xl border border-slate-200 p-4" disabled={openingProfile || busy}>
                  <legend className="px-1 text-sm font-bold">أذونات الاستقبال ({RECEPTION_EDITOR_KEYS.length} صلاحية حسب الوحدات)</legend>
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                      <label htmlFor="permission-capability-search" className="block text-xs font-bold text-slate-700">بحث في صلاحيات الاستقبال</label>
                      <input
                        id="permission-capability-search"
                        type="search"
                        value={capabilityQuery}
                        onChange={(e) => setCapabilityQuery(e.currentTarget.value)}
                        placeholder="ابحث بالصلاحية أو الوحدة أو المعرّف"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={openingProfile || busy || !hasDefaultDiff}
                      onClick={() => setDraft({ ...RECEPTION_PERMISSION_DEFAULTS })}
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
                    {classicPermissionSections(RECEPTION_PERMISSION_SPECS).map((mod) => {
                      const moduleSpecs = mod.entries;
                      const visibleSpecs = normalizedCapQuery
                        ? moduleSpecs.filter((spec) => {
                            const hay = `${mod.titleAr} ${spec.labelAr} ${spec.descriptionAr} ${spec.scopeNoteAr ?? ""} ${spec.classicCapability} ${spec.key}`.toLowerCase();
                            return hay.includes(normalizedCapQuery);
                          })
                        : moduleSpecs;
                      if (normalizedCapQuery && !visibleSpecs.length && !mod.titleAr.toLowerCase().includes(normalizedCapQuery)) return null;
                      const grantedCount = moduleSpecs.filter((spec) => view.grants[spec.key] === true).length;
                      const draftCount = moduleSpecs.filter((spec) => draft[spec.key] !== view.grants[spec.key]).length;
                      return (
                        <details key={mod.id} data-permission-module={mod.id} open className="rounded-xl border border-slate-200 bg-white p-3">
                          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-bold text-navy-900">
                            <span>{mod.titleAr}</span>
                            <span className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">{grantedCount} / {moduleSpecs.length} مفعّل محفوظ</span>
                              {draftCount > 0 && (
                                <span className="rounded-full bg-blue-100 px-2 py-0.5 font-bold text-blue-900">{draftCount} في المسودة</span>
                              )}
                            </span>
                          </summary>
                          <div className="mt-3 space-y-2">
                            {!moduleSpecs.length && <p className="text-xs text-slate-600">لا يوجد تحكم فردي للاستقبال في هذه الوحدة من هنا؛ تبقى ضوابط النظام والدور سارية.</p>}
                            {visibleSpecs.map((spec) => {
                              const checked = draft[spec.key];
                              const saved = view.grants[spec.key] === true;
                              const origin = view.origins?.[spec.key];
                              const isDraftChange = checked !== saved;
                              const originClass =
                                !origin || origin === "inherited"
                                  ? "bg-slate-200 text-slate-800"
                                  : origin === "explicit_grant"
                                    ? "bg-emerald-100 text-emerald-900 font-bold"
                                    : "bg-rose-100 text-rose-900 font-bold";
                              const inputId = `reception-perm-${spec.key}`;
                              return (
                                <div key={spec.key} data-permission-key={spec.key} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2.5 text-sm">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <label htmlFor={inputId} className="cursor-pointer font-bold text-navy-900">
                                          {spec.labelAr}
                                        </label>
                                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-900">
                                          {ACTION_KIND_LABEL_AR[RECEPTION_ACTION_KINDS[spec.key]]}
                                        </span>
                                        <span className={`rounded-full px-2 py-0.5 text-[11px] ${originClass}`}>
                                          {saved ? "محفوظ: مفعّل" : "محفوظ: غير مفعّل"}
                                          {origin ? ` · ${PERMISSION_ORIGIN_LABEL_AR[origin]}` : ""}
                                        </span>
                                        {isDraftChange && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                                          مسودة: {checked ? "منح" : "سحب"}
                                        </span>}
                                        {spec.sensitive && (
                                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-900">حساس</span>
                                        )}
                                      </div>
                                      <p className="text-xs text-slate-600">{spec.descriptionAr}</p>
                                      {spec.scopeNoteAr && (
                                        <p className="text-[11px] font-medium text-slate-700">النطاق: {spec.scopeNoteAr}</p>
                                      )}
                                      {spec.prerequisites && spec.prerequisites.length > 0 && (
                                        <p className="text-[11px] text-amber-800">
                                          يتطلب مسبقًا: {spec.prerequisites.map((req) => RECEPTION_SPEC_MAP[req].labelAr).join("، ")}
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
                    <h3 className="text-sm font-bold">مراجعة قبل الحفظ</h3>
                    <ul className="space-y-1 text-sm">
                      {changes.map((key) => <li key={key}>{draft[key] ? "منح" : "سحب"}: {RECEPTION_SPEC_MAP[key].labelAr}</li>)}
                    </ul>
                    <label htmlFor="permission-change-reason" className="block text-sm font-bold">سبب التغيير</label>
                    <textarea id="permission-change-reason" disabled={openingProfile || busy} value={reason} maxLength={240} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={openingProfile || busy || auditLoading || !reason.trim() || missingPrerequisites.length > 0} onClick={() => void save()} className="rounded-lg bg-brand-blue px-4 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ الأذونات</button>
                      <button type="button" disabled={openingProfile || busy} onClick={discardDraft} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm">تجاهل التعديلات</button>
                    </div>
                  </section>
                )}
                <details className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
                  <summary className="cursor-pointer font-bold text-slate-800">صلاحيات من Classic تبقى محجوبة أو مؤجّلة في الاستقبال ({RECEPTION_DEFERRED_OR_BLOCKED_NOTES.length})</summary>
                  <ul className="mt-2 space-y-2 text-xs text-slate-700">
                    {RECEPTION_DEFERRED_OR_BLOCKED_NOTES.map((note) => (
                      <li key={note.classicKey} className="rounded-lg border border-slate-200 bg-white p-2.5">
                        <p className="font-bold text-navy-900">{note.titleAr} <span className="font-normal text-slate-500">({note.statusAr})</span></p>
                        <p className="mt-0.5 text-slate-600">{note.reasonAr}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
            </fieldset>
            <details className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-sm">
              <summary className="cursor-pointer font-bold text-amber-950">عمليات محجوزة للمالك الموثّق — خاص بالمالك ({OWNER_RESERVED_OPERATIONS.length})</summary>
              <p className="mt-1 text-xs text-amber-900">هذه العمليات لا تُفوّض عبر اللوحة لأي موظف أو مدير، ولا تُعرض كمفاتيح تعديل.</p>
              <ul className="mt-2 space-y-2 text-xs">
                {OWNER_RESERVED_OPERATIONS.map((item) => (
                  <li key={item.key} className="rounded-lg border border-amber-200 bg-white p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-navy-900">{item.titleAr}</span>
                      <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-950">خاص بالمالك</span>
                    </div>
                    <p className="mt-0.5 text-slate-600">{item.descriptionAr}</p>
                  </li>
                ))}
              </ul>
            </details>
            <details className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
              <summary className="cursor-pointer font-bold text-slate-800">فروقات Classic ↔ Mini والحقوق غير المضافة ({CLASSIC_TO_MINI_GAP_NOTES.length})</summary>
              <ul className="mt-2 space-y-2 text-xs text-slate-700">
                {CLASSIC_TO_MINI_GAP_NOTES.map((note) => (
                  <li key={note.classicKey} className="rounded-lg border border-slate-200 bg-white p-2.5">
                    <p className="font-bold text-navy-900">{note.titleAr} <span className="font-normal text-slate-500">({note.roleScopeAr} · {note.statusAr})</span></p>
                    <p className="mt-0.5 text-slate-600">{note.reasonAr}</p>
                  </li>
                ))}
              </ul>
            </details>
            </div>
            <div id="staff-history-panel" role="tabpanel" aria-labelledby="staff-history-tab" hidden={tab !== "history"} className="space-y-3">
              {selected && (
                <ModuleVisibilitySection
                  key={`module-visibility-history-${selected.id}-${moduleVisibilityRevision}`}
                  staffId={selected.id}
                  role={selected.role}
                  displayName={selected.displayName}
                  tab="history"
                  historyActive={tab === "history"}
                  refreshRevision={moduleVisibilityRevision}
                />
              )}
              {selected && activeReceptionId === null && (
                <RolePermissionsEditor
                  key={`role-history-${selected.id}-${roleAuditRevision}`}
                  staffId={selected.id}
                  role={selected.role as ManagedStaffRole}
                  tab="history"
                  historyActive={tab === "history"}
                  refreshHistory={roleAuditRevision > 0}
                />
              )}
              {activeReceptionId !== null && (
                <>
                  <h3 className="text-sm font-bold">سجل أذونات الاستقبال فقط</h3>
                  <p className="text-sm text-slate-600">يعرض تغييرات أذونات الاستقبال المحفوظة من هذه اللوحة للموظف المختار. ليس سجلًا شاملًا للحسابات أو الأدوار الأخرى، ولا يعرض التعديلات غير المحفوظة.</p>
                  <p className="text-xs text-slate-500">يعرض آخر 20 حدثًا مرشحًا من هذا المسار، وقد يقل العدد بعد استبعاد السجلات غير المتوافقة. تعديلات محرر الحساب القديم ليست ضمن هذا السجل.</p>
                </>
              )}
              {!selected && <p className="text-sm text-slate-600">اختر موظفًا لقراءة سجل صلاحياته.</p>}
              {view && draft && view.id === activeReceptionId && <>
                <div className="space-y-2 border-t border-slate-200 pt-3">
                  <button type="button" disabled={openingProfile || busy || auditLoading} onClick={() => void loadAudit()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold">
                    {auditLoading ? "جارٍ التحميل…" : "تحميل سجل أذونات الاستقبال"}
                  </button>
                  {audit?.length === 0 && <p className="text-sm text-slate-600">لا توجد تغييرات مسجّلة من لوحة أذونات الاستقبال لهذا الموظف.</p>}
                  {audit && audit.length > 0 && (
                    <ul aria-label="سجل أذونات الاستقبال" className="space-y-2">
                      {audit.map((entry) => (
                        <li key={entry.id} className="rounded-lg border border-slate-200 p-2 text-sm">
                          <p className="font-bold">{entry.actor} · <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK })}</time></p>
                          <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">سبب التغيير: {entry.reason || "غير مسجّل في هذا الحدث"}</p>
                          <ul className="mt-1 text-slate-700">
                            {keys.filter((key) => typeof entry.changes[key] === "boolean").map((key) => <li key={key}>{entry.changes[key] ? "منح" : "سحب"}: {RECEPTION_SPEC_MAP[key].labelAr}</li>)}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>}
              {activeReceptionId !== null && !draft && !error && <p role="status" className="text-sm">جارٍ تحميل بيانات الموظف…</p>}
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
