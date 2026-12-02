import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import type { SessionPayload } from "../../lib/auth";

vi.mock("server-only", () => ({}));
let actor: SessionPayload;
vi.mock("../../lib/session", async original => ({
  ...await original<typeof import("../../lib/session")>(), requireSession: async () => actor,
}));
assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const { sessionCredentialVersion } = await import("../../lib/auth");
const { labDirectoryGrants: grants } = await import("../../lib/staff-access-lab");
const laboratories = await import("../../app/api/laboratories/route");
const lab = await import("../../app/api/laboratories/[id]/route");
const services = await import("../../app/api/lab/services/route");
const service = await import("../../app/api/lab/services/[id]/route");
const prices = await import("../../app/api/lab/pricing/route");
const price = await import("../../app/api/lab/pricing/[id]/route");
const accounting = await import("../../app/api/finance/lab-accounting/route");
const parties = await import("../../app/api/parties/route");
const party = await import("../../app/api/parties/[id]/route");
const testUser = new Map<string, number>();
const request = (method: string, body?: unknown) => new Request("http://localhost", {
  method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
async function login(role: string, overrides: Record<string,boolean> = {}) {
  actor = { role, userId: testUser.get(role)!, username: "lab-directory-" + role, expiresAt: Date.now() + 3600000,
    credentialVersion: sessionCredentialVersion("test-hash"), staffAccessOverrides: overrides };
  await db.getPool().query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1", [actor.userId,
    JSON.stringify({ revision: 1, overrides, delegable: [] })]);
}

let partyId: number, serviceId: number;
beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "isolated-test-session-secret-lab-directory");
  await dropPublicSchema(process.env.DATABASE_URL!);
  await db.ensureSchema();
  for (const role of ["owner","admin","doctor","reception","accountant"]) {
    const {rows:[user]} = await db.getPool().query("INSERT INTO users(username,role,password_hash,display_name) VALUES($1,$2,'test-hash','Synthetic') RETURNING id",
      ["lab-directory-"+role, role === "owner" ? "admin" : role]);
    testUser.set(role,user.id);
  }
  bindTestStaffOwner(testUser.get("owner")!, sessionCredentialVersion("test-hash"));
  partyId = (await db.createLaboratory({name:"Synthetic Lab",note:"private profile", currency:"SAR", customAccountName:"private mapping"})).id;
  serviceId = (await db.createLabService({name:"Synthetic service",code:"SYNTH1"})).id;
});
afterAll(async () => { await db.resetPoolForTesting(); vi.unstubAllEnvs(); });

it("uses identical directory privacy on list and detail and does not grant money through parties, backlog counts or services", async () => {
  await login("doctor");
  const list = await (await laboratories.GET()).json();
  const detail = await (await lab.GET(request("GET"),params(partyId))).json();
  expect(list.laboratories.find((row:{id:number})=> row.id===partyId)).toEqual(detail);
  expect(Object.keys(detail).sort()).toEqual(["address","contactPerson","deliveryDays","id","isActive","name","phone","whatsapp"]);
  const party = (await (await parties.GET(request("GET"))).json()).find((p:{id:number})=>p.id===partyId);
  expect(party).not.toHaveProperty("currency"); expect(party).not.toHaveProperty("note");
  const catalog = await (await service.GET(request("GET"),params(serviceId))).json();
  expect(catalog.service).not.toHaveProperty("totalOrdersCount");
  await login("doctor",{[grants.read]:false});
  expect((await laboratories.GET()).status).toBe(403);
  expect((await parties.GET(new Request("http://localhost/api/parties?kind=lab"))).status).toBe(403);
  const remaining = await (await parties.GET(request("GET"))).json();
  expect(remaining).not.toContainEqual(expect.objectContaining({id:partyId}));
  expect((await services.GET(request("GET"))).status).toBe(403);
  await login("doctor",{"finance.lab-price-list.view":true});
  const currencyOnly = await (await lab.GET(request("GET"),params(partyId))).json();
  expect(currencyOnly.currency).toBe("SAR"); expect(currencyOnly).not.toHaveProperty("expenseAccountCode");
  await login("reception",{[grants.accounting]:true});
  expect((await (await lab.GET(request("GET"),params(partyId))).json()).customAccountName).toBe("private mapping");
  expect((await accounting.GET()).status).toBe(403);
});

it("retains stored currency on clinical-only writes and rejects private fields and financial reports through every sibling", async () => {
  await login("admin",{[grants.accounting]:false,[grants.backlog]:false, "finance.lab-price-list.view":false,"lab.orders.view-cost":false});
  const result = await lab.PATCH(request("PATCH",{name:"Updated Lab"}),params(partyId));
  expect(result.status).toBe(200);
  const response = await result.json();
  expect(response.name).toBe("Updated Lab"); expect(response).not.toHaveProperty("currency"); expect(response).not.toHaveProperty("activeOrdersCount");
  expect((await db.getLaboratory(partyId))?.currency).toBe("SAR");
  for (const field of ["currency","payableAccountCode","expenseAccountCode","autoPostJournal","customAccountName"]) {
    expect((await lab.PATCH(request("PATCH",{[field]:null}),params(partyId))).status).toBe(403);
    expect((await laboratories.POST(request("POST",{name:"Refused", [field]:null}))).status).toBe(403);
  }
  expect((await accounting.GET()).status).toBe(403);
  expect((await accounting.PATCH(request("PATCH",{id:partyId,expenseAccountCode:"123"}))).status).toBe(403);
  await login("admin"); expect((await accounting.GET()).status).toBe(200);
  expect((await lab.PATCH(request("PATCH",{currency:"ZZZ"}),params(partyId))).status).toBe(400);
  await login("admin",{[grants.services]:false});
  expect((await services.POST(request("POST",{action:"seed_defaults"}))).status).toBe(403);
  expect((await service.DELETE(request("DELETE"),params(serviceId))).status).toBe(403);
});

it("writes scoped rules without reading stored prices, separates price-view, and rolls back a failed replacement plus its audit", async () => {
  await login("reception",{[grants.prices]:true});
  const command = {partyId,labServiceId:serviceId,cost:"12",costCurrency:"SAR",effectiveFrom:"2026-01-01"};
  expect((await prices.GET(request("GET"))).status).toBe(403);
  const created = await prices.POST(request("POST",command)); expect(created.status).toBe(201);
  const {rule} = await created.json(); expect(Object.keys(rule)).toEqual(["id"]);
  const changed = await price.PUT(request("PUT",{note:"changed privately"}),params(rule.id));
  expect(await changed.json()).toEqual({rule:{id:rule.id}});
  const restated = await price.PUT(request("PUT",{costMinor:"1200",costCurrency:"SAR"}),params(rule.id));
  expect(await restated.json()).toEqual({rule:{id:rule.id}});
  expect((await price.PUT(request("PUT",{costCurrency:"USD"}),params(rule.id))).status).toBe(400);
  expect((await price.PUT(request("PUT",{effectiveTo:"2025-12-01"}),params(rule.id))).status).toBe(400);
  expect((await price.PUT(request("PUT",{effectiveFrom:"2026-02-30"}),params(rule.id))).status).toBe(400);
  const pool = db.getPool();
  await pool.query("CREATE FUNCTION refuse_lab_price_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='lab_pricing.create' THEN RAISE EXCEPTION 'synthetic audit refusal'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER refuse_lab_price_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_lab_price_audit()");
  try {
    expect((await prices.POST(request("POST",{...command,effectiveFrom:"2026-02-01",closePreviousRule:true}))).status).toBe(500);
    const rules = await db.listLabPricingRules(partyId,serviceId);
    expect(rules).toHaveLength(1); expect(rules[0].effectiveTo).toBeNull();
  } finally { await pool.query("DROP TRIGGER refuse_lab_price_audit ON audit_log"); }
  await login("reception",{"finance.lab-price-list.view":true});
  expect((await price.DELETE(request("DELETE"),params(rule.id))).status).toBe(403);
  await login("admin");
  const prior = await prices.POST(request("POST",{...command,effectiveFrom:"2025-11-28"}));
  expect(prior.status).toBe(201); const backdated = (await prior.json()).rule;
  expect(backdated.id).not.toBe(rule.id); expect(backdated.costCurrency).toBe("SAR");
  expect((await price.DELETE(request("DELETE"),params(rule.id))).status).toBe(200);
});

it("rechecks an already admitted directory edit against a revoked grant inside the actual transaction", async () => {
  await login("admin",{[grants.manage]:false});
  actor = {...actor,staffAccessOverrides:{}};
  const denied = await lab.PATCH(request("PATCH",{name:"Stale change"}),params(partyId));
  expect(denied.status).toBe(403);
  expect((await parties.POST(request("POST",{name:"Stale lab",kind:"lab"}))).status).toBe(403);
  expect((await party.PATCH(request("PATCH",{name:"Stale generic mutation"}),params(partyId))).status).toBe(403);
  expect((await db.getLaboratory(partyId))?.name).toBe("Updated Lab");
});

it("projects generic lab mutation responses using the financial grants that were current at write time", async () => {
  await login("admin", { [grants.accounting]: false, "finance.lab-price-list.view": false, "lab.orders.view-cost": false });
  actor = {...actor, staffAccessOverrides: {}};
  const created = await parties.POST(request("POST", { name: "Projected lab", kind: "lab" }));
  expect(created.status).toBe(201);
  const row = await created.json();
  expect(row).not.toHaveProperty("currency");
  const edited = await party.PATCH(request("PATCH", { name: "Projected lab edit" }), params(row.id));
  expect(edited.status).toBe(200);
  expect(await edited.json()).not.toHaveProperty("currency");
});
