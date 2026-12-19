import { quantityAtoms, quantityText } from "@/lib/inventory-domain/quantities";

export interface ReceiptLineRow {
  readonly id: string;
  readonly order_id: string;
  readonly document: {
    readonly orderLineId: string;
    readonly disposition: "accepted" | "quarantined" | "rejected";
    readonly baseQuantity: string;
    readonly itemId: number;
    readonly lotCode: string | null;
    readonly expiryDate: string | null;
    readonly locationId: string;
    readonly conversion: {
      readonly enteredUnit: string;
      readonly baseUnit: string;
    };
  };
}

export interface QuarantineDispositionRow {
  readonly id: string;
  readonly receipt_line_id: string;
  readonly order_id: string;
  readonly order_line_id: string;
  readonly action: "release" | "reject_return" | "dispose";
  readonly base_qty: string;
  readonly reason: string;
}

/** Released quarantine is accepted evidence; unreleased portions stay unavailable. */
export function effectiveOrderReceipts<T extends ReceiptLineRow>(
  data: {
    readonly receipts: readonly T[];
    readonly quarantineDispositions?: readonly QuarantineDispositionRow[];
  },
  orderId: string,
): T[] {
  return data.receipts
    .filter((row) => row.order_id === orderId)
    .map((row) => {
      if (row.document.disposition === "quarantined") {
        const released = (data.quarantineDispositions ?? [])
          .filter((d) => d.receipt_line_id === row.id && d.action === "release")
          .reduce((sum, d) => sum + quantityAtoms(d.base_qty, 3, true), 0n);
        if (released > 0n) {
          return {
            ...row,
            document: {
              ...row.document,
              disposition: "accepted" as const,
              baseQuantity: quantityText(released),
            },
          };
        }
      }
      return row;
    });
}
