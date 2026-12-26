"use client";
import { useEffect, useState } from "react";

interface GrantView { staffId: number; granted: boolean; revision: string; auditPending?: boolean }
export default function FullBackupDownloadPermission({ staffId }: { staffId: number }) {
  const [view, setView] = useState<GrantView | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    void fetch(`/api/staff-access/${staffId}/backup-download`, { cache: "no-store", signal: ctrl.signal })
      .then(async res => {
        const data = await res.json();
        if (!res.ok || data.staffId !== staffId) throw new Error(data.message || "تعذّر تحميل الصلاحية.");
        if (!ctrl.signal.aborted) setView(data);
      }).catch(e => { if (!ctrl.signal.aborted) setMessage(e instanceof Error ? e.message : "تعذّر الاتصال."); });
    return () => ctrl.abort();
  }, [staffId, reload]);
  async function save() {
    if (!view || view.staffId !== staffId || busy || !reason.trim()) return;
    const granted = !view.granted;
    if (granted && !window.confirm("هذه الصلاحية تسمح بتنزيل جميع ملفات المرضى والأشعة والبيانات المالية. هل تريد منح هذا الحساب صراحةً؟")) return;
    setBusy(true); setMessage("");
    try {
      const res = await fetch(`/api/staff-access/${staffId}/backup-download`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: view.revision, granted, reason: reason.trim() }),
      });
      const data = await res.json();
      if (res.status === 409) { setView(null); setReload(n => n+1); }
      if (!res.ok || data.staffId !== staffId) throw new Error(data.message || "تعذّر حفظ الصلاحية.");
      setView(data); setReason("");
      setMessage(data.auditPending ? "حُفظ السحب، وسيكتمل سجل التدقيق عند توفره." : "حُفظت الصلاحية وسُجّل التغيير.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "تعذّر الاتصال."); }
    finally { setBusy(false); }
  }
  return (
    <details open data-backup-download-permission className="rounded-xl border border-amber-300 bg-white p-4">
      <summary className="cursor-pointer font-bold text-navy-900">صلاحية تنزيل النسخة الاحتياطية الكاملة</summary>
      <p className="mt-2 text-sm text-slate-600">إذن مستقل وخطير، معطّل افتراضيًا. يمنح الموظف تنزيل قاعدة البيانات والأشعة والمستندات فقط، ولا يمنحه إدارة النسخ أو استعادتها أو حذفها أو تفويض غيره.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="font-bold">{view ? (view.granted ? "ممنوحة لهذا الحساب" : "غير ممنوحة") : "جارٍ التحقق…"}</span>
        <label className="text-xs font-bold">سبب تغيير صلاحية التنزيل
          <input value={reason} onChange={e => setReason(e.target.value)} maxLength={240}
            className="ms-2 rounded-lg border border-slate-300 px-3 py-2" disabled={!view || busy} />
        </label>
        <button type="button" disabled={!view || busy || !reason.trim()} onClick={() => void save()}
          className="min-h-10 rounded-lg bg-navy-900 px-3 text-xs font-bold text-white disabled:opacity-50">
          {view?.granted ? "سحب صلاحية التنزيل" : "منح صلاحية التنزيل"}
        </button>
      </div>
      {message && <p className="mt-2 text-sm" role="status">{message}</p>}
    </details>
  );
}
