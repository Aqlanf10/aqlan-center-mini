import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import * as db from "../../lib/db";
import { staffAccessTarget, updateStaffAccess } from "../../lib/staff-access-store";
import { commandStaffShiftClose, commandStaffShiftOpen, readStaffShifts } from "../../lib/staff-shifts";

vi.mock("server-only", () => ({}));
const submitted = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock("../../lib/session", async original => ({ ...await original<typeof import("../../lib/session")>(),
  requireSession: () => Promise.resolve(submitted.session),
}));
import { POST as postJournal, GET as readJournal } from "../../app/api/accounting/route";
import { revalidateSessionInTransaction } from "../../lib/session";
import { withTransaction } from "../../lib/transactions";
let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let owner: SessionPayload, actor: SessionPayload, coworker: SessionPayload;
async function change(grants: Record<string, boolean>) {
  const { revision } = await staffAccessTarget(owner, actor.userId);
  await updateStaffAccess(owner, actor.userId, { reason: "SYN scope review", expectedRevision: revision, grants });
}
beforeAll(async () => {
  fixture = await openBackupTimestampFixture(process.env);
  vi.stubEnv("DATABASE_URL", fixture.source.options.connectionString!);
  vi.stubEnv("SKIP_SEED","true");
  vi.stubEnv("SESSION_SECRET","SYN-shift-scope-owner-credential-version-secret");
  await db.ensureSchema();
  async function actorFor(username:string,role:string): Promise<SessionPayload> {
    const {rows:[row]} = await fixture.source.query("INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$1,'synthetic-disabled',$2) RETURNING id",[username,role]);
    return {username,role,userId:row.id,credentialVersion:sessionCredentialVersion("synthetic-disabled"),expiresAt:Date.now()+3600_000};
  }
  owner=await actorFor("SYN-shift-owner","admin");
  actor=await actorFor("SYN-shift-assistant","assistant");
  coworker=await actorFor("SYN-shift-coworker","assistant");
  bindTestStaffOwner(owner.userId, owner.credentialVersion!);
}, 120_000);
afterAll(async () => { try { await db.resetPoolForTesting(); } finally { vi.unstubAllEnvs(); await fixture?.close(); } });

it("separates totals, independent details, blind closing and same-session revocation", async () => {
  await change({"finance.shifts.operate":true});
  await expect(commandStaffShiftOpen(coworker, {opening:{YER:"50"}})).rejects.toMatchObject({status:403});
  const open=await commandStaffShiftOpen(actor, {opening:{YER:"50"}});
  const blind=await readStaffShifts(actor);
  expect(blind.open).toEqual({id:open.id});
  expect(blind.drawer).toBeNull();
  const mismatched=await commandStaffShiftClose(actor,{id:open.id,counted:{YER:"10"}}).catch(error=>error);
  expect(mismatched).toMatchObject({code:"difference_reason_required"});
  expect(mismatched.expected).toBeUndefined();
  expect(mismatched.difference).toBeUndefined();

  await fixture.source.query(`INSERT INTO expenses(voucher_number,shift_id,category,payee_text,currency,amount_minor,exchange_rate,base_amount_minor,base_currency,note)
      VALUES('SYN-shift-voucher',$1,'rent','SYN-private-payee','YER',10,1,10,'YER','SYN-private-note')`,[open.id]);
  await change({"finance.shifts.view":true});
  const totals=await readStaffShifts(actor);
  expect(totals.drawer?.expected.YER).toBe(40);
  expect(totals).not.toHaveProperty("expenses");
  expect(totals).not.toHaveProperty("payments");
  expect(JSON.stringify(totals)).not.toContain("SYN-private-");
  await change({"finance.expenses.view":true});
  expect((await readStaffShifts(actor)).expenses?.map(row=>row.payeeText)).toEqual(["SYN-private-payee"]);
  await change({"finance.shifts.operate":false,"finance.expenses.view":false});
  await expect(commandStaffShiftClose(actor,{id:open.id,counted:{YER:"40"}})).rejects.toMatchObject({status:403});
  expect((await readStaffShifts(actor)).expenses).toBeUndefined();
  expect((await db.getShift(open.id))?.status).toBe("open");
  await commandStaffShiftClose(owner,{id:open.id,counted:{YER:"40"}});
  const audit=await fixture.source.query("SELECT action,actor FROM audit_log WHERE entity='shift' AND entity_id=$1 ORDER BY id",[String(open.id)]);
  expect(audit.rows).toEqual([{action:"shift.open",actor:actor.username},{action:"shift.close",actor:owner.username}]);
}, 90_000);

it("posts an independent journal grant atomically while account reports stay private", async () => {
  const request = () => new Request("http://localhost/api/accounting", { method: "POST", headers: { "Content-Type":"application/json" },
    body: JSON.stringify({date:"2027-01-08", description:"SYN-noncash-adjustment", lines:[
      { accountCode:"1111", currency:"YER", amount:"31", side:"debit" },
      { accountCode:"3101", currency:"YER", amount:"31", side:"credit" },
    ]}) });
  const current = async () => { submitted.session = await withTransaction(db.getPool(), c => revalidateSessionInTransaction(actor, c)); };
  await change({"finance.journal.post":true});
  await current();
  const result=await postJournal(request());
  expect(result.status).toBe(201);
  const {id}=await result.json();
  const ledger=await fixture.source.query("SELECT journal_manual.description, count(*)::int AS lines FROM journal_manual JOIN journal_manual_lines ON entry_id=journal_manual.id WHERE journal_manual.id=$1 GROUP BY description",[id]);
  expect(ledger.rows).toEqual([{description:"SYN-noncash-adjustment",lines:2}]);
  expect((await readJournal(new Request("http://localhost/api/accounting"))).status).toBe(403);
  await change({"finance.journal.post":false});
  // The submitted request keeps the earlier allowed decision. The command re-proves it under its account lock.
  expect((await postJournal(request())).status).toBe(403);
  expect((await fixture.source.query("SELECT count(*)::int AS n FROM journal_manual WHERE description='SYN-noncash-adjustment'")).rows[0].n).toBe(1);
  expect((await fixture.source.query("SELECT actor FROM audit_log WHERE action='journal.manual' AND entity_id=$1",[String(id)])).rows).toEqual([{actor:actor.username}]);
});

it("a current assistant's invoice and print grants cover today's own scope and never the excluded patient", async () => {
  const { readEmployeeInvoiceList, readEmployeeInvoice, recordEmployeeInvoicePrint, readEmployeeDayPayments } = await import("../../lib/staff-financial-documents");
  const {rows:patients}=await fixture.source.query("INSERT INTO patients(patient_number,full_name) VALUES ('SYN-invoice-fin-doc-1','SYN-authorized'),('SYN-invoice-fin-doc-2','SYN-private') RETURNING id,full_name");
  const [one,two]=patients;
  await fixture.source.query("INSERT INTO visits(patient_id,patient_name) VALUES($1,$2)",[one.id,one.full_name]);
  const {rows:invoices}=await fixture.source.query("INSERT INTO invoices(patient_id,invoice_number,total_minor,note) VALUES ($1,'SYN-IN-A',700,'SYN-internal'),($2,'SYN-IN-B',900,'SYN-foreign') RETURNING id",[one.id,two.id]);
  const shift = await commandStaffShiftOpen(owner, {opening:{YER:"0"}});
  await fixture.source.query(`INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,kind,amount_minor,currency,exchange_rate,base_amount_minor,base_currency,method)
    VALUES('SYN-receipt-visible',$1,$2,$5,'payment',40,'YER',1,40,'YER','cash'),
          ('SYN-receipt-private',$3,$4,$5,'payment',80,'YER',1,80,'YER','cash')`,
    [one.id,invoices[0].id,two.id,invoices[1].id,shift.id]);
  await change({"finance.payments.view":true});
  expect((await readEmployeeDayPayments(actor,null)).payments.map(row=>row.receiptNumber)).toEqual(["SYN-receipt-visible"]);
  await change({"finance.payments.view":false});
  await expect(readEmployeeDayPayments(actor,null)).rejects.toMatchObject({status:403});
  await change({"finance.invoices.view":true});
  expect(await readEmployeeInvoiceList(actor,one.id)).toMatchObject([{invoiceNumber:"SYN-IN-A",totalMinor:700}]);
  expect(JSON.stringify(await readEmployeeInvoiceList(actor,one.id))).not.toContain("SYN-internal");
  await expect(readEmployeeInvoiceList(actor,two.id)).rejects.toMatchObject({status:403});
  await expect(recordEmployeeInvoicePrint(actor,invoices[0].id)).rejects.toMatchObject({status:403});
  await change({"finance.invoices.print":true});
  expect(await recordEmployeeInvoicePrint(actor,invoices[0].id)).toBe(0);
  expect(await readEmployeeInvoice(actor,invoices[1].id,true)).toBeNull();
  expect(await recordEmployeeInvoicePrint(actor,invoices[1].id)).toBeNull();
  await change({"finance.invoices.print":false});
  await expect(recordEmployeeInvoicePrint(actor,invoices[0].id)).rejects.toMatchObject({status:403});
  expect((await fixture.source.query("SELECT doc_id FROM document_prints WHERE doc_type='invoice'")).rows).toEqual([{doc_id:String(invoices[0].id)}]);
});

it("allows issuing a disbursement independently of its print and compensating entry and rejects a stale command",async()=>{
  const {POST, DELETE: cancel} = await import("../../app/api/expenses/route");
  const {recordStaffVoucherPrint}=await import("../../lib/staff-expense-command");
  const current=async()=>{submitted.session=await withTransaction(db.getPool(),c=>revalidateSessionInTransaction(actor,c));};
  const form=(body:object,method:string)=>new Request("http://localhost/api/expenses",{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const issue=()=>POST(form({category:"rent",payee:"SYN-operating-cost",amount:"36",currency:"YER"},"POST"));
  await change({"finance.expenses.create":true});await current();
  const posted=await issue();
  expect(posted.status).toBe(201);
  const voucher=await posted.json();
  await expect(recordStaffVoucherPrint(actor,voucher.id)).rejects.toMatchObject({status:403});
  expect((await cancel(form({id:voucher.id,reason:"SYN-error"},"DELETE"))).status).toBe(403);
  await change({"finance.expenses.create":false});
  expect((await issue()).status).toBe(403);
  expect((await fixture.source.query("SELECT count(*)::int AS n FROM expenses WHERE payee_text='SYN-operating-cost'")).rows[0].n).toBe(1);
  await change({"finance.expenses.view":true,"finance.expenses.print":true,"finance.expenses.void":true});await current();
  expect(await recordStaffVoucherPrint(actor,voucher.id)).toBe(0);
  expect((await cancel(form({id:voucher.id,reason:"SYN-error"},"DELETE"))).status).toBe(200);
  await change({"finance.expenses.print":false,"finance.expenses.void":false});
  await expect(recordStaffVoucherPrint(actor,voucher.id)).rejects.toMatchObject({status:403});
  expect((await cancel(form({id:voucher.id,reason:"SYN-repeat"},"DELETE"))).status).toBe(403);
  const entries=await fixture.source.query("SELECT amount_minor::int AS amount FROM expenses WHERE id=$1 OR reversal_of_id=$1 ORDER BY id",[voucher.id]);
  expect(entries.rows.map(row=>row.amount)).toEqual([36,-36]);
});
