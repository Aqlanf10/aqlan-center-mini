"use client";

import { useDoctorPermissionEditor, type DoctorEditorProps } from "./DoctorPermissionEditor";

const labels = {
  canAddPatient: "إضافة مريض جديد — الطبيب",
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

export default function DoctorPatientCreationPermission(props: DoctorEditorProps) {
  const { view, draft, setDraft, changed, loading, saving, error, status, setStatus, stale, save, reviewControls } =
    useDoctorPermissionEditor(props, keys, readView, "حُفظت أذونات إضافة المرضى للطبيب.");
  return <section className="space-y-3" aria-label="أذونات إضافة المرضى للطبيب">
    <h3 className="font-bold">إضافة المرضى — الطبيب</h3>
    <p className="text-sm text-slate-600">فتح ملف مريض جديد بالبيانات الإدارية، عبر حق الطبيب القائم في Mini. لا يغيّر نطاق رؤية المرضى أو حقوق الاستقبال والإدارة. غياب القيمة يتبع افتراضي Mini الحالي؛ لا يُحفظ إلا التغيير المقصود.</p>
    <p className="text-xs text-slate-500">تعديل بيانات المريض في Mini يشمل أيضًا كتابة التاريخ الطبي والعلامات الحيوية، لذلك لا يُعرض هنا كحق إداري ضيق. أذونات الخطط تشمل مسارات سريرية إضافية، وطباعة الاتفاق تتبع دور الحساب. هذه الصلاحيات منفصلة عن حق إضافة المريض المعروض هنا.</p>
    <p className="text-xs text-slate-500">يمكن للإدارة مراجعة منح هذا الإذن وسحبه في سجل التدقيق العام ضمن «تعديل صلاحيات الطبيب».</p>
    {loading && <p role="status">جارٍ تحميل أذونات إضافة المرضى…</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700">{status}</p>}
    {view && draft && <fieldset disabled={saving || loading || stale} className="space-y-2">
      {keys.map(key => <label key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <span>{labels[key]}</span><input type="checkbox" checked={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.currentTarget.checked }); setStatus(""); }} />
      </label>)}
    </fieldset>}
    {changed.length > 0 && <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm font-bold">مراجعة تغييرات إضافة المرضى</p>
      <ul className="text-sm">{changed.map(key => <li key={key}>{draft?.[key] ? "منح" : "سحب"}: {labels[key]}</li>)}</ul>
      <button type="button" disabled={saving || loading || stale || Boolean(error)} onClick={() => void save()} className="rounded-lg bg-brand-blue px-3 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ أذونات إضافة المرضى</button>
      <button type="button" disabled={saving} onClick={() => { setDraft(view!.grants); setStatus(""); }} className="mx-2 rounded-lg border px-3 py-2 text-sm">تجاهل مسودة إضافة المرضى</button>
    </div>}
    {reviewControls(labels)}
  </section>;
}
