import { afterAll, beforeAll, expect, it } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { withTransaction } from "../../lib/transactions";

assertRealPostgresUrl();
stubPostgresEnv();
const { ensureSchema, getPool, resetPoolForTesting } = await import("../../lib/db");
const { cancellationTouchesApprovedPay } = await import("../../lib/invoice-cancellation-payroll");
const pool = () => getPool();
const check = (id: number) => withTransaction(pool(), client => cancellationTouchesApprovedPay(client, id));
async function insert(sql: string, values: unknown[] = []) {
  return (await pool().query<{ id: number }>(sql, values)).rows[0].id;
}
let doctor = 0, other = 0, invoice = 0, unrelated = 0;
beforeAll(async () => {
  await dropPublicSchema(assertRealPostgresUrl());
  await ensureSchema();
  doctor = await insert("INSERT INTO parties(name,kind) VALUES ('Synthetic doctor A','doctor') RETURNING id");
  other = await insert("INSERT INTO parties(name,kind) VALUES ('Synthetic doctor B','doctor') RETURNING id");
  const patient = await insert("INSERT INTO patients(patient_number,full_name) VALUES ('STAFF-PAY-1','Synthetic patient') RETURNING id");
  async function bill(number: string, party: number | null) {
    const id = await insert(`INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,created_at)
      VALUES ($1,$2,10000,0,'YER','2026-01-15T09:00:00Z') RETURNING id`, [number, patient]);
    await pool().query(`INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id)
      VALUES($1,'Synthetic',1,10000,10000,$2)`, [id, party]);
    return id;
  }
  invoice = await bill("STAFF-PAY-A", doctor);
  unrelated = await bill("STAFF-PAY-NONE", null);
});
afterAll(async () => { await resetPoolForTesting(); });

it("guards doctor remuneration with payroll's party lock and becomes visible after a concurrent commit", async () => {
  expect(await check(invoice)).toBe(false);
  const writer = await pool().connect();
  try {
    await writer.query("BEGIN");
    await writer.query("SELECT id FROM parties WHERE id=$1 FOR UPDATE", [doctor]);
    await writer.query(`INSERT INTO payables(party_id,category,description,amount_minor,currency,base_amount_minor,base_currency)
      VALUES($1,'commission','Synthetic',1000,'YER',1000,'YER')`, [doctor]);
    const reader = await pool().connect();
    try {
      await reader.query("BEGIN");
      const pid = (await reader.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const pending = cancellationTouchesApprovedPay(reader, invoice);
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (!blocked && Date.now() < deadline) {
        blocked = (await pool().query<{ blocked: boolean }>("SELECT cardinality(pg_blocking_pids($1))>0 AS blocked", [pid])).rows[0].blocked;
      }
      await writer.query("COMMIT");
      expect(await pending).toBe(true);
      expect(blocked).toBe(true);
    } finally { await reader.query("ROLLBACK"); reader.release(); }
  } finally { await writer.query("ROLLBACK"); writer.release(); }
  expect(await check(unrelated)).toBe(false);
  await pool().query("DELETE FROM payables WHERE category='commission' AND party_id=$1", [doctor]);
});

it("holds frozen payroll with matching or missing historical identity and excludes a proven different doctor", async () => {
  const period = await insert(`INSERT INTO hr_payroll_periods(period_key,name,start_date,end_date,status,created_by)
    VALUES('2026-01','January synthetic','2026-01-01','2026-01-31','approved','test') RETURNING id`);
  const run = await insert("INSERT INTO hr_payroll_runs(period_id,currency,status,created_by) VALUES($1,'YER','approved','test') RETURNING id", [period]);
  const staff = await insert("INSERT INTO hr_staff(full_name,created_by) VALUES('Synthetic staff','test') RETURNING id");
  const item = await insert(`INSERT INTO hr_payroll_items(run_id,staff_id,currency,commissions_minor,pay_terms_snapshot)
    VALUES($1,$2,'YER',1000,$3::jsonb) RETURNING id`, [run, staff, JSON.stringify({ source: "contract", doctorPartyId: other })]);
  expect(await check(invoice)).toBe(false);
  await pool().query("UPDATE hr_payroll_items SET pay_terms_snapshot=$2::jsonb WHERE id=$1", [item, JSON.stringify({ source: "contract", doctorPartyId: doctor })]);
  expect(await check(invoice)).toBe(true);
  await pool().query("UPDATE hr_payroll_items SET pay_terms_snapshot='{}'::jsonb WHERE id=$1", [item]);
  expect(await check(invoice)).toBe(true);
  expect(await check(unrelated)).toBe(false);
});

it("holds a completed commission voucher for this doctor in the settlement currency", async () => {
  const patient = await insert("INSERT INTO patients(patient_number,full_name) VALUES ('STAFF-PAY-2','Synthetic B') RETURNING id");
  const paidInvoice = await insert(`INSERT INTO invoices(invoice_number,patient_id,total_minor,base_currency,created_at)
    VALUES ('STAFF-PAY-B',$1,10000,'YER','2026-02-01T08:00:00Z') RETURNING id`, [patient]);
  await pool().query(`INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id)
    VALUES($1,'Synthetic B',1,10000,10000,$2)`, [paidInvoice, other]);
  expect(await check(paidInvoice)).toBe(false);
  const shift = await insert("INSERT INTO cashier_shifts(opened_by,status) VALUES('synthetic','closed') RETURNING id");
  await pool().query(`INSERT INTO expenses(voucher_number,category,party_id,shift_id,amount_minor,currency,
    base_amount_minor,base_currency,payable_currency,created_at)
    VALUES('STAFF-PAY-V1','commission',$1,$2,25,'USD',1000,'YER','YER','2026-02-18T10:00:00Z')`, [other, shift]);
  expect(await check(paidInvoice)).toBe(true);
  expect(await check(unrelated)).toBe(false);
});

it("admits an earlier evidenced claim and a May payroll commitment for a June invoice, and holds ambiguous cash", async () => {
  const provider = await insert("INSERT INTO parties(name,kind) VALUES ('Synthetic evidenced doctor','doctor') RETURNING id");
  const owner = await insert("INSERT INTO patients(patient_number,full_name) VALUES ('STAFF-PAY-3','Synthetic C') RETURNING id");
  const claim = async (issued: string) => insert(`INSERT INTO payables(party_id,category,description,amount_minor,currency,base_amount_minor,base_currency,created_at)
    VALUES($1,'commission','Synthetic',100,'YER',100,'YER',$2) RETURNING id`, [provider, issued]);
  const prior = await claim("2026-04-01 12:00Z");
  await pool().query(`INSERT INTO audit_log(action,entity,entity_id,summary,actor) VALUES('payable.create','payable',$1,'test','test')`, [String(prior)]);
  const billed = await withTransaction(pool(), async client => {
    const { rows: [doc] } = await client.query<{id:number}>(`INSERT INTO invoices(invoice_number,patient_id,total_minor,base_currency,created_at)
      VALUES('STAFF-PAY-C',$1,10000,'YER','2026-06-01 12:00Z') RETURNING id`, [owner]);
    await client.query(`INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id)
      VALUES($1,'Synthetic C',1,10000,10000,$2)`, [doc.id, provider]);
    await client.query("INSERT INTO audit_log(action,entity,entity_id,summary,actor) VALUES('invoice.create','invoice',$1,'test','test')", [String(doc.id)]);
    return doc.id;
  });
  expect(await check(billed)).toBe(false);

  // June approval of May's payroll is a later claim with an explicit earning period.
  const pay = await claim("2026-06-05 12:00Z");
  const period = await insert(`INSERT INTO hr_payroll_periods(period_key,name,start_date,end_date,status,created_by)
    VALUES('2026-05','Synthetic May','2026-05-01','2026-05-31','approved','test') RETURNING id`);
  const run = await insert("INSERT INTO hr_payroll_runs(period_id,currency,status,created_by) VALUES($1,'YER','approved','test') RETURNING id", [period]);
  const staff = await insert("INSERT INTO hr_staff(full_name,created_by) VALUES('Synthetic staff C','test') RETURNING id");
  const payrollItem = await insert(`INSERT INTO hr_payroll_items(run_id,staff_id,currency,commissions_minor,commission_payable_id)
    VALUES($1,$2,'YER',100,$3) RETURNING id`, [run, staff, pay]);
  const shift = await insert("INSERT INTO cashier_shifts(opened_by,status) VALUES('synthetic','closed') RETURNING id");
  const exp = await insert(`INSERT INTO expenses(voucher_number,category,party_id,shift_id,amount_minor,currency,base_amount_minor,base_currency,payable_id,created_at)
    VALUES('STAFF-PAY-V2','commission',$1,$2,100,'YER',100,'YER',$3,'2026-06-06 12:00Z') RETURNING id`, [provider, shift, pay]);
  // Until the expense is linked to its immutable payroll component it is ambiguous.
  expect(await check(billed)).toBe(true);
  const disbursement = await insert(`INSERT INTO hr_payroll_disbursements(item_id,staff_id,currency,amount_minor,expense_id,disbursed_by)
    VALUES($1,$2,'YER',100,$3,'test') RETURNING id`, [payrollItem, staff, exp]);
  await pool().query(`INSERT INTO hr_payroll_disbursement_parts(disbursement_id,component,amount_minor,expense_id,payable_id)
    VALUES($1,'commission',100,$2,$3)`, [disbursement, exp, pay]);
  expect(await check(billed)).toBe(false);

  // The cash transaction can begin before issue and consult earnings afterward.
  // Its earlier stored date cannot override the later append-only posting event.
  const ambiguous = await claim("2026-06-01 11:59Z");
  await pool().query(`INSERT INTO audit_log(action,entity,entity_id,summary,actor) VALUES('payable.create','payable',$1,'test','test')`, [String(ambiguous)]);
  expect(await check(billed)).toBe(true);
});
