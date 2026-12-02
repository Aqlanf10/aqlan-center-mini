import { bindTestStaffOwner } from "./_staff-owner-proof";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, stubPostgresEnv } from "./_setup";
import type { SessionPayload } from "../../lib/auth";
vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/session", () => auth);
assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const { sessionCredentialVersion } = await import("../../lib/auth");
const { readStaffActionOverrides } = await import("../../lib/staff-access-store");
const { GET, POST } = await import("../../app/api/inventory/procurement/route");
const { INVENTORY_PROCUREMENT_SQL } = await import("../../lib/inventory-domain/schema-proposal");
const { valuationSnapshot } = await import("../../lib/inventory-domain/procurement");
const grants = { "inventory.requests.view": true, "inventory.references.view": true, "inventory.requests.create": true };
let assistant: SessionPayload, owner: SessionPayload, itemId: number;
const hash = "synthetic-nonlogin-inventory-account";
async function account(role: string): Promise<SessionPayload> {
  const username = "SYN-" + randomUUID();
  const { rows: [row] } = await db.getPool().query<{ id: number }>(
    "INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$1,$2,$3) RETURNING id",
    [username, role, hash]);
  if (role === "admin") bindTestStaffOwner(row.id, sessionCredentialVersion(hash));
  return { username, userId: row.id, role, expiresAt: Date.now() + 600_000, credentialVersion: sessionCredentialVersion(hash) };
}
async function select(session: SessionPayload) {
  const overrides = await readStaffActionOverrides(session);
  expect(overrides).not.toBeNull();
  auth.requireSession.mockResolvedValue({ ...session, staffAccessOverrides: overrides });
}
async function savePolicy(overrides: Record<string, boolean>) {
  await db.getPool().query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1",
    [assistant.userId, JSON.stringify({revision:1,overrides,delegable:[]})]);
}
function requestDocument() {
  return { id: randomUUID(), version: 1, branchId: "clinic", requestedBy: assistant.userId, reason: "synthetic materials",
    proposedSupplierPartyId: null, value: { currency: "YER", amountMinor: 987654 },
    lines: [{ id: randomUUID(), itemId, quantity: "1", conversion: { itemId, version:1, baseUnit:"piece", enteredUnit:"piece",
      baseUnitsPerEnteredUnit:"1", enteredPrecision:0, basePrecision:0 } }] };
}
const url = "http://localhost/api/inventory/procurement";
function post(command: string, key: string, input: object) {
  return POST(new Request(url, { method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({command,operationKey:key,...input}) }));
}
beforeAll(async () => {
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED","true");
  await db.ensureSchema();
  await db.getPool().query(INVENTORY_PROCUREMENT_SQL);
  owner=await account("admin");
  assistant=await account("assistant");
  const item=await db.createInventoryItem({name:"SYN-"+randomUUID(),category:"materials",unit:"piece",minLevel:0,note:null,createdBy:owner.username});
  itemId=item.id;
  await db.getPool().query("INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'piece','piece',1,0,0)",[itemId]);
  await db.getPool().query("INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,allow_self_approval,created_by) SELECT $1,'clinic',COALESCE(MAX(version),0)+1,'YER',1000000,FALSE,$2 FROM inventory_approval_policies WHERE branch_key='clinic'",[randomUUID(),owner.userId]);
});
afterAll(async () => { vi.unstubAllEnvs(); await db.resetPoolForTesting(); });

it("honors owner-assigned submission separately from approval and cost, including repeated keys and revocation", async () => {
  await savePolicy(grants);
  await select(assistant);
  const document=requestDocument(), operationKey=randomUUID();
  expect((await post("request.submit",operationKey,{document})).status).toBe(201);
  expect(await (await post("request.submit",operationKey,{document})).json()).toMatchObject({id:document.id,replayed:true});
  const approval={requestId:document.id,version:1,decisions:[{lineId:document.lines[0].id,quantity:"1",reason:"synthetic approval"}],
    valuation:valuationSnapshot({purpose:"approval_estimate",currency:"YER",amountMinor:987654,rateToBase:"1",sourceRef:"synthetic quotation",capturedAt:"2026-11-01T12:00:00Z"})};
  expect((await post("request.approve",randomUUID(),{approval})).status).toBe(403);
  await select(owner);
  expect((await post("request.approve",randomUUID(),{approval})).status).toBe(200);
  await select(assistant);
  const list=await (await GET(new Request(url))).json();
  expect(list.items.find((row: {id:string})=>row.id===document.id)).toMatchObject({document:{value:null},decision:{valueCeiling:null}});
  expect(JSON.stringify(list)).not.toContain("987654");
  expect(JSON.stringify(list)).not.toContain("requestIdentity");
  await savePolicy({...grants,"inventory.requests.create":false});
  // Keep the earlier positive request projection, to exercise the transaction's check on replay.
  expect((await post("request.submit",operationKey,{document})).status).toBe(403);
  const {rows:[row]}=await db.getPool().query<{count:number}>("SELECT count(*)::int FROM inventory_operations WHERE operation_key=$1",[operationKey]);
  expect(row.count).toBe(1);
});

it("applies a revocation that wins the account lock before creating any request or operation receipt", async () => {
  await savePolicy(grants);
  await select(assistant);
  const document=requestDocument(), operationKey=randomUUID();
  const locker=await db.getPool().connect();
  let pending: Promise<Response> | undefined;
  try {
    await locker.query("BEGIN");
    const {rows:[lock]}=await locker.query<{pid:number}>("SELECT pg_backend_pid() AS pid");
    await locker.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[assistant.userId]);
    pending=post("request.submit",operationKey,{document});
    await expect.poll(async () => {
      const {rows:[row]}=await db.getPool().query<{waiting:boolean}>(
        "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting",[lock.pid]);
      return row.waiting;
    }, {timeout:5000}).toBe(true);
    await locker.query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1",
      [assistant.userId,JSON.stringify({revision:2,overrides:{...grants,"inventory.requests.create":false},delegable:[]})]);
    await locker.query("COMMIT");
    expect((await pending).status).toBe(403);
  } finally {
    await locker.query("ROLLBACK");
    locker.release();
    if (pending) await pending;
  }
  const {rows:[row]}=await db.getPool().query<{documents:number;receipts:number}>(`SELECT
    (SELECT count(*)::int FROM purchase_requests WHERE id=$1) AS documents,
    (SELECT count(*)::int FROM inventory_operations WHERE operation_key=$2) AS receipts`,[document.id,operationKey]);
  expect(row).toEqual({documents:0,receipts:0});
});

it("shows only permitted first-use facts and binds commands only to an independently verified execution target", async () => {
  const {createStageReferenceTransport} = await import("../../lib/inventory-domain/stage-reference");
  const {INVENTORY_COMMAND_LIFECYCLE_SQL} = await import("../../lib/inventory-domain/command-lifecycle-schema-proposal");
  await db.getPool().query(INVENTORY_COMMAND_LIFECYCLE_SQL);
  const target = {realmId:randomUUID(),subjectId:randomUUID(),generation:randomUUID()};
  let generation = target.generation;
  let history = false;
  const fixture = createStageReferenceTransport({
    current: async (_client, session) => session.userId === assistant.userId ? {...target,generation} : null,
    verifyHistorical: async () => history,
  });
  const location = "ref-" + randomUUID();
  const name = "Synthetic protected location";
  const intent = {protocol:"inventory-reference-v1" as const,nonce:randomUUID(),authority:target,
    input:{action:"location.create" as const,id:location,label:name,kind:"store" as const,doctorPartyId:null,reason:"Synthetic accepted location"}};
  await savePolicy({...grants,"inventory.locations.create":true,"inventory.costs.view":false});
  await select(assistant);
  const regular = await GET(new Request(url+"?view=reference-setup"));
  expect(regular.status).toBe(200);
  expect(await regular.json()).toMatchObject({authority:null,allowedActions:[],policy:null});
  expect((await GET(new Request(url+"?view=first-use-readiness"))).status).toBe(403);
  const direct = await post("reference.admit",randomUUID(),{intent});
  expect(direct.status).toBe(503);
  expect(await fixture.read(assistant,"",0)).toMatchObject({authority:target,allowedActions:["location.create"],policy:null});
  await expect(fixture.command(owner,intent,"admit")).rejects.toMatchObject({code:"schema_not_ready"});
  await expect(fixture.command(assistant,{...intent,authority:{...target,subjectId:randomUUID()}},"admit"))
    .rejects.toMatchObject({code:"reference_identity_mismatch"});
  expect(await fixture.command(assistant,intent,"admit")).toMatchObject({status:"admitted"});
  await savePolicy({...grants,"inventory.locations.create":false});
  await expect(fixture.command(assistant,intent,"execute")).rejects.toMatchObject({code:"operation_forbidden"});
  expect((await db.getPool().query("SELECT id FROM inventory_locations WHERE id=$1",[location])).rows).toEqual([]);
  await savePolicy({...grants,"inventory.locations.create":true});
  expect(await fixture.command(assistant,intent,"execute")).toMatchObject({status:"committed",result:{id:location,replayed:false}});
  expect(await fixture.command(assistant,intent,"execute")).toMatchObject({status:"committed",result:{id:location,replayed:true}});
  generation = randomUUID();
  await expect(fixture.command(assistant,intent,"lookup")).rejects.toMatchObject({code:"reference_identity_mismatch"});
  history = true;
  expect(await fixture.command(assistant,intent,"lookup")).toMatchObject({status:"committed",result:{id:location,replayed:true}});
  expect((await db.getPool().query("SELECT label FROM inventory_locations WHERE id=$1",[location])).rows).toEqual([{label:name}]);
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED","false");
  try {
    expect((await GET(new Request(url+"?view=reference-setup"))).status).toBe(503);
    await expect(fixture.command(assistant,intent,"execute")).rejects.toMatchObject({code:"inventory_integration_disabled"});
  } finally {vi.stubEnv("INVENTORY_INTEGRATION_ENABLED","true");}
});
