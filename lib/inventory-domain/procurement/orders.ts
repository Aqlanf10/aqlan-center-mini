import { requireCurrency, type Currency } from "../../money";
import {
  convertQuantity,
  decimalRatio,
  invariant,
  positiveId,
  quantityAtoms,
  quantityText,
  unitConversionSnapshot,
  type UnitConversionSnapshot,
} from "../quantities";
import {
  requireCurrentApproval,
  type RequestApproval,
  type RequestRevision,
} from "./requests";
import {
  NO_FINANCIAL_EFFECT,
  allocateMinor,
  freeze,
  identifier,
  minorAmount,
  priceTotal,
  reason,
  safeMinor,
  unique,
  validateValuation,
  valuationSnapshot,
  type PriorInspectedQuantity,
  type UnitPrice,
} from "./shared";

export interface SourceAllocation {
  readonly id: string; readonly requestId: string; readonly requestLineId: string; readonly baseQuantity: string;
}
export interface CommittedSourceAllocation extends SourceAllocation {
  readonly currency: Currency; readonly amountMinor: number; readonly baseAmountMinor: number;
}
export interface PurchaseOrderLine {
  readonly id: string; readonly itemId: number; readonly kind: "stock" | "non_stock" | "asset";
  readonly quantity: string; readonly conversion: UnitConversionSnapshot; readonly price: UnitPrice;
  readonly trackLot: boolean; readonly requiresExpiry: boolean; readonly minimumShelfLifeDays: number;
  readonly sources: readonly SourceAllocation[];
}
export interface PurchaseOrder {
  readonly id: string; readonly version: number; readonly branchId: string; readonly supplierPartyId: number;
  readonly currency: Currency; readonly shippingMinor: number; readonly discountMinor: number;
  readonly lines: readonly PurchaseOrderLine[];
}
export interface IssuedPurchaseOrder extends PurchaseOrder { readonly status: "issued" }

export function validateOrder(order: PurchaseOrder): void {
  identifier(order.id, "order id"); identifier(order.branchId, "order branch");
  positiveId(order.version, "order version"); positiveId(order.supplierPartyId, "order supplier");
  requireCurrency(order.currency, "purchase order", order.id);
  minorAmount(order.shippingMinor); minorAmount(order.discountMinor);
  invariant(order.lines.length > 0, "empty_order", "Order needs lines");
  unique(order.lines, (line) => line.id, "order line");
  for (const line of order.lines) {
    positiveId(line.itemId, "order item");
    invariant(["stock", "non_stock", "asset"].includes(line.kind), "invalid_item_kind", "Invalid item kind");
    invariant(line.conversion.itemId === line.itemId, "item_mismatch", "Conversion belongs to a different item");
    convertQuantity(line.quantity, line.conversion);
    priceTotal(line.price, line.quantity, order.currency);
    invariant(typeof line.trackLot === "boolean" && typeof line.requiresExpiry === "boolean", "invalid_tracking", "Tracking policy must be explicit");
    invariant(Number.isSafeInteger(line.minimumShelfLifeDays) && line.minimumShelfLifeDays >= 0 && line.minimumShelfLifeDays <= 36_500,
      "invalid_shelf_life", "Minimum shelf life must be bounded whole days");
  }
}

/** A validated issuance plan, still requiring a permissioned atomic transaction.
 * Supplier active/kind checks belong to the parties owner, never a numeric-id guess.
 */
export function planOrderIssue(input: {
  readonly order: PurchaseOrder;
  readonly requests: readonly { readonly request: RequestRevision; readonly approval: RequestApproval }[];
  readonly priorAllocations: readonly CommittedSourceAllocation[];
  readonly supplier: { readonly id: number; readonly active: boolean; readonly isSupplier: boolean };
}): { readonly order: IssuedPurchaseOrder; readonly allocations: readonly CommittedSourceAllocation[];
  readonly totalMinor: number; readonly effects: typeof NO_FINANCIAL_EFFECT } {
  return planOrderIssueInternal(input);
}

function planOrderIssueInternal(
  input: {
    readonly order: PurchaseOrder;
    readonly requests: readonly { readonly request: RequestRevision; readonly approval: RequestApproval }[];
    readonly priorAllocations: readonly CommittedSourceAllocation[];
    readonly supplier: { readonly id: number; readonly active: boolean; readonly isSupplier: boolean };
  },
  options?: { readonly skipSubsetBaseReconciliation?: boolean },
): { readonly order: IssuedPurchaseOrder; readonly allocations: readonly CommittedSourceAllocation[];
  readonly totalMinor: number; readonly effects: typeof NO_FINANCIAL_EFFECT } {
  const { order } = input;
  validateOrder(order);
  invariant(input.supplier.id === order.supplierPartyId && input.supplier.active === true && input.supplier.isSupplier === true,
    "invalid_supplier", "A new order requires this active supplier from parties");
  const requests = unique(input.requests, (row) => row.request.id, "request");
  for (const { request, approval } of requests.values()) {
    requireCurrentApproval(request, approval);
    invariant(request.branchId === order.branchId, "branch_mismatch", "Order and request branches differ");
    invariant(request.proposedSupplierPartyId === null || request.proposedSupplierPartyId === order.supplierPartyId,
      "supplier_mismatch", "Supplier choice is outside the approved request");
    invariant(approval.valueCeiling !== null, "value_approval_required", "A quantity-only approval cannot authorize a supplier order");
    validateValuation(approval.valueCeiling);
    invariant(approval.valueCeiling.currency === order.currency, "currency_mismatch", "Order currency requires a matching approved value snapshot");
  }
  const historical = unique(input.priorAllocations, (row) => row.id, "prior allocation");
  const cumulativeQty = new Map<string, bigint>();
  const cumulativeMoney = new Map<string, bigint>();
  const priorBaseMoney = new Map<string, bigint>();
  const sourceKey = (row: SourceAllocation) => JSON.stringify([row.requestId, row.requestLineId]);
  for (const row of historical.values()) {
    identifier(row.requestId, "allocation request"); identifier(row.requestLineId, "allocation line");
    const owner = requests.get(row.requestId);
    invariant(owner, "unknown_prior_source", "Prior source allocation is outside the supplied request scope");
    invariant(row.currency === owner.approval.valueCeiling!.currency, "currency_mismatch", "Prior allocation currency differs from the approved source");
    const key = sourceKey(row);
    cumulativeQty.set(key, (cumulativeQty.get(key) ?? 0n) + quantityAtoms(row.baseQuantity));
    cumulativeMoney.set(row.requestId, (cumulativeMoney.get(row.requestId) ?? 0n) + BigInt(minorAmount(row.amountMinor)));
    priorBaseMoney.set(row.requestId, (priorBaseMoney.get(row.requestId) ?? 0n) + BigInt(minorAmount(row.baseAmountMinor)));
  }
  for (const [requestId, amount] of cumulativeMoney) {
    const ceiling = requests.get(requestId)!.approval.valueCeiling!;
    invariant(amount <= BigInt(ceiling.amountMinor), "source_budget_exceeded", "Historical order value exceeds the approved budget");
    if (!options?.skipSubsetBaseReconciliation) {
      invariant(BigInt(valuationSnapshot({ ...ceiling, amountMinor: safeMinor(amount) }).baseAmountMinor) === priorBaseMoney.get(requestId),
        "valuation_mismatch", "Historical source valuation does not reconcile to its fixed rate");
    }
  }
  const totals = order.lines.map((line) => {
    invariant(line.price.state === "known", "unconfirmed_order_price", "Issued orders require a known approved quote price");
    return { id: line.id, amountMinor: priceTotal(line.price, line.quantity, order.currency)! };
  });
  const subtotal = totals.reduce((total, row) => total + BigInt(row.amountMinor), 0n);
  invariant(BigInt(order.discountMinor) <= subtotal, "excess_discount", "Discount exceeds line value");
  const weights = totals.map((row) => ({ id: row.id, weight: String(row.amountMinor) }));
  // Explicit equal weights for an entirely free/gift order; save this policy with the plan.
  if (subtotal === 0n) for (const row of weights) row.weight = "1";
  const shipping = new Map(allocateMinor(order.shippingMinor, weights).map((row) => [row.id, row.amountMinor]));
  const discounts = new Map(allocateMinor(order.discountMinor, weights).map((row) => [row.id, row.amountMinor]));
  const allocationIds = new Set<string>();
  const allocations: CommittedSourceAllocation[] = [];
  for (const line of order.lines) {
    invariant(line.sources.length > 0, "missing_sources", "Every order line must allocate approved request quantities");
    const base = quantityAtoms(convertQuantity(line.quantity, line.conversion).baseQuantity);
    const sourceQuantities = line.sources.map((source) => quantityAtoms(source.baseQuantity));
    invariant(sourceQuantities.reduce((sum, qty) => sum + qty, 0n) === base,
      "source_quantity_mismatch", "Request allocations must exactly equal the order line quantity");
    const total = BigInt(totals.find((row) => row.id === line.id)!.amountMinor)
      + BigInt(shipping.get(line.id)!) - BigInt(discounts.get(line.id)!);
    const portions = new Map(allocateMinor(safeMinor(total), line.sources.map((source, index) => ({ id: source.id, weight: String(sourceQuantities[index]) })))
      .map((row) => [row.id, row.amountMinor]));
    for (const source of line.sources) {
      identifier(source.id, "source allocation id");
      invariant(!allocationIds.has(source.id) && !historical.has(source.id), "duplicate_source", "Source allocation id was already used");
      allocationIds.add(source.id);
      const owner = requests.get(source.requestId);
      invariant(owner, "unapproved_source", "Source request is not approved in this scope");
      const approved = owner.approval.lines.find((row) => row.lineId === source.requestLineId);
      const requested = owner.request.lines.find((row) => row.id === source.requestLineId);
      invariant(approved && requested && approved.itemId === line.itemId, "item_mismatch", "Order source belongs to a different item or line");
      invariant(requested.conversion.baseUnit === line.conversion.baseUnit && requested.conversion.basePrecision === line.conversion.basePrecision,
        "unit_mismatch", "Order source base unit differs from approval");
      const key = sourceKey(source);
      const quantity = (cumulativeQty.get(key) ?? 0n) + quantityAtoms(source.baseQuantity);
      invariant(quantity <= quantityAtoms(approved.baseQuantity, 3, true), "source_overallocated", "Combined order allocations exceed approved quantity");
      cumulativeQty.set(key, quantity);
      const ceiling = owner.approval.valueCeiling!;
      const amount = portions.get(source.id)!;
      cumulativeMoney.set(source.requestId, (cumulativeMoney.get(source.requestId) ?? 0n) + BigInt(amount));
      invariant(cumulativeMoney.get(source.requestId)! <= BigInt(ceiling.amountMinor), "source_budget_exceeded", "Combined issued value exceeds the fixed approved budget");
      allocations.push({ ...source, baseQuantity: quantityText(quantityAtoms(source.baseQuantity)),
        currency: order.currency, amountMinor: amount, baseAmountMinor: 0 });
    }
  }
  if (!options?.skipSubsetBaseReconciliation) {
    // Convert a source request's cumulative value once, then apportion its new
    // rounded base delta. Splitting a source cannot erase sub-YER value or budget.
    for (const requestId of new Set(allocations.map((row) => row.requestId))) {
      const ceiling = requests.get(requestId)!.approval.valueCeiling!;
      const baseTotal = BigInt(valuationSnapshot({ ...ceiling, amountMinor: safeMinor(cumulativeMoney.get(requestId)!) }).baseAmountMinor);
      const delta = safeMinor(baseTotal - (priorBaseMoney.get(requestId) ?? 0n));
      const group = allocations.filter((row) => row.requestId === requestId);
      const baseParts = new Map(allocateMinor(delta, group.map((row) => ({ id: row.id, weight: String(row.amountMinor) })))
        .map((row) => [row.id, row.amountMinor]));
      for (let index = 0; index < allocations.length; index += 1) {
        if (allocations[index].requestId === requestId) allocations[index] = { ...allocations[index], baseAmountMinor: baseParts.get(allocations[index].id)! };
      }
    }
  }
  const resultOrder = { ...order, status: "issued" as const,
    lines: order.lines.map((line) => ({ ...line, conversion: unitConversionSnapshot(line.conversion),
      price: { ...line.price }, sources: line.sources.map((source) => ({ ...source })) })) };
  return freeze({ order: resultOrder, allocations,
    totalMinor: safeMinor(subtotal + BigInt(order.shippingMinor) - BigInt(order.discountMinor)), effects: NO_FINANCIAL_EFFECT });
}

/** Plans an explicit purchase order amendment (version N -> N+1) backed by
 * approved purchase request sources. Preserves existing lines and source
 * allocations append-only and computes the incremental source allocations.
 */
export function planOrderAmendment(input: {
  readonly currentOrder: IssuedPurchaseOrder;
  readonly amendedOrder: PurchaseOrder;
  readonly requests: readonly { readonly request: RequestRevision; readonly approval: RequestApproval }[];
  readonly priorAllocations: readonly CommittedSourceAllocation[];
  readonly priorReceipts?: readonly PriorInspectedQuantity[];
  readonly supplier: { readonly id: number; readonly active: boolean; readonly isSupplier: boolean };
  readonly reason: string;
}): {
  readonly order: IssuedPurchaseOrder;
  readonly allocations: readonly CommittedSourceAllocation[];
  readonly newAllocations: readonly CommittedSourceAllocation[];
  readonly totalMinor: number;
  readonly effects: typeof NO_FINANCIAL_EFFECT;
} {
  validateOrder(input.currentOrder);
  invariant(input.currentOrder.status === "issued", "order_not_issued", "Only an issued order can be amended");
  validateOrder(input.amendedOrder);
  reason(input.reason);
  invariant(
    input.amendedOrder.id === input.currentOrder.id && input.amendedOrder.version === input.currentOrder.version + 1,
    "stale_version",
    "Order amendment must increment the current order version by one",
  );
  invariant(
    input.amendedOrder.branchId === input.currentOrder.branchId &&
      input.amendedOrder.supplierPartyId === input.currentOrder.supplierPartyId &&
      input.amendedOrder.currency === input.currentOrder.currency,
    "invalid_transition",
    "Order amendment cannot change branch, supplier, or currency",
  );
  const amendedLinesById = unique(input.amendedOrder.lines, (line) => line.id, "amended order line");
  const priorReceiptsByLine = unique(input.priorReceipts ?? [], (row) => row.orderLineId, "prior receipt total");
  const currentSourceIds = new Set<string>();
  for (const currentLine of input.currentOrder.lines) {
    const amendedLine = amendedLinesById.get(currentLine.id);
    invariant(amendedLine, "invalid_transition", "Order amendment cannot remove existing order lines");
    invariant(
      amendedLine.itemId === currentLine.itemId &&
        amendedLine.kind === currentLine.kind &&
        amendedLine.conversion.baseUnit === currentLine.conversion.baseUnit &&
        amendedLine.conversion.basePrecision === currentLine.conversion.basePrecision,
      "item_mismatch",
      "Order amendment cannot alter an existing line's item or base unit",
    );
    invariant(
      amendedLine.conversion.version === currentLine.conversion.version &&
        amendedLine.conversion.enteredUnit === currentLine.conversion.enteredUnit &&
        amendedLine.conversion.enteredPrecision === currentLine.conversion.enteredPrecision &&
        decimalRatio(amendedLine.conversion.baseUnitsPerEnteredUnit).numerator *
          decimalRatio(currentLine.conversion.baseUnitsPerEnteredUnit).denominator ===
          decimalRatio(currentLine.conversion.baseUnitsPerEnteredUnit).numerator *
            decimalRatio(amendedLine.conversion.baseUnitsPerEnteredUnit).denominator,
      "invalid_transition",
      "Order amendment cannot alter an existing line's unit conversion",
    );
    invariant(
      (!currentLine.trackLot || amendedLine.trackLot) &&
        (!currentLine.requiresExpiry || amendedLine.requiresExpiry) &&
        amendedLine.minimumShelfLifeDays >= currentLine.minimumShelfLifeDays,
      "invalid_transition",
      "Order amendment cannot weaken lot tracking, expiry requirement, or minimum shelf life on an existing line",
    );
    const currentBaseAtoms = quantityAtoms(convertQuantity(currentLine.quantity, currentLine.conversion).baseQuantity);
    const amendedBaseAtoms = quantityAtoms(convertQuantity(amendedLine.quantity, amendedLine.conversion).baseQuantity);
    invariant(amendedBaseAtoms >= currentBaseAtoms, "invalid_transition", "Order amendment cannot reduce ordered line quantity");
    const rec = priorReceiptsByLine.get(currentLine.id);
    if (rec) {
      const recAccepted = quantityAtoms(rec.acceptedBaseQuantity ?? "0", 3, true);
      const recDisposed = quantityAtoms(rec.disposedBaseQuantity ?? "0", 3, true);
      const recDisposedExcess =
        rec.disposedExcessBaseQuantity !== undefined
          ? quantityAtoms(rec.disposedExcessBaseQuantity, 3, true)
          : recAccepted + recDisposed > currentBaseAtoms && recAccepted <= currentBaseAtoms
            ? recAccepted + recDisposed - currentBaseAtoms
            : 0n;
      const recWithinOrderDisposed = recDisposed > recDisposedExcess ? recDisposed - recDisposedExcess : 0n;
      const committedAtoms = recAccepted + recWithinOrderDisposed;
      invariant(amendedBaseAtoms >= committedAtoms, "invalid_transition", "Amended quantity cannot be below already accepted/disposed quantity");
    }
    const amendedSourcesById = unique(amendedLine.sources, (s) => s.id, "amended line source");
    for (const currentSource of currentLine.sources) {
      currentSourceIds.add(currentSource.id);
      const preserved = amendedSourcesById.get(currentSource.id);
      invariant(
        preserved &&
          preserved.requestId === currentSource.requestId &&
          preserved.requestLineId === currentSource.requestLineId &&
          quantityAtoms(preserved.baseQuantity) === quantityAtoms(currentSource.baseQuantity),
        "invalid_transition",
        "Order amendment must preserve all previously committed source allocations",
      );
    }
  }
  unique(input.priorAllocations, (row) => row.id, "prior allocation");
  const externalPriorAllocations = input.priorAllocations.filter((row) => !currentSourceIds.has(row.id));
  const providedCurrentAllocations = input.priorAllocations.filter((row) => currentSourceIds.has(row.id));
  const currentOrderAllocations =
    providedCurrentAllocations.length === currentSourceIds.size
      ? providedCurrentAllocations
      : (() => {
          const baseline = planOrderIssueInternal(
            {
              order: input.currentOrder,
              requests: input.requests,
              priorAllocations: externalPriorAllocations,
              supplier: input.supplier,
            },
            { skipSubsetBaseReconciliation: providedCurrentAllocations.length > 0 },
          );
          return baseline.allocations.map(
            (row) => providedCurrentAllocations.find((p) => p.id === row.id) ?? row,
          );
        })();
  const requestsById = unique(input.requests, (row) => row.request.id, "approved request");
  const allPersistedAllocations = [...externalPriorAllocations, ...currentOrderAllocations];
  const fullPriorMoney = new Map<string, bigint>();
  const fullPriorBase = new Map<string, bigint>();
  for (const row of allPersistedAllocations) {
    identifier(row.requestId, "allocation request");
    identifier(row.requestLineId, "allocation line");
    const owner = requestsById.get(row.requestId);
    invariant(owner, "unknown_prior_source", "Prior source allocation is outside the supplied request scope");
    requireCurrentApproval(owner.request, owner.approval);
    invariant(owner.approval.valueCeiling !== null, "value_approval_required", "A quantity-only approval cannot authorize a supplier order");
    validateValuation(owner.approval.valueCeiling);
    invariant(row.currency === owner.approval.valueCeiling.currency, "currency_mismatch", "Prior allocation currency differs from the approved source");
    fullPriorMoney.set(row.requestId, (fullPriorMoney.get(row.requestId) ?? 0n) + BigInt(minorAmount(row.amountMinor)));
    fullPriorBase.set(row.requestId, (fullPriorBase.get(row.requestId) ?? 0n) + BigInt(minorAmount(row.baseAmountMinor)));
  }
  for (const [requestId, amount] of fullPriorMoney) {
    const ceiling = requestsById.get(requestId)!.approval.valueCeiling!;
    invariant(amount <= BigInt(ceiling.amountMinor), "source_budget_exceeded", "Historical order value exceeds the approved budget");
    invariant(
      BigInt(valuationSnapshot({ ...ceiling, amountMinor: safeMinor(amount) }).baseAmountMinor) === fullPriorBase.get(requestId),
      "valuation_mismatch",
      "Historical source valuation does not reconcile to its fixed rate",
    );
  }
  const fullPlan = planOrderIssueInternal(
    {
      order: input.amendedOrder,
      requests: input.requests,
      priorAllocations: externalPriorAllocations,
      supplier: input.supplier,
    },
    { skipSubsetBaseReconciliation: true },
  );
  const rawNewAllocations = fullPlan.allocations.filter((row) => !currentSourceIds.has(row.id));
  invariant(rawNewAllocations.length > 0, "invalid_transition", "Order amendment must add at least one new approved source allocation");
  const currentAllocationsById = new Map(currentOrderAllocations.map((row) => [row.id, row]));
  const newAllocationsById = new Map<string, CommittedSourceAllocation>();
  const involvedRequestIds = new Set(fullPlan.allocations.map((row) => row.requestId));
  for (const requestId of involvedRequestIds) {
    const ceiling = requestsById.get(requestId)!.approval.valueCeiling!;
    const externalMoney = externalPriorAllocations
      .filter((row) => row.requestId === requestId)
      .reduce((sum, row) => sum + BigInt(minorAmount(row.amountMinor)), 0n);
    const externalBase = externalPriorAllocations
      .filter((row) => row.requestId === requestId)
      .reduce((sum, row) => sum + BigInt(minorAmount(row.baseAmountMinor)), 0n);
    const persistedCurrentMoney = currentOrderAllocations
      .filter((row) => row.requestId === requestId)
      .reduce((sum, row) => sum + BigInt(minorAmount(row.amountMinor)), 0n);
    const persistedCurrentBase = currentOrderAllocations
      .filter((row) => row.requestId === requestId)
      .reduce((sum, row) => sum + BigInt(minorAmount(row.baseAmountMinor)), 0n);
    const targetOrderMoney = fullPlan.allocations
      .filter((row) => row.requestId === requestId)
      .reduce((sum, row) => sum + BigInt(minorAmount(row.amountMinor)), 0n);
    const deltaMoney = targetOrderMoney - persistedCurrentMoney;
    invariant(
      deltaMoney >= 0n,
      "invalid_transition",
      "Order amendment cannot reduce previously committed source allocation value",
    );
    invariant(
      externalMoney + persistedCurrentMoney + deltaMoney <= BigInt(ceiling.amountMinor),
      "source_budget_exceeded",
      "Combined issued value exceeds the fixed approved budget",
    );
    const targetCumulativeBase = BigInt(
      valuationSnapshot({
        ...ceiling,
        amountMinor: safeMinor(externalMoney + persistedCurrentMoney + deltaMoney),
      }).baseAmountMinor,
    );
    const deltaBase = targetCumulativeBase - externalBase - persistedCurrentBase;
    invariant(
      deltaBase >= 0n,
      "invalid_transition",
      "Order amendment cannot reduce previously committed base currency valuation",
    );
    const newGroup = rawNewAllocations.filter((row) => row.requestId === requestId);
    if (newGroup.length === 0) {
      invariant(
        deltaMoney === 0n && deltaBase === 0n,
        "invalid_transition",
        "Order amendment cannot alter the monetary commitment of a request without a new source allocation for that request",
      );
      continue;
    }
    const rawNewTotal = newGroup.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n);
    const moneyWeights = newGroup.map((row) => ({
      id: row.id,
      weight: rawNewTotal > 0n ? String(row.amountMinor) : String(quantityAtoms(row.baseQuantity)),
    }));
    const moneyParts = new Map(
      allocateMinor(safeMinor(deltaMoney), moneyWeights).map((row) => [row.id, row.amountMinor]),
    );
    const baseWeights = newGroup.map((row) => ({
      id: row.id,
      weight: deltaMoney > 0n ? String(moneyParts.get(row.id)!) : String(quantityAtoms(row.baseQuantity)),
    }));
    const baseParts = new Map(
      allocateMinor(safeMinor(deltaBase), baseWeights).map((row) => [row.id, row.amountMinor]),
    );
    for (const row of newGroup) {
      newAllocationsById.set(row.id, {
        ...row,
        amountMinor: moneyParts.get(row.id)!,
        baseAmountMinor: baseParts.get(row.id)!,
      });
    }
  }
  const newAllocations = rawNewAllocations.map((row) => newAllocationsById.get(row.id)!);
  const allocations = fullPlan.allocations.map(
    (row) => currentAllocationsById.get(row.id) ?? newAllocationsById.get(row.id)!,
  );
  return freeze({
    order: fullPlan.order,
    allocations,
    newAllocations,
    totalMinor: fullPlan.totalMinor,
    effects: NO_FINANCIAL_EFFECT,
  });
}
