vi.mock("server-only", () => ({}));
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import type { SessionPayload } from "../../lib/auth";
import { CLINIC_ZONE_FALLBACK } from "../../lib/clinicZone";
import { clinicDateString } from "../../lib/schedule";
import { INVENTORY_PARITY_RUNTIME_MIGRATIONS } from "../../lib/inventory-parity-schemas";
import { INVENTORY_PROTECTED_HISTORY_TABLES, ProtectedInventoryHistoryError } from "../../lib/inventory-domain/reset-protection";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import { prepareBackupSql } from "../../lib/restore/sql.mjs";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { adminClient, assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";

const auth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock("../../lib/session", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/session")>(),
  requireSession: async () => auth.session,
}));

assertRealPostgresUrl();
stubPostgresEnv();
const isolatedUrl = await createIsolatedDatabase("aqlan_inventory_i0_i3");
vi.stubEnv("DATABASE_URL", isolatedUrl);
vi.stubEnv("TEST_DATABASE_URL", isolatedUrl);

const db = await import("../../lib/db");
const procurement = await import("../../lib/inventory-domain/procurement-store");
const { valuationSnapshot } = await import("../../lib/inventory-domain/procurement");
const { GET: setupGet, POST: setupPost } = await import("../../app/api/inventory/procurement/setup/route");
const { GET: receivingGet, POST: receivingPost } = await import("../../app/api/inventory/procurement/receiving/route");
const { GET: financeGet, POST: financePost } = await import("../../app/api/inventory/suppliers/finance/route");

const key = () => randomUUID();
const today = () => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

const REGISTERED_TABLES = INVENTORY_PARITY_RUNTIME_MIGRATIONS.flatMap(migration =>
  [...migration.sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(match => match[1]),
);

const jsonPost = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

type Queryable = {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
};

async function existingPublicTables(client: Queryable): Promise<string[]> {
  const { rows } = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  );
  return rows.map(row => row.tablename);
}

async function stockBalance(pool: Queryable, itemId: number): Promise<string> {
  const { rows } = await pool.query<{ balance: string }>(
    "SELECT COALESCE(SUM(CASE WHEN kind = 'out' THEN -qty ELSE qty END), 0)::text AS balance FROM inventory_movements WHERE item_id = $1",
    [itemId],
  );
  return rows[0].balance;
}

async function payableNetBalance(pool: Queryable, payableId: number): Promise<string> {
  const { rows } = await pool.query<{ net: string }>(
    `SELECT (p.amount_minor + COALESCE((SELECT SUM(a.delta_minor) FROM payable_adjustments a WHERE a.payable_id = p.id), 0))::text AS net
       FROM payables p
      WHERE p.id = $1`,
    [payableId],
  );
  return rows[0].net;
}

async function payableSettled(pool: Queryable, payableId: number): Promise<string> {
  const { rows } = await pool.query<{ settled: string }>(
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

let adminSession: SessionPayload;
let doctorSession: SessionPayload;
let receptionSession: SessionPayload;
let accountantSession: SessionPayload;
let doctorPartyId: number;
let supplierPartyId: number;
let createdRestoreUrl: string | null = null;
let createdFreshUrl: string | null = null;
let createdStagingUrl: string | null = null;
let createdEmptyResetUrl: string | null = null;

beforeAll(async () => {
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
  await db.ensureSchema();
  const pool = db.getPool();
  doctorPartyId = (await pool.query<{ id: number }>(
    "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-I0I3 Doctor', 'doctor', TRUE) RETURNING id",
  )).rows[0].id;
  supplierPartyId = (await pool.query<{ id: number }>(
    "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-I0I3 Supplier', 'supplier', TRUE) RETURNING id",
  )).rows[0].id;

  adminSession = await purchaseTestSession(`syn-i0i3-admin-${key()}`, "admin");
  doctorSession = await purchaseTestSession(`syn-i0i3-doctor-${key()}`, "doctor");
  receptionSession = await purchaseTestSession(`syn-i0i3-reception-${key()}`, "reception");
  accountantSession = await purchaseTestSession(`syn-i0i3-accountant-${key()}`, "accountant");
  await pool.query("UPDATE users SET party_id = $2 WHERE id = $1", [doctorSession.userId, doctorPartyId]);
});

beforeEach(() => {
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
  auth.session = adminSession;
});

afterAll(async () => {
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
  const urls = [createdFreshUrl, createdStagingUrl, createdRestoreUrl, createdEmptyResetUrl].filter((u): u is string => Boolean(u));
  if (urls.length) {
    const admin = adminClient("postgres");
    await admin.connect();
    try {
      for (const u of urls) {
        const dbName = new URL(u).pathname.replace(/^\//, "");
        await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  }
});

describe.sequential("inventory I0–I3 full lifecycle on real PostgreSQL 18", () => {
  it("converges fresh migrate() 0001..0166 and ensureSchema() cold start to all 39 registered tables", async () => {
    expect(REGISTERED_TABLES).toHaveLength(39);
    const coldTables = await existingPublicTables(db.getPool());
    for (const table of REGISTERED_TABLES) expect(coldTables).toContain(table);
    const { rows: coldVersions } = await db.getPool().query<{ version: string }>(
      "SELECT version FROM schema_migrations WHERE version IN ('0162', '0163', '0164', '0165', '0166') ORDER BY version",
    );
    expect(coldVersions.map(r => r.version)).toEqual(["0162", "0163", "0164", "0165", "0166"]);

    createdFreshUrl = await createIsolatedDatabase("aqlan_inventory_i0_i3_fresh");
    const freshPool = new Pool({ connectionString: createdFreshUrl, ssl: false, max: 2 });
    try {
      const files = await loadMigrationFiles();
      expect(files.at(-1)?.version).toBe("0178");
      const firstRun = await migrate(freshPool, { apply: true, files });
      expect(firstRun.appliedVersions).toEqual(expect.arrayContaining(["0162", "0163", "0164", "0165", "0166"]));
      const rerun = await migrate(freshPool, { apply: true, files });
      expect(rerun.appliedVersions).toEqual([]);
      expect(rerun.alreadyUpToDate).toBe(true);
      const freshTables = await existingPublicTables(freshPool);
      for (const table of REGISTERED_TABLES) expect(freshTables).toContain(table);
    } finally {
      await freshPool.end();
    }
  });

  it("upgrades staging 0148 -> 0161 -> 0166 while preserving existing items, movements, parties, and payables verbatim", async () => {
    createdStagingUrl = await createIsolatedDatabase("aqlan_inventory_i0_i3_staging");
    const stagingPool = new Pool({ connectionString: createdStagingUrl, ssl: false, max: 2 });
    try {
      const allFiles = await loadMigrationFiles();
      const stagingFiles = allFiles.filter(file => Number(file.version) <= 148);
      const batch2Files = allFiles.filter(file => Number(file.version) <= 161);
      expect(stagingFiles.at(-1)?.version).toBe("0148");
      expect(batch2Files.at(-1)?.version).toBe("0161");
      await migrate(stagingPool, { apply: true, files: stagingFiles });

      const party = (await stagingPool.query<{ id: number }>(
        "INSERT INTO parties (name, kind, is_active) VALUES ('Legacy Pre-Upgrade Supplier', 'supplier', TRUE) RETURNING id",
      )).rows[0];
      const item = (await stagingPool.query<{ id: number }>(
        "INSERT INTO inventory_items (name, category, unit, created_by) VALUES ('Legacy Pre-Upgrade Gauze', 'other', 'piece', 'legacy_admin') RETURNING id",
      )).rows[0];
      const movement = (await stagingPool.query<{ id: number }>(
        "INSERT INTO inventory_movements (item_id, kind, qty, reason, created_by, unit_cost_minor, is_return) VALUES ($1, 'in', 12, 'Legacy opening stock', 'legacy_admin', 500, FALSE) RETURNING id",
        [item.id],
      )).rows[0];
      const payable = (await stagingPool.query<{ id: number }>(
        `INSERT INTO payables (party_id, category, description, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, created_by)
         VALUES ($1, 'supplier', 'Legacy pre-upgrade payable', 6000, 'YER', 1, 6000, 'YER', 'legacy_admin') RETURNING id`,
        [party.id],
      )).rows[0];

      const upgradedTo161 = await migrate(stagingPool, { apply: true, files: batch2Files });
      expect(upgradedTo161.appliedVersions).toEqual(expect.arrayContaining(["0149", "0150", "0151", "0161"]));
      const movementAt161 = (await stagingPool.query<{ id: number }>(
        "INSERT INTO inventory_movements (item_id, kind, qty, reason, created_by, unit_cost_minor, is_return) VALUES ($1, 'in', 8, 'Pre-0162 stock', 'legacy_admin', 500, FALSE) RETURNING id",
        [item.id],
      )).rows[0];
      const payableAt161 = (await stagingPool.query<{ id: number }>(
        `INSERT INTO payables (party_id, category, description, amount_minor, currency, exchange_rate, base_amount_minor, base_currency, created_by)
         VALUES ($1, 'supplier', 'Pre-0162 payable', 4000, 'YER', 1, 4000, 'YER', 'legacy_admin') RETURNING id`,
        [party.id],
      )).rows[0];

      const snapshot = async () => ({
        parties: (await stagingPool.query("SELECT * FROM parties WHERE id = $1", [party.id])).rows,
        items: (await stagingPool.query("SELECT * FROM inventory_items WHERE id = $1", [item.id])).rows,
        movements: (await stagingPool.query("SELECT * FROM inventory_movements WHERE id = ANY($1::int[]) ORDER BY id", [[movement.id, movementAt161.id]])).rows,
        payables: (await stagingPool.query("SELECT * FROM payables WHERE id = ANY($1::int[]) ORDER BY id", [[payable.id, payableAt161.id]])).rows,
        stockBalance: await stockBalance(stagingPool, item.id),
      });
      const before = await snapshot();
      expect(before.stockBalance).toBe("20.000");

      const upgraded = await migrate(stagingPool, { apply: true, files: allFiles });
      expect(upgraded.appliedVersions).toEqual(["0162", "0163", "0164", "0165", "0166", "0167", "0168", "0169", "0170", "0171", "0172", "0173", "0174", "0175", "0176", "0177", "0178"]);
      const rerun = await migrate(stagingPool, { apply: true, files: allFiles });
      expect(rerun.appliedVersions).toEqual([]);

      expect(await snapshot()).toEqual({ ...before, movements: before.movements.map(row => ({ ...row, legacy_issue_allocation: null })) });
      const upgradedTables = await existingPublicTables(stagingPool);
      for (const table of REGISTERED_TABLES) expect(upgradedTables).toContain(table);
    } finally {
      await stagingPool.end();
    }
  });

  it("runs the separated I0–I3 workflow, advances, partial return, cancel, opening import, backup/restore, and reset protection", async () => {
    const pool = db.getPool();
    const adminActor = { userId: adminSession.userId, username: adminSession.username, role: adminSession.role };
    const doctorActor = { userId: doctorSession.userId, username: doctorSession.username, role: doctorSession.role };

    // 1. Admin setup via /api/inventory/procurement/setup (non-admin denied 403)
    for (const session of [doctorSession, receptionSession, accountantSession]) {
      auth.session = session;
      expect((await setupGet(new Request("http://test.invalid/api/inventory/procurement/setup"))).status).toBe(403);
      expect((await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
        operationKey: key(),
        input: { action: "policy.revise", expectedVersion: 0, limitMinor: 500000, reason: "Unauthorized attempt" },
      }))).status).toBe(403);
    }

    auth.session = adminSession;
    const itemRes = await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
      operationKey: key(),
      input: {
        action: "item.create",
        name: `SYN-I0I3 Bracket Kit ${key().slice(0, 8)}`,
        category: "other",
        baseUnit: "piece",
        basePrecision: 3,
        minLevel: "5",
        note: "Synthetic lifecycle item",
        reason: "Initial item setup",
      },
    }));
    expect(itemRes.status).toBe(201);
    const itemId = Number((await itemRes.json()).id);

    const openingItemRes = await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
      operationKey: key(),
      input: {
        action: "item.create",
        name: `SYN-I0I3 Opening Item ${key().slice(0, 8)}`,
        category: "other",
        baseUnit: "piece",
        basePrecision: 3,
        minLevel: "2",
        note: "Synthetic opening balance item",
        reason: "Opening balance item setup",
      },
    }));
    expect(openingItemRes.status).toBe(201);
    const openingItemId = Number((await openingItemRes.json()).id);

    const unitRes = await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
      operationKey: key(),
      input: {
        action: "unit.revise",
        itemId,
        expectedVersion: 1,
        enteredUnit: "box",
        factor: "10",
        enteredPrecision: 3,
        basePrecision: 3,
        reason: "Register box-to-piece conversion",
      },
    }));
    expect(unitRes.status).toBe(201);
    expect((await unitRes.json()).version).toBe(2);

    const storeId = `store-${key().slice(0, 8)}`;
    const custodyId = `custody-${key().slice(0, 8)}`;
    const transitId = `transit-${key().slice(0, 8)}`;
    for (const [id, label, kind, owner] of [
      [storeId, "Main Store", "store", null],
      [custodyId, "Doctor Custody", "custody", doctorPartyId],
      [transitId, "Transit", "transit", null],
    ] as const) {
      const locRes = await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
        operationKey: key(),
        input: { action: "location.create", id, label, kind, doctorPartyId: owner, reason: "Lifecycle location setup" },
      }));
      expect(locRes.status).toBe(201);
    }

    const policyRes = await setupPost(jsonPost("http://test.invalid/api/inventory/procurement/setup", {
      operationKey: key(),
      input: { action: "policy.revise", expectedVersion: 0, limitMinor: 500000, reason: "Initial approval ceiling" },
    }));
    expect(policyRes.status).toBe(201);
    expect((await policyRes.json()).version).toBe(1);

    const conversion = {
      itemId,
      version: 2,
      enteredUnit: "box",
      baseUnit: "piece",
      baseUnitsPerEnteredUnit: "10",
      enteredPrecision: 3,
      basePrecision: 3,
    };

    // 2. Procurement via store: doctor submits -> admin approves -> admin issues PO #1 (2 boxes @ 10000 = 20000 YER)
    const req1 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      requestedBy: doctorActor.userId,
      reason: "Order bracket kits",
      proposedSupplierPartyId: supplierPartyId,
      value: { currency: "YER" as const, amountMinor: 20000 },
      lines: [{ id: key(), itemId, quantity: "2", conversion }],
    };
    await procurement.submitPurchaseRequest(doctorActor, key(), req1);
    await procurement.approvePurchaseRequest(adminActor, key(), {
      requestId: req1.id,
      version: 1,
      decisions: [{ lineId: req1.lines[0].id, quantity: "2", reason: "Approved request 1" }],
      valuation: valuationSnapshot({
        purpose: "approval_estimate",
        currency: "YER",
        amountMinor: 20000,
        rateToBase: "1",
        capturedAt: "2026-10-15T00:00:00Z",
        sourceRef: "req-1",
      }),
    });
    const order1 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER" as const,
      shippingMinor: 0,
      discountMinor: 0,
      lines: [{
        id: key(),
        itemId,
        kind: "stock" as const,
        quantity: "2",
        conversion,
        price: { state: "known" as const, currency: "YER" as const, unitPriceMinor: 10000, reason: "Agreed supplier quote" },
        trackLot: true,
        requiresExpiry: true,
        minimumShelfLifeDays: 30,
        sources: [{ id: key(), requestId: req1.id, requestLineId: req1.lines[0].id, baseQuantity: "20" }],
      }],
    };
    await procurement.issuePurchaseOrder(adminActor, key(), order1);

    // 3. Operational receiving via /api/inventory/procurement/receiving
    // Reception is denied inventory access by default until explicitly granted by Owner.
    auth.session = receptionSession;
    expect((await receivingGet(new Request("http://test.invalid/api/inventory/procurement/receiving"))).status).toBe(403);
    expect((await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
      command: "receipt.post",
      operationKey: key(),
      document: { id: key(), version: 1, orderId: order1.id, orderVersion: 1, branchId: "clinic", supplierPartyId, actualArrivalDate: today(), lines: [] },
    }))).status).toBe(403);
    await pool.query("UPDATE users SET permissions = $2 WHERE id = $1", [
      receptionSession.userId,
      JSON.stringify({ canViewInventory: true, canRecordInventoryMovements: true }),
    ]);

    const workbenchRes = await receivingGet(new Request("http://test.invalid/api/inventory/procurement/receiving"));
    expect(workbenchRes.status).toBe(200);
    const workbench = await workbenchRes.json();
    expect(workbench.pricingVisible).toBe(false);
    expect(workbench.financialApprovalVisible).toBe(false);

    const portion1 = key();
    const receipt1Doc = {
      id: key(),
      version: 1,
      orderId: order1.id,
      orderVersion: 1,
      branchId: "clinic",
      supplierPartyId,
      actualArrivalDate: today(),
      lines: [{
        orderLineId: order1.lines[0].id,
        arrivedQuantity: "2",
        portions: [{
          id: portion1,
          quantity: "2",
          disposition: "accepted" as const,
          lotCode: "LOT-I0I3-01",
          expiryDate: "2099-12-31",
          locationId: storeId,
          damaged: false,
          reason: "Accepted intact delivery",
        }],
      }],
    };

    for (const forbiddenExtra of [{ unitPriceMinor: 10000 }, { nested: { cost: 1000 } }]) {
      const badRes = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
        command: "receipt.post",
        operationKey: key(),
        document: receipt1Doc,
        ...forbiddenExtra,
      }));
      expect(badRes.status).toBe(403);
      expect((await badRes.json()).code).toBe("financial_field_forbidden");
    }

    const receiptRes = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
      command: "receipt.post",
      operationKey: key(),
      document: receipt1Doc,
    }));
    expect(receiptRes.status).toBe(201);
    expect(await receiptRes.json()).toMatchObject({ id: receipt1Doc.id, status: "posted", financialEffects: 0 });
    expect((await pool.query<{ cost_status: string }>(
      "SELECT cost_status FROM stock_lots WHERE receipt_line_id = $1",
      [portion1],
    )).rows[0].cost_status).toBe("missing");
    expect((await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count).toBe(0);

    const returnReqRes = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
      command: "return.request",
      operationKey: key(),
      returnRequest: { receiptLineId: portion1, quantity: "5", reason: "Operational return request before finance credit note" },
    }));
    expect(returnReqRes.status).toBe(201);
    expect(await returnReqRes.json()).toMatchObject({ status: "requested", financialEffects: 0 });

    // 4. Invoice match (needs_review: missing number) -> revise -> post -> replay
    const invoice1Id = key();
    const invoice1LineId = key();
    const invoice1AllocId = key();
    const invoice1Base = {
      id: invoice1Id,
      version: 1,
      orderId: order1.id,
      orderVersion: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER" as const,
      invoiceNumber: null as string | null,
      invoiceDate: "2026-10-15",
      missingNumberReason: "Original paper invoice pending number" as string | null,
      shippingMinor: 0,
      discountMinor: 0,
      valuation: null as ReturnType<typeof valuationSnapshot> | null,
      lines: [{
        id: invoice1LineId,
        orderLineId: order1.lines[0].id,
        quantity: "2",
        price: { state: "known" as const, currency: "YER" as const, unitPriceMinor: 10000, reason: "Matched quote" },
        receiptAllocations: [{ id: invoice1AllocId, invoiceLineId: invoice1LineId, receiptLineId: portion1, baseQuantity: "20" }],
      }],
    };
    const match1 = await procurement.recordSupplierInvoiceMatch(adminActor, key(), invoice1Base);
    expect(match1.status).toBe("needs_review");

    // Role separation on /api/inventory/suppliers/finance
    for (const session of [doctorSession, receptionSession]) {
      auth.session = session;
      expect((await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order1.id}`))).status).toBe(403);
      expect((await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
        command: "invoice.post",
        operationKey: key(),
        invoice: { invoiceId: invoice1Id, expectedVersion: 1, expectedDigest: "0".repeat(64), reason: "Forbidden" },
      }))).status).toBe(403);
    }

    auth.session = accountantSession;
    const accGetRes = await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order1.id}`));
    expect(accGetRes.status).toBe(200);
    const accView = await accGetRes.json();
    expect(accView.canMutate).toBe(false);
    expect(accView.invoices[0]).toMatchObject({ invoiceId: invoice1Id, matchStatus: "needs_review", canPost: false, canRevise: false });
    expect((await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: 1, expectedDigest: accView.invoices[0].digest, reason: "Accountant write forbidden" },
    }))).status).toBe(403);

    auth.session = adminSession;
    const invoice1Valuation = valuationSnapshot({
      purpose: "invoice_valuation",
      currency: "YER",
      amountMinor: 20000,
      rateToBase: "1",
      capturedAt: "2026-10-15T00:00:00Z",
      sourceRef: "INV-2026-001",
    });
    const reviseRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.revise",
      operationKey: key(),
      invoice: {
        invoiceId: invoice1Id,
        expectedVersion: 1,
        expectedDigest: accView.invoices[0].digest,
        reason: "Complete supplier invoice number and frozen valuation",
        document: {
          ...invoice1Base,
          version: 2,
          invoiceNumber: "INV-2026-001",
          missingNumberReason: null,
          valuation: invoice1Valuation,
        },
      },
    }));
    expect([200, 201]).toContain(reviseRes.status);

    const viewAfterRevise = await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order1.id}`))).json();
    const rev1 = viewAfterRevise.invoices[0];
    expect(rev1).toMatchObject({ invoiceId: invoice1Id, version: 2, status: "unposted", matchStatus: "matched", canPost: true });

    const staleRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: 1, expectedDigest: accView.invoices[0].digest, reason: "Stale post attempt" },
    }));
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()).code).toBe("stale_version");

    const postKey1 = key();
    const postRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: postKey1,
      invoice: { invoiceId: invoice1Id, expectedVersion: rev1.version, expectedDigest: rev1.digest, reason: "Approve and post matched supplier invoice" },
    }));
    expect([200, 201]).toContain(postRes.status);
    const posted1 = await postRes.json();
    const payable1Id = Number(posted1.payableId);
    expect(payable1Id).toBeGreaterThan(0);

    const postReplayRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: postKey1,
      invoice: { invoiceId: invoice1Id, expectedVersion: rev1.version, expectedDigest: rev1.digest, reason: "Approve and post matched supplier invoice" },
    }));
    expect([200, 201]).toContain(postReplayRes.status);
    expect(Number((await postReplayRes.json()).payableId)).toBe(payable1Id);
    expect((await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count).toBe(1);

    const postingSnapshot = async () => ({
      payablesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count,
      payableNet: await payableNetBalance(pool, payable1Id),
      adjustmentsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payable_adjustments")).rows[0].count,
      expensesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM expenses")).rows[0].count,
      movementsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM inventory_movements")).rows[0].count,
      stockItem1: await stockBalance(pool, itemId),
      payableLinksCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_payable_links")).rows[0].count,
      postingsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_postings")).rows[0].count,
    });
    const beforeRepost = await postingSnapshot();

    // Re-posting the exact same approved version and digest with a NEW operationKey
    // is idempotent: returns the same payableId with zero extra payable/stock/cash effects.
    const dupPostRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: rev1.version, expectedDigest: rev1.digest, reason: "Idempotent re-post with new key" },
    }));
    expect(dupPostRes.status).toBe(200);
    expect(await dupPostRes.json()).toMatchObject({
      invoiceId: invoice1Id,
      payableId: payable1Id,
      status: "posted",
      payableEffects: 0,
      stockEffects: 0,
      cashEffects: 0,
    });
    expect(await postingSnapshot()).toEqual(beforeRepost);

    // Separate 409 refusals: stale version, mismatched digest, and revising a posted invoice.
    const stalePostRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: rev1.version - 1, expectedDigest: rev1.digest, reason: "Stale version post attempt" },
    }));
    expect(stalePostRes.status).toBe(409);
    expect((await stalePostRes.json()).code).toBe("stale_version");
    expect(await postingSnapshot()).toEqual(beforeRepost);

    const mismatchedDigestRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: rev1.version, expectedDigest: "0".repeat(64), reason: "Mismatched digest post attempt" },
    }));
    expect(mismatchedDigestRes.status).toBe(409);
    expect((await mismatchedDigestRes.json()).code).toBe("stale_version");
    expect(await postingSnapshot()).toEqual(beforeRepost);

    const revisePostedRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.revise",
      operationKey: key(),
      invoice: {
        invoiceId: invoice1Id,
        expectedVersion: rev1.version,
        expectedDigest: rev1.digest,
        reason: "Cannot revise posted invoice",
        document: {
          ...invoice1Base,
          version: rev1.version + 1,
          invoiceNumber: "INV-2026-001",
          missingNumberReason: null,
          valuation: invoice1Valuation,
        },
      },
    }));
    expect(revisePostedRes.status).toBe(409);
    expect((await revisePostedRes.json()).code).toBe("invoice_already_posted");
    expect(await postingSnapshot()).toEqual(beforeRepost);

    // 5. Partial return (5 pieces out of 20 => creditMinor = 5000)
    const viewAfterPost1 = await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order1.id}`))).json();
    const inv1Posted = viewAfterPost1.invoices[0];
    const retRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.return",
      operationKey: key(),
      invoice: {
        invoiceId: invoice1Id,
        expectedVersion: inv1Posted.version,
        expectedDigest: inv1Posted.digest,
        reason: "Partial supplier credit note for 5 pieces",
        returnLine: {
          invoiceLineId: invoice1LineId,
          receiptLineId: portion1,
          quantity: "5",
          creditNote: "CN-2026-001",
          creditMinor: 5000,
        },
      },
    }));
    expect([200, 201]).toContain(retRes.status);
    expect(await stockBalance(pool, itemId)).toBe("15.000");
    expect(await payableNetBalance(pool, payable1Id)).toBe("15000");
    expect((await pool.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM inventory_movements m JOIN supplier_invoice_returns r ON r.movement_id = m.id WHERE m.kind = 'out' AND m.is_return = TRUE AND m.qty = 5",
    )).rows[0].count).toBe(1);
    expect((await pool.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM inventory_movement_allocations ma JOIN supplier_invoice_returns r ON r.movement_id = ma.movement_id WHERE ma.qty = 5",
    )).rows[0].count).toBe(1);

    // Duplicate credit note rejected 409
    const dupNoteRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.return",
      operationKey: key(),
      invoice: {
        invoiceId: invoice1Id,
        expectedVersion: inv1Posted.version,
        expectedDigest: inv1Posted.digest,
        reason: "Duplicate credit note check",
        returnLine: {
          invoiceLineId: invoice1LineId,
          receiptLineId: portion1,
          quantity: "1",
          creditNote: "cn-2026-001",
          creditMinor: 1000,
        },
      },
    }));
    expect(dupNoteRes.status).toBe(409);
    expect((await dupNoteRes.json()).code).toBe("duplicate_credit_note");

    // Excess quantity rejected 409
    const excessRetRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.return",
      operationKey: key(),
      invoice: {
        invoiceId: invoice1Id,
        expectedVersion: inv1Posted.version,
        expectedDigest: inv1Posted.digest,
        reason: "Excess return quantity check",
        returnLine: {
          invoiceLineId: invoice1LineId,
          receiptLineId: portion1,
          quantity: "16",
          creditNote: "CN-2026-EXCESS",
          creditMinor: 16000,
        },
      },
    }));
    expect(excessRetRes.status).toBe(409);

    // 6. PO Advance record & settle against open cashier shift
    await pool.query(
      "INSERT INTO cashier_shifts (opened_by, opening_yer, status) VALUES ($1, 100000, 'open')",
      [adminSession.username],
    );

    const overAdvRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.record",
      operationKey: key(),
      advance: { id: key(), orderId: order1.id, amountMinor: 20001, currency: "YER", reason: "Exceeds PO total" },
    }));
    expect(overAdvRes.status).toBe(409);
    expect((await overAdvRes.json()).code).toBe("advance_exceeds_order");

    const advanceId = key();
    const advKey = key();
    const advRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.record",
      operationKey: advKey,
      advance: { id: advanceId, orderId: order1.id, amountMinor: 6000, currency: "YER", reason: "Initial deposit" },
    }));
    expect(advRes.status).toBe(201);
    expect(await advRes.json()).toMatchObject({ id: advanceId, cashEffects: 1, payableEffects: 0 });

    const advReplayRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.record",
      operationKey: advKey,
      advance: { id: advanceId, orderId: order1.id, amountMinor: 6000, currency: "YER", reason: "Initial deposit" },
    }));
    expect(advReplayRes.status).toBe(201);
    expect(await advReplayRes.json()).toMatchObject({ id: advanceId, replayed: true });
    expect((await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM expenses")).rows[0].count).toBe(1);

    const settleRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.settle",
      operationKey: key(),
      settlement: { id: key(), advanceId, invoiceId: invoice1Id, amountMinor: 6000, reason: "Apply advance to invoice 1" },
    }));
    expect(settleRes.status).toBe(201);
    expect(await settleRes.json()).toMatchObject({ cashEffects: 0, payableEffects: 1, advanceRemainingAfterMinor: 0, payableRemainingAfterMinor: 9000 });
    expect(await payableSettled(pool, payable1Id)).toBe("6000");

    // 7. Invoice cancel guards:
    //    - returned invoice1Id (effective 15000 !== original 20000) returns 409 invoice_source_mismatch
    //    - unreturned, advance-settled invoice3Id returns 409 invoice_payment_reversal_required
    //    - unreturned, unsettled invoice2Id cancels cleanly via full offsetting adjustment
    const blockedCancelRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.cancel",
      operationKey: key(),
      invoice: { invoiceId: invoice1Id, expectedVersion: inv1Posted.version, expectedDigest: inv1Posted.digest, reason: "Must fail after partial return adjustment" },
    }));
    expect(blockedCancelRes.status).toBe(409);
    expect((await blockedCancelRes.json()).code).toBe("invoice_source_mismatch");

    const req2 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      requestedBy: doctorActor.userId,
      reason: "Second order for cancellation check",
      proposedSupplierPartyId: supplierPartyId,
      value: { currency: "YER" as const, amountMinor: 5000 },
      lines: [{ id: key(), itemId, quantity: "1", conversion }],
    };
    await procurement.submitPurchaseRequest(doctorActor, key(), req2);
    await procurement.approvePurchaseRequest(adminActor, key(), {
      requestId: req2.id,
      version: 1,
      decisions: [{ lineId: req2.lines[0].id, quantity: "1", reason: "Approved request 2" }],
      valuation: valuationSnapshot({ purpose: "approval_estimate", currency: "YER", amountMinor: 5000, rateToBase: "1", capturedAt: "2026-10-16T00:00:00Z", sourceRef: "req-2" }),
    });
    const order2 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER" as const,
      shippingMinor: 0,
      discountMinor: 0,
      lines: [{
        id: key(),
        itemId,
        kind: "stock" as const,
        quantity: "1",
        conversion,
        price: { state: "known" as const, currency: "YER" as const, unitPriceMinor: 5000, reason: "Agreed quote 2" },
        trackLot: true,
        requiresExpiry: true,
        minimumShelfLifeDays: 30,
        sources: [{ id: key(), requestId: req2.id, requestLineId: req2.lines[0].id, baseQuantity: "10" }],
      }],
    };
    await procurement.issuePurchaseOrder(adminActor, key(), order2);
    const portion2 = key();
    const rec2Res = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
      command: "receipt.post",
      operationKey: key(),
      document: {
        id: key(),
        version: 1,
        orderId: order2.id,
        orderVersion: 1,
        branchId: "clinic",
        supplierPartyId,
        actualArrivalDate: today(),
        lines: [{
          orderLineId: order2.lines[0].id,
          arrivedQuantity: "1",
          portions: [{ id: portion2, quantity: "1", disposition: "accepted", lotCode: "LOT-I0I3-02", expiryDate: "2099-12-31", locationId: storeId, damaged: false, reason: "Delivery 2" }],
        }],
      },
    }));
    expect(rec2Res.status).toBe(201);
    const invoice2Id = key();
    const invoice2LineId = key();
    const invoice2Valuation = valuationSnapshot({ purpose: "invoice_valuation", currency: "YER", amountMinor: 5000, rateToBase: "1", capturedAt: "2026-10-16T00:00:00Z", sourceRef: "INV-2026-002" });
    await procurement.recordSupplierInvoiceMatch(adminActor, key(), {
      id: invoice2Id,
      version: 1,
      orderId: order2.id,
      orderVersion: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER",
      invoiceNumber: "INV-2026-002",
      invoiceDate: "2026-10-16",
      missingNumberReason: null,
      shippingMinor: 0,
      discountMinor: 0,
      valuation: invoice2Valuation,
      lines: [{
        id: invoice2LineId,
        orderLineId: order2.lines[0].id,
        quantity: "1",
        price: { state: "known", currency: "YER", unitPriceMinor: 5000, reason: "Matched quote 2" },
        receiptAllocations: [{ id: key(), invoiceLineId: invoice2LineId, receiptLineId: portion2, baseQuantity: "10" }],
      }],
    });
    const inv2View = (await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order2.id}`))).json()).invoices[0];
    const post2Res = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice2Id, expectedVersion: inv2View.version, expectedDigest: inv2View.digest, reason: "Post invoice 2" },
    }));
    expect([200, 201]).toContain(post2Res.status);
    const post2 = await post2Res.json();
    const payable2Id = Number(post2.payableId);
    const inv2Posted = (await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order2.id}`))).json()).invoices[0];

    await expect(pool.query("UPDATE payables SET amount_minor = 1 WHERE id = $1", [payable2Id])).rejects.toThrow(/immutable/i);

    const cancel2Res = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.cancel",
      operationKey: key(),
      invoice: { invoiceId: invoice2Id, expectedVersion: inv2Posted.version, expectedDigest: inv2Posted.digest, reason: "Cancel unsettled posted invoice" },
    }));
    expect([200, 201]).toContain(cancel2Res.status);
    expect((await pool.query<{ amount_minor: string }>("SELECT amount_minor::text FROM payables WHERE id = $1", [payable2Id])).rows[0].amount_minor).toBe("5000");
    expect(await payableNetBalance(pool, payable2Id)).toBe("0");

    // 7b. Clean unreturned, posted, advance-settled invoice3 -> 409 invoice_payment_reversal_required
    const req3 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      requestedBy: doctorActor.userId,
      reason: "Third order for payment-reversal cancel guard check",
      proposedSupplierPartyId: supplierPartyId,
      value: { currency: "YER" as const, amountMinor: 4000 },
      lines: [{ id: key(), itemId, quantity: "1", conversion }],
    };
    await procurement.submitPurchaseRequest(doctorActor, key(), req3);
    await procurement.approvePurchaseRequest(adminActor, key(), {
      requestId: req3.id,
      version: 1,
      decisions: [{ lineId: req3.lines[0].id, quantity: "1", reason: "Approved request 3" }],
      valuation: valuationSnapshot({ purpose: "approval_estimate", currency: "YER", amountMinor: 4000, rateToBase: "1", capturedAt: "2026-10-17T00:00:00Z", sourceRef: "req-3" }),
    });
    const order3 = {
      id: key(),
      version: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER" as const,
      shippingMinor: 0,
      discountMinor: 0,
      lines: [{
        id: key(),
        itemId,
        kind: "stock" as const,
        quantity: "1",
        conversion,
        price: { state: "known" as const, currency: "YER" as const, unitPriceMinor: 4000, reason: "Agreed quote 3" },
        trackLot: true,
        requiresExpiry: true,
        minimumShelfLifeDays: 30,
        sources: [{ id: key(), requestId: req3.id, requestLineId: req3.lines[0].id, baseQuantity: "10" }],
      }],
    };
    await procurement.issuePurchaseOrder(adminActor, key(), order3);
    const portion3 = key();
    const rec3Res = await receivingPost(jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
      command: "receipt.post",
      operationKey: key(),
      document: {
        id: key(),
        version: 1,
        orderId: order3.id,
        orderVersion: 1,
        branchId: "clinic",
        supplierPartyId,
        actualArrivalDate: today(),
        lines: [{
          orderLineId: order3.lines[0].id,
          arrivedQuantity: "1",
          portions: [{ id: portion3, quantity: "1", disposition: "accepted", lotCode: "LOT-I0I3-03", expiryDate: "2099-12-31", locationId: storeId, damaged: false, reason: "Delivery 3" }],
        }],
      },
    }));
    expect(rec3Res.status).toBe(201);
    const invoice3Id = key();
    const invoice3LineId = key();
    const invoice3Valuation = valuationSnapshot({ purpose: "invoice_valuation", currency: "YER", amountMinor: 4000, rateToBase: "1", capturedAt: "2026-10-17T00:00:00Z", sourceRef: "INV-2026-003" });
    await procurement.recordSupplierInvoiceMatch(adminActor, key(), {
      id: invoice3Id,
      version: 1,
      orderId: order3.id,
      orderVersion: 1,
      branchId: "clinic",
      supplierPartyId,
      currency: "YER",
      invoiceNumber: "INV-2026-003",
      invoiceDate: "2026-10-17",
      missingNumberReason: null,
      shippingMinor: 0,
      discountMinor: 0,
      valuation: invoice3Valuation,
      lines: [{
        id: invoice3LineId,
        orderLineId: order3.lines[0].id,
        quantity: "1",
        price: { state: "known", currency: "YER", unitPriceMinor: 4000, reason: "Matched quote 3" },
        receiptAllocations: [{ id: key(), invoiceLineId: invoice3LineId, receiptLineId: portion3, baseQuantity: "10" }],
      }],
    });
    const inv3View = (await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order3.id}`))).json()).invoices[0];
    const post3Res = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.post",
      operationKey: key(),
      invoice: { invoiceId: invoice3Id, expectedVersion: inv3View.version, expectedDigest: inv3View.digest, reason: "Post invoice 3" },
    }));
    expect([200, 201]).toContain(post3Res.status);
    const payable3Id = Number((await post3Res.json()).payableId);
    const adv3Id = key();
    expect((await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.record",
      operationKey: key(),
      advance: { id: adv3Id, orderId: order3.id, amountMinor: 2000, currency: "YER", reason: "Deposit for order 3" },
    }))).status).toBe(201);
    expect((await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "supplier.advance.settle",
      operationKey: key(),
      settlement: { id: key(), advanceId: adv3Id, invoiceId: invoice3Id, amountMinor: 2000, reason: "Settle advance on invoice 3" },
    }))).status).toBe(201);
    const inv3Posted = (await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${order3.id}`))).json()).invoices[0];
    const beforeCancel3 = {
      payablesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count,
      payable3Net: await payableNetBalance(pool, payable3Id),
      adjustmentsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payable_adjustments")).rows[0].count,
    };
    const cancel3Res = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "invoice.cancel",
      operationKey: key(),
      invoice: { invoiceId: invoice3Id, expectedVersion: inv3Posted.version, expectedDigest: inv3Posted.digest, reason: "Must fail while advance is settled on unreturned invoice" },
    }));
    expect(cancel3Res.status).toBe(409);
    expect((await cancel3Res.json()).code).toBe("invoice_payment_reversal_required");
    expect({
      payablesCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count,
      payable3Net: await payableNetBalance(pool, payable3Id),
      adjustmentsCount: (await pool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payable_adjustments")).rows[0].count,
    }).toEqual(beforeCancel3);

    // 8. Historical opening balance import (known + unknown cost, expired rejected, idempotent + conflict 409)
    const importKey = `open-import-${key().slice(0, 8)}`;
    const importBatch = {
      id: key(),
      importKey,
      locationId: storeId,
      sourceLabel: "Legacy Excel Sheet",
      reason: "Initial historical migration balance",
      rows: [
        { itemId: openingItemId, quantity: "4", expiryDate: "2099-12-31", lotCode: "OPEN-KNOWN", unitCostMinor: 750 },
        { itemId: openingItemId, quantity: "3", expiryDate: "2099-12-31", lotCode: "OPEN-UNKNOWN", unitCostMinor: null },
        { itemId: openingItemId, quantity: "2", expiryDate: "2020-01-01", lotCode: "OPEN-EXPIRED", unitCostMinor: 500 },
      ],
    };
    const importRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "opening.import",
      operationKey: key(),
      importBatch,
    }));
    expect(importRes.status).toBe(201);
    expect(await importRes.json()).toMatchObject({ importedRows: 2, rejectedRows: 1, unknownPriceRows: 1, stockEffects: 2, cashEffects: 0, payableEffects: 0 });
    expect(await stockBalance(pool, openingItemId)).toBe("7.000");

    const { rows: importedRows } = await pool.query<{ cost_status: string; unit_cost_minor: string | null; lot_cost_status: string }>(
      `SELECT r.cost_status, r.unit_cost_minor::text, sl.cost_status AS lot_cost_status
         FROM inventory_opening_import_rows r
         JOIN stock_lots sl ON sl.id = r.lot_id
        WHERE r.batch_id = $1 AND r.status = 'imported'
        ORDER BY r.row_number`,
      [importBatch.id],
    );
    expect(importedRows).toEqual([
      { cost_status: "historical_known", unit_cost_minor: "750", lot_cost_status: "known" },
      { cost_status: "historical_unknown", unit_cost_minor: null, lot_cost_status: "missing" },
    ]);

    const replayImportRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "opening.import",
      operationKey: key(),
      importBatch,
    }));
    expect(replayImportRes.status).toBe(201);
    expect(await replayImportRes.json()).toMatchObject({ replayedImportKey: true, stockEffects: 0 });

    const conflictImportRes = await financePost(jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
      command: "opening.import",
      operationKey: key(),
      importBatch: { ...importBatch, id: key(), sourceLabel: "Conflicting Sheet" },
    }));
    expect(conflictImportRes.status).toBe(409);
    expect((await conflictImportRes.json()).code).toBe("duplicate_import_key");

    // 9. Backup & restore round-trip with exact supplier_invoice_number_claims reconstruction
    const backupClient = await pool.connect();
    let dump = "";
    try {
      await backupClient.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      for await (const line of db.backupSnapshotSqlLines(backupClient)) dump += line;
      await backupClient.query("ROLLBACK");
    } finally {
      backupClient.release();
    }
    expect(dump).toContain("-- supplier_invoice_number_claims: verified exact reconstruction from immutable invoice sources");
    const prepared = prepareBackupSql(dump);

    createdRestoreUrl = await createIsolatedDatabase("aqlan_inventory_i0_i3_restore");
    const restorePool = new Pool({ connectionString: createdRestoreUrl, ssl: false, max: 2 });
    try {
      await migrate(restorePool, { apply: true, files: await loadMigrationFiles() });
      await restorePool.query(prepared.sql);

      const compare = async (target: Queryable) => ({
        claims: (await target.query("SELECT duplicate_key, invoice_id, first_version FROM supplier_invoice_number_claims ORDER BY duplicate_key")).rows,
        stockItem1: await stockBalance(target, itemId),
        stockOpening: await stockBalance(target, openingItemId),
        payablesNet: (await target.query("SELECT p.id, (p.amount_minor + COALESCE((SELECT SUM(a.delta_minor) FROM payable_adjustments a WHERE a.payable_id = p.id), 0))::text AS net FROM payables p ORDER BY p.id")).rows,
        adjustments: (await target.query("SELECT payable_id, delta_minor::text, reason FROM payable_adjustments ORDER BY id")).rows,
        returns: (await target.query("SELECT credit_note, base_qty::text, credit_minor::text FROM supplier_invoice_returns ORDER BY id")).rows,
        advances: (await target.query("SELECT id, amount_minor::text FROM supplier_po_advances ORDER BY id")).rows,
        settlements: (await target.query("SELECT id, settled_minor::text FROM supplier_po_advance_settlements ORDER BY id")).rows,
      });
      expect(await compare(restorePool)).toEqual(await compare(pool));
    } finally {
      await restorePool.end();
    }

    // 10. Clinic reset protection: refuses when history exists, succeeds when all 36 tables are empty
    const backupFn = vi.fn(async () => ({ ok: true as const, backupId: "must-not-run" }));
    await expect(db.resetClinicData({ actor: adminSession.username, actorRole: "admin" }, backupFn))
      .rejects.toBeInstanceOf(ProtectedInventoryHistoryError);
    expect(backupFn).not.toHaveBeenCalled();

    createdEmptyResetUrl = await createIsolatedDatabase("aqlan_inventory_i0_i3_empty_reset");
    await db.resetPoolForTesting();
    vi.stubEnv("DATABASE_URL", createdEmptyResetUrl);
    vi.stubEnv("TEST_DATABASE_URL", createdEmptyResetUrl);
    await db.ensureSchema();
    expect(INVENTORY_PROTECTED_HISTORY_TABLES).toHaveLength(36);
    await db.getPool().query("INSERT INTO patients (patient_number, full_name) VALUES ('SYN-RESET-OK', 'Empty inventory reset check')");
    const emptyResetResult = await db.resetClinicData(
      { actor: "empty-reset-admin", actorRole: "admin" },
      async () => ({ ok: true as const, backupId: "empty-reset-backup" }),
    );
    expect(emptyResetResult.ok).toBe(true);
    expect((await db.getPool().query<{ count: number }>("SELECT COUNT(*)::int AS count FROM patients")).rows[0].count).toBe(0);
  });
});
