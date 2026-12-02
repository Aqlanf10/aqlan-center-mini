import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "pg";
import { chromium } from "playwright";
import { authedGet, authedMutation, harness } from "./_server";
import { staffAccessFixture } from "./_staff-access-server";

let h: Awaited<ReturnType<typeof harness>>, db: Client, patient: number;
beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  patient = (await db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic collection desk') RETURNING id", ["COL-" + crypto.randomUUID()])).rows[0].id;
  await db.query("INSERT INTO cashier_shifts(opened_by) SELECT 'synthetic' WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')");
});
afterAll(async () => { await db?.end(); });

it("lets a designated employee take an on-account payment and reprint their own receipt without patient assignment or attendance", async () => {
  const desk = h.sessions.reception;
  const path = `/api/patients/${patient}`;
  const eligibilityRows = await db.query(`SELECT
    EXISTS (SELECT 1 FROM visits WHERE patient_id=$1) AS visit,
    EXISTS (SELECT 1 FROM appointments WHERE patient_id=$1) AS appointment,
    EXISTS (SELECT 1 FROM audit_log WHERE action='collection.assign' AND entity_id=$1::int::text) AS assignment`, [patient]);
  expect(eligibilityRows.rows).toEqual([{ visit: false, appointment: false, assignment: false }]);
  expect((await authedGet(path + "/ledger?view=account", desk)).status).toBe(200);
  const collect = () => authedMutation("/api/payments", desk, "POST",
    JSON.stringify({ patientId: patient, currency: "YER", kind: "payment", method: "cash", amount: "13" }),
    { "Idempotency-Key": `scope-receipt-${patient}` });
  const posted = await collect();
  expect(posted.status, await posted.clone().text()).toBe(201);
  const receipt = await posted.json();
  expect((await collect()).status).toBe(200);
  expect((await authedGet(`/print/receipt/${receipt.id}`, desk)).status).toBe(200);
  expect((await authedMutation("/api/print-log", desk, "POST", JSON.stringify({ docType: "receipt", docId: receipt.id }))).status).toBe(200);
  expect((await db.query("SELECT id FROM payments WHERE patient_id=$1", [patient])).rowCount).toBe(1);
  expect((await db.query("SELECT 1 FROM document_prints WHERE doc_type='receipt' AND doc_id=$1", [String(receipt.id)])).rowCount).toBe(1);
});

it("refuses both fresh and replayed agreement collections after revocation on the same reception session", async () => {
  const fixture = await staffAccessFixture();
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  try {
    const { db, origin } = fixture;
    const owner = await fixture.signIn(browser, fixture.owner.username);
    const account = await fixture.addStaff("reception", "agreement-reception", "Synthetic agreement desk");
    const employee = await fixture.signIn(browser, account.username);
    const grantCollection = async (value: boolean) => {
      const path = `/api/staff-access/${account.id}`;
      const profile = await owner.request.get(path);
      expect(profile.status()).toBe(200);
      const result = await owner.request.patch(path, { headers: { Origin: origin }, data: {
        expectedRevision: (await profile.json()).revision,
        grants: { "finance.payments.collect": value }, reason: "Synthetic agreement collection access",
      } });
      expect(result.status(), await result.text()).toBe(200);
    };
    await grantCollection(true);
    await db.query("INSERT INTO cashier_shifts(opened_by) SELECT 'synthetic' WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')");
    const { rows: [patient] } = await db.query<{ id: number }>(
      "INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic agreement desk') RETURNING id", [account.username]);
    const { rows: [plan] } = await db.query<{ id: number }>(`INSERT INTO treatment_plans
      (patient_id,title,total_minor,base_currency,start_date,consent_at,consent_by)
      VALUES($1,'Synthetic collection authority',10000,'YER','2026-01-01',now(),$2) RETURNING id`, [patient.id, fixture.owner.username]);
    await db.query("INSERT INTO plan_installments(plan_id,number,due_date,amount_minor) VALUES($1,1,'2026-01-01',10000)", [plan.id]);
    const planPath = `/api/plans/${plan.id}`;
    const approved = await owner.request.post(`${planPath}/financial-approval`, {
      headers: { Origin: origin, "Idempotency-Key": "scope-approval-" + plan.id },
      data: { expectedTotalMinor: 10000, currency: "YER", source: { kind: "new" }, reason: "Synthetic approval" },
    });
    expect(approved.status(), await approved.text()).toBe(201);
    const key = "scope-collect-" + plan.id;
    const collect = (path: string, attempt: string) => employee.request.post(path, {
      headers: { Origin: origin, "Idempotency-Key": attempt },
      data: { planId: plan.id, patientId: patient.id, kind: "payment", amount: "100", currency: "YER", method: "cash" },
    });
    const issued = await collect(planPath, key);
    expect(issued.status(), await issued.text()).toBe(201);
    const snapshot = async () => (await db.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM invoices i WHERE patient_id=$1) AS invoices,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM payments p WHERE patient_id=$1) AS receipts,
      (SELECT count(*)::int FROM audit_log WHERE entity='payment' AND entity_id IN
        (SELECT id::text FROM payments WHERE patient_id=$1)) AS payment_audits`, [patient.id])).rows[0];
    const before = await snapshot();
    await grantCollection(false);
    expect((await (await employee.request.get("/api/auth/me")).json()).username).toBe(account.username);
    for (const path of [planPath, "/api/payments"]) {
      for (const attempt of [key, key + "-new"]) {
        const denied = await collect(path, attempt);
        expect(denied.status(), await denied.text()).toBe(403);
        expect((await denied.json()).message).toContain("صلاحية تحصيل");
      }
    }
    const rotated = await owner.request.patch(`/api/users/${account.id}`, {
      headers: { Origin: origin }, data: { password: "Synthetic!Agreement2" },
    });
    expect(rotated.status(), await rotated.text()).toBe(200);
    expect((await collect(planPath, key)).status()).toBe(401);
    expect(await snapshot()).toEqual(before);
  } finally {
    await browser.close();
    await fixture.close();
  }
});
