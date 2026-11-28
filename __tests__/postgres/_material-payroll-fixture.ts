import { expect } from "vitest";
import type { SessionPayload } from "../../lib/auth";
import { clinicDateString } from "../../lib/schedule";
import type { Currency } from "../../lib/money";
import * as db from "../../lib/db";
import * as payroll from "../../lib/hr-payroll";
import * as hr from "../../lib/hr";
import * as contracts from "../../lib/hr-contracts-attendance";
import { sessionCredentialVersion } from "../../lib/auth";

export const query = (sql: string, args: unknown[] = []) => db.getPool().query(sql, args);
export const id = async (sql: string, args: unknown[] = []) => Number((await query(sql, args)).rows[0].id);
export async function clinicFixture(percent = 40) {
  const actor = await id("INSERT INTO users(username,display_name,password_hash,role) VALUES('syn-material-owner','SYN owner','synthetic-hash','admin') RETURNING id");
  const session: SessionPayload = { userId: actor, username: "syn-material-owner", role: "admin", expiresAt: Date.now()+3600000,
    credentialVersion: sessionCredentialVersion("synthetic-hash") };
  const shift = await id(`INSERT INTO cashier_shifts(opened_by,opening_yer,opening_sar,opening_usd)
    VALUES('syn-material-owner',100000,100000,100000) RETURNING id`);
  const doctor = await id("INSERT INTO parties(kind,name,commission_percent) VALUES('doctor','SYN MATERIAL doctor',$1) RETURNING id", [percent]);
  const staff = await hr.createStaff({ fullName:"SYN MATERIAL doctor", phone:null, department:"doctors", jobTitle:"SYN",
    hireDate:"2000-01-01",workStatus:"active",endDate:null,contractKind:"commission",payTerms:null,note:null }, session);
  const contract = await contracts.createContract({staffId:staff.id,templateKind:"doctor_percentage",title:"SYN commission",
    startDate:"2000-01-01",compensationKind:"commission",doctorPartyId:doctor,commissionRatePercent:percent},session);
  await contracts.approveContract(contract.id,session);
  await contracts.transitionContractStatus(contract.id,"active","SYN activation",session);
  const a = await id("INSERT INTO services(name,category,price_minor) VALUES('SYN service A','syn-material',8000) RETURNING id");
  const b = await id("INSERT INTO services(name,category,price_minor) VALUES('SYN service B','syn-material',5000) RETURNING id");
  await query("INSERT INTO material_rate_history(category,rate_bp,effective_from,recorded_by) VALUES('syn-material',2000,'2000-01-01','SYN')");
  await query(`INSERT INTO settings(key,value) VALUES('finance.commission_material_rate','on')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
  return { session, shift, doctor, staff:staff.id, a, b };
}
export type Clinic = Awaited<ReturnType<typeof clinicFixture>>;
export function month(offset: number) {
  const [year,currentMonth] = clinicDateString(new Date(), db.CLINIC_TIME_ZONE).split("-").map(Number);
  return new Date(Date.UTC(year,currentMonth-1+offset,1)).toISOString().slice(0,7);
}
export async function createInvoice(f: Clinic, currency: Currency, at: string, items: [number,number][], lab = 0) {
  const tag = crypto.randomUUID();
  const p = await id("INSERT INTO patients(patient_number,full_name) VALUES($1,'SYN material') RETURNING id",[`M-${tag}`]);
  const total = items.reduce((sum,[,amount])=>sum+amount,0);
  const inv = await id(`INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,created_by,created_at)
    VALUES($1,$2,$3,0,$4,'SYN',$5) RETURNING id`,[tag,p,total,currency,at]);
  for (const [service,amount] of items) await query(`INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id,service_id)
    VALUES($1,'SYN material',1,$2,$2,$3,$4)`,[inv,amount,f.doctor,service]);
  if (lab) {
    const visit = await id(`INSERT INTO visits(patient_id,patient_name,doctor_id,invoice_id,status,arrived_at)
      VALUES($1,'SYN material',$2,$3,'done',$4) RETURNING id`,[p,f.doctor,inv,at]);
    await query(`INSERT INTO lab_orders(patient_id,lab_name,work_type,due_date,visit_id,doctor_id,status,cost_minor,cost_currency)
      VALUES($1,'SYN LAB','SYN work',$2::timestamptz::date,$3,$4,'delivered',$5,$6)`,[p,at,visit,f.doctor,lab,currency]);
  }
  return { p, inv, currency };
}
export async function receipt(f: Clinic, invoice: Awaited<ReturnType<typeof createInvoice>>, amount: number, at: string, reversal: number | null = null) {
  return id(`INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,kind,amount_minor,currency,
    exchange_rate,base_amount_minor,base_currency,method,created_by,created_at,reversal_of_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,1,$6,'YER','cash','SYN',$8,$9) RETURNING id`,
    [crypto.randomUUID(),invoice.p,invoice.inv,f.shift,reversal?"refund":"payment",amount,invoice.currency,at,reversal]);
}
export async function report(f: Clinic, period: string, currency: Currency) {
  const end = new Date(Date.parse(period+"-01T00:00:00Z"));
  end.setUTCMonth(end.getUTCMonth()+1,0);
  return (await db.commissionReport(period+"-01",end.toISOString().slice(0,10))).find(r=>r.doctorId===f.doctor && r.currency===currency);
}
export async function draft(f: Clinic, period: string, currency: Currency) {
  const p = await payroll.getOrCreatePayrollPeriod(period,f.session);
  const run = await payroll.calculatePayrollRun(p.id,currency,f.session);
  return { run, item:(await payroll.listPayrollItems(run.id)).find(i=>i.staffId===f.staff) };
}
export async function pay(f: Clinic, period: string, amount: number) {
  const {run,item}=await draft(f,period,"YER");
  expect(item?.commissionsMinor).toBe(amount);
  await payroll.approvePayrollRun(run.id,f.session);
  const voucher=await payroll.disbursePayrollItem(item!.id,{components:{commissionMinor:amount},clientRequestId:crypto.randomUUID()},f.session);
  expect(voucher.parts).toMatchObject([{component:"commission",amountMinor:amount}]);
  return item!.id;
}
export async function historicalPayment(f: Clinic) {
  const period=month(-1), at=period+"-10T09:00:00Z";
  const inv=await createInvoice(f,"YER",at,[[f.a,10_000]],2_000);
  await receipt(f,inv,10_000,at);
  expect(await report(f,period,"YER")).toMatchObject({earnedMinor:3_200,materialRateCostMinor:2_000,netEarnedMinor:1_200,dueMinor:1_200});
  const item=await pay(f,period,1_200);
  expect(await report(f,period,"YER")).toMatchObject({netEarnedMinor:1_200,paidMinor:1_200,dueMinor:0});
  return item;
}
