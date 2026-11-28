import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { clinicDateString } from "../../lib/schedule";
import type { SessionPayload } from "../../lib/auth";
const auth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock(import("../../lib/session"), async original => ({ ...(await original()), requireSession: async () => auth.session }));
vi.mock("server-only", () => ({}));
assertRealPostgresUrl();
stubPostgresEnv();
process.env.SESSION_SECRET ??= "synthetic-material-payroll-local-fixture-only";
const db = await import("../../lib/db");
const { GET, POST } = await import("../../app/api/settings/material-service-rates/route");
const { clinicFixture, createInvoice, receipt, report, draft, month, pay, historicalPayment, query } = await import("./_material-payroll-fixture");
const schemaSql = readFileSync(new URL("../../migrations/0143_service_material_rate_history.sql", import.meta.url), "utf8");
const activateSql = readFileSync(new URL("../../migrations/proposals/activate-service-material-history.sql", import.meta.url), "utf8");
async function installSchema() {
  const { rows: [state] } = await query("SELECT to_regclass('public.commission_material_switch_history') IS NOT NULL AS installed");
  if (!state.installed) await query(schemaSql);
}
const activate = () => query(activateSql);
const change = (serviceId:number,rateBp:number|null,revision:string|null) => POST(new Request("http://localhost/api/settings/material-service-rates",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({serviceId,rateBp,revision,reason:"SYN tested decision"}),
}));
const now = async () => (await query("SELECT clock_timestamp()::text AS at")).rows[0].at as string;
beforeEach(async () => {
  await db.resetPoolForTesting();
  await dropPublicSchema(process.env.TEST_DATABASE_URL!);
  await db.ensureSchema();
  await installSchema();
});
afterAll(() => db.resetPoolForTesting());

describe("effective-dated service consumption in the published payroll pathway", () => {
  it("requires activation and an admitted admin before a Settings change", async () => {
    const f = await clinicFixture();
    auth.session = f.session;
    expect(await (await GET()).json()).toEqual({ enabled: false, rates: [] });
    expect((await change(f.a, 1000, null)).status).toBe(409);
    await activate();
    await activate();
    expect((await query("SELECT COUNT(*)::int AS count FROM commission_material_switch_history")).rows).toEqual([{ count: 1 }]);
    auth.session = null;
    expect((await GET()).status).toBe(401);
    auth.session = { ...f.session, role: "reception" };
    expect((await change(f.a, 1000, null)).status).toBe(403);
    expect((await query("SELECT COUNT(*)::int AS count FROM service_material_rate_history")).rows).toEqual([{ count: 0 }]);
  });

  it("keeps the paid published balance through upgrade and a future settings change", async () => {
    const f=await clinicFixture();
    const item = await historicalPayment(f);
    await activate();
    auth.session=f.session;
    expect((await change(f.a,0,null)).status).toBe(200);
    await query("UPDATE settings SET value='off' WHERE key='finance.commission_material_rate'");
    expect(await report(f,month(-1),"YER")).toMatchObject({netEarnedMinor:1_200,paidMinor:1_200,dueMinor:0,materialRateCostMinor:2_000});
    expect((await draft(f,month(0),"YER")).item?.commissionsMinor ?? 0).toBe(0);
    expect((await query("SELECT commissions_minor::int AS earned,paid_minor::int AS paid FROM hr_payroll_items WHERE id=$1",[item])).rows)
      .toEqual([{earned:1200,paid:1200}]);
  });

  it("pays 4,360 once, opens a zero draft, then pays only 5,000 for the next exempt/nonexempt pair",async()=>{
    const f=await clinicFixture(); await activate(); auth.session=f.session;
    const a=await (await change(f.a,2000,null)).json();
    const b=await (await change(f.b,1000,null)).json();
    expect([a.ok,b.ok]).toEqual([true,true]);
    const at=await now();
    const mixed=await createInvoice(f,"YER",at,[[f.a,8000],[f.b,5000]]);
    await receipt(f,mixed,13000,at);
    expect(await report(f,month(0),"YER")).toMatchObject({netEarnedMinor:4360,materialRateCostMinor:2100,dueMinor:4360});
    const item = await pay(f,month(0),4360);
    expect(await report(f,month(0),"YER")).toMatchObject({paidMinor:4360,dueMinor:0});
    const today = clinicDateString(new Date(), db.CLINIC_TIME_ZONE);
    const monthToDate = await db.commissionReport(month(0) + "-01", today);
    expect(monthToDate.find(r => r.doctorId === f.doctor && r.currency === "YER"))
      .toMatchObject({ paidMinor: 4_360, dueMinor: 0 });
    expect((await draft(f,month(1),"YER")).item?.commissionsMinor ?? 0).toBe(0);
    const zero=await (await change(f.a,0,a.revision)).json();
    expect(zero.ok).toBe(true);
    expect((await change(f.a,null,a.revision)).status).toBe(409);
    const next = month(1)+"-05T09:00:00Z";
    const invoice=await createInvoice(f,"YER",next,[[f.a,8000],[f.b,5000]]);
    await receipt(f,invoice,13000,next);
    expect(await report(f,month(1),"YER")).toMatchObject({netEarnedMinor:5000,materialRateCostMinor:500,dueMinor:5000});
    expect((await draft(f,month(1),"YER")).item?.commissionsMinor).toBe(5000);
    expect((await query("SELECT paid_minor::int AS paid FROM hr_payroll_items WHERE id=$1",[item])).rows).toEqual([{paid:4360}]);
    expect((await (await GET()).json()).rates.find((r:{serviceId:number})=>r.serviceId===f.a)).toMatchObject({rateBp:0,revision:zero.revision});
  });

  it("shows a late payout only from its cash date and keeps it credited to the run it settled", async () => {
    const f = await clinicFixture();
    const oldMonth = month(-1), oldTime = oldMonth + "-10T09:00:00Z";
    const oldInvoice = await createInvoice(f, "YER", oldTime, [[f.a, 10000]], 2000);
    await receipt(f, oldInvoice, 10000, oldTime);
    await activate();
    auth.session = f.session;
    await pay(f, oldMonth, 1200);
    expect(await report(f, oldMonth, "YER")).toMatchObject({ netEarnedMinor: 1200, paidMinor: 0, dueMinor: 1200 });

    const today = clinicDateString(new Date(), db.CLINIC_TIME_ZONE);
    const dayBefore = new Date(today + "T00:00:00Z");
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const ledger = async (end: string) => (await db.commissionReport("1970-01-01", end))
      .find(row => row.doctorId === f.doctor && row.currency === "YER");
    expect(await ledger(dayBefore.toISOString().slice(0, 10))).toMatchObject({ paidMinor: 0, dueMinor: 1200 });
    expect(await ledger(today)).toMatchObject({ paidMinor: 1200, dueMinor: 0 });

    await change(f.a, 2000, null);
    await change(f.b, 1000, null);
    const at = await now();
    const newInvoice = await createInvoice(f, "YER", at, [[f.a, 8000], [f.b, 5000]]);
    await receipt(f, newInvoice, 13000, at);
    expect(await ledger(today)).toMatchObject({ paidMinor: 1200, dueMinor: 4360 });
    expect(await report(f, month(0), "YER")).toMatchObject({ netEarnedMinor: 4360, paidMinor: 1200 });
    expect((await draft(f, month(0), "YER")).item?.commissionsMinor).toBe(4360);
    await pay(f, month(0), 4360);
    expect(await ledger(today)).toMatchObject({ paidMinor: 5560, dueMinor: 0 });
  });

  it("keeps a one-minor-unit commission when a rate edit separates two half receipts with consumption off", async () => {
    const f = await clinicFixture(1);
    await query("UPDATE settings SET value='off' WHERE key='finance.commission_material_rate'");
    await activate();
    auth.session = f.session;
    const initial = await (await change(f.a, 1000, null)).json();
    const invoice = await createInvoice(f, "YER", await now(), [[f.a, 100]]);
    const first = await receipt(f, invoice, 50, await now());
    await change(f.a, 2000, initial.revision);
    await receipt(f, invoice, 50, await now());
    expect(await report(f, month(0), "YER")).toMatchObject({ earnedMinor: 1, netEarnedMinor: 1, materialRateCostMinor: 15 });
    expect((await draft(f, month(0), "YER")).item?.commissionsMinor).toBe(1);
    await receipt(f, invoice, 50, await now(), first);
    expect(await report(f, month(0), "YER")).toMatchObject({ earnedMinor: 1, netEarnedMinor: 1, materialRateCostMinor: 10 });
  });

  it("reverses a partial receipt at its original rate after an exemption",async()=>{
    const f=await clinicFixture(); await activate(); auth.session=f.session;
    const at=await now(), inv=await createInvoice(f,"YER",at,[[f.a,10000]],2000);
    const first=await receipt(f,inv,5000,at);
    await change(f.a,0,null);
    await receipt(f,inv,5000,await now());
    expect(await report(f,month(0),"YER")).toMatchObject({netEarnedMinor:2880,materialRateCostMinor:800});
    await receipt(f,inv,2500,await now(),first);
    expect(await report(f,month(0),"YER")).toMatchObject({netEarnedMinor:2240,materialRateCostMinor:400});
    expect((await draft(f,month(0),"YER")).item?.commissionsMinor).toBe(2240);
  });

  it("restores the original cutoff and versions, with no new earnings or switch revisions",async()=>{
    const f=await clinicFixture(); await activate(); auth.session=f.session;
    const changeA=await (await change(f.a,2000,null)).json();
    expect(changeA.ok).toBe(true);
    expect((await (await change(f.b,1000,null)).json()).ok).toBe(true);
    const at=await now(), inv=await createInvoice(f,"YER",at,[[f.a,8000],[f.b,5000]]);
    await receipt(f,inv,13000,at);
    await pay(f,month(0),4360);
    await change(f.a,0,changeA.revision);
    await query("UPDATE settings SET value='off' WHERE key='finance.commission_material_rate'");
    await query("UPDATE settings SET value='on' WHERE key='finance.commission_material_rate'");
    const history = async (table: "commission_material_switch_history"|"service_material_rate_history") =>
      (await query(`SELECT to_jsonb(h) AS revision FROM ${table} h ORDER BY id`)).rows;
    const switches=await history("commission_material_switch_history"), services=await history("service_material_rate_history");
    expect(switches).toHaveLength(3);
    const lines = [];
    for await (const line of db.backupSqlLines()) lines.push(line);
    const {prepareBackupSql} = await import("../../lib/restore/sql.mjs");
    const {sql} = prepareBackupSql(lines.join(""));
    await db.resetPoolForTesting();
    await dropPublicSchema(process.env.TEST_DATABASE_URL!);
    vi.stubEnv("SKIP_SEED","true");
    try {
      await db.ensureSchema();
      await installSchema();
      await query(sql);
      expect(await history("commission_material_switch_history")).toEqual(switches);
      expect(await history("service_material_rate_history")).toEqual(services);
      expect(await report(f,month(0),"YER")).toMatchObject({netEarnedMinor:4360,paidMinor:4360,dueMinor:0});
      expect((await draft(f,month(1),"YER")).item?.commissionsMinor ?? 0).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("takes 20% after the lab in all three currencies, including inherited rates, partial receipts and linked refunds",async()=>{
    const f=await clinicFixture(); await activate(); auth.session=f.session;
    const zero=await (await change(f.b,0,null)).json();
    const inherited=await (await change(f.b,null,zero.revision)).json();
    expect((await (await GET()).json()).rates.find((r:{serviceId:number})=>r.serviceId===f.b)).toMatchObject({rateBp:null,revision:inherited.revision});
    for (const currency of ["YER","SAR","USD"] as const) {
      const at=await now(), inv=await createInvoice(f,currency,at,[[currency==="USD"?f.b:f.a,10000]],2000);
      const first=await receipt(f,inv,5000,at);
      expect(await report(f,month(0),currency)).toMatchObject({earnedMinor:1600,materialRateCostMinor:800,netEarnedMinor:1280});
      await receipt(f,inv,5000,await now());
      expect(await report(f,month(0),currency)).toMatchObject({earnedMinor:3200,labCostMinor:2000,materialRateCostMinor:1600,netEarnedMinor:2560});
      expect((await draft(f,month(0),currency)).item?.commissionsMinor).toBe(2560);
      await receipt(f,inv,2500,await now(),first);
      expect(await report(f,month(0),currency)).toMatchObject({materialRateCostMinor:1200,netEarnedMinor:1920});
      expect((await draft(f,month(0),currency)).item?.commissionsMinor).toBe(1920);
    }
  });
});
