import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { type SessionPayload } from "../../lib/auth";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
assertRealPostgresUrl(); stubPostgresEnv();
const principal = vi.hoisted(() => ({ actor: null as SessionPayload | null }));
vi.mock("@/lib/session", async original => ({
  ...await original<typeof import("../../lib/session")>(),
  requireSession: async () => {
    if (!principal.actor) return null;
    const { readStaffActionOverrides } = await import("../../lib/staff-access-store");
    const overrides = await readStaffActionOverrides(principal.actor);
    return overrides && { ...principal.actor, staffAccessOverrides: overrides };
  },
}));
const db = await import("../../lib/db");
const store = await import("../../lib/staff-access-store");
const history = await import("../../app/api/patients/[id]/medical-history/route");
const vitals = await import("../../app/api/patients/[id]/vitals/route");
let owner: SessionPayload, assistant: SessionPayload, patientId: number, outside: number;
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const read = new Request("http://localhost/clinical");
const post = (body: unknown) => new Request(read.url, { method: "POST", body: JSON.stringify(body) });
const q = async (sql: string, values: unknown[] = []) => (await db.getPool().query(sql, values)).rows;
async function set(grants: Record<string, boolean>) {
  const current = await store.staffAccessTarget(owner, assistant.userId);
  await store.updateStaffAccess(owner, assistant.userId, { grants, expectedRevision: current.revision });
}
beforeAll(async () => {
  await dropPublicSchema(assertRealPostgresUrl()); await db.ensureSchema();
  owner = await purchaseTestSession("clinical-owner", "admin");
  assistant = await purchaseTestSession("clinical-assistant", "assistant");
  const [fingerprint] = await q("SELECT encode(sha256(convert_to(id::text||':'||username||':'||(extract(epoch from created_at)*1000000)::bigint::text,'UTF8')),'hex') AS value FROM users WHERE id=$1", [owner.userId]);
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", String(owner.userId));
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", fingerprint.value);
  const ids = await q("INSERT INTO patients(patient_number,full_name) VALUES('SYN-MED-A','Synthetic A'),('SYN-MED-B','Synthetic B') RETURNING id");
  patientId = ids[0].id; outside = ids[1].id;
  await q("INSERT INTO visits(patient_id,patient_name,status,arrived_at) VALUES($1,'Synthetic A','waiting',NOW())", [patientId]);
  principal.actor = assistant;
});
afterAll(async () => { principal.actor = null; vi.unstubAllEnvs(); await db.resetPoolForTesting(); });

it("permits only the granted structured records for today's patient and authorizes replays again", async () => {
  expect((await history.GET(read, ctx(patientId))).status).toBe(403);
  await set({ "clinical.medical-history.view": true, "clinical.medical-history.record": true });
  const hkey = randomUUID(), body = { notes: "Synthetic note", requestKey: hkey };
  const first = await history.POST(post(body), ctx(patientId)); expect(first.status, await first.clone().text()).toBe(201);
  expect((await history.POST(post(body), ctx(patientId))).status).toBe(200);
  expect((await history.POST(post({ ...body, notes: "changed" }), ctx(patientId))).status).toBe(409);
  expect((await history.GET(read, ctx(outside))).status).toBe(403);
  expect((await vitals.GET(read, ctx(patientId))).status).toBe(403);
  await set({ "clinical.vitals.view": true, "clinical.vitals.record": true });
  const vkey = randomUUID(), reading = { pulse: 78, requestKey: vkey };
  const attempts = await Promise.all([vitals.POST(post(reading), ctx(patientId)), vitals.POST(post(reading), ctx(patientId))]);
  expect(attempts.map(r => r.status).sort()).toEqual([200, 201]);
  expect((await vitals.POST(post({ ...reading, medicalAlert: "wrong access" }), ctx(patientId))).status).toBe(403);
  expect((await vitals.POST(post({ ...reading, requestKey: hkey }), ctx(patientId))).status).toBe(409);
  expect((await q("SELECT id FROM patient_vitals WHERE patient_id=$1", [patientId]))).toHaveLength(1);
  expect((await q("SELECT id FROM patient_medical_history WHERE patient_id=$1", [patientId]))).toHaveLength(1);
  expect((await q("SELECT id FROM audit_log WHERE details->>'requestKey' = ANY($1::text[])", [[vkey, hkey]]))).toHaveLength(2);
  await set({ "clinical.vitals.record": false, "clinical.vitals.view": false });
  expect((await vitals.POST(post(reading), ctx(patientId))).status).toBe(403);
  expect(await (await history.GET(read, ctx(patientId))).json()).toMatchObject({ latest: { notes: "Synthetic note" }, vitals: [] });
  await q("UPDATE patients SET medical_alert='synthetic private reading' WHERE id=$1", [patientId]);
  const { getPatientSummary } = await import("../../lib/ai-tools/patient-tools");
  const ai = {
    userId: owner.userId, username: owner.username, role: "admin" as const, isDbConnected: true,
    staffAccessOverrides: { "clinical.vitals.view": false, "finance.patient-ledger.view": false }
  };
  const summary = await getPatientSummary({ patientId }, ai);
  expect(summary.success).toBe(true);
  expect(summary.data).toMatchObject({ patient: { medicalAlert: null } });
  expect(summary.data).not.toHaveProperty("balance");
  expect(JSON.stringify(summary)).not.toContain("synthetic private reading");
  const next = await purchaseTestSession("clinical-reception", "reception");
  const profile = await store.staffAccessTarget(owner, next.userId);
  await expect(store.updateStaffAccess(owner, next.userId, { expectedRevision: profile.revision, grants: { "clinical.vitals.view": true } })).rejects.toThrow();
});
