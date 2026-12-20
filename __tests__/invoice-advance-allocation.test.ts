import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

vi.stubEnv("USE_LOCAL_DB", "true");
vi.stubEnv("NODE_ENV", "test");
vi.stubEnv("DATABASE_URL", "");
vi.stubEnv("RAILWAY_PROJECT_ID", "");
vi.stubEnv("SESSION_SECRET", "synthetic-invoice-advance-secret-0123456789abcdef");

const db = await import("../lib/db");
const auth = await import("../lib/auth");
const { INVOICE_ADVANCE_ALLOCATIONS_SQL } = await import("../lib/invoice-advance-allocation-schema");
const { computeAdvanceEffectiveAllocations, planAdvanceAllocationsForInvoice, readAvailableAdvancesForPatient } = await import("../lib/invoice-advance-allocation");
const { createLinkedInvoice } = await import("../lib/invoice-linkage-db");
const { readInvoiceSettlementPosition } = await import("../lib/invoice-settlement-position");
const { debtAccountDue } = await import("../lib/debt-account-position");
const { invoiceDebtRepaymentReceipt, listDebtRepayments, saveDebtRepayment, DebtRepaymentError } = await import("../lib/debt-installments-db");
const { collectDebtInstallment } = await import("../lib/debt-installment-collection");
const { parseInvoiceCommand, invoiceCommandFingerprint, invoiceCatalogRequestFingerprint } = await import("../lib/invoice-template");
const { readInvoiceCommandReceipt } = await import("../lib/invoice-template-receipt");
const { reviewInvoiceCancellation } = await import("../lib/invoice-cancellation");
const { readInvoiceRevision, reviseInvoice } = await import("../lib/invoice-revision-db");
const { prepareInvoiceCurrencyChange } = await import("../lib/invoice-currency-plan");

import type { SessionPayload } from "../lib/auth";
import type { Currency } from "../lib/money";

let session: SessionPayload;
let serial = 0;

const q = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await db.getPool().query(sql, values)).rows as T[];

const newKey = (prefix = "inv-adv") => `${prefix}-${++serial}-${Math.random().toString(36).slice(2, 10)}`;

async function createPatient(label = "مريض مقدم اصطناعي"): Promise<number> {
  const [row] = await q<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ($1, $2) RETURNING id`,
    [`ADV-${++serial}`, label],
  );
  return row.id;
}

async function createPlan(patientId: number, currency: Currency, title = "خطة اصطناعية"): Promise<number> {
  const [row] = await q<{ id: number }>(
    `INSERT INTO treatment_plans (patient_id, title, status, billing_mode, base_currency, total_minor, created_by)
     VALUES ($1, $2, 'active', 'per_procedure', $3, 100000, $4) RETURNING id`,
    [patientId, title, currency, session.username],
  );
  return row.id;
}

async function recordAdvance(opts: {
  patientId: number;
  amountMinor: number;
  currency?: Currency;
  exchangeRate?: number;
  planId?: number | null;
  reversalOfId?: number | null;
}) {
  const currency = opts.currency ?? "YER";
  const rate = opts.exchangeRate ?? (currency === "YER" ? 1 : currency === "SAR" ? 500 : 1800);
  const outcome = await db.recordPayment({
    patientId: opts.patientId,
    invoiceId: null,
    planId: opts.planId ?? null,
    kind: opts.reversalOfId ? "refund" : "payment",
    reversalOfId: opts.reversalOfId ?? undefined,
    amountMinor: opts.amountMinor,
    currency,
    baseCurrency: "YER",
    exchangeRate: rate,
    method: "cash",
    note: "دفعة مقدمة اصطناعية",
    createdBy: session.username,
    idempotencyKey: newKey("pay-adv"),
  });
  expect(outcome.reason, `recordAdvance failed: ${outcome.reason}`).toBeNull();
  return outcome.payment!;
}

async function buildAndCreateInvoice(opts: {
  patientId: number;
  amountMinor: number;
  currency?: Currency;
  discountMinor?: number;
  existingPlanId?: number | null;
  repaymentTerms?: unknown;
  idempotencyKey?: string;
  description?: string;
  serviceId?: number | null;
}) {
  const currency = opts.currency ?? "YER";
  const discountMinor = opts.discountMinor ?? 0;
  const key = opts.idempotencyKey ?? newKey("inv-cmd");
  const formatMinor = (minor: number) => currency === "YER" ? String(minor) : (minor / 100).toFixed(2);
  const priceStr = formatMinor(opts.amountMinor);
  const source: Record<string, unknown> = {
    patientId: opts.patientId,
    currency,
    discount: formatMinor(discountMinor),
    items: [{
      serviceId: opts.serviceId ?? undefined,
      description: opts.description ?? "خدمة اصطناعية",
      price: priceStr,
      priceReason: "سعر اصطناعي معتمد للاختبار",
      quantity: 1,
    }],
    idempotencyKey: key,
    ...(opts.existingPlanId != null ? { existingPlanId: opts.existingPlanId } : {}),
    ...(opts.repaymentTerms !== undefined ? { repaymentTerms: opts.repaymentTerms } : {}),
  };
  const services = new Map((await db.listServices(true)).map((service) => [service.id, service]));
  const doctors = new Set((await db.listParties("doctor")).map((party) => party.id));
  const settings = await db.getSettings();
  const parsed = parseInvoiceCommand(source, services, doctors, settings, true);
  if (!parsed.ok) throw new Error(`parseInvoiceCommand failed: ${parsed.message}`);
  const result = await createLinkedInvoice({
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
  return { result, parsed, source, key };
}

async function readPosition(patientId: number, invoiceId: number, currency: Currency = "YER") {
  const client = await db.getPool().connect();
  try {
    return await readInvoiceSettlementPosition(client, { patientId, invoiceId, currency });
  } finally {
    client.release();
  }
}

async function readAccountDue(patientId: number, currency: Currency = "YER") {
  const client = await db.getPool().connect();
  try {
    return (await debtAccountDue(client, patientId, currency)).due;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await db.ensureSchema();
  const password = await auth.hashPassword("synthetic-advance-test-pass");
  const [user] = await q<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
     VALUES ('advance-owner', 'Advance Owner', $1, 'admin', TRUE, '{"canCancelMistakenInvoices":true}'::jsonb)
     ON CONFLICT (username) DO UPDATE SET is_active = TRUE, permissions = '{"canCancelMistakenInvoices":true}'::jsonb
     RETURNING id`,
    [password],
  );
  session = {
    userId: user.id,
    username: "advance-owner",
    role: "admin",
    expiresAt: Date.now() + 3_600_000,
    credentialVersion: auth.sessionCredentialVersion(password),
  };
  await db.openShift({ openedBy: session.username, opening: { YER: 0, SAR: 0, USD: 0 } });
  await q(
    `INSERT INTO settings (key, value) VALUES
       ('finance.rate.SAR', '500'),
       ('finance.rate.USD', '1800'),
       ('billing.max_discount_percent', '20')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
}, 120_000);

afterAll(async () => {
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
});

describe("invoice advance allocation — pure logic", () => {
  it("keeps migration 0151 SQL and TS schema constant byte-identical (pure LF)", () => {
    const sqlBytes = readFileSync("migrations/0151_invoice_advance_allocations.sql");
    expect(sqlBytes.includes(0x0d)).toBe(false);
    const sql = sqlBytes.toString("utf8");
    const hashA = createHash("sha256").update(sql).digest("hex");
    const hashB = createHash("sha256").update(INVOICE_ADVANCE_ALLOCATIONS_SQL).digest("hex");
    expect(hashA).toBe(hashB);
  });

  it("applies refund clawback in LIFO order and consumes unallocated surplus first", () => {
    const res = computeAdvanceEffectiveAllocations({
      paymentId: 10,
      currency: "YER",
      grossSettledMinor: 8000,
      refundedMinor: 4000,
      liveAllocations: [
        { id: 1, invoiceId: 101, allocatedMinor: 5000 },
        { id: 2, invoiceId: 102, allocatedMinor: 3000 },
      ],
    });
    expect(res.netAvailableMinor).toBe(4000);
    expect(res.unallocatedMinor).toBe(0);
    expect(res.effectiveByAllocationId.get(2)).toBe(0);
    expect(res.clawbackByAllocationId.get(2)).toBe(3000);
    expect(res.effectiveByAllocationId.get(1)).toBe(4000);
    expect(res.clawbackByAllocationId.get(1)).toBe(1000);

    const absorbed = computeAdvanceEffectiveAllocations({
      paymentId: 10,
      currency: "YER",
      grossSettledMinor: 8000,
      refundedMinor: 2000,
      liveAllocations: [{ id: 1, invoiceId: 101, allocatedMinor: 5000 }],
    });
    expect(absorbed.netAvailableMinor).toBe(6000);
    expect(absorbed.unallocatedMinor).toBe(1000);
    expect(absorbed.effectiveByAllocationId.get(1)).toBe(5000);
    expect(absorbed.clawbackByAllocationId.get(1)).toBe(0);
  });

  it("prioritizes matching plan-earmarked advances FIFO, isolates currencies and other plans", () => {
    const yerPlan = planAdvanceAllocationsForInvoice({
      invoiceNetMinor: 5000,
      currency: "YER",
      invoicePlanIds: [11],
      candidates: [
        { paymentId: 1, planId: null, availableMinor: 4000 },
        { paymentId: 2, planId: 11, availableMinor: 3000 },
        { paymentId: 3, planId: 99, availableMinor: 5000 },
        { paymentId: 4, planId: null, availableMinor: 2000 },
      ],
    });
    expect(yerPlan.totalAllocatedMinor).toBe(5000);
    expect(yerPlan.allocations).toEqual([
      { paymentId: 2, allocatedMinor: 3000 },
      { paymentId: 1, allocatedMinor: 2000 },
    ]);

    const sarGeneral = planAdvanceAllocationsForInvoice({
      invoiceNetMinor: 500,
      currency: "SAR",
      invoicePlanIds: [],
      candidates: [{ paymentId: 1, planId: null, availableMinor: 500 }],
    });
    expect(sarGeneral.totalAllocatedMinor).toBe(0);
    expect(sarGeneral.allocations).toEqual([]);
  });
});

describe("invoice advance allocation — PGlite transactional journeys", () => {
  it("staging repro: 5000 YER advance then 5000 YER invoice with full repayment succeeds cleanly", async () => {
    const patientId = await createPatient("حالة مساوية 5000");
    const adv = await recordAdvance({ patientId, amountMinor: 5000 });

    const { result, key } = await buildAndCreateInvoice({
      patientId,
      amountMinor: 5000,
      repaymentTerms: { mode: "full", installments: [] },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);

    expect(result.invoice.status).toBe("paid");
    const pos = await readPosition(patientId, result.invoice.id);
    expect(pos.settledMinor).toBe(5000);
    expect(pos.remainingMinor).toBe(0);
    expect(pos.paymentIds).toEqual([adv.id]);
    expect(await readAccountDue(patientId)).toBe(0);

    const allocs = await q<{ payment_id: number; allocated_minor: string }>(
      `SELECT payment_id, allocated_minor::text FROM invoice_advance_allocations WHERE invoice_id = $1`,
      [result.invoice.id],
    );
    expect(allocs).toEqual([{ payment_id: adv.id, allocated_minor: "5000" }]);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM payments WHERE patient_id = $1`, [patientId]))[0].n).toBe(1);

    const auditRows = await q<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log WHERE action = 'invoice.advance_allocate' AND entity_id = $1`,
      [String(result.invoice.id)],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].details).toMatchObject({ totalAllocatedMinor: 5000, cashMovement: 0 });

    const repayment = await invoiceDebtRepaymentReceipt(patientId, result.invoice.id);
    expect(repayment).toMatchObject({ version: 1, principalMinor: 0, terms: { mode: "full", installments: [] } });

    const ownerToken = {};
    const accepted = readInvoiceCommandReceipt(
      { ...result.invoice, clinical: { planId: result.planId, links: result.links }, repayment, replayed: false },
      {
        owner: ownerToken,
        patientId,
        currency: "YER",
        discountMinor: 0,
        note: null,
        expectedPlanId: null,
        repaymentTerms: { mode: "full", installments: [] },
        lines: [{
          source: "manual",
          serviceId: null,
          doctorId: null,
          description: "خدمة اصطناعية",
          quantity: 1,
          unitPriceMinor: 5000,
          toothCode: null,
          surfaces: null,
          kind: "financial",
          specialty: null,
          scheduled: false,
          planItem: { mode: "none" },
          case: { mode: "none" },
        }],
      },
      ownerToken,
    );
    expect(accepted).not.toBeNull();

    // Idempotent replay with exact same key & payload returns replayed invoice without duplicate rows.
    const replay = await buildAndCreateInvoice({
      patientId,
      amountMinor: 5000,
      repaymentTerms: { mode: "full", installments: [] },
      idempotencyKey: key,
    });
    expect(replay.result.ok).toBe(true);
    if (replay.result.ok) {
      expect(replay.result.replayed).toBe(true);
      expect(replay.result.invoice.id).toBe(result.invoice.id);
    }
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE patient_id = $1`, [patientId]))[0].n).toBe(1);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM invoice_advance_allocations WHERE patient_id = $1`, [patientId]))[0].n).toBe(1);

    // Same idempotency key with different payload is refused.
    const conflict = await buildAndCreateInvoice({
      patientId,
      amountMinor: 6000,
      repaymentTerms: { mode: "full", installments: [] },
      idempotencyKey: key,
    });
    expect(conflict.result).toEqual({ ok: false, reason: "idempotency_conflict", line: null });
  });

  it("handles partial advance (2000 on 5000) with full, exact installments, and rejects over-scheduled installments", async () => {
    const pFull = await createPatient("مقدم جزئي كامل");
    await recordAdvance({ patientId: pFull, amountMinor: 2000 });
    const full = await buildAndCreateInvoice({
      patientId: pFull,
      amountMinor: 5000,
      repaymentTerms: { mode: "full", installments: [] },
    });
    expect(full.result.ok).toBe(true);
    if (!full.result.ok) throw new Error(full.result.reason);
    expect(full.result.invoice.status).toBe("open");
    expect(await readPosition(pFull, full.result.invoice.id)).toMatchObject({ settledMinor: 2000, remainingMinor: 3000 });
    expect(await readAccountDue(pFull)).toBe(3000);

    const arr = (await listDebtRepayments(pFull, "2026-12-20"))[0];
    await expect(collectDebtInstallment({
      patientId: pFull, arrangementId: arr.id, expectedVersion: arr.version,
      amountMinor: 3001, currency: "YER", method: "cash", note: null, idempotencyKey: newKey("col-over"), session,
    })).rejects.toMatchObject({ code: "invalid" });

    const collected = await collectDebtInstallment({
      patientId: pFull, arrangementId: arr.id, expectedVersion: arr.version,
      amountMinor: 3000, currency: "YER", method: "cash", note: null, idempotencyKey: newKey("col-ok"), session,
    });
    expect(collected.payment).toBeTruthy();
    expect(await readPosition(pFull, full.result.invoice.id)).toMatchObject({ settledMinor: 5000, remainingMinor: 0 });
    expect(await readAccountDue(pFull)).toBe(0);

    // Partial advance with installments matching remaining 3000
    const pInst = await createPatient("مقدم جزئي أقساط");
    await recordAdvance({ patientId: pInst, amountMinor: 2000 });
    const terms3000 = {
      mode: "installments",
      installments: [
        { dueDate: "2027-01-15", amountMinor: 1000, kind: "installment" },
        { dueDate: "2027-02-15", amountMinor: 2000, kind: "installment" },
      ],
    };
    const inst = await buildAndCreateInvoice({ patientId: pInst, amountMinor: 5000, repaymentTerms: terms3000 });
    expect(inst.result.ok).toBe(true);
    if (!inst.result.ok) throw new Error(inst.result.reason);
    const receipt = await invoiceDebtRepaymentReceipt(pInst, inst.result.invoice.id);
    expect(receipt).toMatchObject({ version: 1, principalMinor: 3000, terms: terms3000 });

    const ownerToken = {};
    expect(readInvoiceCommandReceipt(
      { ...inst.result.invoice, clinical: { planId: inst.result.planId, links: inst.result.links }, repayment: receipt, replayed: false },
      {
        owner: ownerToken, patientId: pInst, currency: "YER", discountMinor: 0, note: null, expectedPlanId: null,
        repaymentTerms: terms3000 as never,
        lines: [{
          source: "manual", serviceId: null, doctorId: null, description: "خدمة اصطناعية", quantity: 1,
          unitPriceMinor: 5000, toothCode: null, surfaces: null, kind: "financial", specialty: null,
          scheduled: false, planItem: { mode: "none" }, case: { mode: "none" },
        }],
      },
      ownerToken,
    )).not.toBeNull();

    // Over-scheduled installments summing to 5000 (ignoring 2000 advance) must fail and roll back completely.
    const pBad = await createPatient("أقساط متجاوزة");
    await recordAdvance({ patientId: pBad, amountMinor: 2000 });
    await expect(buildAndCreateInvoice({
      patientId: pBad,
      amountMinor: 5000,
      repaymentTerms: {
        mode: "installments",
        installments: [{ dueDate: "2027-01-15", amountMinor: 5000, kind: "installment" }],
      },
    })).rejects.toBeInstanceOf(DebtRepaymentError);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE patient_id = $1`, [pBad]))[0].n).toBe(0);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM invoice_advance_allocations WHERE patient_id = $1`, [pBad]))[0].n).toBe(0);
  });

  it("handles excess advance (8000 on 5000 then 5000) without double allocation", async () => {
    const patientId = await createPatient("مقدم زائد 8000");
    await recordAdvance({ patientId, amountMinor: 8000 });

    const inv1 = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    expect(inv1.result.ok).toBe(true);
    if (!inv1.result.ok) throw new Error(inv1.result.reason);
    expect(inv1.result.invoice.status).toBe("paid");
    expect(await readPosition(patientId, inv1.result.invoice.id)).toMatchObject({ settledMinor: 5000, remainingMinor: 0 });
    expect(await readAccountDue(patientId)).toBe(-3000);

    const inv2 = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    expect(inv2.result.ok).toBe(true);
    if (!inv2.result.ok) throw new Error(inv2.result.reason);
    expect(inv2.result.invoice.status).toBe("open");
    expect(await readPosition(patientId, inv2.result.invoice.id)).toMatchObject({ settledMinor: 3000, remainingMinor: 2000 });
    expect(await readAccountDue(patientId)).toBe(2000);
  });

  it("keeps invoice-first flow untouched without allocation snapshot keys", async () => {
    const patientId = await createPatient("فاتورة أولًا");
    const inv = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    expect(inv.result.ok).toBe(true);
    if (!inv.result.ok) throw new Error(inv.result.reason);
    const paid = await db.recordPayment({
      patientId, invoiceId: inv.result.invoice.id, kind: "payment", amountMinor: 5000,
      currency: "YER", baseCurrency: "YER", exchangeRate: 1, method: "cash", note: null,
      createdBy: session.username, idempotencyKey: newKey("inv-first-pay"),
    });
    expect(paid.reason).toBeNull();
    const pos = await readPosition(patientId, inv.result.invoice.id);
    expect(pos.settledMinor).toBe(5000);
    expect(pos.remainingMinor).toBe(0);
    expect("advanceAllocations" in pos.sourceSnapshot).toBe(false);
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM invoice_advance_allocations WHERE patient_id = $1`, [patientId]))[0].n).toBe(0);
  });

  it("enforces strict multi-currency and plan-scoped isolation (YER / SAR / USD)", async () => {
    const pMulti = await createPatient("متعدد العملات");
    await recordAdvance({ patientId: pMulti, amountMinor: 5000, currency: "YER" });

    // YER advance must NOT allocate to SAR invoice.
    const sarUnrelated = await buildAndCreateInvoice({
      patientId: pMulti, amountMinor: 500, currency: "SAR", repaymentTerms: { mode: "full", installments: [] },
    });
    expect(sarUnrelated.result.ok).toBe(true);
    if (!sarUnrelated.result.ok) throw new Error(sarUnrelated.result.reason);
    expect(await readPosition(pMulti, sarUnrelated.result.invoice.id, "SAR")).toMatchObject({ settledMinor: 0, remainingMinor: 500 });

    // Plan-linked SAR advance allocates to invoice explicitly linked to that SAR plan.
    const sarPlan = await createPlan(pMulti, "SAR", "خطة سعودي");
    await recordAdvance({ patientId: pMulti, amountMinor: 500, currency: "SAR", planId: sarPlan });

    // Unrelated SAR invoice (no link to sarPlan) does NOT borrow sarPlan's advance:
    // here sarUnrelated left 500 SAR unpaid, so accountDue is 500 and this stays open with 0 allocated.
    const sarUnrelated2 = await buildAndCreateInvoice({
      patientId: pMulti, amountMinor: 500, currency: "SAR", repaymentTerms: { mode: "full", installments: [] },
    });
    expect(sarUnrelated2.result.ok).toBe(true);
    if (!sarUnrelated2.result.ok) throw new Error(sarUnrelated2.result.reason);
    expect(await readPosition(pMulti, sarUnrelated2.result.invoice.id, "SAR")).toMatchObject({ settledMinor: 0, remainingMinor: 500 });

    // On a patient with ONLY a plan-linked SAR advance (no prior unpaid SAR debt), an unrelated SAR invoice
    // stays fail-closed (code: "stale") because the advance is strictly scoped to its plan.
    const pSarOnly = await createPatient("سعودي مربوط بخطة فقط");
    const sarOnlyPlan = await createPlan(pSarOnly, "SAR", "خطة سعودي مستقلة");
    await recordAdvance({ patientId: pSarOnly, amountMinor: 500, currency: "SAR", planId: sarOnlyPlan });
    await expect(buildAndCreateInvoice({
      patientId: pSarOnly, amountMinor: 500, currency: "SAR", repaymentTerms: { mode: "full", installments: [] },
    })).rejects.toMatchObject({ code: "stale" });

    // Linked SAR invoice (note: link via invoices.plan_id directly in DB trigger check + service-free check):
    const [linkedSarInv] = await q<{ id: number; invoice_number: string }>(
      `INSERT INTO invoices (invoice_number, patient_id, plan_id, base_currency, total_minor, discount_minor, created_by)
       VALUES ($1, $2, $3, 'SAR', 500, 0, $4) RETURNING id, invoice_number`,
      [`SAR-INV-${++serial}`, pMulti, sarPlan, session.username],
    );
    const { allocateAdvancesToInvoiceInTransaction } = await import("../lib/invoice-advance-allocation");
    const cSar = await db.getPool().connect();
    try {
      const res = await allocateAdvancesToInvoiceInTransaction(cSar, {
        patientId: pMulti, invoiceId: linkedSarInv.id, invoiceNumber: linkedSarInv.invoice_number,
        currency: "SAR", invoiceNetMinor: 500, actor: session.username, actorRole: session.role,
      });
      expect(res.totalAllocatedMinor).toBe(500);
    } finally {
      cSar.release();
    }
    expect(await readPosition(pMulti, linkedSarInv.id, "SAR")).toMatchObject({ settledMinor: 500, remainingMinor: 0 });

    // USD plan-linked advance stays isolated in USD.
    const usdPlan = await createPlan(pMulti, "USD", "خطة دولار");
    await recordAdvance({ patientId: pMulti, amountMinor: 200, currency: "USD", planId: usdPlan });
    const [linkedUsdInv] = await q<{ id: number; invoice_number: string }>(
      `INSERT INTO invoices (invoice_number, patient_id, plan_id, base_currency, total_minor, discount_minor, created_by)
       VALUES ($1, $2, $3, 'USD', 200, 0, $4) RETURNING id, invoice_number`,
      [`USD-INV-${++serial}`, pMulti, usdPlan, session.username],
    );
    const cUsd = await db.getPool().connect();
    try {
      const res = await allocateAdvancesToInvoiceInTransaction(cUsd, {
        patientId: pMulti, invoiceId: linkedUsdInv.id, invoiceNumber: linkedUsdInv.invoice_number,
        currency: "USD", invoiceNetMinor: 200, actor: session.username, actorRole: session.role,
      });
      expect(res.totalAllocatedMinor).toBe(200);
    } finally {
      cUsd.release();
    }
    expect(await readPosition(pMulti, linkedUsdInv.id, "USD")).toMatchObject({ settledMinor: 200, remainingMinor: 0 });

    // Verify SAR & USD plan-linked advances did not leak into a YER invoice (which gets only the 5000 YER advance).
    const yerInv = await buildAndCreateInvoice({
      patientId: pMulti, amountMinor: 6000, currency: "YER", repaymentTerms: { mode: "full", installments: [] },
    });
    expect(yerInv.result.ok).toBe(true);
    if (!yerInv.result.ok) throw new Error(yerInv.result.reason);
    expect(await readPosition(pMulti, yerInv.result.invoice.id, "YER")).toMatchObject({ settledMinor: 5000, remainingMinor: 1000 });
  });

  it("handles advance refunds before and after allocation with LIFO clawback and blocks stale collection", async () => {
    // Before allocation: partial refund leaves 3000 available.
    const pBefore = await createPatient("رد قبل التخصيص");
    const advBefore = await recordAdvance({ patientId: pBefore, amountMinor: 5000 });
    await recordAdvance({ patientId: pBefore, amountMinor: 2000, reversalOfId: advBefore.id });
    const invBefore = await buildAndCreateInvoice({
      patientId: pBefore, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] },
    });
    expect(invBefore.result.ok).toBe(true);
    if (!invBefore.result.ok) throw new Error(invBefore.result.reason);
    expect(await readPosition(pBefore, invBefore.result.invoice.id)).toMatchObject({ settledMinor: 3000, remainingMinor: 2000 });

    // Full refund before allocation leaves 0 available.
    const pFullRefund = await createPatient("رد كامل قبل التخصيص");
    const advFull = await recordAdvance({ patientId: pFullRefund, amountMinor: 5000 });
    await recordAdvance({ patientId: pFullRefund, amountMinor: 5000, reversalOfId: advFull.id });
    const invNone = await buildAndCreateInvoice({
      patientId: pFullRefund, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] },
    });
    expect(invNone.result.ok).toBe(true);
    if (!invNone.result.ok) throw new Error(invNone.result.reason);
    expect(await readPosition(pFullRefund, invNone.result.invoice.id)).toMatchObject({ settledMinor: 0, remainingMinor: 5000 });

    // After allocation: refund triggers requiresReview and blocks collectDebtInstallment.
    const pAfter = await createPatient("رد بعد التخصيص");
    const advAfter = await recordAdvance({ patientId: pAfter, amountMinor: 5000 });
    const invAfter = await buildAndCreateInvoice({
      patientId: pAfter, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] },
    });
    expect(invAfter.result.ok).toBe(true);
    if (!invAfter.result.ok) throw new Error(invAfter.result.reason);
    await recordAdvance({ patientId: pAfter, amountMinor: 2000, reversalOfId: advAfter.id });

    expect(await readPosition(pAfter, invAfter.result.invoice.id)).toMatchObject({ settledMinor: 3000, remainingMinor: 2000 });
    const arr = (await listDebtRepayments(pAfter, "2026-12-20"))[0];
    expect(arr.requiresReview).toBe(true);
    await expect(collectDebtInstallment({
      patientId: pAfter, arrangementId: arr.id, expectedVersion: arr.version,
      amountMinor: 1000, currency: "YER", method: "cash", note: null, idempotencyKey: newKey("col-stale"), session,
    })).rejects.toMatchObject({ code: "stale" });

    // Split LIFO clawback: 8000 -> Inv1(5000) + Inv2(3000), then refund 4000 -> Inv2=0, Inv1=4000.
    const pSplit = await createPatient("استرداد LIFO");
    const advSplit = await recordAdvance({ patientId: pSplit, amountMinor: 8000 });
    const s1 = await buildAndCreateInvoice({ patientId: pSplit, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    const s2 = await buildAndCreateInvoice({ patientId: pSplit, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!s1.result.ok || !s2.result.ok) throw new Error("Expected split invoices to succeed");
    await recordAdvance({ patientId: pSplit, amountMinor: 4000, reversalOfId: advSplit.id });
    expect(await readPosition(pSplit, s1.result.invoice.id)).toMatchObject({ settledMinor: 4000, remainingMinor: 1000 });
    expect(await readPosition(pSplit, s2.result.invoice.id)).toMatchObject({ settledMinor: 0, remainingMinor: 5000 });
  });

  it("blocks mistaken cancellation & currency change, preserves allocation across reviseInvoice, and releases unreplaced historical cancels", async () => {
    const patientId = await createPatient("إلغاء وتصحيح");
    await recordAdvance({ patientId, amountMinor: 5000 });
    const created = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!created.result.ok) throw new Error(created.result.reason);
    const invId = created.result.invoice.id;

    // Cancellation refused because advance allocation exists.
    const cancelReview = await reviewInvoiceCancellation(invId, session);
    expect(cancelReview.links.payment).toBe(true);
    expect(cancelReview.canCancel).toBe(false);

    // Currency change refused because advance allocation exists.
    const cCheck = await db.getPool().connect();
    try {
      await expect(prepareInvoiceCurrencyChange(cCheck, created.result.invoice, 0, "SAR"))
        .rejects.toThrow("مبالغ مقدم");
    } finally {
      cCheck.release();
    }

    // Same-currency revision (5000 -> 6000) preserves 5000 advance on corrected lineage.
    const revView = await readInvoiceRevision(invId, session);
    expect(revView.identityAmendmentAvailable).toBe(false);
    const revised = await reviseInvoice(invId, {
      idempotencyKey: newKey("rev-adv"),
      expectedSourceHash: revView.sourceHash,
      reason: "تصحيح مبلغ مع حفظ المقدم",
      lines: revView.invoice.items.map((item) => ({ itemId: item.id, quantity: 1, unitPrice: "6000" })),
      discount: "0",
      repaymentTerms: { mode: "full", installments: [] },
      expectedRemainingMinor: 1000,
    }, session);
    if (!("corrected" in revised) || !revised.corrected) throw new Error("Expected corrected invoice");
    expect(await readPosition(patientId, revised.corrected.id)).toMatchObject({ settledMinor: 5000, remainingMinor: 1000 });

    // Third invoice must NOT reuse the 5000 advance held by the corrected lineage!
    const third = await buildAndCreateInvoice({ patientId, amountMinor: 4000, repaymentTerms: { mode: "full", installments: [] } });
    if (!third.result.ok) throw new Error(third.result.reason);
    expect(await readPosition(patientId, third.result.invoice.id)).toMatchObject({ settledMinor: 0, remainingMinor: 4000 });

    // Unreplaced historical cancelled invoice releases its allocation back to the advance pool.
    const pHist = await createPatient("إلغاء تاريخي");
    await recordAdvance({ patientId: pHist, amountMinor: 5000 });
    const h1 = await buildAndCreateInvoice({ patientId: pHist, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!h1.result.ok) throw new Error(h1.result.reason);
    await q(`UPDATE invoices SET status = 'cancelled' WHERE id = $1`, [h1.result.invoice.id]);
    const h2 = await buildAndCreateInvoice({ patientId: pHist, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!h2.result.ok) throw new Error(h2.result.reason);
    expect(h2.result.invoice.status).toBe("paid");
    expect(await readPosition(pHist, h2.result.invoice.id)).toMatchObject({ settledMinor: 5000, remainingMinor: 0 });
  });

  it("enforces patient isolation and append-only DB trigger guards", async () => {
    const pA = await createPatient("مريض أ");
    const pB = await createPatient("مريض ب");
    const advA = await recordAdvance({ patientId: pA, amountMinor: 5000 });

    const invB = await buildAndCreateInvoice({ patientId: pB, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!invB.result.ok) throw new Error(invB.result.reason);
    expect(await readPosition(pB, invB.result.invoice.id)).toMatchObject({ settledMinor: 0, remainingMinor: 5000 });

    // Cross-patient trigger rejection
    await expect(q(
      `INSERT INTO invoice_advance_allocations (patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES ($1, $2, $3, 'YER', 1000, 'synthetic')`,
      [pB, invB.result.invoice.id, advA.id],
    )).rejects.toThrow();

    // Over-allocation of payment trigger rejection
    const invA = await buildAndCreateInvoice({ patientId: pA, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!invA.result.ok) throw new Error(invA.result.reason);
    const invA2 = await buildAndCreateInvoice({ patientId: pA, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    if (!invA2.result.ok) throw new Error(invA2.result.reason);
    await expect(q(
      `INSERT INTO invoice_advance_allocations (patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES ($1, $2, $3, 'YER', 1, 'synthetic')`,
      [pA, invA2.result.invoice.id, advA.id],
    )).rejects.toThrow("exceeds unallocated advance balance");

    // Cross-currency trigger rejection
    const invASar = await buildAndCreateInvoice({ patientId: pA, amountMinor: 100, currency: "SAR" });
    if (!invASar.result.ok) throw new Error(invASar.result.reason);
    await expect(q(
      `INSERT INTO invoice_advance_allocations (patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES ($1, $2, $3, 'SAR', 100, 'synthetic')`,
      [pA, invASar.result.invoice.id, advA.id],
    )).rejects.toThrow();

    // UPDATE & DELETE append-only rejections
    await expect(q(
      `UPDATE invoice_advance_allocations SET allocated_minor = 1 WHERE invoice_id = $1`,
      [invA.result.invoice.id],
    )).rejects.toThrow("append-only");
    await expect(q(
      `DELETE FROM invoice_advance_allocations WHERE invoice_id = $1`,
      [invA.result.invoice.id],
    )).rejects.toThrow("append-only");

    // Over-allocation of invoice net amount trigger rejection
    const advA2 = await recordAdvance({ patientId: pA, amountMinor: 1000 });
    await expect(q(
      `INSERT INTO invoice_advance_allocations (patient_id, invoice_id, payment_id, currency, allocated_minor, created_by)
       VALUES ($1, $2, $3, 'YER', 1, 'synthetic')`,
      [pA, invA.result.invoice.id, advA2.id],
    )).rejects.toThrow("exceeds invoice net amount");
  });

  it("preserves the debt-installments-db:86 guard for opening balances and trapped invoice overpayments", async () => {
    // Opening 100 YER + unassigned 50 YER -> saveDebtRepayment on opening MUST STILL reject with stale!
    const pOpen = await createPatient("حارس رصيد افتتاحي");
    await q(
      `INSERT INTO patient_opening_balances (patient_id, currency, amount_minor, as_of_date, created_by)
       VALUES ($1, 'YER', 100, '2026-01-01', $2)`,
      [pOpen, session.username],
    );
    await recordAdvance({ patientId: pOpen, amountMinor: 50 });
    await expect(saveDebtRepayment({
      target: { patientId: pOpen, currency: "YER", invoiceId: null, openingCurrency: "YER" },
      terms: { mode: "full", installments: [] },
      expectedVersion: 0,
      expectedRemainingMinor: 100,
      reason: "محاولة جدولة متجاوزة للمستحق",
      idempotencyKey: newKey("open-guard"),
      session,
    })).rejects.toMatchObject({ code: "stale" });

    // Overpayment trapped on Inv1 (paid 150 on 100) -> creating Inv2 (100) MUST STILL reject with stale!
    const pTrap = await createPatient("حارس فائض فاتورة");
    const inv1 = await buildAndCreateInvoice({ patientId: pTrap, amountMinor: 100 });
    if (!inv1.result.ok) throw new Error(inv1.result.reason);
    const over = await db.recordPayment({
      patientId: pTrap, invoiceId: inv1.result.invoice.id, kind: "payment", amountMinor: 150,
      currency: "YER", baseCurrency: "YER", exchangeRate: 1, method: "cash", note: null,
      createdBy: session.username, idempotencyKey: newKey("trap-over"),
    });
    expect(over.reason).toBeNull();
    await expect(buildAndCreateInvoice({
      patientId: pTrap, amountMinor: 100, repaymentTerms: { mode: "full", installments: [] },
    })).rejects.toMatchObject({ code: "stale" });
  });

  it("prevents double allocation across rapid back-to-back invoice commands (real 2-connection race in PG18 suite)", async () => {
    const patientId = await createPatient("تزامن فاتورتين");
    await recordAdvance({ patientId, amountMinor: 5000 });

    // PGlite runs on a single shared connection; real two-connection lock serialization
    // is verified in __tests__/postgres/invoice-advance-allocation.test.ts on PG18.
    const a = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    const b = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    expect(a.result.ok && b.result.ok).toBe(true);
    const allocRows = await q<{ invoice_id: number; allocated_minor: string }>(
      `SELECT invoice_id, allocated_minor::text FROM invoice_advance_allocations WHERE patient_id = $1 ORDER BY id`,
      [patientId],
    );
    const totalAllocated = allocRows.reduce((sum, row) => sum + Number(row.allocated_minor), 0);
    expect(totalAllocated).toBe(5000);
    expect(allocRows).toHaveLength(1);
    expect(await readAccountDue(patientId)).toBe(5000);
  });

  it("readAvailableAdvancesForPatient mirrors server unallocated balances across partial, excess, plan-scoped, and refund states", async () => {
    const patientId = await createPatient("ملخص المقدم المتاح للواجهة");
    const sarPlan = await createPlan(patientId, "SAR", "خطة سعودي للملخص");
    const advYer = await recordAdvance({ patientId, amountMinor: 8000, currency: "YER" });
    await recordAdvance({ patientId, amountMinor: 50000, currency: "SAR", planId: sarPlan });

    const client = await db.getPool().connect();
    try {
      expect(await readAvailableAdvancesForPatient(client, patientId)).toEqual({
        generalYerMinor: 8000,
        byPlanId: { [String(sarPlan)]: { currency: "SAR", availableMinor: 50000 } },
      });
    } finally {
      client.release();
    }

    // Consume 5000 YER on an invoice -> UI summary shows exactly 3000 YER remaining.
    const inv1 = await buildAndCreateInvoice({ patientId, amountMinor: 5000, repaymentTerms: { mode: "full", installments: [] } });
    expect(inv1.result.ok).toBe(true);
    const client2 = await db.getPool().connect();
    try {
      expect(await readAvailableAdvancesForPatient(client2, patientId)).toEqual({
        generalYerMinor: 3000,
        byPlanId: { [String(sarPlan)]: { currency: "SAR", availableMinor: 50000 } },
      });
    } finally {
      client2.release();
    }

    // Refund 1000 YER of the advance -> UI summary drops to 2000 YER.
    await recordAdvance({ patientId, amountMinor: 1000, reversalOfId: advYer.id });
    const client3 = await db.getPool().connect();
    try {
      expect(await readAvailableAdvancesForPatient(client3, patientId)).toEqual({
        generalYerMinor: 2000,
        byPlanId: { [String(sarPlan)]: { currency: "SAR", availableMinor: 50000 } },
      });
    } finally {
      client3.release();
    }
  });
});
