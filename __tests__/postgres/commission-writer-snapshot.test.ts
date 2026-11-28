import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";

vi.mock("server-only", () => ({}));
assertRealPostgresUrl();
stubPostgresEnv();
process.env.SESSION_SECRET ??= "synthetic-commission-writer-snapshot-local-only";
const db = await import("../../lib/db");
const payroll = await import("../../lib/hr-payroll");
const { clinicFixture, createInvoice, receipt, pay, report, draft, month, query } = await import("./_material-payroll-fixture");
const activation = readFileSync(new URL("../../migrations/proposals/activate-service-material-history.sql", import.meta.url), "utf8");
const now = async () => (await query("SELECT clock_timestamp()::text AS at")).rows[0].at as string;

beforeEach(async () => {
  await db.resetPoolForTesting();
  await dropPublicSchema(process.env.TEST_DATABASE_URL!);
  await db.ensureSchema();
});
afterAll(() => db.resetPoolForTesting());

// Commit a catalog change and its first collection between two financial queries
// on the real writer connection. Only the scheduling boundary is instrumented.
async function duringCategoryRead<T>(change: () => Promise<void>, write: () => Promise<T>) {
  let changed = false;
  const before = Client.prototype.query;
  const intercepted = vi.spyOn(Client.prototype, "query").mockImplementation(new Proxy(before, {
    apply(target, client, args) {
      const result = Reflect.apply(target, client, args);
      if (!changed && typeof args[0] === "string" && args[0].includes("FROM public.service_category_history WHERE")) {
        changed = true;
        return Promise.resolve(result).then(async rows => { await change(); return rows; });
      }
      return result;
    },
  }));
  try {
    return await write();
  } finally {
    intercepted.mockRestore();
    expect(changed).toBe(true);
  }
}

async function financialFixture() {
  const f = await clinicFixture();
  await query(activation);
  await db.updateService(f.a, { category: "before-no-rate" });
  const invoice = await createInvoice(f, "YER", await now(), [[f.a, 10_000]]);
  async function collect() {
    await db.updateService(f.a, { category: "syn-material" });
    await receipt(f, invoice, 10_000, await now());
  }
  return { f, collect };
}

it("calculates the actual payroll draft from a consistent state during a reclassification and collection", async () => {
  const { f, collect } = await financialFixture();
  const write = () => draft(f, month(0), "YER");
  const raced = await duringCategoryRead(collect, write);
  expect([0, 3_200]).toContain(raced.item?.commissionsMinor ?? 0);
  expect((await write()).item?.commissionsMinor).toBe(3_200);
});

it("rejects a mixed-state manual payout and permits exactly one subsequent 3,200 payout", async () => {
  const { f, collect } = await financialFixture();
  // The published manual settlement guard uses the earned balance when a payroll claim exists.
  const at = await now();
  const old = await createInvoice(f, "YER", at, [[f.b, 10_000]]);
  await receipt(f, old, 10_000, at);
  await pay(f, month(0), 3_200);

  const expense = (amountMinor: number) => db.recordExpense({
    category: "commission", partyId: f.doctor, payeeText: "SYN", amountMinor,
    currency: "YER", baseCurrency: "YER", exchangeRate: 1, payableId: null, note: null, createdBy: f.session.username,
  });
  const unsafe = await duringCategoryRead(collect, () => expense(4_000));
  expect(unsafe).toMatchObject({ expense: null, reason: "exceeds_party_balance" });
  expect(await report(f, month(0), "YER")).toMatchObject({ netEarnedMinor: 6_400, paidMinor: 3_200, dueMinor: 3_200 });
  const payouts = await Promise.all([expense(3_200), expense(3_200)]);
  expect(payouts.filter(result => result.expense !== null)).toHaveLength(1);
  expect(payouts.filter(result => result.reason === "exceeds_party_balance")).toHaveLength(1);
  expect(await report(f, month(0), "YER")).toMatchObject({ paidMinor: 6_400, dueMinor: 0 });
});

it("refuses approval when the frozen draft exceeds the balance before and after a concurrent collection", async () => {
  const { f, collect } = await financialFixture();
  await db.updateService(f.b, { category: "before-no-rate" });
  const at = await now();
  const old = await createInvoice(f, "YER", at, [[f.b, 10_000]]);
  const original = await receipt(f, old, 10_000, at);
  const { item, run } = await draft(f, month(0), "YER");
  expect(item?.commissionsMinor).toBe(4_000);
  await receipt(f, old, 10_000, await now(), original);

  await expect(duringCategoryRead(collect, () => payroll.approvePayrollRun(run.id, f.session)))
    .rejects.toMatchObject({ code: "stale_commission" });
  expect((await payroll.getPayrollRunById(run.id))?.status).toBe("draft");
  expect((await draft(f, month(0), "YER")).item?.commissionsMinor).toBe(3_200);
});

it("rechecks the approved claim inside an item or batch payout and replays a concurrent request once", async () => {
  const { f, collect } = await financialFixture();
  await db.updateService(f.b, { category: "before-no-rate" });
  const at = await now();
  const old = await createInvoice(f, "YER", at, [[f.b, 10_000]]);
  const original = await receipt(f, old, 10_000, at);
  const { item, run } = await draft(f, month(0), "YER");
  expect(item?.commissionsMinor).toBe(4_000);
  await payroll.approvePayrollRun(run.id, f.session);
  await receipt(f, old, 10_000, await now(), original);
  await expect(duringCategoryRead(collect, () => payroll.disburseEntireRun(run.id, {
    clientRequestId: "synthetic-catalog-race-batch",
  }, f.session))).rejects.toMatchObject({ code: "doctor_already_paid" });
  const input = { components: { commissionMinor: 3_200 }, clientRequestId: "synthetic-catalog-race-item" };
  const outcomes = await Promise.all([
    payroll.disbursePayrollItem(item!.id, input, f.session), payroll.disbursePayrollItem(item!.id, input, f.session),
  ]);
  expect(outcomes[0].id).toBe(outcomes[1].id);
  expect(await report(f, month(0), "YER")).toMatchObject({ paidMinor: 3_200, dueMinor: 0 });
});

it("rechecks live authority on a serialization retry and rolls back the first draft", async () => {
  const { f, collect } = await financialFixture();
  await collect();
  const period = await payroll.getOrCreatePayrollPeriod(month(0), f.session);
  let checks = 0;
  const authorize = Object.assign(async () => ++checks === 1, { isCurrent: () => true });
  let injected = false;
  const before = Client.prototype.query;
  const intercepted = vi.spyOn(Client.prototype, "query").mockImplementation(new Proxy(before, {
    apply(target, client, args) {
      const result = Reflect.apply(target, client, args);
      if (!injected && typeof args[0] === "string" && args[0].includes("INSERT INTO hr_payroll_items")) {
        injected = true;
        return Promise.resolve(result).then(() => Reflect.apply(target, client, [
          "DO $$ BEGIN RAISE EXCEPTION 'synthetic serialization conflict' USING ERRCODE='40001'; END $$",
        ]));
      }
      return result;
    },
  }));
  try {
    await expect(payroll.calculatePayrollRun(period.id, "YER", f.session, authorize))
      .rejects.toMatchObject({ code: "authority_changed" });
  } finally {
    intercepted.mockRestore();
  }
  expect(checks).toBe(2);
  expect((await query("SELECT id FROM hr_payroll_runs WHERE period_id=$1", [period.id])).rows).toEqual([]);
});

it("does not replay a manual cash voucher after losing its commit acknowledgement", async () => {
  const { f, collect } = await financialFixture();
  await collect();
  let cashClient: Client | undefined;
  let commits = 0;
  const before = Client.prototype.query;
  const intercepted = vi.spyOn(Client.prototype, "query").mockImplementation(new Proxy(before, {
    apply(target, client, args) {
      if (typeof args[0] === "string" && args[0].includes("INSERT INTO expenses")) cashClient = client;
      const result = Reflect.apply(target, client, args);
      if (client === cashClient && args[0] === "COMMIT") {
        commits++;
        return Promise.resolve(result).then(() => { throw Object.assign(new Error("synthetic lost acknowledgement"), { code: "ECONNRESET" }); });
      }
      return result;
    },
  }));
  try {
    await expect(db.recordExpense({
      category: "commission", partyId: f.doctor, payeeText: "SYN", amountMinor: 3_200,
      currency: "YER", baseCurrency: "YER", exchangeRate: 1, payableId: null, note: null, createdBy: f.session.username,
    })).rejects.toMatchObject({ code: "ECONNRESET" });
  } finally {
    intercepted.mockRestore();
  }
  expect(commits).toBe(1);
  expect(await report(f, month(0), "YER")).toMatchObject({ paidMinor: 3_200, dueMinor: 0 });
});
