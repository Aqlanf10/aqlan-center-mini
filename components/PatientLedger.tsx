"use client";

import { invoiceOfferedPrice } from "@/lib/invoice-price-quote";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Calculator, FileText, Plus, Save } from "lucide-react";
import { CURRENCIES, CURRENCY_LABEL, CLINIC_BASE_CURRENCY, formatAmount, formatMoney, invoiceNet, parseAmount, type Currency } from "@/lib/money";
import { InsuranceApprovalDialog } from "./InsuranceApprovalDialog";
import { useSession } from "./SessionProvider";
import { PatientStatementDialog } from "./PatientStatementDialog";
import { canHandleMoney, isAdmin } from "@/lib/roles";
import { CollectPaymentModal } from "./CollectPaymentModal";
import { InvoiceCorrection } from "./InvoiceCorrection";
import type { InvoiceRevisionCommand } from "@/lib/invoice-revision-view";
import { InvoiceArchive } from "./InvoiceArchive";
import { InvoiceAddService } from "./InvoiceAddService";
import type { InvoiceMaintenanceCommand } from "@/lib/invoice-maintenance-view";
import { LegacyBalanceArrangementPanel } from "./LegacyBalanceArrangementPanel";
import { LegacyReconciliationPreview } from "./LegacyReconciliationPreview";
import { AccountSecondaryActions } from "./AccountSecondaryActions";
import { readInvoiceCommandReceipt, type InvoiceTemplateReceiptExpectation } from "@/lib/invoice-template-receipt";
import { readInvoiceCommandResponse } from "@/lib/invoice-command-transport";
import { canLeaveTreatmentEntry } from "@/lib/treatment-entry-navigation";
import { invoiceCommandForOwner, invoiceCommandHasTemplate, invoiceCommandOutcome, retainInvoiceCommand, type InvoiceCommandOutcome } from "@/lib/invoice-command-recovery";
import { InvoiceTemplatePicker, type InvoiceTemplateDraft } from "./InvoiceTemplatePicker";
import { TreatmentEntryChoice } from "./TreatmentEntryChoice";
import { HistoricalDocuments } from "./HistoricalDocuments";
import { MoneyCommandRecovery } from "./MoneyCommandRecovery";
import { AgreementReconciliationPanel } from "./AgreementReconciliationPanel";
import type { ReconciliationDraft } from "@/lib/agreement-reconciliation-view";
import type { DurableMoneyCommand } from "@/lib/durable-money-command";
import { HistoricalCorrection } from "./HistoricalCorrection";
import type { HistoricalCorrectionCommand, HistoricalDocumentView } from "@/lib/historical-correction-view";
import { readHistoricalReceipt, type HistoricalReceiptExpectation } from "@/lib/historical-document-receipt";
import { LegacyTreatmentAgreements } from "./LegacyTreatmentAgreements";
import { DebtRepaymentEditor, readDebtRepaymentDraft, type DebtRepaymentDraft } from "./DebtRepaymentEditor";
import { DebtRepaymentPanel, type DebtRepaymentCommand } from "./DebtRepaymentPanel";
import type { FinancialRecoveryControl } from "@/lib/financial-command-journal";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { lineLinkage, type ToothScopeMode } from "@/lib/invoice-clinical-linkage";
import { ToothSelectionDialog } from "./dental/ToothSelectionDialog";
import { previewForRow } from "./dental/invoice-preview-state";
import { selectionForOwner, type InvoiceSelection } from "./dental/invoice-selection-state";
import {
  applyHistoricalToothSelection, invoiceToothMode, selectionOfRow, toothPayload, toothProblem,
  type ToothSelection,
} from "./dental/invoice-tooth-selection";
import {
  applyGroupedToothSelection, buildInvoiceDisplayGroups, patchDisplayGroupRows, selectionOfDisplayGroup,
} from "./dental/invoice-display-groups";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { invoiceCatalogPrice } from "@/lib/invoice-catalog-price";
import workspace from "./InvoiceWorkspace.module.css";
import { InvoiceSettlementStatus } from "./patient-ledger/InvoiceSettlementStatus";
import { OpeningForm } from "./patient-ledger/OpeningForm";
import {
  blankInvoiceRow,
  ignoreDebtHold,
  type Invoice,
  type InvoiceCommandState,
  type InvoiceRow,
  type Ledger,
  type PatientLedgerProps,
  type Service,
} from "./patient-ledger/patientLedgerTypes";
import {
  durableInvoiceCommand,
  isHistoricalRecovery,
  isLedgerRead,
  positiveId,
  record,
} from "./patient-ledger/patientLedgerValidation";
import {
  renderBalanceCardsSection,
  renderInvoiceArchiveSection,
  renderPaymentsSection,
  renderSavedInvoicesSection,
  renderTreatmentPlansSection,
} from "./patient-ledger/LedgerDisplaySections";
import {
  buildExpectedInvoiceReceipt,
  computeApplicableAdvanceMinor,
  computeInputProblems,
  computeManualTotal,
  computeRowPreviewAmount,
  computeSelectorServices,
} from "./patient-ledger/invoiceFormHelpers";
import {
  renderInvoiceExistingPlanSection,
  renderInvoiceLineGroupCard,
  renderInvoiceRecoveryBanners,
} from "./patient-ledger/InvoiceFormSections";
import { useLedgerFinancialRecovery } from "./patient-ledger/useLedgerFinancialRecovery";
import { useInvoiceFormPreviews } from "./patient-ledger/useInvoiceFormPreviews";

export { InvoiceSettlementStatus };

/**
 * حساب المريض: الرصيد والفواتير والدفعات، وإنشاء فاتورة وقبض دفعة.
 *
 * الرصيد فوق كل شيء لأنه السؤال الذي يُسأل على الباب. وتحته سببه — الفواتير
 * والدفعات — لأن رقمًا بلا تفصيل يُجادَل عليه ولا يُثبَت.
 */

export function PatientLedger({ receptionSchedules, receptionCanCollect, receptionCanPrintOwnReceipts, bookingVersion, patientId, visitId, selectionContextKey = "", onClinicalChange, entryRequestKey = 0, onEntryRequestConsumed, onNavigationGuardChange, accountDetails }: PatientLedgerProps) {
  const session = useSession();
  const {
    scope,
    principal,
    financialRecovery,
    restoredCommandKey,
    recovery,
    reconciliationRecovery,
    debtRecovery,
    moneyRecovery,
    historicalRecovery,
    maintenanceRecovery,
    revisionRecovery,
    changeDebtRecovery,
    onMoneyRecoveryChange,
    onHistoricalRecoveryChange,
    onMaintenanceRecoveryChange,
    onRevisionRecoveryChange,
    onRecoveryChange,
  } = useLedgerFinancialRecovery(patientId, visitId, session);

  if (!session) return <p role="status" className="p-4 text-sm text-slate-500">غير مصرّح لك بعرض حساب المريض.</p>;
  if (receptionSchedules) {
    const held = !!(recovery || moneyRecovery || historicalRecovery
      || revisionRecovery || reconciliationRecovery || maintenanceRecovery);
    return <DebtRepaymentPanel key={scope} patientId={patientId} refreshKey={bookingVersion ?? patientId} receptionCanCollect={receptionCanCollect} receptionCanPrintOwnReceipts={receptionCanPrintOwnReceipts} financialRecovery={financialRecovery}
      recovery={debtRecovery} onRecoveryChange={changeDebtRecovery} onHold={ignoreDebtHold}
      enabled={session.role === "reception" && financialRecovery.ready && !held} onChanged={onClinicalChange ?? ignoreDebtHold} />;
  }
  return <PatientLedgerContent key={scope} bookingVersion={bookingVersion} reconciliationRecovery={reconciliationRecovery} patientId={patientId} visitId={visitId} selectionContextKey={selectionContextKey} onClinicalChange={onClinicalChange} entryRequestKey={entryRequestKey} onEntryRequestConsumed={onEntryRequestConsumed} onNavigationGuardChange={onNavigationGuardChange}
    accountDetails={accountDetails} financialRecovery={financialRecovery} restoredCommandKey={restoredCommandKey}
    debtRecovery={debtRecovery}
    moneyRecovery={moneyRecovery} onMoneyRecoveryChange={onMoneyRecoveryChange}
    historicalRecovery={historicalRecovery} onHistoricalRecoveryChange={onHistoricalRecoveryChange}
    maintenanceRecovery={maintenanceRecovery} onMaintenanceRecoveryChange={onMaintenanceRecoveryChange}
    revisionRecovery={revisionRecovery} onRevisionRecoveryChange={onRevisionRecoveryChange}
    onDebtRecoveryChange={changeDebtRecovery}
    recovery={recovery?.patientId === patientId && recovery.principal === principal ? recovery.command : null}
    onRecoveryChange={onRecoveryChange} />;
}

function PatientLedgerContent({ reconciliationRecovery, bookingVersion, patientId, visitId, selectionContextKey = "", onClinicalChange, entryRequestKey = 0, onEntryRequestConsumed, onNavigationGuardChange, recovery, onRecoveryChange, debtRecovery, onDebtRecoveryChange, maintenanceRecovery, onMaintenanceRecoveryChange, revisionRecovery, onRevisionRecoveryChange, historicalRecovery, onHistoricalRecoveryChange, moneyRecovery, onMoneyRecoveryChange, accountDetails, financialRecovery, restoredCommandKey }: PatientLedgerProps & { reconciliationRecovery: ReconciliationDraft | null; recovery: InvoiceCommandState | null; onRecoveryChange: (command: InvoiceCommandState | null) => void; debtRecovery: DebtRepaymentCommand | null; onDebtRecoveryChange: (command: DebtRepaymentCommand | null) => void; financialRecovery: FinancialRecoveryControl; restoredCommandKey: string; moneyRecovery: DurableMoneyCommand | null; onMoneyRecoveryChange: (command: DurableMoneyCommand | null) => void; historicalRecovery: HistoricalCorrectionCommand | null; onHistoricalRecoveryChange: (command: HistoricalCorrectionCommand | null) => void; maintenanceRecovery: InvoiceMaintenanceCommand | null; onMaintenanceRecoveryChange: (command: InvoiceMaintenanceCommand | null) => void; revisionRecovery: InvoiceRevisionCommand | null; onRevisionRecoveryChange: (command: InvoiceRevisionCommand | null) => void }) {
  // (TD-05) الأساس دستوري من الكود.
  const fallbackBase: Currency = CLINIC_BASE_CURRENCY;

  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"none" | "entry" | "invoice" | "opening" | "legacy">("none");
  /* (INV-LEGACY) إعادة قراءة لوحة الاتفاقات التاريخية بعد التسجيل. */
  const [legacyRefresh, setLegacyRefresh] = useState(0);
  /* القبض من المكوّن الموحّد — نفس المكون ونفس الواجهة البرمجية من كل الأبواب (AC-09). */
  const [collectOpen, setCollectOpen] = useState(false);
  const [lastReceiptId, setLastReceiptId] = useState<number | null>(null);
  const session = useSession();
  const admin = isAdmin(session?.role);
  /* (FIN-2) الفاتورة المفتوحة للتصحيح الآن، ورسالة نجاح التصحيح. */
  const [historicalCorrecting, setHistoricalCorrecting] = useState<HistoricalDocumentView | null>(null);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [cancelledOnly, setCancelledOnly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /* (RC-1) سند القبض المفتوح للتصحيح الآن. */
  const [correctingReceipt, setCorrectingReceipt] = useState<number | null>(null);
  const [approvalInvoice, setApprovalInvoice] = useState<Invoice | null>(null);
  const [maintenanceOpen, setMaintenanceOpen] = useState<{ operation: "archive" | "add-service"; invoiceId: number } | null>(null);
  const [archiveListOpen, setArchiveListOpen] = useState(false);
  const maintenanceActive = !!maintenanceRecovery || !!maintenanceOpen;

  const base = ledger?.baseCurrency ?? fallbackBase;
  /* (DAY1 — قرار المالك) الاستقبال يضيف الرصيد السابق، والتعديل والحذف للمدير. */
  const canAddOpening = ledger?.openingAccess?.add ?? admin;
  const canEditOpening = ledger?.openingAccess?.edit ?? admin;
  const canAddLegacy = !loading && !error && ledger?.openingAccess?.add === true;
  const canStartTreatment = !maintenanceActive && financialRecovery.ready && !moneyRecovery && !historicalRecovery && !historicalCorrecting && !revisionRecovery && correcting === null && !loading && !error && !!session && canHandleMoney(session.role);
  const readRef = useRef({ active: false, authorized: false, generation: 0, controller: null as AbortController | null });
  const writePending = useRef(false);
  const invoiceUnresolved = useRef(false);
  const debtHeld = useRef(false);
  const holdDebt = useCallback((held: boolean) => { debtHeld.current = held; }, []);
  const consumedEntryRequest = useRef(0);
  const hasEntryDraft = mode === "invoice" || mode === "legacy" || mode === "opening";
  const financialBlocked = maintenanceActive || !financialRecovery.ready || !!recovery || !!debtRecovery || !!revisionRecovery || correcting !== null || !!historicalRecovery || !!historicalCorrecting || !!moneyRecovery;
  const shownRestoredKey = useRef("");
  useEffect(() => {
    if (recovery && restoredCommandKey && shownRestoredKey.current !== restoredCommandKey) {
      shownRestoredKey.current = restoredCommandKey; setMode(isHistoricalRecovery(recovery) ? "legacy" : "invoice");
    }
  }, [recovery, restoredCommandKey]);
  const canLeave = useCallback(() => {
    return canLeaveTreatmentEntry({ active: readRef.current.active, pending: !!maintenanceRecovery || !!moneyRecovery || !!historicalRecovery || !!revisionRecovery || debtHeld.current || !!debtRecovery && debtRecovery.outcome !== "refused" || writePending.current || invoiceUnresolved.current || !!recovery && !recovery.editing || busy, hasDraft: maintenanceOpen !== null || hasEntryDraft || correcting !== null || !!historicalCorrecting },
      () => window.confirm("هناك مسودة فاتورة أو اتفاق غير محفوظة. مغادرة الشاشة لا تلغي طلبًا سبق إرساله. هل تريد المغادرة؟"));
  }, [busy, hasEntryDraft, recovery, debtRecovery, revisionRecovery, correcting, historicalRecovery, historicalCorrecting, moneyRecovery, maintenanceRecovery, maintenanceOpen]);
  useLayoutEffect(() => onNavigationGuardChange?.(canLeave), [canLeave, onNavigationGuardChange]);
  useEffect(() => {
    if (maintenanceActive || entryRequestKey <= consumedEntryRequest.current || revisionRecovery || correcting !== null || historicalRecovery || historicalCorrecting || moneyRecovery) return;
    consumedEntryRequest.current = entryRequestKey;
    setLinkNotice(null); setNotice(null);
    setMode(recovery ? isHistoricalRecovery(recovery) ? "legacy" : "invoice" : "entry");
    onEntryRequestConsumed?.(entryRequestKey);
  }, [entryRequestKey, onEntryRequestConsumed, recovery, revisionRecovery, correcting, historicalRecovery, historicalCorrecting, moneyRecovery, maintenanceActive]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!maintenanceActive && !moneyRecovery && !historicalRecovery && !historicalCorrecting && !revisionRecovery && correcting === null && !debtHeld.current && !debtRecovery && !writePending.current && !invoiceUnresolved.current && !recovery && !hasEntryDraft) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasEntryDraft, recovery, debtRecovery, revisionRecovery, correcting, historicalRecovery, historicalCorrecting, moneyRecovery, maintenanceActive]);
  const changeMode = (next: typeof mode) => {
    if (maintenanceActive || !readRef.current.active || moneyRecovery || historicalRecovery || historicalCorrecting || revisionRecovery || correcting !== null || debtHeld.current || writePending.current || invoiceUnresolved.current || busy || (next !== "none" && (loading || error))) return;
    if (next === mode) return;
    if (hasEntryDraft && !canLeave()) return;
    // A newly admitted draft may stop at preview refusal without ever sending a write.
    if (next !== "none") { setLinkNotice(null); setNotice(null); }
    setMode(next === "entry" && recovery ? isHistoricalRecovery(recovery) ? "legacy" : "invoice" : next);
  };

  const load = useCallback(async () => {
    const lifetime = readRef.current;
    if (!lifetime.active) return;
    const generation = ++lifetime.generation;
    lifetime.controller?.abort();
    const controller = new AbortController(); lifetime.controller = controller;
    const current = () => lifetime.active && lifetime.generation === generation && !controller.signal.aborted;
    lifetime.authorized = false; setLoading(true);
    try {
      // The optional catalogue must not delay a denied ledger response or retain
      // old financial evidence while its headers/body are still pending.
      void fetch("/api/services", { cache: "no-store", signal: controller.signal }).then(async (response) => {
        if (!current() || !response.ok) return;
        const nextServices: unknown = await response.json();
        if (current() && Array.isArray(nextServices)) setServices(nextServices);
      }).catch(() => {});
      const ledgerResponse = await fetch(`/api/patients/${patientId}/ledger${session?.role === "reception" ? "?view=account" : ""}`, { cache: "no-store", signal: controller.signal });
      if (!current()) return;
      // Retire denied data before awaiting an error body that may never arrive.
      if (!ledgerResponse.ok) {
        if (ledgerResponse.status === 401 || ledgerResponse.status === 403) setLedger(null);
        throw new Error(ledgerResponse.status === 401 || ledgerResponse.status === 403
          ? "غير مصرّح لك بعرض حساب المريض." : "تعذّر تحميل حساب المريض.");
      }
      const payload: unknown = await ledgerResponse.json();
      if (!current()) return;
      if (!isLedgerRead(payload)) throw new Error("تعذّر التحقق من بيانات حساب المريض.");
      lifetime.authorized = true; setLedger(payload);
      setError(null);
    } catch (loadError) {
      if (!current()) return;
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      if (current()) setLoading(false);
    }
  }, [patientId, session?.role]);

  const maintenanceSelection = maintenanceRecovery ?? maintenanceOpen;
  const handleMaintenanceSuccess = () => {
    if (!maintenanceSelection) return;
    setMaintenanceOpen({ operation: maintenanceSelection.operation, invoiceId: maintenanceSelection.invoiceId });
    void load();
    onClinicalChange?.();
  };
  const maintenanceProps = {
    patientId,
    invoiceId: maintenanceSelection?.invoiceId ?? 0,
    actor: session?.username ?? "",
    allowed: admin && financialRecovery.ready && !loading && !error,
    recovery: maintenanceRecovery,
    onRecoveryChange: onMaintenanceRecoveryChange,
    onCancel: () => setMaintenanceOpen(null),
    onSuccess: handleMaintenanceSuccess,
  };

  const notifyFinancialChange = useCallback(() => {
    if (readRef.current.active) onClinicalChange?.();
  }, [onClinicalChange]);

  useEffect(() => {
    const lifetime = readRef.current; lifetime.active = true;
    void load();
    return () => { lifetime.active = false; lifetime.generation++; lifetime.controller?.abort(); };
  }, [load, bookingVersion]);

  const send = useCallback(async (run: (signal?: AbortSignal) => Promise<Response>, inspect?: (response: Response, payload: unknown) => boolean, boundedInvoice = false) => {
    if (writePending.current || busy || !financialRecovery.ready || !readRef.current.active || !readRef.current.authorized) return null;
    writePending.current = true;
    setBusy(true);
    // Success feedback belongs to the completed write, never to this new command.
    setLinkNotice(null); setNotice(null);
    const retireDenied = (response: Response) => {
      if (!readRef.current.active || response.status !== 401 && response.status !== 403) return;
      readRef.current.authorized = false; readRef.current.generation++; readRef.current.controller?.abort();
      setLedger(null); setServices([]); setCollectOpen(false); setCorrecting(null); setCorrectingReceipt(null); setApprovalInvoice(null); setMaintenanceOpen(null);
      setError("انتهت صلاحية قراءة الحساب. أعد تسجيل الدخول ثم تحقّق من الحساب؛ الطلب غير المؤكد محفوظ في هذه الصفحة.");
    };
    try {
      const completed = boundedInvoice ? await readInvoiceCommandResponse(signal => run(signal), retireDenied)
        : await run().then(async response => { retireDenied(response); return { response, payload: await response.json().catch(() => null) }; });
      const { response, payload } = completed;
      const accepted = inspect?.(response, payload) ?? true;
      if (!response.ok) {
        setWriteError(record(payload) && typeof payload.message === "string" ? payload.message : "تعذّر التنفيذ."); return null;
      }
      if (!accepted) { setWriteError("لم يُتحقّق من نتيجة الفاتورة. احتُفظ بالطلب نفسه لإعادة التحقق."); return null; }
      setWriteError(null);
      // Opening writes notify after the accepted acknowledgement, before their
      // ledger GET can stall. Bounded invoice owners retain their own notification.
      if (!boundedInvoice) notifyFinancialChange();
      if (boundedInvoice) void load(); else await load();
      return payload;
    } catch {
      setWriteError("تعذّر الاتصال بالخادم.");
      return null;
    } finally {
      writePending.current = false;
      setBusy(false);
    }
  }, [busy, load, financialRecovery.ready, notifyFinancialChange]);

  if (loading && !ledger) {
    return <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">جارٍ التحميل…</p>;
  }
  if (!ledger && error) return <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
    <p role="alert" aria-label="خطأ حساب المريض">{error}</p>
    <button type="button" className="mt-2 min-h-11 rounded-lg border px-3" onClick={() => void load()}>إعادة التحقق من الحساب</button>
  </div>;

  return (
    <div>
      {error ? (
        <p role="alert" aria-label="خطأ حساب المريض" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      ) : null}
      {writeError ? <p role="alert" aria-label="تعذّر حفظ إجراء الحساب" className="mb-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{writeError}</p> : null}
      {notice ? (
        <p role="status" className="mb-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-800">{notice}</p>
      ) : null}

      {ledger && !loading && !error ? renderBalanceCardsSection(ledger) : null}

      {ledger && (loading || error) ? <p role="status" data-testid="account-balance-unavailable" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
        {loading ? "جارٍ التحقق من رصيد الحساب…" : "رصيد الحساب غير متاح حتى تنجح إعادة القراءة؛ لا يُعدّ ذلك رصيدًا صفريًا."}
      </p> : null}

      <div className="mb-3 flex flex-wrap gap-1.5">
        <button type="button" data-testid="treatment-entry-open" disabled={busy || (!canStartTreatment && mode === "none")}
          onClick={() => changeMode(mode === "none" || mode === "opening" ? "entry" : "none")}
          aria-expanded={mode === "entry" || mode === "invoice" || mode === "legacy"}
          className="min-h-11 rounded-xl bg-navy-800 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
          {mode === "entry" || mode === "invoice" || mode === "legacy" ? "إغلاق الفاتورة / الاتفاق" : "فاتورة / اتفاق علاج"}
        </button>
        {session?.role !== "reception" && <button disabled={financialBlocked} onClick={() => { if (!financialBlocked && !debtHeld.current && !invoiceUnresolved.current) setCollectOpen(true); }}
          className="rounded-xl bg-brand-orange px-4 py-2 text-xs font-bold text-white">
          قبض دفعة
        </button>}
        <a href={`/print/statement/${patientId}`} target="_blank" rel="noopener"
          className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-navy-800">
          كشف حساب
        </a>
        <PatientStatementDialog patientId={patientId} buttonLabel="كشف حساب تفاعلي" />
        {canAddOpening ? <AccountSecondaryActions>
          <p className="my-2 max-w-sm text-slate-500">الرصيد السابق دون علاج محدد فقط؛ العلاج السابق للنظام يُسجّل من الفاتورة / الاتفاق.</p>

          <button type="button" disabled={financialBlocked || busy || loading || !!error} onClick={() => changeMode(mode === "opening" ? "none" : "opening")}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-navy-800">
            {mode === "opening" ? "إغلاق" : (ledger?.openings?.length ?? (ledger?.opening ? 1 : 0)) > 0
              ? (canEditOpening ? "تعديل الرصيد السابق" : "رصيد سابق") : "رصيد سابق (قبل النظام)"}
          </button>

        </AccountSecondaryActions> : null}
      </div>

      {reconciliationRecovery ? <div className="my-3">
        <p role="status" className="text-sm text-amber-900">يوجد طلب تسوية اتفاق محفوظ. تحقّق من نتيجته قبل بدء عملية مالية أخرى.</p>
        <AgreementReconciliationPanel patientId={patientId} planId={reconciliationRecovery.planId} initiallyOpen onChanged={async () => {
          await load(); notifyFinancialChange();
        }} />
      </div> : null}
      {financialRecovery.error ? <p role="alert" className="my-3 text-sm text-rose-800">{financialRecovery.error}</p> : null}

      {mode === "entry" ? <TreatmentEntryChoice canAddLegacy={canAddLegacy}
        disabled={!canStartTreatment || busy || !!recovery} onSelect={changeMode} /> : null}

      {mode === "invoice" ? (
        <InvoiceForm key={patientId}
          originControl={<TreatmentEntryChoice canAddLegacy={canAddLegacy} activeMode="invoice" disabled={!canStartTreatment || busy || !!recovery} onSelect={changeMode} />}
          patientId={patientId} visitId={visitId} base={base} services={services} onReloadCatalogue={() => void load()} busy={busy} selectionContextKey={selectionContextKey}
          availableAdvances={ledger?.availableAdvances}
          financialRecovery={financialRecovery}
          canChangeDraft={() => financialRecovery.ready && !debtRecovery && readRef.current.active && readRef.current.authorized && !writePending.current}
          onRecoveryHold={value => { invoiceUnresolved.current = value; }}
          recovery={recovery} onRecoveryChange={onRecoveryChange}
          onSubmit={async (body, validateReceipt) => {
            // Every invoice uses its retained actor/patient command and complete acknowledgement.
            if (!validateReceipt) return "uncertain";
            let outcome: InvoiceCommandOutcome = "uncertain";
            const created = await send(signal => fetch("/api/invoices", {
              method: "POST", headers: { "Content-Type": "application/json" }, signal,
              body: JSON.stringify({ patientId, ...body }),
            }), (response, payload) => {
              outcome = invoiceCommandOutcome(response.status, payload, validateReceipt?.(payload) === true, response.redirected);
              return outcome === "saved";
            }, true) as { clinical?: { links: { kind: string; planItemCreated: boolean; caseCreated: boolean; caseId: number | null }[] } } | null;
            if (readRef.current.active && created) {
              onClinicalChange?.();
              setMode("none");
              /* (INV-LINK D) ما فعلته الفاتورة بالعلاج — يُقال صراحةً بعد الحفظ. */
              const clinical = created.clinical?.links.filter((link) => link.kind === "clinical") ?? [];
              setLinkNotice(clinical.length === 0 ? null
                : `رُبطت الفاتورة بالعلاج: ${clinical.length} بند خطة${clinical.some((l) => l.planItemCreated) ? " (منها جديد)" : ""}`
                  + `${clinical.some((l) => l.caseCreated) ? " — وفُتحت حالة أولية تحتاج تقييم الطبيب" : clinical.some((l) => l.caseId) ? " — مربوطة بحالتها القائمة" : ""}.`);
            }
            return outcome;
          }}
        />
      ) : null}

      {mode === "legacy" && canAddLegacy ? <InvoiceForm key={`historical-${patientId}`}
        originControl={<TreatmentEntryChoice canAddLegacy={canAddLegacy} activeMode="legacy" disabled={!canStartTreatment || busy || !!recovery} onSelect={changeMode} />}
        historical patientId={patientId} base={base} services={services} onReloadCatalogue={() => void load()} busy={busy} selectionContextKey={selectionContextKey}
        financialRecovery={financialRecovery}
        canChangeDraft={() => financialRecovery.ready && !debtRecovery && readRef.current.active && readRef.current.authorized && !writePending.current}
        recovery={recovery} onRecoveryHold={value => { invoiceUnresolved.current = value; }} onRecoveryChange={onRecoveryChange}
        onSubmit={async (body, validateReceipt) => {
          if (!validateReceipt) return "uncertain";
          let outcome: InvoiceCommandOutcome = "uncertain";
          const saved = await send(signal => fetch(`/api/patients/${patientId}/historical-documents`, { method: "POST", headers: { "Content-Type": "application/json" }, signal, body: JSON.stringify(body) }),
            (response, payload) => { outcome = invoiceCommandOutcome(response.status, payload, validateReceipt(payload), response.redirected); return outcome === "saved"; }, true);
          if (readRef.current.active && saved) {
            onClinicalChange?.(); setMode("none"); setLegacyRefresh(value => value + 1);
            setLinkNotice("حُفظ الاتفاق التاريخي وربطت بنوده بالخطة والحالات. المتبقي وحده أضيف إلى الرصيد السابق، دون فاتورة أو سند للمدفوع القديم.");
          }
          return outcome;
        }} /> : null}

      {ledger && !loading && !error ? (
        <LegacyReconciliationPreview patientId={patientId} ready
          positions={ledger.legacyOpeningPositions} payments={ledger.payments} />
      ) : null}

      {mode === "none" && session && canHandleMoney(session.role) ? <DebtRepaymentPanel patientId={patientId} refreshKey={ledger} receptionCanCollect={ledger?.canCollect} receptionCanPrintOwnReceipts={ledger?.canPrintOwnReceipts}
        financialRecovery={financialRecovery}
        recovery={debtRecovery} onRecoveryChange={onDebtRecoveryChange} onHold={holdDebt}
        enabled={!maintenanceActive && financialRecovery.ready && !moneyRecovery && !historicalRecovery && !historicalCorrecting && !recovery && !revisionRecovery && correcting === null && !!ledger && !loading && !error && !busy && mode === "none"} onChanged={() => { void load(); onClinicalChange?.(); }} /> : null}

      {mode === "none" && ledger && !loading && !error ? <HistoricalDocuments patientId={patientId} refreshKey={ledger} enabled={!financialBlocked && !busy && !collectOpen && correctingReceipt === null} onCorrect={document => { if (!financialBlocked) { setHistoricalCorrecting(document); setNotice(null); } }} /> : null}
      {moneyRecovery && (session?.role !== "reception" || ledger?.canCollect === true) ? <MoneyCommandRecovery command={moneyRecovery} onDone={(message, paymentId) => { onMoneyRecoveryChange(null); setNotice(message); if (paymentId !== null) setLastReceiptId(paymentId); void load(); notifyFinancialChange(); }} /> : null}
      {admin && (historicalRecovery || historicalCorrecting) ? <HistoricalCorrection key={historicalRecovery?.documentId ?? historicalCorrecting!.id}
        original={historicalRecovery?.original ?? historicalCorrecting!} recovery={historicalRecovery} onRecoveryChange={onHistoricalRecoveryChange} financialRecovery={financialRecovery}
        onCancel={() => setHistoricalCorrecting(null)} onDone={message => { setHistoricalCorrecting(null); setNotice(message); void load(); onClinicalChange?.(); }} /> : null}

      {ledger ? (
        <LegacyBalanceArrangementPanel
          patientId={patientId}
          openingPositions={ledger.legacyOpeningPositions ?? []}
          arrangements={ledger.legacyBalanceArrangements ?? []}
          canManage={ledger.legacyArrangementAccess?.manage ?? false}
          onChanged={() => { void load(); }}
        />
      ) : null}

      {lastReceiptId && (session?.role !== "reception" || ledger?.payments.some(p => p.id === lastReceiptId && p.canPrint === true)) ? (
        <div className="mb-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-3 text-center">
          <p className="mb-2 text-sm font-bold text-emerald-800">سُجّلت الدفعة.</p>
          <a href={`/print/receipt/${lastReceiptId}`} target="_blank" rel="noopener"
            onClick={() => setLastReceiptId(null)}
            className="inline-block rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white">
            اطبع السند
          </a>
        </div>
      ) : null}

      {linkNotice ? (
        <p role="status" data-testid="invoice-clinical-notice" className="mb-3 rounded-xl border border-sky-200 bg-sky-50 p-2.5 text-xs font-bold text-sky-900">
          {linkNotice}
        </p>
      ) : null}

      {ledger && !loading && !error ? (
        <div id="saved-historical-agreements"><LegacyTreatmentAgreements patientId={patientId} refreshKey={legacyRefresh} onChanged={() => {
          if (!readRef.current.active) return; onClinicalChange?.(); void load();
        }} /></div>
      ) : null}

      {/* التحصيل الموحّد — نفس مكون التحصيل من كل الأبواب (المواصفة §٢٦) */}
      <CollectPaymentModal
        patientId={patientId}
        patientName="المريض"
        isOpen={collectOpen}
        onClose={() => setCollectOpen(false)}
        onSuccess={(paymentId) => {
          setCollectOpen(false);
          setLastReceiptId(paymentId);
          void load();
          notifyFinancialChange();
        }}
        invoices={(ledger?.invoices ?? [])
          .filter((invoice) => invoice.status === "open")
          .map((invoice) => ({
            id: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            totalMinor: invoice.totalMinor,
            discountMinor: invoice.discountMinor,
            /* (TD-05 owner review) عملة كل فاتورة معها — اختيارها يعرضها ويقترح
               تحصيلها بعملتها لا بعملة الدفاتر. */
            baseCurrency: invoice.baseCurrency,
          }))}
        /* (TD-05 owner review — Finding 5) خطة الاتفاق هدفٌ صريح للدفع المقدَّم
           قبل الفوترة — الدفعات عليها تسوّي دلو عملتها. */
        plans={(ledger?.plans ?? [])
          /* (INV-LEGACY) خطة الاتفاق التاريخي ليست هدف تحصيل: متبقيها يُحصَّل على الرصيد السابق. */
          .filter((plan) => plan.status === "active" && !plan.legacy)
          .map((plan) => ({
            id: plan.id,
            title: plan.title,
            baseCurrency: plan.baseCurrency,
          }))}
        /* (P1-5ب) رصيدٌ سابق مستحق بعملته — يُسدَّد بعملته. */
        openings={(ledger?.openings ?? [])
          .filter((opening) => opening.currency && (ledger?.balances?.[opening.currency]?.dueMinor ?? 0) > 0)
          .map((opening) => ({
            currency: opening.currency as Currency,
            dueMinor: Math.min(opening.amountMinor, ledger?.balances?.[opening.currency as Currency]?.dueMinor ?? 0),
          }))}
      />

      {approvalInvoice ? (
        <InsuranceApprovalDialog
          invoiceId={approvalInvoice.id}
          invoiceNumber={approvalInvoice.invoiceNumber}
          invoiceNetMinor={invoiceNet(approvalInvoice)}
          alreadyApprovedMinor={ledger?.insurance?.byInvoice?.[approvalInvoice.id]?.insuranceApprovedMinor ?? approvalInvoice.insuranceApprovedMinor ?? 0}
          currency={approvalInvoice.baseCurrency ?? base}
          todayIso={clinicDateString(new Date(), ledger?.clinicTimeZone ?? CLINIC_ZONE_FALLBACK)}
          onClose={() => setApprovalInvoice(null)}
          onSuccess={(msg) => {
            setApprovalInvoice(null);
            setNotice(msg);
            void load();
            notifyFinancialChange();
          }}
        />
      ) : null}

      {mode === "opening" && canAddOpening ? (
        <OpeningForm
          patientId={patientId} base={base} busy={busy} canEdit={canEditOpening}
          openings={ledger?.openings ?? (ledger?.opening ? [{ ...ledger.opening, currency: base }] : [])}
          onSubmit={async (body) => {
            const saved = await send(() => fetch("/api/opening-balances", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ patientId, ...body }),
            }));
            if (saved) setMode("none");
          }}
          onClear={async (reason, currency) => {
            const cleared = await send(() => fetch(
              `/api/opening-balances?patientId=${patientId}&currency=${currency}&reason=${encodeURIComponent(reason)}`, { method: "DELETE" },
            ));
            if (cleared) setMode("none");
          }}
        />
      ) : null}

      {/* خطط العلاج — الجسر بين الاتفاق والمال. تُعرض بقصتها لا برصيدها:
          خطة الأقساط تُفوتر بأقساطها (سنداتها فواتير ودفعات أدناه)، وخطة البنود
          تُفوتر بزياراتها الموقّعة. الرصيد أعلاه يبقى الرقم المعتمد وحده. */}
      {ledger && !loading && !error && (ledger.plans.length > 0 || accountDetails)
        ? renderTreatmentPlansSection(ledger, base, accountDetails)
        : null}

      {renderSavedInvoicesSection({
        ledger,
        patientId,
        base,
        session,
        admin,
        cancelledOnly,
        setCancelledOnly,
        financialBlocked,
        mode,
        busy,
        loading,
        error,
        collectOpen,
        correcting,
        correctingReceipt,
        setNotice,
        setApprovalInvoice,
        setCorrecting,
        setMaintenanceOpen,
        onLoad: () => void load(),
        onClinicalChange,
      })}

      {renderInvoiceArchiveSection({
        session,
        archiveListOpen,
        setArchiveListOpen,
        patientId,
        ledger,
        admin,
        financialBlocked,
        mode,
        busy,
        loading,
        error,
        collectOpen,
        correctingReceipt,
        setMaintenanceOpen,
      })}

      {admin && maintenanceActive && maintenanceSelection ? (
        maintenanceSelection.operation === "archive"
          ? <InvoiceArchive key={`archive:${maintenanceSelection.invoiceId}`} {...maintenanceProps} />
          : <InvoiceAddService key={`add-service:${maintenanceSelection.invoiceId}`} {...maintenanceProps} />
      ) : null}

      {admin && (revisionRecovery || correcting !== null) ? <InvoiceCorrection key={revisionRecovery?.invoiceId ?? correcting!}
        patientId={patientId} invoiceId={revisionRecovery?.invoiceId ?? correcting!} recovery={revisionRecovery}
        onRecoveryChange={onRevisionRecoveryChange} financialRecovery={financialRecovery}
        onCancel={() => setCorrecting(null)} onDone={message => { setCorrecting(null); setNotice(message); void load(); onClinicalChange?.(); }} /> : null}

      {renderPaymentsSection({
        ledger,
        patientId,
        base,
        session,
        admin,
        financialBlocked,
        correctingReceipt,
        setCorrectingReceipt,
        setNotice,
        setLastReceiptId,
        onLoad: () => void load(),
        onNotifyFinancialChange: notifyFinancialChange,
      })}
    </div>
  );
}

function InvoiceForm({ patientId, visitId, base, services, onReloadCatalogue, busy, historical = false, selectionContextKey = "", availableAdvances, canChangeDraft, onRecoveryHold, recovery, onRecoveryChange, onSubmit, financialRecovery, originControl }: {
  patientId: number; visitId?: number;
  base: Currency;
  services: Service[];
  onReloadCatalogue: () => void;
  busy: boolean;
  historical?: boolean;
  originControl?: ReactNode;
  selectionContextKey?: string;
  availableAdvances?: Ledger["availableAdvances"];
  canChangeDraft: () => boolean;
  onRecoveryHold: (hold: boolean) => void;
  recovery: InvoiceCommandState | null;
  onRecoveryChange: (command: InvoiceCommandState | null) => void;
  onSubmit: (body: Record<string, unknown>, validateReceipt?: (payload: unknown) => boolean) => Promise<InvoiceCommandOutcome>;
  financialRecovery: FinancialRecoveryControl;
}) {
  const summaryId = useId();
  const formSession = useSession();
  const canSubmit = canHandleMoney(formSession?.role);
  const authorityKey = JSON.stringify([formSession, visitId ?? null]);
  const authority = useMemo(() => ({ authorityKey, canSubmit }), [authorityKey, canSubmit]);
  // Preserve the revision this draft started from; another tab's completed save
  // must invalidate this draft rather than silently minting another operation.
  const journalRevision = useRef(financialRecovery.revision);
  /* مفاتيح ثابتة للأسطر: اختيار عدة أسنان يقسم السطر إلى أسطر، فلا يصلح الترتيب مفتاحًا. */
  const rowSeq = useRef(0);
  const nextRowKey = () => `row-${++rowSeq.current}`;
  const [rows, setRows] = useState<InvoiceRow[]>(() => [blankInvoiceRow("row-0")]);
  const [repaymentDraft, setRepaymentDraft] = useState<DebtRepaymentDraft>({ mode: "full", rows: [] });
  /* (INV-LINK TOOTH) نافذة «تحديد الأسنان» مفتوحة لهذا السطر (بمفتاحه). */
  const [toothDialogFor, setToothDialogFor] = useState<string | null>(null);
  const [splitNotice, setSplitNotice] = useState<string | null>(null);
  /* (INV-LINK B) مفتاح الإعادة لهذا النموذج: نقرةٌ مزدوجة أو ردٌّ ضائع يعيد الفاتورة نفسها لا فاتورةً ثانية. */
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey("inv"));
  const [selection, setSelection] = useState<InvoiceSelection | null>(null);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<InvoiceTemplateDraft | null>(null);
  const [templateCatalogReady, setTemplateCatalogReady] = useState(false);
  const [reviewedTemplate, setReviewedTemplate] = useState<{ owner: object; version: string } | null>(null);
  const commandRef = useRef<InvoiceCommandState | null>(null);
  const [commandState, setCommandState] = useState<InvoiceCommandState | null>(null);
  const commandLocked = !!commandState && !commandState.editing || !!recovery && !commandState;
  const editorEnabled = () => canChangeDraft() && (!commandRef.current && !recovery || commandRef.current?.editing === true);
  // Current permission, not a captured render, owns every grouped editor action.
  const editorMounted = useRef(true);
  const canEditRows = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    canEditRows.current = () => editorMounted.current && editorEnabled() && canSubmit && !busy;
  });
  useLayoutEffect(() => { editorMounted.current = true; return () => { editorMounted.current = false; }; }, []);
  const checkCanEditRows = useCallback(() => canEditRows.current(), []);
  const recordCommand = (next: InvoiceCommandState) => {
    commandRef.current = next; setCommandState(next); onRecoveryChange(next.outcome === "saved" ? null : next);
  };
  const submitCommand = async (body: Record<string, unknown>, expected: InvoiceTemplateReceiptExpectation | HistoricalReceiptExpectation | null, retry: false | "current" | "original" = false) => {
    if (!canSubmit || !canChangeDraft() || busy || commandRef.current?.outcome === "pending") return;
    if (!retry && commandRef.current && !commandRef.current.editing) return;
    const previous = commandRef.current;
    const submission = retry ? retry === "original" ? previous?.original : previous?.submission
      : expected ? { lease: retainInvoiceCommand(authority, body), expected, netMinor: net } : null;
    if (!submission || submission.lease.owner !== authority || submission.expected.owner !== authority) return;
    const exact = invoiceCommandForOwner(submission.lease, authority);
    if (!exact) return;
    const pending: InvoiceCommandState = { submission, original: previous?.original ?? submission, outcome: "pending", editing: false };
    recordCommand(pending); onRecoveryHold(true); setToothDialogFor(null);
    let outcome: InvoiceCommandOutcome = "uncertain";
    try {
      const durable = durableInvoiceCommand(pending);
      if (!await financialRecovery.reserve(durable, journalRevision.current)) {
        commandRef.current = null; setCommandState(null); return;
      }
      // Recheck the current owner after asynchronous storage, before POST.
      if (!canChangeDraft() || submission.lease.owner !== authority) return;
      outcome = await onSubmit(exact, payload => commandRef.current === pending
        && ("kind" in submission.expected ? readHistoricalReceipt(payload, submission.expected, authority) : readInvoiceCommandReceipt(payload, submission.expected, authority)) !== null);
      if (outcome === "saved") await financialRecovery.acknowledge(durable);
    }
    catch { outcome = "uncertain"; /* Includes failed durable acknowledgement after a verified server reply. */ }
    if (commandRef.current !== pending) return;
    recordCommand({ ...pending, outcome }); onRecoveryHold(outcome !== "saved");
  };
  const [doctorCatalog, setDoctorCatalog] = useState<{ patientId: number; owner: object; rows: { id: number; name: string }[] } | null>(null);
  const doctors = doctorCatalog?.patientId === patientId && doctorCatalog.owner === authority ? doctorCatalog.rows : [];
  useEffect(() => {
    if (!canSubmit) return;
    const controller = new AbortController();
    void fetch("/api/parties?kind=doctor", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        // Read only the already-authorized catalogue. Denied/malformed reads expose no fallback list.
        if (response.ok && Array.isArray(payload) && payload.every((entry) => record(entry)
          && positiveId(entry.id) && typeof entry.name === "string" && entry.kind === "doctor")) {
          setDoctorCatalog({ patientId, owner: authority, rows: payload.map((entry) => ({ id: entry.id as number, name: entry.name as string })) });
        } else setDoctorCatalog(null);
      }).catch(() => { if (!controller.signal.aborted) setDoctorCatalog(null); });
    return () => controller.abort();
  }, [patientId, authority, canSubmit]);
  const [historicalPaid, setHistoricalPaid] = useState("");
  const [historicalDate, setHistoricalDate] = useState("");
  const [historicalNote, setHistoricalNote] = useState("");
  const [discount, setDiscount] = useState("");
  /* (FIN-4) الخصم وتغيير سعر خدمة الدليل قراران مسبَّبان — والحد من الإعدادات يفرضه الخادم. */
  const [discountReason, setDiscountReason] = useState("");
  // Agreement currency changes replace each amount with its own catalogue price.
  // A manual amount belongs to its original currency and is never reinterpreted.
  const [currency, setCurrency] = useState<Currency>(base);
  const changeCurrency = (next: Currency) => {
    if (!editorEnabled() || next === currency) return;
    setSplitNotice(null);
    setCurrency(next); setDiscount(""); setDiscountReason(""); setHistoricalPaid("");
    setRepaymentDraft({ mode: "full", rows: [] });
    setRows(current => current.map(row => {
      const service = services.find(one => String(one.id) === row.serviceId);
      const price = service ? invoiceOfferedPrice(service, next) : null;
      return { ...row, price: price === null ? "" : formatAmount(price, next), priceReason: "" };
    }));
  };
  const selectorServices = computeSelectorServices(services, currency);

  // الحساب هنا بنفس دالة القراءة التي يستعملها الخادم: حسابٌ محلي بقواعد أخرى
  // يعطي رقمًا يخالف ما يُحفَظ، فيفقد المستخدم ثقته بالشاشة كلها.
  const manualTotal = useMemo(() => computeManualTotal(rows, services, currency), [rows, services, currency]);
  const previewAmount = (index: number) => computeRowPreviewAmount(rows[index], services, currency);

  /* (INV-LINK D) معاينة ما ستفعله الفاتورة بالعلاج: بند خطة قائم/جديد، حالة قائمة/أولية — قبل الحفظ. */
  const serviceOf = (serviceId: string) => services.find((item) => String(item.id) === serviceId);
  const isClinical = (serviceId: string) => {
    const service = serviceOf(serviceId);
    return service ? lineLinkage({ serviceId: service.id, category: service.category }).kind === "clinical" : false;
  };
  /* (INV-LINK TOOTH) كيف يُحدَّد سن البند — من فئة خدمته وحدها (المصدر نفسه الذي يفرضه الخادم). */
  const modeOf = (row: InvoiceRow): ToothScopeMode => invoiceToothMode(serviceOf(row.serviceId)?.category);
  const inputProblems = computeInputProblems(rows, services, currency);
  // Keep text/price/tooth drafts; only explicit identity selections expire on changed work/context.
  const selectionScope = JSON.stringify({ patientId, currency, base, selectionContextKey, templateDraft,
    catalog: services.map((service) => [service.id, service.name, service.category, invoiceOfferedPrice(service, currency), service.isActive, service.invoiceQuotes?.[currency]]),
    rows: rows.map(({ displayGroupId, ...row }) => { void displayGroupId; return row; }) });
  const selectionOwner = useMemo(() => ({ selectionScope, authority }), [selectionScope, authority]);
  const selected = selectionForOwner(selection, selectionOwner);
  // Changing any row identity or linkage input invalidates evidence during render, before the debounce/effect.
  const previewKey = JSON.stringify({ patientId, visitId, currency, discount, discountReason, historicalPaid, historicalDate, historicalNote, idempotencyKey, base, retry: previewRetry,
    authorityKey, selectionContextKey, existingPlanId: selected.existingPlanId, templateDraft,
    catalog: services.map((service) => [service.id, service.name, service.category, invoiceOfferedPrice(service, currency), service.isActive, service.invoiceQuotes?.[currency]]),
    rows: rows.map((row, index) => ({ row, index })).filter(({ row }) => row.serviceId || row.description.trim())
      .map(({ row, index }) => ({ key: row.key, clinical: isClinical(row.serviceId), inputProblem: inputProblems[index],
        serviceId: row.serviceId ? Number(row.serviceId) : undefined, description: row.description,
        catalogPriceMinor: serviceOf(row.serviceId) ? invoiceCatalogPrice(serviceOf(row.serviceId)!, currency) : undefined,
        priceQuote: serviceOf(row.serviceId)?.invoiceQuotes?.[currency],
        price: row.price, priceReason: row.priceReason, quantity: Number(row.quantity) || 1,
        caseId: isClinical(row.serviceId) && row.caseId ? Number(row.caseId) : undefined,
        planItemId: isClinical(row.serviceId) ? selected.itemIds.get(row.key) ?? null : null,
        doctorId: row.doctorId ? Number(row.doctorId) : undefined, ...toothPayload(modeOf(row), row) })),
  });
  const {
    previewOwner,
    currentPreview,
    historicalSource,
    historicalParsed,
    currentHistorical,
    historicalEvidence,
  } = useInvoiceFormPreviews({
    historical, canSubmit, commandLocked, patientId, currency, discount, discountReason,
    idempotencyKey, historicalPaid, historicalDate, historicalNote, previewKey, previewRetry,
    authority, services, doctors, doctorCatalog, role: formSession?.role ?? "",
  });
  const selectionEvidence = currentPreview?.requestKey === previewKey && currentPreview.status === "ready" ? currentPreview.selections : undefined;
  const currentTemplate = currentPreview?.requestKey === previewKey && currentPreview.status === "ready" ? currentPreview.template ?? null : null;
  const templatePreviewBlocked = !!templateDraft && (!templateCatalogReady || !currentTemplate
    || currentTemplate.lines.some(line => previewForRow(currentPreview, previewKey, currentPreview?.rows?.[line.line]?.key ?? "missing-template-row").status !== "ready"));
  const templateReviewed = !templateDraft || !!currentTemplate && reviewedTemplate?.owner === previewOwner && reviewedTemplate.version === currentTemplate.version;
  const total = manualTotal + (currentTemplate?.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceMinor, 0) ?? 0);
  const totalInvalid = !Number.isSafeInteger(total) || total < 0;
  const parsedDiscount = discount.trim() ? parseAmount(discount, currency) : 0;
  const discountInvalid = parsedDiscount === null;
  const discountMinor = parsedDiscount ?? 0;
  const net = Math.max(0, total - discountMinor);
  const historicalPaidMinor = historicalPaid.trim() ? parseAmount(historicalPaid, currency) : 0;
  const historicalRemaining = historicalPaidMinor !== null && historicalPaidMinor >= 0 && historicalPaidMinor <= net ? net - historicalPaidMinor : null;
  const applicableAdvanceMinor = computeApplicableAdvanceMinor({
    historical, availableAdvances, currency, existingPlanId: selected.existingPlanId,
    selectedItemIds: selected.itemIds, currentPreview,
  });
  const appliedAdvanceMinor = historical ? 0 : Math.min(net, applicableAdvanceMinor);
  const debtRemaining = historical ? historicalEvidence?.remainingMinor ?? historicalRemaining ?? 0 : Math.max(0, net - appliedAdvanceMinor);
  const repayment = readDebtRepaymentDraft(repaymentDraft, currency, debtRemaining);
  const clinicalPreviewBlocked = historical ? !historicalEvidence || historicalEvidence.requiresAllocationReview || historicalEvidence.lines.some(line => line.case.mode === "choose") : (rows.some(row => row.serviceId || row.description.trim()) && currentPreview?.status !== "ready") || rows.some((row) => isClinical(row.serviceId)
    && previewForRow(currentPreview, previewKey, row.key).status !== "ready");

  /* (INV-LINK TOOTH) لا يُحفظ بندٌ يحتاج سنًّا بلا سن — والخادم يرفضه أيضًا. */
  const toothProblems = rows.map((row) => row.serviceId ? toothProblem(modeOf(row), row) : null);
  const blockedLines = toothProblems.flatMap((problem, index) => problem ? [index + 1] : []);
  const expectedReceipt = () => buildExpectedInvoiceReceipt({
    templateDraft, currentTemplate, currentPreview, templatePreviewBlocked,
    clinicalPreviewBlocked, discountInvalid, repaymentOk: repayment.ok,
    repaymentValue: repayment.ok ? repayment.value : undefined,
    rows, services, currency, authority, patientId, visitId, discountMinor,
    existingPlanId: selected.existingPlanId,
  });
  // Presentation only: every child remains in the original ordered preview/save payload.
  // A chosen batch never absorbs another source merely because its price matches.
  const displayContext = {
    currency,
    modeOf,
    priceValue: (row: InvoiceRow) => row.price.trim() ? parseAmount(row.price, currency)
      : serviceOf(row.serviceId) ? invoiceOfferedPrice(serviceOf(row.serviceId)!, currency) : null,
    provenance: (row: InvoiceRow) => {
      const chosen = selected.itemIds.get(row.key);
      const proof = currentPreview?.byRow.get(row.key);
      const itemId = chosen ?? (proof?.item?.mode === "existing" ? proof.item.id : null);
      const source = (selectionEvidence?.itemChoices.get(row.key) ?? []).find(item => item.id === itemId);
      return itemId !== null && itemId !== undefined
        ? source ? `existing-plan:${source.planId}` : `unverified-item:${itemId}`
        : "new-manual-invoice";
    },
  };
  const displayGroups = buildInvoiceDisplayGroups(historical ? rows.map(row => ({ ...row, displayGroupId: null })) : rows, displayContext);
  const groupForRow = (key: string) => displayGroups.find(group => group.keys.includes(key));
  const editGroup = (keys: readonly string[], patch: Partial<InvoiceRow>) => {
    if (canEditRows.current()) setRows(current => canEditRows.current() ? patchDisplayGroupRows(current, keys, patch, displayContext) : current);
  };
  const dialogIndex = toothDialogFor === null ? -1 : rows.findIndex((row) => row.key === toothDialogFor);
  const dialogRow = dialogIndex >= 0 ? rows[dialogIndex] : null;
  const dialogGroup = dialogRow ? groupForRow(dialogRow.key) : undefined;

  // Reject dismissed or superseded dialog callbacks before changing canonical rows.
  const toothDialogSnapshot = useMemo(() => ({ rows, currency, toothDialogFor }), [rows, currency, toothDialogFor]);
  const currentToothDialog = useRef(toothDialogSnapshot);
  useLayoutEffect(() => { currentToothDialog.current = toothDialogSnapshot; }, [toothDialogSnapshot]);

  const confirmTeeth = (key: string, serviceId: string, expectedMode: ToothScopeMode, selection: ToothSelection) => {
    if (!canEditRows.current() || toothDialogSnapshot.toothDialogFor !== key
      || currentToothDialog.current !== toothDialogSnapshot) return;
    const index = rows.findIndex((row) => row.key === key);
    if (index < 0 || rows[index].serviceId !== serviceId || modeOf(rows[index]) !== expectedMode) { setToothDialogFor(null); return; }
    const mode = modeOf(rows[index]);
    const members = groupForRow(key)?.keys ?? [key];
    if (!historical && (mode === "per_tooth_episode" || mode === "multi_tooth_episode" || mode === "tooth_surfaces")) {
      const occupied = rows.find(other => !members.includes(other.key) && other.serviceId === serviceId
        && other.toothCode !== null && selection.teeth.includes(other.toothCode));
      if (occupied) {
        setSplitNotice(`سن ${occupied.toothCode} موجود في بند آخر لهذه الخدمة؛ عدّل بنده نفسه أو أزله منه أولًا.`);
        setToothDialogFor(null); return;
      }
    }
    setRows((current) => {
      const at = current.findIndex((row) => row.key === key);
      return !canEditRows.current() || at < 0 || current[at].serviceId !== serviceId || modeOf(current[at]) !== expectedMode
        ? current : historical ? applyHistoricalToothSelection(current, at, mode, selection, nextRowKey)
          : applyGroupedToothSelection(current, at, mode, selection, nextRowKey, { ...displayContext, memberKeys: groupForRow(key)?.keys });
    });
    const teeth = [...new Set(selection.teeth)].sort((a, b) => a - b);
    setSplitNotice(!historical && (mode === "per_tooth_episode" || mode === "multi_tooth_episode" || mode === "tooth_surfaces") && teeth.length > 1
      ? `الخدمة في بند واحد: ${teeth.length} أسنان × سعر الوحدة. يُحفظ ربط كل سن بالعلاج.` : null);
    setToothDialogFor(null);
  };

  if (!canSubmit) return <p role="status" className="text-sm text-slate-500">لا توجد صلاحية لإصدار فاتورة في الجلسة الحالية.</p>;
  return (
    <section className={`mb-4 ${workspace.workspace} ${historical ? workspace.legacy : ""}`} aria-label={historical ? "اتفاق تاريخي متعدد البنود" : "فاتورة جديدة"} data-testid="invoice-workspace">
      <header className={workspace.header}>
        <FileText size={24} aria-hidden="true" /><div><h3>{historical ? "اتفاق علاج بدأ قبل النظام" : "فاتورة واتفاق علاج جديد"}</h3>
        <p>الخدمات والأسنان والأسعار، ثم مراجعة الاتفاق وحفظه.</p></div>
      </header>
      {originControl}
      <div className={workspace.body}>
      {historical ? <p role="status" className={workspace.historicalNotice}>
        توثيق اتفاق سابق وربطه بالعلاج. يدخل المتبقي رصيدًا افتتاحيًا فقط، دون فاتورة أو سند للمدفوع قبل النظام.
      </p> : null}
      {renderInvoiceRecoveryBanners({
        historical, commandState, recovery, busy, authority, canChangeDraft, canSubmit,
        commandRef, setIdempotencyKey, recordCommand, onRecoveryHold, submitCommand,
        setReviewedTemplate, setPreviewRetry,
      })}
      <fieldset disabled={busy || commandLocked} className="min-w-0">
      <div className={workspace.layout}>
      <div className={workspace.services}>
      <div className={workspace.meta}>
        <label><span>{historical ? "عملة الاتفاق" : "عملة الفاتورة"}</span>
          <select value={currency} onChange={event => changeCurrency(event.target.value as Currency)} aria-label={historical ? "عملة الاتفاق" : "عملة الفاتورة"}>
            {CURRENCIES.map(option => <option key={option} value={option}>{CURRENCY_LABEL[option]}</option>)}
          </select>
        </label>
        {historical ? <label><span>تاريخ الاتفاق الأصلي</span><input aria-label="تاريخ المعلومات التاريخية" value={historicalDate} onChange={event => { if (canEditRows.current()) setHistoricalDate(event.target.value); }} type="date" /></label>
          : <div><span>تاريخ الإصدار</span><time dir="ltr">{clinicDateString(new Date(), CLINIC_ZONE_FALLBACK)}</time></div>}
      </div>
      {historical ? <label className="mb-3 block text-xs font-bold">ملاحظة الاتفاق التاريخي<input aria-label="ملاحظة الاتفاق التاريخي" className="mt-1 w-full" maxLength={300} value={historicalNote} onChange={event => { if (canEditRows.current()) setHistoricalNote(event.target.value); }} /></label> : null}
      <h4 className={workspace.sectionTitle}>الخدمات العلاجية</h4>
      {!historical ? <button type="button" disabled={busy} aria-expanded={templateOpen}
        onClick={() => { if (editorEnabled()) setTemplateOpen(open => !open); }}
        className="mb-3 min-h-11 rounded-xl border border-sky-300 px-3 text-sm font-bold">{templateOpen ? "إخفاء اختيار القالب" : "اختيار قالب علاج"}</button> : null}
      {templateOpen ? <InvoiceTemplatePicker patientId={patientId} authorityKey={authorityKey}
        services={services} doctors={doctors} disabled={busy || commandLocked} draft={templateDraft}
        allowManual={!commandState && !recovery} onCatalogReady={setTemplateCatalogReady}
        onChange={draft => {
          if (!draft && (commandRef.current || recovery)) return;
          if (editorEnabled() && canSubmit && !busy) setTemplateDraft(draft);
        }}
        evidence={currentTemplate && currentPreview ? { template: currentTemplate, byRow: currentPreview.byRow } : null} /> : null}
      {!templateDraft && (commandState && invoiceCommandHasTemplate(commandState.original.lease) || recovery && invoiceCommandHasTemplate(recovery.original.lease)) ? <p role="status" className="mb-3 text-xs text-amber-800">الطلب المحفوظ مرتبط بقالب. تحقّق من الطلب الأصلي، أو اختر قالبًا صراحةً بعد السماح بالتعديل؛ لن يُرسل طلب يدوي بديل.</p> : null}
      {templateDraft ? <section className="mb-3 rounded-xl border border-sky-200 p-3" aria-label="معاينة بنود القالب وجلساته" data-testid="invoice-template-preview">
        <h4 className="text-sm font-bold">{templateDraft.template.name} — مراجعة بنود القالب</h4>
        {currentTemplate ? <ol className="mt-2 space-y-2">{currentTemplate.lines.map(line => <li key={currentPreview?.rows?.[line.line]?.key ?? "missing-template-row"} className="min-w-0 break-words rounded-lg bg-slate-50 p-2 text-xs">
          <p className="font-bold">{line.description} · {line.toothCode !== null ? `سن ${line.toothCode}` : line.scope ?? "سجلات دون موضع علاجي"} · {formatMoney(line.unitPriceMinor * line.quantity, currency)}</p>
          {line.priceQuote ? <p data-testid={`invoice-template-price-source-${line.line}`}>{line.priceQuote.source === "converted"
            ? `سعر محوّل مقترح من اليمني · سعر الصرف ${line.priceQuote.rate} ر.ي لكل ${currency} · تقريب لأقرب وحدة كاملة`
            : "سعر صريح مسجّل بعملة الفاتورة"}</p> : null}
          <p>الكمية: {line.quantity} · {line.sessions} جلسات</p>
          <ol className="mt-1 list-inside list-decimal">{line.sessionPlan.map(session => <li key={session.visitKey}>{session.visitTitle} — {session.title} · {session.minutes} دقيقة · بعد {session.afterDays} يوم</li>)}</ol>
          {(() => { const proof = currentPreview?.byRow.get(currentPreview?.rows?.[line.line]?.key ?? "missing-template-row"); return proof?.refusalMessage ? <p role="alert" className="mt-1 text-amber-800">{proof.refusalMessage}</p> : null; })()}
        </li>)}</ol> : <p role="status" className="mt-2 text-xs">{currentPreview?.message ?? "بانتظار المعاينة المعتمدة؛ لم يُعتمد مبلغ أو جدول بديل."}</p>}
        <button type="button" disabled={busy} onClick={() => { if (editorEnabled()) setPreviewRetry(value => value + 1); }}
          className="mt-2 min-h-11 rounded-lg border px-3 text-xs font-bold">تحديث معاينة القالب</button>
        <label className="mt-2 flex min-h-11 items-center gap-2 text-xs font-bold">
          <input type="checkbox" aria-label="راجعت بنود القالب ومبلغه وجدول جلساته" checked={templateReviewed}
            disabled={busy || templatePreviewBlocked} onChange={event => {
              if (!editorEnabled() || templatePreviewBlocked || !currentTemplate) return;
              setReviewedTemplate(event.target.checked ? { owner: previewOwner, version: currentTemplate.version } : null);
            }} />راجعت بنود القالب ومبلغه وجدول جلساته
        </label>
        <p className="mt-1 text-xs text-slate-500">الجلسات مغطاة بهذه الفاتورة ولا تعني تحصيلًا أو موافقة سريرية. يمكن قبض دفعات جزئية لاحقًا؛ هذا ليس جدول أقساط جديدًا.</p>
      </section> : null}
      {!historical && (rows.some((row) => isClinical(row.serviceId)) || templateDraft) ? renderInvoiceExistingPlanSection({
        selectionEvidence, selected, selectionOwner, busy, setSelection,
      }) : null}
      {splitNotice ? (
        <p role="status" data-testid="invoice-split-notice"
          className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
          {splitNotice}
        </p>
      ) : null}
      <div aria-hidden="true" className={workspace.tableHead}><span>الخدمة</span><span>الأسنان / النطاق</span><span>الطبيب</span><span>سعر الوحدة<br />{currency}</span><span>الكمية</span><span>الإجمالي<br />{currency}</span><span /></div>
      {displayGroups.map((group) => renderInvoiceLineGroupCard({
        group, rows, historical, currency, services, selectorServices, doctors, doctorCatalog,
        busy, inputProblems, toothProblems, currentPreview, previewKey, selected, selectionEvidence,
        selectionOwner, historicalEvidence, historicalParsed, currentHistorical, displayContext,
        checkCanEditRows, serviceOf, isClinical, modeOf, previewAmount, nextRowKey, editGroup,
        setRows, setSplitNotice, setToothDialogFor, setSelection, setPreviewRetry,
      }))}

      <button type="button"
        onClick={() => { if (canEditRows.current()) setRows((current) => [...current, blankInvoiceRow(nextRowKey())]); }}
        className={workspace.addLine} aria-label="+ بند آخر">
        <Plus size={17} aria-hidden="true" /> إضافة خدمة علاجية
      </button>
      </div>
      <aside id={summaryId} className={workspace.summary} aria-label="ملخص الاتفاق والسداد" data-testid="invoice-financial-summary">
        <section className={workspace.summaryCard}>
          <h4><Calculator size={19} aria-hidden="true" /> ملخص الاتفاق المالي</h4>
          <dl>
            <div><dt>إجمالي الخدمات</dt><dd>{totalInvalid || inputProblems.some(Boolean) ? "راجع البنود" : formatMoney(total, currency)}</dd></div>
            <div className={workspace.discountRow}><dt><label htmlFor={`${summaryId}-discount`}>خصم الاتفاق</label></dt><dd>
              <input id={`${summaryId}-discount`} value={discount} onChange={event => { if (canEditRows.current()) setDiscount(event.target.value); }} inputMode="decimal" dir="ltr" placeholder="0" aria-label="الخصم" />
            </dd></div>
            {discountMinor > 0 ? <div className={workspace.discountReason}><dt>سبب الخصم</dt><dd><input value={discountReason} onChange={event => { if (canEditRows.current()) setDiscountReason(event.target.value); }} aria-label="سبب الخصم" maxLength={300} placeholder="سبب الخصم المعتمد" /></dd></div> : null}
            <div className={workspace.net}><dt>صافي المبلغ المتفق عليه</dt><dd>{totalInvalid || inputProblems.some(Boolean) || templateDraft && !currentTemplate ? "بانتظار اكتمال البنود" : formatMoney(net, currency)}</dd></div>
            {historical ? <div><dt><label htmlFor={`${summaryId}-paid`}>المدفوع قبل النظام</label></dt><dd><input id={`${summaryId}-paid`} aria-label="المدفوع قبل النظام" value={historicalPaid} onChange={event => { if (canEditRows.current()) setHistoricalPaid(event.target.value); }} inputMode="decimal" dir="ltr" placeholder="0" /></dd></div>
              : null}
            {historical ? <div className={workspace.remaining}><dt>المتبقي التاريخي الافتتاحي</dt><dd>{totalInvalid || inputProblems.some(Boolean) || historical && historicalRemaining === null ? "راجع المبالغ" : formatMoney(historicalRemaining ?? 0, currency)}</dd></div> : null}
          </dl>
          {historicalRemaining === null && historical ? <p role="alert">راجع المدفوع السابق؛ لا يتجاوز المتفق عليه بعد الخصم.</p> : null}
          <p className={workspace.moneyNote}>{historical ? "المدفوع قبل النظام للتوثيق فقط؛ دون سند قبض أو حركة صندوق." : "حفظ الفاتورة لا يثبت تحصيلًا. التحصيل الفعلي بسند قبض."}</p>
        </section>
        {historicalEvidence && historicalEvidence.remainingMinor !== historicalRemaining ? <section className={workspace.accountContext}>
          <h4>الرصيد السابق القائم والاتفاق الجديد</h4>
          <p>كامل الرصيد السابق بعد الاتفاق: <strong>{formatMoney(historicalEvidence.remainingMinor, currency)}</strong></p>
          <p>المستحق الفعلي للحساب: <strong>{formatMoney(historicalEvidence.accountDueMinor, currency)}</strong></p>
          <p>جدول السداد يغطي كامل الرصيد السابق بهذه العملة.</p>
        </section> : null}
        {!historical && appliedAdvanceMinor > 0 ? (
          <p role="status" data-testid="invoice-advance-summary"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">
            سيُخصَّص من المقدم المتاح تلقائيًا: {formatMoney(appliedAdvanceMinor, currency)} — المتبقي للسداد/الأقساط: {formatMoney(debtRemaining, currency)}
          </p>
        ) : null}
        <DebtRepaymentEditor compact value={repaymentDraft} onChange={value => { if (editorEnabled()) setRepaymentDraft(value); }}
          currency={currency} remainingMinor={debtRemaining} today={clinicDateString(new Date(), CLINIC_ZONE_FALLBACK)} disabled={busy || commandLocked || !canSubmit} />
      </aside>
      <div className={workspace.saveActions}>
      {blockedLines.length > 0 ? (
        <p role="alert" data-testid="invoice-save-blocked"
          className="mb-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
          لا يمكن حفظ الفاتورة قبل تحديد السن من مخطط الأسنان — {blockedLines.length === 1 ? `البند ${blockedLines[0]}` : `البنود ${blockedLines.join("، ")}`}.
        </p>
      ) : null}
      <button
        onClick={() => {
          if (historical) {
            if (!formSession || !historicalEvidence || !historicalParsed?.ok || !repayment.ok || clinicalPreviewBlocked || !editorEnabled() || busy || commandLocked) return;
            const body = { ...historicalSource, repaymentTerms: repayment.value, repaymentRemainingMinor: historicalEvidence.remainingMinor, repaymentVersion: historicalEvidence.scheduleVersion, repaymentSourceHash: historicalEvidence.sourceHash };
            const input = { ...historicalParsed.value, repaymentTerms: repayment.value, repaymentRemainingMinor: historicalEvidence.remainingMinor, repaymentVersion: historicalEvidence.scheduleVersion, repaymentSourceHash: historicalEvidence.sourceHash };
            void submitCommand(body, { kind: "historical", owner: authority, patientId, currency, createdBy: formSession.username, input, preview: historicalEvidence }); return;
          }
          const retained = commandRef.current?.original ?? recovery?.original;
          const retainedTemplate = retained && invoiceCommandHasTemplate(retained.lease);
          if (!templateDraft && retainedTemplate) return;
          if (!canSubmit || !editorEnabled() || busy || !repayment.ok || totalInvalid || discountInvalid || blockedLines.length > 0 || inputProblems.some(Boolean) || clinicalPreviewBlocked || templatePreviewBlocked || !templateReviewed) return;
          const body = {
            currency, ...(visitId !== undefined ? { visitId } : {}),
            repaymentTerms: repayment.value,
            existingPlanId: selected.existingPlanId,
            ...(templateDraft && currentTemplate ? { templateSelection: { ...templateDraft.selection, version: currentTemplate.version } } : {}),
            discount,
            discountReason,
            items: rows
              .filter((row) => row.serviceId || row.description.trim())
              .map((row) => ({
                serviceId: row.serviceId ? Number(row.serviceId) : undefined,
                catalogPriceMinor: serviceOf(row.serviceId) ? invoiceCatalogPrice(serviceOf(row.serviceId)!, currency) : undefined,
                priceQuote: serviceOf(row.serviceId)?.invoiceQuotes?.[currency],
                doctorId: row.doctorId ? Number(row.doctorId) : undefined,
                description: row.description,
                price: row.price,
                priceReason: row.priceReason,
                quantity: Number(row.quantity) || 1,
                ...toothPayload(modeOf(row), row),
                caseId: isClinical(row.serviceId) && row.caseId ? Number(row.caseId) : undefined,
                planItemId: isClinical(row.serviceId) ? selected.itemIds.get(row.key) ?? null : null,
              })),
            idempotencyKey,
          };
          const expected = expectedReceipt(); if (expected) void submitCommand(body, expected);
        }}
        disabled={!canSubmit || busy || !repayment.ok || commandLocked || (!templateDraft && Boolean((commandState || recovery) && invoiceCommandHasTemplate((commandState ?? recovery)!.original.lease))) || totalInvalid || discountInvalid || blockedLines.length > 0 || inputProblems.some(Boolean) || clinicalPreviewBlocked || templatePreviewBlocked || !templateReviewed || (!templateDraft && !rows.some((row) => row.serviceId || row.description.trim()))}
        className={workspace.save}
      >
        <Save size={19} aria-hidden="true" />{historical ? "احفظ الاتفاق التاريخي" : "احفظ الفاتورة"}
      </button>
      {(historical ? currentHistorical : currentPreview)?.status === "unavailable" || (historical ? currentHistorical : currentPreview)?.status === "refused" ? <button type="button" disabled={busy || commandLocked || !canSubmit} className={workspace.review} onClick={() => { if (editorEnabled()) { onReloadCatalogue(); setPreviewRetry(value => value + 1); } }}>تحديث الأسعار والمعاينة</button> : null}
      {((historical ? currentHistorical : currentPreview)?.message || inputProblems.some(Boolean)) ? <p role="alert" data-testid="invoice-save-reason" className="text-sm font-bold text-rose-800">{inputProblems.find(Boolean) || (historical ? currentHistorical : currentPreview)?.message}</p> : null}
      </div>
      </div>
      </fieldset>
      {discountInvalid ? <p role="alert" className="mt-2 text-xs text-red-700">اكتب خصمًا صحيحًا قبل الحفظ؛ لم يُرسل الطلب.</p> : null}
      {totalInvalid ? <p role="alert" className="mt-2 text-xs text-red-700">مجموع البنود خارج النطاق الآمن؛ راجع البنود قبل الحفظ.</p> : null}
      </div>
      {dialogRow ? (
        <ToothSelectionDialog
          key={`${patientId}:${dialogRow.key}:${dialogRow.serviceId}:${modeOf(dialogRow)}`}
          patientId={patientId}
          mode={modeOf(dialogRow)}
          serviceName={serviceOf(dialogRow.serviceId)?.name ?? dialogRow.description}
          initial={!historical && dialogGroup ? selectionOfDisplayGroup(dialogGroup) : selectionOfRow(dialogRow)}
          groupedInvoice={!historical}
          purpose={historical ? "legacy_agreement" : "invoice"}
          onConfirm={(selection) => confirmTeeth(dialogRow.key, dialogRow.serviceId, modeOf(dialogRow), selection)}
          onCancel={() => setToothDialogFor(null)}
        />
      ) : null}
    </section>
  );
}
