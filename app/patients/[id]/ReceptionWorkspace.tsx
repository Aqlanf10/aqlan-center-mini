"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import type {
  ReceptionSummaryAccount,
  ReceptionSummaryAppointment,
  ReceptionSummaryCurrencyBalance,
  ReceptionSummaryLab,
  ReceptionSummaryOpenVisit,
  ReceptionSummaryPatient,
  ReceptionSummaryPayload,
} from "@/app/api/patients/[id]/reception-read";
import type { readReceptionPatientAccount } from "@/lib/reception-patient-account";
import { PlannedVisitBooking } from "@/components/patient/PlannedVisitBooking";
import type { WorkflowSummary } from "@/components/patient/SummaryTab";
import { PatientLedger } from "@/components/PatientLedger";
import { PatientLabOrders } from "@/components/PatientLabOrders";
import { InvoiceCancellation } from "@/components/InvoiceCancellation";
import { ApprovedAgreementPanel } from "@/components/ApprovedAgreementPanel";
import { CollectPaymentModal } from "@/components/CollectPaymentModal";
import { QuickAppointmentModal } from "@/components/QuickAppointmentModal";
import { PatientAppointmentsPanel } from "@/components/patient/PatientAppointmentsPanel";
import { TodayVisitTab } from "@/components/patient/TodayVisitTab";
import { ReceptionNameEditor } from "@/components/patient/ReceptionNameEditor";
import { PatientFlagChips } from "@/components/PatientContactPanel";
import { useSession, type SessionInfo } from "@/components/SessionProvider";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import type { CheckoutVisitRequest } from "@/lib/checkout-visit-request";
import { CLINIC_BASE_CURRENCY, CURRENCY_LABEL, formatMoney, type Currency } from "@/lib/money";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { toWhatsAppNumber } from "@/lib/reminders";
import { ageFromBirthYear, ageText, GENDER_LABEL, type Gender } from "@/lib/patient";
import { isPreferredChannel, PREFERRED_CHANNEL_LABEL } from "@/lib/patient-identity";
import { getAppointmentTypeBadge, getAppointmentTypeLabel } from "@/lib/schedule";
import { LAB_STATUS_LABEL, type LabOrderStatus } from "@/lib/lab";
import { isModuleVisibleInNav, type NavAccessContext } from "@/lib/module-visibility";

type ReceptionTab = "summary" | "today" | "account" | "appointments" | "lab" | "documents";
type Money = Awaited<ReturnType<typeof readReceptionPatientAccount>> & { openVisitId: number | null };

interface ReceptionPerms {
  canViewPatients: boolean;
  canEditPatient: boolean;
  canEditPatientName: boolean;
  canViewAppointments: boolean;
  canCreateAppointments: boolean;
  canEditAppointments: boolean;
  canViewVisits: boolean;
  canCreateVisits: boolean;
  canViewPlans: boolean;
  canViewLabOrders: boolean;
  canUploadXrays: boolean;
  canViewPatientPayments: boolean;
  canViewInvoices: boolean;
  canCollectPayments: boolean;
  canPrintOwnReceipts: boolean;
  canCancelMistakenInvoices: boolean;
  canOperateShift: boolean;
  hasLiveEffective: boolean;
}

function TabLoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-card" aria-busy="true">
      <div className="h-5 w-44 animate-pulse rounded-lg bg-navy-50" />
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="h-20 animate-pulse rounded-xl bg-slate-100" />
        ))}
      </div>
    </div>
  );
}

const btnSecondary =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-900 shadow-2xs transition-colors hover:bg-navy-50 disabled:opacity-50";
const btnPrimary =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-accent-500 px-4 py-2 text-xs font-black text-navy-950 shadow-xs transition-colors hover:bg-accent-600 hover:text-white disabled:opacity-50";
const btnNavy =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-navy-800 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-navy-900 disabled:opacity-50";
const btnSuccess =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-success-700 px-4 py-2 text-xs font-black text-white shadow-xs transition-colors hover:bg-success-900 disabled:opacity-50";
const panel = "space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-card";

function parseReceptionTab(
  initialTab: string | undefined,
  accountTab: boolean,
  todayTab: boolean,
  checkout: CheckoutVisitRequest,
): ReceptionTab {
  if (checkout !== null) return "today";
  if (initialTab === "plans") return "account";
  if (
    initialTab === "summary" ||
    initialTab === "today" ||
    initialTab === "account" ||
    initialTab === "appointments" ||
    initialTab === "lab" ||
    initialTab === "documents"
  ) {
    return initialTab;
  }
  if (accountTab) return "account";
  if (todayTab) return "today";
  return "summary";
}

function readPerm(
  session: SessionInfo | null,
  serverPerms: ReceptionSummaryPayload["permissions"] | undefined,
  key: keyof ReceptionSummaryPayload["permissions"],
  fallback: boolean,
): boolean {
  const sessionEff = session?.effectivePermissions;
  const hasSessionEff = sessionEff && typeof sessionEff[key] === "boolean";
  const hasServer = serverPerms && typeof serverPerms[key] === "boolean";
  if (hasSessionEff && hasServer) {
    return sessionEff[key] === true && serverPerms[key] === true;
  }
  if (hasSessionEff) return sessionEff[key] === true;
  if (hasServer) return serverPerms[key] === true;
  const legacy = session?.permissions as Record<string, unknown> | null | undefined;
  if (legacy && typeof legacy[key] === "boolean") return legacy[key] === true;
  return fallback;
}

function resolveReceptionPerms(
  session: SessionInfo | null,
  serverPerms: ReceptionSummaryPayload["permissions"] | undefined,
  namePermission: boolean,
  editPatientPermission: boolean,
): ReceptionPerms {
  const hasLiveEffective = Boolean(session?.effectivePermissions || serverPerms);
  return {
    canViewPatients: readPerm(session, serverPerms, "canViewPatients", true),
    canEditPatient: readPerm(session, serverPerms, "canEditPatient", editPatientPermission),
    canEditPatientName: readPerm(session, serverPerms, "canEditPatientName", namePermission),
    canViewAppointments: readPerm(session, serverPerms, "canViewAppointments", true),
    canCreateAppointments: readPerm(session, serverPerms, "canCreateAppointments", true),
    canEditAppointments: readPerm(session, serverPerms, "canEditAppointments", true),
    canViewVisits: readPerm(session, serverPerms, "canViewVisits", true),
    canCreateVisits: readPerm(session, serverPerms, "canCreateVisits", true),
    canViewPlans: readPerm(session, serverPerms, "canViewPlans", true),
    canViewLabOrders: readPerm(session, serverPerms, "canViewLabOrders", true),
    canUploadXrays: readPerm(session, serverPerms, "canUploadXrays", true),
    canViewPatientPayments: readPerm(session, serverPerms, "canViewPatientPayments", true),
    canViewInvoices: readPerm(session, serverPerms, "canViewInvoices", true),
    canCollectPayments: readPerm(session, serverPerms, "canCollectPayments", false),
    canPrintOwnReceipts: readPerm(session, serverPerms, "canPrintOwnReceipts", false),
    canCancelMistakenInvoices: readPerm(session, serverPerms, "canCancelMistakenInvoices", false),
    canOperateShift: readPerm(session, serverPerms, "canOperateShift", true),
    hasLiveEffective,
  };
}

function useReceptionRead<T extends { id: number }>(
  id: number,
  projection: string,
  version: number,
  keepMounted = false,
  enabled = true,
  onForbidden?: () => void,
  cacheKey = "",
) {
  const token = `${version}:${cacheKey}`;
  const [result, setResult] = useState<{ token: string; version: number; data?: T; error?: string; forbidden?: boolean }>();
  const onForbiddenRef = useRef(onForbidden);
  useEffect(() => {
    onForbiddenRef.current = onForbidden;
  }, [onForbidden]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/patients/${id}?projection=${projection}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 403) {
          onForbiddenRef.current?.();
          const body = await response.json().catch(() => null);
          if (!controller.signal.aborted) {
            setResult({
              token,
              version,
              forbidden: true,
              error: typeof body?.message === "string" ? body.message : "غير مصرّح لك بعرض هذا القسم.",
            });
          }
          return;
        }
        if (!response.ok) throw new Error();
        const data: T = await response.json();
        if (data?.id !== id) throw new Error();
        if (!controller.signal.aborted) setResult({ token, version, data });
      } catch {
        if (!controller.signal.aborted) setResult({ token, version, error: "تعذّر الاتصال — إعادة المحاولة" });
      }
    }
    void load();
    return () => controller.abort();
  }, [id, projection, token, version, enabled]);
  if (!enabled) return undefined;
  return result?.token === token || (keepMounted && result?.data?.id === id) ? result : undefined;
}

const APPT_STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  booked: { label: "محجوز", cls: "border-info-300 bg-info-50 text-info-900" },
  arrived: { label: "وصل العيادة", cls: "border-success-300 bg-success-50 text-success-900" },
  done: { label: "مكتمل", cls: "border-slate-200 bg-slate-100 text-slate-700" },
  cancelled: { label: "ملغى", cls: "border-danger-300 bg-danger-50 text-danger-900" },
  no_show: { label: "لم يحضر", cls: "border-warning-300 bg-warning-50 text-warning-900" },
};

const VISIT_STATUS_LABEL: Record<string, string> = {
  waiting: "في صالة الانتظار",
  called: "تم النداء للدخول",
  in_chair: "عند الطبيب على الكرسي",
  done: "انتهت الزيارة",
};

const DOC_KIND_LABEL: Record<string, string> = {
  xray: "أشعة خارجية",
  report: "تقرير خارجي",
  other: "مستند آخر",
};

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("ar-YE-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/* ─────────────────────────── محرر بيانات التواصل الإدارية ─────────────────────────── */

function ReceptionContactEditor({
  patient,
  onSaved,
  onForbidden,
}: {
  patient: Pick<ReceptionSummaryPatient, "id" | "phone">;
  onSaved: () => void;
  onForbidden?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState(patient.phone ?? "");
  const [address, setAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    setPhone(patient.phone ?? "");
  }, [patient.id, patient.phone]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const nextPhone = phone.trim();
    const nextAddress = address.trim();
    const payload: Record<string, string> = {};
    if (nextPhone !== (patient.phone ?? "").trim()) payload.phone = nextPhone;
    if (nextAddress) payload.address = nextAddress;
    if (!Object.keys(payload).length) {
      setNotice("لم يتم تغيير أي حقل.");
      setIsError(false);
      return;
    }
    setBusy(true);
    setNotice("");
    setIsError(false);
    try {
      const response = await fetch(`/api/patients/${patient.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 403) onForbidden?.();
        setIsError(true);
        setNotice(typeof data?.message === "string" ? data.message : "تعذّر حفظ بيانات التواصل.");
        return;
      }
      setAddress("");
      setIsError(false);
      setNotice("حُفظت بيانات التواصل الإدارية.");
      onSaved();
    } catch {
      setIsError(true);
      setNotice("تعذّر الاتصال — أعد المحاولة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="تعديل بيانات التواصل الإدارية"
      data-testid="reception-edit-contact-form"
      className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
      onSubmit={save}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-black text-navy-900">تعديل بيانات التواصل الإدارية</h3>
        <span className="text-[11px] font-semibold text-slate-500">الهاتف والعنوان فقط — السجل الطبي محجوب دائمًا</span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>رقم الهاتف</span>
          <input
            type="text"
            dir="ltr"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={busy}
            maxLength={32}
            className="block min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-navy-900"
          />
        </label>
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>العنوان (اختياري)</span>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            disabled={busy}
            maxLength={200}
            placeholder="اتركه فارغًا للإبقاء على العنوان الحالي"
            className="block min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-navy-900"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" data-testid="reception-edit-contact-btn" className={btnNavy} disabled={busy}>
          {busy ? "جارٍ الحفظ…" : "حفظ بيانات التواصل"}
        </button>
        {notice && (
          <p
            role="status"
            className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
              isError ? "bg-danger-50 text-danger-900" : "bg-success-50 text-success-900"
            }`}
          >
            {notice}
          </p>
        )}
      </div>
    </form>
  );
}

/* ─────────────────────────── مساحة رفع المستندات الخارجية ─────────────────────────── */

interface UploadedSessionReceipt {
  id: string;
  fileName: string;
  kind: string;
  title: string;
  uploadedAt: string;
}

function ExternalUploadWorkspace({ id, onForbidden }: { id: number; onForbidden?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [kind, setKind] = useState<"xray" | "report" | "other">("xray");
  const [title, setTitle] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [receipts, setReceipts] = useState<UploadedSessionReceipt[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const performUpload = useCallback(
    async (fileToUpload: File) => {
      if (busy) return;
      setBusy(true);
      setNotice("");
      setIsError(false);
      setNetworkError(false);
      const fd = new FormData();
      fd.set("kind", kind);
      fd.set("file", fileToUpload);
      const cleanTitle = title.trim();
      if (cleanTitle) fd.set("title", cleanTitle);
      try {
        const response = await fetch(`/api/patients/${id}/documents`, { method: "POST", body: fd });
        if (!response.ok) {
          if (response.status === 403) onForbidden?.();
          const body = await response.json().catch(() => null);
          setIsError(true);
          setNotice(typeof body?.message === "string" ? body.message : "تعذّر رفع المستند.");
          return;
        }
        setReceipts((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fileName: fileToUpload.name,
            kind,
            title: cleanTitle,
            uploadedAt: new Date().toLocaleTimeString("ar-YE-u-nu-latn", { hour: "2-digit", minute: "2-digit" }),
          },
          ...prev,
        ]);
        setSelectedFile(null);
        setTitle("");
        if (fileInputRef.current) fileInputRef.current.value = "";
        setIsError(false);
        setNotice("رُفع المستند إلى ملف المريض.");
      } catch {
        setIsError(true);
        setNetworkError(true);
        setNotice("تعذّر الاتصال بالخادم أثناء الرفع. يمكنك إعادة المحاولة.");
      } finally {
        setBusy(false);
      }
    },
    [busy, id, kind, onForbidden, title],
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile) {
      setIsError(true);
      setNotice("اختر ملفًا أو اسحبه إلى المنطقة المخصصة أولًا.");
      return;
    }
    void performUpload(selectedFile);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setNotice("");
      setIsError(false);
      setNetworkError(false);
    }
  }

  return (
    <div id="reception-external-upload" className="space-y-4">
      <div className="rounded-2xl border border-info-300 bg-info-50 p-3.5 text-xs text-info-900">
        <p className="font-black">🔒 سياسة الخصوصية والصلاحيات للمستندات والأشعة</p>
        <p className="mt-1 leading-relaxed text-info-900/90">
          يمكن لموظف الاستقبال رفع الأشعة والتقارير الخارجية لحفظها في ملف المريض ليطّلع عليها الطبيب المعالج.
          معاينة أو تنزيل الصور والأشعة السريرية تتطلب صلاحية عرض سريرية مستقلة غير ممنوحة لشاشة الاستقبال.
        </p>
      </div>

      <form className={panel} onSubmit={handleSubmit}>
        <div className="border-b border-slate-100 pb-2.5">
          <h2 className="text-sm font-black text-navy-900">🗂️ رفع مستند أو أشعة خارجية</h2>
          <p className="text-xs text-slate-500">
            الصيغ المدعومة: JPG، PNG، WebP، HEIC، TIFF، PDF — متوافق مع الكاميرا في الجوال.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs font-bold text-slate-700">
            <span>تصنيف الملف</span>
            <select
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as "xray" | "report" | "other")}
              disabled={busy}
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            >
              <option value="xray">أشعة خارجية</option>
              <option value="report">تقرير طبي خارجي</option>
              <option value="other">مستند إداري / آخر</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs font-bold text-slate-700">
            <span>وصف مختصر (اختياري)</span>
            <input
              type="text"
              name="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              disabled={busy}
              placeholder="مثال: بانوراما خارجية قبل التقويم"
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
            />
          </label>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${
            dragging
              ? "border-accent-500 bg-accent-50"
              : selectedFile
                ? "border-success-300 bg-success-50/50"
                : "border-slate-300 bg-canvas/60 hover:border-navy-400"
          }`}
        >
          <p className="text-xs font-black text-navy-900">
            {selectedFile ? `الملف المختار: ${selectedFile.name}` : "اسحب الملف وأفلته هنا، أو اختر ملفًا من الجهاز"}
          </p>
          <p className="text-[11px] text-slate-500">
            {selectedFile
              ? `${Math.max(1, Math.round(selectedFile.size / 1024))} كيلوبايت`
              : "يدعم صور الأشعة، الكاميرا على الهاتف، وملفات PDF"}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            name="file"
            accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.pdf,image/*,application/pdf"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              setSelectedFile(file);
              setNotice("");
              setIsError(false);
              setNetworkError(false);
            }}
            className="mt-1 block max-w-full text-xs text-slate-700 file:me-2 file:rounded-lg file:border-0 file:bg-navy-800 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-white hover:file:bg-navy-900"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={btnNavy} disabled={busy || !selectedFile}>
            {busy ? "جارٍ الرفع…" : "رفع المستند"}
          </button>
          {networkError && selectedFile && !busy && (
            <button type="button" className={btnSecondary} onClick={() => void performUpload(selectedFile)}>
              تعذّر الاتصال — إعادة المحاولة
            </button>
          )}
          {notice && (
            <p
              role="status"
              className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                isError ? "bg-danger-50 text-danger-900" : "bg-success-50 text-success-900"
              }`}
            >
              {notice}
            </p>
          )}
        </div>
      </form>

      {receipts.length > 0 && (
        <section className={panel} aria-label="إيصالات الرفع في هذه الجلسة">
          <h3 className="text-xs font-black text-navy-900">✓ الملفات المرفوعة خلال هذه الجلسة ({receipts.length})</h3>
          <ul className="divide-y divide-slate-100 text-xs">
            {receipts.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate font-bold text-navy-900">{item.fileName}</p>
                  {item.title && <p className="text-[11px] text-slate-500">{item.title}</p>}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="rounded-md border border-navy-200 bg-navy-50 px-2 py-0.5 font-bold text-navy-800">
                    {DOC_KIND_LABEL[item.kind] ?? item.kind}
                  </span>
                  <span className="text-slate-500">{item.uploadedAt}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/* ─────────────────────────── تبويب الحساب والتحصيل (كسلان) ─────────────────────────── */

function ReceptionAccountTab({
  patient,
  ledgerVersion,
  perms,
  showFinanceModule,
  onRegisterGuard,
  onMoneyChanged,
  onForbidden,
  onCollectPendingChange,
  onCollectionAccessClosed,
  onPaymentConfirmedDuringRevoke,
}: {
  patient: Pick<ReceptionSummaryPatient, "id" | "fullName">;
  ledgerVersion: number;
  perms: ReceptionPerms;
  showFinanceModule: boolean;
  onRegisterGuard: (guard: () => boolean) => () => void;
  onMoneyChanged: () => void;
  onForbidden?: () => void;
  onCollectPendingChange?: (pending: boolean) => void;
  onCollectionAccessClosed?: (message: string) => void;
  onPaymentConfirmedDuringRevoke?: (paymentId: number) => void;
}) {
  const [version, setVersion] = useState(0);
  // The detailed ledger owns its own reads after ledger-local writes. Only a
  // mutation from this tab (or a parent refresh) invalidates those reads.
  const [externalLedgerVersion, setExternalLedgerVersion] = useState(0);
  const ledgerReadVersion = ledgerVersion + externalLedgerVersion;
  const [choice, setChoice] = useState("");
  const [receipt, setReceipt] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [collectPending, setCollectPending] = useState(false);

  const reportCollectPending = useCallback(
    (pending: boolean) => {
      setCollectPending(pending);
      onCollectPendingChange?.(pending);
    },
    [onCollectPendingChange],
  );

  useEffect(() => () => {
    onCollectPendingChange?.(false);
  }, [onCollectPendingChange]);

  const permSignature = JSON.stringify([
    perms.canViewPatientPayments,
    perms.canViewInvoices,
    perms.canCollectPayments,
    perms.canPrintOwnReceipts,
    perms.canCancelMistakenInvoices,
    showFinanceModule,
  ]);

  const response = useReceptionRead<Money>(
    patient.id,
    "reception-money",
    version + ledgerVersion,
    true,
    perms.canViewPatientPayments && showFinanceModule,
    onForbidden,
    permSignature,
  );
  const money = response?.data;

  const liveCanCollect = Boolean(
    money &&
      showFinanceModule &&
      (perms.hasLiveEffective ? perms.canCollectPayments && money.canCollect : money.canCollect),
  );
  const liveCanPrintOwn = Boolean(
    money &&
      showFinanceModule &&
      (perms.hasLiveEffective ? perms.canPrintOwnReceipts && money.canPrintOwnReceipts : money.canPrintOwnReceipts),
  );
  const liveCanCancelMistaken = Boolean(
    money &&
      showFinanceModule &&
      (perms.hasLiveEffective
        ? perms.canCancelMistakenInvoices && money.canCancelMistakenInvoices
        : money.canCancelMistakenInvoices),
  );

  const [accessClosures, setAccessClosures] = useState(0);
  const notifiedClosure = useRef(0);
  if (open && !liveCanCollect && !collectPending) {
    setOpen(false);
    setAccessClosures(accessClosures + 1);
  }
  useEffect(() => {
    if (accessClosures !== notifiedClosure.current) {
      notifiedClosure.current = accessClosures;
      onCollectionAccessClosed?.("تم إغلاق نافذة التحصيل بأمان لأن صلاحية التحصيل أو ظهور وحدة المالية تغيّرت.");
    }
  }, [accessClosures, onCollectionAccessClosed]);

  const refreshSummary = useCallback(() => {
    setOpen(false);
    setChoice("");
    setVersion((value) => value + 1);
    onMoneyChanged();
  }, [onMoneyChanged]);

  const refresh = useCallback(() => {
    refreshSummary();
    setExternalLedgerVersion((value) => value + 1);
  }, [refreshSummary]);

  const canSeeLedger =
    perms.canViewPatientPayments || perms.canViewInvoices || perms.canCollectPayments || perms.canViewPlans;

  return (
    <div className="space-y-4">
      {!perms.canViewPatientPayments ? (
        <section className={panel} aria-label="الرصيد الفردي">
          <h2 className="text-base font-black text-navy-900">حساب المريض</h2>
          <p className="text-xs font-semibold text-slate-600">
            صلاحية الاطلاع على رصيد ودفعات المريض غير مفعّلة لهذا الحساب.
          </p>
        </section>
      ) : !money ? (
        response?.error ? (
          <section className={panel} aria-label="الرصيد الفردي">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger-300 bg-danger-50 p-3">
              <p role="alert" className="text-xs font-bold text-danger-900">
                {response.forbidden ? response.error : "تعذّر تحميل بيانات الحساب."}
              </p>
              {!response.forbidden && (
                <button type="button" className={btnSecondary} onClick={refresh}>
                  تعذّر الاتصال — إعادة المحاولة
                </button>
              )}
            </div>
          </section>
        ) : (
          <TabLoadingSkeleton rows={3} />
        )
      ) : (
        <section className={panel} aria-label="الرصيد الفردي">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <div>
              <h2 className="text-base font-black text-navy-900">حساب المريض</h2>
              <p className="text-xs text-slate-500">
                الحساب والتحصيل — الأرصدة الفردية بعملاتها الأصلية YER / SAR / USD، الفواتير، الدفعات، والأقساط المستحقة.
              </p>
            </div>
            <a
              href={`/print/statement/${patient.id}`}
              target="_blank"
              rel="noopener"
              className={btnSecondary}
            >
              🖨️ طباعة كشف حساب
            </a>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {money.balances.map((row) => {
              const hasDue = row.dueMinor > 0;
              const isCredit = row.dueMinor < 0;
              return (
                <div
                  key={row.currency}
                  className={`rounded-xl border p-3.5 ${
                    hasDue
                      ? "border-warning-300 bg-warning-50/70"
                      : isCredit
                        ? "border-success-300 bg-success-50/70"
                        : "border-slate-200 bg-slate-50/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-xs font-black text-navy-900">{CURRENCY_LABEL[row.currency]}</strong>
                    <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600">
                      {row.currency}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-600">
                    {isCredit ? "رصيد دائن" : "المتبقي على الحساب"}:{" "}
                    <strong
                      className={`text-sm font-black ${
                        hasDue ? "text-warning-900" : isCredit ? "text-success-900" : "text-navy-900"
                      }`}
                    >
                      {formatMoney(Math.abs(row.dueMinor), row.currency)}
                    </strong>
                  </p>
                  <div className="mt-1.5 space-y-0.5 border-t border-slate-200/70 pt-1.5 text-[11px] text-slate-600">
                    <p>صافي المدفوع: {formatMoney(row.paidMinor, row.currency)}</p>
                    <p>
                      مستحق اليوم:{" "}
                      <strong className="text-navy-900">
                        {row.scheduledDueMinor === null ? "يحتاج مراجعة" : formatMoney(row.scheduledDueMinor, row.currency)}
                      </strong>
                    </p>
                    {row.otherMinor > 0 && <p>خارج جدول السداد: {formatMoney(row.otherMinor, row.currency)}</p>}
                  </div>
                </div>
              );
            })}
          </div>

          {perms.canViewPlans && money.agreements.length > 0 && (
            <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <h3 className="text-xs font-black text-navy-900">الاتفاقات والأقساط</h3>
              {money.agreements.map((a) => (
                <div key={a.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
                  <p className="font-semibold text-navy-900">
                    اتفاق #{a.id} · المتفق عليه {formatMoney(a.totalMinor, a.currency)} · المدفوع{" "}
                    {a.paidMinor === null ? "غير متحقق" : formatMoney(a.paidMinor, a.currency)}
                    {" · "}المتبقي {a.remainingMinor === null ? "غير متحقق" : formatMoney(a.remainingMinor, a.currency)}
                    {" · "}مستحق اليوم{" "}
                    <strong className="text-warning-900">
                      {a.dueNowMinor === null ? "يحتاج مراجعة" : formatMoney(a.dueNowMinor, a.currency)}
                    </strong>
                  </p>
                  <ApprovedAgreementPanel
                    planId={a.id}
                    totalMinor={a.principalMinor}
                    currency={a.currency}
                    position={a.approval}
                    canApprove={a.mayApprove}
                    isAdmin={false}
                    onChanged={async () => refresh()}
                  />
                </div>
              ))}
            </section>
          )}

          {perms.canViewPlans && money.history.length > 0 && (
            <section className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs">
              <h3 className="font-black text-navy-900">الاتفاقات السابقة عند الترحيل</h3>
              {money.history.map((a) => (
                <p key={a.kind + a.id} className="text-slate-700">
                  {a.historicalAsOf} · المتفق عليه {formatMoney(a.agreedMinor, a.currency)} · المدفوع سابقًا{" "}
                  {formatMoney(a.previouslyPaidMinor, a.currency)} · المتبقي وقت الترحيل{" "}
                  {formatMoney(a.remainingMinor, a.currency)}
                </p>
              ))}
            </section>
          )}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {perms.canViewInvoices && (
              <details open className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                <summary className="cursor-pointer text-xs font-black text-navy-900">
                  الفواتير ({money.invoices.length})
                </summary>
                <div className="mt-2.5 space-y-2">
                  {money.invoices.length === 0 && <p className="text-xs text-slate-500">لا توجد فواتير مسجّلة.</p>}
                  {money.invoices.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                    >
                      <p className="font-semibold text-navy-900">
                        <bdi>{inv.number}</bdi> · {inv.createdAt.slice(0, 10)} · {formatMoney(inv.netMinor, inv.currency)} ·{" "}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            inv.status === "cancelled"
                              ? "bg-danger-100 text-danger-900"
                              : inv.status === "paid"
                                ? "bg-success-100 text-success-900"
                                : "bg-warning-100 text-warning-900"
                          }`}
                        >
                          {inv.status === "cancelled" ? "ملغاة" : inv.status === "paid" ? "مسددة" : "مفتوحة"}
                        </span>
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={`/print/invoice/${inv.id}`}
                          target="_blank"
                          rel="noopener"
                          className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-navy-800 hover:bg-navy-50"
                        >
                          طباعة الفاتورة
                        </a>
                        {!canSeeLedger && liveCanCancelMistaken && inv.status !== "cancelled" && (
                          <InvoiceCancellation
                            invoiceId={inv.id}
                            invoiceNumber={inv.number}
                            onDone={refresh}
                            onPermissionDenied={() => {
                              onForbidden?.();
                              refresh();
                            }}
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            <details className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
              <summary className="cursor-pointer text-xs font-black text-navy-900">
                الدفعات والسندات ({money.receipts.length})
              </summary>
              <div className="mt-2.5 space-y-2">
                {money.receipts.length === 0 && <p className="text-xs text-slate-500">لا توجد دفعات مسجّلة.</p>}
                {money.receipts.map((r) => (
                  <p
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs text-navy-900"
                  >
                    <span>
                      {r.kind === "refund" ? "رد مبلغ" : "قبض"} · <bdi className="font-bold">{r.number}</bdi> ·{" "}
                      {r.createdAt.slice(0, 10)} · {formatMoney(r.amountMinor, r.currency)}
                    </span>
                    {liveCanPrintOwn && r.canPrint && (
                      <a
                        className="font-bold text-brand-blue underline hover:text-navy-900"
                        href={`/print/receipt/${r.id}?patientId=${patient.id}`}
                        target="_blank"
                        rel="noopener"
                      >
                        طباعة السند
                      </a>
                    )}
                  </p>
                ))}
              </div>
            </details>
          </div>

          {!liveCanCollect && (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
              صلاحية التحصيل غير مفعّلة لهذا الموظف.
            </p>
          )}

          {receipt && liveCanPrintOwn && money.receipts.some((r) => r.id === receipt && r.canPrint) && (
            <a
              role="status"
              className="inline-flex items-center gap-2 rounded-xl border border-success-300 bg-success-50 px-3.5 py-2 text-xs font-bold text-success-900 underline"
              target="_blank"
              rel="noopener"
              href={`/print/receipt/${receipt}?patientId=${patient.id}`}
            >
              تم التحصيل · طباعة سند القبض
            </a>
          )}

          {liveCanCollect && (
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-success-300 bg-success-50/50 p-3.5">
              <label className="min-w-0 flex-[1_1_15rem] space-y-1 text-xs font-bold text-navy-900">
                <span>تقييد الدفعة</span>
                <select
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-navy-900 focus:border-brand-blue focus:outline-none"
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                >
                  <option value="">اختر وجهة الدفعة</option>
                  <option value="account">على الحساب ({CURRENCY_LABEL[CLINIC_BASE_CURRENCY]})</option>
                  {money.targets.invoices.map((item) => (
                    <option key={item.id} value={`invoice-${item.id}`}>
                      فاتورة #{item.id} · {CURRENCY_LABEL[item.currency]}
                    </option>
                  ))}
                  {money.targets.plans.map((item) => (
                    <option key={item.id} value={`plan-${item.id}`}>
                      اتفاق #{item.id} · {CURRENCY_LABEL[item.currency]}
                    </option>
                  ))}
                  {money.targets.openings.map((currency) => (
                    <option key={currency} value={`opening-${currency}`}>
                      رصيد سابق · {CURRENCY_LABEL[currency]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={btnSuccess}
                disabled={!choice || !liveCanCollect}
                onClick={() => {
                  if (!liveCanCollect) return;
                  setOpen(true);
                }}
              >
                تحصيل دفعة
              </button>
            </div>
          )}

          {open && (liveCanCollect || collectPending) && (() => {
            const invoice = money.targets.invoices.find((item) => choice === `invoice-${item.id}`);
            const plan = money.targets.plans.find((item) => choice === `plan-${item.id}`);
            const opening = money.targets.openings.find((currency) => choice === `opening-${currency}`);
            return (
              <CollectPaymentModal
                patientId={patient.id}
                patientName={patient.fullName}
                isOpen={open}
                accessBlocked={!liveCanCollect}
                onPendingChange={reportCollectPending}
                canPrintOwnReceipts={liveCanPrintOwn}
                onClose={() => setOpen(false)}
                onSuccess={(receiptId) => {
                  setReceipt(receiptId);
                  if (!liveCanCollect) {
                    onPaymentConfirmedDuringRevoke?.(receiptId);
                  }
                  refresh();
                }}
                presetInvoice={invoice && { id: invoice.id, baseCurrency: invoice.currency }}
                presetPlanId={plan?.id}
                presetOpeningCurrency={opening}
                suggestedCurrency={plan?.currency}
                suggestedMinor={plan?.dueNowMinor}
              />
            );
          })()}

          {!canSeeLedger && money.schedules.length > 0 && (
            <PatientLedger
              patientId={patient.id}
              receptionSchedules
              receptionCanCollect={liveCanCollect}
              receptionCanPrintOwnReceipts={liveCanPrintOwn}
              bookingVersion={ledgerReadVersion}
              onClinicalChange={refreshSummary}
            />
          )}
        </section>
      )}

      {canSeeLedger && (
        <PatientLedger
          patientId={patient.id}
          bookingVersion={ledgerReadVersion}
          onNavigationGuardChange={onRegisterGuard}
          onClinicalChange={refreshSummary}
        />
      )}
    </div>
  );
}

/* ─────────────────────────── زيارة اليوم والجلسات المخططة (كسلان) ─────────────────────────── */

function ReceptionPlannedVisits({
  patient,
  showCheckInCard,
  version,
  perms,
  refresh,
  onForbidden,
}: {
  patient: Pick<ReceptionSummaryPatient, "id" | "fullName">;
  showCheckInCard: boolean;
  version: number;
  perms: ReceptionPerms;
  refresh: () => void;
  onForbidden?: () => void;
}) {
  const id = patient.id;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const canQueryBooking = perms.canViewAppointments || perms.canViewVisits || perms.canCreateVisits;
  const bookings = useReceptionRead<
    { id: number; openVisitId: number | null } & Pick<WorkflowSummary, "today" | "timeZone" | "plannedVisits">
  >(id, "reception-booking", version, true, canQueryBooking, onForbidden);

  async function startVisit() {
    if (!perms.canCreateVisits || sending.current || bookings?.version !== version || bookings.data?.openVisitId !== null) {
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/visits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId: id, patientName: patient.fullName, note: "دخول مباشر من ملف المريض" }),
      });
      if (!response.ok) {
        if (response.status === 403) onForbidden?.();
        const result = await response.json().catch(() => null);
        setError(result?.message ?? "تعذّر تسجيل الزيارة.");
      }
    } catch {
      setError("تعذّر الاتصال — أعد المحاولة.");
    } finally {
      refresh();
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {showCheckInCard && (perms.canViewVisits || perms.canCreateVisits) && (
        <section className={panel} aria-label="زيارة اليوم">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-navy-900">🪑 تسجيل حضور وزيارة اليوم</h2>
              <p className="text-xs text-slate-500">تسجيل حضور المريض وإدخاله إلى قائمة انتظار اليوم.</p>
            </div>
            {!bookings ? (
              <span className="h-8 w-36 animate-pulse rounded-xl bg-slate-100" />
            ) : bookings.data ? (
              bookings.data.openVisitId !== null ? (
                <p className="rounded-xl border border-success-300 bg-success-50 px-3 py-2 text-xs font-bold text-success-900">
                  تم تسجيل المريض في زيارة اليوم رقم #{bookings.data.openVisitId}.
                </p>
              ) : perms.canCreateVisits ? (
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy || bookings.version !== version}
                  onClick={() => void startVisit()}
                >
                  {busy ? "جارٍ التسجيل…" : "بدء زيارة اليوم"}
                </button>
              ) : (
                <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                  لا توجد زيارة مفتوحة اليوم، وصلاحية فتح زيارة جديدة غير مفعّلة لهذا الحساب.
                </p>
              )
            ) : null}
          </div>
          {error && (
            <p role="alert" className="rounded-lg border border-danger-300 bg-danger-50 p-2 text-xs font-bold text-danger-900">
              {error}
            </p>
          )}
        </section>
      )}
      {perms.canViewAppointments && bookings?.data && (
        <PlannedVisitBooking
          patientId={id}
          summary={bookings.data}
          workflowIsCurrent={() => bookings.version === version}
          onChanged={refresh}
        />
      )}
      {bookings?.error && !bookings.forbidden && (
        <div className={panel}>
          <button type="button" className={btnSecondary} onClick={refresh}>
            تعذّر الاتصال — إعادة المحاولة
          </button>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────── بطاقات تبويب الملخص (Concept 1) ─────────────────────────── */

function VisitJourneyTracker({
  openVisit,
  hasTodayAppointment,
  plannedVisitsCount,
  canCreateVisits,
  startingVisit,
  startVisitError,
  onStartVisit,
  onOpenTodayTab,
  onOpenAppointmentsTab,
}: {
  openVisit: ReceptionSummaryOpenVisit | null;
  hasTodayAppointment: boolean;
  plannedVisitsCount: number | undefined;
  canCreateVisits: boolean;
  startingVisit: boolean;
  startVisitError: string;
  onStartVisit: () => void;
  onOpenTodayTab: () => void;
  onOpenAppointmentsTab: () => void;
}) {
  const stepIndex = !openVisit
    ? hasTodayAppointment
      ? 1
      : 0
    : openVisit.status === "in_chair"
      ? 3
      : openVisit.status === "done"
        ? 4
        : 2;

  const steps = [
    { num: 1, label: "تم الحجز" },
    { num: 2, label: "وصلت" },
    { num: 3, label: "عند الطبيب" },
    { num: 4, label: "التحصيل والمغادرة" },
  ];

  return (
    <section className={panel} aria-label="زيارة اليوم وحالة الانتظار">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-sm font-black text-navy-900">🪑 زيارة اليوم وحالة الانتظار</h2>
          <p className="text-xs text-slate-500">تتبع مسار المريض اليوم من الوصول حتى التحصيل والمغادرة.</p>
        </div>
        {openVisit ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success-300 bg-success-50 px-2.5 py-1 text-[11px] font-black text-success-900">
            <span className="h-2 w-2 rounded-full bg-success-500" />
            زيارة #{openVisit.id} · {VISIT_STATUS_LABEL[openVisit.status] ?? openVisit.status}
          </span>
        ) : (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-600">
            لا توجد زيارة مفتوحة الآن
          </span>
        )}
      </div>

      {/* 4-step tracker */}
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="مراحل زيارة اليوم">
        {steps.map((step) => {
          const completed = stepIndex > step.num;
          const active = stepIndex === step.num;
          return (
            <li
              key={step.num}
              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                active
                  ? "border-navy-800 bg-navy-800 text-white shadow-2xs"
                  : completed
                    ? "border-success-300 bg-success-50 text-success-900"
                    : "border-slate-200 bg-slate-50/70 text-slate-500"
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                  active
                    ? "bg-accent-500 text-navy-950"
                    : completed
                      ? "bg-success-500 text-white"
                      : "bg-white text-slate-500 border border-slate-200"
                }`}
              >
                {completed ? "✓" : step.num}
              </span>
              <span className="text-[11px] leading-snug">{step.label}</span>
            </li>
          );
        })}
      </ol>

      {openVisit ? (
        <div className="grid grid-cols-2 gap-2 rounded-xl border border-navy-100 bg-navy-50/60 p-3 text-xs sm:grid-cols-4">
          <div>
            <p className="text-[11px] text-slate-500">الطبيب</p>
            <p className="font-bold text-navy-900">{openVisit.doctorName ?? "غير محدد"}</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">وقت الوصول</p>
            <p className="font-bold text-navy-900">{formatTimeShort(openVisit.arrivedAt) || "—"}</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">وقت الموعد / الكرسي</p>
            <p className="font-bold text-navy-900">
              {openVisit.appointmentTime ? <bdi dir="ltr">{openVisit.appointmentTime}</bdi> : "دخول مباشر"}
              {openVisit.chair ? ` · كرسي ${openVisit.chair}` : ""}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">نوع الجلسة</p>
            <p className="font-bold text-navy-900">
              {getAppointmentTypeLabel(openVisit.appointmentType) ?? "زيارة عامة"}
            </p>
          </div>
        </div>
      ) : null}

      {startVisitError && (
        <p role="alert" className="rounded-xl border border-danger-300 bg-danger-50 px-3 py-2 text-xs font-bold text-danger-900">
          {startVisitError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          {!openVisit && canCreateVisits && (
            <button type="button" className={btnPrimary} disabled={startingVisit} onClick={onStartVisit}>
              {startingVisit ? "جارٍ التسجيل…" : "بدء زيارة اليوم"}
            </button>
          )}
          <button type="button" className={btnNavy} onClick={onOpenTodayTab}>
            {openVisit ? "متابعة الزيارة / التحصيل" : "فتح تبويب زيارة اليوم"}
          </button>
        </div>
        {typeof plannedVisitsCount === "number" && plannedVisitsCount > 0 && (
          <button
            type="button"
            onClick={onOpenAppointmentsTab}
            className="rounded-lg border border-info-300 bg-info-50 px-2.5 py-1.5 text-xs font-bold text-info-900 hover:bg-info-100"
          >
            جلسات مخططة بانتظار الجدولة: {plannedVisitsCount}
          </button>
        )}
      </div>
    </section>
  );
}

function UpcomingAppointmentsCard({
  appointments,
  totalCount,
  canCreateAppointments,
  onOpenTab,
  onBookNew,
}: {
  appointments: ReceptionSummaryAppointment[];
  totalCount: number;
  canCreateAppointments: boolean;
  onOpenTab: () => void;
  onBookNew: () => void;
}) {
  return (
    <section className={panel} aria-label="المواعيد القادمة">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-black text-navy-900">📅 المواعيد القادمة</h2>
          <span className="rounded-full bg-navy-50 px-2 py-0.5 text-[11px] font-extrabold text-navy-800">
            {totalCount}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={btnSecondary} onClick={onOpenTab}>
            فتح التبويب
          </button>
          {canCreateAppointments && (
            <button type="button" className={btnPrimary} onClick={onBookNew}>
              + حجز موعد جديد
            </button>
          )}
        </div>
      </div>

      {appointments.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center text-xs font-semibold text-slate-500">
          لا توجد مواعيد قادمة محجوزة لهذا المريض.
        </p>
      ) : (
        <>
          <div className="space-y-2 sm:hidden">
            {appointments.map((appt) => {
              const statusMeta = APPT_STATUS_LABEL[appt.status] ?? {
                label: appt.status,
                cls: "border-slate-200 bg-slate-50 text-slate-700",
              };
              const typeLabel = getAppointmentTypeLabel(appt.appointmentType);
              return (
                <div key={appt.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-bold text-navy-900">
                      <bdi dir="ltr">{appt.date}</bdi> · <bdi dir="ltr">{appt.time}</bdi>
                      <span className="ms-1 text-[10px] font-normal text-slate-400">({appt.durationMinutes} د)</span>
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                    <span>{appt.doctorName ?? "غير محدد"}</span>
                    {typeLabel ? (
                      <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${getAppointmentTypeBadge(appt.appointmentType)}`}>
                        {typeLabel}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[460px] text-right text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                  <th className="py-2 font-bold">التاريخ والوقت</th>
                  <th className="py-2 font-bold">الطبيب</th>
                  <th className="py-2 font-bold">النوع</th>
                  <th className="py-2 font-bold">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {appointments.map((appt) => {
                  const statusMeta = APPT_STATUS_LABEL[appt.status] ?? {
                    label: appt.status,
                    cls: "border-slate-200 bg-slate-50 text-slate-700",
                  };
                  const typeLabel = getAppointmentTypeLabel(appt.appointmentType);
                  return (
                    <tr key={appt.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 font-bold text-navy-900">
                        <bdi dir="ltr">{appt.date}</bdi>{" "}
                        <span className="text-slate-500">·</span>{" "}
                        <bdi dir="ltr">{appt.time}</bdi>
                        <span className="ms-1 text-[10px] font-normal text-slate-400">({appt.durationMinutes} د)</span>
                      </td>
                      <td className="py-2.5 text-slate-700">{appt.doctorName ?? "غير محدد"}</td>
                      <td className="py-2.5">
                        {typeLabel ? (
                          <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${getAppointmentTypeBadge(appt.appointmentType)}`}>
                            {typeLabel}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>
                          {appt.patientConfirmedAt && (
                            <span className="rounded-full border border-success-300 bg-success-50 px-1.5 py-0.5 text-[10px] font-bold text-success-900">
                              مؤكّد ✓
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function AccountSummaryCard({
  patientId,
  account,
  canCollect,
  onCollect,
  onOpenAccountTab,
}: {
  patientId: number;
  account: ReceptionSummaryAccount;
  canCollect: boolean;
  onCollect: (currency?: Currency, suggestedMinor?: number | null) => void;
  onOpenAccountTab: () => void;
}) {
  const [showAllCurrencies, setShowAllCurrencies] = useState(false);

  const visibleBalances = useMemo(() => {
    if (showAllCurrencies) return account.balances;
    const active = account.balances.filter(
      (b) =>
        b.currency === CLINIC_BASE_CURRENCY ||
        b.dueMinor !== 0 ||
        b.paidMinor !== 0 ||
        (b.scheduledDueMinor ?? 0) !== 0 ||
        b.otherMinor !== 0,
    );
    return active.length > 0 ? active : account.balances.slice(0, 1);
  }, [account.balances, showAllCurrencies]);

  const hiddenCount = account.balances.length - visibleBalances.length;

  return (
    <section className={panel} aria-label="ملخص حساب المريض">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-sm font-black text-navy-900">
            <span aria-hidden="true">💳 </span>حساب المريض
          </h2>
          <p className="text-[11px] text-slate-500">كل عملة مستقلة (YER / SAR / USD) — لا تُجمع العملات أبدًا.</p>
        </div>
        {account.openInvoicesCount > 0 && (
          <span className="rounded-full border border-warning-300 bg-warning-50 px-2.5 py-0.5 text-[11px] font-black text-warning-900">
            {account.openInvoicesCount} فاتورة مفتوحة
          </span>
        )}
      </div>

      <div className="space-y-2.5">
        {visibleBalances.map((row: ReceptionSummaryCurrencyBalance) => {
          const hasDue = row.dueMinor > 0;
          const isCredit = row.dueMinor < 0;
          return (
            <div
              key={row.currency}
              data-testid={`summary-balance-${row.currency}`}
              className={`rounded-xl border p-3 ${
                hasDue
                  ? "border-warning-300 bg-warning-50/70"
                  : isCredit
                    ? "border-success-300 bg-success-50/70"
                    : "border-slate-200 bg-slate-50/70"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-black text-navy-900">{CURRENCY_LABEL[row.currency]}</strong>
                <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-extrabold text-slate-600">
                  {row.currency}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">{isCredit ? "دائن" : "المتبقي"}</p>
                  <p
                    className={`text-xs font-black ${
                      hasDue ? "text-warning-900" : isCredit ? "text-success-900" : "text-navy-900"
                    }`}
                  >
                    {formatMoney(Math.abs(row.dueMinor), row.currency)}
                  </p>
                </div>
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">المدفوع</p>
                  <p className="text-xs font-bold text-navy-900">{formatMoney(row.paidMinor, row.currency)}</p>
                </div>
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">مستحق اليوم</p>
                  <p className="text-xs font-bold text-navy-900">
                    {row.scheduledDueMinor === null ? "مراجعة" : formatMoney(row.scheduledDueMinor, row.currency)}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllCurrencies(true)}
          className="text-[11px] font-bold text-navy-700 hover:text-navy-900 hover:underline"
        >
          عرض جميع العملات ({account.balances.map((b) => b.currency).join(" / ")})
        </button>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canCollect && (
          <button type="button" className={btnSuccess} onClick={() => onCollect()}>
            تحصيل دفعة
          </button>
        )}
        <a
          href={`/print/statement/${patientId}`}
          target="_blank"
          rel="noopener"
          className={btnSecondary}
        >
          🖨️ كشف حساب
        </a>
        <button type="button" className={btnSecondary} onClick={onOpenAccountTab}>
          تفاصيل الحساب
        </button>
      </div>
    </section>
  );
}

function LabAndDocumentsCard({
  labSummary,
  canViewLabOrders,
  canUploadXrays,
  onOpenLabTab,
  onOpenDocumentsTab,
}: {
  labSummary: ReceptionSummaryLab | undefined;
  canViewLabOrders: boolean;
  canUploadXrays: boolean;
  onOpenLabTab: () => void;
  onOpenDocumentsTab: () => void;
}) {
  if (!canViewLabOrders && !canUploadXrays) return null;
  const sectionTitle =
    canViewLabOrders && canUploadXrays
      ? "المعمل والمستندات"
      : canViewLabOrders
        ? "المعمل"
        : "المستندات";
  return (
    <section className={panel} aria-label={sectionTitle}>
      <h2 className="border-b border-slate-100 pb-2 text-sm font-black text-navy-900">
        {canViewLabOrders ? `🧪 ${sectionTitle}` : `📁 ${sectionTitle}`}
      </h2>

      {canViewLabOrders && labSummary && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-navy-900">طلبات المعمل:</span>
              <span className="rounded-full bg-navy-50 px-2 py-0.5 text-[11px] font-bold text-navy-800">
                مفتوحة {labSummary.openCount}
              </span>
              {labSummary.readyCount > 0 && (
                <span className="rounded-full border border-warning-300 bg-warning-100 px-2 py-0.5 text-[11px] font-black text-warning-900">
                  جاهز للاستلام {labSummary.readyCount}
                </span>
              )}
            </div>
            <button type="button" onClick={onOpenLabTab} className="font-bold text-brand-blue hover:underline">
              عرض الكل
            </button>
          </div>

          {labSummary.items.length === 0 ? (
            <p className="text-xs text-slate-500">لا توجد طلبات معمل مفتوحة حاليًا.</p>
          ) : (
            <ul className="space-y-1.5">
              {labSummary.items.map((item) => {
                const statusLabel = LAB_STATUS_LABEL[item.status as LabOrderStatus] ?? item.status;
                const isReady = item.status === "received";
                return (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-bold text-navy-900">{item.workType}</p>
                      <p className="text-[11px] text-slate-500">
                        {item.labName} · الموعد المتوقع <bdi dir="ltr">{item.dueDate}</bdi>
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                        isReady
                          ? "border border-warning-300 bg-warning-100 text-warning-900"
                          : "border border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      {statusLabel}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {canUploadXrays && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-canvas/60 p-3 text-xs ${
            canViewLabOrders ? "mt-2" : ""
          }`}
        >
          <div>
            <p className="font-bold text-navy-900">🗂️ المستندات والأشعة الخارجية</p>
            <p className="text-[11px] text-slate-500">رفع فقط للطبيب المعالج — المعاينة السريرية محجوبة.</p>
          </div>
          <button type="button" className={btnNavy} onClick={onOpenDocumentsTab}>
            رفع ملف
          </button>
        </div>
      )}
    </section>
  );
}

/* ─────────────────────────── مساحة الاستقبال الرئيسية (Concept 1) ─────────────────────────── */

export function ReceptionWorkspace({
  id,
  checkout,
  accountTab = false,
  todayTab = false,
  initialTab,
  namePermission,
  canEditPatient = false,
}: {
  namePermission: boolean;
  canEditPatient?: boolean;
  todayTab?: boolean;
  accountTab?: boolean;
  initialTab?: string;
  id: number;
  checkout: CheckoutVisitRequest;
}) {
  const session = useSession();
  const [summaryVersion, setSummaryVersion] = useState(0);
  const [activeTab, setActiveTab] = useState<ReceptionTab>(() =>
    parseReceptionTab(initialTab, accountTab, todayTab, checkout),
  );
  const [summaryRequested, setSummaryRequested] = useState<boolean>(
    () => checkout === null && parseReceptionTab(initialTab, accountTab, todayTab, checkout) !== "account",
  );
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [checkoutActive, setCheckoutActive] = useState<boolean>(() => checkout !== null);
  useEffect(() => {
    setCheckoutActive(checkout !== null);
  }, [checkout]);
  const [bookingModalOpen, setBookingModalOpen] = useState(false);
  const [bookingModalPending, setBookingModalPending] = useState(false);
  const [collectModal, setCollectModal] = useState<{
    open: boolean;
    currency?: Currency;
    suggestedMinor?: number | null;
  }>({ open: false });
  const [collectModalPending, setCollectModalPending] = useState(false);
  const [accountCollectPending, setAccountCollectPending] = useState(false);
  const [todayCollectPending, setTodayCollectPending] = useState(false);
  const [modalAccessNotice, setModalAccessNotice] = useState<{
    kind: "booking" | "collection" | "payment-confirmed";
    message: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<"number" | "phone" | null>(null);
  const [startingVisit, setStartingVisit] = useState(false);
  const [startVisitError, setStartVisitError] = useState("");
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const [appointmentsVersion, setAppointmentsVersion] = useState(0);

  const accountGuard = useRef<(() => boolean) | null>(null);
  const registerGuard = useCallback((guard: () => boolean) => {
    accountGuard.current = guard;
    return () => {
      if (accountGuard.current === guard) accountGuard.current = null;
    };
  }, []);

  const handleForbidden = useCallback(() => {
    notifyStaffAccessUpdated();
  }, []);

  // Pre-summary permission and moduleVisibility check (for initial gate)
  const initialCanViewPatients = readPerm(session, undefined, "canViewPatients", true);
  const initialCanViewToday =
    readPerm(session, undefined, "canViewVisits", true) || readPerm(session, undefined, "canCreateVisits", true);
  const initialCanViewFinance =
    readPerm(session, undefined, "canViewPatientPayments", true) ||
    readPerm(session, undefined, "canViewInvoices", true) ||
    readPerm(session, undefined, "canCollectPayments", false) ||
    readPerm(session, undefined, "canViewPlans", true);
  const todayHiddenByOwner = session?.moduleVisibility?.today === false;
  const financeHiddenByOwner = session?.moduleVisibility?.finance === false;
  const sessionPermSignature = JSON.stringify([
    session?.effectivePermissions ?? null,
    session?.moduleVisibility ?? null,
  ]);
  const effectiveCheckout: CheckoutVisitRequest = checkoutActive ? checkout : null;
  const isCheckoutMode = effectiveCheckout !== null;

  // Single lightweight initial fetch: ONLY ?projection=reception-summary when on Summary/general tabs,
  // or minimal ?projection=reception when booting directly into exact checkout or ?tab=account.
  const summaryResponse = useReceptionRead<ReceptionSummaryPayload>(
    id,
    "reception-summary",
    summaryVersion,
    true,
    initialCanViewPatients && summaryRequested,
    handleForbidden,
    sessionPermSignature,
  );
  const checkoutCardResponse = useReceptionRead<{
    id: number;
    fullName: string;
    phone: string | null;
    patientNumber: string;
  }>(
    id,
    "reception",
    summaryVersion,
    true,
    initialCanViewPatients && !summaryRequested,
    handleForbidden,
    sessionPermSignature,
  );
  const checkoutMoneyResponse = useReceptionRead<Money>(
    id,
    "reception-money",
    ledgerVersion,
    true,
    initialCanViewPatients &&
      isCheckoutMode &&
      !todayHiddenByOwner &&
      !financeHiddenByOwner &&
      initialCanViewToday &&
      initialCanViewFinance,
    handleForbidden,
    sessionPermSignature,
  );

  const summary: (Omit<ReceptionSummaryPayload, "permissions"> & { permissions?: ReceptionSummaryPayload["permissions"] }) | undefined =
    useMemo(() => {
      if (summaryRequested) return summaryResponse?.data;
      const card = checkoutCardResponse?.data;
      if (!card) return undefined;
      const moneyData = isCheckoutMode ? checkoutMoneyResponse?.data : undefined;
      return {
        id: card.id,
        today: "",
        timeZone: CLINIC_ZONE_FALLBACK,
        patient: {
          id: card.id,
          patientNumber: card.patientNumber,
          fullName: card.fullName,
          phone: card.phone,
          altPhone: null,
          gender: "unknown",
          birthYear: null,
          preferredChannel: null,
          referralSource: null,
          referredBy: null,
          flags: [],
          portalActive: false,
        },
        openVisit: moneyData?.openVisitId
          ? {
              id: moneyData.openVisitId,
              status: "in_chair",
              arrivedAt: "",
              doctorName: null,
              chair: null,
              appointmentTime: null,
              appointmentType: null,
            }
          : null,
        accountSummary: moneyData
          ? {
              balances: [],
              openInvoicesCount: 0,
              canCollect: Boolean(moneyData.canCollect),
              canPrintOwnReceipts: Boolean(moneyData.canPrintOwnReceipts),
              canCancelMistakenInvoices: Boolean(moneyData.canCancelMistakenInvoices),
            }
          : undefined,
        documentsAccess: { canUpload: true, canView: false },
      };
    }, [summaryRequested, isCheckoutMode, summaryResponse?.data, checkoutCardResponse?.data, checkoutMoneyResponse?.data]);

  const activeErrorResponse = summaryRequested ? summaryResponse : checkoutCardResponse;
  const perms = resolveReceptionPerms(
    session,
    summaryRequested ? summary?.permissions : undefined,
    namePermission,
    canEditPatient,
  );

  // Honor session.moduleVisibility strictly for navigation/tab visibility (never grants permissions)
  const navCtx = useMemo<NavAccessContext>(
    () => ({
      role: session?.role ?? "reception",
      isOwner: session?.isOwner,
      doctorPartyId: session?.doctorPartyId,
      effectivePermissions: session?.effectivePermissions ?? (summary?.permissions as Record<string, boolean> | undefined),
      moduleVisibility: session?.moduleVisibility ?? null,
      legacyPermissions: session?.permissions as Record<string, unknown> | null | undefined,
    }),
    [session, summary?.permissions],
  );

  const showPatientsModule = isModuleVisibleInNav("patients", navCtx);
  const showTodayModule = isModuleVisibleInNav("today", navCtx);
  const showFinanceModule = isModuleVisibleInNav("finance", navCtx);
  const showAppointmentsModule = isModuleVisibleInNav("appointments", navCtx);
  const showLabModule = isModuleVisibleInNav("lab", navCtx);
  const showOrthoModule = isModuleVisibleInNav("ortho", navCtx);

  const canViewTodayTab = perms.canViewVisits || perms.canCreateVisits;
  const canViewAccountTab =
    perms.canViewPatientPayments || perms.canViewInvoices || perms.canCollectPayments || perms.canViewPlans;
  const canViewAppointmentsTab = perms.canViewAppointments;
  const canViewLabTab = perms.canViewLabOrders;
  const canViewDocumentsTab = perms.canUploadXrays;

  const liveCanCollectFromSummary = isCheckoutMode
    ? Boolean(
        checkoutMoneyResponse?.data &&
          (perms.hasLiveEffective
            ? perms.canCollectPayments && checkoutMoneyResponse.data.canCollect
            : checkoutMoneyResponse.data.canCollect),
      )
    : Boolean(perms.canCollectPayments && (summary?.accountSummary ? summary.accountSummary.canCollect : true));
  const liveCanPrintOwnFromSummary = isCheckoutMode
    ? Boolean(
        checkoutMoneyResponse?.data &&
          (perms.hasLiveEffective
            ? perms.canPrintOwnReceipts && checkoutMoneyResponse.data.canPrintOwnReceipts
            : checkoutMoneyResponse.data.canPrintOwnReceipts),
      )
    : Boolean(perms.canPrintOwnReceipts && (summary?.accountSummary ? summary.accountSummary.canPrintOwnReceipts : true));

  const canUseBookingModal = perms.canCreateAppointments && showAppointmentsModule;
  const canUseCollectModal = liveCanCollectFromSummary && showFinanceModule && !isCheckoutMode;

  const openBookingModal = useCallback(() => {
    if (!canUseBookingModal) {
      setBookingModalOpen(false);
      setModalAccessNotice({
        kind: "booking",
        message: "لا يمكن فتح نافذة الحجز لأن صلاحية الحجز غير مفعّلة أو وحدة المواعيد مخفية.",
      });
      return;
    }
    setModalAccessNotice(null);
    setBookingModalOpen(true);
  }, [canUseBookingModal]);

  const openCollectModal = useCallback(
    (opts?: { currency?: Currency; suggestedMinor?: number | null }) => {
      if (!canUseCollectModal) {
        setCollectModal({ open: false });
        setModalAccessNotice({
          kind: "collection",
          message: "لا يمكن فتح نافذة التحصيل لأن صلاحية التحصيل غير مفعّلة أو وحدة المالية مخفية.",
        });
        return;
      }
      setModalAccessNotice(null);
      setCollectModal({
        open: true,
        currency: opts?.currency,
        suggestedMinor: opts?.suggestedMinor,
      });
    },
    [canUseCollectModal],
  );

  // Close booking modal safely if appointments module is hidden or permission is revoked live
  useEffect(() => {
    if (bookingModalOpen && !canUseBookingModal && !bookingModalPending) {
      setBookingModalOpen(false);
      setModalAccessNotice({
        kind: "booking",
        message: "تم إغلاق نافذة الحجز بأمان لأن صلاحية الحجز أو ظهور وحدة المواعيد تغيّرت.",
      });
    }
  }, [bookingModalOpen, canUseBookingModal, bookingModalPending]);

  // Close collection modal safely if finance module is hidden or collection permission is revoked live
  // (after any in-flight payment submission finishes so no payment is lost or duplicated).
  useEffect(() => {
    if (collectModal.open && !canUseCollectModal && !collectModalPending) {
      setCollectModal({ open: false });
      setModalAccessNotice((current) =>
        current?.kind === "payment-confirmed"
          ? current
          : {
              kind: "collection",
              message: "تم إغلاق نافذة التحصيل بأمان لأن صلاحية التحصيل أو ظهور وحدة المالية تغيّرت.",
            },
      );
    }
  }, [collectModal.open, canUseCollectModal, collectModalPending]);

  const handleAccountAccessClosed = useCallback((message: string) => {
    setModalAccessNotice((current) =>
      current?.kind === "payment-confirmed" ? current : { kind: "collection", message },
    );
  }, []);

  const handleInFlightPaymentConfirmed = useCallback((paymentId: number) => {
    setModalAccessNotice({
      kind: "payment-confirmed",
      message: `تم تأكيد الدفعة قيد التنفيذ (#${paymentId}) بنجاح قبل إغلاق نافذة التحصيل — لن يتكرر التحصيل.`,
    });
  }, []);

  // Sync browser back/forward navigation if needed
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("tab") ?? undefined;
      const hasCheckoutParam = sp.has("checkoutVisit");
      const nextCheckout: CheckoutVisitRequest = hasCheckoutParam ? checkout : null;
      setCheckoutActive(nextCheckout !== null);
      const resolved = parseReceptionTab(t, t === "account", t === "today", nextCheckout);
      if (resolved !== "account" && nextCheckout === null) setSummaryRequested(true);
      setActiveTab(resolved);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [checkout]);

  const switchTab = useCallback(
    (next: ReceptionTab) => {
      if (next === activeTab) return;
      if (activeTab === "account" && accountGuard.current?.() === false) {
        return;
      }
      if (next !== "today") {
        setCheckoutActive(false);
      }
      if (next !== "account" && (next !== "today" || !checkoutActive)) {
        setSummaryRequested(true);
      }
      setActiveTab(next);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("tab", next);
        if (next !== "today") {
          url.searchParams.delete("checkoutVisit");
        }
        window.history.replaceState(null, "", url.toString());
      }
    },
    [activeTab, checkoutActive],
  );

  const refreshAll = useCallback(() => {
    setSummaryVersion((v) => v + 1);
    setAppointmentsVersion((v) => v + 1);
    setLedgerVersion((v) => v + 1);
  }, []);

  const startTodayVisitFromSummary = useCallback(async () => {
    if (!summary || !perms.canCreateVisits || startingVisit || summary.openVisit) return;
    setStartingVisit(true);
    setStartVisitError("");
    try {
      const response = await fetch("/api/visits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId: id,
          patientName: summary.patient.fullName,
          note: "دخول مباشر من ملف المريض",
        }),
      });
      if (!response.ok) {
        if (response.status === 403) handleForbidden();
        const body = await response.json().catch(() => null);
        setStartVisitError(typeof body?.message === "string" ? body.message : "تعذّر تسجيل الزيارة.");
        return;
      }
      refreshAll();
    } catch {
      setStartVisitError("تعذّر الاتصال — إعادة المحاولة");
    } finally {
      setStartingVisit(false);
    }
  }, [handleForbidden, id, perms.canCreateVisits, refreshAll, startingVisit, summary]);

  const copyValue = (text: string, field: "number" | "phone") => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField((cur) => (cur === field ? null : cur)), 2200);
    }
  };

  if (!perms.canViewPatients) {
    return (
      <main data-testid="patient-workspace" className="mx-auto max-w-5xl p-4" dir="rtl">
        <div className={panel}>
          <p role="alert" className="text-sm font-bold text-danger-900">
            تم سحب صلاحية عرض ملفات المرضى لهذا الحساب.
          </p>
        </div>
      </main>
    );
  }

  if (!summary) {
    return (
      <main data-testid="patient-workspace" className="mx-auto max-w-5xl space-y-4 p-4" dir="rtl">
        {activeErrorResponse?.error ? (
          <div className={panel}>
            <p role="alert" className="text-sm font-bold text-danger-900">
              {activeErrorResponse.forbidden ? activeErrorResponse.error : "تعذّر تحميل ملف المريض."}
            </p>
            <div className="flex flex-wrap gap-2">
              {!activeErrorResponse.forbidden && (
                <button type="button" className={btnNavy} onClick={() => setSummaryVersion((v) => v + 1)}>
                  تعذّر الاتصال — إعادة المحاولة
                </button>
              )}
              {showPatientsModule && (
                <a href="/patients" className={btnSecondary}>
                  دليل المرضى
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4" aria-busy="true">
            <div className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white shadow-card" />
            <div className="h-11 animate-pulse rounded-xl border border-slate-200 bg-white" />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="h-60 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-7" />
              <div className="h-60 animate-pulse rounded-2xl border border-slate-200 bg-white lg:col-span-5" />
            </div>
          </div>
        )}
      </main>
    );
  }

  const { patient } = summary;
  const initials = patient.fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("");
  const waNumber = patient.phone ? toWhatsAppNumber(patient.phone) : null;
  const genderKey = (patient.gender in GENDER_LABEL ? patient.gender : "unknown") as Gender;
  const approxAge = ageFromBirthYear(patient.birthYear, summary.today);
  const preferredChannelLabel =
    patient.preferredChannel && isPreferredChannel(patient.preferredChannel)
      ? PREFERRED_CHANNEL_LABEL[patient.preferredChannel]
      : null;

  const dueTodayAlerts =
    perms.canViewPatientPayments && showFinanceModule && summary.accountSummary
      ? summary.accountSummary.balances.filter(
          (b) => typeof b.scheduledDueMinor === "number" && b.scheduledDueMinor > 0,
        )
      : [];
  const hasReadyLabAlert = perms.canViewLabOrders && showLabModule && (summary.labSummary?.readyCount ?? 0) > 0;
  const hasTodayAppointment = Boolean(
    summary.upcomingAppointments?.some((a) => a.date === summary.today),
  );

  const holdTabForInFlightPayment =
    (activeTab === "account" && accountCollectPending) ||
    (activeTab === "today" && todayCollectPending);

  // Check if active tab's permission was revoked live
  const activeTabRevoked =
    !holdTabForInFlightPayment &&
    ((activeTab === "today" && !canViewTodayTab) ||
      (activeTab === "account" && !canViewAccountTab) ||
      (activeTab === "appointments" && !canViewAppointmentsTab) ||
      (activeTab === "lab" && !canViewLabTab) ||
      (activeTab === "documents" && !canViewDocumentsTab));

  // Check if active tab's module was explicitly hidden by the Owner's moduleVisibility controls
  const activeTabHiddenByOwner =
    !holdTabForInFlightPayment &&
    !activeTabRevoked &&
    ((activeTab === "today" && !showTodayModule) ||
      (activeTab === "account" && !showFinanceModule) ||
      (activeTab === "appointments" && !showAppointmentsModule) ||
      (activeTab === "lab" && !showLabModule));

  const tabs: Array<{
    id: ReceptionTab;
    label: string;
    icon: string;
    testId: string;
    visible: boolean;
    badge?: React.ReactNode;
  }> = [
    {
      id: "summary",
      label: "الملخص",
      icon: "📊",
      testId: "patient-tab-summary",
      visible: true,
    },
    {
      id: "today",
      label: "زيارة اليوم",
      icon: "🪑",
      testId: "patient-tab-today",
      visible: canViewTodayTab && showTodayModule,
      badge: summary.openVisit ? (
        <span className="ms-1 inline-flex items-center gap-1 rounded-full bg-success-100 px-1.5 py-0.5 text-[10px] font-black text-success-900">
          <span className="h-1.5 w-1.5 rounded-full bg-success-500" />
          مفتوحة
        </span>
      ) : null,
    },
    {
      id: "account",
      label: "الحساب والتحصيل",
      icon: "💳",
      testId: "patient-tab-account",
      visible: canViewAccountTab && showFinanceModule,
    },
    {
      id: "appointments",
      label: "المواعيد",
      icon: "📅",
      testId: "patient-tab-appointments",
      visible: canViewAppointmentsTab && showAppointmentsModule,
      badge:
        typeof summary.upcomingAppointmentsCount === "number" && summary.upcomingAppointmentsCount > 0 ? (
          <span className="ms-1 rounded-full bg-navy-100 px-1.5 py-0.5 text-[10px] font-black text-navy-900">
            {summary.upcomingAppointmentsCount}
          </span>
        ) : null,
    },
    {
      id: "lab",
      label: "المعمل",
      icon: "🧪",
      testId: "patient-tab-lab",
      visible: canViewLabTab && showLabModule,
      badge:
        (summary.labSummary?.readyCount ?? 0) > 0 ? (
          <span className="ms-1 rounded-full bg-warning-100 px-1.5 py-0.5 text-[10px] font-black text-warning-900">
            جاهز
          </span>
        ) : null,
    },
    {
      id: "documents",
      label: "المستندات والأشعة",
      icon: "🗂️",
      testId: "patient-tab-documents",
      visible: canViewDocumentsTab,
    },
  ];

  return (
    <main
      data-testid="patient-workspace"
      dir="rtl"
      className="mx-auto max-w-5xl space-y-4 p-3 pb-24 sm:p-4 lg:pb-24"
    >
      {/* شريط المسار وحالة الوردية والبوابة */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <nav aria-label="مسار التنقل" className="flex flex-wrap items-center gap-1.5 text-slate-600">
          {showPatientsModule && (
            <>
              <a href="/patients" className="font-bold text-navy-800 hover:text-navy-900 hover:underline">
                دليل المرضى
              </a>
              <span aria-hidden="true" className="text-slate-400">
                /
              </span>
            </>
          )}
          <span className="font-bold text-navy-900">ملف المريض — {patient.fullName}</span>
        </nav>

        <div className="flex flex-wrap items-center gap-1.5">
          {summary.shift && showFinanceModule && (
            <span
              data-testid="reception-shift-badge"
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                summary.shift.open
                  ? "border-success-300 bg-success-50 text-success-900"
                  : "border-warning-300 bg-warning-50 text-warning-900"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${summary.shift.open ? "bg-success-500" : "bg-warning-500"}`}
              />
              {summary.shift.open ? `الوردية مفتوحة #${summary.shift.shiftId}` : "لا توجد وردية مفتوحة"}
            </span>
          )}

          {patient.portalActive && (
            <span
              data-testid="patient-portal-badge"
              className="inline-flex items-center gap-1 rounded-full border border-info-300 bg-info-50 px-2.5 py-1 text-[11px] font-bold text-info-900"
            >
              🌐 بوابة المريض مفعّلة
            </span>
          )}

          <a
            href={`/print/patient-card/${id}`}
            target="_blank"
            rel="noopener"
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-bold text-navy-800 hover:bg-navy-50"
          >
            🪪 بطاقة المريض
          </a>

          {perms.canViewAppointments && showOrthoModule && (
            <a
              href="/ortho"
              data-testid="reception-ortho-link"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-bold text-navy-800 hover:bg-navy-50"
            >
              📐 متابعة التقويم
            </a>
          )}
        </div>
      </div>

      {/* بطاقة هوية المريض الكلاسيكية (Concept 1 — بيانات إدارية مصرّح بها فقط) */}
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-navy-900 to-navy-700 text-lg font-black text-white shadow-card">
              {initials || "م"}
            </div>
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="break-words text-xl font-black leading-tight text-navy-900">
                  {patient.fullName}
                </h1>
                <button
                  type="button"
                  onClick={() => copyValue(patient.patientNumber, "number")}
                  title="نسخ رقم الملف"
                  className="inline-flex items-center gap-1 rounded-lg bg-navy-50 px-2.5 py-0.5 text-xs font-extrabold text-navy-800 transition-colors hover:bg-navy-100"
                >
                  <bdi>#{patient.patientNumber}</bdi>
                  <span className="text-[10px] opacity-70">📋</span>
                </button>
                {copiedField === "number" && (
                  <span role="status" className="text-[11px] font-bold text-success-700">
                    تم النسخ ✓
                  </span>
                )}
                <PatientFlagChips flags={patient.flags} />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="font-semibold text-navy-800">
                  {GENDER_LABEL[genderKey]}
                  {approxAge !== null ? ` · ${ageText(approxAge)}` : ""}
                </span>

                {patient.phone && (
                  <>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => copyValue(patient.phone!, "phone")}
                      title="نسخ رقم الهاتف"
                      className="inline-flex items-center gap-1 font-bold text-navy-900 hover:underline"
                    >
                      <bdi dir="ltr">{patient.phone}</bdi>
                    </button>
                    {copiedField === "phone" && (
                      <span role="status" className="text-[11px] font-bold text-success-700">
                        نُسخ الهاتف ✓
                      </span>
                    )}
                    <a
                      href={`tel:${patient.phone}`}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-navy-800 hover:bg-navy-50"
                    >
                      📞 اتصال
                    </a>
                  </>
                )}

                {waNumber && (
                  <a
                    href={`https://wa.me/${waNumber}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-success-300 bg-success-50 px-2 py-0.5 text-[11px] font-bold text-success-900 hover:bg-success-100"
                  >
                    واتساب
                  </a>
                )}

                {(patient.referralSource || patient.referredBy) && (
                  <>
                    <span className="text-slate-300">|</span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      المصدر: {[patient.referralSource, patient.referredBy].filter(Boolean).join(" — ")}
                    </span>
                  </>
                )}

                {preferredChannelLabel && (
                  <span className="rounded-md bg-info-50 px-2 py-0.5 text-[11px] font-semibold text-info-900">
                    التواصل المفضّل: {preferredChannelLabel}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* أزرار الإجراءات المصرّح بها في الترويسة */}
          <div className="flex flex-wrap items-center gap-2">
            {(perms.canEditPatient || perms.canEditPatientName) && (
              <button
                type="button"
                data-testid="reception-edit-allowed-btn"
                aria-expanded={editDrawerOpen}
                className={btnSecondary}
                onClick={() => setEditDrawerOpen((prev) => !prev)}
              >
                ✏️ تعديل البيانات المسموحة
              </button>
            )}

            {perms.canViewPatientPayments && showFinanceModule && (
              <a
                href={`/print/statement/${id}`}
                target="_blank"
                rel="noopener"
                className={btnSecondary}
              >
                🖨️ كشف الحساب
              </a>
            )}

            {canUseBookingModal && (
              <button type="button" className={btnPrimary} onClick={openBookingModal}>
                <span aria-hidden="true">📅</span> حجز موعد
              </button>
            )}

            {canUseCollectModal && (
              <button
                type="button"
                className={btnSuccess}
                onClick={() => openCollectModal()}
              >
                <span aria-hidden="true">💵</span> تحصيل سريع
              </button>
            )}
          </div>
        </div>

        {/* لوحة تعديل البيانات المسموحة — تُفتح عند النقر */}
        {editDrawerOpen && (perms.canEditPatient || perms.canEditPatientName) && (
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-3.5">
            {perms.canEditPatientName && (
              <ReceptionNameEditor
                patient={{ id: patient.id, fullName: patient.fullName }}
                onSaved={refreshAll}
              />
            )}
            {perms.canEditPatient && (
              <ReceptionContactEditor
                patient={{ id: patient.id, phone: patient.phone }}
                onSaved={refreshAll}
                onForbidden={handleForbidden}
              />
            )}
          </div>
        )}
      </header>

      {modalAccessNotice && (
        <div
          role="status"
          data-testid={
            modalAccessNotice.kind === "booking"
              ? "reception-booking-access-closed"
              : modalAccessNotice.kind === "payment-confirmed"
                ? "reception-inflight-payment-confirmed"
                : "reception-collection-access-closed"
          }
          className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs font-bold ${
            modalAccessNotice.kind === "payment-confirmed"
              ? "border-success-300 bg-success-50 text-success-900"
              : "border-warning-300 bg-warning-50 text-warning-900"
          }`}
        >
          <p>{modalAccessNotice.message}</p>
          <button
            type="button"
            className="rounded-lg border border-current/20 bg-white/80 px-2.5 py-1 text-[11px] font-bold hover:bg-white"
            onClick={() => setModalAccessNotice(null)}
          >
            إغلاق التنبيه
          </button>
        </div>
      )}

      {/* شريط التبويبات الأفقي الكلاسيكي — مطابق لترتيب ملف المدير */}
      <nav
        aria-label="أقسام ملف المريض"
        role="tablist"
        className="flex min-w-0 items-center gap-1.5 overflow-x-auto border-b border-slate-200 pb-2.5"
      >
        {tabs
          .filter((tab) => tab.visible)
          .map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={tab.testId}
                aria-selected={selected}
                aria-current={selected ? "page" : undefined}
                onClick={() => switchTab(tab.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-all ${
                  selected
                    ? "bg-navy-800 text-white shadow-xs"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-navy-50 hover:text-navy-900"
                }`}
              >
                <span aria-hidden="true">{tab.icon}</span>
                <span>{tab.label}</span>
                {tab.badge}
              </button>
            );
          })}
      </nav>

      {/* حراسة السحب الحي لصلاحية التبويب النشط أو إخفاء الوحدة من إعدادات المالك */}
      {activeTabRevoked ? (
        <section className={panel} role="alert" data-testid="reception-tab-revoked">
          <p className="text-sm font-black text-danger-900">تم سحب صلاحية هذا القسم</p>
          <p className="text-xs text-slate-600">
            لم يعد هذا القسم متاحًا ضمن صلاحيات حسابك الحالية. تم إخفاء بياناته فورًا.
          </p>
          <div>
            <button type="button" className={btnNavy} onClick={() => switchTab("summary")}>
              العودة إلى الملخص
            </button>
          </div>
        </section>
      ) : activeTabHiddenByOwner ? (
        <section className={panel} role="status" data-testid="reception-tab-module-hidden">
          <p className="text-sm font-black text-navy-900">تم إخفاء هذه الوحدة من واجهة حسابك</p>
          <p className="text-xs text-slate-600">
            أخفى المالك هذه الوحدة من واجهة حسابك عبر إعدادات «إظهار وإخفاء الوحدات».
          </p>
          <div>
            <button type="button" className={btnNavy} onClick={() => switchTab("summary")}>
              العودة إلى الملخص
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* 1. تبويب الملخص (Concept 1) */}
          {activeTab === "summary" && (
            <div className="space-y-4">
              {/* شريط التنبيهات التشغيلية */}
              {(dueTodayAlerts.length > 0 || hasReadyLabAlert) && (
                <div className="space-y-2" aria-label="تنبيهات تشغيلية">
                  {dueTodayAlerts.map((b) => (
                    <div
                      key={b.currency}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning-300 bg-warning-50 px-4 py-2.5 text-xs text-warning-900"
                    >
                      <p className="font-bold">
                        ⚠️ يوجد قسط مستحق اليوم بعملة {CURRENCY_LABEL[b.currency]}:{" "}
                        <strong className="font-black">
                          {formatMoney(b.scheduledDueMinor ?? 0, b.currency)}
                        </strong>
                      </p>
                      {canUseCollectModal ? (
                        <button
                          type="button"
                          className={btnSuccess}
                          onClick={() =>
                            openCollectModal({
                              currency: b.currency,
                              suggestedMinor: b.scheduledDueMinor,
                            })
                          }
                        >
                          تحصيل الآن
                        </button>
                      ) : showFinanceModule ? (
                        <button type="button" className={btnSecondary} onClick={() => switchTab("account")}>
                          عرض الحساب
                        </button>
                      ) : null}
                    </div>
                  ))}

                  {hasReadyLabAlert && summary.labSummary && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-info-300 bg-info-50 px-4 py-2.5 text-xs text-info-900">
                      <p className="font-bold">
                        🧪 يوجد {summary.labSummary.readyCount} عمل معمل جاهز ووصل إلى العيادة.
                      </p>
                      <button type="button" className={btnNavy} onClick={() => switchTab("lab")}>
                        عرض المعمل
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* شبكة Concept 1 ذات العمودين على الكمبيوتر */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* العمود الأيمن الرئيسي */}
                <div className="space-y-4 lg:col-span-7">
                  {(perms.canViewVisits || perms.canCreateVisits) && showTodayModule && (
                    <VisitJourneyTracker
                      openVisit={summary.openVisit ?? null}
                      hasTodayAppointment={hasTodayAppointment}
                      plannedVisitsCount={showAppointmentsModule ? summary.plannedVisitsCount : undefined}
                      canCreateVisits={perms.canCreateVisits}
                      startingVisit={startingVisit}
                      startVisitError={startVisitError}
                      onStartVisit={() => void startTodayVisitFromSummary()}
                      onOpenTodayTab={() => switchTab("today")}
                      onOpenAppointmentsTab={() => switchTab("appointments")}
                    />
                  )}

                  {perms.canViewAppointments && showAppointmentsModule && (
                    <UpcomingAppointmentsCard
                      appointments={summary.upcomingAppointments ?? []}
                      totalCount={summary.upcomingAppointmentsCount ?? 0}
                      canCreateAppointments={canUseBookingModal}
                      onOpenTab={() => switchTab("appointments")}
                      onBookNew={openBookingModal}
                    />
                  )}

                  {(summary.plannedVisitsCount ?? 0) > 0 &&
                    (perms.canViewVisits || perms.canCreateVisits || perms.canViewAppointments) &&
                    (showTodayModule || showAppointmentsModule) && (
                      <>
                        <ReceptionPlannedVisits
                          patient={{ id: patient.id, fullName: patient.fullName }}
                          showCheckInCard={false}
                          version={appointmentsVersion}
                          perms={perms}
                          refresh={refreshAll}
                          onForbidden={handleForbidden}
                        />
                        {perms.canViewAppointments && showAppointmentsModule && (
                          <PatientAppointmentsPanel key={appointmentsVersion} patientId={id} />
                        )}
                      </>
                    )}
                </div>

                {/* العمود الأيسر للملخص المالي واللوجستي */}
                <div className="space-y-4 lg:col-span-5">
                  {perms.canViewPatientPayments && showFinanceModule && summary.accountSummary && (
                    <AccountSummaryCard
                      patientId={id}
                      account={summary.accountSummary}
                      canCollect={canUseCollectModal}
                      onCollect={(currency, suggestedMinor) =>
                        openCollectModal({ currency, suggestedMinor })
                      }
                      onOpenAccountTab={() => switchTab("account")}
                    />
                  )}

                  <LabAndDocumentsCard
                    labSummary={summary.labSummary}
                    canViewLabOrders={perms.canViewLabOrders && showLabModule}
                    canUploadXrays={perms.canUploadXrays}
                    onOpenLabTab={() => switchTab("lab")}
                    onOpenDocumentsTab={() => switchTab("documents")}
                  />
                </div>
              </div>
            </div>
          )}

          {/* 2. تبويب زيارة اليوم */}
          {activeTab === "today" && ((canViewTodayTab && showTodayModule) || todayCollectPending) && (
            <div className="space-y-4">
              {effectiveCheckout === "invalid" ? (
                <p
                  role="alert"
                  className="rounded-xl border border-danger-300 bg-danger-50 p-3 text-xs font-bold text-danger-900"
                >
                  رقم زيارة التحصيل غير صالح.
                </p>
              ) : typeof effectiveCheckout === "number" ? (
                <TodayVisitTab
                  key={effectiveCheckout}
                  patientId={id}
                  patientName={patient.fullName}
                  summary={null}
                  visits={[]}
                  base={CLINIC_BASE_CURRENCY}
                  canCollect={liveCanCollectFromSummary && showFinanceModule}
                  canPrintOwnReceipts={liveCanPrintOwnFromSummary && showFinanceModule}
                  requestedCheckoutVisitId={effectiveCheckout}
                  currentVisitId={summary.openVisit?.id ?? null}
                  onVisitStarted={refreshAll}
                  onChanged={refreshAll}
                  preserveCheckoutOwner={todayCollectPending}
                  onCollectPendingChange={setTodayCollectPending}
                />
              ) : null}

              {effectiveCheckout === null &&
                canViewTodayTab &&
                showTodayModule &&
                (perms.canViewVisits || perms.canCreateVisits || perms.canViewAppointments) && (
                  <ReceptionPlannedVisits
                    patient={{ id: patient.id, fullName: patient.fullName }}
                    showCheckInCard
                    version={appointmentsVersion}
                    perms={perms}
                    refresh={refreshAll}
                    onForbidden={handleForbidden}
                  />
                )}
            </div>
          )}

          {/* 3. تبويب الحساب والتحصيل */}
          {activeTab === "account" && ((canViewAccountTab && showFinanceModule) || accountCollectPending) && (
            <ReceptionAccountTab
              patient={{ id: patient.id, fullName: patient.fullName }}
              ledgerVersion={ledgerVersion}
              perms={perms}
              showFinanceModule={showFinanceModule}
              onRegisterGuard={registerGuard}
              onMoneyChanged={() => setSummaryVersion((v) => v + 1)}
              onForbidden={handleForbidden}
              onCollectPendingChange={setAccountCollectPending}
              onCollectionAccessClosed={handleAccountAccessClosed}
              onPaymentConfirmedDuringRevoke={handleInFlightPaymentConfirmed}
            />
          )}

          {/* 4. تبويب المواعيد (كسلان) */}
          {activeTab === "appointments" && perms.canViewAppointments && showAppointmentsModule && (
            <div className="space-y-4">
              <PatientAppointmentsPanel key={appointmentsVersion} patientId={id} />
              <ReceptionPlannedVisits
                patient={{ id: patient.id, fullName: patient.fullName }}
                showCheckInCard={false}
                version={appointmentsVersion}
                perms={perms}
                refresh={refreshAll}
                onForbidden={handleForbidden}
              />
            </div>
          )}

          {/* 5. تبويب المعمل (كسلان) */}
          {activeTab === "lab" && perms.canViewLabOrders && showLabModule && (
            <section className={panel} aria-label="طلبات المعمل للمريض">
              <div className="border-b border-slate-100 pb-2">
                <h2 className="text-sm font-black text-navy-900">🧪 طلبات المعمل والتركيبات</h2>
                <p className="text-xs text-slate-500">متابعة لوجستية لحالات التسليم والاستلام فقط (بلا تكاليف).</p>
              </div>
              <PatientLabOrders patientId={id} patientName={patient.fullName} />
            </section>
          )}

          {/* 6. تبويب المستندات والأشعة (رفع فقط — لا يستدعي GET /documents أبدًا) */}
          {activeTab === "documents" && perms.canUploadXrays && (
            <ExternalUploadWorkspace id={id} onForbidden={handleForbidden} />
          )}
        </>
      )}

      {/* نافذة حجز موعد (مربوطة بوحدة المواعيد والصلاحيات الحية) */}
      {bookingModalOpen && (canUseBookingModal || bookingModalPending) && (
        <QuickAppointmentModal
          patientId={id}
          patientName={patient.fullName}
          isOpen
          accessBlocked={!canUseBookingModal}
          onPendingChange={setBookingModalPending}
          onClose={() => setBookingModalOpen(false)}
          onSuccess={() => {
            setBookingModalOpen(false);
            refreshAll();
          }}
        />
      )}

      {/* نافذة تحصيل دفعة سريعة (مربوطة بوحدة المالية والصلاحيات الحية مع حفظ المعاملة قيد التنفيذ) */}
      {collectModal.open && (canUseCollectModal || collectModalPending) && (
        <CollectPaymentModal
          patientId={id}
          patientName={patient.fullName}
          isOpen
          accessBlocked={!canUseCollectModal}
          onPendingChange={setCollectModalPending}
          canPrintOwnReceipts={liveCanPrintOwnFromSummary && showFinanceModule}
          suggestedCurrency={collectModal.currency ?? null}
          suggestedMinor={collectModal.suggestedMinor ?? null}
          onClose={() => setCollectModal({ open: false })}
          onSuccess={(paymentId) => {
            if (!canUseCollectModal) {
              handleInFlightPaymentConfirmed(paymentId);
            }
            setCollectModal({ open: false });
            refreshAll();
          }}
        />
      )}
    </main>
  );
}
