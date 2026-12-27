import {
  convertQuantity,
  invariant,
  positiveId,
  quantityAtoms,
  quantityText,
  type UnitConversionSnapshot,
} from "../quantities";
import { validateOrder, type IssuedPurchaseOrder } from "./orders";
import {
  NO_FINANCIAL_EFFECT,
  dateOnly,
  freeze,
  identifier,
  reason,
  unique,
  type PriorInspectedQuantity,
} from "./shared";

export type ExcessArrivalAction = "return_excess_to_supplier" | "hold_for_order_amendment";
export interface ExcessArrivalDecisionPlan {
  readonly orderId: string;
  readonly orderLineId: string;
  readonly itemId: number;
  readonly decision: ExcessArrivalAction;
  readonly reason: string;
  readonly orderedBaseQuantity: string;
  readonly withinOrderBaseQuantity: string;
  readonly excessBaseQuantity: string;
  readonly requiresOrderAmendment: boolean;
  readonly effects: typeof NO_FINANCIAL_EFFECT;
}

export type InspectionDisposition = "accepted" | "quarantined" | "rejected";
export interface InspectionPortion {
  readonly id: string; readonly quantity: string; readonly disposition: InspectionDisposition;
  readonly lotCode: string | null; readonly expiryDate: string | null; readonly locationId: string;
  readonly damaged: boolean; readonly reason: string;
}
export interface ReceiptRevision {
  readonly id: string; readonly version: number; readonly orderId: string; readonly orderVersion: number;
  readonly supplierPartyId: number; readonly branchId: string; readonly actualArrivalDate: string;
  readonly lines: ReadonlyArray<{
    readonly orderLineId: string;
    readonly arrivedQuantity: string;
    readonly excessDecision?: ExcessArrivalAction | null;
    readonly excessReason?: string | null;
    readonly portions: readonly InspectionPortion[];
  }>;
}
export interface InspectedReceiptLine {
  readonly id: string; readonly receiptId: string; readonly orderId: string; readonly orderVersion: number;
  readonly orderLineId: string; readonly itemId: number; readonly supplierPartyId: number; readonly branchId: string;
  readonly baseQuantity: string; readonly enteredQuantity: string; readonly conversion: UnitConversionSnapshot;
  readonly disposition: InspectionDisposition; readonly lotCode: string | null;
  readonly expiryDate: string | null; readonly locationId: string; readonly reason: string;
  readonly orderLineAcceptedAtReceiptBaseQuantity?: string;
  readonly orderLineHeldStartBaseQuantity?: string;
  readonly heldForOrderAmendmentBaseQuantity?: string;
}
export interface ReceiptPlan {
  readonly receiptId: string; readonly receiptVersion: number;
  readonly lines: readonly InspectedReceiptLine[];
  readonly stockEntries: ReadonlyArray<{ readonly receiptLineId: string; readonly itemId: number;
    readonly baseQuantity: string; readonly locationId: string; readonly availability: "available" | "quarantined" }>;
  readonly remaining: ReadonlyArray<{ readonly orderLineId: string; readonly acceptedBaseQuantity: string;
    readonly quarantinedBaseQuantity: string; readonly rejectedBaseQuantity: string;
    readonly disposedBaseQuantity: string;
    readonly remainingFulfillmentBaseQuantity: string; readonly remainingDeliveryBaseQuantity: string }>;
  readonly excessDecisions: readonly ExcessArrivalDecisionPlan[];
  readonly financialEffects: { readonly payables: 0; readonly expenses: 0 };
}

/** Explicit decision plan when an arrived shipment exceeds remaining order delivery capacity.
 * Never silently accepts overdelivery into usable stock or inflates payables.
 */
export function planExcessArrivalDecision(input: {
  readonly order: IssuedPurchaseOrder;
  readonly orderLineId: string;
  readonly prior: readonly PriorInspectedQuantity[];
  readonly arrivedQuantity: string;
  readonly decision: ExcessArrivalAction;
  readonly reason: string;
}): ExcessArrivalDecisionPlan {
  validateOrder(input.order);
  invariant(input.order.status === "issued", "order_not_issued", "Excess arrival decision requires an issued order");
  reason(input.reason);
  invariant(
    input.decision === "return_excess_to_supplier" || input.decision === "hold_for_order_amendment",
    "invalid_excess_decision",
    "Excess arrival decision must be return_excess_to_supplier or hold_for_order_amendment",
  );
  const orderLine = input.order.lines.find((line) => line.id === input.orderLineId);
  invariant(orderLine, "unknown_order_line", "Excess arrival references a line outside this order");
  const previous = unique(input.prior, (row) => row.orderLineId, "prior receipt total").get(orderLine.id);
  const ordered = quantityAtoms(convertQuantity(orderLine.quantity, orderLine.conversion).baseQuantity);
  const accepted = quantityAtoms(previous?.acceptedBaseQuantity ?? "0", 3, true);
  const quarantined = quantityAtoms(previous?.quarantinedBaseQuantity ?? "0", 3, true);
  const disposed = quantityAtoms(previous?.disposedBaseQuantity ?? "0", 3, true);
  const disposedExcess =
    previous?.disposedExcessBaseQuantity !== undefined
      ? quantityAtoms(previous.disposedExcessBaseQuantity, 3, true)
      : accepted + disposed > ordered && accepted <= ordered
        ? accepted + disposed - ordered
        : 0n;
  const withinOrderDisposed = disposed > disposedExcess ? disposed - disposedExcess : 0n;
  invariant(accepted + withinOrderDisposed <= ordered, "invalid_receipt_history", "Existing receipts exceed the order's accepted capacity");
  const remainingDelivery = ordered > accepted + quarantined + withinOrderDisposed ? ordered - accepted - quarantined - withinOrderDisposed : 0n;
  const arrived = quantityAtoms(convertQuantity(input.arrivedQuantity, orderLine.conversion).baseQuantity);
  invariant(arrived > remainingDelivery, "no_excess_arrival", "Arrived quantity does not exceed remaining order delivery capacity");
  return freeze({
    orderId: input.order.id,
    orderLineId: orderLine.id,
    itemId: orderLine.itemId,
    decision: input.decision,
    reason: input.reason,
    orderedBaseQuantity: quantityText(ordered),
    withinOrderBaseQuantity: quantityText(remainingDelivery),
    excessBaseQuantity: quantityText(arrived - remainingDelivery),
    requiresOrderAmendment: input.decision === "hold_for_order_amendment",
    effects: NO_FINANCIAL_EFFECT,
  });
}

/** Expiry is checked at posting, not the backdated arrival date. Rejected items
 * remain documented outside usable stock; quarantined material is segregated.
 */
export function planInspectedReceipt(order: IssuedPurchaseOrder, receipt: ReceiptRevision,
  prior: readonly PriorInspectedQuantity[], postingDate: string): ReceiptPlan {
  validateOrder(order);
  invariant(order.status === "issued", "order_not_issued", "Receipt requires an issued order");
  identifier(receipt.id, "receipt id"); positiveId(receipt.version, "receipt version");
  invariant(receipt.orderId === order.id && receipt.orderVersion === order.version, "stale_order", "Receipt targets a different order revision");
  invariant(receipt.branchId === order.branchId, "branch_mismatch", "Receipt and order branches differ");
  invariant(receipt.supplierPartyId === order.supplierPartyId, "supplier_mismatch", "Receipt and order suppliers differ");
  dateOnly(receipt.actualArrivalDate); dateOnly(postingDate);
  invariant(receipt.actualArrivalDate <= postingDate, "future_arrival", "Actual arrival cannot be after posting");
  const previous = unique(prior, (row) => row.orderLineId, "prior receipt total");
  const incoming = unique(receipt.lines, (line) => line.orderLineId, "incoming order line");
  invariant(incoming.size > 0, "empty_receipt", "Receipt must classify at least one line");
  const orderLines = new Map(order.lines.map((line) => [line.id, line]));
  for (const key of [...previous.keys(), ...incoming.keys()]) {
    invariant(orderLines.has(key), "unknown_order_line", "Receipt references a line outside this order");
  }
  const ids = new Set<string>();
  const lines: InspectedReceiptLine[] = [];
  const stockEntries: ReceiptPlan["stockEntries"][number][] = [];
  const remaining: ReceiptPlan["remaining"][number][] = [];
  const excessDecisions: ExcessArrivalDecisionPlan[] = [];
  for (const orderLine of order.lines) {
    const ordered = quantityAtoms(convertQuantity(orderLine.quantity, orderLine.conversion).baseQuantity);
    const old = previous.get(orderLine.id);
    let accepted = quantityAtoms(old?.acceptedBaseQuantity ?? "0", 3, true);
    let quarantined = quantityAtoms(old?.quarantinedBaseQuantity ?? "0", 3, true);
    let rejected = quantityAtoms(old?.rejectedBaseQuantity ?? "0", 3, true);
    const disposed = quantityAtoms(old?.disposedBaseQuantity ?? "0", 3, true);
    const disposedExcess =
      old?.disposedExcessBaseQuantity !== undefined
        ? quantityAtoms(old.disposedExcessBaseQuantity, 3, true)
        : accepted + disposed > ordered && accepted <= ordered
          ? accepted + disposed - ordered
          : 0n;
    const withinOrderDisposed = disposed > disposedExcess ? disposed - disposedExcess : 0n;
    const priorNonRejectedAtoms = accepted + quarantined + withinOrderDisposed;
    invariant(accepted + withinOrderDisposed <= ordered, "invalid_receipt_history", "Existing receipts exceed the order's accepted capacity");
    const remainingDelivery = ordered > priorNonRejectedAtoms ? ordered - priorNonRejectedAtoms : 0n;
    const current = incoming.get(orderLine.id);
    if (current) {
      const arrived = quantityAtoms(convertQuantity(current.arrivedQuantity, orderLine.conversion).baseQuantity);
      let excessAtoms = 0n;
      if (arrived > remainingDelivery) {
        invariant(
          Boolean(current.excessDecision),
          "overdelivery",
          "Arrival exceeds remaining delivery capacity; obtain an order revision first",
        );
        const decisionPlan = planExcessArrivalDecision({
          order,
          orderLineId: orderLine.id,
          prior,
          arrivedQuantity: current.arrivedQuantity,
          decision: current.excessDecision!,
          reason: current.excessReason ?? "",
        });
        excessDecisions.push(decisionPlan);
        excessAtoms = arrived - remainingDelivery;
      }
      invariant(current.portions.length > 0, "unclassified_receipt", "Every arrived quantity must be inspected");
      let classified = 0n;
      let currentAccepted = 0n;
      let currentQuarantined = 0n;
      let currentRejected = 0n;
      const linePortions: Array<{
        portion: InspectionPortion;
        converted: ReturnType<typeof convertQuantity>;
        amount: bigint;
      }> = [];
      for (const portion of current.portions) {
        identifier(portion.id, "receipt portion"); identifier(portion.locationId, "receipt location");
        invariant(!ids.has(portion.id), "duplicate_source", "Receipt portion id is duplicated"); ids.add(portion.id);
        invariant(["accepted", "quarantined", "rejected"].includes(portion.disposition), "invalid_disposition", "Inspection disposition is invalid");
        invariant(typeof portion.damaged === "boolean", "invalid_inspection", "Damage classification is required");
        const converted = convertQuantity(portion.quantity, orderLine.conversion);
        const amount = quantityAtoms(converted.baseQuantity);
        classified += amount;
        if (portion.expiryDate !== null) dateOnly(portion.expiryDate);
        if (portion.lotCode !== null) identifier(portion.lotCode, "manufacturer lot");
        if (portion.disposition === "accepted") {
          invariant(!portion.damaged, "damaged_stock", "Damaged material cannot become available stock");
          invariant(!orderLine.trackLot || portion.lotCode !== null, "missing_lot", "This item requires a manufacturer lot");
          invariant(!orderLine.requiresExpiry || portion.expiryDate !== null, "missing_expiry", "This item requires a known expiry date");
          if (portion.expiryDate !== null) {
            const days = (Date.parse(`${portion.expiryDate}T00:00:00.000Z`) - Date.parse(`${postingDate}T00:00:00.000Z`)) / 86_400_000;
            invariant(days > 0 && days >= orderLine.minimumShelfLifeDays, "expired_receipt", "Accepted material fails the posting-date shelf-life policy");
          }
          accepted += amount;
          currentAccepted += amount;
        } else {
          reason(portion.reason);
          if (portion.disposition === "quarantined") {
            quarantined += amount;
            currentQuarantined += amount;
          } else {
            rejected += amount;
            currentRejected += amount;
          }
        }
        linePortions.push({ portion, converted, amount });
      }
      invariant(classified === arrived, "classification_mismatch", "Accepted + quarantined + rejected must equal exactly what arrived");
      invariant(currentAccepted <= remainingDelivery && accepted + withinOrderDisposed <= ordered, "overdelivery", "Accepted quantity cannot exceed remaining ordered delivery capacity");
      if (excessAtoms > 0n) {
        if (current.excessDecision === "return_excess_to_supplier") {
          invariant(
            currentRejected >= excessAtoms && currentAccepted + currentQuarantined <= remainingDelivery,
            "overdelivery",
            "Excess quantity marked for supplier return must be classified as rejected",
          );
        } else {
          invariant(
            currentQuarantined >= excessAtoms,
            "overdelivery",
            "Excess quantity held for order amendment must be isolated in quarantine",
          );
        }
      }
      const withinOrderQuarantineCap = remainingDelivery > currentAccepted ? remainingDelivery - currentAccepted : 0n;
      let seenQuarantineAtoms = 0n;
      const acceptedAndDisposedAfterReceiptText = quantityText(accepted + withinOrderDisposed);
      for (const { portion, converted, amount } of linePortions) {
        let heldForAmendmentText: string | undefined;
        let heldStartText: string | undefined;
        let acceptedAtReceiptText: string | undefined;
        if (portion.disposition === "quarantined") {
          acceptedAtReceiptText = acceptedAndDisposedAfterReceiptText;
          const prevSeen = seenQuarantineAtoms;
          seenQuarantineAtoms += amount;
          let heldAtomsForPortion = 0n;
          if (excessAtoms > 0n && current.excessDecision === "hold_for_order_amendment") {
            const nonHeldStart = prevSeen < withinOrderQuarantineCap ? prevSeen : withinOrderQuarantineCap;
            const nonHeldEnd = seenQuarantineAtoms < withinOrderQuarantineCap ? seenQuarantineAtoms : withinOrderQuarantineCap;
            heldAtomsForPortion = amount - (nonHeldEnd - nonHeldStart);
            heldForAmendmentText = quantityText(heldAtomsForPortion);
          } else {
            heldForAmendmentText = "0";
          }
          const heldStartAtoms = priorNonRejectedAtoms + currentAccepted + prevSeen + (amount - heldAtomsForPortion);
          heldStartText = quantityText(heldStartAtoms);
        }
        lines.push({
          id: portion.id,
          receiptId: receipt.id,
          orderId: order.id,
          orderVersion: order.version,
          orderLineId: orderLine.id,
          itemId: orderLine.itemId,
          supplierPartyId: order.supplierPartyId,
          branchId: order.branchId,
          baseQuantity: converted.baseQuantity,
          enteredQuantity: converted.enteredQuantity,
          conversion: converted.conversion,
          disposition: portion.disposition,
          lotCode: portion.lotCode,
          expiryDate: portion.expiryDate,
          locationId: portion.locationId,
          reason: portion.reason,
          ...(acceptedAtReceiptText !== undefined ? { orderLineAcceptedAtReceiptBaseQuantity: acceptedAtReceiptText } : {}),
          ...(heldStartText !== undefined ? { orderLineHeldStartBaseQuantity: heldStartText } : {}),
          ...(heldForAmendmentText !== undefined ? { heldForOrderAmendmentBaseQuantity: heldForAmendmentText } : {}),
        });
        if (orderLine.kind === "stock" && portion.disposition !== "rejected") {
          stockEntries.push({
            receiptLineId: portion.id,
            itemId: orderLine.itemId,
            baseQuantity: converted.baseQuantity,
            locationId: portion.locationId,
            availability: portion.disposition === "accepted" ? "available" : "quarantined",
          });
        }
      }
    }
    remaining.push({ orderLineId: orderLine.id, acceptedBaseQuantity: quantityText(accepted),
      quarantinedBaseQuantity: quantityText(quarantined), rejectedBaseQuantity: quantityText(rejected),
      disposedBaseQuantity: quantityText(disposed),
      remainingFulfillmentBaseQuantity: quantityText(ordered > accepted + withinOrderDisposed ? ordered - accepted - withinOrderDisposed : 0n),
      remainingDeliveryBaseQuantity: quantityText(ordered > accepted + quarantined + withinOrderDisposed ? ordered - accepted - quarantined - withinOrderDisposed : 0n) });
  }
  return freeze({ receiptId: receipt.id, receiptVersion: receipt.version, lines, stockEntries, remaining,
    excessDecisions, financialEffects: { payables: 0 as const, expenses: 0 as const } });
}
