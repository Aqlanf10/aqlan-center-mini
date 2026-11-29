import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import type { SessionPayload } from "../../lib/auth";
vi.mock("server-only", () => ({}));
let actor: SessionPayload;
vi.mock("../../lib/session", () => ({ requireSession: async () => actor }));
assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const { sessionCredentialVersion } = await import("../../lib/auth");
const { POST } = await import("../../app/api/lab/route");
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
    "SELECT id,encode(sha256(convert_to(id::text||':'||username||':'||(extract(epoch from created_at)*1000000)::bigint::text,'UTF8')),'hex') fingerprint FROM users WHERE username='lab-test-owner'",
  );
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", String(owner.id));
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", owner.fingerprint);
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
