"use client";

import { useDoctorPermissionEditor, type DoctorEditorProps } from "./DoctorPermissionEditor";

const labels = {
  canViewXrays: "عرض الأشعة والمستندات ضمن مرضى الطبيب",
  canUploadXrays: "رفع الأشعة والمستندات ضمن مرضى الطبيب",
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

export default function DoctorDocumentPermissions(props: DoctorEditorProps) {
  const { view, draft, setDraft, changed, loading, saving, error, status, setStatus, stale, save, reviewControls } =
    useDoctorPermissionEditor(props, keys, readView, "حُفظت أذونات المستندات للطبيب.");
  return <section className="space-y-3" aria-label="أذونات المستندات للطبيب">
    <h3 className="font-bold">الأشعة والمستندات — الطبيب</h3>
    <p className="text-sm text-slate-600">العرض والرفع حقان مستقلان في Mini، وكلاهما مقيد بنطاق مرضى الطبيب. حق العرض يشمل الصور الطبية والمستندات، وليس حقًا عامًا لأرشيف المركز. تحرير نسخة عرض للصورة يحتاج العرض والرفع معًا وفق الحارس القائم.</p>
    <p className="text-sm text-slate-600">الاستقبال يستطيع رفع مستند خارجي من مساحة المريض الخاصة به، ولا يرى قائمة الصور أو معاينتها. لا تغيّر هذه المفاتيح سياسة الاستقبال.</p>
    <p className="text-xs text-slate-500">المستندات المخفية وسجل التدقيق يتبعان صلاحيات الإدارة القائمة؛ لا مفتاح مستقل لهما هنا. سجل حفظ الطبيب حدث عام؛ لا يضيف هذا القسم أمر حذف أو استعادة أو تصدير.</p>
    {loading && <p role="status">جارٍ تحميل أذونات المستندات…</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700">{status}</p>}
    {view && draft && <fieldset disabled={saving || loading || stale} className="space-y-2">
      {keys.map(key => <label key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <span>{labels[key]}</span><input type="checkbox" checked={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.currentTarget.checked }); setStatus(""); }} />
      </label>)}
    </fieldset>}
    {changed.length > 0 && <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm font-bold">مراجعة تغييرات المستندات</p>
      <ul className="text-sm">{changed.map(key => <li key={key}>{draft?.[key] ? "منح" : "سحب"}: {labels[key]}</li>)}</ul>
      <button type="button" disabled={saving || loading || stale || Boolean(error)} onClick={() => void save()} className="rounded-lg bg-brand-blue px-3 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ أذونات المستندات</button>
      <button type="button" disabled={saving} onClick={() => { setDraft(view!.grants); setStatus(""); }} className="mx-2 rounded-lg border px-3 py-2 text-sm">تجاهل مسودة المستندات</button>
    </div>}
    {reviewControls(labels)}
  </section>;
}
