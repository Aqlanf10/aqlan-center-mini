import { requireCurrency, type Currency } from "../../money";
import {
  convertQuantity,
  invariant,
  positiveId,
  quantityAtoms,
  quantityText,
  unitConversionSnapshot,
} from "../quantities";
import { validateOrder, type IssuedPurchaseOrder } from "./orders";
import type { InspectedReceiptLine } from "./receipts";
import {
  NO_FINANCIAL_EFFECT,
  allocateMinor,
  dateOnly,
  freeze,
  identifier,
  minorAmount,
  payloadIdentity,
  priceTotal,
  reason,
  safeMinor,
  unique,
  validateValuation,
  type MoneyAmount,
  type UnitPrice,
  type ValuationSnapshot,
} from "./shared";

export interface InvoiceReceiptAllocation {
  readonly id: string; readonly invoiceLineId: string; readonly receiptLineId: string; readonly baseQuantity: string;
}
export interface SupplierInvoiceLine {
  readonly id: string; readonly orderLineId: string; readonly quantity: string; readonly price: UnitPrice;
  readonly receiptAllocations: readonly InvoiceReceiptAllocation[];
}
export interface SupplierInvoiceRevision {
  readonly id: string; readonly version: number; readonly orderId: string; readonly orderVersion: number;
  readonly branchId: string; readonly supplierPartyId: number; readonly currency: Currency;
  readonly invoiceNumber: string | null; readonly invoiceDate: string; readonly missingNumberReason: string | null;
  readonly shippingMinor: number; readonly discountMinor: number; readonly valuation: ValuationSnapshot | null;
  readonly lines: readonly SupplierInvoiceLine[];
}
export type MatchIssue = "awaiting_receipt" | "price_variance" | "missing_price" | "estimated_price" | "invoice_exceeds_order"
  | "missing_valuation" | "missing_invoice_number" | "header_charge_review";
export interface InvoiceMatchPlan {
  readonly invoiceId: string; readonly invoiceVersion: number; readonly identity: string;
  readonly duplicateKey: string | null; readonly status: "matched" | "needs_review";
  readonly issues: readonly MatchIssue[];
  readonly lines: ReadonlyArray<{ readonly invoiceLineId: string; readonly baseQuantity: string;
    readonly matchedBaseQuantity: string; readonly unreceivedBaseQuantity: string;
    readonly priceDifferenceMinor: number | null; readonly lineTotalMinor: number | null; readonly issues: readonly MatchIssue[] }>;
  readonly total: MoneyAmount | null;
  readonly charges: ReadonlyArray<{ readonly invoiceLineId: string; readonly shippingMinor: number; readonly discountMinor: number }>;
  /** There is no payable creation API here. Finance must approve and post exactly
   * one existing payable, then call the unchanged supplier payment engine. */
  readonly effects: typeof NO_FINANCIAL_EFFECT;
}

/** Policy v1: supplier + calendar invoice year + NFKC/uppercase/collapsed-space
 * number. Punctuation and leading zeroes remain significant. Missing numbers
 * require a reason and manual duplicate review, never a fabricated unique number.
 */
export function supplierInvoiceDuplicateKey(supplierPartyId: number, invoiceNumber: string | null,
  invoiceDate: string, missingNumberReason: string | null): string | null {
  positiveId(supplierPartyId, "invoice supplier"); dateOnly(invoiceDate);
  if (invoiceNumber === null) { reason(missingNumberReason); return null; }
  invariant(typeof invoiceNumber === "string" && invoiceNumber.length <= 120, "invalid_invoice_number", "Invoice number is too long");
  const normalized = invoiceNumber.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
  identifier(normalized, "supplier invoice number");
  return `supplier-invoice-v1:${JSON.stringify([supplierPartyId, invoiceDate.slice(0, 4), normalized])}`;
}

/** Receipt inputs must be persisted posted receipt lines, selected and locked by
 * the server. Prior allocations exclude this invoice and include all active
 * posted invoices net explicit reversal allocations. This function never marks
 * goods received just because an invoice exists.
 */
export function matchSupplierInvoice(order: IssuedPurchaseOrder, invoice: SupplierInvoiceRevision,
  postedReceiptLines: readonly InspectedReceiptLine[], priorAllocations: readonly InvoiceReceiptAllocation[]): InvoiceMatchPlan {
  validateOrder(order);
  invariant(order.status === "issued", "order_not_issued", "Invoice matching needs an issued order");
  identifier(invoice.id, "supplier invoice id"); positiveId(invoice.version, "invoice version");
  invariant(invoice.orderId === order.id && invoice.orderVersion === order.version, "stale_order", "Invoice targets another order revision");
  invariant(invoice.branchId === order.branchId, "branch_mismatch", "Invoice branch differs from order branch");
  invariant(invoice.supplierPartyId === order.supplierPartyId, "supplier_mismatch", "Invoice supplier differs from order supplier");
  requireCurrency(invoice.currency, "supplier invoice", invoice.id);
  invariant(invoice.currency === order.currency, "currency_mismatch", "Invoice currency differs from the approved order");
  minorAmount(invoice.shippingMinor); minorAmount(invoice.discountMinor);
  const duplicateKey = supplierInvoiceDuplicateKey(invoice.supplierPartyId, invoice.invoiceNumber, invoice.invoiceDate, invoice.missingNumberReason);
  invariant(invoice.lines.length > 0, "empty_invoice", "Invoice needs lines");
  unique(invoice.lines, (line) => line.id, "invoice line");
  const receipts = unique(postedReceiptLines, (line) => line.id, "posted receipt line");
  const prior = unique(priorAllocations, (row) => row.id, "prior invoicing allocation");
  const orders = new Map(order.lines.map((line) => [line.id, line]));
  const allocatedReceipt = new Map<string, bigint>();
  const allocatedOrder = new Map<string, bigint>();
  const checkReceipt = (receiptLineId: string): InspectedReceiptLine => {
    const receipt = receipts.get(receiptLineId);
    invariant(receipt, "unknown_receipt", "Invoice allocation references an unknown posted receipt");
    invariant(receipt.orderId === order.id && receipt.supplierPartyId === invoice.supplierPartyId
      && receipt.branchId === invoice.branchId, "receipt_owner_mismatch", "Receipt belongs to another order, supplier or branch");
    // Earlier order revisions remain valid historical receipts when the current
    // order retains the same line/item/base unit. Future revisions are invalid.
    positiveId(receipt.orderVersion, "receipt order version");
    invariant(receipt.orderVersion <= order.version, "stale_order", "Receipt is from a future order revision");
    const source = orders.get(receipt.orderLineId);
    invariant(source && source.itemId === receipt.itemId, "item_mismatch", "Receipt item does not match the order");
    const conversion = unitConversionSnapshot(receipt.conversion);
    invariant(conversion.itemId === receipt.itemId && conversion.baseUnit === source.conversion.baseUnit,
      "unit_mismatch", "Receipt base unit differs from the order");
    invariant(receipt.disposition === "accepted", "unaccepted_invoice_quantity", "Only accepted inspected quantities may be matched");
    quantityAtoms(receipt.baseQuantity);
    return receipt;
  };
  for (const row of prior.values()) {
    const receipt = checkReceipt(row.receiptLineId);
    const qty = quantityAtoms(row.baseQuantity);
    const total = (allocatedReceipt.get(receipt.id) ?? 0n) + qty;
    invariant(total <= quantityAtoms(receipt.baseQuantity), "receipt_already_invoiced", "Historical invoice allocations exceed accepted receipt quantity");
    allocatedReceipt.set(receipt.id, total);
    allocatedOrder.set(receipt.orderLineId, (allocatedOrder.get(receipt.orderLineId) ?? 0n) + qty);
  }
  const seenAllocationIds = new Set(prior.keys());
  const issues = new Set<MatchIssue>();
  if (duplicateKey === null) issues.add("missing_invoice_number");
  // Quantity allocations alone do not prove how earlier invoices used header
  // charges. Until finance supplies cumulative charge allocations, require review.
  if (invoice.shippingMinor !== 0 || invoice.discountMinor !== 0 || order.shippingMinor !== 0 || order.discountMinor !== 0) {
    issues.add("header_charge_review");
  }
  const lines: InvoiceMatchPlan["lines"][number][] = [];
  for (const line of invoice.lines) {
    const source = orders.get(line.orderLineId);
    invariant(source, "unknown_order_line", "Invoice references an order line outside this order");
    const base = quantityAtoms(convertQuantity(line.quantity, source.conversion).baseQuantity);
    const lineIssues = new Set<MatchIssue>();
    const lineTotalMinor = priceTotal(line.price, line.quantity, invoice.currency);
    if (line.price.state === "missing" || source.price.state === "missing") lineIssues.add("missing_price");
    if (line.price.state === "estimated" || source.price.state === "estimated") lineIssues.add("estimated_price");
    const priceDifferenceMinor = line.price.state === "missing" || source.price.state === "missing"
      ? null : line.price.unitPriceMinor - source.price.unitPriceMinor;
    if (priceDifferenceMinor !== null && priceDifferenceMinor !== 0) lineIssues.add("price_variance");
    let matched = 0n;
    for (const allocation of line.receiptAllocations) {
      identifier(allocation.id, "invoice receipt allocation");
      invariant(!seenAllocationIds.has(allocation.id), "duplicate_source", "Invoice receipt allocation id already exists");
      seenAllocationIds.add(allocation.id);
      invariant(allocation.invoiceLineId === line.id, "invoice_line_mismatch", "Allocation belongs to another invoice line");
      const receipt = checkReceipt(allocation.receiptLineId);
      invariant(receipt.orderLineId === source.id, "item_mismatch", "Invoice allocation references a different order line");
      const qty = quantityAtoms(allocation.baseQuantity, source.conversion.basePrecision);
      matched += qty;
      const total = (allocatedReceipt.get(receipt.id) ?? 0n) + qty;
      invariant(total <= quantityAtoms(receipt.baseQuantity), "receipt_already_invoiced", "Combined invoice allocations exceed accepted receipt quantity");
      allocatedReceipt.set(receipt.id, total);
    }
    invariant(matched <= base, "invoice_overallocated", "Receipt allocation exceeds invoice quantity");
    if (matched < base) lineIssues.add("awaiting_receipt");
    const billed = (allocatedOrder.get(source.id) ?? 0n) + base;
    allocatedOrder.set(source.id, billed);
    if (billed > quantityAtoms(convertQuantity(source.quantity, source.conversion).baseQuantity)) lineIssues.add("invoice_exceeds_order");
    lineIssues.forEach((issue) => issues.add(issue));
    lines.push({ invoiceLineId: line.id, baseQuantity: quantityText(base), matchedBaseQuantity: quantityText(matched),
      unreceivedBaseQuantity: quantityText(base - matched), priceDifferenceMinor, lineTotalMinor, issues: [...lineIssues] });
  }
  const hasMissingPrice = lines.some((line) => line.lineTotalMinor === null);
  let total: MoneyAmount | null = null;
  const charges: InvoiceMatchPlan["charges"][number][] = [];
  if (!hasMissingPrice) {
    const subtotal = lines.reduce((sum, line) => sum + BigInt(line.lineTotalMinor!), 0n);
    invariant(BigInt(invoice.discountMinor) <= subtotal, "excess_discount", "Invoice discount exceeds line value");
    total = { currency: invoice.currency, amountMinor: safeMinor(subtotal + BigInt(invoice.shippingMinor) - BigInt(invoice.discountMinor)) };
    const weights = lines.map((line) => ({ id: line.invoiceLineId, weight: subtotal === 0n ? "1" : String(line.lineTotalMinor) }));
    const shipping = new Map(allocateMinor(invoice.shippingMinor, weights).map((row) => [row.id, row.amountMinor]));
    const discounts = new Map(allocateMinor(invoice.discountMinor, weights).map((row) => [row.id, row.amountMinor]));
    for (const line of lines) charges.push({ invoiceLineId: line.invoiceLineId,
      shippingMinor: shipping.get(line.invoiceLineId)!, discountMinor: discounts.get(line.invoiceLineId)! });
  }
  if (invoice.valuation === null) issues.add("missing_valuation");
  else {
    validateValuation(invoice.valuation);
    invariant(invoice.valuation.purpose === "invoice_valuation" && invoice.valuation.currency === invoice.currency
      && total !== null && invoice.valuation.amountMinor === total.amountMinor,
      "valuation_mismatch", "Invoice valuation must match the final invoice total and its purpose");
  }
  return freeze({ invoiceId: invoice.id, invoiceVersion: invoice.version, identity: payloadIdentity(invoice), duplicateKey,
    status: issues.size === 0 ? "matched" : "needs_review", issues: [...issues], lines, total, charges, effects: NO_FINANCIAL_EFFECT });
}
