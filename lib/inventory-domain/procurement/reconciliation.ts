import {
  invariant,
  positiveId,
  quantityAtoms,
  quantityText,
  unitConversionSnapshot,
  type UnitConversionSnapshot,
} from "../quantities";
import {
  NO_FINANCIAL_EFFECT,
  dateOnly,
  freeze,
  identifier,
  minorAmount,
  reason,
} from "./shared";

export interface LegacyMovementRecord {
  readonly movementId: number;
  readonly kind: "in" | "out" | "adjust";
  readonly signedBaseQuantity: string;
  readonly alreadyAllocatedBaseQuantity: string;
  readonly existingLotRemainingBaseQuantity?: string;
  readonly expiryDate: string | null;
  readonly unitCostMinor: number | null;
  readonly payableId: number | null;
}
export interface HistoricalReconciliationPlan {
  readonly itemId: number;
  readonly locationId: string;
  readonly reason: string;
  readonly netReconciledBaseQuantity: string;
  readonly lotsToCreate: ReadonlyArray<{
    readonly movementId: number;
    readonly itemId: number;
    readonly locationId: string;
    readonly baseQuantity: string;
    readonly expiryDate: string | null;
    readonly requiresExpiry: boolean;
    readonly status: "accepted" | "quarantined";
    readonly costStatus: "known" | "missing";
    readonly costSnapshot: {
      readonly source: "legacy_reconciliation";
      readonly traceability: "legacy_unknown";
      readonly conversion: UnitConversionSnapshot;
      readonly requiresExpiry: boolean;
      readonly unitCostMinor: number | null;
      readonly payableId: number | null;
      readonly reason: string;
    };
  }>;
  readonly allocationsToCreate: ReadonlyArray<{
    readonly movementId: number;
    readonly sourceLotMovementId: number;
    readonly locationId: string;
    readonly baseQuantity: string;
  }>;
  readonly effects: typeof NO_FINANCIAL_EFFECT;
}

/** Plans allocation of historical unallocated inventory_movements to an active
 * clinic store location without creating duplicate movements, payables, or
 * fabricated costs/LOT codes.
 *
 * Boundary note on `existingLotRemainingBaseQuantity` vs `alreadyAllocatedBaseQuantity` (R08):
 * - In database-backed reconciliation (`reconcileHistoricalMovements`), the server
 *   passes `existingLotRemainingBaseQuantity` on each positive movement from the
 *   actual remaining `stock_lots` balance in the store. That value already reflects
 *   any outflows allocated to that lot, so no secondary FIFO deduction is applied.
 * - In pure unit-test callers that omit `existingLotRemainingBaseQuantity`, the
 *   planner falls back to `alreadyAllocatedBaseQuantity` and deducts already-allocated
 *   negative outflows FIFO from already-allocated positive capacity.
 */
export function planHistoricalReconciliation(input: {
  readonly itemId: number;
  readonly baseUnit: string;
  readonly basePrecision: 0 | 1 | 2 | 3;
  readonly conversionVersion: number;
  readonly requiresExpiry?: boolean;
  readonly existingLotRemainingBaseQuantity?: string;
  readonly locationId: string;
  readonly reason: string;
  readonly movements: readonly LegacyMovementRecord[];
}): HistoricalReconciliationPlan {
  positiveId(input.itemId, "item id");
  identifier(input.locationId, "reconciliation location");
  reason(input.reason);
  const requiresExpiry = input.requiresExpiry ?? true;
  const topLevelExistingRemainingAtoms =
    input.existingLotRemainingBaseQuantity !== undefined
      ? quantityAtoms(input.existingLotRemainingBaseQuantity, input.basePrecision, true)
      : 0n;
  const conversion = unitConversionSnapshot({
    itemId: input.itemId,
    version: input.conversionVersion,
    baseUnit: input.baseUnit,
    enteredUnit: input.baseUnit,
    baseUnitsPerEnteredUnit: "1",
    enteredPrecision: input.basePrecision,
    basePrecision: input.basePrecision,
  });
  invariant(input.movements.length > 0, "empty_reconciliation", "At least one historical movement is required");
  const seen = new Set<number>();
  const positiveBuckets: Array<{
    movementId: number;
    remainingAtoms: bigint;
    unallocatedInitialAtoms: bigint;
    expiryDate: string | null;
    unitCostMinor: number | null;
    payableId: number | null;
    needsNewLot: boolean;
  }> = [];
  const negativeMovements: Array<{ movementId: number; neededAtoms: bigint }> = [];
  let alreadyAllocatedNegativeAtoms = 0n;
  for (const row of input.movements) {
    positiveId(row.movementId, "historical movement id");
    invariant(!seen.has(row.movementId), "duplicate_source", `Duplicate historical movement: ${row.movementId}`);
    seen.add(row.movementId);
    invariant(["in", "out", "adjust"].includes(row.kind), "invalid_movement_kind", "Invalid historical movement kind");
    if (row.expiryDate !== null) dateOnly(row.expiryDate);
    if (row.unitCostMinor !== null) minorAmount(row.unitCostMinor);
    if (row.payableId !== null) positiveId(row.payableId, "historical payable id");
    const isNegative = row.kind === "out" || (row.kind === "adjust" && row.signedBaseQuantity.startsWith("-"));
    const magnitudeText = row.signedBaseQuantity.startsWith("-") ? row.signedBaseQuantity.slice(1) : row.signedBaseQuantity;
    const magnitudeAtoms = quantityAtoms(magnitudeText, input.basePrecision, true);
    const allocatedAtoms = quantityAtoms(row.alreadyAllocatedBaseQuantity, input.basePrecision, true);
    invariant(allocatedAtoms <= magnitudeAtoms, "overallocated_movement", "Historical movement allocation exceeds its quantity");
    const unallocatedAtoms = magnitudeAtoms - allocatedAtoms;
    if (isNegative) {
      alreadyAllocatedNegativeAtoms += allocatedAtoms;
      if (unallocatedAtoms > 0n) {
        negativeMovements.push({ movementId: row.movementId, neededAtoms: unallocatedAtoms });
      }
    } else {
      const existingRemainingAtoms =
        row.existingLotRemainingBaseQuantity !== undefined
          ? quantityAtoms(row.existingLotRemainingBaseQuantity, input.basePrecision, true)
          : allocatedAtoms;
      const availableAtoms = unallocatedAtoms + existingRemainingAtoms;
      if (availableAtoms > 0n) {
        positiveBuckets.push({
          movementId: row.movementId,
          remainingAtoms: availableAtoms,
          unallocatedInitialAtoms: unallocatedAtoms,
          expiryDate: row.expiryDate,
          unitCostMinor: row.unitCostMinor,
          payableId: row.payableId,
          needsNewLot: unallocatedAtoms > 0n,
        });
      }
    }
  }
  // When existingLotRemainingBaseQuantity was not explicitly supplied by DB, deduct already-allocated negative outflows FIFO from already-allocated positive capacity
  if (alreadyAllocatedNegativeAtoms > 0n && input.movements.every((m) => m.existingLotRemainingBaseQuantity === undefined)) {
    let toDeduct = alreadyAllocatedNegativeAtoms;
    for (const bucket of positiveBuckets) {
      if (toDeduct === 0n) break;
      const existingPart = bucket.remainingAtoms - bucket.unallocatedInitialAtoms;
      if (existingPart <= 0n) continue;
      const cut = existingPart <= toDeduct ? existingPart : toDeduct;
      bucket.remainingAtoms -= cut;
      toDeduct -= cut;
    }
  }
  const totalUnallocatedPositive = positiveBuckets.reduce((sum, row) => sum + row.unallocatedInitialAtoms, 0n);
  const totalAvailablePositive = positiveBuckets.reduce((sum, row) => sum + row.remainingAtoms, 0n) + topLevelExistingRemainingAtoms;
  const totalNegative = negativeMovements.reduce((sum, row) => sum + row.neededAtoms, 0n);
  invariant(totalUnallocatedPositive > 0n || totalNegative > 0n, "already_reconciled", "All historical movements for this item are already allocated");
  invariant(totalAvailablePositive >= totalNegative, "negative_legacy_balance", "Historical negative movements exceed available positive inflows");
  const lotsToCreate: HistoricalReconciliationPlan["lotsToCreate"][number][] = [];
  const allocationsToCreate: HistoricalReconciliationPlan["allocationsToCreate"][number][] = [];
  for (const bucket of positiveBuckets) {
    if (!bucket.needsNewLot) continue;
    const lotStatus: "accepted" | "quarantined" =
      requiresExpiry && bucket.expiryDate === null ? "quarantined" : "accepted";
    lotsToCreate.push({
      movementId: bucket.movementId,
      itemId: input.itemId,
      locationId: input.locationId,
      baseQuantity: quantityText(bucket.unallocatedInitialAtoms),
      expiryDate: bucket.expiryDate,
      requiresExpiry,
      status: lotStatus,
      costStatus: bucket.unitCostMinor !== null ? "known" : "missing",
      costSnapshot: {
        source: "legacy_reconciliation",
        traceability: "legacy_unknown",
        conversion,
        requiresExpiry,
        unitCostMinor: bucket.unitCostMinor,
        payableId: bucket.payableId,
        reason: input.reason,
      },
    });
    allocationsToCreate.push({
      movementId: bucket.movementId,
      sourceLotMovementId: bucket.movementId,
      locationId: input.locationId,
      baseQuantity: quantityText(bucket.unallocatedInitialAtoms),
    });
  }
  let existingBucketsUsed = false;
  for (const neg of negativeMovements) {
    let needed = neg.neededAtoms;
    // Pass 1: allocate against prior unallocated legacy positive movements first
    for (const bucket of positiveBuckets) {
      if (needed === 0n) break;
      if (!bucket.needsNewLot || bucket.remainingAtoms === 0n) continue;
      if (bucket.movementId > neg.movementId) continue;
      const unallocatedAvail =
        bucket.remainingAtoms <= bucket.unallocatedInitialAtoms
          ? bucket.remainingAtoms
          : bucket.unallocatedInitialAtoms;
      if (unallocatedAvail === 0n) continue;
      const take = unallocatedAvail <= needed ? unallocatedAvail : needed;
      bucket.remainingAtoms -= take;
      needed -= take;
      allocationsToCreate.push({
        movementId: neg.movementId,
        sourceLotMovementId: bucket.movementId,
        locationId: input.locationId,
        baseQuantity: quantityText(take),
      });
    }
    // Pass 2: allocate any remaining unallocated outflow against prior existing tracked positive lot capacity
    for (const bucket of positiveBuckets) {
      if (needed === 0n) break;
      if (bucket.remainingAtoms === 0n) continue;
      if (bucket.movementId > neg.movementId) continue;
      const take = bucket.remainingAtoms <= needed ? bucket.remainingAtoms : needed;
      bucket.remainingAtoms -= take;
      needed -= take;
      existingBucketsUsed = true;
      allocationsToCreate.push({
        movementId: neg.movementId,
        sourceLotMovementId: bucket.movementId,
        locationId: input.locationId,
        baseQuantity: quantityText(take),
      });
    }
    invariant(
      needed === 0n,
      "unresolved_historical_lineage",
      "Historical outflow precedes available positive inflow; cannot attribute lot lineage retroactively",
    );
  }
  const netReconciledAtoms = existingBucketsUsed
    ? positiveBuckets.reduce((sum, row) => sum + row.remainingAtoms, 0n)
    : totalUnallocatedPositive - totalNegative;
  return freeze({
    itemId: input.itemId,
    locationId: input.locationId,
    reason: input.reason,
    netReconciledBaseQuantity: quantityText(netReconciledAtoms),
    lotsToCreate,
    allocationsToCreate,
    effects: NO_FINANCIAL_EFFECT,
  });
}
