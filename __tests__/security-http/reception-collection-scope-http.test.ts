import { afterAll, beforeAll, expect, it } from "vitest";
import { Client } from "pg";
import { authedGet, authedMutation, harness, TEST_USERS } from "./_server";

let h: Awaited<ReturnType<typeof harness>>, db: Client, patient: number;
beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  patient = (await db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic collection desk') RETURNING id", ["COL-" + Date.now()])).rows[0].id;
  await db.query("INSERT INTO cashier_shifts(opened_by) SELECT 'synthetic' WHERE NOT EXISTS(SELECT 1 FROM cashier_shifts WHERE status='open')");
});
afterAll(async () => { await db?.end(); });

it("keeps account reads available while grant and revocation govern collection, replay and receipt print events", async () => {
  const desk = h.sessions.reception;
  const ledger = `/api/patients/${patient}/ledger?view=account`;
  const assignment = `/api/patients/${patient}/collection-assignment`;
  const decision = (action: string) => JSON.stringify({ action, username: TEST_USERS.reception.username });
  const collect = () => authedMutation("/api/payments", desk, "POST",
    JSON.stringify({ patientId: patient, currency: "YER", kind: "payment", method: "cash", amount: "13" }),
    { "Idempotency-Key": `scope-receipt-${patient}` });
  const printLog = (id: number) => authedMutation("/api/print-log", desk, "POST", JSON.stringify({ docType: "receipt", docId: id }));
  expect((await authedGet(ledger, desk)).status).toBe(200);
  expect((await collect()).status).toBe(403);
  expect((await authedMutation(assignment, desk, "POST", decision("grant"))).status).toBe(403);
  expect((await authedMutation(assignment, h.sessions.admin, "POST", decision("grant"))).status).toBe(200);
  const posted = await collect();
  expect(posted.status, await posted.clone().text()).toBe(201);
  const receipt = await posted.json();
  expect((await collect()).status).toBe(200);
  expect((await authedGet(`/print/receipt/${receipt.id}`, desk)).status).toBe(200);
  expect((await printLog(receipt.id)).status).toBe(200);
  expect((await authedMutation(assignment, h.sessions.admin, "POST", decision("revoke"))).status).toBe(200);
  expect((await authedGet(ledger, desk)).status).toBe(200);
  expect((await collect()).status).toBe(403);
  expect((await authedGet(`/print/receipt/${receipt.id}`, desk)).status).toBe(404);
  expect((await printLog(receipt.id)).status).toBe(403);
  expect((await db.query("SELECT id FROM payments WHERE patient_id=$1", [patient])).rowCount).toBe(1);
  expect((await db.query("SELECT 1 FROM document_prints WHERE doc_type='receipt' AND doc_id=$1", [String(receipt.id)])).rowCount).toBe(1);
});
