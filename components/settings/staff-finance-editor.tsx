"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FinanceAccess } from "@/lib/finance-permissions";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import { PERMISSION_ORIGIN_LABEL_AR, type PermissionOriginState } from "@/lib/permission-origin-state";

type Key = keyof FinanceAccess;
type Role = "cashier" | "accountant";
type Grants = Partial<Record<Key, boolean>>;
type Staff = { id: number; role: Role; grants: Grants; revision: string; origins?: Partial<Record<Key, PermissionOriginState>> };
type Props = { staffId: number; role: string; displayName: string; onNavigationBlockedChange?: (blocked: boolean) => void };

const controls = {
  cashier: ["operateShift", "collectPayments", "createExpenses", "viewPatientLedger"],
  accountant: ["viewPatientLedger", "viewReports", "viewSuppliers", "viewCommissions", "viewReconciliation"],
} as const satisfies Record<Role, readonly Key[]>;
const label: Record<Key, string> = {
  operateShift: "تشغيل وردية الصندوق", collectPayments: "تحصيل المدفوعات",
  createExpenses: "إصدار سندات الصرف", viewPatientLedger: "عرض كشف حساب المريض",
  viewReports: "عرض التقارير المالية", viewSuppliers: "عرض حسابات الموردين",
  viewCommissions: "عرض العمولات", viewReconciliation: "عرض المطابقة المالية",
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Accept only a complete and recognized view for the exact selected employee and role. */
export function readStaffFinanceView(body: unknown, id: number, role: Role): Staff | null {
  if (!record(body) || !record(body.staff)) return null;
  const row = body.staff;
  if (row.id !== id || row.role !== role || typeof row.revision !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.revision) || !record(row.grants)) return null;
  const grants = row.grants, keys = controls[role];
  if (Object.keys(grants).length !== keys.length ||
      !keys.every(key => Object.hasOwn(grants, key) && typeof grants[key] === "boolean")) return null;
  const safe = { id, role, revision: row.revision, grants: Object.fromEntries(keys.map(key => [key, grants[key]])) };
  const origins = row.origins;
  if (origins === undefined) return safe; // An older server cannot prove the saved origin.
  if (!record(origins) || Object.keys(origins).length !== keys.length ||
      !keys.every(key => Object.hasOwn(origins, key) && (origins[key] === "inherited" ||
        (origins[key] === "explicit_grant" && grants[key] === true) ||
        (origins[key] === "explicit_deny" && grants[key] === false)))) return null;
  return { ...safe, origins: Object.fromEntries(keys.map(key => [key, origins[key]])) } as Staff;
}

export function changedFinanceGrants(view: Staff, draft: Grants): Grants {
  return Object.fromEntries(controls[view.role].filter(key =>
    typeof draft[key] === "boolean" && draft[key] !== view.grants[key],
  ).map(key => [key, draft[key]]));
}

type State = { kind: "loading" } | { kind: "blocked"; message: string } |
  { kind: "ready" | "saving"; view: Staff; draft: Grants; reason: string; saved: boolean; auditPending?: boolean };

const focus = " min-h-11 rounded-lg px-3 py-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue disabled:opacity-50";

function FinanceAccountEditor({ staffId, role, displayName, onNavigationBlockedChange }: Props & { role: Role }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const write = useRef<AbortController | null>(null);
  const url = `/api/staff-access/${staffId}/finance`;

  useEffect(() => {
    const read = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: read.signal });
        if (read.signal.aborted) return;
        if (!response.ok) {
          setState({ kind: "blocked", message: response.status === 403 || response.status === 401
            ? "لا يمكن عرض هذه الأذونات إلا بجلسة المالك الموثّق."
            : response.status === 409 ? "تعذّر فتح هذا الحساب المالي. راجع دوره وحالته في قائمة الموظفين."
            : "تعذّر تحميل الأذونات. لم تُعرض قيم افتراضية." });
          return;
        }
        const view = readStaffFinanceView(await response.json(), staffId, role);
        if (read.signal.aborted) return;
        setState(view ? { kind: "ready", view, draft: view.grants, reason: "", saved: false }
          : { kind: "blocked", message: "لم تتطابق بيانات الأذونات مع الحساب المحدد. أعد تحميل الأذونات." });
      } catch {
        if (!read.signal.aborted) setState({ kind: "blocked", message: "تعذّر الاتصال لقراءة الأذونات. أعد المحاولة." });
      }
    })();
    return () => { read.abort(); write.current?.abort(); };
  }, [reload, role, staffId, url]);

  function retry() {
    setState({ kind: "loading" });
    setReload(n => n + 1);
  }

  async function save() {
    if (state.kind !== "ready" || inFlight.current) return;
    const { view, draft } = state, reason = state.reason.trim(), grants = changedFinanceGrants(view, draft);
    if (!Object.keys(grants).length || !reason || reason.length > 240) return;
    inFlight.current = true;
    const controller = new AbortController();
    write.current = controller;
    setState({ ...state, kind: "saving", saved: false });
    try {
      const response = await fetch(url, { method: "PATCH", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: view.revision, grants, reason }) });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const message = response.status === 409 ? "تغيّر الحساب أو أذوناته منذ فتحها. أعد تحميل الأذونات وراجعها قبل الحفظ."
          : response.status === 403 || response.status === 401 ? "لم تعد جلسة المالك مخوّلة بتعديل الأذونات."
          : response.status === 400 ? "رفض الخادم بيانات التعديل. أعد تحميل الأذونات ثم راجع التغيير وسببه."
          : "تعذّر تأكيد الحفظ. تحقّق من الحالة المحفوظة قبل المحاولة مجددًا.";
        setState({ kind: "blocked", message });
        return;
      }
      const result: unknown = await response.json();
      const next = readStaffFinanceView(result, staffId, role);
      if (controller.signal.aborted) return;
      if (!next || next.revision === view.revision || controls[role].some(key => next.grants[key] !== draft[key])) {
        setState({ kind: "blocked", message: "لم يؤكّد الخادم التغييرات المطلوبة لهذا الحساب. أعد تحميل الأذونات للتحقّق." });
        return;
      }
      notifyStaffAccessUpdated(staffId);
      setState({ kind: "ready", view: next, draft: next.grants, reason: "", saved: true, auditPending: record(result) && result.auditPending === true });
    } catch {
      if (!controller.signal.aborted) setState({ kind: "blocked", message: "انقطع الاتصال أثناء الحفظ. أعد تحميل الأذونات لمعرفة ما حُفظ." });
    } finally {
      inFlight.current = false;
    }
  }

  const ready = state.kind === "ready" || state.kind === "saving" ? state : null;
  const changes = ready ? Object.keys(changedFinanceGrants(ready.view, ready.draft)).length : 0;
  const blocksNavigation = state.kind === "loading" || state.kind === "saving" || changes > 0 || Boolean(ready?.reason);
  useLayoutEffect(() => {
    onNavigationBlockedChange?.(blocksNavigation);
  }, [blocksNavigation, onNavigationBlockedChange]);
  useLayoutEffect(() => () => onNavigationBlockedChange?.(false), [onNavigationBlockedChange]);
  return <section dir="rtl" aria-label="الأذونات المالية للموظف" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-start">
    <h3 className="font-bold text-navy-900">الأذونات المالية: <bdi>{displayName}</bdi></h3>
    <p className="text-sm text-slate-600">{role === "cashier"
      ? "الكاشير: هذه الأذونات تخص الصندوق وكشف حساب المريض، ولا تمنح عرض تقارير الدخل أو العمولات."
      : "المحاسب: الأذونات للعرض فقط. لا تمنح تحصيل مبالغ أو إصدار سندات صرف."}</p>
    {state.kind === "loading" && <p role="status">جارٍ تحميل الأذونات المحفوظة…</p>}
    {state.kind === "blocked" && <><p role="alert" className="text-sm text-rose-800">{state.message}</p>
      <button type="button" className={focus + " border border-slate-300"} onClick={retry}>إعادة تحميل الأذونات</button></>}
    {ready && <>
      <fieldset disabled={ready.kind === "saving"} className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-bold">الأذونات المتاحة لهذا الدور</legend>
        {controls[role].map(key => {
          const effective = ready.view.grants[key] === true;
          const draft = ready.draft[key] === true;
          const origin = ready.view.origins?.[key];
          const inputId = `finance-permission-${staffId}-${key}`;
          return <div key={key} data-finance-permission-key={key} className="rounded-lg border border-slate-200 p-2 text-sm">
            <label htmlFor={inputId} className="flex min-h-11 items-center gap-2">
              <input id={inputId} type="checkbox" checked={draft} aria-describedby={`${inputId}-status`} onChange={event =>
                setState({ ...ready, draft: { ...ready.draft, [key]: event.target.checked }, saved: false })}/>
              {label[key]}
            </label>
            <p id={`${inputId}-status`} className="text-xs text-slate-600">
              {effective ? "محفوظ: مفعّل" : "محفوظ: غير مفعّل"}{origin && ` · ${PERMISSION_ORIGIN_LABEL_AR[origin]}`}
            </p>
            {effective !== draft && <p className="text-xs font-bold text-amber-900">مسودة: {draft ? "منح" : "سحب"}</p>}
          </div>;
        })}
      </fieldset>
      {changes > 0 && (
        <section aria-label="مراجعة الأذونات المالية قبل الحفظ" className="space-y-1.5 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm">
          <h4 className="font-bold text-navy-900">مراجعة قبل الحفظ</h4>
          <ul className="space-y-0.5 text-xs text-slate-800">
            {Object.entries(changedFinanceGrants(ready.view, ready.draft)).map(([k, val]) => (
              <li key={k}>{val ? "منح" : "سحب"}: {label[k as Key]}</li>
            ))}
          </ul>
        </section>
      )}
      <label className="block text-sm font-bold">سبب التغيير
        <textarea rows={2} maxLength={240} value={ready.reason} disabled={ready.kind === "saving"} onChange={event =>
          setState({ ...ready, reason: event.target.value, saved: false })} className="mt-1 block w-full rounded-lg border border-slate-300 p-2"/>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} disabled={ready.kind === "saving" || !changes || !ready.reason.trim()}
          className={focus + " bg-navy-900 text-white"}>حفظ الأذونات المالية</button>
        {(changes > 0 || ready.reason !== "") && <button type="button" disabled={ready.kind === "saving"} className={focus + " border border-slate-300"}
          onClick={() => setState({ ...ready, draft: ready.view.grants, reason: "", saved: false })}>تجاهل المسودة</button>}
        <span role="status" className="text-sm text-slate-600">{ready.kind === "saving" ? "جارٍ الحفظ…" : ready.saved ? (ready.auditPending ? "حُفظ السحب العاجل للأذونات المالية؛ إثبات التدقيق قيد الاستكمال." : "حُفظت الأذونات المالية.")
          : changes ? `تغييرات لم تُحفظ: ${changes}` : ""}</span>
      </div>
    </>}
  </section>;
}

/** Changing identity or role remounts the form; no draft/response carries across employees. */
export function StaffFinanceEditor(props: Props) {
  if (!Number.isSafeInteger(props.staffId) || props.staffId <= 0 || props.staffId > 2147483647 ||
    (props.role !== "cashier" && props.role !== "accountant")) return null;
  return <FinanceAccountEditor key={`${props.staffId}:${props.role}`} {...props} role={props.role} />;
}
