"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

type View = { id: number; revision: string; canAddPatient: boolean };
type EditorState =
  | { kind: "loading" }
  | { kind: "blocked"; message: string }
  | { kind: "ready" | "saving"; view: View; next: boolean; reason: string; saved: boolean };

function readView(payload: unknown, expectedId: number): View | null {
  if (!payload || typeof payload !== "object") return null;
  const data = (payload as { staff?: Partial<View> }).staff;
  return data && data.id === expectedId && typeof data.revision === "string" &&
    /^[a-f0-9]{64}$/.test(data.revision) && typeof data.canAddPatient === "boolean"
    ? { id: expectedId, revision: data.revision, canAddPatient: data.canAddPatient } : null;
}

export function StaffDoctorIntakeEditor({ staffId, displayName, onNavigationBlockedChange }: {
  staffId: number; displayName: string; onNavigationBlockedChange: (blocked: boolean) => void;
}) {
  const [state, setState] = useState<EditorState>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const writer = useRef<AbortController | null>(null);
  const url = `/api/staff-access/${staffId}/doctor-intake`;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        const view = response.ok ? readView(await response.json(), staffId) : null;
        if (!controller.signal.aborted) setState(view ? { kind: "ready", view, next: view.canAddPatient, reason: "", saved: false }
          : { kind: "blocked", message: "الإذن غير متاح. تحقّق من جلسة المالك وحالة حساب الطبيب." });
      } catch {
        if (!controller.signal.aborted) setState({ kind: "blocked", message: "تعذّر تحميل الإذن." });
      }
    })();
    return () => controller.abort();
  }, [url, staffId, reload]);
  useEffect(() => () => writer.current?.abort(), []);
  const hasDraft = state.kind === "ready" && (state.reason !== "" || state.next !== state.view.canAddPatient);
  useLayoutEffect(() => {
    onNavigationBlockedChange(state.kind === "loading" || state.kind === "saving" || hasDraft);
  }, [state.kind, hasDraft, onNavigationBlockedChange]);
  useLayoutEffect(() => () => onNavigationBlockedChange(false), [onNavigationBlockedChange]);

  async function save() {
    if (state.kind !== "ready" || writer.current || state.next === state.view.canAddPatient || !state.reason.trim()) return;
    const controller = new AbortController();
    writer.current = controller;
    setState({ ...state, kind: "saving" });
    const blocked = { kind: "blocked", message: "لم يتأكد الحفظ. أعد تحميل الحالة قبل أي محاولة جديدة." } as const;
    try {
      const response = await fetch(url, {
        method: "PATCH", cache: "no-store", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: state.view.revision, canAddPatient: state.next, reason: state.reason.trim() }),
      });
      const view = response.ok ? readView(await response.json(), staffId) : null;
      if (!controller.signal.aborted) setState(view && view.revision !== state.view.revision && view.canAddPatient === state.next
        ? { kind: "ready", view, next: view.canAddPatient, reason: "", saved: true } : blocked);
    } catch {
      if (!controller.signal.aborted) setState(blocked);
    } finally {
      if (writer.current === controller) writer.current = null;
    }
  }

  return <section aria-label="إذن إضافة مريض للطبيب" className="space-y-3 rounded-xl border bg-white p-4">
    <h3 className="font-bold">إضافة مريض جديد: <bdi>{displayName}</bdi></h3>
    <p className="text-sm text-slate-600">هذا الإذن لا يمنح عرض ملفات مرضى آخرين أو تغيير نطاقهم.</p>
    {state.kind === "loading" && <p role="status">جارٍ تحميل الإذن…</p>}
    {state.kind === "blocked" && <><p role="alert">{state.message}</p><button type="button" className="rounded-lg border px-3 py-2" onClick={() => { setState({ kind: "loading" }); setReload(n => n + 1); }}>إعادة تحميل الإذن</button></>}
    {(state.kind === "ready" || state.kind === "saving") && <fieldset disabled={state.kind === "saving"} className="space-y-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={state.next} onChange={e => setState({ ...state, next: e.currentTarget.checked, saved: false })}/> السماح بإضافة مريض جديد</label>
      {hasDraft && <><label className="block text-sm">سبب التغيير<textarea className="block w-full rounded-lg border p-2" maxLength={240} value={state.reason} onChange={e => setState({ ...state, reason: e.currentTarget.value, saved: false })}/></label>
        <div className="flex flex-wrap gap-2"><button type="button" className="rounded-lg bg-navy-900 px-3 py-2 text-white disabled:opacity-50" disabled={!state.reason.trim() || state.next === state.view.canAddPatient} onClick={() => void save()}>حفظ إذن إضافة المريض</button>
        <button type="button" className="rounded-lg border px-3 py-2" onClick={() => setState({ ...state, next: state.view.canAddPatient, reason: "", saved: false })}>تجاهل المسودة</button></div>
      </>}
      <p role="status" className="text-sm">{state.kind === "saving" ? "جارٍ الحفظ…" : state.saved ? "حُفظ الإذن وسُجّل التغيير." : ""}</p>
    </fieldset>}
  </section>;
}
