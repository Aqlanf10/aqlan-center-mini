"use client";

import { workspaceLimitKeys as keys, workspaceLimitLabels as labels, type WorkspaceLimit } from "@/lib/ortho-workspace-limits";
import { useDoctorPermissionEditor, type DoctorEditorProps } from "./DoctorPermissionEditor";

type View = { revision: string; grants: Record<WorkspaceLimit, boolean> };
function readView(row: unknown, id: number): View | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (r.id !== id || r.role !== "doctor" || r.isActive !== true || r.isBoundOwner === true ||
      typeof r.doctorPermissionsRevision !== "string" || !/^[a-f0-9]{64}$/.test(r.doctorPermissionsRevision) ||
      !r.permissions || typeof r.permissions !== "object" || Array.isArray(r.permissions)) return null;
  const p = r.permissions as Record<string, unknown>;
  if (!keys.every(key => !Object.hasOwn(p, key) || typeof p[key] === "boolean")) return null;
  return { revision: r.doctorPermissionsRevision,
    grants: Object.fromEntries(keys.map(key => [key, p[key] === true])) as View["grants"] };
}

export default function DoctorOrthoPermissions(props: DoctorEditorProps) {
  const { view, draft, setDraft, changed, loading, saving, error, status, setStatus, stale, save, reviewControls } =
    useDoctorPermissionEditor(props, keys, readView, "حُفظت قيود مساحة التقويم.");
  return <section className="space-y-3" aria-label="قيود تقويم الأسنان للطبيب">
    <h3 className="font-bold">تقويم الأسنان — قيود المساحة المتقدمة</h3>
    <p className="text-sm text-slate-600">ضع علامة لتطبيق المنع على هذا الطبيب ضمن مرضاه. رفع القيد يعيد العمل بالأذونات الأصلية للمريض والخطة والأشعة. لا يمنح إذنًا إضافيًا.</p>
    <p className="text-sm text-slate-600">حجب المساحة يمنع قراءتها وتعديلها وإصدار عروضها. يمكن منع تسجيل شدّة يومية جديدة بصورة مستقلة من الاستديو أو عند توقيع الزيارة. متابعة الحالات ومستندات المريض تبقى وفق صلاحياتها المستقلة.</p>
    <p className="text-xs text-slate-500">منع التعديل يحجب أيضًا قياسات الماسح. طباعة العرض (PDF) وطباعة دراسة السيفالو الأرشيفية تخضعان لقيد الطباعة؛ تصدير PPTX مستقل عنه وعن التعديل. يتطلب تغيير القيود توفر سجل التدقيق.</p>
    {loading && <p role="status">جارٍ تحميل قيود التقويم…</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700">{status}</p>}
    {view && draft && <fieldset disabled={saving || loading || stale} className="space-y-2">
      {keys.map(key => <label key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <span>{labels[key]}</span>
        <input type="checkbox" checked={draft[key]} onChange={e => { setDraft({ ...draft, [key]: e.currentTarget.checked }); setStatus(""); }} />
      </label>)}
    </fieldset>}
    {changed.length > 0 && <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm font-bold">مراجعة قيود التقويم</p>
      <ul className="text-sm">{changed.map(key => <li key={key}>{draft?.[key] ? "تطبيق القيد" : "رفع القيد"} — {labels[key]}</li>)}</ul>
      <button type="button" disabled={saving || loading || stale || Boolean(error)} onClick={() => void save()} className="rounded-lg bg-brand-blue px-3 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ قيود التقويم</button>
      <button type="button" disabled={saving} onClick={() => { setDraft(view!.grants); setStatus(""); }} className="mx-2 rounded-lg border px-3 py-2 text-sm">تجاهل مسودة التقويم</button>
    </div>}
    {reviewControls(labels, undefined, blocked => blocked ? "مقيّد" : "بلا قيد إضافي")}
  </section>;
}
