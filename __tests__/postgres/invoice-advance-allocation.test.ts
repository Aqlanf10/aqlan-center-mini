import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import type { SessionPayload } from "../../lib/auth";

assertRealPostgresUrl();
stubPostgresEnv();

const db = await import("../../lib/db");
const auth = await import("../../lib/auth");
const { createLinkedInvoice } = await import("../../lib/invoice-linkage-db");
const { readInvoiceSettlementPosition } = await import("../../lib/invoice-settlement-position");
const { debtAccountDue } = await import("../../lib/debt-account-position");
const { parseInvoiceCommand, invoiceCommandFingerprint, invoiceCatalogRequestFingerprint } = await import("../../lib/invoice-template");

let session: SessionPayload;
let serial = 0;

const q = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await db.getPool().query(sql, values)).rows as T[];

const newKey = (prefix = "pg-adv") => `${prefix}-${++serial}-${Math.random().toString(36).slice(2, 10)}`;

async function createPatient() {
  const [row] = await q<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ($1, 'PG Advance Patient') RETURNING id`,
    [`PG-ADV-${++serial}`],
  );
  return row.id;
}

async function createAdvance(patientId: number, amountMinor: number) {
  const res = await db.recordPayment({
    patientId,
    invoiceId: null,
    planId: null,
    kind: "payment",
    amountMinor,
    currency: "YER",
    baseCurrency: "YER",
    exchangeRate: 1,
    method: "cash",
    note: null,
    createdBy: session.username,
    idempotencyKey: newKey("pg-pay"),
  });
  expect(res.reason).toBeNull();
  return res.payment!;
}

async function buildAndCreateInvoice(patientId: number, amountMinor: number) {
  const key = newKey("pg-inv");
  const source: Record<string, unknown> = {
    patientId,
    currency: "YER",
    discount: "0",
    items: [{ description: "خدمة تزامن", price: String(amountMinor), priceReason: "اختبار PG18", quantity: 1 }],
    idempotencyKey: key,
    repaymentTerms: { mode: "full", installments: [] },
  };
  const services = new Map((await db.listServices(true)).map((s) => [s.id, s]));
  const doctors = new Set((await db.listParties("doctor")).map((p) => p.id));
  const settings = await db.getSettings();
  const parsed = parseInvoiceCommand(source, services, doctors, settings, true);
  if (!parsed.ok) throw new Error(parsed.message);
  return createLinkedInvoice({
    patientId: parsed.patientId,
    baseCurrency: parsed.baseCurrency,
    existingPlanId: parsed.existingPlanId,
    discountMinor: parsed.discountMinor,
    note: parsed.note,
    createdBy: session.username,
    actorRole: session.role,
    items: parsed.items,
    templates: [],
    idempotencyKey: parsed.idempotencyKey,
    catalogueAuthority: { source, fingerprint: invoiceCommandFingerprint(parsed), session },
    requestHash: invoiceCatalogRequestFingerprint(source, session),
    auditDetails: { synthetic: true },
  });
}

beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await db.ensureSchema();
  const password = await auth.hashPassword("synthetic-pg-advance-pass");
  const [user] = await q<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active)
     VALUES ('pg-advance-owner', 'PG Advance Owner', $1, 'admin', TRUE)
     RETURNING id`,
    [password],
  );
  session = {
    userId: user.id,
    username: "pg-advance-owner",
    role: "admin",
    expiresAt: Date.now() + 3_600_000,
    credentialVersion: auth.sessionCredentialVersion(password),
  };
  await db.openShift({ openedBy: session.username, opening: { YER: 0, SAR: 0, USD: 0 } });
}, 180_000);

afterAll(async () => {
  await db.resetPoolForTesting();
});

describe("PostgreSQL 18 concurrent advance allocation", () => {
  it("serializes two real concurrent invoice creations against one advance with zero double allocation", async () => {
    const patientId = await createPatient();
    await createAdvance(patientId, 5000);
    const cashBefore = await q(
      "SELECT id, shift_id, amount_minor, kind, currency FROM payments WHERE patient_id = $1 AND method = 'cash' ORDER BY id",
      [patientId],
    );
    expect(cashBefore).toHaveLength(1);

    const [r1, r2] = await Promise.all([
      buildAndCreateInvoice(patientId, 5000),
      buildAndCreateInvoice(patientId, 5000),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(await q(
      "SELECT id, shift_id, amount_minor, kind, currency FROM payments WHERE patient_id = $1 AND method = 'cash' ORDER BY id",
      [patientId],
    )).toEqual(cashBefore);


    const allocs = await q<{ invoice_id: number; allocated_minor: string }>(
      `SELECT invoice_id, allocated_minor::text FROM invoice_advance_allocations WHERE patient_id = $1 ORDER BY id`,
      [patientId],
    );
    expect(allocs).toHaveLength(1);
    expect(Number(allocs[0].allocated_minor)).toBe(5000);

    const c = await db.getPool().connect();
    try {
      const p1 = await readInvoiceSettlementPosition(c, { patientId, invoiceId: r1.invoice.id, currency: "YER" });
      const p2 = await readInvoiceSettlementPosition(c, { patientId, invoiceId: r2.invoice.id, currency: "YER" });
      expect(p1.settledMinor + p2.settledMinor).toBe(5000);
      expect(p1.remainingMinor + p2.remainingMinor).toBe(5000);
      expect((await debtAccountDue(c, patientId, "YER")).due).toBe(5000);
    } finally {
      c.release();
    }
  });

  it("runs concurrent invoice creation and advance refund deadlock-free with conserved money", async () => {
    const patientId = await createPatient();
    const advance = await createAdvance(patientId, 5000);

    const [invRes, refundRes] = await Promise.all([
      buildAndCreateInvoice(patientId, 5000),
      db.recordPayment({
        patientId,
        invoiceId: null,
        planId: null,
        kind: "refund",
        reversalOfId: advance.id,
        amountMinor: 5000,
        currency: "YER",
        baseCurrency: "YER",
        exchangeRate: 1,
        method: "cash",
        note: null,
        createdBy: session.username,
        idempotencyKey: newKey("pg-refund"),
      }),
    ]);

    expect(invRes.ok).toBe(true);
    expect(refundRes.reason).toBeNull();
    if (!invRes.ok) return;

    const c = await db.getPool().connect();
    try {
      const pos = await readInvoiceSettlementPosition(c, { patientId, invoiceId: invRes.invoice.id, currency: "YER" });
      expect(pos.settledMinor).toBe(0);
      expect(pos.remainingMinor).toBe(5000);
      expect((await debtAccountDue(c, patientId, "YER")).due).toBe(5000);
    } finally {
      c.release();
    }
  });
});
