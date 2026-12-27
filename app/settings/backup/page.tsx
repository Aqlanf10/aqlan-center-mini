"use client";
import { NUMBERING_CUTOVER_MESSAGE } from "@/lib/restore/numbering-hold";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { DeviceBackupRestorePanel } from "@/components/settings/DeviceBackupRestorePanel";
import { useSession } from "@/components/SessionProvider";

interface BackupRecord {
  backupId: string;
  createdAt: string;
  triggerType: "manual" | "scheduled";
  archiveSha256: string;
  archiveBytes: number;
  documentCount: number;
  replicationStatus: string;
  deletionProtection: "only-verified" | "latest-verified" | "external-anchor" | "not-found" | null;
}

interface RestoreDrillVerificationSummary {
  patients: number;
  appointments: number;
  invoices: number;
  payments: number;
  patientDocuments: number;
  expenseAttachments: number;
  prescriptions: number;
  auditLog: number;
  currenciesSeen: string[];
  migrationsApplied: number;
}

interface RestoreDrillSummary {
  backupId: string;
  requestedAt: string;
  completedAt: string | null;
  triggerType?: "manual" | "scheduled";
  status: "running" | "restored" | "failed";
  targetEnvironment: "staging" | "test";
  archiveSha256: string;
  documentsVerified: number;
  tablesCount: number;
  durationMs: number | null;
  readyForCutover: boolean;
  errorCode: string | null;
  verificationSummary?: RestoreDrillVerificationSummary | null;
}

interface RestoreDrillFreshness {
  status: "fresh" | "due" | "overdue" | "failed" | "never-tested" | "no-verified-backup";
  reason: string;
  maxAgeDays: number;
  needsDrill: boolean;
  lastSuccessAt: string | null;
  lastSuccessBackupId: string | null;
  ageHours: number | null;
  daysSinceLastSuccess: number | null;
  nextDueAt: string | null;
  latestVerifiedBackupId: string | null;
  latestVerifiedBackupTested: boolean;
}

interface BackupPayload {
  history: BackupRecord[];
  storage: {
    verifiedCount: number;
    totalArchiveBytes: number;
  };
  restore: {
    available: boolean;
    targetEnvironment: "staging" | "test" | null;
    reason: string | null;
    freshness?: RestoreDrillFreshness | null;
    lastDrill: RestoreDrillSummary | null;
    history?: RestoreDrillSummary[];
  };
  status?: {
    lastSuccess?: {
      backupId: string;
      createdAt: string;
      archiveBytes: number;
    } | null;
  };
}

function freshnessBadge(status: RestoreDrillFreshness["status"]): { label: string; className: string } {
  switch (status) {
    case "fresh":
      return { label: "حديث ✓", className: "bg-emerald-100 text-emerald-800 border border-emerald-200" };
    case "due":
      return { label: "مستحق للاختبار", className: "bg-amber-100 text-amber-900 border border-amber-200" };
    case "overdue":
      return { label: "متأخر — يلزم اختبار", className: "bg-red-100 text-red-800 border border-red-200" };
    case "failed":
      return { label: "فشل آخر اختبار", className: "bg-red-100 text-red-800 border border-red-200" };
    case "never-tested":
      return { label: "لم يُختبر بعد", className: "bg-amber-100 text-amber-900 border border-amber-200" };
    default:
      return { label: "بانتظار نسخة Verified", className: "bg-slate-100 text-slate-700 border border-slate-200" };
  }
}

function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function restoreReasonText(reason: string | null): string {
  const map: Record<string, string> = {
    "missing-target": "هدف الاستعادة المعزول غير مهيأ بعد.",
    "missing-classification": "هدف الاستعادة يحتاج تصنيف staging أو test.",
    "unsafe-classification": "هدف الاستعادة الحالي غير آمن.",
    "target-not-dedicated": "هدف الاستعادة لم يُعتمد كقاعدة مخصصة قابلة للمسح.",
    "production-collision": "هدف الاستعادة يطابق Production وتم رفضه.",
  };
  return reason ? (map[reason] ?? reason) : "الاستعادة المعزولة غير متاحة.";
}

function protectionText(reason: BackupRecord["deletionProtection"]): string | null {
  if (reason === "only-verified") return "محمي: النسخة المتحققة الوحيدة";
  if (reason === "latest-verified") return "محمي: أحدث نسخة Verified";
  if (reason === "external-anchor") return "محمي: آخر نجاح لوجهة خارجية";
  return null;
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

export default function BackupRecoveryPage() {
  const session = useSession();
  const isVerifiedOwner = session?.role === "admin" && session?.isOwner === true;
  const canViewBackup =
    session?.role === "admin" &&
    (isVerifiedOwner ||
      (session.effectivePermissions?.canExportData !== false &&
        session.effectivePermissions?.canViewSettings !== false));
  const canManageBackup =
    session?.role === "admin" &&
    (isVerifiedOwner ||
      (session.effectivePermissions?.canExportData !== false &&
        session.effectivePermissions?.canEditOperationalSettings !== false));
  const [data, setData] = useState<BackupPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessDenied, setAccessDenied] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    if (!canViewBackup) {
      setData(null);
      setAccessDenied("هذه الشاشة محصورة بالمالك المعتمد أو من يملك صلاحية النسخ الاحتياطي.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setAccessDenied(null);
    try {
      const response = await fetch("/api/settings/backup", { cache: "no-store" });
      const payload = await json(response);
      if (response.status === 401 || response.status === 403) {
        setData(null);
        setAccessDenied(
          typeof payload.message === "string"
            ? payload.message
            : "إدارة النسخ الاحتياطي صلاحية حصرية للمالك المعتمد.",
        );
        setError(null);
        return;
      }
      if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : "تعذّر تحميل النسخ.");
      setData(payload as unknown as BackupPayload);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر تحميل النسخ.");
    } finally {
      setLoading(false);
    }
  }, [session, canViewBackup]);

  useEffect(() => { void load(); }, [load]);

  const runBackup = async () => {
    setBusy("backup");
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/settings/backup/run", { method: "POST" });
      const payload = await json(response);
      if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : "فشل النسخ.");
      setSuccess("اكتملت النسخة الجديدة وتم التحقق منها.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "فشل النسخ.");
    } finally {
      setBusy(null);
    }
  };

  const deleteBackup = async () => {
    if (!deleteTarget || deleteReason.trim().length < 5) return;
    setBusy(`delete:${deleteTarget.backupId}`);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch(`/api/settings/backup/archive/${encodeURIComponent(deleteTarget.backupId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: deleteReason.trim(), confirmation: deleteTarget.backupId }),
      });
      const payload = await json(response);
      if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : "تعذّر حذف النسخة.");
      setSuccess(`حُذفت النسخة القديمة وحررت ${sizeText(Number(payload.freedBytes ?? 0))} من المساحة.`);
      setDeleteTarget(null);
      setDeleteReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذّر حذف النسخة.");
    } finally {
      setBusy(null);
    }
  };

  const restoreDrill = async () => {
    if (!restoreTarget) return;
    setBusy(`restore:${restoreTarget.backupId}`);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/settings/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backupId: restoreTarget.backupId, confirmation: restoreTarget.backupId }),
      });
      const payload = await json(response);
      if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : "فشل اختبار الاستعادة.");
      setSuccess(NUMBERING_CUTOVER_MESSAGE);
      setRestoreTarget(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "فشل اختبار الاستعادة.");
    } finally {
      setBusy(null);
    }
  };

  if (session && (!canViewBackup || accessDenied)) {
    return (
      <main className="mx-auto max-w-3xl p-4 pb-16" dir="rtl">
        <section
          data-testid="settings-subpage-denied"
          role="alert"
          className="mt-8 rounded-2xl border border-amber-200 bg-white p-6 text-right shadow-sm"
        >
          <h1 className="text-base font-black text-navy-950">غير مصرح بالوصول إلى إدارة النسخ والاستعادة</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {accessDenied ?? "هذه الشاشة محصورة بالمالك المعتمد فقط."}
          </p>
          <div className="mt-4">
            <Link
              href="/settings"
              className="inline-flex items-center rounded-xl bg-navy-950 px-4 py-2 text-xs font-bold text-white hover:bg-navy-800"
            >
              العودة إلى الإعدادات
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-5xl p-4 pb-20" dir="rtl">
      <PageHeader
        title="إدارة النسخ والاستعادة"
        subtitle="للمالك المعتمد — النسخ Verified، الحذف المحمي، واختبار الاستعادة المعزول"
        links={[
          { href: "/settings", label: "‹ الإعدادات" },
          { href: "/settings/backup", label: "إدارة النسخ", current: true },
        ]}
      />

      {error ? <div role="alert" className="mb-4 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}
      {success ? <div role="status" className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{success}</div> : null}

      <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-navy-950">التحكم بالطوارئ</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              تُختبر النسخة على قاعدة مخصصة للتحقق من السجلات والمستندات.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void load()} disabled={loading}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">
              تحديث
            </button>
            {canManageBackup ? (
              <button type="button" onClick={() => void runBackup()} disabled={busy !== null}
                className="rounded-xl bg-navy-950 px-4 py-2 text-xs font-black text-white disabled:opacity-50">
                {busy === "backup" ? "جارٍ النسخ…" : "نسخ الآن"}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {data ? (
        <section className="mb-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center">
            <p className="text-2xl font-black text-navy-950">{data.storage.verifiedCount}</p>
            <p className="mt-1 text-xs font-bold text-slate-500">نسخة Verified محفوظة</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center">
            <p className="text-2xl font-black text-navy-950">{sizeText(data.storage.totalArchiveBytes)}</p>
            <p className="mt-1 text-xs font-bold text-slate-500">إجمالي مساحة النسخ المتحققة</p>
          </div>
        </section>
      ) : null}

      <section
        data-testid="restore-drill-card"
        className={`mb-4 rounded-2xl border p-4 ${data?.restore.available ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-black text-navy-950">اختبار الاستعادة الدوري — Restore Drill</h2>
              {data?.restore.freshness ? (
                <span
                  data-testid="restore-drill-freshness-badge"
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${freshnessBadge(data.restore.freshness.status).className}`}
                >
                  {freshnessBadge(data.restore.freshness.status).label}
                </span>
              ) : null}
            </div>
            {data?.restore.available ? (
              <p className="mt-1 text-xs text-emerald-900">
                الهدف المعزول جاهز ({data.restore.targetEnvironment}). يمكنك اختبار أي نسخة قبل قرار التحويل للإنتاج.
              </p>
            ) : (
              <p className="mt-1 text-xs text-amber-900">{restoreReasonText(data?.restore.reason ?? null)}</p>
            )}
            {data?.restore.freshness ? (
              <p className="mt-1 text-[11px] text-slate-700">
                الدورية المعتمدة: كل {data.restore.freshness.maxAgeDays} أيام
                {data.restore.freshness.latestVerifiedBackupId
                  ? ` · أحدث نسخة Verified: ${data.restore.freshness.latestVerifiedBackupTested ? "مختبرة ✓" : "لم تُختبر بعد"}`
                  : ""}
                {data.restore.freshness.nextDueAt
                  ? ` · الاستحقاق القادم: ${new Date(data.restore.freshness.nextDueAt).toLocaleDateString("ar-YE")}`
                  : ""}
              </p>
            ) : null}
          </div>
          {canManageBackup && data?.restore.available && data.history[0] ? (
            <button
              type="button"
              data-testid="restore-drill-latest-btn"
              disabled={busy !== null}
              onClick={() => {
                setRestoreTarget(data.history[0]);
                setDeleteTarget(null);
              }}
              className="rounded-xl bg-navy-950 px-3.5 py-2 text-xs font-black text-white disabled:opacity-50"
            >
              اختبار أحدث نسخة الآن
            </button>
          ) : null}
        </div>

        {data?.restore.lastDrill ? (
          <div className="mt-3 rounded-xl bg-white/85 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <strong>آخر اختبار:</strong>
              <span>
                {data.restore.lastDrill.status === "restored" ? NUMBERING_CUTOVER_MESSAGE : data.restore.lastDrill.status}
              </span>
              <span>· {data.restore.lastDrill.triggerType === "scheduled" ? "مجدول" : "يدوي"}</span>
              <span>· {data.restore.lastDrill.documentsVerified} مستند متحقق</span>
              <span>· {data.restore.lastDrill.tablesCount} جدول</span>
              {typeof data.restore.lastDrill.durationMs === "number"
                ? <span>· {(data.restore.lastDrill.durationMs / 1000).toFixed(1)} ث</span>
                : null}
            </div>
            {data.restore.lastDrill.verificationSummary ? (
              <div
                data-testid="restore-drill-verification-summary"
                className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-slate-700"
              >
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  المرضى: {data.restore.lastDrill.verificationSummary.patients}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  المواعيد: {data.restore.lastDrill.verificationSummary.appointments}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  الفواتير: {data.restore.lastDrill.verificationSummary.invoices}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  الدفعات: {data.restore.lastDrill.verificationSummary.payments}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  المستندات: {data.restore.lastDrill.verificationSummary.patientDocuments + data.restore.lastDrill.verificationSummary.expenseAttachments}
                </span>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-bold">
                  التدقيق: {data.restore.lastDrill.verificationSummary.auditLog}
                </span>
                {data.restore.lastDrill.verificationSummary.currenciesSeen.length > 0 ? (
                  <span className="rounded-lg bg-emerald-100 px-2 py-0.5 font-bold text-emerald-900" dir="ltr">
                    {data.restore.lastDrill.verificationSummary.currenciesSeen.join(" / ")}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {data?.restore.history && data.restore.history.length > 0 ? (
          <details className="mt-3 rounded-xl bg-white/85 p-3 text-xs" data-testid="restore-drill-history">
            <summary className="cursor-pointer font-black text-navy-950">
              سجل اختبارات الاستعادة الدورية ({data.restore.history.length})
            </summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-right text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 pl-2 font-bold">التاريخ</th>
                    <th className="py-1.5 pl-2 font-bold">النوع</th>
                    <th className="py-1.5 pl-2 font-bold">الحالة</th>
                    <th className="py-1.5 pl-2 font-bold">المستندات / الجداول</th>
                    <th className="py-1.5 font-bold">النسخة</th>
                  </tr>
                </thead>
                <tbody>
                  {data.restore.history.map((entry) => (
                    <tr key={`${entry.backupId}-${entry.requestedAt}`} className="border-b border-slate-100 last:border-0">
                      <td className="py-1.5 pl-2 whitespace-nowrap text-slate-700">
                        {new Date(entry.completedAt ?? entry.requestedAt).toLocaleString("ar-YE")}
                      </td>
                      <td className="py-1.5 pl-2 whitespace-nowrap text-slate-600">
                        {entry.triggerType === "scheduled" ? "مجدول" : "يدوي"}
                      </td>
                      <td className="py-1.5 pl-2 whitespace-nowrap">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                            entry.status === "restored"
                              ? "bg-emerald-50 text-emerald-700"
                              : entry.status === "failed"
                                ? "bg-red-50 text-red-700"
                                : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {entry.status === "restored" ? "نجح (معزول)" : entry.status === "failed" ? "فشل" : "جارٍ"}
                        </span>
                      </td>
                      <td className="py-1.5 pl-2 whitespace-nowrap text-slate-700">
                        {entry.documentsVerified} مستند · {entry.tablesCount} جدول
                        {typeof entry.durationMs === "number" ? ` · ${(entry.durationMs / 1000).toFixed(1)} ث` : ""}
                      </td>
                      <td className="py-1.5 font-mono text-[10px] text-slate-500" dir="ltr">
                        {entry.archiveSha256.slice(0, 12)}…
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : null}
      </section>

      {loading ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">جارٍ تحميل النسخ…</section>
      ) : data?.history?.length ? (
        <section className="space-y-3">
          {data.history.map((record) => {
            const protection = protectionText(record.deletionProtection);
            const restoring = busy === `restore:${record.backupId}`;
            const deleting = busy === `delete:${record.backupId}`;
            return (
              <article key={record.backupId} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-black text-emerald-700">VERIFIED</span>
                      <span className="text-[10px] font-bold text-slate-500">{record.triggerType === "manual" ? "يدوي" : "مجدول"}</span>
                      {protection ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">{protection}</span> : null}
                    </div>
                    <h3 className="mt-2 break-all text-xs font-black text-navy-950">{record.backupId}</h3>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {new Date(record.createdAt).toLocaleString("ar-YE")} · {sizeText(record.archiveBytes)} · {record.documentCount} مستند
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">SHA {record.archiveSha256.slice(0, 16)}…</p>
                  </div>
                  {canManageBackup ? (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={!data.restore.available || busy !== null}
                        onClick={() => { setRestoreTarget(record); setDeleteTarget(null); }}
                        className="rounded-xl border border-brand-blue bg-white px-3 py-2 text-xs font-black text-brand-blue disabled:opacity-40">
                        {restoring ? "جارٍ الاختبار…" : "اختبار الاستعادة"}
                      </button>
                      <button type="button" disabled={Boolean(record.deletionProtection) || busy !== null}
                        onClick={() => { setDeleteTarget(record); setRestoreTarget(null); setDeleteReason(""); }}
                        className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-black text-red-700 disabled:opacity-40">
                        {deleting ? "جارٍ الحذف…" : "حذف النسخة"}
                      </button>
                    </div>
                  ) : null}
                </div>

                {canManageBackup && restoreTarget?.backupId === record.backupId ? (
                  <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-black text-amber-900">تأكيد Restore Drill</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-amber-800">
                      سيُمسح هدف الاستعادة المخصص staging/test ثم تُستعاد هذه النسخة إليه. Production لن يُلمس.
                    </p>
                    <div className="mt-3 flex gap-2">
                      <button type="button" onClick={() => void restoreDrill()} disabled={busy !== null}
                        className="rounded-xl bg-navy-950 px-4 py-2 text-xs font-black text-white disabled:opacity-50">
                        تأكيد اختبار الاستعادة
                      </button>
                      <button type="button" onClick={() => setRestoreTarget(null)} disabled={busy !== null}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700">إلغاء</button>
                    </div>
                  </div>
                ) : null}

                {canManageBackup && deleteTarget?.backupId === record.backupId ? (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3">
                    <p className="text-xs font-black text-red-900">حذف نهائي من القرص الدائم</p>
                    <p className="mt-1 text-[11px] text-red-800">السجل سيبقى كشهادة حذف، لكن ملف الأرشيف نفسه سيُزال لتحرير المساحة.</p>
                    <input value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="سبب الحذف — مثال: نسخة قديمة بعد تحقق النسخة الأحدث"
                      className="mt-3 w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-sm" />
                    <div className="mt-3 flex gap-2">
                      <button type="button" onClick={() => void deleteBackup()}
                        disabled={busy !== null || deleteReason.trim().length < 5}
                        className="rounded-xl bg-red-700 px-4 py-2 text-xs font-black text-white disabled:opacity-50">
                        تأكيد حذف النسخة
                      </button>
                      <button type="button" onClick={() => { setDeleteTarget(null); setDeleteReason(""); }} disabled={busy !== null}
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700">إلغاء</button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      ) : (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
          لا توجد نسخ Verified متاحة على القرص الدائم.
        </section>
      )}

      <section className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
        <strong>حماية المساحة والرجوع:</strong> أحدث نسخة Verified والنسخة الوحيدة لا يمكن حذفها. الحذف اليدوي لا يغيّر قاعدة البيانات، والاستعادة النهائية إلى Production لا تتم تلقائيًا من هذه الصفحة.
      </section>

      {isVerifiedOwner ? <DeviceBackupRestorePanel /> : null}

      <div className="mt-4">
        <Link href="/settings" className="text-xs font-bold text-brand-blue">العودة إلى الإعدادات المركزية</Link>
      </div>
    </main>
  );
}
