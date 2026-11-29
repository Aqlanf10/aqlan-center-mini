import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "pg";
import { authedGet, authedMutation, harness } from "./_server";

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
