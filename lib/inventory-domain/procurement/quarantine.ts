import {
  convertQuantity,
  invariant,
  quantityAtoms,
  quantityText,
  unitConversionSnapshot,
} from "../quantities";
import { validateOrder, type IssuedPurchaseOrder } from "./orders";
import type { InspectedReceiptLine } from "./receipts";
import {
  dateOnly,
  freeze,
  identifier,
  reason,
  unique,
} from "./shared";

export type QuarantineResolutionAction = "release" | "reject_return" | "dispose";
export interface PriorQuarantineResolution {
  readonly id: string;
  readonly receiptLineId: string;
  readonly action: QuarantineResolutionAction;
  readonly baseQuantity: string;
}
export interface QuarantineResolutionInput {
  readonly id: string;
  readonly order: IssuedPurchaseOrder;
  readonly receiptLine: InspectedReceiptLine & { readonly damaged?: boolean };
  readonly priorResolutions: readonly PriorQuarantineResolution[];
  readonly orderLineAcceptedBaseQuantity?: string;
  readonly action: QuarantineResolutionAction;
  readonly quantity: string;
  readonly reason: string;
  readonly resolutionDate: string;
  readonly currentDate?: string;
}
export interface QuarantineResolutionPlan {
  readonly id: string;
  readonly receiptLineId: string;
  readonly orderId: string;
  readonly orderLineId: string;
  readonly itemId: number;
  readonly action: QuarantineResolutionAction;
  readonly enteredQuantity: string;
  readonly baseQuantity: string;
  readonly reason: string;
  readonly resolutionDate: string;
  readonly effectiveReceiptLine: {
    readonly receiptLineId: string;
    readonly releasedBaseQuantity: string;
    readonly returnedBaseQuantity: string;
    readonly disposedBaseQuantity: string;
    readonly disposedExcessBaseQuantity: string;
    readonly withinOrderDisposedBaseQuantity: string;
    readonly remainingQuarantinedBaseQuantity: string;
    readonly effectiveLotStatus: "accepted" | "quarantined" | "recalled";
  };
  readonly stockCompensation: null | {
    readonly itemId: number;
    readonly locationId: string;
    readonly baseQuantity: string;
    readonly movementType: "out";
    readonly isReturn: boolean;
    readonly reason: string;
  };
  readonly effects: { readonly inventoryMovements: 0 | 1; readonly payables: 0; readonly expenses: 0 };
}

/** Resolves quarantined receipt quantities via append-only evidence.
 * - "release" transitions quarantined stock to accepted usable stock after
 *   verifying non-damaged state, LOT, expiry, minimum shelf-life policy at
 *   both resolutionDate and currentDate, and purchase order capacity / order
 *   amendment requirements, without creating a duplicate 'in' movement.
 * - "reject_return" rejects and returns quarantined stock to the supplier,
 *   restoring order delivery capacity for a replacement shipment and planning a
 *   single compensating 'out' return movement for stock items.
 * - "dispose" records safe disposal of damaged/expired quarantined stock and
 *   plans a single compensating 'out' (non-return) movement so disposed units
 *   are removed from clinic stock without creating payables or expenses.
 */
export function planQuarantineResolution(input: QuarantineResolutionInput): QuarantineResolutionPlan {
  validateOrder(input.order);
  invariant(input.order.status === "issued", "order_not_issued", "Quarantine resolution requires an issued order");
  identifier(input.id, "quarantine resolution id");
  reason(input.reason);
  dateOnly(input.resolutionDate);
  const effectiveCurrentDate = input.currentDate ?? input.resolutionDate;
  dateOnly(effectiveCurrentDate);
  invariant(
    input.resolutionDate <= effectiveCurrentDate,
    "invalid_resolution_date",
    "Quarantine resolution date cannot be in the future",
  );
  invariant(
    input.action === "release" || input.action === "reject_return" || input.action === "dispose",
    "invalid_quarantine_action",
    "Quarantine resolution action must be release, reject_return, or dispose",
  );
  const { receiptLine } = input;
  identifier(receiptLine.id, "quarantine receipt line");
  invariant(
    receiptLine.orderId === input.order.id && receiptLine.supplierPartyId === input.order.supplierPartyId
      && receiptLine.branchId === input.order.branchId,
    "receipt_owner_mismatch",
    "Quarantine receipt line belongs to another order, supplier, or branch",
  );
  invariant(receiptLine.orderVersion <= input.order.version, "stale_order", "Quarantine receipt line is from a future order version");
  invariant(receiptLine.disposition === "quarantined", "not_quarantined", "Only a quarantined receipt line can be resolved");
  const orderLine = input.order.lines.find((line) => line.id === receiptLine.orderLineId);
  invariant(orderLine && orderLine.itemId === receiptLine.itemId, "item_mismatch", "Quarantine receipt line item does not match the order line");
  const conversion = unitConversionSnapshot(receiptLine.conversion);
  invariant(
    conversion.itemId === orderLine.itemId && conversion.baseUnit === orderLine.conversion.baseUnit
      && conversion.basePrecision === orderLine.conversion.basePrecision,
    "unit_mismatch",
    "Quarantine receipt line base unit differs from the order line",
  );
  const prior = unique(input.priorResolutions, (row) => row.id, "prior quarantine resolution");
  invariant(!prior.has(input.id), "duplicate_source", "Quarantine resolution id already exists");
  let releasedAtoms = 0n;
  let returnedAtoms = 0n;
  let disposedAtoms = 0n;
  for (const row of prior.values()) {
    invariant(row.receiptLineId === receiptLine.id, "receipt_line_mismatch", "Prior resolution belongs to a different receipt line");
    invariant(
      row.action === "release" || row.action === "reject_return" || row.action === "dispose",
      "invalid_quarantine_action",
      "Invalid prior quarantine action",
    );
    const qty = quantityAtoms(row.baseQuantity, conversion.basePrecision);
    if (row.action === "release") releasedAtoms += qty;
    else if (row.action === "reject_return") returnedAtoms += qty;
    else disposedAtoms += qty;
  }
  const originalQuarantined = quantityAtoms(receiptLine.baseQuantity, conversion.basePrecision);
  const converted = convertQuantity(input.quantity, conversion);
  const currentAtoms = quantityAtoms(converted.baseQuantity, conversion.basePrecision);
  invariant(
    releasedAtoms + returnedAtoms + disposedAtoms + currentAtoms <= originalQuarantined,
    "quarantine_overresolved",
    "Quarantine resolution exceeds the remaining quarantined quantity",
  );
  const orderedAtoms = quantityAtoms(
    convertQuantity(orderLine.quantity, orderLine.conversion).baseQuantity,
    conversion.basePrecision,
  );
  const heldAtoms = quantityAtoms(
    receiptLine.heldForOrderAmendmentBaseQuantity ?? "0",
    conversion.basePrecision,
    true,
  );
  const nonHeldQuarantinedAtoms =
    originalQuarantined > heldAtoms ? originalQuarantined - heldAtoms : 0n;
  const acceptedAtReceiptAtoms = quantityAtoms(
    receiptLine.orderLineAcceptedAtReceiptBaseQuantity ?? "0",
    conversion.basePrecision,
    true,
  );
  const heldStartAtoms =
    receiptLine.orderLineHeldStartBaseQuantity !== undefined
      ? quantityAtoms(receiptLine.orderLineHeldStartBaseQuantity, conversion.basePrecision, true)
      : acceptedAtReceiptAtoms + nonHeldQuarantinedAtoms;
  const unapprovedHeldAtoms =
    heldAtoms === 0n
      ? 0n
      : input.order.version <= receiptLine.orderVersion
        ? heldAtoms
        : heldStartAtoms + heldAtoms > orderedAtoms
          ? heldStartAtoms + heldAtoms - orderedAtoms < heldAtoms
            ? heldStartAtoms + heldAtoms - orderedAtoms
            : heldAtoms
          : 0n;
  const approvedQuarantinedCapAtoms =
    originalQuarantined > unapprovedHeldAtoms ? originalQuarantined - unapprovedHeldAtoms : 0n;
  const priorDisposedExcessAtoms =
    disposedAtoms < unapprovedHeldAtoms ? disposedAtoms : unapprovedHeldAtoms;
  const priorWithinOrderDisposedAtoms = disposedAtoms - priorDisposedExcessAtoms;
  if (input.action === "release") {
    invariant(receiptLine.damaged !== true, "damaged_stock", "Damaged material cannot be released from quarantine to available stock");
    invariant(!orderLine.trackLot || receiptLine.lotCode !== null, "missing_lot", "This item requires a manufacturer lot before quarantine release");
    invariant(!orderLine.requiresExpiry || receiptLine.expiryDate !== null, "missing_expiry", "This item requires a known expiry date before quarantine release");
    if (receiptLine.expiryDate !== null) {
      dateOnly(receiptLine.expiryDate);
      const daysAtResolution = (Date.parse(`${receiptLine.expiryDate}T00:00:00.000Z`) - Date.parse(`${input.resolutionDate}T00:00:00.000Z`)) / 86_400_000;
      const daysAtCurrent = (Date.parse(`${receiptLine.expiryDate}T00:00:00.000Z`) - Date.parse(`${effectiveCurrentDate}T00:00:00.000Z`)) / 86_400_000;
      invariant(
        daysAtResolution > 0 &&
          daysAtResolution >= orderLine.minimumShelfLifeDays &&
          daysAtCurrent > 0 &&
          daysAtCurrent >= orderLine.minimumShelfLifeDays,
        "expired_receipt",
        "Quarantined material fails the current-date or resolution-date shelf-life policy",
      );
    }
    if (heldAtoms > 0n && releasedAtoms + currentAtoms > nonHeldQuarantinedAtoms) {
      invariant(
        input.order.version > receiptLine.orderVersion,
        "order_amendment_required",
        "Excess quantity held for order amendment cannot be released before an approved order amendment",
      );
    }
    invariant(
      releasedAtoms + priorWithinOrderDisposedAtoms + currentAtoms <= approvedQuarantinedCapAtoms,
      unapprovedHeldAtoms > 0n ? "order_amendment_required" : "overdelivery",
      "Quarantine release exceeds the purchase order's approved portion of this receipt line",
    );
    const baselineOrderAcceptedAtoms =
      input.orderLineAcceptedBaseQuantity !== undefined
        ? quantityAtoms(input.orderLineAcceptedBaseQuantity, conversion.basePrecision, true)
        : acceptedAtReceiptAtoms + releasedAtoms + priorWithinOrderDisposedAtoms;
    invariant(
      baselineOrderAcceptedAtoms + currentAtoms <= orderedAtoms,
      unapprovedHeldAtoms > 0n ? "order_amendment_required" : "overdelivery",
      "Quarantine release would exceed the purchase order's approved quantity",
    );
    releasedAtoms += currentAtoms;
  } else if (input.action === "reject_return") {
    returnedAtoms += currentAtoms;
  } else {
    disposedAtoms += currentAtoms;
  }
  const finalDisposedExcessAtoms =
    disposedAtoms < unapprovedHeldAtoms ? disposedAtoms : unapprovedHeldAtoms;
  const finalWithinOrderDisposedAtoms = disposedAtoms - finalDisposedExcessAtoms;
  const remainingAtoms = originalQuarantined - releasedAtoms - returnedAtoms - disposedAtoms;
  const effectiveLotStatus: "accepted" | "quarantined" | "recalled" =
    remainingAtoms > 0n ? "quarantined" : releasedAtoms > 0n ? "accepted" : "recalled";
  const stockCompensation = (input.action === "reject_return" || input.action === "dispose") && orderLine.kind === "stock"
    ? {
        itemId: orderLine.itemId,
        locationId: receiptLine.locationId,
        baseQuantity: converted.baseQuantity,
        movementType: "out" as const,
        isReturn: input.action === "reject_return",
        reason:
          input.action === "reject_return"
            ? `Quarantine rejection return ${input.id}: ${input.reason}`
            : `Quarantine disposal ${input.id}: ${input.reason}`,
      }
    : null;
  return freeze({
    id: input.id,
    receiptLineId: receiptLine.id,
    orderId: input.order.id,
    orderLineId: orderLine.id,
    itemId: orderLine.itemId,
    action: input.action,
    enteredQuantity: converted.enteredQuantity,
    baseQuantity: converted.baseQuantity,
    reason: input.reason,
    resolutionDate: input.resolutionDate,
    effectiveReceiptLine: {
      receiptLineId: receiptLine.id,
      releasedBaseQuantity: quantityText(releasedAtoms),
      returnedBaseQuantity: quantityText(returnedAtoms),
      disposedBaseQuantity: quantityText(disposedAtoms),
      disposedExcessBaseQuantity: quantityText(finalDisposedExcessAtoms),
      withinOrderDisposedBaseQuantity: quantityText(finalWithinOrderDisposedAtoms),
      remainingQuarantinedBaseQuantity: quantityText(remainingAtoms),
      effectiveLotStatus,
    },
    stockCompensation,
    effects: {
      inventoryMovements: stockCompensation ? (1 as const) : (0 as const),
      payables: 0 as const,
      expenses: 0 as const,
    },
  });
}
