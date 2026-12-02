import { afterAll, beforeAll, expect, it } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { seedFinanceActor } from "../helpers/finance-actor";
import { cancelMistakenInvoice, reviewInvoiceCancellation } from "../../lib/invoice-cancellation";
import { withTransaction } from "../../lib/transactions";

assertRealPostgresUrl();
stubPostgresEnv();
const { cancellationHasAllocatedCash, ensureSchema, getPool, resetPoolForTesting } = await import("../../lib/db");
let shiftId: number;
let serial = 0;
async function insert(sql: string, args: unknown[] = []) {
  const { rows: [row] } = await getPool().query<{ id: number }>(sql, args);
  return row.id;
}
const patient = () => insert("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic patient') RETURNING id", [`COVER-${++serial}`]);
const invoice = (patientId: number, amount: number, currency = "YER") => insert(
  `INSERT INTO invoices(invoice_number,patient_id,total_minor,base_currency,created_at)
   VALUES($1,$2,$3,$4,'2026-03-01 12:00Z') RETURNING id`,
  [`COVER-I${++serial}`, patientId, amount, currency]);
function receipt(patientId: number, target: number | null, amount: number, currency: string, reversalId: number | null = null) {
  return insert(`INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,kind,amount_minor,currency,
     exchange_rate,base_amount_minor,base_currency,method,reversal_of_id,created_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,1,$6,'YER','cash',$8,'2026-03-02 12:00Z') RETURNING id`,
    [`COVER-R${++serial}`, patientId, target, shiftId, reversalId ? "refund" : "payment", amount, currency, reversalId]);
}
const covered = (owner: number, id: number) =>
  withTransaction(getPool(), client => cancellationHasAllocatedCash(client, owner, id));

beforeAll(async () => {
  await dropPublicSchema(assertRealPostgresUrl());
  await ensureSchema();
  shiftId = await insert("INSERT INTO cashier_shifts(opened_by,status) VALUES('synthetic','open') RETURNING id");
});
afterAll(async () => { await resetPoolForTesting(); });

it("holds actual coverage from a sibling's targeted cash, including an invoice without a doctor", async () => {
  const owner = await patient();
  const first = await invoice(owner, 100);
  const second = await invoice(owner, 100);
  const zero = await invoice(owner, 0);
  const usd = await invoice(owner, 100, "USD");
  const otherOwner = await patient();
  const unrelated = await invoice(otherOwner, 100);
  const payment = await receipt(owner, second, 60, "YER");
  expect(await covered(owner, first)).toBe(true);
  expect(await covered(owner, second)).toBe(false);
  expect(await covered(owner, usd)).toBe(false);
  expect(await covered(owner, zero)).toBe(false);
  expect(await covered(otherOwner, unrelated)).toBe(false);
  await receipt(owner, second, 60, "YER", payment);
  expect(await covered(owner, first)).toBe(false);
});

it("reserves earlier opening balances in the invoice currency before assigning cash", async () => {
  const owner = await patient();
  const first = await invoice(owner, 100);
  await getPool().query(`INSERT INTO patient_opening_balances(patient_id,currency,amount_minor,as_of_date)
    VALUES($1,'YER',80,'2026-02-01')`, [owner]);
  await receipt(owner, null, 80, "YER");
  expect(await covered(owner, first)).toBe(false);
  await receipt(owner, null, 1, "YER");
  expect(await covered(owner, first)).toBe(true);
});

it("checks sibling coverage when a legacy refund without an origin exhausts the candidate", async () => {
  const owner = await patient();
  const first = await invoice(owner, 20);
  const candidate = await invoice(owner, 5);
  await receipt(owner, first, 25, "YER");
  await getPool().query(`INSERT INTO payments(receipt_number,patient_id,shift_id,kind,amount_minor,currency,
     exchange_rate,base_amount_minor,base_currency,method,created_at)
     VALUES('COVER-LEGACY-R',$1,$2,'refund',7,'YER',1,7,'YER','cash','2026-03-03 12:00Z')`, [owner, shiftId]);
  // Net coverage of the candidate is zero. Without it the earlier invoice
  // would absorb all seven units of the refund instead of its current two.
  expect(await covered(owner, candidate)).toBe(true);

  const singleOwner = await patient();
  const only = await invoice(singleOwner, 5);
  await receipt(singleOwner, null, 5, "YER");
  await getPool().query(`INSERT INTO payments(receipt_number,patient_id,shift_id,kind,amount_minor,currency,
     exchange_rate,base_amount_minor,base_currency,method,created_at)
     VALUES('COVER-LEGACY-S',$1,$2,'refund',5,'YER',1,5,'YER','cash','2026-03-03 12:00Z')`, [singleOwner, shiftId]);
  expect(await covered(singleOwner, only)).toBe(false);
});

it("denies a reviewed cancellation queued behind an uncommitted grant revocation", async () => {
  const db = getPool();
  const actor = await seedFinanceActor(db, "synthetic-cancel-race");
  const target = await invoice(await patient(), 80);
  await db.query("UPDATE users SET permissions=$1 WHERE id=$2",
    [JSON.stringify({ canCancelMistakenInvoices: true }), actor.userId]);
  expect(await reviewInvoiceCancellation(target, actor)).toMatchObject({ canCancel: true, netMinor: 80 });

  const editor = await db.connect();
  try {
    await editor.query("BEGIN");
    const { rows: [row] } = await editor.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    await editor.query("UPDATE users SET permissions=$1 WHERE id=$2",
      [JSON.stringify({ canCancelMistakenInvoices: false }), actor.userId]);
    const pending = cancelMistakenInvoice(target, "Synthetic race test", actor)
      .then(() => "saved", error => error.status);
    await expect.poll(async () => (await db.query<{ blocked: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked",
      [row.pid])).rows[0].blocked, { timeout: 5_000 }).toBe(true);
    await editor.query("COMMIT");
    expect(await pending).toBe(403);
  } finally {
    await editor.query("ROLLBACK");
    editor.release();
  }
  expect((await db.query("SELECT status FROM invoices WHERE id=$1", [target])).rows).toEqual([{ status: "open" }]);
  expect((await db.query("SELECT id FROM audit_log WHERE action='invoice.cancel' AND entity_id=$1", [String(target)])).rowCount).toBe(0);
});
