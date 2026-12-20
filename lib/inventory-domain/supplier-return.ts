import { invariant, quantityAtoms } from "./quantities";

export interface SupplierReturnInput {
  readonly invoiceLineId: string;
  readonly receiptLineId: string;
  readonly quantity: string;
  readonly creditNote: string;
  readonly creditMinor: number;
}

export function validSupplierReturn(
  input: SupplierReturnInput | undefined,
): input is SupplierReturnInput {
  return (
    Boolean(input) &&
    [input!.invoiceLineId, input!.receiptLineId, input!.creditNote].every(
      (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 100,
    ) &&
    typeof input!.quantity === "string" &&
    /^[0-9]{1,9}(?:\.[0-9]{1,3})?$/.test(input!.quantity) &&
    Number(input!.quantity) > 0 &&
    Number.isSafeInteger(input!.creditMinor) &&
    input!.creditMinor > 0
  );
}

/**
 * Computes the exact cumulative net merchandise credit for a partial supplier return.
 * Freight stays on the purchase; discount is allocated proportionally using floor rounding
 * so cumulative partial returns can never exceed the net merchandise value.
 */
export function expectedSupplierReturnCreditMinor(input: {
  readonly lineTotalMinor: number;
  readonly lineDiscountMinor: number;
  readonly totalBaseQty: string;
  readonly priorReturnedBaseQty: string;
  readonly returnedBaseQty: string;
}): number {
  invariant(
    Number.isSafeInteger(input.lineTotalMinor) && input.lineTotalMinor >= 0,
    "invalid_money",
    "Line total must be a non-negative safe integer",
  );
  invariant(
    Number.isSafeInteger(input.lineDiscountMinor) && input.lineDiscountMinor >= 0,
    "invalid_money",
    "Line discount must be a non-negative safe integer",
  );
  invariant(
    input.lineTotalMinor >= input.lineDiscountMinor,
    "invalid_money",
    "Discount cannot exceed line total",
  );
  const totalQty = quantityAtoms(input.totalBaseQty, 3, false);
  const priorQty = quantityAtoms(input.priorReturnedBaseQty, 3, true);
  const qty = quantityAtoms(input.returnedBaseQty, 3, false);
  invariant(priorQty + qty <= totalQty, "return_exceeds_receipt", "Returned quantity exceeds invoiced line quantity");
  const net = BigInt(input.lineTotalMinor - input.lineDiscountMinor);
  const credit = (net * (priorQty + qty)) / totalQty - (net * priorQty) / totalQty;
  invariant(credit >= 0n && credit <= BigInt(Number.MAX_SAFE_INTEGER), "money_overflow", "Credit exceeds safe integer");
  return Number(credit);
}
