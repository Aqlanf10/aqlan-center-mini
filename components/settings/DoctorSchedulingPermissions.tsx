"use client";

import { useDoctorPermissionEditor, type DoctorEditorProps } from "./DoctorPermissionEditor";

const labels = {
  canViewAllAppointments: "عرض جدول مواعيد المركز للطبيب",
  canOverrideCapacity: "السماح للطبيب بتجاوز سعة الحجز",
};
type Key = keyof typeof labels;
const keys = Object.keys(labels) as Key[];
type View = { revision: string; grants: Record<Key, boolean> };
function readView(row: unknown, id: number): View | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (r.id !== id || r.role !== "doctor" || r.isActive !== true || r.isBoundOwner === true ||
      typeof r.doctorPermissionsRevision !== "string" || !/^[a-f0-9]{64}$/.test(r.doctorPermissionsRevision) ||
      !r.permissions || typeof r.permissions !== "object") return null;
  const p = r.permissions as Record<string, unknown>;
  if (!keys.every(key => typeof p[key] === "boolean")) return null;
  return { revision: r.doctorPermissionsRevision, grants: Object.fromEntries(keys.map(key => [key, p[key]])) as Record<Key, boolean> };
}

export default function DoctorSchedulingPermissions(props: DoctorEditorProps) {
  const { view, draft, setDraft, changed, loading, saving, error, status, setStatus, stale, save, reviewControls } =
    useDoctorPermissionEditor(props, keys, readView, "حُفظت أذونات المواعيد للطبيب.");
  return <section className="space-y-3" aria-label="أذونات المواعيد للطبيب">
    <h3 className="font-bold">المواعيد والانتظار — الطبيب</h3>
    <p className="text-sm text-slate-600">عند إيقاف عرض جدول المركز، يطبق Mini نطاق مواعيد الطبيب ومرضاه وغير المسندة بحسب ربط جهة الطبيب. تجاوز السعة يتطلب إجراء التجاوز وسببه في الحجز نفسه.</p>
    <p className="text-xs text-slate-500">أوامر الانتظار والحضور الأساسية تعتمد على الدور والوصول للمريض؛ لا توجد هنا مفاتيح مستقلة لها. يمكن للإدارة مراجعة المنح والسحب في سجل التدقيق العام ضمن «تعديل صلاحيات الطبيب».</p>
    {loading && <p role="status">جارٍ تحميل أذونات المواعيد…</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700">{status}</p>}
    {view && draft && <fieldset disabled={saving || loading || stale} className="space-y-2">
      {keys.map(key => <label key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <span>{labels[key]}</span><input type="checkbox" checked={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.currentTarget.checked }); setStatus(""); }} />
      </label>)}
    </fieldset>}
    {changed.length > 0 && <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm font-bold">مراجعة تغييرات المواعيد</p>
      <ul className="text-sm">{changed.map(key => <li key={key}>{draft?.[key] ? "منح" : "سحب"}: {labels[key]}</li>)}</ul>
      <button type="button" disabled={saving || loading || stale || Boolean(error)} onClick={() => void save()} className="rounded-lg bg-brand-blue px-3 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ أذونات المواعيد</button>
      <button type="button" disabled={saving} onClick={() => { setDraft(view!.grants); setStatus(""); }} className="mx-2 rounded-lg border px-3 py-2 text-sm">تجاهل مسودة المواعيد</button>
    </div>}
    {reviewControls(labels)}
  </section>;
}
