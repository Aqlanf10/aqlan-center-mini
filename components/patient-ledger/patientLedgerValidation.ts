import { CURRENCIES, isCurrency, type Balance, type Currency } from "@/lib/money";
import { FinancialRecoveryError, type FinancialCommand } from "@/lib/financial-command-journal";
import type { LegacyArrangementView, LegacyOpeningPosition } from "../LegacyBalanceArrangementPanel";
import {
  EMPTY_BALANCE,
  type Invoice,
  type InvoiceCommandState,
  type InvoiceItem,
  type Ledger,
  type OpeningBalance,
  type Payment,
  type PlanSummary,
} from "./patientLedgerTypes";

export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export const nonnegativeMinor = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The API's consumed wire contract, including existing optional/legacy fields.
 * Do not coerce, drop rows, invent zero or cast an object into financial truth.
 * Match db.ts toMinor/DTOs and the existing pure summary mappings: signed
 * historical values and nullable references are preserved, not reclassified.
 * Recovery evidence remains unknown and is checked independently per invoice. */
const signedMinor = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string";
const nullableId = (value: unknown): value is number | null => value === null || signedMinor(value);
const moneyFields = (value: Record<string, unknown>, keys: readonly string[]) => keys.every((key) => signedMinor(value[key]));

function isInvoiceItem(value: unknown): value is InvoiceItem {
  return record(value) && signedMinor(value.id) && typeof value.description === "string"
    && signedMinor(value.quantity) && signedMinor(value.unitPriceMinor) && signedMinor(value.totalMinor);
}

function isInvoice(value: unknown): value is Invoice {
  return record(value) && signedMinor(value.id) && typeof value.invoiceNumber === "string"
    && (value.patientId === undefined || signedMinor(value.patientId))
    && (value.status === "open" || value.status === "paid" || value.status === "cancelled")
    && signedMinor(value.totalMinor) && signedMinor(value.discountMinor) && isCurrency(value.baseCurrency)
    && nullableText(value.note) && typeof value.createdAt === "string"
    && Array.isArray(value.items) && value.items.every(isInvoiceItem);
}

function isPayment(value: unknown): value is Payment {
  return record(value) && signedMinor(value.id) && typeof value.receiptNumber === "string" && nullableId(value.invoiceId)
    && (value.kind === "payment" || value.kind === "refund") && signedMinor(value.amountMinor)
    && isCurrency(value.currency) && typeof value.exchangeRate === "number" && Number.isFinite(value.exchangeRate)
    && signedMinor(value.baseAmountMinor) && typeof value.method === "string" && nullableText(value.note)
    && typeof value.createdAt === "string" && (value.planId === undefined || nullableId(value.planId))
    && (value.openingCurrency === undefined || value.openingCurrency === null || isCurrency(value.openingCurrency));
}

function isOpening(value: unknown): value is OpeningBalance {
  return record(value) && signedMinor(value.patientId) && signedMinor(value.amountMinor)
    && typeof value.asOfDate === "string" && nullableText(value.note)
    && (value.currency === undefined || isCurrency(value.currency));
}

function isBalance(value: unknown): value is Balance {
  return record(value) && moneyFields(value, ["billedMinor", "collectedMinor", "openingMinor", "dueMinor"]);
}

function isPlanSummary(value: unknown): value is PlanSummary {
  if (!record(value) || !signedMinor(value.id) || typeof value.title !== "string"
    || (value.status !== "active" && value.status !== "completed" && value.status !== "cancelled")
    || !signedMinor(value.totalMinor) || typeof value.consented !== "boolean"
    || (value.baseCurrency !== undefined && !isCurrency(value.baseCurrency))
    || (value.legacy !== undefined && typeof value.legacy !== "boolean")) return false;
  if (value.legacy === true) {
    if (!positiveId(value.legacyItemCount)) return false;
    const ordinary = value.ordinaryItemsProgress;
    if (ordinary !== null && (!record(ordinary) || !nonnegativeMinor(ordinary.count) || !nonnegativeMinor(ordinary.doneCount)
      || !nonnegativeMinor(ordinary.doneMinor) || !nonnegativeMinor(ordinary.remainingMinor))) return false;
  }
  const installments = value.installments;
  if (installments !== null && (!record(installments)
    || !moneyFields(installments, ["paidMinor", "remainingMinor", "overdueMinor", "nextDueAmountMinor"])
    || !nullableText(installments.nextDueDate) || !signedMinor(installments.paidCount) || !signedMinor(installments.count))) return false;
  const items = value.items;
  return items === null || (record(items) && signedMinor(items.count) && signedMinor(items.doneCount)
    && moneyFields(items, ["doneMinor", "remainingMinor"]));
}

function isLegacyOpening(value: unknown): value is LegacyOpeningPosition {
  return record(value) && isCurrency(value.currency) && moneyFields(value, ["openingMinor", "settledMinor", "remainingMinor"]);
}

function isLegacyArrangement(value: unknown): value is LegacyArrangementView {
  if (!record(value) || !signedMinor(value.id) || !isCurrency(value.currency)
    || (value.cadence !== "per_visit" && value.cadence !== "monthly")
    || !moneyFields(value, ["installmentMinor", "startingDueMinor"]) || !nullableText(value.firstDueDate)
    || !nullableText(value.note) || !record(value.progress)) return false;
  return moneyFields(value.progress, ["currentOpeningDueMinor", "paidSinceStartMinor", "arrangementRemainingMinor",
    "suggestedMinor", "overdueMinor", "nextDueAmountMinor"])
    && nullableText(value.progress.nextDueDate) && typeof value.progress.completed === "boolean";
}

export function isLedgerRead(value: unknown): value is Ledger {
  if (!record(value) || !Array.isArray(value.invoices) || !value.invoices.every(isInvoice)
    || !Array.isArray(value.payments) || !value.payments.every(isPayment)
    || !Array.isArray(value.plans) || !value.plans.every(isPlanSummary)
    || (value.opening !== null && !isOpening(value.opening)) || !isBalance(value.balance)
    || !isCurrency(value.baseCurrency)) return false;
  if (value.clinicTimeZone !== undefined && typeof value.clinicTimeZone !== "string") return false;
  if (value.openings !== undefined && (!Array.isArray(value.openings) || !value.openings.every(isOpening))) return false;
  const balances = value.balances;
  if (balances !== undefined && (!record(balances) || !CURRENCIES.every((currency) => isBalance(balances[currency])))) return false;
  if (value.openingAccess !== undefined && (!record(value.openingAccess)
    || typeof value.openingAccess.add !== "boolean" || typeof value.openingAccess.edit !== "boolean")) return false;
  if (value.receiptRemaining !== undefined && (!record(value.receiptRemaining)
    || !Object.values(value.receiptRemaining).every(signedMinor))) return false;
  if (value.legacyBalanceArrangements !== undefined && (!Array.isArray(value.legacyBalanceArrangements)
    || !value.legacyBalanceArrangements.every(isLegacyArrangement))) return false;
  if (value.legacyOpeningPositions !== undefined && (!Array.isArray(value.legacyOpeningPositions)
    || !value.legacyOpeningPositions.every(isLegacyOpening))) return false;
  if (value.canCancelMistakenInvoices !== undefined && typeof value.canCancelMistakenInvoices !== "boolean") return false;
  if (value.availableAdvances !== undefined) {
    if (!record(value.availableAdvances) || !signedMinor(value.availableAdvances.generalYerMinor)
      || !record(value.availableAdvances.byPlanId)
      || !Object.values(value.availableAdvances.byPlanId).every((entry) =>
        record(entry) && isCurrency(entry.currency) && signedMinor(entry.availableMinor))) return false;
  }
  return value.legacyArrangementAccess === undefined || (record(value.legacyArrangementAccess)
    && typeof value.legacyArrangementAccess.manage === "boolean");
}

/* (TD-05) أدوات عرض الأرصدة متعددة العملات. */
export function activeBalances(ledger: Ledger): { currency: Currency; bucket: Balance }[] {
  const balances = ledger.balances
    ?? { YER: ledger.balance, SAR: EMPTY_BALANCE, USD: EMPTY_BALANCE } as Record<Currency, Balance>;
  return CURRENCIES
    .map((currency) => ({ currency, bucket: balances[currency] ?? EMPTY_BALANCE }))
    .filter(({ bucket }) =>
      bucket.billedMinor !== 0 || bucket.collectedMinor !== 0
      || bucket.openingMinor !== 0 || bucket.dueMinor !== 0);
}

export const isHistoricalRecovery = (value: InvoiceCommandState | null) =>
  !!value && "kind" in value.original.expected && value.original.expected.kind === "historical";

export const durableJson = (value: unknown) =>
  JSON.stringify(value, (key, item) => key === "owner" ? undefined : item);

export function durableInvoiceCommand(state: InvoiceCommandState): FinancialCommand {
  const body = JSON.parse(state.original.lease.serialized) as Record<string, unknown>;
  if (typeof body.idempotencyKey !== "string") throw new FinancialRecoveryError("invalid");
  return { kind: "invoice", key: body.idempotencyKey, original: durableJson(state.original), payload: durableJson(state) };
}

export function restoreInvoiceCommand(command: FinancialCommand, patientId: number): InvoiceCommandState {
  const value: unknown = JSON.parse(command.payload);
  if (!record(value) || !record(value.original) || !record(value.submission)) throw new FinancialRecoveryError("invalid");
  const owner = {};
  for (const one of [value.original, value.submission]) {
    if (!record(one.lease) || typeof one.lease.serialized !== "string" || !record(one.expected)
      || one.expected.patientId !== patientId || !isCurrency(one.expected.currency) || !nonnegativeMinor(one.netMinor)) throw new FinancialRecoveryError("invalid");
    const body: unknown = JSON.parse(one.lease.serialized);
    if (!record(body) || body.idempotencyKey !== command.key || body.patientId !== undefined && body.patientId !== patientId) throw new FinancialRecoveryError("invalid");
    if (one.expected.kind === "historical") {
      if (!record(one.expected.input) || !record(one.expected.preview) || !Array.isArray(one.expected.input.lines)
        || !Array.isArray(one.expected.preview.lines) || one.expected.input.lines.length !== one.expected.preview.lines.length) throw new FinancialRecoveryError("invalid");
    } else if (!Array.isArray(one.expected.lines) || body.visitId !== one.expected.visitId) throw new FinancialRecoveryError("invalid");
    one.lease.owner = owner; one.expected.owner = owner;
  }
  if (durableJson(value.original) !== command.original) throw new FinancialRecoveryError("invalid");
  return { ...(value as unknown as InvoiceCommandState), outcome: "uncertain", editing: false };
}
