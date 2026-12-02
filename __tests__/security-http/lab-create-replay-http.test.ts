import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { authedGet, authedMutation, harness } from "./_server";

it("keeps one priced dispatch and payable after concurrent browser retries, and keeps reception on its clinical projection", async () => {
  const { seeded, sessions } = await harness();
  const dbUrl = new URL(seeded.dbUrl);
  expect(dbUrl.pathname).toBe("/aqlan_sec_http");
  const pool = new Pool({connectionString: seeded.dbUrl});
  try {
    const directories = await authedGet("/api/parties?kind=doctor",sessions.admin);
    expect(directories.status).toBe(200);
    const doctor = (await directories.json()).find((p:{isActive:boolean})=>p.isActive);
    const fixture = await authedMutation("/api/laboratories",sessions.admin,"POST",JSON.stringify({
      name:"Synthetic replay laboratory "+randomUUID(), currency:"YER",
    }));
    expect(fixture.status).toBe(201);
    const lab = await fixture.json();
    const requestKey = "lab-"+randomUUID();
    const body = {patientId:seeded.patientAId,doctorId:doctor.id,partyId:lab.id,labName:lab.name,
      workType:"Synthetic keyed dispatch",sentDate:"2026-12-01",dueDate:"2026-12-10",cost:"1250",costCurrency:"YER"};
    const create = (data = body) => authedMutation("/api/lab",sessions.reception,"POST",JSON.stringify(data),{"Idempotency-Key":requestKey});
    const responses = await Promise.all([create(),create()]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,201]);
    const [first,second] = await Promise.all(responses.map(r=>r.json()));
    expect(first.id).toBe(second.id);
    for (const response of [first,second]) {
      expect(response).not.toHaveProperty("costMinor"); expect(response).not.toHaveProperty("payableId");
    }
    expect((await create({...body,workType:"Changed work"})).status).toBe(409);
    expect((await pool.query("SELECT id FROM payables WHERE lab_order_id=$1",[first.id])).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM audit_log WHERE action='lab_order.create' AND entity_id=$1",[String(first.id)])).rowCount).toBe(1);
    const stale = await authedMutation(`/api/lab/${first.id}`,sessions.admin,"PATCH",JSON.stringify({
      status:"cancelled",expectedStatus:"received",note:"Synthetic stale request",
    }));
    expect(stale.status).toBe(409);
    expect((await pool.query("SELECT status FROM lab_orders WHERE id=$1",[first.id])).rows[0].status).toBe("sent");
  } finally { await pool.end(); }
}, 90_000);
