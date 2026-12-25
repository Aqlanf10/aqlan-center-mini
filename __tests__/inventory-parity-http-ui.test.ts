import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeInventoryErrorMessage } from "@/lib/inventory-domain/presentation";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  livePerm: vi.fn(),
  useSession: vi.fn(),
  flagEnabled: vi.fn(() => true),
  readSetup: vi.fn(),
  readReadiness: vi.fn(),
  execSetup: vi.fn(),
  readReceiving: vi.fn(),
  postReceipt: vi.fn(),
  resolveQuarantine: vi.fn(),
  submitReturnRequest: vi.fn(),
  readSupplierFinance: vi.fn(),
  reviseInvoice: vi.fn(),
  postInvoice: vi.fn(),
  cancelInvoice: vi.fn(),
  returnInvoice: vi.fn(),
  recordAdvance: vi.fn(),
  settleAdvance: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: mocks.livePerm,
  receptionPermissionDenied: (key: string) =>
    new Response(JSON.stringify({ code: "permission_denied", key }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    }),
}));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.livePerm,
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ code: "permission_denied", key }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    }),
}));
vi.mock("@/components/SessionProvider", () => ({
  useSession: mocks.useSession,
}));
vi.mock("@/lib/inventory-domain/rollout", () => ({
  inventoryIntegrationEnabled: () => mocks.flagEnabled(),
  INVENTORY_DISABLED_MESSAGE: "disabled",
}));
vi.mock("@/lib/inventory-domain/reference-setup-store", () => ({
  readInventoryReferenceSetup: mocks.readSetup,
  readInventoryFirstUseReadiness: mocks.readReadiness,
  executeInventoryReferenceSetup: mocks.execSetup,
}));
vi.mock("@/lib/inventory-domain/receiving-operations-store", () => ({
  readOperationalReceivingWorkbench: mocks.readReceiving,
  postOperationalReceipt: mocks.postReceipt,
  resolveOperationalQuarantine: mocks.resolveQuarantine,
  submitOperationalPartialReturnRequest: mocks.submitReturnRequest,
}));
vi.mock("@/lib/inventory-domain/supplier-finance", async (orig) => {
  const actual = await orig<typeof import("@/lib/inventory-domain/supplier-finance")>();
  return {
    ...actual,
    readSupplierFinanceView: mocks.readSupplierFinance,
    reviseSupplierInvoice: mocks.reviseInvoice,
    postSupplierInvoice: mocks.postInvoice,
    cancelSupplierInvoice: mocks.cancelInvoice,
    returnSupplierInvoiceLine: mocks.returnInvoice,
  };
});
vi.mock("@/lib/inventory-domain/supplier-advances", async (orig) => {
  const actual = await orig<typeof import("@/lib/inventory-domain/supplier-advances")>();
  return {
    ...actual,
    recordSupplierOrderAdvance: mocks.recordAdvance,
    settleSupplierOrderAdvance: mocks.settleAdvance,
  };
});

import { GET as getSetup, POST as postSetup } from "@/app/api/inventory/procurement/setup/route";
import { GET as getReceiving, POST as postReceiving } from "@/app/api/inventory/procurement/receiving/route";
import { GET as getSupplierFinance, POST as postSupplierFinance } from "@/app/api/inventory/suppliers/finance/route";
import { InventoryDomainError } from "@/lib/inventory-domain/quantities";
import { InventoryReferenceSetup } from "@/components/inventory/InventoryReferenceSetup";
import { OperationalReceivingPanel } from "@/components/inventory/OperationalReceivingPanel";
import { SupplierFinancePanel } from "@/components/inventory/SupplierFinancePanel";
import InventoryOverview from "@/components/inventory/InventoryOverview";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.livePerm.mockResolvedValue(true);
  mocks.flagEnabled.mockReturnValue(true);
});

describe("Missing-permission 403 refusals across parity API routes", () => {
  it("refuses unauthenticated requests with 401 on all 3 routes", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await getSetup(new Request("http://localhost/api/inventory/procurement/setup"))).status).toBe(401);
    expect((await getReceiving(new Request("http://localhost/api/inventory/procurement/receiving"))).status).toBe(401);
    expect((await getSupplierFinance(new Request("http://localhost/api/inventory/suppliers/finance?orderId=11111111-1111-4111-8111-111111111111"))).status).toBe(401);
  });

  it("refuses non-admin roles on /api/inventory/procurement/setup GET and POST with 403", async () => {
    for (const role of ["reception", "doctor", "accountant", "cashier", "assistant"]) {
      mocks.session.mockResolvedValue({ userId: 2, username: `u_${role}`, role });
      expect((await getSetup(new Request("http://localhost/api/inventory/procurement/setup"))).status).toBe(403);
      expect(
        (
          await postSetup(
            new Request("http://localhost/api/inventory/procurement/setup", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ operationKey: "ref-op-0001", input: { action: "policy.revise" } }),
            }),
          )
        ).status,
      ).toBe(403);
    }
    expect(mocks.execSetup).not.toHaveBeenCalled();
  });

  it("enforces live reception permissions & role gates on /api/inventory/procurement/receiving", async () => {
    // Unauthorized roles on GET
    for (const role of ["accountant", "cashier", "assistant"]) {
      mocks.session.mockResolvedValue({ userId: 3, username: `u_${role}`, role });
      expect((await getReceiving(new Request("http://localhost/api/inventory/procurement/receiving"))).status).toBe(403);
    }

    // Reception missing canViewInventory -> 403
    mocks.session.mockResolvedValue({ userId: 4, username: "rec1", role: "reception" });
    mocks.livePerm.mockResolvedValueOnce(false);
    expect((await getReceiving(new Request("http://localhost/api/inventory/procurement/receiving"))).status).toBe(403);

    // Reception missing canRecordInventoryMovements -> 403 on POST
    mocks.livePerm.mockResolvedValueOnce(false);
    expect(
      (
        await postReceiving(
          new Request("http://localhost/api/inventory/procurement/receiving", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ command: "return.request", operationKey: "op-ret-0001", returnRequest: {} }),
          }),
        )
      ).status,
    ).toBe(403);

    // Doctor cannot POST operational receiving -> 403
    mocks.session.mockResolvedValue({ userId: 5, username: "doc1", role: "doctor" });
    expect(
      (
        await postReceiving(
          new Request("http://localhost/api/inventory/procurement/receiving", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ command: "receipt.post", operationKey: "op-rec-0001", document: {} }),
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("refuses financial approval commands & pricing fields from reception on receiving endpoint", async () => {
    mocks.session.mockResolvedValue({ userId: 4, username: "rec1", role: "reception" });
    mocks.livePerm.mockResolvedValue(true);

    // Financial approval commands refused 403
    for (const command of ["invoice.match", "invoice.post", "request.approve", "order.issue", "supplier.advance.record"]) {
      const res = await postReceiving(
        new Request("http://localhost/api/inventory/procurement/receiving", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command, operationKey: "op-block-0001", document: {} }),
        }),
      );
      expect(res.status).toBe(403);
    }

    // Pricing / credit fields smuggled inside operational return request refused 403
    const smuggled = await postReceiving(
      new Request("http://localhost/api/inventory/procurement/receiving", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "return.request",
          operationKey: "op-smuggle-0001",
          returnRequest: {
            receiptLineId: "33333333-3333-4333-8333-333333333333",
            quantity: "2",
            reason: "Damaged seal",
            creditMinor: 99999,
          },
        }),
      }),
    );
    expect(smuggled.status).toBe(403);
    expect((await smuggled.json()).code).toBe("financial_field_forbidden");
    expect(mocks.submitReturnRequest).not.toHaveBeenCalled();
  });

  it("strictly gates /api/inventory/suppliers/finance GET (admin/accountant) and POST (admin-only)", async () => {
    for (const role of ["reception", "doctor", "cashier", "assistant"]) {
      mocks.session.mockResolvedValue({ userId: 8, username: `u_${role}`, role });
      expect(
        (
          await getSupplierFinance(
            new Request("http://localhost/api/inventory/suppliers/finance?orderId=11111111-1111-4111-8111-111111111111"),
          )
        ).status,
      ).toBe(403);
    }

    // Accountant may READ but may NOT mutate (403 on POST)
    mocks.session.mockResolvedValue({ userId: 9, username: "acc1", role: "accountant" });
    mocks.readSupplierFinance.mockResolvedValueOnce({
      orderId: "11111111-1111-4111-8111-111111111111",
      supplierPartyId: 12,
      supplierName: "Synthetic Supplier",
      currency: "SAR",
      role: "accountant",
      canMutate: false,
      schemaReady: true,
      invoices: [],
      advances: [],
    });
    expect(
      (
        await getSupplierFinance(
          new Request("http://localhost/api/inventory/suppliers/finance?orderId=11111111-1111-4111-8111-111111111111"),
        )
      ).status,
    ).toBe(200);
    for (const command of ["supplier.advance.record", "invoice.revise", "invoice.post", "invoice.cancel", "invoice.return"]) {
      expect(
        (
          await postSupplierFinance(
            new Request("http://localhost/api/inventory/suppliers/finance", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                command,
                operationKey: "adv-op-0001",
                advance: {},
                document: {},
                returnLine: {},
              }),
            }),
          )
        ).status,
      ).toBe(403);
    }
    expect(mocks.recordAdvance).not.toHaveBeenCalled();
    expect(mocks.reviseInvoice).not.toHaveBeenCalled();
    expect(mocks.postInvoice).not.toHaveBeenCalled();
    expect(mocks.cancelInvoice).not.toHaveBeenCalled();
    expect(mocks.returnInvoice).not.toHaveBeenCalled();
  });

  it("withdraws supplier-only accountant read independently from clinic totals and returns on regrant", async () => {
    const uri = "http://localhost/api/inventory/suppliers/finance?orderId=11111111-1111-4111-8111-111111111111";
    const session = { userId: 9, username: "acc1", role: "accountant" };
    mocks.session.mockResolvedValue({ ...session, financeAccess: { viewSuppliers: false } });
    expect((await getSupplierFinance(new Request(uri))).status).toBe(403);
    expect(mocks.readSupplierFinance).not.toHaveBeenCalled();
    mocks.session.mockResolvedValue({ ...session, financeAccess: { viewSuppliers: true } });
    mocks.livePerm.mockResolvedValueOnce(false);
    expect((await getSupplierFinance(new Request(uri))).status).toBe(403);
    expect(mocks.readSupplierFinance).not.toHaveBeenCalled();
    mocks.readSupplierFinance.mockResolvedValueOnce({ orderId: "11111111-1111-4111-8111-111111111111", invoices: [], advances: [] });
    expect((await getSupplierFinance(new Request(uri))).status).toBe(200);
    expect(mocks.readSupplierFinance).toHaveBeenCalledOnce();
  });

  it("returns 503 when INVENTORY_INTEGRATION_ENABLED is disabled", async () => {
    mocks.flagEnabled.mockReturnValue(false);
    mocks.session.mockResolvedValue({ userId: 1, username: "admin1", role: "admin" });
    const getRes = await getSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance?orderId=11111111-1111-4111-8111-111111111111"),
    );
    expect(getRes.status).toBe(503);
    expect((await getRes.json()).code).toBe("inventory_integration_disabled");

    const postRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: "invoice.post", operationKey: "op-disabled-1" }),
      }),
    );
    expect(postRes.status).toBe(503);
    expect((await postRes.json()).code).toBe("inventory_integration_disabled");
    expect(mocks.postInvoice).not.toHaveBeenCalled();
  });

  it("dispatches invoice.revise, invoice.post, invoice.cancel, and invoice.return for admin", async () => {
    const invoiceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const digest = "b".repeat(64);
    const actor = { userId: 1, username: "admin1", role: "admin" };
    mocks.session.mockResolvedValue(actor);

    mocks.reviseInvoice.mockResolvedValueOnce({ invoiceId, version: 2, digest, status: "matched", replayed: false });
    const reviseRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.revise",
          operationKey: "inv-rev-0001",
          invoice: {
            invoiceId,
            expectedVersion: 1,
            expectedDigest: digest,
            reason: "Fix invoice line",
            document: { id: invoiceId, version: 2 },
          },
        }),
      }),
    );
    expect(reviseRes.status).toBe(200);
    expect(mocks.reviseInvoice).toHaveBeenCalledWith(actor, "inv-rev-0001", {
      invoiceId,
      expectedVersion: 1,
      expectedDigest: digest,
      reason: "Fix invoice line",
      document: { id: invoiceId, version: 2 },
    });

    mocks.postInvoice.mockResolvedValueOnce({ invoiceId, payableId: 55, status: "posted", replayed: false });
    const postRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.post",
          operationKey: "inv-post-0001",
          invoice: {
            invoiceId,
            expectedVersion: 2,
            expectedDigest: digest,
            reason: "Approve matched invoice",
          },
        }),
      }),
    );
    expect(postRes.status).toBe(200);
    expect(mocks.postInvoice).toHaveBeenCalledWith(actor, "inv-post-0001", {
      invoiceId,
      expectedVersion: 2,
      expectedDigest: digest,
      reason: "Approve matched invoice",
    });

    mocks.cancelInvoice.mockResolvedValueOnce({ invoiceId, payableId: 55, adjustmentId: 9, status: "cancelled", replayed: false });
    const cancelRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.cancel",
          operationKey: "inv-cancel-0001",
          invoice: {
            invoiceId,
            expectedVersion: 2,
            expectedDigest: digest,
            reason: "Supplier rescinded invoice",
          },
        }),
      }),
    );
    expect(cancelRes.status).toBe(200);
    expect(mocks.cancelInvoice).toHaveBeenCalledWith(actor, "inv-cancel-0001", {
      invoiceId,
      expectedVersion: 2,
      expectedDigest: digest,
      reason: "Supplier rescinded invoice",
    });

    const returnLine = {
      invoiceLineId: "line-1",
      receiptLineId: "33333333-3333-4333-8333-333333333333",
      quantity: "2",
      creditNote: "CN-01",
      creditMinor: 2000,
    };
    mocks.returnInvoice.mockResolvedValueOnce({ invoiceId, payableId: 55, status: "returned", replayed: false });
    const retRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.return",
          operationKey: "inv-ret-0001",
          invoice: {
            invoiceId,
            expectedVersion: 2,
            expectedDigest: digest,
            reason: "Damaged goods returned",
            returnLine,
          },
        }),
      }),
    );
    expect(retRes.status).toBe(201);
    expect(mocks.returnInvoice).toHaveBeenCalledWith(actor, "inv-ret-0001", {
      invoiceId,
      expectedVersion: 2,
      expectedDigest: digest,
      reason: "Damaged goods returned",
      returnLine,
    });
  });

  it("maps supplier finance conflict codes to 409 and schema_not_ready to 503", async () => {
    mocks.session.mockResolvedValue({ userId: 1, username: "admin1", role: "admin" });
    const conflictCodes = [
      "stale_version",
      "invoice_already_posted",
      "invoice_payment_reversal_required",
      "invoice_source_mismatch",
      "invoice_identity_mismatch",
      "credit_exceeds_outstanding",
      "credit_mismatch",
      "return_exceeds_receipt",
    ];
    for (const code of conflictCodes) {
      mocks.postInvoice.mockRejectedValueOnce(new InventoryDomainError(code, "raw conflict detail"));
      const res = await postSupplierFinance(
        new Request("http://localhost/api/inventory/suppliers/finance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            command: "invoice.post",
            operationKey: `op-${code}`,
            invoice: {
              invoiceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              expectedVersion: 1,
              expectedDigest: "c".repeat(64),
              reason: "Testing conflict map",
            },
          }),
        }),
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe(code);
      expect(body.message).not.toContain("raw conflict detail");
    }

    mocks.postInvoice.mockRejectedValueOnce(new InventoryDomainError("schema_not_ready", "missing table"));
    const readyRes = await postSupplierFinance(
      new Request("http://localhost/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.post",
          operationKey: "op-schema-miss",
          invoice: {
            invoiceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            expectedVersion: 1,
            expectedDigest: "c".repeat(64),
            reason: "Testing schema guard",
          },
        }),
      }),
    );
    expect(readyRes.status).toBe(503);
    expect((await readyRes.json()).code).toBe("schema_not_ready");
  });
});

describe("Employee UI rendering & strict pricing/approval isolation", () => {
  it("hides InventoryReferenceSetup from non-admin staff", () => {
    mocks.useSession.mockReturnValue({ username: "rec1", role: "reception" });
    const html = renderToStaticMarkup(React.createElement(InventoryReferenceSetup));
    expect(html).toContain("reference-setup-forbidden");
    expect(html).not.toContain("inventory-reference-setup");

    mocks.useSession.mockReturnValue({ username: "admin1", role: "admin" });
    const adminHtml = renderToStaticMarkup(React.createElement(InventoryReferenceSetup));
    expect(adminHtml).toContain("inventory-reference-setup");
  });

  it("renders OperationalReceivingPanel without any prices, currencies, or financial approval controls", () => {
    const sampleView = {
      scope: "clinic",
      role: "reception",
      canRecord: true,
      pricingVisible: false as const,
      financialApprovalVisible: false as const,
      orders: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          version: 1,
          supplierPartyId: 12,
          supplierName: "Synthetic Supplier Co",
          lines: [
            {
              id: "22222222-2222-4222-8222-222222222222",
              itemId: 7,
              itemName: "Composite A2",
              enteredUnit: "box",
              baseUnit: "piece",
              baseUnitsPerEnteredUnit: "10",
              enteredPrecision: 0,
              basePrecision: 0,
              conversionVersion: 1,
              orderedQuantity: "10",
              orderedBaseQuantity: "100",
              acceptedBaseQuantity: "40",
              quarantinedBaseQuantity: "10",
              disposedBaseQuantity: "0",
              returnedBaseQuantity: "5",
              remainingSupplyBaseQuantity: "60",
              remainingCapacityBaseQuantity: "50",
              trackLot: true,
              requiresExpiry: true,
              minimumShelfLifeDays: 30,
            },
          ],
        },
      ],
      locations: [{ id: "main.store", label: "المخزن الرئيسي", kind: "store" }],
      receipts: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          orderId: "11111111-1111-4111-8111-111111111111",
          orderLineId: "22222222-2222-4222-8222-222222222222",
          itemId: 7,
          itemName: "Composite A2",
          disposition: "accepted" as const,
          baseQuantity: "40",
          enteredUnit: "box",
          baseUnit: "piece",
          lotCode: "LOT-SYN-1",
          expiryDate: "2028-12-31",
          locationId: "main.store",
          returnedBaseQuantity: "5",
          returnableBaseQuantity: "35",
        },
      ],
      quarantineDispositions: [],
      hasMoreOrders: false,
      orderOffset: 0,
    };

    // Reception (can record operational return requests, NO pricing/financial approval)
    mocks.useSession.mockReturnValue({ username: "rec1", role: "reception" });
    const recHtml = renderToStaticMarkup(
      React.createElement(OperationalReceivingPanel, { initialData: sampleView }),
    );
    expect(recHtml).toContain("operational-receiving-panel");
    expect(recHtml).toContain("operational-return-form");
    expect(recHtml).toContain("Composite A2");
    expect(recHtml).toContain("LOT-SYN-1");
    expect(recHtml).not.toContain("/inventory/suppliers");
    expect(recHtml).not.toContain("SAR");
    expect(recHtml).not.toContain("USD");
    expect(recHtml).not.toContain("YER");
    expect(recHtml).not.toContain("unitPrice");
    expect(recHtml).not.toContain("supplier-advance-form");

    // Doctor (read-only operational view)
    mocks.useSession.mockReturnValue({ username: "doc1", role: "doctor" });
    const docHtml = renderToStaticMarkup(
      React.createElement(OperationalReceivingPanel, {
        initialData: { ...sampleView, role: "doctor", canRecord: false },
      }),
    );
    expect(docHtml).toContain("operational-readonly-notice");
    expect(docHtml).not.toContain("operational-return-form");

    // Cashier (forbidden)
    mocks.useSession.mockReturnValue({ username: "cash1", role: "cashier" });
    const cashHtml = renderToStaticMarkup(React.createElement(OperationalReceivingPanel));
    expect(cashHtml).toContain("operational-receiving-forbidden");
  });

  it("isolates SupplierFinancePanel: hidden from operational roles, read-only for accountant, full for admin", () => {
    const financeView = {
      orderId: "11111111-1111-4111-8111-111111111111",
      supplierPartyId: 12,
      supplierName: "Synthetic Supplier Co",
      currency: "SAR" as const,
      role: "accountant",
      canMutate: false,
      schemaReady: true,
      invoices: [
        {
          invoiceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          version: 1,
          digest: "a".repeat(64),
          status: "posted" as const,
          currency: "SAR" as const,
          invoiceNumber: "INV-SYN-100",
          invoiceDate: "2026-12-01",
          nativeTotalMinor: 45000,
          frozenValuation: null,
          payableId: 77,
          effectiveMinor: 45000,
          settledMinor: 10000,
          matchStatus: "matched" as const,
          issues: [],
          canPost: false,
          canCancel: false,
          canReturn: false,
          canRevise: false,
          blockedReason: null,
        },
      ],
      advances: [],
    };

    // Reception blocked entirely
    mocks.useSession.mockReturnValue({ username: "rec1", role: "reception" });
    const recHtml = renderToStaticMarkup(
      React.createElement(SupplierFinancePanel, { initialView: financeView }),
    );
    expect(recHtml).toContain("supplier-finance-forbidden");
    expect(recHtml).not.toContain("INV-SYN-100");
    expect(recHtml).not.toContain("450");

    // Accountant: sees invoices read-only, NO mutation forms or buttons
    mocks.useSession.mockReturnValue({ username: "acc1", role: "accountant" });
    const accHtml = renderToStaticMarkup(
      React.createElement(SupplierFinancePanel, { initialView: financeView }),
    );
    expect(accHtml).toContain("supplier-finance-panel");
    expect(accHtml).toContain("INV-SYN-100");
    expect(accHtml).toContain("supplier-finance-readonly");
    expect(accHtml).not.toContain("supplier-advance-form");
    expect(accHtml).not.toContain("supplier-advance-settle-form");
    expect(accHtml).not.toContain("supplier-return-form");
    expect(accHtml).not.toContain("supplier-invoice-actions");

    // Admin: sees invoices AND all admin-only finance forms & actions
    mocks.useSession.mockReturnValue({ username: "admin1", role: "admin" });
    const adminHtml = renderToStaticMarkup(
      React.createElement(SupplierFinancePanel, {
        initialView: {
          ...financeView,
          role: "admin",
          canMutate: true,
          invoices: [
            { ...financeView.invoices[0], canCancel: true, canReturn: true },
          ],
        },
      }),
    );
    expect(adminHtml).toContain("INV-SYN-100");
    expect(adminHtml).toContain("supplier-advance-form");
    expect(adminHtml).toContain("supplier-advance-settle-form");
    expect(adminHtml).toContain("supplier-return-form");
    expect(adminHtml).toContain("supplier-invoice-cancel-btn");
  });

  it("hides procurement and supplier finance links in InventoryOverview when disabled and shows them when enabled", () => {
    mocks.useSession.mockReturnValue({ username: "admin1", role: "admin" });
    const dormantHtml = renderToStaticMarkup(
      React.createElement(InventoryOverview, { integrationEnabled: false }),
    );
    expect(dormantHtml).not.toContain("/inventory/procurement");
    expect(dormantHtml).not.toContain("/inventory/suppliers");

    const enabledAdminHtml = renderToStaticMarkup(
      React.createElement(InventoryOverview, { integrationEnabled: true }),
    );
    expect(enabledAdminHtml).toContain("/inventory/procurement/setup");
    expect(enabledAdminHtml).toContain("/inventory/procurement/receiving");
    expect(enabledAdminHtml).toContain("/inventory/suppliers");

    mocks.useSession.mockReturnValue({ username: "acc1", role: "accountant" });
    const enabledAccountantHtml = renderToStaticMarkup(
      React.createElement(InventoryOverview, { integrationEnabled: true }),
    );
    expect(enabledAccountantHtml).toContain("/inventory/suppliers");
    expect(enabledAccountantHtml).not.toContain("/inventory/procurement/setup");
    expect(enabledAccountantHtml).not.toContain("/inventory/procurement/receiving");
    mocks.useSession.mockReturnValue({ username: "acc1", role: "accountant", permissions: { financeAccess: { viewSuppliers: false } } });
    expect(renderToStaticMarkup(React.createElement(InventoryOverview, { integrationEnabled: true }))).not.toContain("/inventory/suppliers");
    expect(renderToStaticMarkup(React.createElement(SupplierFinancePanel))).toContain("supplier-finance-forbidden");

    mocks.useSession.mockReturnValue({ username: "rec1", role: "reception" });
    expect(renderToStaticMarkup(React.createElement(InventoryOverview, { integrationEnabled: true }))).not.toContain("/inventory/procurement/receiving");

    mocks.useSession.mockReturnValue({ username: "rec1", role: "reception", effectivePermissions: { canViewInventory: true, canRecordInventoryMovements: true } });
    const enabledReceptionHtml = renderToStaticMarkup(
      React.createElement(InventoryOverview, { integrationEnabled: true }),
    );
    expect(enabledReceptionHtml).toContain("/inventory/procurement/receiving");
    expect(enabledReceptionHtml).not.toContain("/inventory/procurement/setup");
    expect(enabledReceptionHtml).not.toContain("/inventory/suppliers");
  });

  it("maps duplicate_credit_note and insufficient_stock to HTTP 409 with allowlisted Arabic messages", async () => {
    mocks.session.mockResolvedValue({ userId: 1, username: "admin1", role: "admin" });
    for (const [code, expectedArabic] of [
      ["duplicate_credit_note", "رقم إشعار الدائن مسجّل مسبقًا لهذا المورد."],
      ["insufficient_stock", "رصيد الدفعة المصدر لا يكفي للكمية المطلوبة للإرجاع."],
    ] as const) {
      const domainError = new InventoryDomainError(
        code,
        "SELECT * FROM supplier_invoice_returns WHERE secret='leak'",
      );
      expect(safeInventoryErrorMessage(domainError, "fallback")).toBe(expectedArabic);
      mocks.returnInvoice.mockRejectedValueOnce(domainError);
      const res = await postSupplierFinance(
        new Request("http://localhost/api/inventory/suppliers/finance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            command: "invoice.return",
            operationKey: "ret-op-conflict-01",
            invoice: {
              invoiceId: "22222222-2222-4222-8222-222222222222",
              expectedVersion: 1,
              expectedDigest: "a".repeat(64),
              reason: "Conflict mapping check",
            },
          }),
        }),
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body).toEqual({ code, message: expectedArabic });
    }
  });
});
