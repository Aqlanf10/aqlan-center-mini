"use client";

import { ReceptionPermissionHistory } from "./ReceptionPermissionHistory";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { Modal } from "@/components/Modal";
import { ActionButton } from "@/components/PageHeader";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import type { StaffAccessEdit, StaffAccessTarget } from "@/lib/staff-access-types";

type GrantChanges = StaffAccessEdit["grants"];
type Action = StaffAccessTarget["actions"][number];
type Dialog = "review" | "reload" | "template" | null;
const panel = "rounded-2xl border border-slate-200 bg-white shadow-card";
const stateLabel = (allowed: boolean) => (allowed ? "مسموح" : "محجوب");
const pageLabels: Record<string, string> = {
  "/inventory": "المخزون",
  "/hr/directory": "دليل الموظفين",
  "/hr/leaves": "الإجازات",
  "/settings/appointment-services": "خدمات المواعيد",
  "/staff/finance": "عمليات المالية والصندوق",
  "/finance/reports": "التقارير المالية",
  "/staff-clinic": "عمليات ملف المريض",
  "/patients": "ملف المريض",
};
const moduleIcons: Record<string, IconName> = {
  patients: "user",
  clinical: "tooth",
  appointments: "calendar",
  visits: "clipboard",
  finance: "wallet",
  reports: "chart",
  inventory: "box",
  hr: "briefcase",
  settings: "settings",
  staff: "user",
};

function validTarget(value: StaffAccessTarget | null, employee: number): value is StaffAccessTarget {
  return (
    value?.id === employee &&
    typeof value.revision === "string" &&
    value.revision.length > 0 &&
    typeof value.username === "string" &&
    typeof value.displayName === "string" &&
    value.grants != null &&
    value.defaults != null &&
    value.overrides != null &&
    [value.eligible, value.delegable, value.delegated, value.delegationOptions, value.actions].every(
      Array.isArray,
    )
  );
}

export function StaffPermissionEditor({
  employee,
  viewerIsOwner,
  onDirty,
  onSaving,
}: {
  employee: number;
  viewerIsOwner?: boolean;
  onDirty: (value: boolean) => void;
  onSaving: (value: boolean) => void;
}) {
  const [view, setView] = useState<StaffAccessTarget | null>(null);
  const [draft, setDraft] = useState<GrantChanges>({});
  const [delegation, setDelegation] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);
  const saveLock = useRef(false);
  const live = useRef(false);
  const adopt = useCallback((target: StaffAccessTarget) => {
    setView(target);
    setReason("");
    setDraft({});
    setDelegation(target.delegated);
    setStale(false);
    setDialog(null);
  }, []);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      setStatus("");
      try {
        const response = await fetch(`/api/staff-access/${employee}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) {
            setView(null);
            setDraft({});
            setDelegation([]);
          }
          setError(body?.message || "تعذّر تحميل صلاحيات الموظف.");
        } else if (validTarget(body, employee)) adopt(body);
        else setError("تعذّر التحقق من بيانات الصلاحيات. أعد تحميلها.");
      } catch {
        if (!controller.signal.aborted) setError("تعذّر الاتصال بالخادم. أعد تحميل الصلاحيات.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [employee, attempt, adopt]);

  const changedKeys = Object.keys(draft);
  const delegationChanged =
    !!view &&
    (delegation.length !== view.delegated.length || delegation.some((key) => !view.delegated.includes(key)));
  const dirty = changedKeys.length > 0 || delegationChanged;
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);

  if (!view)
    return (
      <div className={`${panel} p-5`} aria-busy={loading}>
        {loading ? (
          <p role="status" className="text-sm text-slate-600">
            جارٍ تحميل الصلاحيات…
          </p>
        ) : (
          <>
            <p role="alert" className="mb-3 text-sm text-danger-900">
              {error}
            </p>
            <ActionButton tone="quiet" type="button" onClick={() => setAttempt((n) => n + 1)}>
              إعادة المحاولة
            </ActionButton>
          </>
        )}
      </div>
    );
  const target = view;
  const actions = target.actions.filter((action) => target.eligible.includes(action.key));
  const query = search.trim().toLowerCase();
  const matches = actions.filter(action =>
    [action.label, action.module, action.scope, action.key, pageLabels[action.page]]
      .some(value => value?.toLowerCase().includes(query)));
  const groups = new Map<string, Action[]>();
  for (const action of matches) {
    const group = groups.get(action.module);
    if (group) group.push(action);
    else groups.set(action.module, [action]);
  }
  const actionName = (key: string) => target.actions.find((action) => action.key === key)?.label ?? key;
  const effective = (key: string) =>
    Object.hasOwn(draft, key) ? (draft[key] ?? target.defaults[key]) === true : target.grants[key] === true;
  const locked = !target.editable || saving || loading || stale;
  const missing = actions.filter(
    (action) =>
      effective(action.key) &&
      action.dependencies?.some(
        (key) =>
          !effective(key) &&
          (Object.hasOwn(draft, key) ||
            Object.hasOwn(draft, action.key) ||
            target.overrides[action.key] === true),
      ),
  );
  // Re-enabling a prerequisite can release an inherited grant that is currently
  // suppressed. Require an explicit choice for that dependent, in either direction.
  const restored = actions.filter(
    (action) =>
      !Object.hasOwn(draft, action.key) &&
      !target.grants[action.key] &&
      (target.overrides[action.key] ?? target.defaults[action.key]) === true &&
      action.dependencies?.some(
        (key) => Object.hasOwn(draft, key) && !target.grants[key] && effective(key),
      ) &&
      action.dependencies.every(effective),
  );
  const unmatched = delegation.filter((key) => !effective(key));
  const delegatedChanges = actions.filter(
    (action) => delegation.includes(action.key) !== target.delegated.includes(action.key),
  );
  const changesCount = changedKeys.length + delegatedChanges.length;
  const role = ROLE_LABEL[target.role as Role] ?? target.role;
  const pending = (key: string) =>
    Object.hasOwn(draft, key) || delegation.includes(key) !== target.delegated.includes(key);
  const hasTemplate = actions.some(
    (action) =>
      target.delegable.includes(action.key) &&
      (Object.hasOwn(target.overrides, action.key) || Object.hasOwn(draft, action.key)),
  );

  function change(key: string, next: boolean | null) {
    setStatus("");
    setError("");
    setDraft((previous) => {
      const result = { ...previous };
      if (next === null ? !Object.hasOwn(target.overrides, key) : next === (target.grants[key] === true))
        delete result[key];
      else result[key] = next;
      return result;
    });
  }
  function applyTemplate() {
    const changes: GrantChanges = {};
    for (const action of actions) {
      if (target.delegable.includes(action.key) && Object.hasOwn(target.overrides, action.key))
        changes[action.key] = null;
    }
    setDraft(changes);
    setStatus("طُبّق قالب الدور على المسودة. راجع التغييرات قبل الحفظ.");
    setError("");
    setDialog(null);
  }
  async function save() {
    if (saveLock.current || locked || !dirty || !reason.trim() || missing.length || restored.length || unmatched.length) return;
    const edit: StaffAccessEdit = { expectedRevision: target.revision, grants: draft, reason: reason.trim() };
    if (delegationChanged) edit.delegable = delegation;
    saveLock.current = true;
    setSaving(true);
    onSaving(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch(`/api/staff-access/${employee}`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
      });
      const body = await response.json().catch(() => null);
      if (!live.current) return;
      setDialog(null);
      if (!response.ok) {
        if (response.status >= 500) throw new Error();
        setStale([401, 403, 404, 409].includes(response.status));
        setError(
          body?.message ||
            (response.status === 409
              ? "تغيّرت صلاحيات الموظف أثناء التعديل. حمّل النسخة الحالية."
              : "لم تُحفظ الصلاحيات. راجع التغييرات وأعد المحاولة."),
        );
        return;
      }
      if (
        !validTarget(body, employee) ||
        body.username !== target.username ||
        target.revision === body.revision ||
        changedKeys.some(
          (key) =>
            (body.grants[key] === true) !== effective(key) ||
            (draft[key] === null ? Object.hasOwn(body.overrides, key) : body.overrides[key] !== draft[key]),
        ) ||
        (delegationChanged &&
          (body.delegated.length !== delegation.length ||
            delegation.some((key) => !body.delegated.includes(key))))
      )
        throw new Error();
      adopt(body);
      setStatus(`حُفظت صلاحيات ${body.displayName}.`);
    } catch {
      if (live.current) {
        setDialog(null);
        setStale(true);
        setError("تعذّر التحقق من نتيجة الحفظ. حمّل النسخة الحالية قبل إجراء تعديل جديد.");
      }
    } finally {
      saveLock.current = false;
      if (live.current) {
        setSaving(false);
        onSaving(false);
      }
    }
  }

  return (
    <div className="space-y-3" data-testid="capability-editor">
      <header className={`${panel} overflow-hidden`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-s-4 border-accent-500 p-4 sm:p-5">
          <div className="min-w-0">
            <h2 className="break-words text-xl font-bold text-navy-900">{target.displayName}</h2>
            <p className="mt-1 break-words text-sm text-slate-600">
              <bdi>{target.username}</bdi> · {role}
              {!target.isActive && " · غير نشط"}
            </p>
          </div>
          <span className="inline-flex items-center gap-2 rounded-lg bg-navy-50 px-3 py-2 text-xs font-bold text-navy-800">
            <Icon name="clipboard" className="h-4 w-4" />
            الصلاحيات الحالية{" "}
            {actions.filter((action) => target.grants[action.key]).length.toLocaleString("ar")} من{" "}
            {actions.length.toLocaleString("ar")}
          </span>
        </div>
        {!target.editable ? (
          <p className="border-t border-slate-200 bg-navy-50 px-4 py-3 text-sm text-navy-800">
            {target.isOwner
              ? "حساب مالك المركز محمي من تعديل الصلاحيات."
              : target.isSelf
                ? "يمكنك مراجعة صلاحياتك. تعديل حسابك يحتاج إلى مسؤول آخر مخوّل."
                : !target.isActive
                  ? "هذا الحساب غير نشط. صلاحياته للعرض فقط."
                  : "صلاحيات هذا الحساب للعرض فقط ضمن حدود تفويضك."}
          </p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5">
            <p className="text-xs text-slate-600">يظهر نطاق كل إجراء عند فتح وحدته.</p>
            <button
              type="button"
              onClick={() => setDialog("template")}
              disabled={locked}
              className="min-h-11 rounded-lg px-2 text-xs font-bold text-navy-700 underline underline-offset-4 disabled:opacity-50"
            >
              قالب الدور الحالي
            </button>
          </div>
        )}
      </header>
      {viewerIsOwner && target.role === "reception" && target.isActive && !target.isSelf && (
        <ReceptionPermissionHistory key={target.revision} employee={target.id} />
      )}
      {error && (
        <section
          role="alert"
          className="space-y-2 rounded-xl border border-danger-300 bg-danger-50 p-3 text-sm text-danger-900"
        >
          <p>{error}</p>
          {stale && (
            <ActionButton tone="quiet" type="button" disabled={loading} onClick={() => setDialog("reload")}>
              تحميل النسخة الحالية
            </ActionButton>
          )}
        </section>
      )}
      {status && (
        <p
          role="status"
          className="rounded-xl border border-success-100 bg-success-50 p-3 text-sm text-success-900"
        >
          {status}
        </p>
      )}
      {loading && (
        <p role="status" className="text-sm text-slate-700">
          جارٍ تحديث الصلاحيات…
        </p>
      )}
      <section className={panel} aria-label="صلاحيات الوحدات">
        <h3 className="border-b border-slate-200 px-4 py-3 text-sm font-bold text-navy-900">
          صلاحيات الوحدات
        </h3>
        {actions.length > 0 && (
          <label className="block border-b border-slate-200 px-4 py-3 text-sm font-bold text-navy-900">
            بحث عن صلاحية
            <input
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="اسم الإجراء أو الوحدة أو النطاق"
              className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 font-normal"
            />
          </label>
        )}
        {!!actions.length && !matches.length && (
          <p role="status" className="p-4 text-sm text-slate-600">لا توجد صلاحية تطابق هذا البحث.</p>
        )}
        {!actions.length && (
          <p className="p-4 text-sm text-slate-600">لا توجد إجراءات متاحة لهذا الحساب في دليل الصلاحيات.</p>
        )}
        {Array.from(groups, ([moduleName, items]) => {
          const current = items.filter((action) => target.grants[action.key]).length;
          const next = items.filter((action) => effective(action.key)).length;
          const edited = items.some((action) => pending(action.key));
          return (
            <details
              key={moduleName}
              open={query ? true : undefined}
              className="group border-b border-slate-200 last:border-b-0"
              data-module={moduleName}
            >
              <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 text-navy-900 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
                <Icon
                  name={moduleIcons[items[0].key.split(".")[0]] ?? "clipboard"}
                  className="h-5 w-5 shrink-0 text-navy-600"
                />
                <span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
                  <span className="block flex-1 text-sm font-bold">{moduleName}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-2 sm:mt-0">
                    <span className="text-xs text-slate-600">
                      {current
                        ? `${current.toLocaleString("ar")} من ${items.length.toLocaleString("ar")} مسموح`
                        : "لا إجراءات مسموحة"}
                    </span>
                    {edited && (
                      <span className="rounded-md bg-warning-50 px-2 py-1 text-xs font-semibold text-warning-900">
                        بعد الحفظ {next.toLocaleString("ar")} من {items.length.toLocaleString("ar")}
                      </span>
                    )}
                  </span>
                </span>
                <Icon name="back" className="h-4 w-4 shrink-0 text-slate-500 group-open:-rotate-90" />
              </summary>
              <ul className="divide-y divide-slate-200 border-t border-slate-200 bg-slate-50 px-3 sm:px-5">
                {items.map((action) => {
                  const canEdit = target.delegable.includes(action.key);
                  const override = Object.hasOwn(draft, action.key)
                    ? draft[action.key]
                    : target.overrides[action.key];
                  return (
                    <li key={action.key} data-action={action.key} className="py-3">
                      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-x-3">
                        <div className="min-w-0 flex-1">
                          <label className="inline-flex min-h-11 items-center gap-3 text-sm font-bold text-navy-900">
                            <input
                              type="checkbox"
                              data-grant
                              checked={effective(action.key)}
                              disabled={locked || !canEdit}
                              onChange={(event) => change(action.key, event.target.checked)}
                              className="h-5 w-5 shrink-0 accent-navy-800"
                            />
                            {action.label}
                          </label>
                          <p className="text-xs leading-6 text-slate-700">{action.scope}</p>
                          <p className="break-words text-xs leading-6 text-slate-600">
                            الصفحة · {pageLabels[action.page] ?? <bdi dir="ltr">{action.page}</bdi>}
                          </p>
                          {!!action.dependencies?.length && (
                            <p className="text-xs leading-6 text-slate-600">
                              يتطلب {action.dependencies.map(actionName).join("، ")}
                            </p>
                          )}
                          {!canEdit && target.editable && (
                            <p className="text-xs leading-6 text-slate-600">خارج حدود تفويضك.</p>
                          )}
                        </div>
                        <span className="mt-2 flex flex-wrap gap-2 text-xs text-slate-600">
                          <span>الحالية · {stateLabel(target.grants[action.key] === true)}</span>
                          {Object.hasOwn(draft, action.key) && (
                            <strong className="text-warning-900">
                              بعد الحفظ · {stateLabel(effective(action.key))}
                            </strong>
                          )}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-4">
                        <span className="text-xs text-slate-600">
                          {override == null ? "من قالب الدور" : "إعداد مخصّص"}
                        </span>
                        {canEdit && override != null && (
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() => change(action.key, null)}
                            className="min-h-11 text-xs font-bold text-navy-700 underline underline-offset-4 disabled:opacity-50"
                          >
                            استخدام قيمة القالب
                          </button>
                        )}
                        {target.canManageDelegation &&
                          target.editable &&
                          target.delegationOptions.includes(action.key) && (
                            <label className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-700">
                              <input
                                type="checkbox"
                                data-delegation
                                aria-label={`يستطيع تفويضها · ${action.label}`}
                                checked={delegation.includes(action.key)}
                                disabled={locked}
                                onChange={() => {
                                  setStatus("");
                                  setError("");
                                  setDelegation((previous) =>
                                    previous.includes(action.key)
                                      ? previous.filter((key) => key !== action.key)
                                      : [...previous, action.key],
                                  );
                                }}
                                className="h-4 w-4 accent-navy-800"
                              />
                              يستطيع تفويضها
                            </label>
                          )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </details>
          );
        })}
      </section>
      {dirty && (missing.length > 0 || restored.length > 0 || unmatched.length > 0) && (
        <div
          role="alert"
          className="rounded-xl border border-warning-300 bg-warning-50 p-3 text-sm text-warning-900"
        >
          <strong>أكمل المتطلبات قبل الحفظ</strong>
          <ul className="mt-1 space-y-1">
            {restored.map((action) => (
              <li key={action.key}>
                إتاحة المتطلب تعيد تفعيل «{action.label}». حدد قرارك صراحةً.
                {target.delegable.includes(action.key) ? (
                  <div className="mt-1 flex flex-wrap gap-2">
                    <ActionButton
                      type="button"
                      tone="quiet"
                      disabled={locked}
                      onClick={() => change(action.key, true)}
                    >
                      السماح · {action.label}
                    </ActionButton>
                    <ActionButton
                      type="button"
                      tone="quiet"
                      disabled={locked}
                      onClick={() => setDraft((previous) => ({ ...previous, [action.key]: false }))}
                    >
                      إبقاء الحجب · {action.label}
                    </ActionButton>
                  </div>
                ) : (
                  <span> يتطلب هذا التغيير مراجعة المالك.</span>
                )}
              </li>
            ))}
            {missing.map((action) => (
              <li key={action.key}>
                {action.label} يتطلب{" "}
                {action.dependencies
                  ?.filter((key) => !effective(key))
                  .map(actionName)
                  .join("، ")}
              </li>
            ))}
            {unmatched.map((key) => (
              <li key={key}>تفويض «{actionName(key)}» يتطلب السماح للموظف بهذا الإجراء.</li>
            ))}
          </ul>
        </div>
      )}
      {target.editable && (
        <footer className={`${panel} flex flex-wrap items-center justify-between gap-3 p-4`}>
          <p role="status" className="text-sm font-semibold text-navy-800">
            {dirty
              ? `تغييرات غير محفوظة (${changesCount.toLocaleString("ar")})`
              : "لا توجد تغييرات غير محفوظة"}
          </p>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              type="button"
              tone="quiet"
              className="min-h-11"
              disabled={!dirty || locked}
              onClick={() => {
                adopt(target);
                setStatus("");
                setError("");
              }}
            >
              تراجع عن التعديلات
            </ActionButton>
            <ActionButton
              type="button"
              className="min-h-11"
              disabled={!dirty || locked || !!missing.length || !!restored.length || !!unmatched.length}
              onClick={() => setDialog("review")}
            >
              مراجعة التغييرات
            </ActionButton>
          </div>
        </footer>
      )}
      {dialog && (
        <Modal
          labelledBy="staff-confirm-heading"
          busy={saving}
          initialFocus="[data-cancel]"
          onClose={() => setDialog(null)}
        >
          <section
            dir="rtl"
            className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-raised"
          >
            <h2 id="staff-confirm-heading" className="text-lg font-bold text-navy-900">
              {dialog === "review"
                ? "مراجعة التغييرات"
                : dialog === "template"
                  ? "قالب الدور الحالي"
                  : "تحميل النسخة الحالية"}
            </h2>
            {dialog === "review" ? (
              <>
                <p className="mt-2 text-sm text-slate-600">التغييرات التالية تخص {target.displayName}.</p>
                <ul className="my-3 divide-y divide-slate-200 rounded-xl border border-slate-200 px-3 text-sm">
                  {changedKeys.map((key) => (
                    <li key={key} className="py-2.5">
                      <strong className="block text-navy-900">{actionName(key)}</strong>
                      <span className="text-slate-700">
                        الحالية · {stateLabel(target.grants[key] === true)}، بعد الحفظ ·{" "}
                        {stateLabel(effective(key))}
                        {draft[key] === null ? " (من قالب الدور)" : ""}
                      </span>
                    </li>
                  ))}
                  {delegatedChanges.map((action) => (
                    <li key={action.key} className="py-2.5">
                      <strong className="block text-navy-900">تفويض {action.label}</strong>
                      <span className="text-slate-700">
                        الحالية · {stateLabel(target.delegated.includes(action.key))}، بعد الحفظ ·{" "}
                        {stateLabel(delegation.includes(action.key))}
                      </span>
                    </li>
                  ))}
                </ul>
                <label className="block text-sm font-bold text-navy-900">
                  سبب التغيير
                  <textarea
                    value={reason}
                    onChange={event => setReason(event.target.value)}
                    required
                    maxLength={240}
                    rows={2}
                    disabled={saving}
                    className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-normal"
                  />
                </label>
              </>
            ) : dialog === "template" ? (
              <p className="my-3 text-sm leading-7 text-slate-700">
                {hasTemplate
                  ? `يعيد قالب «${role}» الإجراءات التي يمكنك تعديلها إلى قيمها المستمدة من الدور وإعدادات الحساب السابقة في المسودة. يبقى التفويض كما حددته ويمكنك تخصيص كل إجراء قبل الحفظ.`
                  : `تطابق إعدادات الموظف القابلة للتعديل قالب «${role}» حاليًا.`}
              </p>
            ) : (
              <p className="my-3 text-sm text-slate-700">
                سيعرض المحرّر الصلاحيات المحفوظة الآن ويستبدل مسودة {target.displayName} عند نجاح التحميل.
              </p>
            )}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <ActionButton
                data-cancel
                type="button"
                tone="quiet"
                className="min-h-11"
                disabled={saving}
                onClick={() => setDialog(null)}
              >
                رجوع للتعديل
              </ActionButton>
              {dialog === "review" && (
                <ActionButton
                  type="button"
                  className="min-h-11"
                  disabled={saving || !reason.trim()}
                  onClick={() => void save()}
                >
                  {saving ? "جارٍ الحفظ…" : "تأكيد الحفظ"}
                </ActionButton>
              )}
              {dialog === "template" && hasTemplate && (
                <ActionButton type="button" className="min-h-11" onClick={applyTemplate}>
                  تطبيق على المسودة
                </ActionButton>
              )}
              {dialog === "reload" && (
                <ActionButton
                  type="button"
                  className="min-h-11"
                  onClick={() => {
                    setDialog(null);
                    setAttempt((n) => n + 1);
                  }}
                >
                  تحميل الصلاحيات المحفوظة
                </ActionButton>
              )}
            </div>
          </section>
        </Modal>
      )}
    </div>
  );
}
