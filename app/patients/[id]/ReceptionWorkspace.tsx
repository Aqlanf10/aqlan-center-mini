"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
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
import { useSession, type SessionInfo } from "@/components/SessionProvider";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import type { CheckoutVisitRequest } from "@/lib/checkout-visit-request";
import { CLINIC_BASE_CURRENCY, CURRENCY_LABEL, formatMoney } from "@/lib/money";
import { toWhatsAppNumber } from "@/lib/reminders";

type Card = { id: number; fullName: string; phone: string | null; patientNumber: string };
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
  hasLiveEffective: boolean;
}

function readPerm(session: SessionInfo | null, key: string, fallback: boolean): boolean {
  if (session?.effectivePermissions && typeof session.effectivePermissions[key] === "boolean") {
    return session.effectivePermissions[key];
  }
  const legacy = session?.permissions as Record<string, unknown> | null | undefined;
  if (legacy && typeof legacy[key] === "boolean") return legacy[key] as boolean;
  return fallback;
}

function resolveReceptionPerms(
  session: SessionInfo | null,
  namePermission: boolean,
  editPatientPermission: boolean,
): ReceptionPerms {
  const hasLiveEffective = Boolean(session?.effectivePermissions);
  const canEditPatient =
    typeof session?.effectivePermissions?.canEditPatient === "boolean"
      ? session.effectivePermissions.canEditPatient
      : editPatientPermission;
  return {
    canViewPatients: readPerm(session, "canViewPatients", true),
    canEditPatient,
    canEditPatientName: readPerm(session, "canEditPatientName", namePermission),
    canViewAppointments: readPerm(session, "canViewAppointments", true),
    canCreateAppointments: readPerm(session, "canCreateAppointments", true),
    canEditAppointments: readPerm(session, "canEditAppointments", true),
    canViewVisits: readPerm(session, "canViewVisits", true),
    canCreateVisits: readPerm(session, "canCreateVisits", true),
    canViewPlans: readPerm(session, "canViewPlans", true),
    canViewLabOrders: readPerm(session, "canViewLabOrders", true),
    canUploadXrays: readPerm(session, "canUploadXrays", true),
    canViewPatientPayments: readPerm(session, "canViewPatientPayments", true),
    canViewInvoices: readPerm(session, "canViewInvoices", true),
    canCollectPayments: readPerm(session, "canCollectPayments", false),
    canPrintOwnReceipts: readPerm(session, "canPrintOwnReceipts", false),
    canCancelMistakenInvoices: readPerm(session, "canCancelMistakenInvoices", false),
    hasLiveEffective,
  };
}

const btnSecondary =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-900 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50";
const btnPrimary =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-brand-orange px-4 py-2 text-xs font-black text-navy-950 shadow-xs transition-colors hover:bg-orange-500 disabled:opacity-50";
const btnNavy =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-navy-800 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-navy-900 disabled:opacity-50";
const panel = "space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs";

function useReceptionRead<T extends { id: number }>(
  id: number,
  projection: string,
  version: number,
  keepMounted = false,
  enabled = true,
  onForbidden?: () => void,
) {
  const [result, setResult] = useState<{ version: number; data?: T; error?: string; forbidden?: boolean }>();
  const onForbiddenRef = useRef(onForbidden);
  useEffect(() => {
    onForbiddenRef.current = onForbidden;
  }, [onForbidden]);

  useEffect(() => {
    if (!enabled) {
      setResult(undefined);
      return;
    }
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
        if (!controller.signal.aborted) setResult({ version, data });
      } catch {
        if (!controller.signal.aborted) setResult({ version, error: "تعذّر التحقق من البيانات." });
      }
    }
    void load();
    return () => controller.abort();
  }, [id, projection, version, enabled]);
  if (!enabled) return undefined;
  return result?.version === version || (keepMounted && result?.data?.id === id) ? result : undefined;
}

function ExternalUpload({ id, onForbidden }: { id: number; onForbidden?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setNotice("");
    setIsError(false);
    try {
      const response = await fetch(`/api/patients/${id}/documents`, { method: "POST", body: new FormData(form) });
      if (!response.ok) {
        if (response.status === 403) onForbidden?.();
        const body = await response.json().catch(() => null);
        setIsError(true);
        setNotice(body?.message ?? "تعذّر رفع المستند.");
        return;
      }
      form.reset();
      setIsError(false);
      setNotice("رُفع المستند إلى ملف المريض.");
    } catch {
      setIsError(true);
      setNotice("تعذّر تأكيد الرفع. تحقق قبل تكرار المحاولة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form id="reception-external-upload" className={panel} onSubmit={submit}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-sm font-black text-navy-900">🗂️ رفع مستند خارجي</h2>
          <p className="text-xs text-slate-500">
            يُحفظ المستند مباشرةً في ملف المريض ليطلع عليه الطبيب المعالج (لا تُعرض الأشعة السريرية في شاشة الاستقبال).
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>نوع المستند</span>
          <select
            name="kind"
            className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
          >
            <option value="xray">أشعة خارجية</option>
            <option value="report">تقرير خارجي</option>
            <option value="other">مستند آخر</option>
          </select>
        </label>
        <label className="block space-y-1 text-xs font-bold text-slate-700">
          <span>اختيار الملف</span>
          <input
            required
            type="file"
            name="file"
            accept=".jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.pdf,image/*,application/pdf"
            className="block min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 file:me-2 file:rounded-lg file:border-0 file:bg-navy-800 file:px-3 file:py-1 file:text-xs file:font-bold file:text-white"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button className={btnNavy} disabled={busy}>
          {busy ? "جارٍ الرفع…" : "رفع المستند"}
        </button>
        {notice && (
          <p
            role="status"
            className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
              isError ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"
            }`}
          >
            {notice}
          </p>
        )}
      </div>
    </form>
  );
}

function PatientMoney({
  patient,
  checkout,
  ledgerVersion,
  accountTab,
  perms,
  onOpenVisitId,
  onForbidden,
}: {
  accountTab: boolean;
  patient: Card;
  checkout: CheckoutVisitRequest;
  ledgerVersion: number;
  perms: ReceptionPerms;
  onOpenVisitId?: (visitId: number | null) => void;
  onForbidden?: () => void;
}) {
  const [version, setVersion] = useState(0);
  const [choice, setChoice] = useState("");
  const [receipt, setReceipt] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  const permSignature = JSON.stringify([
    perms.canViewPatientPayments,
    perms.canViewInvoices,
    perms.canCollectPayments,
    perms.canPrintOwnReceipts,
    perms.canCancelMistakenInvoices,
  ]);
  const prevPermSigRef = useRef(permSignature);
  useEffect(() => {
    if (prevPermSigRef.current !== permSignature) {
      prevPermSigRef.current = permSignature;
      setVersion((value) => value + 1);
    }
  }, [permSignature]);

  const response = useReceptionRead<Money>(
    patient.id,
    "reception-money",
    version + ledgerVersion,
    false,
    perms.canViewPatientPayments,
    onForbidden,
  );
  const money = response?.data;

  const liveCanCollect = Boolean(
    money && (perms.hasLiveEffective ? perms.canCollectPayments && money.canCollect : money.canCollect),
  );
  const liveCanPrintOwn = Boolean(
    money && (perms.hasLiveEffective ? perms.canPrintOwnReceipts && money.canPrintOwnReceipts : money.canPrintOwnReceipts),
  );
  const liveCanCancelMistaken = Boolean(
    money &&
      (perms.hasLiveEffective
        ? perms.canCancelMistakenInvoices && money.canCancelMistakenInvoices
        : money.canCancelMistakenInvoices),
  );

  useEffect(() => {
    if (!liveCanCollect && open) {
      setOpen(false);
    }
  }, [liveCanCollect, open]);

  useEffect(() => {
    if (money && onOpenVisitId) {
      onOpenVisitId(money.openVisitId);
    }
  }, [money, onOpenVisitId]);

  function refresh() {
    setOpen(false);
    setChoice("");
    setVersion((value) => value + 1);
  }

  if (!perms.canViewPatientPayments) {
    return (
      <section className={panel} aria-label="الرصيد الفردي">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-navy-900">حساب المريض</h2>
            <p className="mt-1 text-xs font-semibold text-slate-600">
              صلاحية الاطلاع على حساب ودفعات المريض غير مفعّلة لهذا الحساب.
            </p>
          </div>
          {!accountTab && (perms.canViewInvoices || perms.canViewPlans) && (
            <a href={`/patients/${patient.id}?tab=account`} className={btnNavy}>
              فتح فواتير المريض واتفاقاته
            </a>
          )}
        </div>
      </section>
    );
  }

  if (!money) {
    return (
      <section className={panel} aria-label="الرصيد الفردي">
        {response?.error ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
            <p role="alert" className="text-xs font-bold text-rose-900">
              {response.forbidden ? response.error : "تعذّر التحقق من الرصيد."}
            </p>
            {!response.forbidden && (
              <button className={btnSecondary} onClick={refresh}>
                إعادة تحميل الرصيد
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs font-semibold text-slate-500">جارٍ تحميل الرصيد…</p>
        )}
      </section>
    );
  }

  const invoice = money.targets.invoices.find((item) => choice === `invoice-${item.id}`);
  const plan = money.targets.plans.find((item) => choice === `plan-${item.id}`);
  const opening = money.targets.openings.find((currency) => choice === `opening-${currency}`);

  return (
    <section className={panel} aria-label="الرصيد الفردي">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-base font-black text-navy-900">حساب المريض</h2>
          <p className="text-xs text-slate-500">الأرصدة الفردية بعملاتها الأصلية، الفواتير، الدفعات، والأقساط المستحقة.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {perms.canViewPatientPayments && (
            <a
              href={`/print/statement/${patient.id}`}
              target="_blank"
              rel="noopener"
              className={btnSecondary}
            >
              🖨️ طباعة كشف حساب
            </a>
          )}
          {!accountTab && (perms.canViewInvoices || perms.canViewPlans || perms.canViewPatientPayments) && (
            <a href={`/patients/${patient.id}?tab=account`} className={btnNavy}>
              فتح فواتير المريض واتفاقاته
            </a>
          )}
        </div>
      </div>

      {/* بطاقات الرصيد بالعملات الثلاث */}
      <div className="grid gap-3 sm:grid-cols-3">
        {money.balances.map((row) => {
          const hasDue = row.dueMinor > 0;
          const isCredit = row.dueMinor < 0;
          return (
            <div
              key={row.currency}
              className={`rounded-xl border p-3.5 ${
                hasDue
                  ? "border-amber-200 bg-amber-50/50"
                  : isCredit
                    ? "border-emerald-200 bg-emerald-50/50"
                    : "border-slate-200 bg-slate-50/70"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-black text-navy-900">{CURRENCY_LABEL[row.currency]}</strong>
                <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600 border border-slate-200">
                  {row.currency}
                </span>
              </div>
              <p className="mt-2 text-xs text-slate-600">
                {isCredit ? "رصيد دائن" : "المتبقي على الحساب"}:{" "}
                <strong className={`text-sm font-black ${hasDue ? "text-amber-900" : isCredit ? "text-emerald-800" : "text-navy-900"}`}>
                  {formatMoney(Math.abs(row.dueMinor), row.currency)}
                </strong>
              </p>
              <div className="mt-1.5 space-y-0.5 border-t border-slate-200/70 pt-1.5 text-[11px] text-slate-600">
                <p>صافي المدفوع بعملة الحساب: {formatMoney(row.paidMinor, row.currency)}</p>
                <p>
                  المطلوب الآن من ترتيبات السداد:{" "}
                  <strong className="text-navy-900">
                    {row.scheduledDueMinor === null ? "يحتاج مراجعة" : formatMoney(row.scheduledDueMinor, row.currency)}
                  </strong>
                </p>
                {row.otherMinor > 0 && <p>رصيد خارج جدول السداد: {formatMoney(row.otherMinor, row.currency)}</p>}
              </div>
            </div>
          );
        })}
      </div>

      {/* الاتفاقات والأقساط */}
      {perms.canViewPlans && money.agreements.length > 0 && (
        <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <h3 className="text-xs font-black text-navy-900">الاتفاقات والأقساط</h3>
          {money.agreements.map((a) => (
            <div key={a.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
              <p className="font-semibold text-navy-900">
                اتفاق #{a.id} · المتفق عليه {formatMoney(a.totalMinor, a.currency)} · المدفوع{" "}
                {a.paidMinor === null ? "غير متحقق" : formatMoney(a.paidMinor, a.currency)}
                {" · "}المتبقي {a.remainingMinor === null ? "غير متحقق" : formatMoney(a.remainingMinor, a.currency)}
                {" · "}قسط الاتفاق المستحق اليوم{" "}
                <strong className="text-amber-900">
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

      {/* الفواتير والسندات */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {perms.canViewInvoices && (
          <details className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
            <summary className="cursor-pointer text-xs font-black text-navy-900">
              الفواتير ({money.invoices.length})
            </summary>
            <div className="mt-2.5 space-y-2">
              {money.invoices.length === 0 && <p className="text-xs text-slate-500">لا توجد فواتير مسجّلة.</p>}
              {money.invoices.map((i) => (
                <div
                  key={i.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                >
                  <p className="font-semibold text-navy-900">
                    <bdi>{i.number}</bdi> · {i.createdAt.slice(0, 10)} · {formatMoney(i.netMinor, i.currency)} ·{" "}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        i.status === "cancelled"
                          ? "bg-rose-100 text-rose-800"
                          : i.status === "paid"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {i.status === "cancelled" ? "ملغاة" : i.status === "paid" ? "مسددة" : "مفتوحة"}
                    </span>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={`/print/invoice/${i.id}`}
                      target="_blank"
                      rel="noopener"
                      className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-navy-800 hover:bg-slate-50"
                    >
                      طباعة الفاتورة
                    </a>
                    {!accountTab && liveCanCancelMistaken && i.status !== "cancelled" ? (
                      <InvoiceCancellation
                        invoiceId={i.id}
                        invoiceNumber={i.number}
                        onDone={() => refresh()}
                        onPermissionDenied={() => {
                          onForbidden?.();
                          refresh();
                        }}
                      />
                    ) : null}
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

      {/* حالة صلاحية التحصيل ورابط السند المحصّل حديثًا */}
      {!liveCanCollect && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
          صلاحية التحصيل غير مفعّلة لهذا الموظف.
        </p>
      )}
      {receipt && liveCanPrintOwn && money.receipts.some((r) => r.id === receipt && r.canPrint) && (
        <a
          role="status"
          className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 underline"
          target="_blank"
          rel="noopener"
          href={`/print/receipt/${receipt}?patientId=${patient.id}`}
        >
          تم التحصيل · طباعة سند القبض
        </a>
      )}

      {/* تحصيل القسط المستحق من جدول السداد */}
      {!accountTab && checkout === null && money.schedules.length > 0 && (
        <PatientLedger
          patientId={patient.id}
          receptionSchedules
          receptionCanCollect={liveCanCollect}
          receptionCanPrintOwnReceipts={liveCanPrintOwn}
          onClinicalChange={refresh}
        />
      )}

      {/* شبّاك التحصيل المباشر أو شبّاك ما بعد الزيارة المحددة */}
      {checkout === "invalid" ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold text-rose-900">
          رقم زيارة التحصيل غير صالح.
        </p>
      ) : typeof checkout === "number" ? (
        <TodayVisitTab
          key={checkout}
          patientId={patient.id}
          patientName={patient.fullName}
          summary={null}
          visits={[]}
          base={CLINIC_BASE_CURRENCY}
          canCollect={liveCanCollect}
          canPrintOwnReceipts={liveCanPrintOwn}
          requestedCheckoutVisitId={checkout}
          currentVisitId={money.openVisitId}
          onVisitStarted={refresh}
          onChanged={refresh}
        />
      ) : (
        liveCanCollect && (
          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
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
              className="inline-flex min-h-10 items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 text-xs font-black text-white shadow-xs transition-colors hover:bg-emerald-800 disabled:opacity-50"
              disabled={!choice}
              onClick={() => setOpen(true)}
            >
              تحصيل دفعة
            </button>
            <CollectPaymentModal
              patientId={patient.id}
              patientName={patient.fullName}
              isOpen={open}
              canPrintOwnReceipts={liveCanPrintOwn}
              onClose={() => setOpen(false)}
              onSuccess={(id) => {
                setReceipt(id);
                refresh();
              }}
              presetInvoice={invoice && { id: invoice.id, baseCurrency: invoice.currency }}
              presetPlanId={plan?.id}
              presetOpeningCurrency={opening}
              suggestedCurrency={plan?.currency}
              suggestedMinor={plan?.dueNowMinor}
            />
          </div>
        )
      )}
    </section>
  );
}

function ReceptionPlannedVisits({
  patient,
  todayTab,
  version,
  perms,
  refresh,
  onForbidden,
}: {
  patient: Card;
  todayTab: boolean;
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
    if (!perms.canCreateVisits || sending.current || bookings?.version !== version || bookings.data?.openVisitId !== null) return;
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
      setError("تعذّر تأكيد تسجيل الزيارة.");
    } finally {
      refresh();
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {todayTab && (perms.canViewVisits || perms.canCreateVisits) && (
        <section className={panel} aria-label="زيارة اليوم">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-navy-900">🪑 زيارة اليوم</h2>
              <p className="text-xs text-slate-500">تسجيل حضور المريض وإدخاله إلى قائمة انتظار اليوم.</p>
            </div>
            {bookings?.data &&
              (bookings.data.openVisitId !== null ? (
                <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">
                  تم تسجيل المريض في زيارة اليوم رقم {bookings.data.openVisitId}.
                </p>
              ) : perms.canCreateVisits ? (
                <button
                  className={btnPrimary}
                  disabled={busy || bookings.version !== version}
                  onClick={startVisit}
                >
                  {busy ? "جارٍ التسجيل…" : "بدء زيارة اليوم"}
                </button>
              ) : (
                <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                  لا توجد زيارة مفتوحة اليوم، وصلاحية فتح زيارة جديدة غير مفعّلة لهذا الحساب.
                </p>
              ))}
          </div>
          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs font-bold text-rose-900">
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
        <button className={btnSecondary} onClick={refresh}>
          إعادة تحميل الجلسات المخططة
        </button>
      )}
    </>
  );
}

function ReceptionContactEditor({
  patient,
  onSaved,
  onForbidden,
}: {
  patient: Card;
  onSaved: () => void;
  onForbidden?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState(patient.phone ?? "");
  const [address, setAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    if (!editing) {
      setPhone(patient.phone ?? "");
      setAddress("");
    }
  }, [patient.id, patient.phone, editing]);

  function open() {
    setPhone(patient.phone ?? "");
    setAddress("");
    setNotice("");
    setIsError(false);
    setEditing(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const nextPhone = phone.trim();
    const nextAddress = address.trim();
    const payload: Record<string, string> = {};
    if (nextPhone !== (patient.phone ?? "").trim()) payload.phone = nextPhone;
    if (nextAddress) payload.address = nextAddress;
    if (!Object.keys(payload).length) {
      setEditing(false);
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
      setEditing(false);
      setIsError(false);
      setNotice("حُفظت بيانات التواصل الإدارية.");
      onSaved();
    } catch {
      setIsError(true);
      setNotice("تعذّر تأكيد الحفظ. أعد تحميل الملف قبل تكرار المحاولة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="تعديل بيانات التواصل الإدارية" className="space-y-2">
      {!editing && (
        <button
          type="button"
          data-testid="reception-edit-contact-btn"
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold text-navy-800 hover:bg-slate-50"
          onClick={open}
        >
          تعديل بيانات التواصل الإدارية
        </button>
      )}
      {editing && (
        <form className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3" onSubmit={save}>
          <p className="text-[11px] font-semibold text-slate-600">
            الهاتف والعنوان والبيانات الإدارية فقط — الاسم له صلاحية مستقلة، والسجل الطبي والتنبيه السريري محجوبان دائمًا.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block space-y-1 text-xs font-bold text-slate-700">
              <span>رقم الهاتف</span>
              <input
                type="text"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={busy}
                maxLength={32}
                className="block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-navy-900"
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
                className="block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-navy-900"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnNavy} disabled={busy}>
              {busy ? "جارٍ الحفظ…" : "حفظ بيانات التواصل"}
            </button>
            <button
              type="button"
              className={btnSecondary}
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setNotice("");
                setIsError(false);
              }}
            >
              إلغاء
            </button>
          </div>
        </form>
      )}
      {notice && (
        <p
          role="status"
          className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
            isError ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"
          }`}
        >
          {notice}
        </p>
      )}
    </section>
  );
}

export function ReceptionWorkspace({
  id,
  checkout,
  accountTab,
  todayTab,
  namePermission,
  canEditPatient = false,
}: {
  namePermission: boolean;
  canEditPatient?: boolean;
  todayTab: boolean;
  id: number;
  checkout: CheckoutVisitRequest;
  accountTab: boolean;
}) {
  const session = useSession();
  const perms = resolveReceptionPerms(session, namePermission, canEditPatient);
  const [version, setVersion] = useState(0);
  const [booking, setBooking] = useState(false);
  const [copiedNumber, setCopiedNumber] = useState(false);
  const [openVisitId, setOpenVisitId] = useState<number | null>(null);
  const [labOpen, setLabOpen] = useState(false);
  const accountGuard = useRef<(() => boolean) | null>(null);
  const registerGuard = useCallback((guard: () => boolean) => {
    accountGuard.current = guard;
    return () => {
      if (accountGuard.current === guard) accountGuard.current = null;
    };
  }, []);
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const [appointmentsVersion, setAppointmentsVersion] = useState(0);

  const handleForbidden = useCallback(() => {
    notifyStaffAccessUpdated();
  }, []);

  function bookingChanged() {
    setAppointmentsVersion((value) => value + 1);
    setLedgerVersion((value) => value + 1);
  }

  useEffect(() => {
    if (!perms.canCreateAppointments && booking) setBooking(false);
  }, [perms.canCreateAppointments, booking]);

  useEffect(() => {
    if (!perms.canViewLabOrders && labOpen) setLabOpen(false);
  }, [perms.canViewLabOrders, labOpen]);

  const response = useReceptionRead<Card>(
    id,
    "reception",
    version,
    false,
    perms.canViewPatients,
    handleForbidden,
  );
  const patient = response?.data;

  if (!perms.canViewPatients) {
    return (
      <main data-testid="patient-workspace" className="mx-auto max-w-5xl p-4" dir="rtl">
        <div className={panel}>
          <p role="alert" className="text-sm font-bold text-rose-900">
            صلاحية عرض ملفات المرضى غير مفعّلة لهذا الحساب.
          </p>
        </div>
      </main>
    );
  }

  if (!patient) {
    return (
      <main className="mx-auto max-w-5xl p-4" dir="rtl">
        <div className={panel}>
          {response?.error ? (
            <div className="space-y-3">
              <p role="alert" className="text-sm font-bold text-rose-900">
                {response.forbidden ? response.error : "تعذّر فتح ملف الاستقبال."}
              </p>
              <div className="flex flex-wrap gap-2">
                {!response.forbidden && (
                  <button className={btnNavy} onClick={() => setVersion((value) => value + 1)}>
                    إعادة المحاولة
                  </button>
                )}
                <a href="/patients" className={btnSecondary}>
                  دليل المرضى
                </a>
              </div>
            </div>
          ) : (
            <p className="text-sm font-semibold text-slate-600">جارٍ تحميل ملف الاستقبال…</p>
          )}
        </div>
      </main>
    );
  }

  const initials = patient.fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("");
  const waNumber = patient.phone ? toWhatsAppNumber(patient.phone) : null;
  const activeTab = accountTab ? "account" : todayTab ? "today" : "summary";
  const canViewAccountTab =
    perms.canViewPatientPayments || perms.canViewInvoices || perms.canCollectPayments || perms.canViewPlans;
  const canViewTodayTab = checkout === null && (perms.canViewVisits || perms.canCreateVisits);

  const copyPatientNumber = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(patient.patientNumber);
      setCopiedNumber(true);
      setTimeout(() => setCopiedNumber(false), 2000);
    }
  };

  return (
    <main data-testid="patient-workspace" dir="rtl" className="mx-auto max-w-5xl space-y-4 p-4 pb-24 lg:pb-8">
      {/* رأس ملف المريض المألوف (ببيانات الاستقبال المصرّح بها فقط) */}
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5 text-xs">
          <a className="font-bold text-slate-600 hover:text-navy-900 hover:underline" href="/patients">
            → دليل المرضى والتسجيل
          </a>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`/print/patient-card/${id}`}
              target="_blank"
              rel="noopener"
              className="rounded-lg border border-slate-200 px-2.5 py-1 font-bold text-slate-700 hover:bg-slate-50"
            >
              🪪 بطاقة المريض
            </a>
            {perms.canViewAppointments && (
              <a
                href="/ortho"
                className="rounded-lg border border-slate-200 px-2.5 py-1 font-bold text-slate-700 hover:bg-slate-50"
              >
                📐 متابعة التقويم
              </a>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-navy-800 to-brand-blue text-lg font-black text-white shadow-sm">
              {initials || "م"}
            </div>
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="break-words text-xl font-black leading-tight text-navy-900">
                  {patient.fullName}
                </h1>
                <button
                  type="button"
                  onClick={copyPatientNumber}
                  title="نسخ رقم الملف"
                  className="inline-flex items-center gap-1 rounded-lg bg-navy-50 px-2.5 py-0.5 text-xs font-extrabold text-navy-800 hover:bg-navy-100"
                >
                  <span>رقم الملف</span>
                  <bdi>#{patient.patientNumber}</bdi>
                </button>
                {copiedNumber && <span className="text-[11px] font-bold text-emerald-700">تم النسخ ✓</span>}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                {patient.phone && (
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                    الهاتف <bdi dir="ltr">{patient.phone}</bdi>
                  </span>
                )}
                {waNumber && (
                  <a
                    href={`https://wa.me/${waNumber}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100"
                  >
                    واتساب
                  </a>
                )}
              </div>

              {/* The editors check independent live permissions: canEditPatientName (name only) vs canEditPatient (contact/admin only). */}
              {perms.canEditPatientName && (
                <div className="pt-1">
                  <ReceptionNameEditor patient={patient} onSaved={() => setVersion((value) => value + 1)} />
                </div>
              )}
              {perms.canEditPatient && (
                <div className="pt-1">
                  <ReceptionContactEditor
                    patient={patient}
                    onSaved={() => setVersion((value) => value + 1)}
                    onForbidden={handleForbidden}
                  />
                </div>
              )}
            </div>
          </div>

          {perms.canCreateAppointments && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnPrimary} onClick={() => setBooking(true)}>
                حجز موعد
              </button>
            </div>
          )}
        </div>
      </header>

      {/* شريط تبويبات ملف المريض المألوف (مرتبط بالصلاحيات الحية للموظف) */}
      <nav
        aria-label="أقسام ملف المريض"
        className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2.5"
      >
        <a
          href={`/patients/${id}?tab=summary`}
          data-testid="patient-tab-summary"
          aria-current={activeTab === "summary" && !labOpen ? "page" : undefined}
          onClick={(event) => {
            if (accountGuard.current?.() === false) {
              event.preventDefault();
              return;
            }
            setLabOpen(false);
          }}
          className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-all ${
            activeTab === "summary" && !labOpen
              ? "bg-navy-800 text-white shadow-xs"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          📊 ملخص المريض
        </a>

        {canViewTodayTab && (
          <a
            data-testid="patient-tab-today"
            href={`/patients/${id}?tab=today`}
            aria-current={activeTab === "today" && !labOpen ? "page" : undefined}
            onClick={(event) => {
              if (accountGuard.current?.() === false) {
                event.preventDefault();
                return;
              }
              setLabOpen(false);
            }}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-all ${
              activeTab === "today" && !labOpen
                ? "bg-navy-800 text-white shadow-xs"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            🪑 زيارة اليوم{openVisitId !== null ? " ●" : ""}
          </a>
        )}

        {canViewAccountTab && (
          <a
            data-testid="patient-tab-account"
            href={`/patients/${id}?tab=account`}
            aria-current={activeTab === "account" && !labOpen ? "page" : undefined}
            onClick={(event) => {
              if (accountGuard.current?.() === false) {
                event.preventDefault();
                return;
              }
              setLabOpen(false);
            }}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-all ${
              activeTab === "account" && !labOpen
                ? "bg-navy-800 text-white shadow-xs"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            💳 الحساب والفواتير
          </a>
        )}

        {perms.canViewLabOrders && (
          <button
            type="button"
            data-testid="patient-tab-lab"
            aria-pressed={labOpen}
            onClick={() => setLabOpen((prev) => !prev)}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-all ${
              labOpen
                ? "bg-navy-800 text-white shadow-xs"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            🧪 المعمل
          </button>
        )}

        {perms.canUploadXrays && (
          <a
            href="#reception-external-upload"
            data-testid="patient-tab-documents"
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 transition-all hover:bg-slate-100"
          >
            🗂️ المستندات الخارجية
          </a>
        )}
      </nav>

      {/* قسم المعمل (يُحمّل عند النقر فقط؛ الخادم يحجب التكاليف تلقائيًا عن الاستقبال) */}
      {labOpen && perms.canViewLabOrders && (
        <section className={panel} aria-label="طلبات المعمل للمريض">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
            <h2 className="text-sm font-black text-navy-900">🧪 طلبات المعمل والتركيبات</h2>
            <button type="button" onClick={() => setLabOpen(false)} className="text-xs font-bold text-slate-500 hover:text-navy-900">
              إغلاق القسم
            </button>
          </div>
          <PatientLabOrders patientId={id} patientName={patient.fullName} />
        </section>
      )}

      {/* حساب المريض والتحصيل والأقساط وشبّاك الخروج */}
      <PatientMoney
        accountTab={accountTab}
        patient={patient}
        checkout={checkout}
        ledgerVersion={ledgerVersion}
        perms={perms}
        onOpenVisitId={setOpenVisitId}
        onForbidden={handleForbidden}
      />

      {/* سجل الفواتير والاتفاقات الكامل عند فتح تبويب الحساب */}
      {accountTab && checkout === null && (
        canViewAccountTab ? (
          <PatientLedger
            patientId={id}
            bookingVersion={appointmentsVersion}
            onNavigationGuardChange={registerGuard}
            onClinicalChange={() => setLedgerVersion((value) => value + 1)}
          />
        ) : (
          <section className={panel} aria-label="الحساب والفواتير">
            <p role="alert" className="text-xs font-bold text-rose-900">
              صلاحية الاطلاع على فواتير وحساب المريض غير مفعّلة لهذا الحساب.
            </p>
          </section>
        )
      )}

      {/* مواعيد المريض وإعادة الجدولة والتأكيد (مرتبطة بصلاحية عرض المواعيد) */}
      {perms.canViewAppointments && (
        <PatientAppointmentsPanel key={appointmentsVersion} patientId={id} />
      )}

      {/* زيارة اليوم والانتظار والجلسات المخططة */}
      {checkout === null && !accountTab && (perms.canViewVisits || perms.canCreateVisits || perms.canViewAppointments) && (
        <ReceptionPlannedVisits
          patient={patient}
          todayTab={todayTab}
          version={appointmentsVersion}
          perms={perms}
          refresh={bookingChanged}
          onForbidden={handleForbidden}
        />
      )}

      {/* رفع المستندات الخارجية (كتابة فقط بلا معرض سريري — مرتبط بصلاحية رفع الأشعة والمستندات) */}
      {perms.canUploadXrays && <ExternalUpload id={id} onForbidden={handleForbidden} />}

      {booking && perms.canCreateAppointments && (
        <QuickAppointmentModal
          patientId={id}
          patientName={patient.fullName}
          isOpen
          onClose={() => setBooking(false)}
          onSuccess={() => {
            setBooking(false);
            bookingChanged();
          }}
        />
      )}
    </main>
  );
}
