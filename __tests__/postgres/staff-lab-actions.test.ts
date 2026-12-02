import { bindTestStaffOwner } from "./_staff-owner-proof";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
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
const { GET, POST } = await import("../../app/api/lab/route");
const { PATCH } = await import("../../app/api/lab/[id]/route");
const { labOrderGrants: grants } = await import("../../lib/staff-access-lab");
let patientId: number, visitId: number, other: number;
const all = Object.fromEntries(Object.values(grants).map((key) => [key, true]));
async function policy(overrides: Record<string, boolean>) {
  await db
    .getPool()
    .query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1", [
      actor.userId,
      JSON.stringify({ revision: 1, overrides, delegable: [] }),
    ]);
}
const req = (method: string, url: string, body: unknown) =>
  new Request("http://localhost" + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const make = (extra: Record<string, unknown> = {}) =>
  POST(req("POST", "/api/lab?view=operations", { patientId, visitId, workType: "عمل اختبار", ...extra }));
const patch = (id: number, body: unknown) =>
  PATCH(req("PATCH", `/api/lab/${id}?view=operations`, body), {
    params: Promise.resolve({ id: String(id) }),
  });
beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "synthetic-local-lab-staff-actions-secret");
  await dropPublicSchema(process.env.DATABASE_URL!);
  await db.ensureSchema();
  const pool = db.getPool();
  await pool.query("INSERT INTO users(username,role,password_hash,display_name) VALUES ('lab-test-owner','admin','test-hash','مالك اختبار')");
  const {
    rows: [owner],
  } = await pool.query(
    "SELECT id FROM users WHERE username='lab-test-owner'",
  );
  bindTestStaffOwner(owner.id, sessionCredentialVersion("test-hash"));
  const {
    rows: [user],
  } = await pool.query(
    "INSERT INTO users(username,role,password_hash,display_name) VALUES ('lab-test-assistant','assistant','test-hash','مساعد اختبار') RETURNING id",
  );
  actor = {
    userId: user.id,
    role: "assistant",
    username: "lab-test-assistant",
    credentialVersion: sessionCredentialVersion("test-hash"),
    expiresAt: Date.now() + 3600000,
    staffAccessOverrides: all,
  };
  const { rows } = await pool.query(
    "INSERT INTO patients(patient_number,full_name) VALUES ('LAB-OWN','مريض اختبار'),('LAB-OUT','مريض آخر') RETURNING id",
  );
  [patientId, other] = rows.map((row) => row.id);
  ({
    rows: [{ id: visitId }],
  } = await pool.query(
    "INSERT INTO visits(patient_id,patient_name,status,arrived_at) VALUES($1,'مريض اختبار','seated',NOW()) RETURNING id",
    [patientId],
  ));
});
afterAll(async () => {
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
});
it("creates and tracks only today's patient with a minimal receipt, preserves priced obligations and honors revocation", async () => {
  await policy(all);
  expect((await make({ cost: "10" })).status).toBe(400);
  expect((await make({ patientId: other })).status).toBe(403);
  const response = await make();
  expect(response.status).toBe(201);
  const order = await response.json();
  expect(Object.keys(order).sort()).toEqual(["dueDate", "id", "status"]);
  expect(order.status).toBe("needed");
  expect((await patch(order.id, { operation: "status", status: "sent", note: "أُرسل" })).status).toBe(200);
  expect((await patch(order.id, { operation: "cancel-pending", note: "حالة قديمة" })).status).toBe(409);
  expect((await patch(order.id, { operation: "date", dueDate: "2027-07-01" })).status).toBe(200);
  await db
    .getPool()
    .query("UPDATE lab_orders SET cost_minor=100,cost_currency='SAR' WHERE id=$1", [order.id]);
  expect((await patch(order.id, { operation: "cancel-dispatched", note: "رفض مالي" })).status).toBe(409);
  expect((await patch(order.id, { operation: "status", status: "received" })).status).toBe(409);
  expect((await patch(order.id, { action: "post", operation: "status", status: "received" })).status).toBe(
    400,
  );
  await db
    .getPool()
    .query("UPDATE lab_orders SET cost_minor=NULL,cost_currency=NULL WHERE id=$1", [order.id]);
  await policy({ ...all, [grants.dispatched]: false });
  expect((await patch(order.id, { operation: "cancel-dispatched", note: "رفض بعد السحب" })).status).toBe(403);
  await policy(all);
  const cancelled = await patch(order.id, { operation: "cancel-dispatched", note: "أُلغي بطلب المريض" });
  expect(cancelled.status).toBe(200);
  expect(await cancelled.json()).toEqual({ ...order, status: "cancelled", dueDate: "2027-07-01" });
  const result = await db.getPool().query("SELECT status,payable_id FROM lab_orders WHERE id=$1", [order.id]);
  expect(result.rows[0]).toEqual({ status: "cancelled", payable_id: null });
  await policy({ ...all, [grants.create]: false });
  expect((await make()).status).toBe(403);
});

it("looks up only the amount of a single in-scope order and enforces a live cost revocation", async () => {
  const { rows } = await db.getPool().query<{ id: number }>(
    `INSERT INTO lab_orders(patient_id,lab_name,work_type,due_date,cost_minor,cost_currency)
     VALUES ($1,'private lab','private work',CURRENT_DATE,1975,'USD'),
            ($2,'other lab','other work',CURRENT_DATE,2000,'SAR') RETURNING id`, [patientId, other],
  );
  const read = (query: string) => GET(new Request("http://localhost/api/lab?" + query));
  const cost = (id: number) => read("view=order-cost&id=" + id);
  await policy({});
  expect((await cost(rows[0].id)).status).toBe(403);
  await policy({ [grants.cost]: true });
  const permitted = await cost(rows[0].id);
  expect(permitted.status).toBe(200);
  expect(permitted.headers.get("cache-control")).toContain("no-store");
  expect(await permitted.json()).toEqual({ costMinor: 1975, costCurrency: "USD" });
  expect((await cost(rows[1].id)).status).toBe(404);
  expect((await cost(2147483647)).status).toBe(404);
  for (const query of ["summary=1", "patientId=" + patientId]) expect((await read(query)).status).toBe(403);
  for (const query of ["view=order-cost", "view=order-cost&id=0", "view=order-cost&id=2147483648", "view=order-cost&id=1&id=2"]) {
    expect((await read(query)).status).toBe(400);
  }
  expect((await patch(rows[0].id, { operation: "date", dueDate: "2027-07-02" })).status).toBe(403);
  await policy({ [grants.cost]: false });
  expect((await cost(rows[0].id)).status).toBe(403);
});

it("an administrator's explicit cost denial withholds accounting and settlement events while retaining clinical history", async () => {
  const pool = db.getPool();
  const { rows: [account] } = await pool.query(
    "INSERT INTO users(username,role,password_hash,display_name) VALUES ('lab-test-clinic-admin','admin','test-hash','إدارة اختبار') RETURNING id, username",
  );
  const { rows: [order] } = await pool.query(
    "INSERT INTO lab_orders(patient_id,lab_name,work_type,due_date) VALUES ($1,'private lab','private work',CURRENT_DATE) RETURNING id", [patientId],
  );
  await pool.query(`INSERT INTO lab_order_tracking(lab_order_id, action, actor, notes) VALUES
    ($1,'status_change','fixture','clinical'),($1,'accounting_posted','fixture','ledger'),
    ($1,'financial_settlement','fixture','voucher')`, [order.id]);
  const assistant = actor;
  try {
    actor = { ...actor, userId: account.id, username: account.username, role: "admin", staffAccessOverrides: {} };
    const base = "/api/lab/" + order.id;
    const history = () => PATCH(req("PATCH", base, { action: "events" }), { params: Promise.resolve({ id: String(order.id) }) });
    const visible = await history();
    expect(visible.status).toBe(200);
    expect((await visible.json()).events).toHaveLength(3);
    await policy({ [grants.cost]: false });
    actor.staffAccessOverrides = { [grants.cost]: false };
    const hidden = await history();
    expect(hidden.status).toBe(200);
    expect((await hidden.json()).events.map((event: { action: string }) => event.action)).toEqual(["status_change"]);
    expect((await GET(new Request("http://localhost/api/lab?view=order-cost&id=" + order.id))).status).toBe(403);
  } finally { actor = assistant; }
});

it("serializes two identical creates, rejects changed requests and deleted targets, and refuses stale cancellation and date changes under lock", async () => {
  await policy(all);
  const pool = db.getPool();
  const key = "synthetic-lab-retry-761";
  const payload = { patientId, visitId, workType: "عمل اختبار التكرار" };
  const create = (body: Record<string, unknown> = payload) => POST(new Request("http://localhost/api/lab?view=operations", {
    method:"POST", headers:{"Content-Type":"application/json","Idempotency-Key":key}, body:JSON.stringify(body),
  }));
  const responses = await Promise.all([create(), create()]);
  expect(responses.map(response => response.status).sort()).toEqual([200,201]);
  const [a,b] = await Promise.all(responses.map(response=>response.json()));
  expect(a).toEqual(b);
  expect((await pool.query("SELECT id FROM audit_log WHERE action='lab_order.create' AND entity_id=$1",[String(a.id)])).rowCount).toBe(1);
  await policy({...all, [grants.create]:false});
  expect((await create()).status).toBe(403);
  await policy(all);
  expect((await create({...payload,workType:"عمل آخر"})).status).toBe(409);
  expect((await create({...payload,requestKey:"different-body-key"})).status).toBe(400);
  expect((await patch(a.id,{operation:"status",status:"sent",expectedStatus:"needed"})).status).toBe(200);
  expect((await patch(a.id,{operation:"date",dueDate:"2028-05-01",expectedStatus:"needed"})).status).toBe(409);
  expect((await patch(a.id,{operation:"cancel-dispatched",note:"اختبار",expectedStatus:"received"})).status).toBe(409);
  expect((await db.getLabOrderById(a.id))?.dueDate).toBe(a.dueDate);
  expect((await db.getLabOrderById(a.id))?.status).toBe("sent");
  await pool.query("CREATE FUNCTION reject_lab_cancel_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='lab_order.cancel' THEN RAISE EXCEPTION 'synthetic audit refusal'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER reject_lab_cancel_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_lab_cancel_audit()");
  try {
    expect((await patch(a.id,{operation:"cancel-dispatched",note:"اختبار",expectedStatus:"sent"})).status).toBe(500);
    expect((await db.getLabOrderById(a.id))?.status).toBe("sent");
    expect((await pool.query("SELECT 1 FROM lab_order_tracking WHERE lab_order_id=$1 AND to_status='cancelled'",[a.id])).rowCount).toBe(0);
  } finally { await pool.query("DROP TRIGGER reject_lab_cancel_audit ON audit_log"); }
  expect((await patch(a.id,{operation:"cancel-dispatched",note:"اختبار",expectedStatus:"sent"})).status).toBe(200);
  await pool.query("DELETE FROM lab_orders WHERE id=$1",[a.id]);
  expect((await create()).status).toBe(409);
});

it("keeps a priced dispatch, payable and create receipt single on retries, and rolls permanent deletion back if auditing fails", async () => {
  const pool = db.getPool();
  const assistant = actor;
  const hash = sessionCredentialVersion("test-hash");
  const {rows:[admin]} = await pool.query("INSERT INTO users(username,role,password_hash,display_name) VALUES ('lab-command-admin','admin','test-hash','Synthetic') RETURNING id");
  actor = {userId:admin.id,username:"lab-command-admin",role:"admin",credentialVersion:hash,expiresAt:Date.now()+3600000};
  try {
    const {rows:[doctor]} = await pool.query("INSERT INTO parties(name,kind) VALUES('Synthetic lab doctor','doctor') RETURNING id");
    const party = await db.createLaboratory({name:"Synthetic dispatch lab",currency:"YER"});
    const body = {patientId,doctorId:doctor.id,partyId:party.id,labName:party.name,workType:"Synthetic dispatch",
      sentDate:"2026-12-01",dueDate:"2026-12-09",cost:"1200",costCurrency:"YER",requestKey:"synthetic-dispatch-901"};
    const create = () => POST(req("POST","/api/lab",body));
    const responses = await Promise.all([create(),create()]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,201]);
    const [a,b] = await Promise.all(responses.map(r=>r.json())); expect(a.id).toBe(b.id);
    expect((await pool.query("SELECT id FROM payables WHERE lab_order_id=$1",[a.id])).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM audit_log WHERE action='lab_order.create' AND entity_id=$1",[String(a.id)])).rowCount).toBe(1);
    const remove = (expectedStatus:string) => db.deleteLabOrder(a.id,{actor:actor.username, actorRole:actor.role, session:actor,
      reason:"synthetic audit test", expectedStatus: expectedStatus as "sent" | "received"});
    expect(await remove("received")).toEqual({ok:false,reason:"stale"});
    await pool.query("CREATE FUNCTION reject_lab_delete_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='lab_order.delete' THEN RAISE EXCEPTION 'synthetic audit refusal'; END IF; RETURN NEW; END $$");
    await pool.query("CREATE TRIGGER reject_lab_delete_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_lab_delete_audit()");
    try { await expect(remove("sent")).rejects.toThrow("synthetic audit refusal"); }
    finally { await pool.query("DROP TRIGGER reject_lab_delete_audit ON audit_log"); }
    expect(await db.getLabOrderById(a.id)).not.toBeNull();
    expect((await pool.query("SELECT id FROM payables WHERE lab_order_id=$1",[a.id])).rowCount).toBe(1);
    expect(await remove("sent")).toEqual({ok:true});
    expect((await create()).status).toBe(409);
  } finally { actor = assistant; }
});
