vi.mock("server-only", () => ({}));
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../../lib/auth";
import { CLINIC_ZONE_FALLBACK } from "../../lib/clinicZone";
import { clinicDateString } from "../../lib/schedule";
import { InventoryDomainError } from "../../lib/inventory-domain/quantities";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { adminClient, assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";

const auth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock("../../lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/session")>()),
  requireSession: async () => auth.session,
}));

assertRealPostgresUrl();
stubPostgresEnv();
const isolatedDbName = `aqlan_inv_flag_parity_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const isolatedUrl = await createIsolatedDatabase(isolatedDbName);
vi.stubEnv("DATABASE_URL", isolatedUrl);
vi.stubEnv("TEST_DATABASE_URL", isolatedUrl);

const db = await import("../../lib/db");
const procurement = await import("../../lib/inventory-domain/procurement-store");
const custody = await import("../../lib/inventory-domain/custody-store");
const receivingStore = await import("../../lib/inventory-domain/receiving-operations-store");
const supplierFinance = await import("../../lib/inventory-domain/supplier-finance");
const supplierAdvances = await import("../../lib/inventory-domain/supplier-advances");
const openingImport = await import("../../lib/inventory-domain/historical-balance-import");
const { valuationSnapshot } = await import("../../lib/inventory-domain/procurement");

const { GET: legacyInventoryGet, POST: legacyInventoryPost } = await import("../../app/api/inventory/route");
const { POST: legacyMovementPost } = await import("../../app/api/inventory/[id]/movements/route");
const { GET: setupGet, POST: setupPost } = await import("../../app/api/inventory/procurement/setup/route");
const { GET: procurementGet, POST: procurementPost } = await import("../../app/api/inventory/procurement/route");
const { GET: receivingGet, POST: receivingPost } = await import("../../app/api/inventory/procurement/receiving/route");
const { GET: financeGet, POST: financePost } = await import("../../app/api/inventory/suppliers/finance/route");

const key = () => randomUUID();
const today = () => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

const jsonPost = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function withInventoryFlag<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const hadKey = Object.prototype.hasOwnProperty.call(process.env, "INVENTORY_INTEGRATION_ENABLED");
  const previous = process.env.INVENTORY_INTEGRATION_ENABLED;
  if (value === undefined) {
    delete process.env.INVENTORY_INTEGRATION_ENABLED;
  } else {
    process.env.INVENTORY_INTEGRATION_ENABLED = value;
  }
  try {
    return await fn();
  } finally {
    if (hadKey && previous !== undefined) {
      process.env.INVENTORY_INTEGRATION_ENABLED = previous;
    } else {
      delete process.env.INVENTORY_INTEGRATION_ENABLED;
    }
  }
}

async function stockBalance(itemId: number): Promise<string> {
  const { rows } = await db.getPool().query<{ balance: string }>(
    "SELECT COALESCE(SUM(CASE WHEN kind = 'out' THEN -qty ELSE qty END), 0)::text AS balance FROM inventory_movements WHERE item_id = $1",
    [itemId],
  );
  return rows[0].balance;
}

async function payableNetBalance(payableId: number): Promise<string> {
  const { rows } = await db.getPool().query<{ net: string }>(
    `SELECT (p.amount_minor + COALESCE((SELECT SUM(a.delta_minor) FROM payable_adjustments a WHERE a.payable_id = p.id), 0))::text AS net
       FROM payables p
      WHERE p.id = $1`,
    [payableId],
  );
  return rows[0].net;
}

async function payableSettled(payableId: number): Promise<string> {
  const { rows } = await db.getPool().query<{ settled: string }>(
    `SELECT (
       COALESCE((SELECT SUM(e.amount_minor) FROM expenses e WHERE e.payable_id = p.id), 0)
       + COALESCE((SELECT SUM(ep.settled_minor) FROM expense_payable_allocations ep WHERE ep.payable_id = p.id), 0)
     )::text AS settled
       FROM payables p
      WHERE p.id = $1`,
    [payableId],
  );
  return rows[0].settled;
}

async function fullDatabaseMutationSnapshot(legacyItemId: number) {
  const pool = db.getPool();
  const countOf = async (table: string) =>
    (await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM ${table}`)).rows[0].count;
  const legacyMovements = (
    await pool.query<{ id: number; kind: string; qty: string; unit_cost_minor: string | null; reason: string | null }>(
      "SELECT id, kind, qty::text, unit_cost_minor::text, reason FROM inventory_movements WHERE item_id = $1 ORDER BY id",
      [legacyItemId],
    )
  ).rows;
  return {
    legacyBalance: await stockBalance(legacyItemId),
    legacyMovements,
    counts: {
      inventory_items: await countOf("inventory_items"),
      inventory_movements: await countOf("inventory_movements"),
      inventory_operations: await countOf("inventory_operations"),
      inventory_locations: await countOf("inventory_locations"),
      inventory_approval_policies: await countOf("inventory_approval_policies"),
      purchase_requests: await countOf("purchase_requests"),
      purchase_orders: await countOf("purchase_orders"),
      goods_receipts: await countOf("goods_receipts"),
      stock_lots: await countOf("stock_lots"),
      inventory_transfers: await countOf("inventory_transfers"),
      custody_usage_events: await countOf("custody_usage_events"),
      supplier_invoices: await countOf("supplier_invoices"),
      supplier_invoice_postings: await countOf("supplier_invoice_postings"),
      supplier_invoice_payable_links: await countOf("supplier_invoice_payable_links"),
      supplier_invoice_returns: await countOf("supplier_invoice_returns"),
      supplier_po_advances: await countOf("supplier_po_advances"),
      supplier_po_advance_settlements: await countOf("supplier_po_advance_settlements"),
      inventory_opening_import_batches: await countOf("inventory_opening_import_batches"),
      payables: await countOf("payables"),
      payable_adjustments: await countOf("payable_adjustments"),
      expenses: await countOf("expenses"),
      expense_payable_allocations: await countOf("expense_payable_allocations"),
      audit_log: await countOf("audit_log"),
    },
  };
}

let adminSession: SessionPayload;
let doctorSession: SessionPayload;
let receptionSession: SessionPayload;
let accountantSession: SessionPayload;
let doctorPartyId: number;
let supplierPartyId: number;
let legacyItemId: number;

beforeAll(async () => {
  delete process.env.INVENTORY_INTEGRATION_ENABLED;
  await db.ensureSchema();
  const pool = db.getPool();

  doctorPartyId = (
    await pool.query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-FLAG Doctor', 'doctor', TRUE) RETURNING id",
    )
  ).rows[0].id;
  supplierPartyId = (
    await pool.query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-FLAG Supplier', 'supplier', TRUE) RETURNING id",
    )
  ).rows[0].id;

  adminSession = await purchaseTestSession(`syn-flag-admin-${key()}`, "admin");
  doctorSession = await purchaseTestSession(`syn-flag-doctor-${key()}`, "doctor");
  receptionSession = await purchaseTestSession(`syn-flag-reception-${key()}`, "reception");
  accountantSession = await purchaseTestSession(`syn-flag-accountant-${key()}`, "accountant");
  await pool.query("UPDATE users SET party_id = $2 WHERE id = $1", [doctorSession.userId, doctorPartyId]);

  await pool.query(
    "INSERT INTO cashier_shifts (opened_by, opening_yer, status) VALUES ($1, 200000, 'open')",
    [adminSession.username],
  );

  // Seed legacy inventory item and movements while flag is OFF.
  auth.session = adminSession;
  const createdItemRes = await legacyInventoryPost(
    jsonPost("http://test.invalid/api/inventory", {
      name: "SYN-FLAG Legacy Gloves",
      category: "consumables",
      unit: "piece",
      minLevel: 5,
      note: "Pre-flag legacy item",
    }),
  );
  expect(createdItemRes.status).toBe(201);
  legacyItemId = Number((await createdItemRes.json()).id);

  const legacyIn = await legacyMovementPost(
    jsonPost(`http://test.invalid/api/inventory/${legacyItemId}/movements`, {
      kind: "in",
      qty: 15,
      reason: "Legacy initial stock",
    }),
    { params: Promise.resolve({ id: String(legacyItemId) }) },
  );
  expect(legacyIn.status).toBe(201);

  const legacyOut = await legacyMovementPost(
    jsonPost(`http://test.invalid/api/inventory/${legacyItemId}/movements`, {
      kind: "out",
      qty: 3,
      reason: "Legacy clinic usage",
    }),
    { params: Promise.resolve({ id: String(legacyItemId) }) },
  );
  expect(legacyOut.status).toBe(201);
  expect(await stockBalance(legacyItemId)).toBe("12.000");
});

beforeEach(() => {
  delete process.env.INVENTORY_INTEGRATION_ENABLED;
  auth.session = adminSession;
});

afterAll(async () => {
  delete process.env.INVENTORY_INTEGRATION_ENABLED;
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
  const admin = adminClient("postgres");
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${isolatedDbName}" WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe.sequential("INVENTORY_INTEGRATION_ENABLED OFF vs ON parity on real PostgreSQL 18", () => {
  it("fails closed with HTTP 503 (inventory_integration_disabled) and ZERO DB mutations when flag is unset, false, or non-true, while legacy inventory remains fully operational", async () => {
    const before = await fullDatabaseMutationSnapshot(legacyItemId);
    expect(before.legacyBalance).toBe("12.000");
    expect(before.legacyMovements).toHaveLength(2);

    const syntheticOrderId = key();
    const syntheticInvoiceId = key();
    const syntheticTransferId = key();
    const syntheticLotId = key();

    for (const flagValue of [undefined, "false", "0", "1", "TRUE", "yes"]) {
      await withInventoryFlag(flagValue, async () => {
        // 1. /api/inventory/procurement/setup (admin)
        auth.session = adminSession;
        for (const req of [
          setupGet(new Request("http://test.invalid/api/inventory/procurement/setup")),
          setupGet(new Request("http://test.invalid/api/inventory/procurement/setup?view=first-use-readiness")),
          setupPost(
            jsonPost("http://test.invalid/api/inventory/procurement/setup", {
              operationKey: key(),
              input: { action: "policy.revise", expectedVersion: 0, limitMinor: 500000, reason: "Flag off check" },
            }),
          ),
        ]) {
          const res = await req;
          expect(res.status).toBe(503);
          expect(await res.json()).toMatchObject({ code: "inventory_integration_disabled" });
        }

        // 2. /api/inventory/procurement (GET views + POST procurement & custody commands)
        for (const url of [
          "http://test.invalid/api/inventory/procurement",
          "http://test.invalid/api/inventory/procurement?view=workbench",
          "http://test.invalid/api/inventory/procurement?view=custody",
          "http://test.invalid/api/inventory/procurement?view=catalog",
        ]) {
          const res = await procurementGet(new Request(url));
          expect(res.status).toBe(503);
          expect(await res.json()).toMatchObject({ code: "inventory_integration_disabled" });
        }

        for (const body of [
          { command: "request.submit", operationKey: key(), document: { id: key(), version: 1, lines: [] } },
          { command: "request.approve", operationKey: key(), approval: { requestId: key(), version: 1, decisions: [] } },
          { command: "order.issue", operationKey: key(), document: { id: syntheticOrderId, version: 1, lines: [] } },
          { command: "receipt.post", operationKey: key(), document: { id: key(), version: 1, lines: [] } },
          {
            command: "custody.dispatch",
            operationKey: key(),
            transfer: { id: syntheticTransferId, fromLocationId: "s", toLocationId: "c", transitLocationId: "t", reason: "Flag off", lines: [] },
          },
          {
            command: "custody.acknowledge",
            operationKey: key(),
            acknowledgement: { id: key(), transferId: syntheticTransferId, reason: "Flag off", lines: [] },
          },
          {
            command: "custody.consume",
            operationKey: key(),
            usage: { id: key(), locationId: "c", lotId: syntheticLotId, quantity: "1", reason: "Flag off" },
          },
          { command: "invoice.match", operationKey: key(), document: { id: syntheticInvoiceId, version: 1, lines: [] } },
        ]) {
          const res = await procurementPost(jsonPost("http://test.invalid/api/inventory/procurement", body));
          expect(res.status).toBe(503);
          expect(await res.json()).toMatchObject({ code: "inventory_integration_disabled" });
        }

        // 3. /api/inventory/procurement/receiving (reception & admin)
        for (const session of [receptionSession, adminSession]) {
          auth.session = session;
          const getRes = await receivingGet(new Request("http://test.invalid/api/inventory/procurement/receiving"));
          expect(getRes.status).toBe(503);
          expect(await getRes.json()).toMatchObject({ code: "inventory_integration_disabled" });

          for (const body of [
            { command: "receipt.post", operationKey: key(), document: { id: key(), version: 1, lines: [] } },
            { command: "quarantine.resolve", operationKey: key(), resolution: { id: key(), orderId: syntheticOrderId, receiptLineId: key(), action: "release", quantity: "1", reason: "Flag off" } },
            { command: "return.request", operationKey: key(), returnRequest: { receiptLineId: key(), quantity: "1", reason: "Flag off" } },
          ]) {
            const postRes = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", body));
            expect(postRes.status).toBe(503);
            expect(await postRes.json()).toMatchObject({ code: "inventory_integration_disabled" });
          }
        }

        // 4. /api/inventory/suppliers/finance (accountant GET + admin GET/POST)
        auth.session = accountantSession;
        const accGet = await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${syntheticOrderId}`));
        expect(accGet.status).toBe(503);
        expect(await accGet.json()).toMatchObject({ code: "inventory_integration_disabled" });

        auth.session = adminSession;
        const adminFinGet = await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${syntheticOrderId}`));
        expect(adminFinGet.status).toBe(503);
        expect(await adminFinGet.json()).toMatchObject({ code: "inventory_integration_disabled" });

        for (const body of [
          { command: "invoice.revise", operationKey: key(), invoice: { invoiceId: syntheticInvoiceId, expectedVersion: 1, expectedDigest: "0".repeat(64), reason: "Flag off", document: {} } },
          { command: "invoice.post", operationKey: key(), invoice: { invoiceId: syntheticInvoiceId, expectedVersion: 1, expectedDigest: "0".repeat(64), reason: "Flag off" } },
          { command: "invoice.cancel", operationKey: key(), invoice: { invoiceId: syntheticInvoiceId, expectedVersion: 1, expectedDigest: "0".repeat(64), reason: "Flag off" } },
          { command: "invoice.return", operationKey: key(), invoice: { invoiceId: syntheticInvoiceId, expectedVersion: 1, expectedDigest: "0".repeat(64), reason: "Flag off", returnLine: { invoiceLineId: key(), receiptLineId: key(), quantity: "1", creditNote: "CN-OFF", creditMinor: 100 } } },
          { command: "supplier.advance.record", operationKey: key(), advance: { id: key(), orderId: syntheticOrderId, amountMinor: 1000, currency: "YER", reason: "Flag off" } },
          { command: "supplier.advance.settle", operationKey: key(), settlement: { id: key(), advanceId: key(), invoiceId: syntheticInvoiceId, amountMinor: 1000, reason: "Flag off" } },
          { command: "opening.import", operationKey: key(), importBatch: { id: key(), importKey: `off-${key()}`, locationId: "s", sourceLabel: "Flag off", reason: "Flag off", rows: [{ itemId: legacyItemId, quantity: "1" }] } },
        ]) {
          const postRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", body));
          expect(postRes.status).toBe(503);
          expect(await postRes.json()).toMatchObject({ code: "inventory_integration_disabled" });
        }
      });
    }

    // Direct domain store functions also fail closed with InventoryDomainError("inventory_integration_disabled").
    const adminActor = { userId: adminSession.userId, username: adminSession.username, role: adminSession.role };
    await withInventoryFlag("false", async () => {
      await expect(
        procurement.readProcurementRequests(adminActor),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
      await expect(
        custody.readDoctorCustody(adminActor),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
      await expect(
        receivingStore.readOperationalReceivingWorkbench(adminActor, true),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
      await expect(
        supplierFinance.readSupplierFinanceView(adminActor, syntheticOrderId),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
      await expect(
        supplierAdvances.recordSupplierOrderAdvance(adminActor, key(), {
          id: key(),
          orderId: syntheticOrderId,
          amountMinor: 1000,
          currency: "YER",
          reason: "Direct store flag off check",
        }),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
      await expect(
        openingImport.importHistoricalInventoryBalances(adminActor, key(), {
          id: key(),
          importKey: `off-store-${key()}`,
          locationId: "store-off",
          sourceLabel: "Off Sheet",
          reason: "Direct store flag off check",
          rows: [{ itemId: legacyItemId, quantity: "1" }],
        }),
      ).rejects.toSatisfy((e: unknown) => e instanceof InventoryDomainError && e.code === "inventory_integration_disabled");
    });

    // ZERO database mutations after all flag-OFF attempts.
    expect(await fullDatabaseMutationSnapshot(legacyItemId)).toEqual(before);

    // Legacy inventory endpoints continue working normally while flag is OFF.
    await withInventoryFlag("false", async () => {
      auth.session = adminSession;
      const listRes = await legacyInventoryGet();
      expect(listRes.status).toBe(200);
      const listData = await listRes.json();
      expect(listData.items.some((item: { id: number }) => item.id === legacyItemId)).toBe(true);

      const moveRes = await legacyMovementPost(
        jsonPost(`http://test.invalid/api/inventory/${legacyItemId}/movements`, {
          kind: "in",
          qty: 5,
          reason: "Legacy restock while flag OFF",
        }),
        { params: Promise.resolve({ id: String(legacyItemId) }) },
      );
      expect(moveRes.status).toBe(201);
      expect(await stockBalance(legacyItemId)).toBe("17.000");
    });
  });

  it("executes full procurement -> receiving -> custody -> supplier invoice -> idempotent re-post (same & new key) -> partial return -> advance & settlement -> opening import when flag is ON, preserves legacy data, and restores flag OFF in finally", async () => {
    const legacySnapshotBefore = {
      balance: await stockBalance(legacyItemId),
      movements: (
        await db.getPool().query<{ id: number; kind: string; qty: string; reason: string | null }>(
          "SELECT id, kind, qty::text, reason FROM inventory_movements WHERE item_id = $1 ORDER BY id",
          [legacyItemId],
        )
      ).rows,
    };
    expect(legacySnapshotBefore.balance).toBe("17.000");
    expect(legacySnapshotBefore.movements).toHaveLength(3);

    await withInventoryFlag("true", async () => {
      const pool = db.getPool();

      // 1. Setup: tracked item + opening item + unit conversion + locations + policy
      auth.session = adminSession;
      const itemRes = await setupPost(
        jsonPost("http://test.invalid/api/inventory/procurement/setup", {
          operationKey: key(),
          input: {
            action: "item.create",
            name: `SYN-FLAG Tracked Composite ${key().slice(0, 8)}`,
            category: "other",
            baseUnit: "piece",
            basePrecision: 3,
            minLevel: "5",
            note: "Flag ON lifecycle item",
            reason: "Setup tracked item",
          },
        }),
      );
      expect(itemRes.status).toBe(201);
      const itemId = Number((await itemRes.json()).id);

      const openingItemRes = await setupPost(
        jsonPost("http://test.invalid/api/inventory/procurement/setup", {
          operationKey: key(),
          input: {
            action: "item.create",
            name: `SYN-FLAG Opening Item ${key().slice(0, 8)}`,
            category: "other",
            baseUnit: "piece",
            basePrecision: 3,
            minLevel: "2",
            note: "Opening balance item",
            reason: "Setup opening item",
          },
        }),
      );
      expect(openingItemRes.status).toBe(201);
      const openingItemId = Number((await openingItemRes.json()).id);

      const unitRes = await setupPost(
        jsonPost("http://test.invalid/api/inventory/procurement/setup", {
          operationKey: key(),
          input: {
            action: "unit.revise",
            itemId,
            expectedVersion: 1,
            enteredUnit: "box",
            factor: "10",
            enteredPrecision: 3,
            basePrecision: 3,
            reason: "Box of 10 pieces",
          },
        }),
      );
      expect(unitRes.status).toBe(201);

      const storeId = `store-flag-${key().slice(0, 8)}`;
      const custodyId = `custody-flag-${key().slice(0, 8)}`;
      const transitId = `transit-flag-${key().slice(0, 8)}`;
      for (const [id, label, kind, owner] of [
        [storeId, "Main Store", "store", null],
        [custodyId, "Doctor Custody", "custody", doctorPartyId],
        [transitId, "Transit", "transit", null],
      ] as const) {
        const locRes = await setupPost(
          jsonPost("http://test.invalid/api/inventory/procurement/setup", {
            operationKey: key(),
            input: { action: "location.create", id, label, kind, doctorPartyId: owner, reason: "Create locations" },
          }),
        );
        expect(locRes.status).toBe(201);
      }

      const policyRes = await setupPost(
        jsonPost("http://test.invalid/api/inventory/procurement/setup", {
          operationKey: key(),
          input: { action: "policy.revise", expectedVersion: 0, limitMinor: 500000, reason: "Approval policy" },
        }),
      );
      expect(policyRes.status).toBe(201);

      const conversion = {
        itemId,
        version: 2,
        enteredUnit: "box",
        baseUnit: "piece",
        baseUnitsPerEnteredUnit: "10",
        enteredPrecision: 3,
        basePrecision: 3,
      };

      // 2. Procurement request (doctor) -> approve (admin) -> issue PO (admin): 3 boxes = 30 pieces @ 10000 YER/box = 30000 YER
      auth.session = doctorSession;
      const reqId = key();
      const reqLineId = key();
      // Forged doctor monetary estimate must be denied before writing any request.
      const forged = await procurementPost(jsonPost("http://test.invalid/api/inventory/procurement", {
        command: "request.submit", operationKey: key(),
        document: { id: reqId, version: 1, branchId: "clinic", requestedBy: doctorSession.userId,
          reason: "Unauthorized monetary estimate", proposedSupplierPartyId: supplierPartyId,
          value: {currency: "YER", amountMinor: 30000},
          lines: [{ id: reqLineId, itemId, quantity: "3", conversion }] },
      }));
      expect(forged.status).toBe(403);
      expect((await pool.query("SELECT id FROM purchase_requests WHERE id=$1",[reqId])).rows).toHaveLength(0);
      const reqRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "request.submit",
          operationKey: key(),
          document: {
            id: reqId,
            version: 1,
            branchId: "clinic",
            requestedBy: doctorSession.userId,
            reason: "Request 3 composite boxes",
            proposedSupplierPartyId: supplierPartyId,
            value: null,
            lines: [{ id: reqLineId, itemId, quantity: "3", conversion }],
          },
        }),
      );
      expect(reqRes.status).toBe(201);

      auth.session = adminSession;
      const reviseRes = await procurementPost(jsonPost("http://test.invalid/api/inventory/procurement", {
        command: "request.revise", operationKey: key(),
        revision: { requestId: reqId, expectedVersion: 1, value: { currency: "YER", amountMinor: 30000 }, reason: "Authorized supplier estimate" },
      }));
      expect(reviseRes.status).toBe(201);
      expect(await reviseRes.json()).toMatchObject({id:reqId,version:2});
      const approveRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "request.approve",
          operationKey: key(),
          approval: {
            requestId: reqId,
            version: 2,
            decisions: [{ lineId: reqLineId, quantity: "3", reason: "Approved 3 boxes" }],
            valuation: valuationSnapshot({
              purpose: "approval_estimate",
              currency: "YER",
              amountMinor: 30000,
              rateToBase: "1",
              capturedAt: "2026-10-20T00:00:00Z",
              sourceRef: "req-flag-1",
            }),
          },
        }),
      );
      expect(approveRes.status).toBe(200);

      const orderId = key();
      const orderLineId = key();
      const orderRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "order.issue",
          operationKey: key(),
          document: {
            id: orderId,
            version: 1,
            branchId: "clinic",
            supplierPartyId,
            currency: "YER",
            shippingMinor: 0,
            discountMinor: 0,
            lines: [
              {
                id: orderLineId,
                itemId,
                kind: "stock",
                quantity: "3",
                conversion,
                price: { state: "known", currency: "YER", unitPriceMinor: 10000, reason: "Supplier quote" },
                trackLot: true,
                requiresExpiry: true,
                minimumShelfLifeDays: 30,
                sources: [{ id: key(), requestId: reqId, requestLineId: reqLineId, baseQuantity: "30" }],
              },
            ],
          },
        }),
      );
      expect(orderRes.status).toBe(201);

      // 3. Operational receiving (reception): denied 403 by default until explicitly granted by Owner
      auth.session = receptionSession;
      const portionId = key();
      const receiptId = key();
      const receiptBody = {
        command: "receipt.post",
        operationKey: key(),
        document: {
          id: receiptId,
          version: 1,
          orderId,
          orderVersion: 1,
          branchId: "clinic",
          supplierPartyId,
          actualArrivalDate: today(),
          lines: [
            {
              orderLineId,
              arrivedQuantity: "3",
              portions: [
                {
                  id: portionId,
                  quantity: "3",
                  disposition: "accepted",
                  lotCode: "LOT-FLAG-01",
                  expiryDate: "2099-12-31",
                  locationId: storeId,
                  damaged: false,
                  reason: "Accepted 3 boxes intact",
                },
              ],
            },
          ],
        },
      };
      expect((await receivingGet(new Request("http://test.invalid/api/inventory/procurement/receiving"))).status).toBe(403);
      expect((await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", receiptBody))).status).toBe(403);

      await pool.query("UPDATE users SET permissions = $2 WHERE id = $1", [
        receptionSession.userId,
        JSON.stringify({ canViewInventory: true, canRecordInventoryMovements: true }),
      ]);

      // With explicit Owner grant: 3 boxes = 30 pieces accepted into Main Store, zero payables
      const receiptRes = await receivingPost(
        jsonPost("http://test.invalid/api/inventory/procurement/receiving", receiptBody),
      );
      expect(receiptRes.status).toBe(201);
      expect(await receiptRes.json()).toMatchObject({ id: receiptId, status: "posted", financialEffects: 0 });
      expect(await stockBalance(itemId)).toBe("30.000");
      expect((await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count).toBe(0);

      const lotId = (
        await pool.query<{ id: string }>("SELECT id FROM stock_lots WHERE receipt_line_id = $1", [portionId])
      ).rows[0].id;

      // 4. Custody: dispatch 10 pieces (admin) -> acknowledge 10 pieces (doctor) -> consume 4 pieces (doctor)
      auth.session = adminSession;
      const transferId = key();
      const transferLineId = key();
      const dispatchRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.dispatch",
          operationKey: key(),
          transfer: {
            id: transferId,
            fromLocationId: storeId,
            toLocationId: custodyId,
            transitLocationId: transitId,
            reason: "Dispatch 10 pieces to doctor custody",
            lines: [{ id: transferLineId, lotId, quantity: "10" }],
          },
        }),
      );
      expect(dispatchRes.status).toBe(201);
      expect(await dispatchRes.json()).toMatchObject({ id: transferId, status: "in_transit", clinicMovementEffects: 0, payableEffects: 0, cashEffects: 0 });

      auth.session = doctorSession;
      const ackRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.acknowledge",
          operationKey: key(),
          acknowledgement: {
            id: key(),
            transferId,
            reason: "Doctor received 10 pieces",
            lines: [{ lineId: transferLineId, acceptedQuantity: "10", returnedQuantity: "0" }],
          },
        }),
      );
      expect(ackRes.status).toBe(201);
      expect(await ackRes.json()).toMatchObject({ transferId, clinicMovementEffects: 0, payableEffects: 0, cashEffects: 0 });

      const consumeRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.consume",
          operationKey: key(),
          usage: {
            id: key(),
            usageKey: `flag-consume-${key()}`,
            locationId: custodyId,
            lotId,
            kind: "consumed",
            quantity: "4",
            reason: "Clinical procedure consumption",
          },
        }),
      );
      expect(consumeRes.status).toBe(201);
      expect(await consumeRes.json()).toMatchObject({ kind: "consumed", baseQuantity: "4", clinicMovementEffects: 1, payableEffects: 0, cashEffects: 0 });
      expect(await stockBalance(itemId)).toBe("26.000");

      // 5. Supplier invoice match -> post -> idempotent re-post (same key AND brand-new key -> ZERO duplicates!)
      auth.session = adminSession;
      const invoiceId = key();
      const invoiceLineId = key();
      const invValuation = valuationSnapshot({
        purpose: "invoice_valuation",
        currency: "YER",
        amountMinor: 30000,
        rateToBase: "1",
        capturedAt: "2026-10-20T00:00:00Z",
        sourceRef: "INV-FLAG-2026-001",
      });
      const matchRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "invoice.match",
          operationKey: key(),
          document: {
            id: invoiceId,
            version: 1,
            orderId,
            orderVersion: 1,
            branchId: "clinic",
            supplierPartyId,
            currency: "YER",
            invoiceNumber: "INV-FLAG-2026-001",
            invoiceDate: "2026-10-20",
            missingNumberReason: null,
            shippingMinor: 0,
            discountMinor: 0,
            valuation: invValuation,
            lines: [
              {
                id: invoiceLineId,
                orderLineId,
                quantity: "3",
                price: { state: "known", currency: "YER", unitPriceMinor: 10000, reason: "Matched quote" },
                receiptAllocations: [{ id: key(), invoiceLineId, receiptLineId: portionId, baseQuantity: "30" }],
              },
            ],
          },
        }),
      );
      expect(matchRes.status).toBe(201);
      expect(await matchRes.json()).toMatchObject({ id: invoiceId, status: "matched" });

      const finViewRes = await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${orderId}`));
      expect(finViewRes.status).toBe(200);
      const invView = (await finViewRes.json()).invoices[0];
      expect(invView).toMatchObject({ invoiceId, version: 1, status: "unposted", matchStatus: "matched", canPost: true });

      const postOpKey = key();
      const postRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: postOpKey,
          invoice: {
            invoiceId,
            expectedVersion: invView.version,
            expectedDigest: invView.digest,
            reason: "Approve and post supplier invoice",
          },
        }),
      );
      expect(postRes.status).toBe(200);
      const posted = await postRes.json();
      const payableId = Number(posted.payableId);
      expect(payableId).toBeGreaterThan(0);
      expect(posted).toMatchObject({ status: "posted", payableEffects: 1, stockEffects: 0, cashEffects: 0 });

      const afterFirstPost = async () => ({
        payablesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count,
        payableNet: await payableNetBalance(payableId),
        adjustmentsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payable_adjustments")).rows[0].count,
        expensesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM expenses")).rows[0].count,
        movementsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM inventory_movements")).rows[0].count,
        stockItem: await stockBalance(itemId),
        linksCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_payable_links")).rows[0].count,
        postingsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_postings")).rows[0].count,
      });
      const baselinePost = await afterFirstPost();

      // Re-post with SAME operationKey -> returns existing payableId, ZERO duplicate effects.
      const sameKeyRepost = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: postOpKey,
          invoice: {
            invoiceId,
            expectedVersion: invView.version,
            expectedDigest: invView.digest,
            reason: "Approve and post supplier invoice",
          },
        }),
      );
      expect(sameKeyRepost.status).toBe(200);
      expect(await sameKeyRepost.json()).toMatchObject({ invoiceId, payableId, status: "posted", replayed: true });
      expect(await afterFirstPost()).toEqual(baselinePost);

      // Re-post ALREADY-POSTED invoice with a BRAND-NEW operationKey -> returns existing payableId with ZERO duplicate payable/stock/cash postings!
      const newKeyRepost = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: key(),
          invoice: {
            invoiceId,
            expectedVersion: invView.version,
            expectedDigest: invView.digest,
            reason: "Re-post already posted invoice with fresh key",
          },
        }),
      );
      expect(newKeyRepost.status).toBe(200);
      expect(await newKeyRepost.json()).toMatchObject({
        invoiceId,
        payableId,
        status: "posted",
        payableEffects: 0,
        stockEffects: 0,
        cashEffects: 0,
      });
      expect(await afterFirstPost()).toEqual(baselinePost);

      // Conflicting payload with SAME operationKey -> rejected 409 idempotency_conflict!
      const conflictRepost = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: postOpKey,
          invoice: {
            invoiceId,
            expectedVersion: invView.version,
            expectedDigest: invView.digest,
            reason: "Altered reason on same key",
          },
        }),
      );
      expect(conflictRepost.status).toBe(409);
      expect(await conflictRepost.json()).toMatchObject({ code: "idempotency_conflict" });
      expect(await afterFirstPost()).toEqual(baselinePost);

      // 6. Partial supplier return (5 pieces from store @ 1000 YER/piece = 5000 YER credit)
      const returnRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.return",
          operationKey: key(),
          invoice: {
            invoiceId,
            expectedVersion: invView.version,
            expectedDigest: invView.digest,
            reason: "Return 5 pieces to supplier",
            returnLine: {
              invoiceLineId,
              receiptLineId: portionId,
              quantity: "5",
              creditNote: "CN-FLAG-2026-001",
              creditMinor: 5000,
            },
          },
        }),
      );
      expect(returnRes.status).toBe(201);
      expect(await stockBalance(itemId)).toBe("21.000");
      expect(await payableNetBalance(payableId)).toBe("25000");

      // 7. Supplier PO advance (8000 YER cash out) & settlement against posted invoice payable (zero second cash out)
      const advanceId = key();
      const advRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.record",
          operationKey: key(),
          advance: {
            id: advanceId,
            orderId,
            amountMinor: 8000,
            currency: "YER",
            reason: "PO deposit for composite order",
          },
        }),
      );
      expect(advRes.status).toBe(201);
      expect(await advRes.json()).toMatchObject({ id: advanceId, cashEffects: 1, payableEffects: 0 });

      const settleRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.settle",
          operationKey: key(),
          settlement: {
            id: key(),
            advanceId,
            invoiceId,
            amountMinor: 8000,
            reason: "Apply PO deposit to posted invoice",
          },
        }),
      );
      expect(settleRes.status).toBe(201);
      expect(await settleRes.json()).toMatchObject({
        cashEffects: 0,
        payableEffects: 1,
        advanceRemainingAfterMinor: 0,
        payableRemainingAfterMinor: 17000,
      });
      expect(await payableSettled(payableId)).toBe("8000");

      // 8. Historical opening balance import (known + unknown cost, expired rejected)
      const importRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "opening.import",
          operationKey: key(),
          importBatch: {
            id: key(),
            importKey: `flag-open-${key().slice(0, 8)}`,
            locationId: storeId,
            sourceLabel: "Clinic Opening Sheet",
            reason: "Historical migration stock",
            rows: [
              { itemId: openingItemId, quantity: "6", expiryDate: "2099-12-31", lotCode: "OPEN-K1", unitCostMinor: 500 },
              { itemId: openingItemId, quantity: "4", expiryDate: "2099-12-31", lotCode: "OPEN-U1", unitCostMinor: null },
              { itemId: openingItemId, quantity: "2", expiryDate: "2020-01-01", lotCode: "OPEN-EXP", unitCostMinor: 400 },
            ],
          },
        }),
      );
      expect(importRes.status).toBe(201);
      expect(await importRes.json()).toMatchObject({
        importedRows: 2,
        rejectedRows: 1,
        unknownPriceRows: 1,
        stockEffects: 2,
        cashEffects: 0,
        payableEffects: 0,
      });
      expect(await stockBalance(openingItemId)).toBe("10.000");

      // 9. Prior legacy inventory balances & historical movements remain 100% intact.
      expect({
        balance: await stockBalance(legacyItemId),
        movements: (
          await pool.query<{ id: number; kind: string; qty: string; reason: string | null }>(
            "SELECT id, kind, qty::text, reason FROM inventory_movements WHERE item_id = $1 ORDER BY id",
            [legacyItemId],
          )
        ).rows,
      }).toEqual(legacySnapshotBefore);
    });

    // 10. Finally restored INVENTORY_INTEGRATION_ENABLED to OFF -> routes immediately fail closed again.
    expect(process.env.INVENTORY_INTEGRATION_ENABLED).toBeUndefined();
    auth.session = adminSession;
    const afterOffRes = await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${key()}`));
    expect(afterOffRes.status).toBe(503);
    expect(await afterOffRes.json()).toMatchObject({ code: "inventory_integration_disabled" });
  });
});
