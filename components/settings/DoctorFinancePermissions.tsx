"use client";

import { useDoctorPermissionEditor, type DoctorEditorProps } from "./DoctorPermissionEditor";

const visibleLabels = {
  canViewPatientPayments: "عرض حساب ومدفوعات مرضى الطبيب",
  canViewOwnCommissions: "عرض عمولات ومستحقات الطبيب",
  canViewExpenses: "عرض مصروفات المركز للطبيب",
  canViewClinicProfits: "عرض صافي ربح المركز للطبيب",
  canViewOtherDoctorsAccounts: "عرض عمولات الأطباء الآخرين",
};
const labels = {
  ...visibleLabels,
  canViewAdminReports: "العلامة القديمة: التقارير الإدارية (مرتبطة بالربح)",
};
type VisibleKey = keyof typeof visibleLabels;
type Key = keyof typeof labels;
const visibleKeys = Object.keys(visibleLabels) as VisibleKey[];
const keys = Object.keys(labels) as Key[];
type ContextKey = "canViewClinicRevenue" | "canViewClinicFinance";
const contextKeys: ContextKey[] = ["canViewClinicRevenue", "canViewClinicFinance"];
type View = { revision: string; grants: Record<Key, boolean>; context: Record<ContextKey, boolean> };
function readView(row: unknown, id: number): View | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (r.id !== id || r.role !== "doctor" || r.isActive !== true || r.isBoundOwner === true ||
      typeof r.doctorPermissionsRevision !== "string" || !/^[a-f0-9]{64}$/.test(r.doctorPermissionsRevision) ||
      !r.permissions || typeof r.permissions !== "object") return null;
  const p = r.permissions as Record<string, unknown>;
  if (![...keys, ...contextKeys].every(key => typeof p[key] === "boolean")) return null;
  return { revision: r.doctorPermissionsRevision, grants: Object.fromEntries(keys.map(key => [key, p[key]])) as Record<Key, boolean>, context: Object.fromEntries(contextKeys.map(key => [key, p[key]])) as Record<ContextKey, boolean> };
}

export default function DoctorFinancePermissions(props: DoctorEditorProps) {
  const { view, draft, setDraft, changed, loading, saving, error, status, setStatus, stale, save, reviewControls } =
    useDoctorPermissionEditor(props, keys, readView, "حُفظت أذونات القراءة المالية للطبيب.");
  const revenue = Boolean(view && (view.context.canViewClinicRevenue || view.context.canViewClinicFinance));
  function unavailable(key: Key, snapshot = view, values = draft): string | null {
    if (!snapshot || !values) return "جارٍ التحقق من الأذونات.";
    const hasRevenue = snapshot.context.canViewClinicRevenue || snapshot.context.canViewClinicFinance;
    if (key === "canViewClinicProfits") {
      const currentlyEnabled = values.canViewClinicProfits || values.canViewAdminReports || snapshot.grants.canViewClinicProfits || snapshot.grants.canViewAdminReports;
      if (!currentlyEnabled && (!hasRevenue || !values.canViewExpenses)) {
        return "يحتاج الصافي حق الإيرادات والمصروفات القائمين. لا تُمنح هذه التبعيات تلقائيًا.";
      }
    }
    if (key === "canViewOtherDoctorsAccounts") {
      if (hasRevenue) return "منحة إيرادات أو مالية المركز القائمة تتيح عمولات الجميع عند فتح بوابة العمولات؛ هذا المفتاح وحده لا يسحبها.";
      if (!values.canViewOwnCommissions) return "بوابة عرض عمولات الطبيب غير مفعّلة. لا تُفعّل تلقائيًا.";
    }
    return null;
  }
  return <section className="space-y-3" aria-label="أذونات القراءة المالية للطبيب">
    <h3 className="font-bold">الحسابات والمصروفات والعمولات — الطبيب</h3>
    <p className="text-sm text-slate-600">حساب المريض يبقى ضمن نطاق مرضى الطبيب ولا يمنح التحصيل أو إجماليات المركز. عرض المصروفات حق مستقل، ولا يمنح إصدار سند صرف.</p>
    <p className="text-sm text-slate-600">العمولات تخص الطبيب ما لم تكن لديه منح قائمة لإيرادات المركز أو مالية المركز أو حسابات الأطباء الآخرين؛ عندها يطبق Mini نطاق الجميع الحالي. هذا المفتاح لا يغيّر تلك المنح.</p>
    <p className="text-sm text-slate-600">التقرير الإجمالي يحتاج حق الإيرادات القائم؛ المصروفات داخله تحتاج حقها، والصافي يحتاج الإيرادات والمصروفات وحق الأرباح معًا. لا يمنح هذا القسم تلك الحقوق تلقائيًا.</p>
    <p className="text-xs text-slate-500">الاستقبال يرى حساب المريض ويحصّل ضمن منح التحصيل الحالية، ولا يرى مصروفات المركز أو عمولاته أو تقاريره الإجمالية. سجل حفظ الطبيب حدث عام، وليس سجل أذونات الاستقبال التفصيلي.</p>
    {loading && <p role="status">جارٍ تحميل أذونات القراءة المالية…</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {status && <p role="status" className="text-sm text-emerald-700">{status}</p>}
    {view && <div className="rounded-lg border bg-slate-50 p-3 text-sm" aria-label="نطاق الرؤية المالية المحفوظ">
      <p>إجماليات الإيراد المحفوظة: {revenue ? "متاحة" : "غير متاحة"}.</p>
      <p>صافي الربح المحفوظ: {revenue && view.grants.canViewExpenses && (view.grants.canViewClinicProfits || view.grants.canViewAdminReports) ? "متاح" : "غير متاح"}.</p>
      <p>نطاق العمولات المحفوظ: {!view.grants.canViewOwnCommissions ? "غير متاح" : revenue || view.grants.canViewOtherDoctorsAccounts ? "جميع الأطباء" : "الطبيب نفسه وفق ربط الجهة"}.</p>
      <p className="mt-2 text-xs text-slate-600">إيرادات المركز أو مالية المركز توسعان أيضًا نطاق العمولات. تُعرض حالتهما هنا للقراءة فقط؛ لا يُستخدم مفتاح أوسع لمنح تقرير ضيق. الحالة أعلاه محفوظة، ولا تتغير قبل الحفظ.</p>
    </div>}
    {view && draft && <fieldset disabled={saving || loading || stale} className="space-y-2">
      {visibleKeys.map(key => {
        const checked = key === "canViewClinicProfits"
          ? (draft.canViewClinicProfits || draft.canViewAdminReports)
          : draft[key];
        const legacyNote = key === "canViewClinicProfits" && view.grants.canViewAdminReports
          ? "إلغاء التفعيل سيسحب أيضًا العلامة القديمة «التقارير الإدارية» لإيقاف عرض صافي الربح بالكامل."
          : null;
        const hint = unavailable(key) ?? legacyNote;
        return <label key={key} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          <span>{visibleLabels[key]}{hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}</span>
          <input
            type="checkbox"
            aria-label={visibleLabels[key]}
            disabled={Boolean(unavailable(key))}
            checked={checked}
            onChange={e => {
              const nextChecked = e.currentTarget.checked;
              if (key === "canViewClinicProfits") {
                setDraft({
                  ...draft,
                  canViewClinicProfits: nextChecked,
                  canViewAdminReports: nextChecked ? draft.canViewAdminReports : false,
                });
              } else {
                setDraft({ ...draft, [key]: nextChecked });
              }
              setStatus("");
            }}
          />
        </label>;
      })}
    </fieldset>}
    {changed.length > 0 && <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm font-bold">مراجعة تغييرات أذونات القراءة المالية</p>
      <ul className="text-sm">{changed.map(key => <li key={key}>{draft?.[key] ? "منح" : "سحب"}: {labels[key]}</li>)}</ul>
      <button type="button" disabled={saving || loading || stale || Boolean(error)} onClick={() => void save()} className="rounded-lg bg-brand-blue px-3 py-2 text-sm font-bold text-white disabled:opacity-50">حفظ أذونات القراءة المالية</button>
      <button type="button" disabled={saving} onClick={() => { setDraft(view!.grants); setStatus(""); }} className="mx-2 rounded-lg border px-3 py-2 text-sm">تجاهل مسودة القراءة المالية</button>
    </div>}
    {reviewControls(labels, unavailable)}
  </section>;
}
