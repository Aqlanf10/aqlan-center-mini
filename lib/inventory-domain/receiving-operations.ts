import { InventoryDomainError, convertQuantity, invariant, quantityAtoms, quantityText } from "./quantities";
import type { IssuedPurchaseOrder, InspectedReceiptLine, QuarantineResolutionAction } from "./procurement";

/** Only administrators and accountants may inspect inventory pricing/valuation. */
export function canViewInventoryPricing(role: string | null | undefined): boolean {
  return role === "admin" || role === "accountant";
}

/** Only administrators may trigger financial approval, invoice posting, or credit notes. */
export function canApproveInventoryFinancials(role: string | null | undefined): boolean {
  return role === "admin";
}

/** Operational receiving & physical return commands permitted to authorized non-financial staff. */
export const OPERATIONAL_RECEIVING_COMMANDS = new Set<string>([
  "receipt.post",
  "quarantine.resolve",
  "return.request",
]);

/** Keys that represent pricing, cost, currency, credit notes, or financial approval. */
const FINANCIAL_PAYLOAD_KEY_RE =
  /^(?:price|unitprice|unitpriceminor|unitcost|unitcostminor|cost|costsnapshot|total|totalminor|amount|amountminor|baseamountminor|shipping|shippingminor|discount|discountminor|currency|value|valueceiling|valuation|ratetobase|exchangerate|credit|creditminor|creditnote|payable|payableid|invoice|invoiceid|invoicenumber|matchplan|financialapproval|approval|approve|approved|limitminor|budget)$/i;

/**
 * Recursively rejects any pricing, cost, credit, or financial approval field in an
 * operational receiving/return payload submitted by a non-financial role.
 */
export function assertNoFinancialPayload(value: unknown, depth = 0): void {
  invariant(depth <= 16, "invalid_body", "Payload nesting limit exceeded");
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const entry of value) assertNoFinancialPayload(entry, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FINANCIAL_PAYLOAD_KEY_RE.test(key.replace(/[_-]/g, ""))) {
      throw new InventoryDomainError(
        "financial_field_forbidden",
        "Operational receiving roles cannot submit pricing, cost, or financial approval fields",
      );
    }
    assertNoFinancialPayload(entry, depth + 1);
  }
}

export interface OperationalOrderLineView {
  readonly id: string;
  readonly itemId: number;
  readonly itemName: string;
  readonly enteredUnit: string;
  readonly baseUnit: string;
  readonly baseUnitsPerEnteredUnit: string;
  readonly enteredPrecision: number;
  readonly basePrecision: number;
  readonly conversionVersion: number;
  readonly orderedQuantity: string;
  readonly orderedBaseQuantity: string;
  readonly acceptedBaseQuantity: string;
  readonly quarantinedBaseQuantity: string;
  readonly disposedBaseQuantity: string;
  readonly returnedBaseQuantity: string;
  readonly remainingSupplyBaseQuantity: string;
  readonly remainingCapacityBaseQuantity: string;
  readonly trackLot: boolean;
  readonly requiresExpiry: boolean;
  readonly minimumShelfLifeDays: number;
}

export interface OperationalOrderView {
  readonly id: string;
  readonly version: number;
  readonly supplierPartyId: number;
  readonly supplierName: string;
  readonly lines: readonly OperationalOrderLineView[];
}

export interface OperationalReceiptLineView {
  readonly id: string;
  readonly orderId: string;
  readonly orderLineId: string;
  readonly itemId: number;
  readonly itemName: string;
  readonly disposition: "accepted" | "quarantined" | "rejected";
  readonly baseQuantity: string;
  readonly enteredUnit: string;
  readonly baseUnit: string;
  readonly lotCode: string | null;
  readonly expiryDate: string | null;
  readonly locationId: string;
  readonly returnedBaseQuantity: string;
  readonly returnableBaseQuantity: string;
}

export interface OperationalQuarantineRowView {
  readonly id: string;
  readonly receiptLineId: string;
  readonly orderId: string;
  readonly orderLineId: string;
  readonly action: QuarantineResolutionAction;
  readonly baseQuantity: string;
  readonly reason: string;
}

export interface OperationalReceivingWorkbenchView {
  readonly scope: string;
  readonly role: string;
  readonly canRecord: boolean;
  readonly pricingVisible: false;
  readonly financialApprovalVisible: false;
  readonly orders: readonly OperationalOrderView[];
  readonly locations: readonly { id: string; label: string; kind: string }[];
  readonly receipts: readonly OperationalReceiptLineView[];
  readonly quarantineDispositions: readonly OperationalQuarantineRowView[];
  readonly hasMoreOrders: boolean;
  readonly orderOffset: number;
}

export interface BuildOperationalViewInput {
  readonly scope: string;
  readonly role: string;
  readonly canRecord: boolean;
  readonly suppliers: readonly { id: number; name: string }[];
  readonly locations: readonly { id: string; label: string; kind: string }[];
  readonly itemNames: Readonly<Record<string, string>>;
  readonly orders: readonly { id: string; document: IssuedPurchaseOrder }[];
  readonly receipts: readonly { id: string; order_id: string; document: InspectedReceiptLine }[];
  readonly quarantineDispositions: readonly {
    id: string;
    receipt_line_id: string;
    order_id: string;
    order_line_id: string;
    action: QuarantineResolutionAction;
    base_qty: string;
    reason: string;
  }[];
  readonly priorReturnedByReceiptLine?: Readonly<Record<string, string>>;
  readonly hasMoreOrders: boolean;
  readonly orderOffset: number;
}

/**
 * Projects procurement orders & receipts into a strictly non-financial operational view.
 * Zero unit prices, totals, shipping, discounts, currencies, invoices, payables, or budgets
 * are ever included in the returned object.
 */
export function buildOperationalReceivingView(
  input: BuildOperationalViewInput,
): OperationalReceivingWorkbenchView {
  const supplierById = new Map(input.suppliers.map((s) => [s.id, s.name]));
  const returnedMap = input.priorReturnedByReceiptLine ?? {};

  const orders: OperationalOrderView[] = input.orders.map(({ id, document }) => {
    const lines: OperationalOrderLineView[] = document.lines.map((line) => {
      const ordered = quantityAtoms(convertQuantity(line.quantity, line.conversion).baseQuantity, 3, true);
      const lineReceipts = input.receipts.filter(
        (r) => r.order_id === id && r.document.orderLineId === line.id,
      );
      const lineDispositions = input.quarantineDispositions.filter(
        (d) => d.order_id === id && d.order_line_id === line.id,
      );
      const released = lineDispositions
        .filter((d) => d.action === "release")
        .reduce((sum, d) => sum + quantityAtoms(d.base_qty, 3, true), 0n);
      const returnedFromQuarantine = lineDispositions
        .filter((d) => d.action === "reject_return")
        .reduce((sum, d) => sum + quantityAtoms(d.base_qty, 3, true), 0n);
      const disposed = lineDispositions
        .filter((d) => d.action === "dispose")
        .reduce((sum, d) => sum + quantityAtoms(d.base_qty, 3, true), 0n);
      const acceptedRaw = lineReceipts
        .filter((r) => r.document.disposition === "accepted")
        .reduce((sum, r) => sum + quantityAtoms(r.document.baseQuantity, 3, true), 0n);
      const heldRaw = lineReceipts
        .filter((r) => r.document.disposition === "quarantined")
        .reduce((sum, r) => sum + quantityAtoms(r.document.baseQuantity, 3, true), 0n);
      const accepted = acceptedRaw + released;
      const held = heldRaw > released + returnedFromQuarantine + disposed
        ? heldRaw - released - returnedFromQuarantine - disposed
        : 0n;
      const returnedAccepted = lineReceipts.reduce(
        (sum, r) => sum + quantityAtoms(returnedMap[r.id] ?? "0", 3, true),
        0n,
      );
      const remainingSupply = ordered > accepted + disposed ? ordered - accepted - disposed : 0n;
      const remainingCapacity = ordered > accepted + held + disposed ? ordered - accepted - held - disposed : 0n;

      return {
        id: line.id,
        itemId: line.itemId,
        itemName: input.itemNames[line.itemId] ?? `#${line.itemId}`,
        enteredUnit: line.conversion.enteredUnit,
        baseUnit: line.conversion.baseUnit,
        baseUnitsPerEnteredUnit: line.conversion.baseUnitsPerEnteredUnit,
        enteredPrecision: line.conversion.enteredPrecision,
        basePrecision: line.conversion.basePrecision,
        conversionVersion: line.conversion.version,
        orderedQuantity: line.quantity,
        orderedBaseQuantity: quantityText(ordered),
        acceptedBaseQuantity: quantityText(accepted),
        quarantinedBaseQuantity: quantityText(held),
        disposedBaseQuantity: quantityText(disposed),
        returnedBaseQuantity: quantityText(returnedFromQuarantine + returnedAccepted),
        remainingSupplyBaseQuantity: quantityText(remainingSupply),
        remainingCapacityBaseQuantity: quantityText(remainingCapacity),
        trackLot: line.trackLot,
        requiresExpiry: line.requiresExpiry,
        minimumShelfLifeDays: line.minimumShelfLifeDays,
      };
    });

    return {
      id,
      version: document.version,
      supplierPartyId: document.supplierPartyId,
      supplierName: supplierById.get(document.supplierPartyId) ?? `#${document.supplierPartyId}`,
      lines,
    };
  });

  const receipts: OperationalReceiptLineView[] = input.receipts.map((row) => {
    const released = input.quarantineDispositions
      .filter((d) => d.receipt_line_id === row.id && d.action === "release")
      .reduce((sum, d) => sum + quantityAtoms(d.base_qty, 3, true), 0n);
    const effectiveAccepted =
      row.document.disposition === "accepted"
        ? quantityAtoms(row.document.baseQuantity, 3, true)
        : row.document.disposition === "quarantined"
          ? released
          : 0n;
    const returned = quantityAtoms(returnedMap[row.id] ?? "0", 3, true);
    const returnable = effectiveAccepted > returned ? effectiveAccepted - returned : 0n;

    return {
      id: row.id,
      orderId: row.order_id,
      orderLineId: row.document.orderLineId,
      itemId: row.document.itemId,
      itemName: input.itemNames[row.document.itemId] ?? `#${row.document.itemId}`,
      disposition:
        row.document.disposition === "quarantined" && released > 0n
          ? "accepted"
          : row.document.disposition,
      baseQuantity: row.document.baseQuantity,
      enteredUnit: row.document.conversion.enteredUnit,
      baseUnit: row.document.conversion.baseUnit,
      lotCode: row.document.lotCode,
      expiryDate: row.document.expiryDate,
      locationId: row.document.locationId,
      returnedBaseQuantity: quantityText(returned),
      returnableBaseQuantity: quantityText(returnable),
    };
  });

  return {
    scope: input.scope,
    role: input.role,
    canRecord: input.canRecord,
    pricingVisible: false,
    financialApprovalVisible: false,
    orders,
    locations: input.locations.filter((l) => l.kind === "store"),
    receipts,
    quarantineDispositions: input.quarantineDispositions.map((d) => ({
      id: d.id,
      receiptLineId: d.receipt_line_id,
      orderId: d.order_id,
      orderLineId: d.order_line_id,
      action: d.action,
      baseQuantity: d.base_qty,
      reason: d.reason,
    })),
    hasMoreOrders: input.hasMoreOrders,
    orderOffset: input.orderOffset,
  };
}

export interface OperationalPartialReturnPlan {
  readonly receiptLineId: string;
  readonly baseQuantity: string;
  readonly remainingReturnableBaseQuantity: string;
  readonly financialEffect: "pending_finance_credit_note";
  readonly stockEffect: "operational_return_request";
}

/**
 * Pure quantity-only validator for an operational partial return request.
 * Deliberately excludes credit note amounts and payable adjustments.
 */
export function planOperationalPartialReturn(input: {
  readonly receiptLineId: string;
  readonly effectiveAcceptedBaseQty: string;
  readonly priorReturnedBaseQty: string;
  readonly requestedBaseQty: string;
  readonly reason: string;
}): OperationalPartialReturnPlan {
  invariant(
    typeof input.receiptLineId === "string" && input.receiptLineId.trim().length > 0 && input.receiptLineId.length <= 120,
    "invalid_document",
    "A valid receipt line ID is required",
  );
  invariant(
    typeof input.reason === "string" && input.reason.trim().length >= 3 && input.reason.length <= 2000,
    "reason_required",
    "A bounded return reason is required",
  );
  const requested = quantityAtoms(input.requestedBaseQty, 3, false);
  const accepted = quantityAtoms(input.effectiveAcceptedBaseQty, 3, true);
  const prior = quantityAtoms(input.priorReturnedBaseQty, 3, true);
  invariant(
    requested + prior <= accepted,
    "return_exceeds_receipt",
    "Returned quantity exceeds the remaining accepted receipt quantity",
  );
  return {
    receiptLineId: input.receiptLineId.trim(),
    baseQuantity: quantityText(requested),
    remainingReturnableBaseQuantity: quantityText(accepted - prior - requested),
    financialEffect: "pending_finance_credit_note",
    stockEffect: "operational_return_request",
  };
}
