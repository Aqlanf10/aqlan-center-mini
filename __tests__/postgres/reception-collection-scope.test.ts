import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, rawPool, stubPostgresEnv } from "./_setup";

assertRealPostgresUrl();
stubPostgresEnv();
const { ensureSchema, getPool, insertAuditRow, resetPoolForTesting } = await import("../../lib/db");
const { readReceptionMoneyPermissions, requireReceptionCollection } = await import("../../lib/reception-collection-scope");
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

async function setCollectorPermission(allowed: boolean) {
  await getPool().query("UPDATE users SET permissions=$2 WHERE id=$1", [
    collectorId, JSON.stringify({ canCollectPayments: allowed }),
  ]);
}

it("denies default or inactive reception employees even with a current appointment and an old patient grant", async () => {
  const db = getPool();
  await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,(now() AT TIME ZONE 'Asia/Aden')::date,'09:00')", [patientId]);
  await insertAuditRow(db, {
    action: "collection.assign", entity: "patient", entityId: patientId, actorRole: "admin", actor: "synthetic-supervisor",
    details: { collectorId, patientNumber: number },
  });
  const decision = () => requireReceptionCollection(db, "reception", collector);
  await expect(decision()).rejects.toMatchObject({ status: 403 });
  await setCollectorPermission(true);
  await expect(decision()).resolves.toBeUndefined();
  expect(await readReceptionMoneyPermissions(db, collector)).toMatchObject({ canCollectPayments: true, canPrintOwnReceipts: false });
  await expect(requireReceptionCollection(db, "reception", "synthetic-peer")).rejects.toMatchObject({ status: 403 });
  await db.query("UPDATE users SET is_active=false WHERE id=$1", [collectorId]);
  await expect(decision()).rejects.toMatchObject({ status: 403 });
  await db.query("UPDATE users SET is_active=true WHERE id=$1", [collectorId]);
  await setCollectorPermission(false);
  await expect(decision()).rejects.toMatchObject({ status: 403 });
});

it("serializes concurrent approved-agreement retries and checks current employee authority on replay", async () => {
  await setCollectorPermission(true);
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

    await setCollectorPermission(false);
    await expect(collectApprovedAgreement(input)).rejects.toMatchObject({status:403});
    await expect(collectApprovedAgreement({ ...input, idempotencyKey: "scope-new-after-revocation" })).rejects.toMatchObject({status:403});
    await expect(collectApprovedAgreement({
      ...input, session: { ...reception, credentialVersion: sessionCredentialVersion("different-password") },
    })).rejects.toMatchObject({code:"unauthorized"});
    expect((await pool.query("SELECT id FROM payments WHERE patient_id=$1", [patientId])).rowCount).toBe(1);
  } finally { await hold.query("ROLLBACK"); hold.release(); await observers.end(); }
});

it("honours a permission update that is already in progress when collection starts", async () => {
  await setCollectorPermission(true);
  const { recordPayment } = await import("../../lib/db");
  const observers = rawPool();
  const update = await observers.connect();
  const key = "scope-revoke-while-queued";
  try {
    await update.query("BEGIN");
    await update.query("UPDATE users SET permissions=$2 WHERE id=$1", [collectorId, JSON.stringify({ canCollectPayments: false })]);
    const pending = Promise.allSettled([recordPayment({ patientId, invoiceId: null, amountMinor: 17, currency: "YER",
      kind: "payment", baseCurrency: "YER", exchangeRate: 1, method: "cash", note: null,
      createdBy: collector, actorRole: "reception", idempotencyKey: key })]);
    try {
      await expect.poll(async () => (await observers.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%FROM users%FOR SHARE%'`)).rows[0].n, { timeout: 6000 }).toBe(1);
    } finally { await update.query("COMMIT"); }
    expect(await pending).toMatchObject([{ status: "rejected", reason: { status: 403 } }]);
    expect((await observers.query("SELECT id FROM payments WHERE idempotency_key=$1", [key])).rowCount).toBe(0);
  } finally { await update.query("ROLLBACK"); update.release(); await observers.end(); }
});

it("shows personal cancellation authority to a verified owner at the reception desk and hides it after the binding moves", async () => {
  const { sessionCredentialVersion } = await import("../../lib/auth");
  const { bindTestStaffOwner } = await import("./_staff-owner-proof");
  const { setOwnerProofPoolForTesting } = await import("../../lib/owner-proof-runtime");
  vi.stubEnv("SESSION_SECRET", "synthetic-personal-owner-at-reception-desk");
  const db = getPool();
  const [oldOwner, nextOwner] = (await db.query<{ id: number; username: string }>(
    `INSERT INTO users(username,display_name,password_hash,role) VALUES
      ('synthetic-owner-desk','Owner desk','desk-hash','reception'),
      ('synthetic-next-desk','Other desk','desk-hash','reception') RETURNING id,username`)).rows;
  try {
    const credential = sessionCredentialVersion("desk-hash");
    bindTestStaffOwner(oldOwner.id, credential);
    expect((await readReceptionMoneyPermissions(db, oldOwner.username)).canCancelMistakenInvoices).toBe(true);
    expect((await readReceptionMoneyPermissions(db, nextOwner.username)).canCancelMistakenInvoices).toBe(false);
    bindTestStaffOwner(nextOwner.id, credential, "2");
    expect((await readReceptionMoneyPermissions(db, oldOwner.username)).canCancelMistakenInvoices).toBe(false);
    expect((await readReceptionMoneyPermissions(db, nextOwner.username)).canCancelMistakenInvoices).toBe(true);
  } finally {
    setOwnerProofPoolForTesting(null);
    vi.unstubAllEnvs();
  }
});
