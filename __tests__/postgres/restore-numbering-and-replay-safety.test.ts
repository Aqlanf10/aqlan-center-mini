vi.mock("server-only", () => ({}));
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import type { SessionPayload } from "../../lib/auth";
import type { CustodyUsageInput } from "../../lib/inventory-domain/custody-store";
import { CLINIC_ZONE_FALLBACK } from "../../lib/clinicZone";
import { clinicDateString } from "../../lib/schedule";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import { patientNumberBackupSql } from "../../lib/patient-number-backup-sql";
import { PATIENT_NUMBERING_POLICY_SCHEMA_SQL } from "../../lib/patient-numbering-schema";
import {
  configurePatientNumbering,
  PatientNumberingError,
  readPatientNumbering,
  reconcilePatientNumberingPolicy,
} from "../../lib/patient-numbering";
import { createIndependentPgReservationBackend } from "../../lib/restore/numbering-pg-reservation";
import { reserveRestoredNumber } from "../../lib/restore/numbering-reservation";
import type { PrefixSnapshot } from "../../lib/patient-numbering-policy";
import { prepareBackupSql } from "../../lib/restore/sql.mjs";
import { toInputAmount } from "../../lib/money";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { answeringSimilarReview } from "./_similar-review";
import { adminClient, assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";

const auth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock("../../lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/session")>()),
  requireSession: async () => auth.session,
}));

assertRealPostgresUrl();
stubPostgresEnv();

const runTag = randomUUID().replaceAll("-", "").slice(0, 10);
const sourceDbName = `aqlan_rnrs_src_${runTag}`;
const restoredDbName = `aqlan_rnrs_dst_${runTag}`;
const policySrcDbName = `aqlan_rnrs_psrc_${runTag}`;
const policyDstDbName = `aqlan_rnrs_pdst_${runTag}`;
const authorityDbName = `aqlan_rnrs_auth_${runTag}`;

const sourceUrl = await createIsolatedDatabase(sourceDbName);
vi.stubEnv("DATABASE_URL", sourceUrl);
vi.stubEnv("TEST_DATABASE_URL", sourceUrl);

const db = await import("../../lib/db");
const procurement = await import("../../lib/inventory-domain/procurement-store");
const invoiceRevision = await import("../../lib/invoice-revision-db");
const { valuationSnapshot } = await import("../../lib/inventory-domain/procurement");
const { POST: setupPost } = await import("../../app/api/inventory/procurement/setup/route");
const { POST: procurementPost } = await import("../../app/api/inventory/procurement/route");
const { POST: receivingPost } = await import("../../app/api/inventory/procurement/receiving/route");
const { GET: financeGet, POST: financePost } = await import("../../app/api/inventory/suppliers/finance/route");
const { POST: paymentsPostRaw } = await import("../../app/api/payments/route");

const paymentsPost = (req: Request) => answeringSimilarReview(paymentsPostRaw, req);
const key = () => randomUUID();
const today = () => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
const numberSuffix = (docNumber: string): number => {
  const match = /-(\d+)$/.exec(docNumber);
  if (!match) throw new Error(`Unexpected document number format: ${docNumber}`);
  return Number(match[1]);
};

const jsonPost = (url: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });

async function withInventoryFlag<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const hadKey = Object.prototype.hasOwnProperty.call(process.env, "INVENTORY_INTEGRATION_ENABLED");
  const previous = process.env.INVENTORY_INTEGRATION_ENABLED;
  if (value === undefined) delete process.env.INVENTORY_INTEGRATION_ENABLED;
  else process.env.INVENTORY_INTEGRATION_ENABLED = value;
  try {
    return await fn();
  } finally {
    if (hadKey && previous !== undefined) process.env.INVENTORY_INTEGRATION_ENABLED = previous;
    else delete process.env.INVENTORY_INTEGRATION_ENABLED;
  }
}

async function dumpDatabaseSql(pool: { connect(): Promise<import("../../lib/db").DbClient> }): Promise<string> {
  const client = await pool.connect();
  let dump = "";
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    for await (const line of db.backupSnapshotSqlLines(client)) dump += line;
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
  return dump;
}

const createdDbNames: string[] = [sourceDbName];

async function createTrackedDb(name: string): Promise<string> {
  const url = await createIsolatedDatabase(name);
  createdDbNames.push(name);
  return url;
}

async function switchAppDatabase(url: string): Promise<void> {
  await db.resetPoolForTesting();
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("TEST_DATABASE_URL", url);
  process.env.DATABASE_URL = url;
  process.env.TEST_DATABASE_URL = url;
  await db.ensureSchema();
}

beforeAll(async () => {
  await db.ensureSchema();
});

beforeEach(() => {
  delete process.env.INVENTORY_INTEGRATION_ENABLED;
});

afterAll(async () => {
  delete process.env.INVENTORY_INTEGRATION_ENABLED;
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
  const admin = adminClient("postgres");
  await admin.connect();
  try {
    for (const dbName of createdDbNames) {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
});

describe.sequential("Restore numbering protection (0103/0104 equivalents) & post-restore command replay safety (0086 equivalent)", () => {
  it("protects patient numbers (including high-water gaps), invoice numbers, receipt numbers, voucher numbers, and supplier document/credit-note numbers from reuse after backup/restore, AND prevents re-execution of restored historical commands", async () => {
    const srcPool = db.getPool();
    const doctorPartyId = (
      await srcPool.query<{ id: number }>(
        "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-RNRS Doctor', 'doctor', TRUE) RETURNING id",
      )
    ).rows[0].id;
    const supplierPartyId = (
      await srcPool.query<{ id: number }>(
        "INSERT INTO parties (name, kind, is_active) VALUES ('SYN-RNRS Supplier', 'supplier', TRUE) RETURNING id",
      )
    ).rows[0].id;

    const adminSession = await purchaseTestSession(`syn-rnrs-admin-${key()}`, "admin");
    const doctorSession = await purchaseTestSession(`syn-rnrs-doctor-${key()}`, "doctor");
    const receptionSession = await purchaseTestSession(`syn-rnrs-reception-${key()}`, "reception");
    await srcPool.query("UPDATE users SET permissions = $2 WHERE id = $1", [
      receptionSession.userId,
      JSON.stringify({ canViewInventory: true, canManageInventory: true, canRecordInventoryMovements: true }),
    ]);
    await srcPool.query("UPDATE users SET party_id = $2 WHERE id = $1", [doctorSession.userId, doctorPartyId]);

    const doctorActor = { userId: doctorSession.userId, username: doctorSession.username, role: doctorSession.role };

    // Open cashier shift on source DB
    await db.openShift({ openedBy: adminSession.username, opening: { YER: 300000, SAR: 0, USD: 0 } });

    // 1. Issue patients, then burn a rolled-back patient_number_seq high-water gap (7002..7005)
    const p1 = await db.createPatient({
      fullName: "SYN-RNRS Patient 1",
      phone: "771000001",
      altPhone: null,
      gender: "male",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });
    const p2 = await db.createPatient({
      fullName: "SYN-RNRS Patient 2",
      phone: "771000002",
      altPhone: null,
      gender: "female",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(p1.patientNumber).toBe("P-07000");
    expect(p2.patientNumber).toBe("P-07001");

    const gapClient = await srcPool.connect();
    try {
      await gapClient.query("BEGIN");
      let lastBurned = "";
      for (let i = 0; i < 4; i += 1) {
        lastBurned = (await gapClient.query<{ n: string }>("SELECT nextval('patient_number_seq')::text AS n")).rows[0].n;
      }
      expect(lastBurned).toBe("7005");
      await gapClient.query("ROLLBACK");
    } finally {
      gapClient.release();
    }

    // 2. Issue invoices, payments (with idempotency key), invoice revision (with idempotency key), and vouchers
    const inv1 = await db.createInvoice({
      patientId: p1.id,
      baseCurrency: "YER",
      discountMinor: 0,
      note: "Source invoice 1",
      createdBy: adminSession.username,
      items: [{ serviceId: null, doctorId: null, description: "Consultation", quantity: 1, unitPriceMinor: 20000 }],
    });
    const inv2 = await db.createInvoice({
      patientId: p2.id,
      baseCurrency: "YER",
      discountMinor: 0,
      note: "Source invoice 2",
      createdBy: adminSession.username,
      items: [{ serviceId: null, doctorId: null, description: "Scaling", quantity: 1, unitPriceMinor: 15000 }],
    });
    if (!inv1 || !inv2) throw new Error("Expected source invoices");
    expect(inv1.invoiceNumber).toMatch(/^INV-\d{5,}$/);
    expect(numberSuffix(inv2.invoiceNumber)).toBe(numberSuffix(inv1.invoiceNumber) + 1);

    auth.session = adminSession;
    const payIdemKey = `rnrs-pay-${key().slice(0, 12)}`;
    const payPayload = {
      patientId: p1.id,
      invoiceId: inv1.id,
      amount: "10000",
      currency: "YER",
      method: "cash",
    };
    const payRes = await paymentsPost(
      jsonPost("http://test.invalid/api/payments", payPayload, { "idempotency-key": payIdemKey }),
    );
    expect(payRes.status).toBe(201);
    const payment1 = await payRes.json();
    expect(payment1.receiptNumber).toMatch(/^R-\d{5,}$/);

    const exp1 = await db.recordExpense({
      category: "other",
      partyId: null,
      payeeText: "Source Clinic Supply",
      amountMinor: 2500,
      currency: "YER",
      baseCurrency: "YER",
      exchangeRate: 1,
      payableId: null,
      note: "Source voucher 1",
      createdBy: adminSession.username,
    });
    expect(exp1.expense?.voucherNumber).toMatch(/^V-\d{5,}$/);
    const exp1VoucherNumber = exp1.expense!.voucherNumber;

    // Invoice revision (creates corrected replacement with durable idempotency_key)
    const revView = await invoiceRevision.readInvoiceRevision(inv2.id, adminSession);
    const invRevKey = `rnrs-invrev-${key().slice(0, 12)}`;
    const invRevInput = {
      idempotencyKey: invRevKey,
      expectedSourceHash: revView.sourceHash,
      reason: "Adjust documented fee before backup",
      lines: revView.invoice.items.map((item) => ({
        itemId: item.id,
        quantity: 1,
        unitPrice: toInputAmount(18000, "YER"),
      })),
      discount: "0",
      discountReason: null,
      repaymentTerms: { mode: "installments" as const, installments: [{ dueDate: "2026-12-30", kind: "installment" as const, amountMinor: 18000 }] },
      expectedRemainingMinor: 18000,
    };
    const revResult = await invoiceRevision.reviseInvoice(inv2.id, invRevInput, adminSession);
    if (!("corrected" in revResult) || !revResult.corrected) {
      throw new Error("Expected corrected invoice from reviseInvoice");
    }
    const correctedInvoice = revResult.corrected;
    expect(revResult.replayed).toBe(false);
    expect(numberSuffix(correctedInvoice.invoiceNumber)).toBe(numberSuffix(inv2.invoiceNumber) + 1);

    // 3. Record owner_clinician_binding_runs (0169 append-only idempotency run)
    const bindingRunId = key();
    const bindingIdemKey = `rnrs-bind-${key().slice(0, 16)}`;
    const bindingDigest = createHash("sha256").update("bind:owner:doctor").digest("hex");
    await srcPool.query(
      `INSERT INTO owner_clinician_binding_runs (
         id, owner_user_id, idempotency_key, intent_digest, action,
         clinician_party_id_before, clinician_party_id_after, reason, response
       ) VALUES ($1, $2, $3, $4, 'bind', NULL, $5, 'Verified owner self-clinician bind', $6::jsonb)`,
      [
        bindingRunId,
        adminSession.userId,
        bindingIdemKey,
        bindingDigest,
        doctorPartyId,
        JSON.stringify({ ok: true, action: "bind", clinicianPartyId: doctorPartyId }),
      ],
    );

    // 4. Execute full inventory procurement -> receiving -> custody -> supplier invoice -> partial return -> advance & settlement -> opening import
    let opReqKey!: string;
    let reqDoc!: Parameters<typeof procurement.submitPurchaseRequest>[2];
    let opReceiptKey!: string;
    let receiptDoc!: Parameters<typeof procurement.postInspectedReceipt>[2];
    let opConsumeKey!: string;
    let usageInput!: CustodyUsageInput;
    let opPostInvKey!: string;
    let postInvInput!: { invoiceId: string; expectedVersion: number; expectedDigest: string; reason: string };
    let postedPayableId!: number;
    let opReturnKey!: string;
    let returnInvInput!: {
      invoiceId: string;
      expectedVersion: number;
      expectedDigest: string;
      reason: string;
      returnLine: { invoiceLineId: string; receiptLineId: string; quantity: string; creditNote: string; creditMinor: number };
    };
    let returnedMovementId!: number;
    let returnedAdjustmentId!: number;
    let opAdvKey!: string;
    let advanceInput!: { id: string; orderId: string; amountMinor: number; currency: "YER"; reason: string };
    let advanceExpenseId!: number;
    let advanceVoucherNumber!: string;
    let opSettleKey!: string;
    let settleInput!: { id: string; advanceId: string; invoiceId: string; amountMinor: number; reason: string };
    let settleAllocationId!: number;
    let opImportKey!: string;
    let importBatchInput!: {
      id: string;
      importKey: string;
      locationId: string;
      sourceLabel: string;
      reason: string;
      rows: { itemId: number; quantity: string; expiryDate: string; lotCode: string; unitCostMinor: number | null }[];
    };
    let orderId!: string;
    let orderLineId!: string;
    let portionId!: string;
    let invoiceId!: string;
    let invoiceLineId!: string;
    let itemId!: number;
    let openingItemId!: number;
    let storeId!: string;
    let custodyId!: string;
    let transitId!: string;

    await withInventoryFlag("true", async () => {
      auth.session = adminSession;
      itemId = Number(
        (
          await (
            await setupPost(
              jsonPost("http://test.invalid/api/inventory/procurement/setup", {
                operationKey: key(),
                input: {
                  action: "item.create",
                  name: `SYN-RNRS Brackets ${key().slice(0, 8)}`,
                  category: "other",
                  baseUnit: "piece",
                  basePrecision: 3,
                  minLevel: "5",
                  note: "Replay safety item",
                  reason: "Initial setup",
                },
              }),
            )
          ).json()
        ).id,
      );
      openingItemId = Number(
        (
          await (
            await setupPost(
              jsonPost("http://test.invalid/api/inventory/procurement/setup", {
                operationKey: key(),
                input: {
                  action: "item.create",
                  name: `SYN-RNRS Opening ${key().slice(0, 8)}`,
                  category: "other",
                  baseUnit: "piece",
                  basePrecision: 3,
                  minLevel: "2",
                  note: "Opening replay item",
                  reason: "Initial opening setup",
                },
              }),
            )
          ).json()
        ).id,
      );
      expect(
        (
          await setupPost(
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
                reason: "Box of 10",
              },
            }),
          )
        ).status,
      ).toBe(201);

      storeId = `store-rnrs-${key().slice(0, 8)}`;
      custodyId = `custody-rnrs-${key().slice(0, 8)}`;
      transitId = `transit-rnrs-${key().slice(0, 8)}`;
      for (const [id, label, kind, owner] of [
        [storeId, "Main Store", "store", null],
        [custodyId, "Doctor Custody", "custody", doctorPartyId],
        [transitId, "Transit", "transit", null],
      ] as const) {
        expect(
          (
            await setupPost(
              jsonPost("http://test.invalid/api/inventory/procurement/setup", {
                operationKey: key(),
                input: { action: "location.create", id, label, kind, doctorPartyId: owner, reason: "Locations" },
              }),
            )
          ).status,
        ).toBe(201);
      }
      expect(
        (
          await setupPost(
            jsonPost("http://test.invalid/api/inventory/procurement/setup", {
              operationKey: key(),
              input: { action: "policy.revise", expectedVersion: 0, limitMinor: 500000, reason: "Policy" },
            }),
          )
        ).status,
      ).toBe(201);

      const conversion = {
        itemId,
        version: 2,
        enteredUnit: "box",
        baseUnit: "piece",
        baseUnitsPerEnteredUnit: "10",
        enteredPrecision: 3,
        basePrecision: 3,
      };

      const reqId = key();
      const reqLineId = key();
      opReqKey = key();
      reqDoc = {
        id: reqId,
        version: 1,
        branchId: "clinic",
        requestedBy: doctorSession.userId,
        reason: "Order brackets before backup",
        proposedSupplierPartyId: supplierPartyId,
        value: null,
        lines: [{ id: reqLineId, itemId, quantity: "2", conversion }],
      };
      auth.session = doctorSession;
      expect((await procurementPost(jsonPost("http://test.invalid/api/inventory/procurement", {
        command: "request.submit", operationKey: key(),
        document: {...reqDoc, value:{currency:"YER",amountMinor:20000}},
      }))).status).toBe(403);
      expect((await srcPool.query("SELECT id FROM purchase_requests WHERE id=$1",[reqId])).rows).toHaveLength(0);
      expect(
        (
          await procurementPost(
            jsonPost("http://test.invalid/api/inventory/procurement", {
              command: "request.submit",
              operationKey: opReqKey,
              document: reqDoc,
            }),
          )
        ).status,
      ).toBe(201);

      auth.session = adminSession;
      const reviseRes = await procurementPost(jsonPost("http://test.invalid/api/inventory/procurement", {
        command: "request.revise", operationKey: key(),
        revision: { requestId: reqId, expectedVersion: 1, value:{currency:"YER",amountMinor:20000}, reason:"Authorized supplier estimate before backup" },
      }));
      expect(reviseRes.status).toBe(201);
      expect(await reviseRes.json()).toMatchObject({id:reqId,version:2});
      expect(
        (
          await procurementPost(
            jsonPost("http://test.invalid/api/inventory/procurement", {
              command: "request.approve",
              operationKey: key(),
              approval: {
                requestId: reqId,
                version: 2,
                decisions: [{ lineId: reqLineId, quantity: "2", reason: "Approved" }],
                valuation: valuationSnapshot({
                  purpose: "approval_estimate",
                  currency: "YER",
                  amountMinor: 20000,
                  rateToBase: "1",
                  capturedAt: "2026-10-20T00:00:00Z",
                  sourceRef: "rnrs-req-1",
                }),
              },
            }),
          )
        ).status,
      ).toBe(200);

      orderId = key();
      orderLineId = key();
      expect(
        (
          await procurementPost(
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
                    quantity: "2",
                    conversion,
                    price: { state: "known", currency: "YER", unitPriceMinor: 10000, reason: "Agreed quote" },
                    trackLot: true,
                    requiresExpiry: true,
                    minimumShelfLifeDays: 30,
                    sources: [{ id: key(), requestId: reqId, requestLineId: reqLineId, baseQuantity: "20" }],
                  },
                ],
              },
            }),
          )
        ).status,
      ).toBe(201);

      auth.session = receptionSession;
      portionId = key();
      opReceiptKey = key();
      receiptDoc = {
        id: key(),
        version: 1,
        orderId,
        orderVersion: 1,
        branchId: "clinic",
        supplierPartyId,
        actualArrivalDate: today(),
        lines: [
          {
            orderLineId,
            arrivedQuantity: "2",
            portions: [
              {
                id: portionId,
                quantity: "2",
                disposition: "accepted",
                lotCode: "LOT-RNRS-01",
                expiryDate: "2099-12-31",
                locationId: storeId,
                damaged: false,
                reason: "Accepted delivery",
              },
            ],
          },
        ],
      };
      expect(
        (
          await receivingPost(
            jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
              command: "receipt.post",
              operationKey: opReceiptKey,
              document: receiptDoc,
            }),
          )
        ).status,
      ).toBe(201);

      const lotId = (
        await srcPool.query<{ id: string }>("SELECT id FROM stock_lots WHERE receipt_line_id = $1", [portionId])
      ).rows[0].id;

      // Custody dispatch + ack + consume
      auth.session = adminSession;
      const transferId = key();
      const transferLineId = key();
      expect(
        (
          await procurementPost(
            jsonPost("http://test.invalid/api/inventory/procurement", {
              command: "custody.dispatch",
              operationKey: key(),
              transfer: {
                id: transferId,
                fromLocationId: storeId,
                toLocationId: custodyId,
                transitLocationId: transitId,
                reason: "Dispatch 6 pcs",
                lines: [{ id: transferLineId, lotId, quantity: "6" }],
              },
            }),
          )
        ).status,
      ).toBe(201);

      auth.session = doctorSession;
      expect(
        (
          await procurementPost(
            jsonPost("http://test.invalid/api/inventory/procurement", {
              command: "custody.acknowledge",
              operationKey: key(),
              acknowledgement: {
                id: key(),
                transferId,
                reason: "Doctor accepted",
                lines: [{ lineId: transferLineId, acceptedQuantity: "6", returnedQuantity: "0" }],
              },
            }),
          )
        ).status,
      ).toBe(201);

      opConsumeKey = key();
      usageInput = {
        id: key(),
        usageKey: `rnrs-usage-${key()}`,
        locationId: custodyId,
        lotId,
        kind: "consumed",
        quantity: "2",
        reason: "Consumed before backup",
      };
      const consumeRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.consume",
          operationKey: opConsumeKey,
          usage: usageInput,
        }),
      );
      expect(consumeRes.status).toBe(201);

      // Supplier invoice match + post
      auth.session = adminSession;
      invoiceId = key();
      invoiceLineId = key();
      const invVal = valuationSnapshot({
        purpose: "invoice_valuation",
        currency: "YER",
        amountMinor: 20000,
        rateToBase: "1",
        capturedAt: "2026-10-20T00:00:00Z",
        sourceRef: "INV-SUP-RNRS-001",
      });
      expect(
        (
          await procurementPost(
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
                invoiceNumber: "INV-SUP-RNRS-001",
                invoiceDate: "2026-10-20",
                missingNumberReason: null,
                shippingMinor: 0,
                discountMinor: 0,
                valuation: invVal,
                lines: [
                  {
                    id: invoiceLineId,
                    orderLineId,
                    quantity: "2",
                    price: { state: "known", currency: "YER", unitPriceMinor: 10000, reason: "Matched" },
                    receiptAllocations: [{ id: key(), invoiceLineId, receiptLineId: portionId, baseQuantity: "20" }],
                  },
                ],
              },
            }),
          )
        ).status,
      ).toBe(201);

      const finView = (
        await (await financeGet(new Request(`http://test.invalid/api/inventory/suppliers/finance?orderId=${orderId}`))).json()
      ).invoices[0];
      opPostInvKey = key();
      postInvInput = {
        invoiceId,
        expectedVersion: finView.version,
        expectedDigest: finView.digest,
        reason: "Post matched supplier invoice",
      };
      const postRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: opPostInvKey,
          invoice: postInvInput,
        }),
      );
      expect(postRes.status).toBe(200);
      postedPayableId = Number((await postRes.json()).payableId);

      // Partial return with credit note CN-RNRS-001
      opReturnKey = key();
      returnInvInput = {
        invoiceId,
        expectedVersion: finView.version,
        expectedDigest: finView.digest,
        reason: "Partial return before backup",
        returnLine: {
          invoiceLineId,
          receiptLineId: portionId,
          quantity: "4",
          creditNote: "CN-RNRS-001",
          creditMinor: 4000,
        },
      };
      const retRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.return",
          operationKey: opReturnKey,
          invoice: returnInvInput,
        }),
      );
      expect(retRes.status).toBe(201);
      const retBody = await retRes.json();
      returnedMovementId = Number(retBody.movementId);
      returnedAdjustmentId = Number(retBody.adjustmentId);

      // Supplier advance (V-00002) & settlement
      opAdvKey = key();
      advanceInput = {
        id: key(),
        orderId,
        amountMinor: 5000,
        currency: "YER",
        reason: "PO advance before backup",
      };
      const advRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.record",
          operationKey: opAdvKey,
          advance: advanceInput,
        }),
      );
      expect(advRes.status).toBe(201);
      const advBody = await advRes.json();
      expect(numberSuffix(advBody.voucherNumber)).toBe(numberSuffix(exp1VoucherNumber) + 1);
      advanceVoucherNumber = advBody.voucherNumber;
      advanceExpenseId = Number(advBody.expenseId);

      opSettleKey = key();
      settleInput = {
        id: key(),
        advanceId: advanceInput.id,
        invoiceId,
        amountMinor: 5000,
        reason: "Settle PO advance before backup",
      };
      const settleRes = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.settle",
          operationKey: opSettleKey,
          settlement: settleInput,
        }),
      );
      expect(settleRes.status).toBe(201);
      settleAllocationId = Number((await settleRes.json()).allocationId);

      // Opening balance import
      opImportKey = key();
      importBatchInput = {
        id: key(),
        importKey: `rnrs-open-${key().slice(0, 8)}`,
        locationId: storeId,
        sourceLabel: "Pre-Backup Opening Sheet",
        reason: "Opening balance before backup",
        rows: [
          { itemId: openingItemId, quantity: "5", expiryDate: "2099-12-31", lotCode: "RNRS-OPEN-1", unitCostMinor: 600 },
        ],
      };
      expect(
        (
          await financePost(
            jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
              command: "opening.import",
              operationKey: opImportKey,
              importBatch: importBatchInput,
            }),
          )
        ).status,
      ).toBe(201);
    });

    // 5. Take canonical SQL backup and restore into a brand-new isolated database
    const dumpSql = await dumpDatabaseSql(srcPool);
    expect(dumpSql).toContain("-- supplier_invoice_number_claims: verified exact reconstruction from immutable invoice sources");
    expect(dumpSql).toContain("ALTER SEQUENCE public.patient_number_seq RESTART WITH 7005;");
    const prepared = prepareBackupSql(dumpSql);

    const restoredUrl = await createTrackedDb(restoredDbName);
    const rawRestoredPool = new Pool({ connectionString: restoredUrl, ssl: false, max: 2 });
    try {
      await migrate(rawRestoredPool, { apply: true, files: await loadMigrationFiles() });
      await rawRestoredPool.query(prepared.sql);

      // Even BEFORE ensureSchema(), patient_number_seq already preserved high-water 7005 (including rolled-back gap).
      const seqBeforeBoot = (
        await rawRestoredPool.query<{ last_value: string; is_called: boolean }>(
          "SELECT last_value::text, is_called FROM public.patient_number_seq",
        )
      ).rows[0];
      expect(seqBeforeBoot).toEqual({ last_value: "7005", is_called: true });

      // Monotonic guard: replaying an older/lower patientNumberBackupSql(7000, true) CANNOT regress patient_number_seq!
      await rawRestoredPool.query(patientNumberBackupSql("7000", true));
      const seqAfterLowerReplay = (
        await rawRestoredPool.query<{ last_value: string; is_called: boolean }>(
          "SELECT last_value::text, is_called FROM public.patient_number_seq",
        )
      ).rows[0];
      expect(seqAfterLowerReplay).toEqual({ last_value: "7005", is_called: true });

      // Replaying the backup SQL onto a non-empty target fails atomically (23505 on standard schema without policy table).
      await expect(rawRestoredPool.query(prepared.sql)).rejects.toMatchObject({ code: "23505" });
    } finally {
      await rawRestoredPool.end();
    }

    // Switch application runtime onto the restored DB (runs ensureSchema() startup sync).
    await switchAppDatabase(restoredUrl);
    const dstPool = db.getPool();

    const replayStateSnapshot = async () => ({
      inventoryMovements: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM inventory_movements")).rows[0].count,
      itemStock: (
        await dstPool.query<{ balance: string }>(
          "SELECT COALESCE(SUM(CASE WHEN kind = 'out' THEN -qty ELSE qty END), 0)::text AS balance FROM inventory_movements WHERE item_id = $1",
          [itemId],
        )
      ).rows[0].balance,
      openingStock: (
        await dstPool.query<{ balance: string }>(
          "SELECT COALESCE(SUM(CASE WHEN kind = 'out' THEN -qty ELSE qty END), 0)::text AS balance FROM inventory_movements WHERE item_id = $1",
          [openingItemId],
        )
      ).rows[0].balance,
      payables: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payables")).rows[0].count,
      payableAdjustments: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payable_adjustments")).rows[0].count,
      expenses: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM expenses")).rows[0].count,
      allocations: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM expense_payable_allocations")).rows[0].count,
      payments: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM payments")).rows[0].count,
      invoices: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM invoices")).rows[0].count,
      invoiceCorrections: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM invoice_corrections")).rows[0].count,
      supplierInvoicePostings: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_postings")).rows[0].count,
      supplierInvoiceReturns: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_invoice_returns")).rows[0].count,
      supplierPoAdvances: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_po_advances")).rows[0].count,
      supplierPoAdvanceSettlements: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM supplier_po_advance_settlements")).rows[0].count,
      custodyUsageEvents: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM custody_usage_events")).rows[0].count,
      openingBatches: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM inventory_opening_import_batches")).rows[0].count,
      ownerBindingRuns: (await dstPool.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM owner_clinician_binding_runs")).rows[0].count,
    });
    const beforeReplay = await replayStateSnapshot();

    // 6. POST-RESTORE REPLAY SAFETY (0086 functional equivalent + payments + invoice revisions + owner_clinician_binding_runs)
    await withInventoryFlag("true", async () => {
      // 6a. Replay inventory_operations (request.submit) -> same outcome, conflicting payload -> 409
      auth.session = doctorSession;
      const reqReplay = await procurement.submitPurchaseRequest(doctorActor, opReqKey, reqDoc);
      expect(reqReplay).toMatchObject({ id: reqDoc.id, status: "submitted", replayed: true });
      const reqConflict = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "request.submit",
          operationKey: opReqKey,
          document: { ...reqDoc, reason: "Conflicting replay reason after restore" },
        }),
      );
      expect(reqConflict.status).toBe(409);
      expect(await reqConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      // 6b. Replay operational receipt -> same outcome, conflicting payload -> 409
      auth.session = receptionSession;
      const recReplay = await receivingPost(
        jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
          command: "receipt.post",
          operationKey: opReceiptKey,
          document: receiptDoc,
        }),
      );
      expect(recReplay.status).toBe(201);
      expect(await recReplay.json()).toMatchObject({ id: receiptDoc.id, status: "posted", replayed: true });
      const recConflict = await receivingPost(
        jsonPost("http://test.invalid/api/inventory/procurement/receiving", {
          command: "receipt.post",
          operationKey: opReceiptKey,
          document: { ...receiptDoc, actualArrivalDate: "2026-01-01" },
        }),
      );
      expect(recConflict.status).toBe(409);
      expect(await recConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      // 6c. Replay custody consume -> same outcome, conflicting payload -> 409
      auth.session = doctorSession;
      const consumeReplay = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.consume",
          operationKey: opConsumeKey,
          usage: usageInput,
        }),
      );
      expect(consumeReplay.status).toBe(201);
      expect(await consumeReplay.json()).toMatchObject({ id: usageInput.id, replayed: true });
      const consumeConflict = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "custody.consume",
          operationKey: opConsumeKey,
          usage: { ...usageInput, quantity: "3" },
        }),
      );
      expect(consumeConflict.status).toBe(409);
      expect(await consumeConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      // 6d. Replay posted supplier invoice (same key, brand-new key, AND conflicting same key)
      auth.session = adminSession;
      const invReplaySameKey = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: opPostInvKey,
          invoice: postInvInput,
        }),
      );
      expect(invReplaySameKey.status).toBe(200);
      expect(await invReplaySameKey.json()).toMatchObject({ invoiceId, payableId: postedPayableId, status: "posted", replayed: true });

      const invReplayNewKey = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: key(),
          invoice: { ...postInvInput, reason: "Post-restore duplicate attempt with fresh key" },
        }),
      );
      expect(invReplayNewKey.status).toBe(200);
      expect(await invReplayNewKey.json()).toMatchObject({
        invoiceId,
        payableId: postedPayableId,
        status: "posted",
        payableEffects: 0,
        stockEffects: 0,
        cashEffects: 0,
      });

      const invConflict = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.post",
          operationKey: opPostInvKey,
          invoice: { ...postInvInput, reason: "Conflicting post-restore reason" },
        }),
      );
      expect(invConflict.status).toBe(409);
      expect(await invConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      // 6e. Replay partial supplier return (same key -> stored movement/adjustment; conflicting key -> 409)
      const retReplay = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.return",
          operationKey: opReturnKey,
          invoice: returnInvInput,
        }),
      );
      expect(retReplay.status).toBe(201);
      expect(await retReplay.json()).toMatchObject({
        movementId: returnedMovementId,
        adjustmentId: returnedAdjustmentId,
        replayed: true,
      });

      // Reusing the already-recorded supplier credit note CN-RNRS-001 (case-insensitive) with a new key -> 409 duplicate_credit_note!
      const dupCreditNote = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "invoice.return",
          operationKey: key(),
          invoice: {
            ...returnInvInput,
            reason: "Attempt duplicate credit note after restore",
            returnLine: { ...returnInvInput.returnLine, quantity: "1", creditNote: "cn-rnrs-001", creditMinor: 1000 },
          },
        }),
      );
      expect(dupCreditNote.status).toBe(409);
      expect(await dupCreditNote.json()).toMatchObject({ code: "duplicate_credit_note" });

      // 6f. Replay supplier PO advance & settlement (same key -> stored; conflicting same key -> 409)
      const advReplay = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.record",
          operationKey: opAdvKey,
          advance: advanceInput,
        }),
      );
      expect(advReplay.status).toBe(201);
      expect(await advReplay.json()).toMatchObject({ id: advanceInput.id, expenseId: advanceExpenseId, replayed: true });
      const advConflict = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.record",
          operationKey: opAdvKey,
          advance: { ...advanceInput, amountMinor: 6000 },
        }),
      );
      expect(advConflict.status).toBe(409);
      expect(await advConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      const settleReplay = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.settle",
          operationKey: opSettleKey,
          settlement: settleInput,
        }),
      );
      expect(settleReplay.status).toBe(201);
      expect(await settleReplay.json()).toMatchObject({ id: settleInput.id, allocationId: settleAllocationId, replayed: true });
      const settleConflict = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "supplier.advance.settle",
          operationKey: opSettleKey,
          settlement: { ...settleInput, amountMinor: 1000 },
        }),
      );
      expect(settleConflict.status).toBe(409);
      expect(await settleConflict.json()).toMatchObject({ code: "idempotency_conflict" });

      // 6g. Replay opening balance import (same op key, fresh op key with same importKey, and conflicting importKey -> 409)
      const importSameKey = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "opening.import",
          operationKey: opImportKey,
          importBatch: importBatchInput,
        }),
      );
      expect(importSameKey.status).toBe(201);
      expect(await importSameKey.json()).toMatchObject({ id: importBatchInput.id, replayed: true });

      const importNewOpKey = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "opening.import",
          operationKey: key(),
          importBatch: importBatchInput,
        }),
      );
      expect(importNewOpKey.status).toBe(201);
      expect(await importNewOpKey.json()).toMatchObject({ id: importBatchInput.id, replayedImportKey: true, stockEffects: 0 });

      const importConflict = await financePost(
        jsonPost("http://test.invalid/api/inventory/suppliers/finance", {
          command: "opening.import",
          operationKey: key(),
          importBatch: { ...importBatchInput, id: key(), sourceLabel: "Conflicting Post-Restore Sheet" },
        }),
      );
      expect(importConflict.status).toBe(409);
      expect(await importConflict.json()).toMatchObject({ code: "duplicate_import_key" });

      // 6h. Supplier invoice document number protection: reconstructed supplier_invoice_number_claims rejects reuse of INV-SUP-RNRS-001!
      const dupSupplierDocRes = await procurementPost(
        jsonPost("http://test.invalid/api/inventory/procurement", {
          command: "invoice.match",
          operationKey: key(),
          document: {
            id: key(),
            version: 1,
            orderId,
            orderVersion: 1,
            branchId: "clinic",
            supplierPartyId,
            currency: "YER",
            invoiceNumber: "INV-SUP-RNRS-001",
            invoiceDate: "2026-10-21",
            missingNumberReason: null,
            shippingMinor: 0,
            discountMinor: 0,
            valuation: valuationSnapshot({
              purpose: "invoice_valuation",
              currency: "YER",
              amountMinor: 20000,
              rateToBase: "1",
              capturedAt: "2026-10-21T00:00:00Z",
              sourceRef: "INV-SUP-RNRS-001",
            }),
            lines: [
              {
                id: key(),
                orderLineId,
                quantity: "2",
                price: { state: "known", currency: "YER", unitPriceMinor: 10000, reason: "Duplicate invoice number" },
                receiptAllocations: [],
              },
            ],
          },
        }),
      );
      expect(dupSupplierDocRes.status).toBe(409);
    });

    // 6i. Payment idempotency replay & conflict (payments.idempotency_key + idempotency_request_hash)
    auth.session = adminSession;
    const payReplayRes = await paymentsPost(
      jsonPost("http://test.invalid/api/payments", payPayload, { "idempotency-key": payIdemKey }),
    );
    expect(payReplayRes.status).toBe(200);
    expect(await payReplayRes.json()).toMatchObject({ id: payment1.id, receiptNumber: payment1.receiptNumber });

    const payConflictRes = await paymentsPost(
      jsonPost("http://test.invalid/api/payments", { ...payPayload, amount: "10001" }, { "idempotency-key": payIdemKey }),
    );
    expect(payConflictRes.status).toBe(409);

    // 6j. Invoice revision replay & conflict (invoice_corrections.idempotency_key + request_hash)
    const revReplay = await invoiceRevision.reviseInvoice(inv2.id, invRevInput, adminSession);
    expect(revReplay).toMatchObject({
      replayed: true,
      corrected: { id: correctedInvoice.id, invoiceNumber: correctedInvoice.invoiceNumber },
    });
    await expect(
      invoiceRevision.reviseInvoice(inv2.id, { ...invRevInput, reason: "Conflicting post-restore correction" }, adminSession),
    ).rejects.toMatchObject({ code: "conflict" });

    // 6k. owner_clinician_binding_runs (0169): restored row blocks duplicate idempotency_key (23505) and UPDATE/DELETE (append-only)
    await expect(
      dstPool.query(
        `INSERT INTO owner_clinician_binding_runs (
           id, owner_user_id, idempotency_key, intent_digest, action, reason, response
         ) VALUES ($1, $2, $3, $4, 'bind', 'Duplicate key after restore', '{}'::jsonb)`,
        [key(), adminSession.userId, bindingIdemKey, bindingDigest],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      dstPool.query("UPDATE owner_clinician_binding_runs SET reason = 'Tampered' WHERE id = $1", [bindingRunId]),
    ).rejects.toThrow(/append-only/i);
    await expect(
      dstPool.query("DELETE FROM owner_clinician_binding_runs WHERE id = $1", [bindingRunId]),
    ).rejects.toThrow(/append-only/i);

    // Confirm ZERO duplicate side effects across the entire restored database!
    expect(await replayStateSnapshot()).toEqual(beforeReplay);

    // 7. Issue brand-new post-restore documents -> EVERY sequence advances strictly forward without reusing any historical number!
    const postRestorePatient = await db.createPatient({
      fullName: "SYN-RNRS Post-Restore Patient",
      phone: "771000099",
      altPhone: null,
      gender: "male",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(postRestorePatient.patientNumber).toBe("P-07006"); // Strictly > rolled-back high-water 7005!

    const postRestoreInv = await db.createInvoice({
      patientId: postRestorePatient.id,
      baseCurrency: "YER",
      discountMinor: 0,
      note: "Post-restore invoice",
      createdBy: adminSession.username,
      items: [{ serviceId: null, doctorId: null, description: "Exam", quantity: 1, unitPriceMinor: 5000 }],
    });
    expect(postRestoreInv).not.toBeNull();
    expect(numberSuffix(postRestoreInv!.invoiceNumber)).toBeGreaterThan(numberSuffix(correctedInvoice.invoiceNumber));
    expect([inv1.invoiceNumber, inv2.invoiceNumber, correctedInvoice.invoiceNumber]).not.toContain(postRestoreInv!.invoiceNumber);

    const postRestorePay = await paymentsPost(
      jsonPost(
        "http://test.invalid/api/payments",
        { patientId: postRestorePatient.id, invoiceId: postRestoreInv!.id, amount: "5000", currency: "YER", method: "cash" },
        { "idempotency-key": `rnrs-post-pay-${key().slice(0, 12)}` },
      ),
    );
    expect(postRestorePay.status).toBe(201);
    const postRestorePayBody = await postRestorePay.json();
    expect(numberSuffix(postRestorePayBody.receiptNumber)).toBeGreaterThan(numberSuffix(payment1.receiptNumber));
    expect(postRestorePayBody.receiptNumber).not.toBe(payment1.receiptNumber);

    const postRestoreExp = await db.recordExpense({
      category: "other",
      partyId: null,
      payeeText: "Post-Restore Supply",
      amountMinor: 1000,
      currency: "YER",
      baseCurrency: "YER",
      exchangeRate: 1,
      payableId: null,
      note: "Post-restore voucher",
      createdBy: adminSession.username,
    });
    expect(postRestoreExp.expense).not.toBeNull();
    expect(numberSuffix(postRestoreExp.expense!.voucherNumber)).toBeGreaterThan(numberSuffix(advanceVoucherNumber));
    expect([exp1VoucherNumber, advanceVoucherNumber]).not.toContain(postRestoreExp.expense!.voucherNumber);
  });

  it("protects retired patient numbers, policy floor monotonicity, configuration idempotency, and independent reservation watermarks across backup/restore (Studio 0103/0104 functional equivalent)", async () => {
    const policySrcUrl = await createTrackedDb(policySrcDbName);
    const policyDstUrl = await createTrackedDb(policyDstDbName);
    const authorityUrl = await createTrackedDb(authorityDbName);

    const srcPool = new Pool({ connectionString: policySrcUrl, ssl: false, max: 3 });
    const dstPool = new Pool({ connectionString: policyDstUrl, ssl: false, max: 3 });
    const authPool = new Pool({ connectionString: authorityUrl, ssl: false, max: 4 });

    try {
      const files = await loadMigrationFiles();
      await migrate(srcPool, { apply: true, files });
      await srcPool.query(PATIENT_NUMBERING_POLICY_SCHEMA_SQL);

      const ownerUser = (
        await srcPool.query<{ id: number; username: string }>(
          `INSERT INTO users (username, display_name, password_hash, role, is_active)
           VALUES ('rnrs-owner', 'RNRS Owner', 'synthetic-hash', 'admin', TRUE)
           RETURNING id, username`,
        )
      ).rows[0];

      // Configure policy floor = 7500 with deterministic requestId
      const cfgRequestId = randomUUID();
      const cfgClient = await srcPool.connect();
      try {
        await cfgClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        const snap = await configurePatientNumbering(
          cfgClient,
          { prefix: "P", firstNumber: "7500", requestId: cfgRequestId },
          { userId: ownerUser.id, username: ownerUser.username, role: "admin" },
        );
        expect(snap).toEqual({ prefix: "P", nextNumber: "7500" });
        await cfgClient.query("COMMIT");
      } finally {
        cfgClient.release();
      }

      // Issue P-07500 and P-07501 via aqlan_next_patient_number(), then retire P-07505 (no surviving row in patients!)
      const p7500 = (
        await srcPool.query<{ patient_number: string }>(
          "INSERT INTO patients (patient_number, full_name) VALUES (public.aqlan_next_patient_number(), 'Patient 7500') RETURNING patient_number",
        )
      ).rows[0].patient_number;
      const p7501 = (
        await srcPool.query<{ patient_number: string }>(
          "INSERT INTO patients (patient_number, full_name) VALUES (public.aqlan_next_patient_number(), 'Patient 7501') RETURNING patient_number",
        )
      ).rows[0].patient_number;
      expect(p7500).toBe("P-07500");
      expect(p7501).toBe("P-07501");

      await srcPool.query(
        "INSERT INTO patient_number_retirements (patient_number, patient_id) VALUES ('P-07505', NULL)",
      );

      // Backup source DB and restore into fresh target DB with policy schema installed
      const dump = await dumpDatabaseSql(srcPool);
      const prepared = prepareBackupSql(dump);
      await migrate(dstPool, { apply: true, files });
      await dstPool.query(PATIENT_NUMBERING_POLICY_SCHEMA_SQL);
      await dstPool.query(prepared.sql);

      // Fail-closed patientNumberRestoreGuard: replaying the backup onto a non-empty policy-enabled target is rejected immediately with 55000.
      await expect(dstPool.query(prepared.sql)).rejects.toMatchObject({ code: "55000" });

      // Reconcile restored numbering policy: must advance sequence strictly above retired P-07505!
      const recClient = await dstPool.connect();
      try {
        await recClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        await reconcilePatientNumberingPolicy(recClient);
        await recClient.query("COMMIT");
      } finally {
        recClient.release();
      }

      const restoredSnap = await readPatientNumbering(dstPool);
      expect(restoredSnap).toEqual({ prefix: "P", nextNumber: "7506" });

      // Direct insert of retired number P-07505 is rejected by trigger (23514)
      await expect(
        dstPool.query("INSERT INTO patients (patient_number, full_name) VALUES ('P-07505', 'Must Reject Retired')"),
      ).rejects.toMatchObject({ code: "23514" });

      // Next issued patient number skips retired P-07505 and allocates P-07506
      const p7506 = (
        await dstPool.query<{ patient_number: string }>(
          "INSERT INTO patients (patient_number, full_name) VALUES (public.aqlan_next_patient_number(), 'Patient 7506') RETURNING patient_number",
        )
      ).rows[0].patient_number;
      expect(p7506).toBe("P-07506");

      // Monotonic floor check: regressing firstNumber to 7506 or lower is rejected (number_consumed)
      const regClient = await dstPool.connect();
      try {
        await regClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        await expect(
          configurePatientNumbering(
            regClient,
            { prefix: "P", firstNumber: "7506", requestId: randomUUID() },
            { userId: ownerUser.id, username: ownerUser.username, role: "admin" },
          ),
        ).rejects.toSatisfy((err: unknown) => err instanceof PatientNumberingError && err.code === "number_consumed");
        await regClient.query("ROLLBACK");
      } finally {
        regClient.release();
      }

      // Post-restore config replay safety: same requestId + same payload replays idempotently; conflicting payload throws request_conflict
      const idemClient = await dstPool.connect();
      try {
        await idemClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        const replayedCfg = await configurePatientNumbering(
          idemClient,
          { prefix: "P", firstNumber: "7500", requestId: cfgRequestId },
          { userId: ownerUser.id, username: ownerUser.username, role: "admin" },
        );
        expect(replayedCfg).toEqual({ prefix: "P", nextNumber: "7500" });
        await expect(
          configurePatientNumbering(
            idemClient,
            { prefix: "P", firstNumber: "7600", requestId: cfgRequestId },
            { userId: ownerUser.id, username: ownerUser.username, role: "admin" },
          ),
        ).rejects.toSatisfy((err: unknown) => err instanceof PatientNumberingError && err.code === "request_conflict");
        await idemClient.query("ROLLBACK");
      } finally {
        idemClient.release();
      }

      // Independent PostgreSQL reservation authority (Mini's cross-restore watermark fence for 0103/0104):
      // Even when restoring an OLDER archive (allocatedThrough: 7501), the authority holds watermark 7510,
      // refuses to rewind, issues 7511, and fences the retired generation when cutover switches to generation 2.
      const authSchema = `rnrs_auth_${runTag}`;
      await authPool.query(`CREATE SCHEMA "${authSchema}"`);
      await authPool.query(`CREATE TABLE "${authSchema}".generation_admission (lineage text PRIMARY KEY, generation text NOT NULL)`);
      await authPool.query(
        `CREATE TABLE "${authSchema}".numbering_watermarks (
           lineage text REFERENCES "${authSchema}".generation_admission(lineage),
           prefix text NOT NULL,
           reserved_through bigint NOT NULL CHECK (reserved_through BETWEEN 0 AND 999999999999999999),
           PRIMARY KEY (lineage, prefix)
         )`,
      );

      const lineage = `rnrs_lineage_${runTag}_0001`;
      const gen1 = `rnrs_generation_${runTag}_001`;
      const gen2 = `rnrs_generation_${runTag}_002`;
      await authPool.query(`INSERT INTO "${authSchema}".generation_admission (lineage, generation) VALUES ($1, $2)`, [lineage, gen1]);
      await authPool.query(
        `INSERT INTO "${authSchema}".numbering_watermarks (lineage, prefix, reserved_through) VALUES ($1, 'P', 7510)`,
        [lineage],
      );

      const backend = createIndependentPgReservationBackend(authPool, authSchema);
      const olderArchiveSnapshot: PrefixSnapshot = {
        prefix: "P",
        allocatedThrough: 7501n,
        historicalThrough: 7501n,
        pendingNext: null,
        historyComplete: true,
        revision: "older-backup-r1",
      };

      expect(await reserveRestoredNumber(olderArchiveSnapshot, { lineage, generation: gen1 }, backend)).toEqual({
        ok: true,
        prefix: "P",
        reserved: "7511",
      });

      // Switch admitted generation to gen2 -> gen1 is immediately fenced and cannot allocate
      await authPool.query(`UPDATE "${authSchema}".generation_admission SET generation = $2 WHERE lineage = $1`, [lineage, gen2]);
      expect(await reserveRestoredNumber(olderArchiveSnapshot, { lineage, generation: gen1 }, backend)).toEqual({
        ok: false,
        reason: "watermark-reservation-unconfirmed",
      });
      expect(await reserveRestoredNumber(olderArchiveSnapshot, { lineage, generation: gen2 }, backend)).toEqual({
        ok: true,
        prefix: "P",
        reserved: "7512",
      });
    } finally {
      await Promise.all([srcPool.end(), dstPool.end(), authPool.end()]);
    }
  });
});
