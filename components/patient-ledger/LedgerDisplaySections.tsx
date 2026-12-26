"use client";

import type { ReactNode } from "react";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { CURRENCY_LABEL, balanceText, formatMoney, invoiceNet, type Currency } from "@/lib/money";
import { canHandleMoney, canViewMoney } from "@/lib/roles";
import { formatClinicDate } from "@/lib/clinic-clock";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { friendlyDateLong } from "@/lib/reminders";
import { PLAN_STATUS_LABEL } from "@/lib/plans";
import { receiptProvenanceFor } from "@/lib/receipt-provenance";
import type { SessionInfo } from "../SessionProvider";
import { OwnerRecordActionMenu } from "../owner/OwnerRecordActionMenu";
import { InvoiceCancellation } from "../InvoiceCancellation";
import { InvoiceArchiveList } from "../InvoiceArchive";
import { ReceiptCorrection, ReceiptCorrectionTrigger } from "../ReceiptCorrection";
import { ReceiptProvenance } from "../ReceiptProvenance";
import { InvoiceSettlementStatus } from "./InvoiceSettlementStatus";
import type { Invoice, Ledger } from "./patientLedgerTypes";
import { activeBalances } from "./patientLedgerValidation";

export function renderBalanceCardsSection(ledger: Ledger) {
  return (
    /* (TD-05) رصيدٌ لكل عملة ذات نشاط: عملةٌ واحدة تُعرض كما كان دائمًا،
       وعملات اتفاقٍ متعددة تُعرض كلٌّ ببطاقتها الموسومة — لا رقمٌ واحد يمزجها. */
    <>
      {ledger.insurance && ledger.insurance.creditBalanceAlerts.length > 0 ? (
        <div
          role="alert"
          data-testid="insurance-credit-balance-alert"
          className="mb-3 rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-extrabold">تنبيه رصيد دائن للمريض بعد اعتماد موافقة التأمين</p>
              {ledger.insurance.creditBalanceAlerts.map((alert) => (
                <p key={alert.invoiceId} className="leading-5">
                  الفاتورة <span className="font-bold">{alert.invoiceNumber}</span>: دفع المريض{" "}
                  <span className="font-bold tabular-nums">{formatMoney(alert.patientPaidMinor, alert.currency)}</span>{" "}
                  بينما حصته بعد موافقة التأمين{" "}
                  <span className="font-bold tabular-nums">{formatMoney(alert.patientShareMinor, alert.currency)}</span>{" "}
                  — يوجد رصيد دائن للمريض بمبلغ{" "}
                  <span className="font-extrabold tabular-nums">{formatMoney(alert.creditMinor, alert.currency)}</span>{" "}
                  يستدعي التسوية أو إصدار سند مرتجع موثّق دون تعديل السندات السابقة.
                </p>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {activeBalances(ledger).map(({ currency, bucket }) => {
        const approvedInsuranceMinor = ledger.insurance?.byCurrency?.[currency]?.approvedMinor ?? 0;
        const insurerRemainingMinor = ledger.insurance?.byCurrency?.[currency]?.insurerRemainingMinor ?? 0;
        return (
          <div key={currency} data-testid="account-canonical-balance" data-currency={currency} className={`mb-3 rounded-2xl border-2 p-4 text-center ${
            bucket.dueMinor > 0 ? "border-amber-300 bg-amber-50"
              : bucket.dueMinor < 0 ? "border-brand-blue bg-white"
              : "border-emerald-300 bg-emerald-50"
          }`}>
            <p className="text-xl font-extrabold tabular-nums">
              {bucket.dueMinor === 0 ? "المستحق الحالي مسدّد" : balanceText(bucket, currency)}
              {activeBalances(ledger).length > 1 ? (
                <span className="mr-2 rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                  {CURRENCY_LABEL[currency]}
                </span>
              ) : null}
            </p>
            <p className="mt-1 text-[11px] font-bold text-slate-500 tabular-nums">
              مفوتر {formatMoney(bucket.billedMinor, currency)}
              {approvedInsuranceMinor > 0 ? ` · موافقة تأمين ${formatMoney(approvedInsuranceMinor, currency)}` : ""}
              {" · "}{approvedInsuranceMinor > 0 ? "محصّل من المريض" : "محصّل"} {formatMoney(bucket.collectedMinor, currency)}
              {bucket.openingMinor > 0
                ? ` · رصيد افتتاحي ${formatMoney(bucket.openingMinor, currency)}`
                : ""}
            </p>
            {approvedInsuranceMinor > 0 ? (
              <p className="mt-1 text-[11px] font-bold text-sky-900 tabular-nums">
                المطلوب من المريض الآن:{" "}
                {bucket.dueMinor > 0
                  ? formatMoney(bucket.dueMinor, currency)
                  : bucket.dueMinor < 0
                    ? `رصيد دائن للمريض ${formatMoney(-bucket.dueMinor, currency)}`
                    : "لا يوجد متبقٍ على المريض"}
                {" · "}المتبقي في ذمة التأمين: {formatMoney(insurerRemainingMinor, currency)}
              </p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

export function renderTreatmentPlansSection(ledger: Ledger, base: Currency, accountDetails: ReactNode) {
  return (
    <details className="mb-4 rounded-xl border border-slate-200 p-3" aria-label="تفاصيل العلاج والخطط" data-testid="account-treatment-details">
      <summary className="min-h-11 cursor-pointer text-sm font-bold">تفاصيل العلاج والخطط ({ledger.plans.length}) — ليست رصيد الحساب</summary>
      {accountDetails}
      <ul className="space-y-2">
        {ledger.plans.map((plan) => {
          const ordinary = plan.legacy ? plan.ordinaryItemsProgress : plan.items;
          return (
          <li key={plan.id} className={`rounded-2xl border p-3 ${
            plan.status === "active" ? "border-slate-200 bg-white" : "border-slate-200 bg-slate-50 opacity-70"
          }`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-extrabold">{plan.title}</span>
              <span className="flex items-center gap-1.5">
                {plan.legacy ? (
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-800">حالة بدأت قبل النظام</span>
                ) : null}
                {!plan.consented ? (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">مسوّدة</span>
                ) : null}
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
                  {PLAN_STATUS_LABEL[plan.status]}
                </span>
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-center text-xs">
              <div className="rounded-lg bg-slate-50 px-1.5 py-1.5">
                <p className="font-extrabold">{formatMoney(plan.currentAgreement?.totalMinor ?? plan.totalMinor, plan.baseCurrency ?? base)}</p>
                <p className="text-[10px] text-slate-500">{plan.currentAgreement ? "إجمالي الاتفاق المالي الحالي" : plan.agreementReviewRequired ? "قيمة الخطة المسجلة؛ الرصيد الحالي غير متاح" : plan.legacy ? "قيمة الخطة المتضمنة للتاريخ (ليست دَينًا)" : "قيمة العمل المتفق عليه (ليست رصيد الحساب)"}</p>
              </div>
              {plan.currentAgreement || plan.installments ? (
                <>
                  <div className="rounded-lg bg-emerald-50 px-1.5 py-1.5">
                    <p className="font-extrabold text-emerald-800">{formatMoney(plan.currentAgreement?.paidMinor ?? plan.installments!.paidMinor, plan.baseCurrency ?? base)}</p>
                    <p className="text-[10px] text-emerald-700">المسدّد</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-1.5 py-1.5">
                    <p className="font-extrabold">{formatMoney(plan.currentAgreement?.remainingMinor ?? plan.installments!.remainingMinor, plan.baseCurrency ?? base)}</p>
                    <p className="text-[10px] text-slate-500">باقي الاتفاق (ليس المستحق الحالي)</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-lg bg-emerald-50 px-1.5 py-1.5">
                    <p className="font-extrabold text-emerald-800">{ordinary ? formatMoney(ordinary.doneMinor, plan.baseCurrency ?? base) : "غير متاح"}</p>
                    <p className="text-[10px] text-emerald-700">{plan.legacy ? "أُنجز من البنود الأخرى" : "أُنجز"}</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-1.5 py-1.5">
                    <p className="font-extrabold">{ordinary ? formatMoney(ordinary.remainingMinor, plan.baseCurrency ?? base) : "غير متاح"}</p>
                    <p className="text-[10px] text-slate-500">{plan.legacy ? "باقي البنود الأخرى" : "بقي العلاج"}</p>
                  </div>
                </>
              )}
            </div>
            {plan.legacy ? <p role="status" data-testid="ledger-legacy-progress-unknown" className="mt-2 text-xs text-indigo-900">
              {plan.legacyItemCount} بنود ذات تاريخ سابق: المنجَز قبل النظام والباقي سريريًّا غير معلومين من الاتفاق. الأرقام السابقة ليست دَينًا جديدًا؛ المستحق هو رصيد الحساب فقط.
              {!plan.consented ? " موافقة العلاج الفعلية لم تُسجّل؛ حفظ المسودة متاح والتوقيع ينتظرها." : ""}
            </p> : null}
            {plan.installments?.overdueMinor ? (
              <p className="mt-1.5 text-[11px] font-bold text-red-700">
                متأخر: {formatMoney(plan.installments.overdueMinor, plan.baseCurrency ?? base)}
              </p>
            ) : null}
            {plan.installments?.nextDueDate ? (
              <p className="mt-1 text-[11px] text-slate-500">
                القسط القادم {friendlyDateLong(plan.installments.nextDueDate)} ·{" "}
                {formatMoney(plan.installments.nextDueAmountMinor, plan.baseCurrency ?? base)}
              </p>
            ) : null}
            <p className="mt-1.5 text-[10px] leading-4 text-slate-400">
              {plan.currentAgreement ? "التحصيل إيصال على الأصل المعتمد وفواتير فروق التعديل، دون إنشاء أصل الاتفاق مرة ثانية." : plan.agreementReviewRequired ? "الرصيد الحالي غير متاح؛ راجع مصدر الاتفاق قبل التحصيل." : plan.legacy
                ? "متبقي الاتفاق التاريخي يُحصَّل من الرصيد السابق. البنود الأخرى تتبع فواتيرها المثبتة؛ لا تُحصَّل قيمة الخطة التاريخية كدفعة جديدة."
                : plan.installments
                ? "قبضُ القسط يُصدر فاتورة ودفعة تظهران في القائمتين أدناه."
                : "تتبع البنود مصدر تغطيتها المثبت؛ العمل الذي دخل فاتورة لا يُحصَّل مرة ثانية عند الزيارة."}
            </p>
          </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] leading-4 text-slate-400">
        الخطة اتفاق لا دَين: تُدخل الحساب عند الفوترة فقط، ورصيد الحساب أعلاه هو الرقم
        المعتمد دائمًا. <a href={`?tab=plans`} className="font-bold text-navy-800 underline decoration-navy-300 underline-offset-4">إدارة الخطط</a>
      </p>
    </details>
  );
}

export function renderSavedInvoicesSection(params: {
  ledger: Ledger | null;
  patientId: number;
  base: Currency;
  session: SessionInfo | null;
  admin: boolean;
  cancelledOnly: boolean;
  setCancelledOnly: (checked: boolean) => void;
  financialBlocked: boolean;
  mode: string;
  busy: boolean;
  loading: boolean;
  error: string | null;
  collectOpen: boolean;
  correcting: number | null;
  correctingReceipt: number | null;
  setNotice: (message: string | null) => void;
  setApprovalInvoice: (invoice: Invoice | null) => void;
  setCorrecting: (id: number | null) => void;
  setMaintenanceOpen: (next: { operation: "archive" | "add-service"; invoiceId: number } | null) => void;
  onLoad: () => void;
  onClinicalChange?: () => void;
}) {
  const {
    ledger, patientId, base, session, admin, cancelledOnly, setCancelledOnly,
    financialBlocked, mode, busy, loading, error, collectOpen, correcting,
    correctingReceipt, setNotice, setApprovalInvoice, setCorrecting,
    setMaintenanceOpen, onLoad, onClinicalChange,
  } = params;
  const allInvoices = ledger?.invoices ?? [];
  const visibleInvoices = cancelledOnly
    ? allInvoices.filter((row) => row.status === "cancelled")
    : allInvoices;
  const canCancelMistaken =
    ledger?.canCancelMistakenInvoices !== undefined
      ? ledger.canCancelMistakenInvoices === true
      : session?.permissions?.canCancelMistakenInvoices === true;

  return (
    <section id="saved-invoices" className="mb-4" aria-label="الفواتير">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold">الفواتير ({visibleInvoices.length})</h3>
        {allInvoices.length > 0 ? (
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={cancelledOnly}
              onChange={(event) => setCancelledOnly(event.target.checked)}
            />
            عرض الفواتير الملغاة فقط
          </label>
        ) : null}
      </div>
      {!ledger || visibleInvoices.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-4 text-center text-sm text-slate-400">
          {cancelledOnly ? "لا توجد فواتير ملغاة." : "لا فواتير."}
        </p>
      ) : (
        <ul className="space-y-2">
          {visibleInvoices.map((invoice) => (
            <li
              key={invoice.id}
              className={`rounded-2xl border p-3 ${
                invoice.status === "cancelled"
                  ? "border-slate-200 bg-slate-50 opacity-60"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-extrabold">{invoice.invoiceNumber}</span>
                <span className="flex max-w-full flex-wrap items-start gap-x-1 text-[11px] leading-5 text-slate-500">
                  <span>{formatClinicDate(invoice.createdAt, ledger.clinicTimeZone ?? CLINIC_ZONE_FALLBACK)} ·</span>
                  <span className="max-w-full">
                    <InvoiceSettlementStatus
                      invoice={invoice}
                      patientId={patientId}
                      evidence={ledger.installmentRecovery}
                      ready={!loading && !error && allInvoices.filter((row) => row.id === invoice.id).length === 1}
                    />
                  </span>
                </span>
              </div>
              <ul className="mt-2 space-y-0.5">
                {invoice.items.map((item) => (
                  <li key={item.id} className="flex justify-between gap-2 text-xs text-slate-600">
                    <span className="truncate">
                      {item.description}
                      {item.quantity > 1 ? ` × ${item.quantity}` : ""}
                    </span>
                    <span className="shrink-0">{formatMoney(item.totalMinor, invoice.baseCurrency ?? base)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <span className="text-sm font-extrabold">
                  {formatMoney(Math.max(0, invoice.totalMinor - invoice.discountMinor), invoice.baseCurrency ?? base)}
                  {invoice.baseCurrency && invoice.baseCurrency !== base ? (
                    <span className="mr-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                      {CURRENCY_LABEL[invoice.baseCurrency]}
                    </span>
                  ) : null}
                  {invoice.discountMinor > 0 ? (
                    <span className="mr-2 text-[11px] font-bold text-emerald-700">
                      خصم {formatMoney(invoice.discountMinor, invoice.baseCurrency ?? base)}
                    </span>
                  ) : null}
                </span>
                <div className="flex flex-wrap gap-2">
                  {session && canHandleMoney(session.role) && invoice.status !== "cancelled"
                    && (ledger.insurance?.byInvoice?.[invoice.id]?.insuranceApprovedMinor ?? invoice.insuranceApprovedMinor ?? 0) < invoiceNet(invoice) ? (
                    <button
                      type="button"
                      data-testid={`invoice-insurance-approval-${invoice.id}`}
                      disabled={financialBlocked || mode !== "none" || busy || loading || !!error || collectOpen || correctingReceipt !== null}
                      onClick={() => {
                        setNotice(null);
                        setApprovalInvoice(invoice);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-900 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      موافقة تأمين
                    </button>
                  ) : null}
                  {canCancelMistaken && invoice.status !== "cancelled" ? (
                    <InvoiceCancellation
                      invoiceId={invoice.id}
                      invoiceNumber={invoice.invoiceNumber}
                      disabled={
                        financialBlocked ||
                        mode !== "none" ||
                        busy ||
                        loading ||
                        !!error ||
                        collectOpen ||
                        correcting !== null ||
                        correctingReceipt !== null
                      }
                      onDone={(message) => {
                        setNotice(message);
                        onLoad();
                        onClinicalChange?.();
                      }}
                      onPermissionDenied={() => {
                        onLoad();
                      }}
                    />
                  ) : null}
                  {admin && invoice.status !== "cancelled" && correcting !== invoice.id ? (
                    <button
                      type="button"
                      disabled={
                        financialBlocked ||
                        mode !== "none" ||
                        busy ||
                        loading ||
                        !!error ||
                        collectOpen ||
                        correctingReceipt !== null
                      }
                      onClick={() => {
                        if (!financialBlocked) {
                          setCorrecting(invoice.id);
                          setNotice(null);
                        }
                      }}
                      className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800"
                    >
                      تصحيح الفاتورة
                    </button>
                  ) : null}
                  {admin ? (
                    <>
                      {invoice.status !== "cancelled" ? (
                        <button
                          type="button"
                          data-testid={`invoice-add-service-btn-${invoice.id}`}
                          disabled={
                            financialBlocked ||
                            mode !== "none" ||
                            busy ||
                            loading ||
                            !!error ||
                            collectOpen ||
                            correctingReceipt !== null
                          }
                          onClick={() => {
                            if (!financialBlocked) {
                              setMaintenanceOpen({ operation: "add-service", invoiceId: invoice.id });
                              setNotice(null);
                            }
                          }}
                          className="min-h-11 rounded-xl border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-900"
                        >
                          إضافة خدمة
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid={`invoice-archive-btn-${invoice.id}`}
                        disabled={
                          financialBlocked ||
                          mode !== "none" ||
                          busy ||
                          loading ||
                          !!error ||
                          collectOpen ||
                          correctingReceipt !== null
                        }
                        onClick={() => {
                          if (!financialBlocked) {
                            setMaintenanceOpen({ operation: "archive", invoiceId: invoice.id });
                            setNotice(null);
                          }
                        }}
                        className="min-h-11 rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-bold"
                      >
                        الأرشفة والاسترجاع
                      </button>
                    </>
                  ) : null}
                  <a
                    href={`/print/invoice/${invoice.id}`}
                    target="_blank"
                    rel="noopener"
                    className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-navy-800"
                  >
                    طباعة
                  </a>
                  <OwnerRecordActionMenu
                    entityKind="invoice"
                    entityId={invoice.id}
                    entityLabel={invoice.invoiceNumber ?? `#${invoice.id}`}
                    onCompleted={onLoad}
                    onTriggerAlternative={(action) => {
                      if (financialBlocked) return;
                      if (action === "archive_deactivate" || action === "archive_or_terminate") {
                        setMaintenanceOpen({ operation: "archive", invoiceId: invoice.id });
                      } else if (invoice.status !== "cancelled") {
                        setCorrecting(invoice.id);
                      }
                      setNotice(null);
                    }}
                  />
                </div>
              </div>
              {(() => {
                const invIns = ledger.insurance?.byInvoice?.[invoice.id];
                if (!invIns || invIns.insuranceApprovedMinor <= 0) return null;
                return (
                  <div
                    data-testid={`invoice-insurance-split-${invoice.id}`}
                    className="mt-2 rounded-xl border border-sky-200 bg-sky-50/70 p-2.5 text-[11px] text-slate-800"
                  >
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-extrabold text-sky-950">
                        <ShieldCheck className="h-3.5 w-3.5 text-sky-700" aria-hidden="true" />
                        توزيع الفاتورة بعد موافقة التأمين الموثّقة
                      </span>
                      <span className="text-[10px] font-bold text-sky-900">
                        {invIns.approvals.map((a) => `${a.insurerName} · رقم ${a.approvalNumber} (${a.approvalDate})`).join(" | ")}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tabular-nums">
                      <div className="rounded-lg border border-slate-200/80 bg-white px-2 py-1.5">
                        <span className="block text-[10px] text-slate-500">حصة التأمين المعتمدة</span>
                        <strong className="text-xs text-sky-900">{formatMoney(invIns.insuranceApprovedMinor, invIns.currency)}</strong>
                      </div>
                      <div className="rounded-lg border border-slate-200/80 bg-white px-2 py-1.5">
                        <span className="block text-[10px] text-slate-500">حصة المريض</span>
                        <strong className="text-xs text-slate-900">{formatMoney(invIns.patientShareMinor, invIns.currency)}</strong>
                      </div>
                      <div className="rounded-lg border border-amber-200 bg-white px-2 py-1.5">
                        <span className="block text-[10px] text-amber-800">المطلوب من المريض الآن</span>
                        <strong className="text-xs text-amber-950">{formatMoney(invIns.patientRemainingMinor, invIns.currency)}</strong>
                      </div>
                      <div className="rounded-lg border border-slate-200/80 bg-white px-2 py-1.5">
                        <span className="block text-[10px] text-slate-500">المتبقي على الشركة</span>
                        <strong className="text-xs text-navy-900">{formatMoney(invIns.insurerRemainingMinor, invIns.currency)}</strong>
                      </div>
                    </div>
                    {invIns.hasCreditBalanceAlert ? (
                      <p className="mt-1.5 font-bold text-amber-900 tabular-nums">
                        تنبيه: دفع المريض أكثر من حصته — يوجد رصيد دائن قدره {formatMoney(invIns.patientCreditMinor, invIns.currency)}.
                      </p>
                    ) : null}
                  </div>
                );
              })()}
              {invoice.note && (invoice.note.startsWith("تصحيح للفاتورة") || invoice.note.startsWith("خدمة إضافية مرتبطة بالفاتورة")) ? (
                <p className="mt-1 text-[11px] font-bold text-amber-800">{invoice.note}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function renderInvoiceArchiveSection(params: {
  session: SessionInfo | null;
  archiveListOpen: boolean;
  setArchiveListOpen: (open: boolean) => void;
  patientId: number;
  ledger: Ledger | null;
  admin: boolean;
  financialBlocked: boolean;
  mode: string;
  busy: boolean;
  loading: boolean;
  error: string | null;
  collectOpen: boolean;
  correctingReceipt: number | null;
  setMaintenanceOpen: (next: { operation: "archive" | "add-service"; invoiceId: number } | null) => void;
}) {
  const {
    session, archiveListOpen, setArchiveListOpen, patientId, ledger, admin,
    financialBlocked, mode, busy, loading, error, collectOpen, correctingReceipt,
    setMaintenanceOpen,
  } = params;
  if (!session || !canViewMoney(session.role)) return null;
  if (archiveListOpen) {
    return (
      <InvoiceArchiveList
        patientId={patientId}
        refreshKey={ledger}
        canManage={admin && !financialBlocked && mode === "none" && !busy && !loading && !error && !collectOpen && correctingReceipt === null}
        onOpen={(invoiceId) => {
          if (!financialBlocked) setMaintenanceOpen({ operation: "archive", invoiceId });
        }}
      />
    );
  }
  return (
    <section
      className="my-4 rounded-2xl border border-slate-200 bg-white p-4"
      aria-label="أرشيف الفواتير"
      data-testid="invoice-archive-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold">أرشيف الفواتير</span>
        <button
          type="button"
          data-testid="invoice-archive-load-btn"
          onClick={() => setArchiveListOpen(true)}
          className="min-h-10 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
        >
          عرض أرشيف الفواتير
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        الفواتير المؤرشفة تبقى ضمن إجمالي الحساب وكشف المريض وقائمة الفواتير الكاملة أعلاه.
      </p>
    </section>
  );
}

export function renderPaymentsSection(params: {
  ledger: Ledger | null;
  patientId: number;
  base: Currency;
  session: SessionInfo | null;
  admin: boolean;
  financialBlocked: boolean;
  correctingReceipt: number | null;
  setCorrectingReceipt: (id: number | null) => void;
  setNotice: (message: string | null) => void;
  setLastReceiptId: (id: number | null) => void;
  onLoad: () => void;
  onNotifyFinancialChange: () => void;
}) {
  const {
    ledger, patientId, base, session, admin, financialBlocked, correctingReceipt,
    setCorrectingReceipt, setNotice, setLastReceiptId, onLoad, onNotifyFinancialChange,
  } = params;
  return (
    <section aria-label="الدفعات">
      <h3 className="mb-2 text-sm font-bold">الدفعات ({ledger?.payments.length ?? 0})</h3>
      {!ledger?.payments.length ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-4 text-center text-sm text-slate-400">لا دفعات.</p>
      ) : (
        <ul className="space-y-2">
          {ledger.payments.map((payment) => (
            <li key={payment.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border p-3 ${
              payment.kind === "refund" ? "border-red-200 bg-red-50" : "border-slate-200 bg-white"
            }`}>
              <div className="min-w-[8rem] flex-1">
                <p className="text-sm font-extrabold">
                  {payment.kind === "refund" ? "−" : ""}{formatMoney(payment.amountMinor, payment.currency)}
                  {payment.currency !== base ? (
                    <span className="mr-2 text-[11px] font-normal text-slate-400">
                      = {formatMoney(payment.baseAmountMinor, base)} (سعر {payment.exchangeRate})
                    </span>
                  ) : null}
                </p>
                <p className="text-[11px] text-slate-500">
                  {payment.receiptNumber} · {formatClinicDate(payment.createdAt, ledger.clinicTimeZone ?? CLINIC_ZONE_FALLBACK)}
                </p>
              </div>
              <span className="flex gap-2">
                {admin && payment.kind === "payment"
                  && correctingReceipt !== payment.id ? (
                  <ReceiptCorrectionTrigger patientId={patientId} paymentId={payment.id} remainingMinor={ledger.receiptRemaining?.[payment.id] ?? 0}
                    onClick={() => { if (!financialBlocked) { setCorrectingReceipt(payment.id); setNotice(null); } }}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800" />
                ) : null}
                {(session?.role !== "reception" || payment.canPrint === true) && <a href={`/print/receipt/${payment.id}`} target="_blank" rel="noopener"
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-navy-800">
                  السند
                </a>}
                <OwnerRecordActionMenu
                  entityKind="payment"
                  entityId={payment.id}
                  entityLabel={payment.receiptNumber}
                  onCompleted={onLoad}
                  onTriggerAlternative={() => {
                    if (!financialBlocked && payment.kind === "payment") {
                      setCorrectingReceipt(payment.id);
                      setNotice(null);
                    }
                  }}
                />
              </span>
              <ReceiptProvenance paymentId={payment.id} currency={payment.currency}
                provenance={receiptProvenanceFor(ledger.receiptProvenance, payment.id, payment.amountMinor, payment.kind, payment.receiptNumber)} />
              {correctingReceipt === payment.id ? (
                <ReceiptCorrection
                  receipt={payment} patientId={patientId}
                  remainingMinor={ledger.receiptRemaining?.[payment.id] ?? payment.amountMinor}
                  invoices={ledger.invoices.map((invoice) => ({ ...invoice, baseCurrency: invoice.baseCurrency ?? base }))}
                  plans={ledger.plans}
                  openingCurrencies={(ledger.openings ?? (ledger.opening ? [ledger.opening] : []))
                    .filter((row) => row.amountMinor !== 0).map((row) => row.currency ?? base)}
                  onCancel={() => setCorrectingReceipt(null)}
                  onDone={(message, replacementId) => {
                    setCorrectingReceipt(null); setNotice(message);
                    if (replacementId !== null) setLastReceiptId(replacementId);
                    onLoad();
                    onNotifyFinancialChange();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
