"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import type { Role } from "@/lib/roles";
import {
  DEFAULT_MODULE_VISIBILITY,
  MODULE_VISIBILITY_KEYS,
  MODULE_VISIBILITY_SPECS,
  MODULE_VISIBILITY_SPEC_MAP,
  isModulePermittedForStaff,
  type ModuleVisibilityKey,
  type ModuleVisibilityMap,
} from "@/lib/module-visibility";

type VisibilityView = {
  id: number;
  role: Role;
  revision: string;
  visibility: ModuleVisibilityMap;
  explicitKeys?: ModuleVisibilityKey[];
};

type VisibilityAuditEntry = {
  id: string;
  actor: string;
  actorDisplayName?: string | null;
  createdAt: string;
  reason?: string | null;
  changes: Partial<Record<ModuleVisibilityKey, boolean>>;
  before?: Partial<Record<ModuleVisibilityKey, boolean>>;
  after?: Partial<Record<ModuleVisibilityKey, boolean>>;
};

export default function ModuleVisibilitySection({
  staffId,
  role,
  displayName,
  tab,
  effectivePermissions,
  onNavigationBlockedChange,
  onSaved,
  historyActive = false,
  refreshRevision = 0,
}: {
  staffId: number;
  role: Role;
  displayName: string;
  tab: "permissions" | "history";
  effectivePermissions?: Readonly<Record<string, boolean>> | null;
  onNavigationBlockedChange?: (blocked: boolean) => void;
  onSaved?: () => void;
  historyActive?: boolean;
  refreshRevision?: number;
}) {
  const [view, setView] = useState<VisibilityView | null>(null);
  const [draft, setDraft] = useState<ModuleVisibilityMap | null>(null);
  const [loadedEffectivePermissions, setLoadedEffectivePermissions] = useState<Readonly<Record<string, boolean>> | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [audit, setAudit] = useState<VisibilityAuditEntry[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditRequest, setAuditRequest] = useState(0);
  const loadedTargetRef = useRef<string | null>(null);

  const url = `/api/staff-access/${staffId}/module-visibility`;
  const hasExternalEffectivePermissions = effectivePermissions !== undefined;

  useEffect(() => {
    if (tab !== "permissions") return;
    const cancel = new AbortController();
    const targetKey = `${staffId}:${role}`;
    const isTargetChange = loadedTargetRef.current !== targetKey;
    loadedTargetRef.current = targetKey;
    if (isTargetChange) {
      setView(null);
      setDraft(null);
      setLoadedEffectivePermissions(null);
      setStatus("");
      setReason("");
    }
    setError("");

    const roleGrantsPromise =
      !hasExternalEffectivePermissions && role !== "reception"
        ? fetch(`/api/staff-access/${staffId}/role-grants`, { cache: "no-store", signal: cancel.signal })
            .then(async (res) => {
              if (!res.ok) return null;
              const js = await res.json().catch(() => null);
              if (js?.staff?.id === staffId && js.staff.grants && typeof js.staff.grants === "object") {
                return js.staff.grants as Readonly<Record<string, boolean>>;
              }
              return null;
            })
            .catch(() => null)
        : Promise.resolve(null);

    void Promise.all([
      fetch(url, { cache: "no-store", signal: cancel.signal }).then(async (res) => {
        const js = await res.json();
        if (!res.ok || js.staff?.id !== staffId) {
          throw new Error(js.message ?? "تعذّر تحميل إعدادات إظهار وإخفاء الوحدات.");
        }
        return js.staff as VisibilityView;
      }),
      roleGrantsPromise,
    ])
      .then(([staffView, roleGrants]) => {
        if (!cancel.signal.aborted) {
          setView(staffView);
          setDraft({ ...staffView.visibility });
          if (!hasExternalEffectivePermissions) {
            setLoadedEffectivePermissions(roleGrants);
          }
        }
      })
      .catch((e) => {
        if (!cancel.signal.aborted) {
          setError(e instanceof Error ? e.message : "تعذّر تحميل إعدادات إظهار وإخفاء الوحدات.");
        }
      });
    return () => cancel.abort();
  }, [staffId, role, url, reload, refreshRevision, tab, hasExternalEffectivePermissions]);

  useEffect(() => {
    if (tab !== "history" || !historyActive) return;
    const cancel = new AbortController();
    setAuditLoading(true);
    setError("");
    void fetch(`${url}?view=audit`, { cache: "no-store", signal: cancel.signal })
      .then(async (res) => {
        const js = await res.json();
        if (!res.ok || js.staffId !== staffId || !Array.isArray(js.audit)) {
          throw new Error(js.message ?? "تعذّر تحميل سجل إظهار وإخفاء الوحدات.");
        }
        if (!cancel.signal.aborted) {
          setAudit(js.audit);
        }
      })
      .catch((e) => {
        if (!cancel.signal.aborted) {
          setError(e instanceof Error ? e.message : "تعذّر تحميل سجل إظهار وإخفاء الوحدات.");
        }
      })
      .finally(() => {
        if (!cancel.signal.aborted) setAuditLoading(false);
      });
    return () => cancel.abort();
  }, [tab, historyActive, staffId, url, auditRequest, refreshRevision]);

  const changes =
    view && draft && view.id === staffId
      ? MODULE_VISIBILITY_KEYS.filter((key) => view.visibility[key] !== draft[key])
      : [];
  const hasDefaultDiff =
    draft && view?.id === staffId
      ? MODULE_VISIBILITY_KEYS.some((key) => draft[key] !== DEFAULT_MODULE_VISIBILITY[key])
      : false;

  useLayoutEffect(() => {
    if (tab !== "permissions") return;
    onNavigationBlockedChange?.(busy || changes.length > 0);
    return () => onNavigationBlockedChange?.(false);
  }, [tab, busy, changes.length, onNavigationBlockedChange]);

  function discardDraft() {
    setDraft(view ? { ...view.visibility } : null);
    setReason("");
    setError("");
    setStatus("");
  }

  async function save() {
    if (busy || !view || !draft || view.id !== staffId || !changes.length || !reason.trim()) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: view.revision,
          visibility: Object.fromEntries(changes.map((key) => [key, draft[key]])),
          reason: reason.trim(),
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
        throw new Error(js.message ?? "تعذّر حفظ إعدادات إظهار وإخفاء الوحدات.");
      }
      setView(js.staff);
      setDraft({ ...js.staff.visibility });
      setReason("");
      setAudit(null);
      setStatus("حُفظت اختيارات إظهار وإخفاء الوحدات وتنعكس فورًا في قائمة الكمبيوتر والجوال.");
      notifyStaffAccessUpdated(staffId);
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر حفظ إعدادات إظهار وإخفاء الوحدات.");
    } finally {
      setBusy(false);
    }
  }

  if (tab === "history") {
    return (
      <section aria-label="سجل إظهار وإخفاء الوحدات" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-navy-900">سجل إظهار وإخفاء الوحدات</h3>
            <p className="text-xs text-slate-600">
              توثيق تغييرات ظهور الوحدات في القائمة لهذا الحساب باسم المالك والوقت والسبب.
            </p>
          </div>
          <button
            type="button"
            disabled={auditLoading}
            onClick={() => setAuditRequest((n) => n + 1)}
            className="min-h-10 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 disabled:opacity-50"
          >
            {auditLoading ? "جارٍ التحميل…" : "تحديث السجل"}
          </button>
        </div>
        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs text-rose-900">{error}</p>}
        {audit?.length === 0 && (
          <p className="text-xs text-slate-600">لا توجد تغييرات مسجّلة على إظهار وإخفاء الوحدات لهذا الموظف.</p>
        )}
        {audit && audit.length > 0 && (
          <ul aria-label="قائمة سجل إظهار وإخفاء الوحدات" className="space-y-2">
            {audit.map((entry) => (
              <li key={entry.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm">
                <p className="font-bold text-navy-900">
                  {entry.actorDisplayName ? `${entry.actorDisplayName} (@${entry.actor})` : entry.actor}
                  {" · "}
                  <time dateTime={entry.createdAt}>
                    {new Date(entry.createdAt).toLocaleString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK })}
                  </time>
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-600">
                  سبب التغيير: {entry.reason || "غير مسجّل"}
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-slate-800">
                  {MODULE_VISIBILITY_KEYS.filter((key) => typeof entry.changes[key] === "boolean").map((key) => (
                    <li key={key}>
                      {entry.changes[key] ? "إظهار" : "إخفاء"} وحدة «{MODULE_VISIBILITY_SPEC_MAP[key].labelAr}»
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <details
      open
      id="staff-module-visibility"
      data-module-visibility-panel="true"
      className="scroll-mt-4 rounded-xl border border-indigo-200 bg-white p-4"
    >
      <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-black text-navy-900">
        <span>إظهار وإخفاء الوحدات ({MODULE_VISIBILITY_SPECS.length} وحدة)</span>
        {view && draft && (
          <span className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
            <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 font-bold text-indigo-900">
              {MODULE_VISIBILITY_KEYS.filter((k) => view.visibility[k]).length} / {MODULE_VISIBILITY_KEYS.length} ظاهرة
            </span>
            {changes.length > 0 && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-950">
                {changes.length} في المسودة
              </span>
            )}
          </span>
        )}
      </summary>

      <div className="mt-3 space-y-3">
        <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 p-3 text-xs leading-relaxed text-indigo-950">
          <p className="font-bold">فصل تام بين إظهار الوحدة في القائمة وبين صلاحيات التشغيل:</p>
          <p className="mt-1">
            التحكم هنا يخص إظهار أو إخفاء الوحدة في قائمة الكمبيوتر والجوال لحساب <bdi className="font-bold">{displayName}</bdi> فقط.
            إظهار وحدة <strong>لا يمنح</strong> أي صلاحية عملية تلقائيًا، وإخفاء وحدة <strong>لا يسحب</strong> صلاحياتها على الخادم — المنع الفعلي للطلبات المباشرة يُضبط من قسم صلاحيات العمليات أدناه.
          </p>
        </div>

        {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs font-bold text-rose-900">{error}</p>}
        {status && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">{status}</p>}
        {!draft && !error && <p role="status" className="text-xs text-slate-600">جارٍ تحميل إعدادات إظهار الوحدات…</p>}

        {view && draft && view.id === staffId && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">اختر الوحدات الظاهرة لهذا الموظف بشكل مستقل عن بقية الموظفين.</p>
              <button
                type="button"
                disabled={busy || !hasDefaultDiff}
                onClick={() => setDraft({ ...DEFAULT_MODULE_VISIBILITY })}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                إظهار جميع الوحدات (الافتراضي)
              </button>
            </div>

            <fieldset disabled={busy} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <legend className="sr-only">التحكم بظهور كل وحدة في قائمة الكمبيوتر والجوال</legend>
              {MODULE_VISIBILITY_SPECS.map((spec) => {
                const checked = draft[spec.key];
                const saved = view.visibility[spec.key];
                const isChanged = checked !== saved;
                const resolvedEffectivePermissions = effectivePermissions ?? loadedEffectivePermissions;
                const staffPermitsModule = isModulePermittedForStaff(spec.key, {
                  role,
                  effectivePermissions: resolvedEffectivePermissions,
                });
                const inputId = `module-visibility-${staffId}-${spec.key}`;

                return (
                  <div
                    key={spec.key}
                    data-module-visibility-key={spec.key}
                    className={`rounded-xl border px-3 py-2.5 text-sm transition-colors ${
                      isChanged
                        ? "border-amber-300 bg-amber-50/50"
                        : saved
                          ? "border-slate-200 bg-slate-50/70"
                          : "border-rose-200 bg-rose-50/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label htmlFor={inputId} className="cursor-pointer font-bold text-navy-900">
                            {spec.labelAr}
                          </label>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                              saved ? "bg-emerald-100 text-emerald-900" : "bg-rose-100 text-rose-900"
                            }`}
                          >
                            {saved ? "محفوظ: ظاهرة" : "محفوظ: مخفية"}
                          </span>
                          {isChanged && (
                            <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                              مسودة: {checked ? "إظهار" : "إخفاء"}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">{spec.descriptionAr}</p>
                        {!staffPermitsModule && (
                          <p className="text-[11px] font-semibold text-slate-500">
                            خارج صلاحيات هذا الحساب حاليًا — إظهارها هنا لا يمنح صلاحية الوصول إليها.
                          </p>
                        )}
                      </div>
                      <input
                        id={inputId}
                        type="checkbox"
                        aria-label={`إظهار وحدة ${spec.labelAr}`}
                        checked={checked}
                        onChange={(e) => setDraft({ ...draft, [spec.key]: e.currentTarget.checked })}
                        className="mt-1 h-4 w-4 shrink-0 accent-indigo-700"
                      />
                    </div>
                  </div>
                );
              })}
            </fieldset>

            {changes.length > 0 && (
              <section
                aria-label="مراجعة تغييرات إظهار الوحدات قبل الحفظ"
                className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50 p-4"
              >
                <h4 className="text-sm font-bold text-navy-900">مراجعة قبل الحفظ — إظهار وإخفاء الوحدات</h4>
                <ul className="space-y-1 text-xs text-slate-800">
                  {changes.map((key) => (
                    <li key={key}>
                      <span className="font-bold">{draft[key] ? "إظهار" : "إخفاء"}</span>: وحدة «{MODULE_VISIBILITY_SPEC_MAP[key].labelAr}» (الحالي:{" "}
                      {view.visibility[key] ? "ظاهرة" : "مخفية"} ← الجديد: {draft[key] ? "ظاهرة" : "مخفية"})
                    </li>
                  ))}
                </ul>
                <label htmlFor={`module-visibility-reason-${staffId}`} className="block text-xs font-bold text-navy-900">
                  سبب التغيير (إلزامي للتوثيق)
                </label>
                <textarea
                  id={`module-visibility-reason-${staffId}`}
                  rows={2}
                  maxLength={240}
                  disabled={busy}
                  value={reason}
                  onChange={(e) => setReason(e.currentTarget.value)}
                  placeholder="مثال: إخفاء وحدة المخزون من قائمة هذا الموظف لتبسيط الواجهة دون تغيير صلاحيات النظام"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || !reason.trim()}
                    onClick={() => void save()}
                    className="min-h-10 rounded-lg bg-indigo-700 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-800 disabled:opacity-50"
                  >
                    {busy ? "جارٍ الحفظ…" : "حفظ إظهار الوحدات"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={discardDraft}
                    className="min-h-10 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700"
                  >
                    تجاهل التعديلات
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </details>
  );
}
