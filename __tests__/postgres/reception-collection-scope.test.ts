import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, rawPool, stubPostgresEnv } from "./_setup";

assertRealPostgresUrl();
stubPostgresEnv();
const { ensureSchema, getPool, insertAuditRow, resetPoolForTesting } = await import("../../lib/db");
const { CollectionScopeDenied, receptionCollectionAllowed, requireCollectionScope } = await import("../../lib/reception-collection-scope");
const timeZone = "Asia/Aden";
const collector = "synthetic-collector";
let patientId: number;
let collectorId: number;
const number = "TEST-DESK-A";
beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await ensureSchema();
  const db = getPool();
  const accounts = await db.query("INSERT INTO users(username, display_name, password_hash, role) VALUES($1,'TEST','unused','reception'), ('synthetic-peer','TEST','unused','reception') RETURNING id, username", [collector]);
  collectorId = accounts.rows.find(row => row.username === collector).id;
  patientId = (await db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Test Collection') RETURNING id", [number])).rows[0].id;
});
afterAll(resetPoolForTesting);

it("limits visit and appointment admission to the clinic date and a current status", async () => {
  const db = getPool();
  const allowed = () => receptionCollectionAllowed(db, patientId, collector, timeZone, true);
  expect(await allowed()).toBe(false);
  const visit = (await db.query("INSERT INTO visits(patient_name,patient_id,arrived_at) VALUES('TEST',$1,now()-interval '1 day') RETURNING id", [patientId])).rows[0].id;
  expect(await allowed()).toBe(false);
  await db.query("UPDATE visits SET arrived_at=now() WHERE id=$1", [visit]);
  expect(await allowed()).toBe(true);
  await db.query("UPDATE visits SET status='cancelled' WHERE id=$1", [visit]);
  expect(await allowed()).toBe(false);
  const appointment = (await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,(now() AT TIME ZONE $2)::date,'09:00') RETURNING id", [patientId,timeZone])).rows[0].id;
  expect(await allowed()).toBe(true);
  await db.query("UPDATE appointments SET scheduled_date=scheduled_date+1 WHERE id=$1", [appointment]);
  expect(await allowed()).toBe(false);
  await db.query("UPDATE appointments SET scheduled_date=scheduled_date-1,status='cancelled' WHERE id=$1", [appointment]);
  expect(await allowed()).toBe(false);
});

it("applies a grant only to the named active collector and honours a committed revocation", async () => {
  const db = getPool();
  const decision = (action: "collection.assign" | "collection.revoke") => insertAuditRow(db, {
    action, entity: "patient", entityId: patientId, actorRole: "admin", actor: "synthetic-supervisor",
    details: { collectorId, patientNumber: number },
  });
  await decision("collection.assign");
  expect(await receptionCollectionAllowed(db, patientId, "synthetic-peer", timeZone)).toBe(false);
  expect(await receptionCollectionAllowed(db, patientId + 1, collector, timeZone)).toBe(false);
  await expect(requireCollectionScope(db, "reception", patientId, collector, timeZone)).resolves.toBeUndefined();
  await db.query("UPDATE users SET is_active=false WHERE id=$1", [collectorId]);
  expect(await receptionCollectionAllowed(db, patientId, collector, timeZone)).toBe(false);
  await db.query("UPDATE users SET is_active=true WHERE id=$1", [collectorId]);
  await decision("collection.revoke");
  await expect(requireCollectionScope(db, "reception", patientId, collector, timeZone)).rejects.toBeInstanceOf(CollectionScopeDenied);
});

it("serializes concurrent agreement retries in shift-then-visit order with one receipt", async () => {
  vi.stubEnv("SESSION_SECRET", "synthetic-scope-concurrency-test-secret-0001");
  const db = await import("../../lib/db");
  const { approveAgreement, collectApprovedAgreement } = await import("../../lib/approved-agreements");
  const { sessionCredentialVersion } = await import("../../lib/auth");
  const pool = db.getPool();
  const user = (await pool.query("INSERT INTO users(username,display_name,password_hash,role) VALUES('scope-admin','TEST','unused','admin') RETURNING id")).rows[0];
  const common = { credentialVersion: sessionCredentialVersion("unused"), expiresAt: Date.now()+3600000 };
  const admin = { userId: user.id, username: "scope-admin", role: "admin" as const, ...common };
  const reception = { userId: collectorId, username: collector, role: "reception" as const, ...common };
  await db.openShift({ openedBy: admin.username, opening: { YER: 0, SAR: 0, USD: 0 } });
  const plan = await db.createPlanV2({ patientId, title: "Synthetic scoped agreement", specialty: null, primaryDoctorId: null,
    billingMode: "installments", baseCurrency: "YER", startDate: "2026-01-01", note: null, createdBy: admin.username,
    items: [], installments: [{dueDate: "2026-01-01", amountMinor: 10000}] });
  if (!plan.ok) throw new Error(plan.message);
  expect(await db.recordPlanConsent({planId: plan.planId, actor: admin.username, note:null})).toMatchObject({ok:true});
  const approval = await approveAgreement({ planId: plan.planId, expectedTotalMinor: 10000, currency: "YER", source: { kind: "new" },
    reason: "Synthetic scope ordering", idempotencyKey: "scope-approve-plan", session: admin });
  expect(approval.agreement.invoice_id).toBeGreaterThan(0);
  const { rows: [visit] } = await pool.query("INSERT INTO visits(patient_name,patient_id,invoice_id) VALUES('TEST',$1,$2) RETURNING id", [patientId, approval.agreement.invoice_id]);
  const input = { planId: plan.planId, amountMinor: 100, currency: "YER" as const, method: "cash" as const, note: null,
    idempotencyKey: "scope-concurrent-attempt", session: reception };
  const observers = rawPool();
  const hold = await observers.connect();
  try {
    await hold.query("BEGIN");
    await hold.query("SELECT id FROM cashier_shifts WHERE status='open' FOR UPDATE");
    const both = Promise.allSettled([collectApprovedAgreement(input), collectApprovedAgreement(input)]);
    try {
      await expect.poll(async () => (await observers.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%FROM cashier_shifts%FOR UPDATE%'`)).rows[0].n, {timeout: 6000}).toBe(2);
    } finally { await hold.query("ROLLBACK"); }
    const results = await both;
    for (const result of results) if (result.status === "rejected") throw result.reason;
    expect((await pool.query("SELECT id FROM payments WHERE idempotency_key=$1", [input.idempotencyKey])).rowCount).toBe(1);

    await pool.query("UPDATE visits SET status='cancelled' WHERE id=$1", [visit.id]);
    await expect(collectApprovedAgreement(input)).rejects.toMatchObject({status:403});
  } finally { await hold.query("ROLLBACK"); hold.release(); await observers.end(); }
});

it("rolls back a queued collection if its qualifying appointment is cancelled during the shift wait", async () => {
  const db = await import("../../lib/db");
  const pool = db.getPool();
  const { rows: [appt] } = await pool.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,(now() AT TIME ZONE $2)::date,'10:00') RETURNING id", [patientId,timeZone]);
  const observers = rawPool();
  const hold = await observers.connect();
  const key = "scope-cancel-while-queued";
  try {
    await hold.query("BEGIN");
    await hold.query("SELECT id FROM cashier_shifts WHERE status='open' FOR UPDATE");
    const result = Promise.allSettled([db.recordPayment({patientId, invoiceId:null, amountMinor:17, currency:"YER",
      kind:"payment", baseCurrency:"YER", exchangeRate:1, method:"cash", note:null, createdBy:collector, actorRole:"reception", idempotencyKey:key})]);
    try {
      await expect.poll(async () => (await observers.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%FROM cashier_shifts%FOR UPDATE%'`)).rows[0].n, {timeout:6000}).toBe(1);
      await hold.query("SET LOCAL lock_timeout='2s'");
      await hold.query("UPDATE appointments SET status='cancelled' WHERE id=$1", [appt.id]);
      await hold.query("COMMIT");
    } finally { await hold.query("ROLLBACK"); }
    expect(await result).toMatchObject([{status:"rejected",reason:{status:403}}]);
    expect((await pool.query("SELECT id FROM payments WHERE idempotency_key=$1", [key])).rowCount).toBe(0);
  } finally { await hold.query("ROLLBACK"); hold.release(); await observers.end(); }
});
