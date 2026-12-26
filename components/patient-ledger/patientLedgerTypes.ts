import type { ReactNode } from "react";
import type { Balance, Currency } from "@/lib/money";
import type { PatientInsuranceSummary } from "@/lib/insurance";
import type { InvoiceCatalogService } from "@/lib/invoice-catalog-price";
import type { InvoiceTemplateReceiptExpectation } from "@/lib/invoice-template-receipt";
import type { HistoricalReceiptExpectation } from "@/lib/historical-document-receipt";
import type { InvoiceCommandLease, InvoiceCommandOutcome } from "@/lib/invoice-command-recovery";
import type { LegacyArrangementView, LegacyOpeningPosition } from "../LegacyBalanceArrangementPanel";
import { emptyToothFields, type ToothRowLike } from "../dental/invoice-tooth-selection";

export interface Service extends InvoiceCatalogService {
  id: number;
  name: string;
  category: string | null;
  priceMinor: number;
  priceProvisional?: boolean;
}

export interface InvoiceItem {
  id: number;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  totalMinor: number;
}

export interface Invoice {
  id: number;
  invoiceNumber: string;
  status: "open" | "paid" | "cancelled";
  patientId?: number;
  totalMinor: number;
  discountMinor: number;
  note: string | null;
  createdAt: string;
  items: InvoiceItem[];
  baseCurrency: Currency;
  insuranceApprovedMinor?: number;
}

export interface Payment {
  id: number;
  canPrint?: boolean;
  receiptNumber: string;
  invoiceId: number | null;
  kind: "payment" | "refund";
  amountMinor: number;
  currency: Currency;
  exchangeRate: number;
  baseAmountMinor: number;
  method: string;
  note: string | null;
  createdAt: string;
  planId?: number | null;
  openingCurrency?: Currency | null;
}

export interface OpeningBalance {
  patientId: number;
  amountMinor: number;
  asOfDate: string;
  note: string | null;
  /** (P1-5ب) عملة الرصيد — يبقى بها. */
  currency?: Currency;
}

export interface PlanSummary {
  currentAgreement?: { totalMinor: number; paidMinor: number; remainingMinor: number };
  agreementReviewRequired?: boolean;
  id: number;
  title: string;
  status: "active" | "completed" | "cancelled";
  totalMinor: number;
  consented: boolean;
  baseCurrency?: Currency;
  /** (INV-LEGACY) خطة اتفاقٍ تاريخي — مالها في الرصيد السابق لا في الخطة. */
  legacy?: boolean;
  legacyItemCount?: number;
  ordinaryItemsProgress?: { count: number; doneCount: number; doneMinor: number; remainingMinor: number } | null;
  installments: {
    paidMinor: number; remainingMinor: number; overdueMinor: number;
    nextDueDate: string | null; nextDueAmountMinor: number; paidCount: number; count: number;
  } | null;
  items: { count: number; doneCount: number; doneMinor: number; remainingMinor: number } | null;
}

export interface Ledger {
  clinicTimeZone?: string;
  invoices: Invoice[];
  payments: Payment[];
  opening: OpeningBalance | null;
  /** (P1-5ب) الأرصدة الافتتاحية بعملاتها. */
  openings?: OpeningBalance[];
  /** (DAY1) من يضيف/يعدّل الرصيد السابق — من الخادم. */
  openingAccess?: { add: boolean; edit: boolean };
  canCollect?: boolean;
  canPrintOwnReceipts?: boolean;
  canCancelMistakenInvoices?: boolean;
  balance: Balance;
  baseCurrency: Currency;
  plans: PlanSummary[];
  /* (TD-05) أرصدة مستقلة لكل عملة — الرصيد المفرد القديم هو دلو العملة الأساسية. */
  balances?: Record<Currency, Balance>;
  /** (RC-1) المتبقي غير المعكوس من كل سند قبض — يصل للمدير وحده. */
  receiptRemaining?: Record<string, number>;
  /** Display evidence is validated independently and never controls collection. */
  receiptProvenance?: unknown;
  /** (P0-C) ترتيب تحصيل الرصيد القديم — ميتاداتا فقط، بلا principal جديد. */
  legacyBalanceArrangements?: LegacyArrangementView[];
  legacyOpeningPositions?: LegacyOpeningPosition[];
  legacyArrangementAccess?: { manage: boolean };
  /** Server-owned, canonical evidence. Absence says nothing about settlement. */
  installmentRecovery?: unknown;
  /** Documented insurer approvals, per-invoice splits, and patient credit balance alerts. */
  insurance?: PatientInsuranceSummary;
  /** Read-only summary of unallocated advance balances for matching invoice repayment schedules. */
  availableAdvances?: {
    generalYerMinor: number;
    byPlanId: Record<string, { currency: Currency; availableMinor: number }>;
  };
}

export const STATUS_LABEL: Record<Invoice["status"], string> = {
  open: "مفتوحة",
  paid: "مسدّدة",
  cancelled: "ملغاة",
};

export const EMPTY_BALANCE: Balance = { billedMinor: 0, collectedMinor: 0, openingMinor: 0, dueMinor: 0 };

export type InvoiceRecoveryView =
  | { kind: "recorded" | "unavailable" | "review" }
  | { kind: "recovery"; remainingMinor: number; currency: Currency; accountCreditReview: boolean };

export type InvoiceSubmission = {
  lease: InvoiceCommandLease;
  expected: InvoiceTemplateReceiptExpectation | HistoricalReceiptExpectation;
  netMinor: number;
};

export type InvoiceCommandState = {
  submission: InvoiceSubmission;
  original: InvoiceSubmission;
  outcome: InvoiceCommandOutcome | "pending";
  editing: boolean;
};

export type RetainedInvoiceRecovery = {
  patientId: number;
  principal: string;
  command: InvoiceCommandState;
};

export interface PatientLedgerProps {
  receptionSchedules?: boolean;
  receptionCanCollect?: boolean;
  receptionCanPrintOwnReceipts?: boolean;
  bookingVersion?: number;
  patientId: number;
  /** Trusted calling visit context; independent entry leaves this undefined. */
  visitId?: number;
  selectionContextKey?: string;
  onClinicalChange?: () => void;
  entryRequestKey?: number;
  onEntryRequestConsumed?: (key: number) => void;
  onNavigationGuardChange?: (guard: () => boolean) => () => void;
  accountDetails?: ReactNode;
}

export type InvoiceRow = ToothRowLike & {
  displayGroupId?: string | null;
  doctorId: string;
  serviceId: string;
  description: string;
  price: string;
  quantity: string;
  priceReason: string;
  manual?: boolean;
};

export const blankInvoiceRow = (key: string): InvoiceRow => ({
  key,
  doctorId: "",
  serviceId: "",
  description: "",
  price: "",
  quantity: "1",
  priceReason: "",
  caseId: "",
  ...emptyToothFields("none"),
});

export const ignoreDebtHold = () => {};
