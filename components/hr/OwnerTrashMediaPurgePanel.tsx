"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import type {
  OwnerMediaPurgePreview,
  OwnerTrashedMediaBinView,
} from "@/lib/owner-trash-media-purge";

const DEFAULT_CONFIRM_PHRASE_AR = "حذف نهائي";

function formatBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${safe} بايت`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} كيلوبايت`;
  return `${(safe / (1024 * 1024)).toFixed(2)} ميجابايت`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ar-YE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function kindLabelAr(kind: string): string {
  switch (kind) {
    case "xray":
      return "أشعة";
    case "photo":
      return "صورة";
    case "report":
      return "تقرير";
    case "consent":
      return "إقرار موافقة";
    default:
      return "مستند";
  }
}

function makeIdempotencyKey(documentId: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `purge-doc-${documentId}-${crypto.randomUUID()}`;
  }
  return `purge-doc-${documentId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function OwnerTrashMediaPurgePanel({
  onChanged,
}: {
  onChanged?: () => void | Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [data, setData] = useState<OwnerTrashedMediaBinView | null>(null);

  // Soft-trash candidate state
  const [candidateId, setCandidateId] = useState("");
  const [softTrashReason, setSoftTrashReason] = useState("");

  // Restore state
  const [restoreDocId, setRestoreDocId] = useState<number | null>(null);
  const [restoreReason, setRestoreReason] = useState("");

  // Permanent purge preview & confirmation state
  const [purgePreview, setPurgePreview] = useState<OwnerMediaPurgePreview | null>(null);
  const [purgeReason, setPurgeReason] = useState("");
  const [purgeConfirmed, setPurgeConfirmed] = useState(false);
  const [purgePhrase, setPurgePhrase] = useState("");
  const [purgeIdempotencyKey, setPurgeIdempotencyKey] = useState<string | null>(null);

  const loadMediaBin = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/owner/trash/media-purge", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّر تحميل سلة الصور والمستندات.");
        return;
      }
      setData(json as OwnerTrashedMediaBinView);
    } catch {
      setError("حدث خطأ في الاتصال أثناء تحميل سلة الصور والمستندات.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMediaBin();
  }, [loadMediaBin]);

  async function handleSoftTrash() {
    const id = Number(candidateId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      setError("اختر ملفًا أو أدخل معرّف مستند رقمي صالح لنقله إلى السلة.");
      return;
    }
    if (softTrashReason.trim().length < 3) {
      setError("أدخل سببًا توثيقيًا (3 أحرف فأكثر) قبل نقل الملف إلى السلة.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash/media-purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "soft_trash",
          documentId: id,
          reason: softTrashReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّر نقل الملف إلى سلة المحذوفات.");
        return;
      }
      setMessage(json.summaryAr ?? "نُقل الملف إلى سلة المحذوفات بنجاح.");
      setCandidateId("");
      setSoftTrashReason("");
      setPurgePreview(null);
      await loadMediaBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ أثناء نقل الملف إلى سلة المحذوفات.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(documentId: number) {
    if (restoreReason.trim().length < 3) {
      setError("أدخل سببًا توثيقيًا للاستعادة (3 أحرف فأكثر).");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash/media-purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "restore",
          documentId,
          reason: restoreReason.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّرت استعادة الملف من السلة.");
        return;
      }
      setMessage(json.summaryAr ?? "تمت استعادة الملف بنجاح.");
      setRestoreDocId(null);
      setRestoreReason("");
      if (purgePreview?.documentId === documentId) setPurgePreview(null);
      await loadMediaBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ أثناء استعادة الملف.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewPurge(documentId: number) {
    setBusy(true);
    setError(null);
    setMessage(null);
    setRestoreDocId(null);
    setPurgeReason("");
    setPurgeConfirmed(false);
    setPurgePhrase("");
    setPurgeIdempotencyKey(makeIdempotencyKey(documentId));
    try {
      const res = await fetch("/api/owner/trash/media-purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "preview",
          documentId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّرت معاينة الحذف النهائي للملف.");
        setPurgePreview(null);
        return;
      }
      setPurgePreview(json as OwnerMediaPurgePreview);
    } catch {
      setError("حدث خطأ في الاتصال أثناء فحص ارتباطات الملف.");
      setPurgePreview(null);
    } finally {
      setBusy(false);
    }
  }

  const phraseMatches = useMemo(() => {
    const normalized = purgePhrase.trim().replace(/\s+/g, " ");
    return (
      normalized === DEFAULT_CONFIRM_PHRASE_AR ||
      normalized.toUpperCase() === "PERMANENT DELETE"
    );
  }, [purgePhrase]);

  async function handleExecutePurge() {
    if (!purgePreview || !purgePreview.eligible) return;
    if (purgeReason.trim().length < 3) {
      setError("السبب التوثيقي إلزامي للحذف النهائي (3 أحرف فأكثر).");
      return;
    }
    if (!purgeConfirmed || !phraseMatches) {
      setError(`أكّد الإقرار واكتب عبارة «${DEFAULT_CONFIRM_PHRASE_AR}» قبل التنفيذ.`);
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash/media-purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "purge",
          documentId: purgePreview.documentId,
          purgeToken: purgePreview.purgeToken,
          reason: purgeReason.trim(),
          confirmPermanentDelete: true,
          confirmPhrase: purgePhrase.trim(),
          idempotencyKey: purgeIdempotencyKey ?? makeIdempotencyKey(purgePreview.documentId),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّر تنفيذ الحذف النهائي الآمن.");
        if (json.code === "stale_preview" || json.code === "storage_unlink_pending_retry") {
          setPurgePreview(null);
          await loadMediaBin();
        }
        return;
      }
      setMessage(json.summaryAr ?? "تم الحذف النهائي الآمن وتحرير المساحة بنجاح.");
      setPurgePreview(null);
      setPurgeReason("");
      setPurgeConfirmed(false);
      setPurgePhrase("");
      setPurgeIdempotencyKey(null);
      await loadMediaBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ في الاتصال أثناء تنفيذ الحذف النهائي الآمن.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcilePending() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash/media-purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "reconcile" }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "تعذّر استئناف إزالة الملفات المعلّقة.");
        return;
      }
      setMessage(json.summaryAr ?? "تم تحديث حالة الملفات المعلّقة.");
      await loadMediaBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ في الاتصال أثناء استئناف إزالة الملفات المعلّقة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 w-full max-w-full space-y-3.5" data-testid="owner-media-purge-section">
      {/* Security & backup guarantee banner */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 font-black text-amber-950">
            <HardDrive className="h-4 w-4 shrink-0 text-amber-700" />
            <span>الحذف النهائي الآمن للصور والمستندات لتحرير المساحة (للمالك الموثّق فقط)</span>
          </div>
          <p className="text-[11px] leading-5 text-amber-900/90 [overflow-wrap:anywhere]">
            يقتصر الحذف النهائي على الملفات غير الضرورية الموجودة في السلة بعد فحص جميع ارتباطاتها. يُمنع حذف أي ملف مرتبط بتقرير معتمد أو سجل علاجي مقفل أو سيفالو أو تقويم أو وصفة أو موافقة أو محتوى مشترك. لا تُمسّ أي نسخة احتياطية سابقة أو جارية، ولا تُسجَّل المساحة المحرّرة إلا بعد التأكد الفعلي من إزالة الملف من القرص.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMediaBin()}
          disabled={loading || busy}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          تحديث الوسائط
        </button>
      </div>

      {/* Active backup or unverifiable lease protection notice */}
      {data?.backupLeaseUnverifiable ? (
        <div
          role="alert"
          data-testid="owner-media-backup-unverifiable"
          className="flex min-w-0 items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-900 [overflow-wrap:anywhere]"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 text-red-700" />
          <span>تعذّر التحقق من عقود النسخ الاحتياطية على القرص — أُوقف الحذف النهائي احترازيًا حفاظًا على سلامة النسخ حتى يتعافى التخزين.</span>
        </div>
      ) : data?.backupInProgress ? (
        <div
          role="status"
          data-testid="owner-media-backup-in-progress"
          className="flex min-w-0 items-center gap-2 rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 text-[11px] font-bold text-sky-900 [overflow-wrap:anywhere]"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 text-sky-700" />
          <span>توجد نسخة احتياطية كاملة قيد التنفيذ حاليًا — الحذف النهائي موقوف مؤقتًا حتى اكتمال النسخة لضمان سلامة الأرشيف.</span>
        </div>
      ) : null}

      {/* Pending physical unlink recovery banner */}
      {(data?.pendingUnlinkItems.length ?? 0) > 0 && (
        <div
          data-testid="owner-media-pending-unlink-banner"
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-950"
        >
          <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
            <div className="font-black">
              ملفات معلّقة بانتظار الإزالة الفعلية من القرص ({data?.totals.pendingUnlinkCount ?? 0} ملف · التقدير المنتظر: {formatBytes(data?.totals.pendingUnlinkEstimatedBytes ?? data?.totals.pendingUnlinkBytes ?? 0)} · المحرّر فعليًا حتى الآن: 0 بايت)
            </div>
            <div className="text-[10px] text-amber-900">
              فتح هذه الشاشة للقراءة فقط ولا يُزيل أي ملف تلقائيًا. انقر «استئناف الإزالة الآن» لتنفيذ الإزالة الفيزيائية والتحقق من اختفاء الملف قبل احتساب أي مساحة محرّرة.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleReconcilePending()}
            disabled={busy}
            data-testid="owner-media-reconcile-btn"
            className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg bg-amber-700 px-3 py-1 font-bold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0" />
            استئناف الإزالة الآن
          </button>
        </div>
      )}

      {/* Summary metrics */}
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
          <div className="text-[10px] font-bold text-slate-500">في سلة الوسائط</div>
          <div className="mt-0.5 text-sm font-black text-navy-950" data-testid="owner-media-trashed-count">
            {data?.totals.trashedCount ?? 0} ملف
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
          <div className="text-[10px] font-bold text-slate-500">الحجم التقديري في السلة (غير محرّر)</div>
          <div className="mt-0.5 text-sm font-black text-navy-950">
            {formatBytes(data?.totals.trashedEstimatedBytes ?? data?.totals.trashedTotalBytes ?? 0)}
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-2.5">
          <div className="text-[10px] font-bold text-emerald-700">تم إثبات حذفه نهائيًا</div>
          <div className="mt-0.5 text-sm font-black text-emerald-900">
            {data?.totals.purgedCount ?? 0} ملف
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-2.5">
          <div className="text-[10px] font-bold text-emerald-700">المساحة المحرّرة فعليًا (بعد التحقق)</div>
          <div className="mt-0.5 text-sm font-black text-emerald-900" data-testid="owner-media-total-freed">
            {formatBytes(data?.totals.verifiedBytesFreed ?? data?.totals.totalBytesFreed ?? 0)}
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 font-bold text-red-700 [overflow-wrap:anywhere]">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 font-bold text-emerald-800 [overflow-wrap:anywhere]">
          {message}
        </div>
      )}

      {/* Optional: Move an unnecessary active image/document into 30-day trash first */}
      {(data?.activeCandidates.length ?? 0) > 0 && (
        <section className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
          <h4 className="font-black text-navy-950">
            نقل ملف غير ضروري إلى سلة المحذوفات أولًا (مهلة استعادة 30 يومًا)
          </h4>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
              aria-label="اختيار ملف نشط لنقله إلى السلة"
              className="min-h-9 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
            >
              <option value="">اختر صورة أو مستندًا نشطًا...</option>
              {(data?.activeCandidates ?? []).map((c) => (
                <option key={c.id} value={String(c.id)}>
                  #{c.id} · {c.title} — {c.patientName} ({kindLabelAr(c.kind)} · {formatBytes(c.sizeBytes)})
                </option>
              ))}
            </select>
            <input
              value={softTrashReason}
              onChange={(e) => setSoftTrashReason(e.target.value)}
              maxLength={240}
              placeholder="سبب النقل إلى السلة (مثال: صورة مكررة غير واضحة)..."
              className="min-h-9 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
            />
            <button
              type="button"
              onClick={() => void handleSoftTrash()}
              disabled={busy || !candidateId || softTrashReason.trim().length < 3}
              className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 font-bold text-white hover:bg-amber-800 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              نقل إلى السلة (30 يومًا)
            </button>
          </div>
        </section>
      )}

      {/* Permanent Purge Preview & Confirmation Drawer */}
      {purgePreview && (
        <section
          className={`min-w-0 space-y-3 rounded-xl border-2 p-3.5 ${
            purgePreview.eligible
              ? "border-red-300 bg-red-50/40"
              : "border-amber-300 bg-amber-50/50"
          }`}
          data-testid="owner-media-purge-panel"
        >
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-slate-200/80 pb-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 font-black text-navy-950">
                <AlertTriangle className={`h-4 w-4 shrink-0 ${purgePreview.eligible ? "text-red-600" : "text-amber-700"}`} />
                <span>معاينة الحذف النهائي الآمن — {purgePreview.title} (<bdi>#{purgePreview.documentId}</bdi>)</span>
              </div>
              <div className="text-[11px] text-slate-600 [overflow-wrap:anywhere]">
                المريض: <span className="font-bold text-slate-800">{purgePreview.patientName}</span> ({purgePreview.patientNumber}) · التصنيف: {kindLabelAr(purgePreview.kind)} · النوع: <bdi>{purgePreview.mimeType}</bdi>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPurgePreview(null)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
            >
              إغلاق المعاينة
            </button>
          </div>

          {/* Preview + Storage Reclaim Card */}
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex min-h-28 flex-col items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
              {purgePreview.isImage && purgePreview.diskFileExists ? (
                <img
                  src={purgePreview.previewUrl}
                  alt={purgePreview.title}
                  className="max-h-36 w-auto rounded object-contain"
                  data-testid="owner-media-purge-preview-img"
                />
              ) : (
                <div className="flex flex-col items-center gap-1.5 py-3 text-slate-500">
                  <FileText className="h-8 w-8 text-slate-400" />
                  <span className="text-[11px] font-bold">{purgePreview.mimeType}</span>
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-1.5 rounded-xl border border-slate-200 bg-white p-3 sm:col-span-2">
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <span className="text-slate-500">الحجم المسجّل:</span>{" "}
                  <span className="font-bold text-slate-900">{formatBytes(purgePreview.dbSizeBytes)}</span>
                </div>
                <div>
                  <span className="text-slate-500">الحجم الفعلي على القرص:</span>{" "}
                  <span className="font-bold text-slate-900">{formatBytes(purgePreview.actualDiskBytes)}</span>
                </div>
                <div>
                  <span className="text-slate-500">مراجع مشتركة أخرى:</span>{" "}
                  <span className={`font-bold ${purgePreview.sharedReferences.totalOtherReferences > 0 ? "text-red-700" : "text-emerald-700"}`}>
                    {purgePreview.sharedReferences.totalOtherReferences}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">تاريخ النقل للسلة:</span>{" "}
                  <span className="font-bold text-slate-900">{formatDateTime(purgePreview.removedAt)}</span>
                </div>
              </div>

              <div
                className={`mt-2 flex items-center justify-between rounded-lg px-3 py-2 font-black ${
                  purgePreview.eligible
                    ? "bg-emerald-50 text-emerald-900 border border-emerald-200"
                    : "bg-slate-100 text-slate-700 border border-slate-200"
                }`}
                data-testid="owner-media-reclaimable-bytes"
              >
                <span>التقدير المتوقع تحريره بعد التحقق (غير محرّر بعد):</span>
                <span>{formatBytes(purgePreview.expectedReclaimableBytes)}</span>
              </div>

              <p className="text-[11px] text-slate-600 leading-4 [overflow-wrap:anywhere]">
                {purgePreview.backupsUntouchedGuaranteeAr}
              </p>
            </div>
          </div>

          {/* Complete Reference & Policy Inspection Checklist */}
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center gap-1.5 font-black text-navy-950">
              <ShieldCheck className="h-4 w-4 text-navy-800" />
              <span>نتائج فحص الارتباطات وسياسة حفظ السجلات</span>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
              {purgePreview.checks.map((chk) => (
                <div
                  key={chk.code}
                  className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    chk.passed
                      ? "border-emerald-200 bg-emerald-50/60 text-emerald-950"
                      : "border-red-200 bg-red-50/80 text-red-950"
                  }`}
                >
                  {chk.passed ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                  )}
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="font-bold">{chk.labelAr}</div>
                    <div className="text-[10px] opacity-90">{chk.detailAr}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Blockers OR Explicit Confirmation Form */}
          {!purgePreview.eligible ? (
            <div
              className="space-y-1.5 rounded-xl border border-red-300 bg-red-50 p-3 text-red-900"
              data-testid="owner-media-purge-blocked"
            >
              <div className="flex items-center gap-1.5 font-black">
                <ShieldAlert className="h-4 w-4 shrink-0 text-red-700" />
                <span>الحذف النهائي محظور لهذا الملف</span>
              </div>
              <ul className="list-disc space-y-1 pr-5 text-[11px] font-bold [overflow-wrap:anywhere]">
                {purgePreview.blockers.map((b) => (
                  <li key={b.code}>{b.message}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-2.5 rounded-xl border border-red-300 bg-white p-3">
              <div className="font-black text-red-800">
                تأكيد الحذف النهائي الآمن (لا يمكن التراجع بعد التنفيذ)
              </div>
              <label className="grid min-w-0 gap-1 font-bold text-slate-800">
                سبب الحذف النهائي (إلزامي — يُحفظ دائمًا في سجل التدقيق)
                <input
                  value={purgeReason}
                  onChange={(e) => setPurgeReason(e.target.value)}
                  maxLength={240}
                  data-testid="owner-media-purge-reason"
                  placeholder="مثال: صورة مكررة غير تشخيصية لتحرير مساحة التخزين..."
                  className="min-h-9 min-w-0 w-full rounded-lg border border-red-300 bg-white px-3 py-1.5 font-normal"
                />
              </label>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-red-200 bg-red-50/50 p-2.5 text-[11px] font-bold text-red-950">
                <input
                  type="checkbox"
                  checked={purgeConfirmed}
                  onChange={(e) => setPurgeConfirmed(e.target.checked)}
                  data-testid="owner-media-purge-checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-red-700"
                />
                <span className="[overflow-wrap:anywhere]">
                  أقرّ بأنني المالك الموثّق وأن هذا الملف غير مرتبط بأي سجل طبي أو تقويم أو محتوى مشترك، وأن حذفه نهائي ولا يمكن استعادته من السلة لاحقًا (دون المساس بأي نسخة احتياطية).
                </span>
              </label>

              <label className="grid min-w-0 gap-1 font-bold text-slate-800">
                اكتب عبارة التأكيد: <span className="text-red-700">«{DEFAULT_CONFIRM_PHRASE_AR}»</span>
                <input
                  value={purgePhrase}
                  onChange={(e) => setPurgePhrase(e.target.value)}
                  data-testid="owner-media-purge-phrase"
                  placeholder={DEFAULT_CONFIRM_PHRASE_AR}
                  className="min-h-9 min-w-0 w-full rounded-lg border border-red-300 bg-white px-3 py-1.5 font-normal sm:max-w-xs"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleExecutePurge()}
                  disabled={busy || purgeReason.trim().length < 3 || !purgeConfirmed || !phraseMatches}
                  data-testid="owner-media-purge-confirm-btn"
                  className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 font-bold text-white hover:bg-red-800 disabled:opacity-50 sm:w-auto"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  تأكيد الحذف النهائي وتحرير {formatBytes(purgePreview.expectedReclaimableBytes)}
                </button>
                <button
                  type="button"
                  onClick={() => setPurgePreview(null)}
                  disabled={busy}
                  className="min-h-9 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-bold text-slate-600 hover:bg-slate-50"
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Trashed Media List */}
      <section className="min-w-0 space-y-2">
        <h4 className="font-black text-navy-950">
          الصور والمستندات الموجودة في السلة حاليًا ({data?.trashedItems.length ?? 0})
        </h4>
        {(data?.trashedItems.length ?? 0) === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 px-4 py-6 text-center text-slate-500">
            لا توجد صور أو مستندات في سلة المحذوفات حاليًا.
          </div>
        ) : (
          <div className="space-y-2">
            {(data?.trashedItems ?? []).map((item) => {
              const restoring = restoreDocId === item.id;
              const isExpired = item.restoreWindowStatus === "expired";
              return (
                <div
                  key={item.id}
                  className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-3"
                  data-testid={`owner-trashed-media-item-${item.id}`}
                >
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500">
                        {item.isImage ? (
                          <ImageIcon className="h-5 w-5 text-sky-700" />
                        ) : (
                          <FileText className="h-5 w-5 text-slate-500" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-black text-navy-950 [overflow-wrap:anywhere]">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {kindLabelAr(item.kind)}
                          </span>
                          <span>{item.title}</span>
                          <span className="text-[11px] font-bold text-slate-500">
                            (<bdi>#{item.id}</bdi>)
                          </span>
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                            {formatBytes(item.sizeBytes)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 [overflow-wrap:anywhere]">
                          المريض: <span className="font-bold text-slate-800">{item.patientName}</span> ({item.patientNumber}) · سبب النقل: <span className="font-bold text-slate-800">{item.removedNote || "—"}</span> · بتاريخ {formatDateTime(item.removedAt)}
                        </div>
                        <div className="text-[11px]">
                          {isExpired ? (
                            <span className="font-bold text-amber-800">
                              انتهت مهلة 30 يومًا للاستعادة — محفوظ بلا حذف تلقائي
                            </span>
                          ) : (
                            <span className="font-bold text-emerald-700">
                              متبقي {item.restoreDaysRemaining} يومًا للاستعادة
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex w-full shrink-0 flex-wrap items-center gap-1.5 sm:w-auto">
                      {!isExpired && (
                        <button
                          type="button"
                          onClick={() => {
                            setRestoreDocId(restoring ? null : item.id);
                            setRestoreReason("");
                            setError(null);
                          }}
                          disabled={busy}
                          data-testid={`owner-media-restore-btn-${item.id}`}
                          className="inline-flex min-h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-50 sm:flex-none"
                        >
                          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                          استعادة
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePreviewPurge(item.id)}
                        disabled={busy}
                        data-testid={`owner-media-purge-preview-btn-${item.id}`}
                        className="inline-flex min-h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-800 hover:bg-red-100 disabled:opacity-50 sm:flex-none"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        حذف نهائي آمن
                      </button>
                    </div>
                  </div>

                  {restoring && !isExpired && (
                    <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
                      <label className="grid min-w-0 gap-1 font-bold text-slate-800">
                        سبب استعادة الملف من السلة
                        <input
                          value={restoreReason}
                          onChange={(e) => setRestoreReason(e.target.value)}
                          maxLength={240}
                          placeholder="مثال: الملف مطلوب لمراجعة الحالة..."
                          className="min-h-8 min-w-0 w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-1 font-normal"
                        />
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleRestore(item.id)}
                          disabled={busy}
                          className="min-h-8 rounded-lg bg-emerald-700 px-3 py-1 font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          تنفيذ الاستعادة
                        </button>
                        <button
                          type="button"
                          onClick={() => setRestoreDocId(null)}
                          className="min-h-8 rounded-lg border border-slate-200 bg-white px-3 py-1 font-bold text-slate-600"
                        >
                          إلغاء
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Immutable Permanent Purge History */}
      {(data?.purgedHistory.length ?? 0) > 0 && (
        <section className="min-w-0 space-y-2 border-t border-slate-100 pt-3">
          <h4 className="font-black text-slate-700">
            سجل الحذف النهائي الآمن غير القابل للمحو ({data?.purgedHistory.length ?? 0})
          </h4>
          <div className="max-h-44 space-y-1.5 overflow-y-auto">
            {(data?.purgedHistory ?? []).map((entry) => (
              <div
                key={entry.purgeId}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600 [overflow-wrap:anywhere]"
                data-testid={`owner-media-purged-history-${entry.documentId}`}
              >
                <span className="min-w-0 font-bold text-slate-800">
                  {entry.title} (<bdi>#{entry.documentId}</bdi>) · {entry.patientName} — السبب: {entry.reason}
                </span>
                <span className="shrink-0 font-bold text-emerald-700">
                  حُرّر {formatBytes(entry.bytesFreed)} · بواسطة {entry.purgedBy} · {formatDateTime(entry.purgedAt)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
