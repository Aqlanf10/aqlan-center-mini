"use client";

import { formatMoney, invoiceNet, isCurrency } from "@/lib/money";
import { STATUS_LABEL, type Invoice, type InvoiceRecoveryView } from "./patientLedgerTypes";
import { nonnegativeMinor, positiveId, record } from "./patientLedgerValidation";

/** This validates an existing read projection, never derives settlement from
 * raw status, notes or the ledger's payment list. It authorizes no collection. */
function invoiceRecoveryView(invoice: Invoice, patientId: number, evidence: unknown, ready: boolean): InvoiceRecoveryView {
  if (invoice.status === "cancelled") return { kind: "recorded" };
  if (invoice.status !== "open" && invoice.status !== "paid") return { kind: "unavailable" };
  if (!ready) return { kind: "unavailable" };
  if (evidence === undefined) return { kind: "recorded" };
  if (!record(evidence) || !Array.isArray(evidence.recoveries) || !Array.isArray(evidence.reviews)) return { kind: "unavailable" };
  const rows: unknown[] = [...evidence.recoveries, ...evidence.reviews];
  // An unidentifiable entry could belong to this invoice; never silently drop it.
  if (rows.some((row) => !record(row) || !positiveId(row.invoiceId))) return { kind: "unavailable" };
  const recoveries = (evidence.recoveries as Record<string, unknown>[]).filter((row) => row.invoiceId === invoice.id);
  const reviews = (evidence.reviews as Record<string, unknown>[]).filter((row) => row.invoiceId === invoice.id);
  if (recoveries.length + reviews.length === 0) return { kind: "recorded" };
  if (recoveries.length + reviews.length !== 1 || !positiveId(patientId)
    || invoice.patientId !== patientId || !isCurrency(invoice.baseCurrency)
    || !nonnegativeMinor(invoice.totalMinor) || !nonnegativeMinor(invoice.discountMinor)) return { kind: "unavailable" };
  if (reviews.length === 1) {
    const review = reviews[0];
    return (review.planId === null || positiveId(review.planId)) && typeof review.reason === "string" && review.reason.trim().length > 0
      ? { kind: "review" } : { kind: "unavailable" };
  }
  const recovery = recoveries[0];
  if (recovery.kind !== "recoverable" || recovery.purpose !== "reversed-installment-recovery"
    || recovery.patientId !== patientId || !positiveId(recovery.planId)
    || !positiveId(recovery.originPaymentId) || !positiveId(recovery.creationAuditId)
    || recovery.rawInvoiceStatus !== invoice.status || recovery.currency !== invoice.baseCurrency
    || !positiveId(recovery.principalMinor) || recovery.principalMinor !== invoiceNet(invoice)
    || !nonnegativeMinor(recovery.linkedNetPaidMinor) || !positiveId(recovery.remainingMinor)
    || recovery.principalMinor - recovery.linkedNetPaidMinor !== recovery.remainingMinor
    || typeof recovery.actualAccountDueMinor !== "number" || !Number.isSafeInteger(recovery.actualAccountDueMinor)
    || !nonnegativeMinor(recovery.suggestedCashMinor)
    || recovery.suggestedCashMinor !== Math.min(recovery.remainingMinor, Math.max(0, recovery.actualAccountDueMinor))
    || typeof recovery.accountCreditReview !== "boolean"
    || recovery.accountCreditReview !== (recovery.actualAccountDueMinor < recovery.remainingMinor)
    || !Array.isArray(recovery.reversalPaymentIds) || recovery.reversalPaymentIds.length === 0
    || !recovery.reversalPaymentIds.every(positiveId)
    || new Set(recovery.reversalPaymentIds).size !== recovery.reversalPaymentIds.length) return { kind: "unavailable" };
  return { kind: "recovery", remainingMinor: recovery.remainingMinor, currency: invoice.baseCurrency, accountCreditReview: recovery.accountCreditReview };
}

/** Actual invoice-row presentation, shared with focused markup regressions. */
export function InvoiceSettlementStatus({ invoice, patientId, evidence, ready }: {
  invoice: Invoice; patientId: number; evidence: unknown; ready: boolean;
}) {
  const view = invoiceRecoveryView(invoice, patientId, evidence, ready);
  return (
    <span role="group" aria-label={`حالة تسوية الفاتورة ${invoice.invoiceNumber}`}
      className={view.kind === "recorded" ? undefined : "inline-block max-w-full align-top"}>
      <span>{view.kind === "recorded" ? "" : "الحالة المسجلة: "}{STATUS_LABEL[invoice.status]}</span>
      {view.kind === "recovery" ? (
        <span className="mt-1 block rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900">
          <span className="block font-bold">متبقٍ مرتبط بالفاتورة بعد عكس السداد: {formatMoney(view.remainingMinor, view.currency)}</span>
          <span className="block">{view.accountCreditReview
            ? "المتبقي المرتبط بالفاتورة ليس مبلغًا للتحصيل؛ راجع رصيد الحساب بعملته"
            : "هذا متبقٍ مرتبط بالفاتورة؛ رصيد الحساب بعملته هو المرجع للمستحق الحالي"}</span>
        </span>
      ) : view.kind === "review" ? (
        <span className="mt-1 block font-bold text-amber-800">حالة السداد تحتاج مراجعة</span>
      ) : view.kind === "unavailable" ? (
        <span className="mt-1 block text-slate-500">تعذّر التحقق من حالة السداد؛ راجع رصيد الحساب بعملته</span>
      ) : null}
    </span>
  );
}
