import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  ensureSchema: vi.fn(),
  getPool: vi.fn(),
  payableAmountSql: (alias: string) => `${alias}.amount_minor`,
  payableSettledTotalSql: () => "0",
  insertAuditRow: vi.fn(),
}));
import { validateReferenceInput } from "@/lib/inventory-domain/reference-validation";
import { effectiveOrderReceipts } from "@/components/inventory/effectiveReceipts";
import {
  assertNoFinancialPayload,
  buildOperationalReceivingView,
  canApproveInventoryFinancials,
  canViewInventoryPricing,
  planOperationalPartialReturn,
} from "@/lib/inventory-domain/receiving-operations";
import {
  expectedSupplierReturnCreditMinor,
  validSupplierReturn,
} from "@/lib/inventory-domain/supplier-return";
import { issuedOrderTotalMinor } from "@/lib/inventory-domain/supplier-advances";
import {
  classifyOpeningImportRow,
  normalizeOpeningImportFingerprint,
} from "@/lib/inventory-domain/historical-balance-import";
import { publicInventoryErrorCode, safeInventoryErrorMessage } from "@/lib/inventory-domain/presentation";
import { InventoryDomainError } from "@/lib/inventory-domain/quantities";
import type { IssuedPurchaseOrder, InspectedReceiptLine } from "@/lib/inventory-domain/procurement";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const LINE_ID = "22222222-2222-4222-8222-222222222222";
const RECEIPT_LINE_ID = "33333333-3333-4333-8333-333333333333";
const QUAR_LINE_ID = "44444444-4444-4444-8444-444444444444";

const SAMPLE_ORDER: IssuedPurchaseOrder = {
  id: ORDER_ID,
  version: 1,
  branchId: "clinic",
  supplierPartyId: 12,
  currency: "SAR",
  shippingMinor: 5000,
  discountMinor: 1000,
  status: "issued",
  lines: [
    {
      id: LINE_ID,
      itemId: 7,
      kind: "stock",
      quantity: "10",
      conversion: {
        itemId: 7,
        version: 1,
        enteredUnit: "box",
        baseUnit: "piece",
        baseUnitsPerEnteredUnit: "10",
        enteredPrecision: 0,
        basePrecision: 0,
      },
      price: {
        state: "known",
        currency: "SAR",
        unitPriceMinor: 98765,
        reason: "Secret supplier quote #Q-99",
      },
      trackLot: true,
      requiresExpiry: true,
      minimumShelfLifeDays: 30,
      sources: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          requestId: "66666666-6666-4666-8666-666666666666",
          requestLineId: "77777777-7777-4777-8777-777777777777",
          baseQuantity: "100",
        },
      ],
    },
  ],
};

describe("Inventory reference setup validation", () => {
  it("accepts valid item, unit, location, and policy inputs", () => {
    expect(() =>
      validateReferenceInput({
        action: "item.create",
        name: "Composite A2",
        category: "filling",
        baseUnit: "syringe",
        basePrecision: 0,
        minLevel: "5",
        note: "",
        reason: "Initial catalog setup",
      }),
    ).not.toThrow();

    expect(() =>
      validateReferenceInput({
        action: "location.create",
        id: "custody.dr_arwa",
        label: "عهدة د. أروى",
        kind: "custody",
        doctorPartyId: 4,
        reason: "Create doctor custody location",
      }),
    ).not.toThrow();

    expect(() =>
      validateReferenceInput({
        action: "policy.revise",
        expectedVersion: 0,
        limitMinor: 250000,
        reason: "Set initial approval ceiling",
      }),
    ).not.toThrow();
  });

  it("rejects store location with doctor binding, custody without doctor, and extra fields", () => {
    expect(() =>
      validateReferenceInput({
        action: "location.create",
        id: "main.store",
        label: "Main Store",
        kind: "store",
        doctorPartyId: 4,
        reason: "Invalid binding",
      }),
    ).toThrow(/Only custody/);

    expect(() =>
      validateReferenceInput({
        action: "location.create",
        id: "custody.missing",
        label: "Custody Missing",
        kind: "custody",
        doctorPartyId: null,
        reason: "Missing doctor",
      }),
    ).toThrow();

    expect(() =>
      validateReferenceInput({
        action: "policy.revise",
        expectedVersion: 0,
        limitMinor: 1000,
        reason: "Valid reason",
        extra: true,
      } as never),
    ).toThrow(/Unknown or missing/);
  });
});

describe("Operational receiving separation from pricing & approval", () => {
  it("exposes pricing/approval only to authorized roles", () => {
    expect(canViewInventoryPricing("admin")).toBe(true);
    expect(canViewInventoryPricing("accountant")).toBe(true);
    expect(canViewInventoryPricing("reception")).toBe(false);
    expect(canViewInventoryPricing("doctor")).toBe(false);
    expect(canViewInventoryPricing("assistant")).toBe(false);
    expect(canViewInventoryPricing("cashier")).toBe(false);

    expect(canApproveInventoryFinancials("admin")).toBe(true);
    expect(canApproveInventoryFinancials("accountant")).toBe(false);
    expect(canApproveInventoryFinancials("reception")).toBe(false);
    expect(canApproveInventoryFinancials("doctor")).toBe(false);
  });

  it("strips ALL pricing, cost, currency, shipping, discount, quote & approval fields from operational view", () => {
    const acceptedLine: InspectedReceiptLine = {
      id: RECEIPT_LINE_ID,
      receiptId: "88888888-8888-4888-8888-888888888888",
      orderId: ORDER_ID,
      orderVersion: 1,
      supplierPartyId: 12,
      branchId: "clinic",
      orderLineId: LINE_ID,
      itemId: 7,
      enteredQuantity: "4",
      baseQuantity: "40",
      conversion: SAMPLE_ORDER.lines[0].conversion,
      disposition: "accepted",
      lotCode: "LOT-SYN-1",
      expiryDate: "2028-12-31",
      locationId: "main.store",
      reason: "Good condition",
    };
    const quarLine: InspectedReceiptLine = {
      ...acceptedLine,
      id: QUAR_LINE_ID,
      enteredQuantity: "2",
      baseQuantity: "20",
      disposition: "quarantined",
      lotCode: "LOT-SYN-Q",
    };

    const view = buildOperationalReceivingView({
      scope: "clinic",
      role: "reception",
      canRecord: true,
      suppliers: [{ id: 12, name: "Synthetic Dental Co" }],
      locations: [{ id: "main.store", label: "المخزن الرئيسي", kind: "store" }],
      itemNames: { 7: "Composite A2" },
      orders: [{ id: ORDER_ID, document: SAMPLE_ORDER }],
      receipts: [
        { id: RECEIPT_LINE_ID, order_id: ORDER_ID, document: acceptedLine },
        { id: QUAR_LINE_ID, order_id: ORDER_ID, document: quarLine },
      ],
      quarantineDispositions: [
        {
          id: "99999999-9999-4999-8999-999999999999",
          receipt_line_id: QUAR_LINE_ID,
          order_id: ORDER_ID,
          order_line_id: LINE_ID,
          action: "release",
          base_qty: "10",
          reason: "Verified certificate",
        },
      ],
      priorReturnedByReceiptLine: { [RECEIPT_LINE_ID]: "5" },
      hasMoreOrders: false,
      orderOffset: 0,
    });

    expect(view.pricingVisible).toBe(false);
    expect(view.financialApprovalVisible).toBe(false);
    expect(view.orders[0].lines[0].acceptedBaseQuantity).toBe("50");
    expect(view.orders[0].lines[0].quarantinedBaseQuantity).toBe("10");
    expect(view.orders[0].lines[0].returnedBaseQuantity).toBe("5");
    expect(view.orders[0].lines[0].remainingSupplyBaseQuantity).toBe("50");

    const serialized = JSON.stringify(view);
    for (const forbidden of [
      "98765",
      "Secret supplier quote",
      "unitPriceMinor",
      "shippingMinor",
      "discountMinor",
      "SAR",
      "5000",
      "payable",
      "invoice",
      "creditMinor",
      "valueCeiling",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("blocks pricing/cost/credit/approval keys inside operational payloads", () => {
    expect(() =>
      assertNoFinancialPayload({ command: "receipt.post", document: { unitPriceMinor: 500 } }),
    ).toThrow(/pricing, cost, or financial approval/);
    expect(() =>
      assertNoFinancialPayload({ command: "return.request", returnRequest: { creditMinor: 100 } }),
    ).toThrow(/pricing, cost, or financial approval/);
    expect(() =>
      assertNoFinancialPayload({ command: "receipt.post", meta: { financialApproval: true } }),
    ).toThrow(/pricing, cost, or financial approval/);
    expect(() =>
      assertNoFinancialPayload({ command: "return.request", returnRequest: { receiptLineId: "r1", quantity: "2", reason: "Damaged seal" } }),
    ).not.toThrow();
  });

  it("computes effective receipts after quarantine release and validates partial returns", () => {
    const effective = effectiveOrderReceipts(
      {
        receipts: [
          {
            id: QUAR_LINE_ID,
            order_id: ORDER_ID,
            document: {
              orderLineId: LINE_ID,
              disposition: "quarantined",
              baseQuantity: "20",
              itemId: 7,
              lotCode: "LOT-Q",
              expiryDate: "2028-12-31",
              locationId: "main.store",
              conversion: { enteredUnit: "box", baseUnit: "piece" },
            },
          },
        ],
        quarantineDispositions: [
          {
            id: "d1",
            receipt_line_id: QUAR_LINE_ID,
            order_id: ORDER_ID,
            order_line_id: LINE_ID,
            action: "release",
            base_qty: "12",
            reason: "Passed re-check",
          },
        ],
      },
      ORDER_ID,
    );
    expect(effective[0].document.disposition).toBe("accepted");
    expect(effective[0].document.baseQuantity).toBe("12");

    const plan = planOperationalPartialReturn({
      receiptLineId: RECEIPT_LINE_ID,
      effectiveAcceptedBaseQty: "40",
      priorReturnedBaseQty: "10",
      requestedBaseQty: "8",
      reason: "Defective packaging",
    });
    expect(plan.remainingReturnableBaseQuantity).toBe("22");
    expect(plan.financialEffect).toBe("pending_finance_credit_note");
    expect(() =>
      planOperationalPartialReturn({
        receiptLineId: RECEIPT_LINE_ID,
        effectiveAcceptedBaseQty: "40",
        priorReturnedBaseQty: "35",
        requestedBaseQty: "6",
        reason: "Over return attempt",
      }),
    ).toThrow(/exceeds/);
  });
});

describe("Supplier returns, PO advances & opening balance import pure logic", () => {
  it("calculates exact cumulative partial return credits excluding freight", () => {
    expect(
      validSupplierReturn({
        invoiceLineId: "inv-l1",
        receiptLineId: RECEIPT_LINE_ID,
        quantity: "3",
        creditNote: "CN-2026-01",
        creditMinor: 300,
      }),
    ).toBe(true);
    // Net merchandise = 1000 - 100 = 900 across 3 units -> 300 each, cumulative sum stays exact.
    const c1 = expectedSupplierReturnCreditMinor({
      lineTotalMinor: 1000,
      lineDiscountMinor: 100,
      totalBaseQty: "3",
      priorReturnedBaseQty: "0",
      returnedBaseQty: "1",
    });
    const c2 = expectedSupplierReturnCreditMinor({
      lineTotalMinor: 1000,
      lineDiscountMinor: 100,
      totalBaseQty: "3",
      priorReturnedBaseQty: "1",
      returnedBaseQty: "2",
    });
    expect(c1).toBe(300);
    expect(c2).toBe(600);
    expect(c1 + c2).toBe(900);
  });

  it("computes issued PO total and refuses missing line prices", () => {
    expect(issuedOrderTotalMinor(SAMPLE_ORDER)).toBe(98765 * 10 + 5000 - 1000);
    const unpriced: IssuedPurchaseOrder = {
      ...SAMPLE_ORDER,
      lines: [{ ...SAMPLE_ORDER.lines[0], price: { state: "missing", currency: "SAR", reason: "TBD" } }],
    };
    expect(() => issuedOrderTotalMinor(unpriced)).toThrow(/known line pricing/);
  });

  it("classifies opening import rows without fabricating zero for unknown prices", () => {
    const unknown = classifyOpeningImportRow({ itemId: 7, quantity: "5", expiryDate: "2028-06-01" }, "2026-12-19", true);
    expect(unknown).toEqual({
      status: "imported",
      baseQty: "5",
      costStatus: "historical_unknown",
      lotCostStatus: "missing",
    });
    const expired = classifyOpeningImportRow({ itemId: 7, quantity: "5", expiryDate: "2025-01-01" }, "2026-12-19", true);
    expect(expired).toEqual({ status: "rejected", rejectionReason: "expired_stock" });
    const known = classifyOpeningImportRow({ itemId: 7, quantity: "2.5", unitCostMinor: 1500 }, "2026-12-19", true);
    expect(known).toEqual({
      status: "imported",
      baseQty: "2.5",
      costStatus: "historical_known",
      lotCostStatus: "known",
    });

    const f1 = normalizeOpeningImportFingerprint({
      id: ORDER_ID,
      importKey: "open-1",
      locationId: "main.store",
      sourceLabel: "Excel Sheet",
      reason: "Initial cutover",
      rows: [{ itemId: 7, quantity: "5" }],
    });
    const f2 = normalizeOpeningImportFingerprint({
      id: ORDER_ID,
      importKey: "open-1",
      locationId: "main.store",
      sourceLabel: " Excel Sheet ",
      reason: " Initial cutover ",
      rows: [{ itemId: 7, quantity: "5", unitCostMinor: null }],
    });
    expect(f1).toBe(f2);
  });

  it("exposes allowlisted Arabic messages for supplier finance and return error codes", () => {
    const codes = [
      "financial_field_forbidden",
      "return_exceeds_receipt",
      "advance_exceeds_order",
      "duplicate_import_key",
      "credit_exceeds_outstanding",
      "credit_mismatch",
      "invoice_payment_reversal_required",
      "invoice_already_posted",
      "invoice_not_posted",
      "invoice_not_matched",
      "invoice_identity_mismatch",
      "stale_version",
      "invoice_source_mismatch",
      "invoice_cancelled",
      "missing_valuation",
      "valuation_mismatch",
      "rate_precision_unsupported",
      "principal_realm_mismatch",
    ];
    for (const code of codes) {
      expect(publicInventoryErrorCode(code)).toBe(code);
      const message = safeInventoryErrorMessage(new InventoryDomainError(code, "internal raw leak"));
      expect(message).not.toContain("internal raw leak");
      expect(message.length).toBeGreaterThan(5);
    }
  });
});
