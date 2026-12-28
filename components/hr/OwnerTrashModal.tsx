"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { HardDrive, RefreshCw, RotateCcw, Search, ShieldAlert, Trash2, X } from "lucide-react";
import {
  OWNER_RECORD_POLICY_CATALOG,
  OWNER_TRASH_ELIGIBLE_KINDS,
  OWNER_TRASH_MODULES,
  type OwnerRecordEntityKind,
  type OwnerTrashModuleKey,
} from "@/lib/owner-trash-policy";
import type {
  OwnerTrashBinView,
  OwnerTrashImpactPreview,
} from "@/lib/owner-trash-service";
import { OwnerTrashMediaPurgePanel } from "./OwnerTrashMediaPurgePanel";

interface OwnerTrashCandidatesView {
  readonly draftContracts?: ReadonlyArray<{
    readonly id: number;
    readonly contractNumber: string;
    readonly title: string;
    readonly status: string;
    readonly staffName?: string | null;
  }>;
  readonly staffProfiles?: ReadonlyArray<{
    readonly id: number;
    readonly fullName: string;
    readonly jobTitle?: string | null;
    readonly hasLinkedAccount?: boolean;
  }>;
  readonly users?: ReadonlyArray<{ readonly id: number; readonly username: string; readonly displayName: string }>;
  readonly patients?: ReadonlyArray<{
    readonly id: number;
    readonly patientNumber?: string | null;
    readonly fullName: string;
    readonly phone?: string | null;
  }>;
  readonly appointments?: ReadonlyArray<{
    readonly id: number;
    readonly scheduledDate: string;
    readonly scheduledTime: string;
    readonly patientName: string;
    readonly status: string;
  }>;
  readonly visits?: ReadonlyArray<{
    readonly id: number;
    readonly visitDate: string;
    readonly patientName: string;
    readonly status: string;
  }>;
  readonly labOrders?: ReadonlyArray<{
    readonly id: number;
    readonly workType: string;
    readonly labName?: string | null;
    readonly patientName: string;
    readonly status: string;
  }>;
}

type OwnerTrashModalItem = Omit<OwnerTrashBinView["activeItems"][number], "entityKind"> & {
  readonly entityKind: OwnerRecordEntityKind;
  readonly trashedByUsername?: string | null;
  readonly restoreReason?: string | null;
};

type OwnerTrashModalBinView = Omit<OwnerTrashBinView, "activeItems" | "restoredHistory"> & {
  readonly activeItems: readonly OwnerTrashModalItem[];
  readonly restoredHistory: readonly OwnerTrashModalItem[];
  readonly candidates?: OwnerTrashCandidatesView;
};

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

const ALL_ENTITY_KINDS = Object.values(OWNER_RECORD_POLICY_CATALOG);

export function OwnerTrashModal({
  open = true,
  onClose,
  onChanged,
  refreshTrigger = 0,
}: {
  open?: boolean;
  onClose: () => void;
  onChanged?: () => void | Promise<void>;
  refreshTrigger?: number;
}) {
  const [activeTab, setActiveTab] = useState<"records" | "media">("records");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [bin, setBin] = useState<OwnerTrashModalBinView | null>(null);

  const [selectedModule, setSelectedModule] = useState<OwnerTrashModuleKey | "all">("hr");
  const [entityKind, setEntityKind] = useState<OwnerRecordEntityKind>("hr_contract");
  const [selectedEntityId, setSelectedEntityId] = useState("");
  const [preview, setPreview] = useState<OwnerTrashImpactPreview | null>(null);
  const [moveReason, setMoveReason] = useState("");

  const [binModuleFilter, setBinModuleFilter] = useState<OwnerTrashModuleKey | "all">("all");
  const [binEntityFilter, setBinEntityFilter] = useState<OwnerRecordEntityKind | "all">("all");
  const [binSearch, setBinSearch] = useState("");

  const [restoreTargetId, setRestoreTargetId] = useState<string | null>(null);
  const [restoreReason, setRestoreReason] = useState("");

  const loadBin = useCallback(async () => {
    setLoading(true);
    setError(null);
    setPreview(null);
    setRestoreTargetId(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? "تعذّر تحميل سلة محذوفات المالك.");
        return;
      }
      setBin(data as OwnerTrashModalBinView);
    } catch {
      setError("حدث خطأ في الاتصال أثناء تحميل سلة محذوفات المالك.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/owner/trash", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(data.message ?? "تعذّر تحميل سلة محذوفات المالك.");
          return;
        }
        setError(null);
        setPreview(null);
        setRestoreTargetId(null);
        setMessage(null);
        setBin(data as OwnerTrashModalBinView);
      })
      .catch(() => {
        if (!cancelled) {
          setError("حدث خطأ في الاتصال أثناء تحميل سلة محذوفات المالك.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, refreshTrigger]);

  const kindsForSelectedModule = useMemo(() => {
    if (selectedModule === "all") return ALL_ENTITY_KINDS;
    return ALL_ENTITY_KINDS.filter((k) => k.moduleKey === selectedModule);
  }, [selectedModule]);

  const activeEntityKind = kindsForSelectedModule.some((k) => k.entityKind === entityKind)
    ? entityKind
    : (kindsForSelectedModule[0]?.entityKind ?? "hr_contract");

  const liveMutationKindsSet = useMemo(
    () => new Set<string>(bin?.liveMutationKinds ?? OWNER_TRASH_ELIGIBLE_KINDS),
    [bin],
  );

  const candidateOptions = useMemo(() => {
    if (!bin) return [] as Array<{ id: number; label: string }>;
    if (activeEntityKind === "hr_contract") {
      const contracts = bin.candidates?.draftContracts ?? bin.draftContracts ?? [];
      return contracts.map((c) => ({
        id: c.id,
        label: `#${c.id} · ${c.contractNumber} — ${c.title}${"staffName" in c && c.staffName ? ` (${c.staffName})` : ""}`,
      }));
    }
    if (activeEntityKind === "hr_staff") {
      return (bin.candidates?.staffProfiles ?? []).map((st) => ({
        id: st.id,
        label: `#${st.id} · ${st.fullName}${st.jobTitle ? ` — ${st.jobTitle}` : ""}${st.hasLinkedAccount ? " [مرتبط بحساب]" : ""}`,
      }));
    }
    if (activeEntityKind === "user") {
      return (bin.candidates?.users ?? []).map(u => ({id: u.id, label: `#${u.id} · ${u.displayName} (@${u.username})`}));
    }
    if (activeEntityKind === "patient") {
      return (bin.candidates?.patients ?? []).map((p) => ({
        id: p.id,
        label: `#${p.id} · ${p.patientNumber ?? "بدون رقم"} — ${p.fullName}${p.phone ? ` (${p.phone})` : ""}`,
      }));
    }
    if (activeEntityKind === "appointment") {
      return (bin.candidates?.appointments ?? []).map((a) => ({
        id: a.id,
        label: `#${a.id} · ${a.scheduledDate} ${a.scheduledTime} — ${a.patientName} [${a.status}]`,
      }));
    }
    if (activeEntityKind === "visit") {
      return (bin.candidates?.visits ?? []).map((v) => ({
        id: v.id,
        label: `#${v.id} · ${v.visitDate} — ${v.patientName} [${v.status}]`,
      }));
    }
    if (activeEntityKind === "lab_order") {
      return (bin.candidates?.labOrders ?? []).map((l) => ({
        id: l.id,
        label: `#${l.id} · ${l.workType}${l.labName ? ` (${l.labName})` : ""} — ${l.patientName} [${l.status}]`,
      }));
    }
    return [] as Array<{ id: number; label: string }>;
  }, [bin, activeEntityKind]);

  const matchesSearchAndModule = useCallback(
    (item: OwnerTrashModalItem) => {
      if (binModuleFilter !== "all" && item.moduleKey !== binModuleFilter) return false;
      if (binEntityFilter !== "all" && item.entityKind !== binEntityFilter) return false;
      const q = binSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        item.entityLabel.toLowerCase().includes(q) ||
        item.entityLabelAr.toLowerCase().includes(q) ||
        String(item.entityId).includes(q) ||
        `#${item.entityId}`.includes(q) ||
        item.trashId.toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q) ||
        (item.restoreReason ?? "").toLowerCase().includes(q)
      );
    },
    [binModuleFilter, binEntityFilter, binSearch],
  );

  const filteredActiveItems = useMemo(
    () => (bin?.activeItems ?? []).filter(matchesSearchAndModule),
    [bin, matchesSearchAndModule],
  );

  const filteredRestoredHistory = useMemo(
    () => (bin?.restoredHistory ?? []).filter(matchesSearchAndModule),
    [bin, matchesSearchAndModule],
  );

  async function handlePreviewImpact() {
    const numericId = Number(selectedEntityId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      setError("اختر سجلًا أو أدخل معرّفه الرقمي (#ID) أولًا لمعاينة الأثر.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "preview",
          entityKind: activeEntityKind,
          entityId: numericId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? "تعذّرت معاينة أثر النقل إلى السلة.");
        return;
      }
      setPreview(data as OwnerTrashImpactPreview);
    } catch {
      setError("حدث خطأ أثناء معاينة الأثر.");
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveToTrash() {
    if (!preview?.eligible || !preview.liveMutationEnabled || !preview.version) return;
    if (moveReason.trim().length < 3) {
      setError("أدخل سببًا توثيقيًا (3 أحرف فأكثر) قبل النقل إلى سلة المحذوفات.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "trash",
          entityKind: preview.entityKind,
          entityId: preview.entityId,
          version: preview.version,
          reason: moveReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? "تعذّر نقل السجل إلى سلة المحذوفات.");
        if (data.code === "stale_preview") setPreview(null);
        return;
      }
      setMessage(data.summaryAr ?? "نُقل السجل إلى سلة المحذوفات دون حذف نهائي.");
      setPreview(null);
      setMoveReason("");
      setSelectedEntityId("");
      await loadBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ أثناء النقل إلى سلة المحذوفات.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(trashId: string) {
    if (restoreReason.trim().length < 3) {
      setError("أدخل سببًا توثيقيًا للاستعادة (3 أحرف فأكثر).");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/owner/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "restore",
          trashId,
          reason: restoreReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? "تعذّرت استعادة السجل من سلة المحذوفات.");
        return;
      }
      setMessage(data.summaryAr ?? "تمت استعادة السجل بمعرّفه الأصلي بنجاح.");
      setRestoreTargetId(null);
      setRestoreReason("");
      await loadBin();
      await onChanged?.();
    } catch {
      setError("حدث خطأ أثناء الاستعادة من سلة المحذوفات.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  const activeCount = bin?.activeItems.length ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-3 sm:items-center sm:p-4">
      <div
        className="max-h-[90vh] w-full max-w-4xl min-w-0 space-y-4 overflow-y-auto overflow-x-hidden rounded-2xl border border-slate-200 bg-white p-3.5 text-xs shadow-xl sm:p-5"
        dir="rtl"
        data-testid="owner-trash-modal"
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-black text-sm text-navy-950 [overflow-wrap:anywhere]">
              <Trash2 className="h-4 w-4 shrink-0 text-amber-700" />
              <span>سلة محذوفات واستعادة المالك (مهلة 30 يومًا دون مسح تلقائي)</span>
            </div>
            <p className="text-[11px] leading-5 text-slate-600 [overflow-wrap:anywhere]">
              سلة واحدة وسياسة مختلفة حسب السجل: السجلات النظيفة غير المرتبطة (مسودات العقود، ملفات الطاقم، المرضى، المواعيد، الزيارات، وأوامر المختبر) تُنقل وتُستعاد بنفس معرّفها الأصلي، بينما الفواتير وسندات القبض والصرف والبيانات التاريخية محمية وتُدار بالإبطال العكسي أو الأرشفة فقط.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadBin()}
              disabled={loading || busy}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              تحديث
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Section switcher: 30-day Records Trash vs Verified-Owner Safe Media Purge */}
        <div
          role="tablist"
          aria-label="أقسام سلة محذوفات المالك"
          className="flex min-w-0 flex-wrap items-center gap-2 border-b border-slate-100 pb-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "records"}
            onClick={() => setActiveTab("records")}
            data-testid="owner-trash-records-tab"
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 font-bold transition ${
              activeTab === "records"
                ? "border-navy-900 bg-navy-900 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            سلة السجلات (30 يومًا)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "media"}
            onClick={() => setActiveTab("media")}
            data-testid="owner-trash-media-tab"
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 font-bold transition ${
              activeTab === "media"
                ? "border-red-700 bg-red-700 text-white"
                : "border-red-200 bg-red-50/70 text-red-900 hover:bg-red-100"
            }`}
          >
            <HardDrive className="h-3.5 w-3.5 shrink-0" />
            الصور والمستندات والحذف النهائي الآمن
          </button>
        </div>

        {activeTab === "media" ? (
          <OwnerTrashMediaPurgePanel onChanged={onChanged} />
        ) : (
        <>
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

        {/* Step 1: Impact Preview & Move to Trash */}
        <section className="min-w-0 w-full max-w-full space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:p-3.5">
          <h3 className="font-black text-navy-950 [overflow-wrap:anywhere]">
            1) معاينة الأثر قبل النقل إلى السلة أو التحقق من السياسة
          </h3>

          <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="grid min-w-0 gap-1 font-bold text-slate-700">
              الوحدة
              <select
                value={selectedModule}
                onChange={(e) => {
                  const nextMod = e.target.value as OwnerTrashModuleKey | "all";
                  setSelectedModule(nextMod);
                  const nextKinds =
                    nextMod === "all"
                      ? ALL_ENTITY_KINDS
                      : ALL_ENTITY_KINDS.filter((k) => k.moduleKey === nextMod);
                  if (nextKinds[0]) setEntityKind(nextKinds[0].entityKind);
                  setSelectedEntityId("");
                  setPreview(null);
                  setError(null);
                }}
                className="min-h-10 min-w-0 w-full max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-normal"
              >
                <option value="all">جميع الوحدات</option>
                {OWNER_TRASH_MODULES.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.labelAr}
                  </option>
                ))}
              </select>
            </label>

            <label className="grid min-w-0 gap-1 font-bold text-slate-700">
              نوع السجل
              <select
                value={activeEntityKind}
                onChange={(e) => {
                  setEntityKind(e.target.value as OwnerRecordEntityKind);
                  setSelectedEntityId("");
                  setPreview(null);
                  setError(null);
                }}
                className="min-h-10 min-w-0 w-full max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-normal"
              >
                {kindsForSelectedModule.map((k) => (
                  <option key={k.entityKind} value={k.entityKind}>
                    {k.entityLabelAr}{" "}
                    {k.supportsSoftTrashWhenClean || liveMutationKindsSet.has(k.entityKind)
                      ? "(قابل للسلة)"
                      : "(محمي/أرشفة)"}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid min-w-0 gap-1 font-bold text-slate-700 sm:col-span-2">
              <label htmlFor={candidateOptions.length > 0 ? "owner-trash-entity-select" : "owner-trash-entity-id-input"}>
                اختر السجل بالمعرّف لمعاينة أثره
              </label>
              {/* Guaranteed wrap & containment at 360px/390px Arabic RTL */}
              <div className="flex min-w-0 w-full max-w-full flex-col flex-wrap gap-2 sm:flex-row sm:items-center">
                {candidateOptions.length > 0 ? (
                  <select
                    id="owner-trash-entity-select"
                    value={selectedEntityId}
                    onChange={(e) => {
                      setSelectedEntityId(e.target.value);
                      setPreview(null);
                      setError(null);
                    }}
                    className="min-h-10 min-w-0 w-full max-w-full flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-normal"
                  >
                    <option value="">اختر من السجلات المتاحة...</option>
                    {candidateOptions.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="owner-trash-entity-id-input"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={selectedEntityId}
                    onChange={(e) => {
                      setSelectedEntityId(e.target.value);
                      setPreview(null);
                      setError(null);
                    }}
                    placeholder="أدخل المعرّف الرقمي (#ID)..."
                    className="min-h-10 min-w-0 w-full max-w-full flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-normal"
                  />
                )}
                <button
                  type="button"
                  onClick={() => void handlePreviewImpact()}
                  disabled={busy || !selectedEntityId}
                  data-testid="owner-trash-preview-button"
                  className="min-h-10 min-w-0 w-full max-w-full shrink-0 rounded-lg bg-navy-900 px-3.5 py-2 font-bold text-white hover:bg-navy-800 disabled:opacity-50 sm:w-auto"
                >
                  معاينة الأثر
                </button>
              </div>
              {candidateOptions.length > 0 && (
                <div className="space-y-1.5 pt-0.5">
                  <div className="flex min-w-0 w-full max-w-full flex-wrap gap-1.5" data-testid="owner-trash-candidate-chips">
                    {candidateOptions.slice(0, 6).map((c) => {
                      const active = selectedEntityId === String(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedEntityId(String(c.id));
                            setPreview(null);
                            setError(null);
                          }}
                          className={`max-w-full truncate rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                            active
                              ? "border-amber-500 bg-amber-100 text-amber-950"
                              : "border-slate-200 bg-white text-slate-700 hover:border-amber-300 hover:bg-amber-50"
                          }`}
                        >
                          {c.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex min-w-0 w-full max-w-full flex-wrap items-center gap-2 text-[11px] font-normal text-slate-600">
                    <span className="[overflow-wrap:anywhere]">أو أدخل معرّفًا مباشرًا (#ID):</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      value={selectedEntityId}
                      onChange={(e) => {
                        setSelectedEntityId(e.target.value);
                        setPreview(null);
                      }}
                      placeholder="مثال: 42"
                      className="min-h-8 min-w-0 w-full max-w-[8rem] rounded-lg border border-slate-300 bg-white px-2 py-1"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {preview && (
            <div
              className={`min-w-0 w-full max-w-full space-y-2.5 rounded-xl border p-3 ${
                preview.eligible
                  ? "border-amber-200 bg-amber-50/70"
                  : "border-red-200 bg-red-50/70"
              }`}
              data-testid="owner-trash-impact-preview"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 font-black text-navy-950 [overflow-wrap:anywhere]">
                  {preview.moduleLabelAr} · {preview.entityLabelAr}: {preview.entityLabel} (<bdi>#{preview.entityId}</bdi>)
                </div>
                <span
                  className={`max-w-full shrink-0 rounded-full px-2.5 py-0.5 font-bold [overflow-wrap:anywhere] ${
                    preview.eligible
                      ? "bg-amber-100 text-amber-900"
                      : "bg-red-100 text-red-800"
                  }`}
                >
                  {preview.actionLabelAr}
                </span>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="min-w-0 rounded-lg border border-white/80 bg-white/80 p-2 text-[11px] text-slate-700 [overflow-wrap:anywhere]">
                  <div className="font-bold text-slate-900">ما سيختفي:</div>
                  <p className="mt-0.5 leading-5">{preview.willDisappearSummaryAr}</p>
                </div>
                <div className="min-w-0 rounded-lg border border-white/80 bg-white/80 p-2 text-[11px] text-slate-700 [overflow-wrap:anywhere]">
                  <div className="font-bold text-slate-900">ما سيبقى محفوظًا:</div>
                  <p className="mt-0.5 leading-5">{preview.willRemainSummaryAr}</p>
                </div>
              </div>

              {!preview.eligible ? (
                <ul className="list-disc space-y-1 pr-5 text-[11px] font-bold text-red-800 [overflow-wrap:anywhere]">
                  {preview.blockers.map((b) => (
                    <li key={b.code}>{b.message}</li>
                  ))}
                </ul>
              ) : (
                <div className="space-y-2 border-t border-amber-200 pt-2">
                  <label className="grid min-w-0 gap-1 font-bold text-slate-800">
                    سبب النقل إلى سلة المحذوفات (يُحفظ في سجل التدقيق)
                    <input
                      value={moveReason}
                      onChange={(e) => setMoveReason(e.target.value)}
                      maxLength={240}
                      placeholder="مثال: مسودة تجريبية مكررة..."
                      className="min-h-9 min-w-0 w-full max-w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-normal"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleMoveToTrash()}
                    disabled={busy}
                    data-testid="owner-trash-confirm-move"
                    className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-2 font-bold text-white hover:bg-amber-800 disabled:opacity-50 sm:w-auto"
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    تأكيد النقل إلى سلة المالك (30 يومًا)
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Step 2: Active Items */}
        <section className="min-w-0 w-full max-w-full space-y-2.5">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h3 className="font-black text-navy-950 [overflow-wrap:anywhere]">
              2) السجلات في السلة حاليًا ({filteredActiveItems.length} من {activeCount})
            </h3>
            <div className="flex min-w-0 w-full max-w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <div className="relative min-w-0 w-full sm:w-52">
                <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={binSearch}
                  onChange={(e) => setBinSearch(e.target.value)}
                  placeholder="بحث بالاسم، #ID أو السبب..."
                  className="min-h-8 min-w-0 w-full max-w-full rounded-lg border border-slate-200 bg-white pr-8 pl-2.5 text-[11px]"
                />
              </div>
              <select
                value={binModuleFilter}
                onChange={(e) => setBinModuleFilter(e.target.value as OwnerTrashModuleKey | "all")}
                className="min-h-8 min-w-0 w-full max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] sm:w-auto"
              >
                <option value="all">كل الوحدات</option>
                {OWNER_TRASH_MODULES.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.labelAr}
                  </option>
                ))}
              </select>
              <select
                value={binEntityFilter}
                onChange={(e) => setBinEntityFilter(e.target.value as OwnerRecordEntityKind | "all")}
                aria-label="تصفية حسب نوع السجل"
                data-testid="owner-trash-entity-filter"
                className="min-h-8 min-w-0 w-full max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] sm:w-auto"
              >
                <option value="all">كل الأنواع (6)</option>
                {OWNER_TRASH_ELIGIBLE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {OWNER_RECORD_POLICY_CATALOG[kind].entityLabelAr}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredActiveItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 px-4 py-6 text-center text-slate-500">
              لا توجد سجلات مطابقة في سلة المحذوفات حاليًا.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredActiveItems.map((item) => {
                const isExpired = item.windowStatus === "expired";
                const confirming = restoreTargetId === item.trashId;
                return (
                  <div
                    key={item.trashId}
                    className="min-w-0 w-full max-w-full space-y-2 rounded-xl border border-slate-200 p-3"
                    data-testid={`owner-trash-item-${item.entityKind}-${item.entityId}`}
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-black text-navy-950 [overflow-wrap:anywhere]">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {item.moduleLabelAr}
                          </span>
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                            {item.entityLabelAr}
                          </span>
                          <span className="[overflow-wrap:anywhere]">{item.entityLabel}</span>
                          <span className="text-[11px] font-bold text-slate-500">
                            (<bdi>#{item.entityId}</bdi>)
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 [overflow-wrap:anywhere]">
                          سبب النقل: <span className="font-bold text-slate-800">{item.reason}</span> · بتاريخ {formatDateTime(item.trashedAt)}
                        </div>
                        <div className="text-[11px] [overflow-wrap:anywhere]">
                          {isExpired ? (
                            <span className="inline-flex items-center gap-1 font-bold text-amber-800">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                              انتهت مهلة 30 يومًا — محفوظ بلا مسح تلقائي
                            </span>
                          ) : (
                            <span className="font-bold text-emerald-700">
                              متبقي {item.daysRemaining} يومًا للاستعادة (ينتهي في {formatDateTime(item.expiresAt)})
                            </span>
                          )}
                        </div>
                      </div>
                      {!isExpired && (
                        <button
                          type="button"
                          onClick={() => {
                            setRestoreTargetId(confirming ? null : item.trashId);
                            setRestoreReason("");
                            setError(null);
                          }}
                          disabled={busy}
                          className="inline-flex min-h-8 w-full shrink-0 items-center justify-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-bold text-white hover:bg-emerald-800 disabled:opacity-50 sm:w-auto"
                        >
                          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                          استعادة بنفس المعرّف
                        </button>
                      )}
                    </div>

                    {confirming && !isExpired && (
                      <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
                        <label className="grid min-w-0 gap-1 font-bold text-slate-800">
                          سبب الاستعادة من السلة
                          <input
                            value={restoreReason}
                            onChange={(e) => setRestoreReason(e.target.value)}
                            maxLength={240}
                            placeholder="مثال: الخطأ في التحديد..."
                            className="min-h-8 min-w-0 w-full max-w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-1 font-normal"
                          />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleRestore(item.trashId)}
                            disabled={busy}
                            className="min-h-8 rounded-lg bg-emerald-700 px-3 py-1 font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            تنفيذ الاستعادة
                          </button>
                          <button
                            type="button"
                            onClick={() => setRestoreTargetId(null)}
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

        {/* Step 3: Restored History */}
        {filteredRestoredHistory.length > 0 && (
          <section className="min-w-0 space-y-2 border-t border-slate-100 pt-3">
            <h3 className="font-black text-slate-700">
              سجل العناصر المستعادة ({filteredRestoredHistory.length})
            </h3>
            <div className="max-h-40 space-y-1.5 overflow-y-auto">
              {filteredRestoredHistory.map((item) => (
                <div
                  key={item.trashId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600 [overflow-wrap:anywhere]"
                >
                  <span className="min-w-0 font-bold text-slate-800">
                    [{item.moduleLabelAr}] {item.entityLabel} (<bdi>#{item.entityId}</bdi>)
                  </span>
                  <span className="min-w-0">استعيد في {formatDateTime(item.restoredAt)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
        </>
        )}
      </div>
    </div>
  );
}
