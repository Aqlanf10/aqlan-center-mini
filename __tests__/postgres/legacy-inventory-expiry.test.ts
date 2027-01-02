import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { LEGACY_INVENTORY_EXPIRY_SQL } from "../../lib/legacy-inventory-expiry-schema";
import { assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";
import { signerDoctorPartyId } from "./_signer";
import { resolveClinicZone } from "../../lib/clinicZone";
import { inventoryClinicDay } from "../../lib/inventory-domain/legacy-expiry-store";

assertRealPostgresUrl();
stubPostgresEnv();
const isolatedUrl = await createIsolatedDatabase("aqlan_legacy_inventory_expiry");
vi.stubEnv("DATABASE_URL", isolatedUrl);
vi.stubEnv("TEST_DATABASE_URL", isolatedUrl);
vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "false");
const db = await import("../../lib/db");

const actor = "SYN-EXPIRY";
const today = inventoryClinicDay();
const clinicZone = resolveClinicZone(process.env.CLINIC_TIME_ZONE);
const day = (offset: number) => new Date(Date.parse(today + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);

beforeAll(async () => { await db.ensureSchema(); }, 180_000);
afterAll(async () => { await db.resetPoolForTesting(); vi.unstubAllEnvs(); });

async function item() {
  return (await db.getPool().query<{ id: number }>("INSERT INTO inventory_items(name,min_level,created_by) VALUES($1,2,$2) RETURNING id", [`${actor}-${randomUUID()}`, actor])).rows[0].id;
}

async function receive(itemId: number, qty: number, expiryDate: string | null) {
  const receipt = await db.createInventoryMovement({ itemId, kind: "in", qty, expiryDate, createdBy: actor });
  expect(receipt.ok).toBe(true);
  if (!receipt.ok) throw Error(receipt.message);
  return receipt.movement.id;
}

async function counts() {
  return (await db.getPool().query(`SELECT
    (SELECT COUNT(*) FROM inventory_movements)::int AS stock,
    (SELECT COUNT(*) FROM audit_log)::int AS audits,
    (SELECT COUNT(*) FROM payables)::int AS payables,
    (SELECT COUNT(*) FROM invoices)::int AS invoices,
    (SELECT COUNT(*) FROM invoice_items)::int AS invoice_items,
    (SELECT COUNT(*) FROM visits WHERE signed_at IS NOT NULL)::int AS signed`)).rows[0];
}

async function clinical(itemId: number, quantity: number) {
  const pool = db.getPool();
  const patient = (await pool.query<{ id: number }>("INSERT INTO patients(patient_number,full_name) VALUES($1,$2) RETURNING id", [`SYN-${randomUUID()}`, actor])).rows[0].id;
  const visit = (await pool.query<{ id: number }>("INSERT INTO visits(patient_name,status,patient_id,arrived_at) VALUES($1,'seated',$2,NOW()) RETURNING id", [actor, patient])).rows[0].id;
  const service = (await pool.query<{ id: number }>("INSERT INTO services(name,price_minor,is_active,price_configured,category) VALUES($1,10000,TRUE,TRUE,'filling') RETURNING id", [`${actor}-${randomUUID()}`])).rows[0].id;
  await pool.query("INSERT INTO service_materials(service_id,item_id,qty_per_unit,created_by) VALUES($1,$2,$3,$4)", [service, itemId, quantity, actor]);
  await db.setVisitProcedures({
    visitId: visit,
    procedures: [{ serviceId:service, toothCode: null, surfaces: null, quantity: 1, unitPriceMinor: 10000, priceReason: null, doctorId: null, note: null, planItemId: null }],
    authority: { role: "admin", maxDiscountPercent: 10 }, overrides: [], billingCurrency: "YER", rates: { SAR: 140, USD: 530 },
  });
  const signer = await signerDoctorPartyId();
  return { id: visit, sign: () => db.signClinicalVisit({ visitId: visit, baseCurrency: "YER", signedBy: actor, signerDoctorPartyId: signer }) };
}

async function witness(itemId: number) {
  return (await db.getPool().query("SELECT id,kind,qty::text,legacy_issue_allocation FROM inventory_movements WHERE item_id=$1 ORDER BY id", [itemId])).rows;
}

describe("PG18 durable legacy stock expiry", () => {
  it("0178 upgrade adds nullable evidence without changing historical rows", async () => {
    const target = await createIsolatedDatabase("aqlan_legacy_inventory_expiry_upgrade");
    const client = new Client({connectionString:target,ssl:false});
    await client.connect();
    try {
      await client.query(`CREATE TABLE inventory_movements(
        id SERIAL PRIMARY KEY,item_id INTEGER NOT NULL,kind TEXT NOT NULL,qty NUMERIC(12,3) NOT NULL,
        expiry_date DATE, is_return BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await client.query("INSERT INTO inventory_movements(item_id,kind,qty,expiry_date) VALUES(1,'in',10,'2000-01-01'), (1,'out',1,NULL)");
      const before=(await client.query("SELECT id,item_id,kind,qty,expiry_date,is_return,created_at FROM inventory_movements ORDER BY id")).rows;
      await client.query(LEGACY_INVENTORY_EXPIRY_SQL);
      expect((await client.query("SELECT id,item_id,kind,qty,expiry_date,is_return,created_at FROM inventory_movements ORDER BY id")).rows).toEqual(before);
      expect((await client.query("SELECT legacy_issue_allocation FROM inventory_movements ORDER BY id")).rows).toEqual([{legacy_issue_allocation:null},{legacy_issue_allocation:null}]);
      await expect(client.query("UPDATE inventory_movements SET legacy_issue_allocation='{}'::jsonb WHERE kind='out'")).rejects.toThrow("legacy_inventory_issue_allocation_immutable");
    } finally { await client.end(); }
  });

  it("keeps total and eligible balance distinct; rejects an expired-only manual issue without mutation", async () => {
    const id = await item();
    await receive(id, 10, day(-2));
    const before = await counts();
    const history = await witness(id);
    expect(await db.createInventoryMovement({ itemId:id, kind:"out", qty:1, createdBy:actor })).toMatchObject({ ok:false, message: expect.stringContaining("الصالح للصرف") });
    expect(await counts()).toEqual(before);
    expect(await witness(id)).toEqual(history);
    const detail = await db.getInventoryItemDetail(id);
    expect(detail?.item).toMatchObject({ balance:10, status:"out", availability:{ usable:0, expired:10 } });
    const overview = await db.inventoryStockOverview(today);
    expect(overview.items.find(row => row.id === id)).toMatchObject({ balance:10, status:"out", availability: { usable:0, expired:10 } });
    expect(overview.alerts.expired.find(alert => alert.itemId === id)?.remaining).toBe(10);
    expect(overview.alerts.lowItems.find(alert => alert.id === id)?.balance).toBe(0);
  });

  it("persists exact mixed issue evidence, leaves expired stock untouched, and permits documented disposal", async () => {
    const id = await item();
    const expired = await receive(id, 10, day(-2));
    const valid = await receive(id, 4, day(30));
    const result = await db.createInventoryMovement({ itemId:id, kind:"out", qty:2, createdBy:actor });
    expect(result).toMatchObject({ok:true,balance:12});
    expect(await witness(id)).toEqual([
      { id:expired, kind:"in",qty:"10.000",legacy_issue_allocation:null },
      { id:valid, kind:"in",qty:"4.000",legacy_issue_allocation:null },
      { id:expect.any(Number), kind:"out",qty:"2.000",legacy_issue_allocation:{version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:valid,quantity:"2"}]} },
    ]);
    expect((await db.getInventoryItemDetail(id))?.item).toMatchObject({balance:12,availability:{usable:2,expired:10}});
    expect((await db.inventoryAlerts(today)).expired.find(alert=>alert.itemId===id)?.remaining).toBe(10);
    const countBefore = await counts();
    expect(await db.createInventoryMovement({itemId:id,kind:"out",qty:2.001,createdBy:actor})).toMatchObject({ok:false});
    expect(await counts()).toEqual(countBefore);
    expect(await db.createInventoryMovement({ itemId:id, kind:"adjust", qty:-10, reason:"Synthetic expired disposal", createdBy:actor })).toMatchObject({ok:true,balance:2});
    expect((await db.getInventoryItemDetail(id))?.item).toMatchObject({balance:2,availability:{usable:2,expired:0}});
    expect((await db.inventoryAlerts(today)).expired.some(alert=>alert.itemId===id)).toBe(false);
  });

  it("rejects DB witness forgery and update independently of the HTTP/UI guard", async () => {
    const id = await item(), foreign = await item();
    const valid = await receive(id, 4, day(30));
    const other = await receive(foreign, 10, day(30));
    const expired = await receive(id, 2, day(-2));
    expect(await db.createInventoryMovement({itemId:id,kind:"out",qty:1,createdBy:actor})).toMatchObject({ok:true});
    const before = await witness(id);
    const issue = before.find(row=>row.kind==="out")!;
    await expect(db.getPool().query("UPDATE inventory_movements SET legacy_issue_allocation=NULL WHERE id=$1", [issue.id])).rejects.toThrow("legacy_inventory_issue_allocation_immutable");
    for (const protectedId of [valid,issue.id]) {
      for (const update of ["item_id="+foreign,"kind='adjust'","qty=99","expiry_date='2099-10-01'","is_return=TRUE","created_at='2000-01-01'"]) {
        await expect(db.getPool().query(`UPDATE inventory_movements SET ${update} WHERE id=$1`,[protectedId])).rejects.toThrow();
      }
      await expect(db.getPool().query("DELETE FROM inventory_movements WHERE id=$1",[protectedId])).rejects.toThrow();
    }
    for (const marker of [
      {version:1,issuedOn:day(-3),clinicZone,requiresExpiry:true,sources:[{movementId:expired,quantity:"1"}]},
      {version:1,issuedOn:today,clinicZone:"Invalid/Zone",requiresExpiry:true,sources:[{movementId:valid,quantity:"1"}]},
      {version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:other,quantity:"1"}]},
      {version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:expired,quantity:"1"}]},
      {version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:valid,quantity:"0.1"}]},
      {version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:valid,quantity:"1.0001"}]},
      {version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:valid,quantity:"0.5"},{movementId:valid,quantity:"0.5"}]},
    ]) {
      await expect(db.getPool().query("INSERT INTO inventory_movements(item_id,kind,qty,created_by,legacy_issue_allocation) VALUES($1,'out',1,$2,$3::jsonb)",[id,actor,JSON.stringify(marker)])).rejects.toThrow("legacy_inventory_issue_allocation");
    }
    expect(await witness(id)).toEqual(before);
  });

  it("expired-only automatic material deduction rolls back every visit signature effect", async () => {
    const id = await item();
    await receive(id, 10, day(-1));
    const visit = await clinical(id, 1);
    const before = await counts(), stockBefore = await witness(id);
    await expect(visit.sign()).rejects.toBeInstanceOf(db.InventoryShortage);
    expect(await counts()).toEqual(before);
    expect(await witness(id)).toEqual(stockBefore);
    expect((await db.getPool().query("SELECT signed_at FROM visits WHERE id=$1",[visit.id])).rows[0].signed_at).toBeNull();
  });

  it("manual and automatic issue serialize against the same eligible source", async () => {
    const id = await item();
    await receive(id, 10, day(-1));
    const valid = await receive(id, 1, day(30));
    const visit = await clinical(id, 1);
    const [manual, automatic] = await Promise.allSettled([
      db.createInventoryMovement({ itemId:id, kind:"out", qty:1, createdBy:actor }),
      visit.sign(),
    ]);
    const manualSucceeded = manual.status === "fulfilled" && manual.value.ok;
    const clinicalSucceeded = automatic.status === "fulfilled" && automatic.value.reason === null;
    expect(Number(manualSucceeded) + Number(clinicalSucceeded)).toBe(1);
    if (!clinicalSucceeded && automatic.status === "rejected") {
      if (!(automatic.reason instanceof db.InventoryShortage)) expect(automatic.reason).toMatchObject({code:"inventory_busy"});
    }
    const issues = (await witness(id)).filter(row=>row.kind==="out");
    expect(issues).toHaveLength(1);
    expect(issues[0].legacy_issue_allocation).toEqual({version:1,issuedOn:today,clinicZone,requiresExpiry:true,sources:[{movementId:valid,quantity:"1"}]});
    expect((await db.getInventoryItemDetail(id))?.item).toMatchObject({balance:10, availability:{usable:0,expired:10}});
  });
});
