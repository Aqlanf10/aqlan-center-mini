import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { validatePostgresTestTarget } from "./_safe-target";
import { dropPublicSchema, stubPostgresEnv } from "./_setup";
import { purchaseTestSession } from "./_inventory-purchase-session";

const target = validatePostgresTestTarget(process.env);
stubPostgresEnv();
vi.mock("server-only",()=>({}));
const db = await import("../../lib/db");
const payroll = await import("../../lib/hr-payroll");
const hr = await import("../../lib/hr");
const contracts = await import("../../lib/hr-contracts-attendance");
let subject: number, other: number, staff: number, peer: number, contract: number, run: number;
beforeAll(async () => {
  await dropPublicSchema(target.testUrl.toString());
  await db.ensureSchema();
  subject = (await purchaseTestSession("ops-one","cashier")).userId;
  other = (await purchaseTestSession("ops-two","reception")).userId;
  const q = (sql: string, args?: unknown[]) => db.getPool().query(sql,args);
  staff = (await q("INSERT INTO hr_staff(user_id,full_name,created_by) VALUES($1,'Synthetic employee one','test') RETURNING id",[subject])).rows[0].id;
  peer = (await q("INSERT INTO hr_staff(user_id,full_name,created_by) VALUES($1,'Synthetic employee two','test') RETURNING id",[other])).rows[0].id;
  contract = (await q(`INSERT INTO hr_contracts(staff_id,contract_number,template_kind,title,status,start_date,end_date,compensation_kind,created_by)
      VALUES($1,'SYN-CON-001','support_staff','Synthetic contract','approved',CURRENT_DATE,CURRENT_DATE+8,'salary','test') RETURNING id`,[staff])).rows[0].id;
  const period = (await q("INSERT INTO hr_payroll_periods(period_key,name,start_date,end_date,created_by) VALUES('2034-03','Synthetic March','2034-03-01','2034-03-31','test') RETURNING id")).rows[0].id;
  run = (await q("INSERT INTO hr_payroll_runs(period_id,currency,status,created_by) VALUES($1,'YER','approved','test') RETURNING id",[period])).rows[0].id;
  await q(`INSERT INTO hr_payroll_items(run_id,staff_id,currency,base_salary_minor,net_due_minor,remaining_minor)
    VALUES($1,$2,'YER',11000,11000,11000),($1,$3,'YER',87000,87000,87000)`,[run,staff,peer]);
},120_000);
afterAll(async ()=>{ await db.resetPoolForTesting(); });

it("resolves the contract and approved payroll from the current employee account link, excluding peers and drafts", async () => {
  expect((await hr.listStaff({includePayTerms:true,employeeUserId:subject})).map(row=>row.id)).toEqual([staff]);
  expect((await contracts.getContract(contract,subject))?.id).toBe(contract);
  expect(await contracts.getContract(contract,other)).toBeNull();
  expect((await payroll.listPayrollItems(run,subject)).map(row=>[row.staffName,row.netDueMinor])).toEqual([["Synthetic employee one",11000]]);
  expect((await payroll.listPayrollItems(run,other)).map(row=>[row.staffName,row.netDueMinor])).toEqual([["Synthetic employee two",87000]]);
  expect(await payroll.listPayrollItems(run,9999999)).toEqual([]);
  const workforce = await payroll.getHrReportSummary({contracts:true,payroll:false},other);
  expect(workforce.expiringContracts).toEqual([]);
  expect(workforce.payrollSummaryByCurrency).toEqual([]);
  expect((await payroll.getHrReportSummary({contracts:true,payroll:false},subject)).expiringContracts.map(r=>r.id)).toContain(String(contract));
  await db.getPool().query("UPDATE hr_payroll_runs SET status='draft' WHERE id=$1",[run]);
  expect(await payroll.listPayrollItems(run,subject)).toEqual([]);
  await db.getPool().query("UPDATE hr_staff SET user_id=NULL WHERE id=$1",[staff]);
  expect(await contracts.getContract(contract,subject)).toBeNull();
});
