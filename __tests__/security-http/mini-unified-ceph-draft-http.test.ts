import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { it, expect } from "vitest";
import { authedGet, authedMutation, baseUrl, harness, TEST_USERS } from "./_server";

const syntheticRaster = "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4CAIAAABD1OhwAAAB0UlEQVR4nO3OAQnAMAADsEqZgXm4f1U3USiMQAQk537wjMwHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEUZT6AoswHUJT5AIoyH0BR5gMoynwARZkPoCjzARRlPoCizAdQlPkAijIfQFHmAyjKfABFmQ+gKPMBFGU+gKLMB1CU+QCKMh9AUeYDKMp8AEWZD6Ao8wEU/ZCN+hQZ12vBAAAAAElFTkSuQmCC";

it("commits one scoped draft with server metrics, then reloads it from PostgreSQL", async () => {
  const h = await harness();
  const testDb = new URL(h.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(testDb.hostname);
  expect(testDb.pathname).toBe("/aqlan_sec_http");
  const db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  try {
    const doctor = (await db.query("SELECT party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0].party_id;
    const patient = (await db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'Synthetic tracing only',$2) RETURNING id",
      [`QA-TRACE-${randomUUID()}`, doctor])).rows[0].id;
    const caseId = (await db.query(`INSERT INTO ortho_cases(patient_id,status,start_date,created_by,responsible_doctor_id)
      VALUES($1,'active','2025-01-01',$2,$3) RETURNING id`, [patient, TEST_USERS.doctorA.username, doctor])).rows[0].id;
    const form = new FormData();
    form.set("file", new Blob([Buffer.from(syntheticRaster, "base64")], { type: "image/png" }), "synthetic-lateral.png");
    for (const [key, value] of Object.entries({ kind: "xray", title: "Synthetic lateral", orthoCaseId: String(caseId),
      photoStage: "initial", photoView: "lateral_ceph" })) form.set(key, value);
    const upload = await fetch(`${baseUrl}/api/patients/${patient}/documents`, {
      method: "POST", headers: { Origin: baseUrl, Cookie: h.sessions.doctorA.cookie }, body: form,
    });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const documentId = (await upload.json()).id;
    const path = `/api/ortho/workspace/${patient}?orthoCaseId=${caseId}`;
    const body = JSON.stringify({ operation: "append-ceph-draft", expectedRevision: 0,
      trace: { documentId, stage: "T0", system: "steiner", approvedBy: "not authoritative",
        landmarks: { S: { x: 0.3, y: 0.3 }, N: { x: 0.5, y: 0.3 }, A: { x: 0.4, y: 0.5 }, B: { x: 0.4, y: 0.7 },
          OcclP: { x: 0.2, y: 0.6 }, OcclA: { x: 0.8, y: 0.6 } },
        calibration: { first: { x: 0.1, y: 0.7 }, second: { x: 0.2, y: 0.7 }, mm: 10 } } });
    const saved = await authedMutation(path, h.sessions.doctorA, "POST", body);
    expect(saved.status, await saved.clone().text()).toBe(201);
    const receipt = await saved.json();
    expect(receipt.revision).toBe(1);
    const stale = await authedMutation(path, h.sessions.doctorA, "POST", body);
    expect(stale.status).toBe(409);
    expect((await authedGet(path, h.sessions.reception)).status).toBe(403);
    const reopened = await authedGet(path, h.sessions.doctorA);
    expect(reopened.status).toBe(200);
    const record = (await reopened.json()).workspace;
    expect(record).toMatchObject({ patientId: patient, orthoCaseId: caseId, revision: 1, approvedAnalyses: [] });
    expect(record.orthoCoreCase.analyses).toHaveLength(1);
    const draft = record.orthoCoreCase.analyses[0];
    expect(draft).toMatchObject({ id: receipt.draftId, linkedMediaId: `doc-${documentId}`, approvalStatus: "draft", examiner: TEST_USERS.doctorA.username });
    expect(draft).not.toHaveProperty("approvedBy");
    expect(draft.metrics.find((metric: { key: string }) => metric.key === "SNA").value).toBeCloseTo(45, 0);
    expect(draft.metrics.find((metric: { key: string }) => metric.key === "WITS_MM")).toMatchObject({
      value: 0, source: "ceph_manually_traced_occlp_occla", formulaVersion: expect.stringContaining("mini-explicit-wits-v1"),
    });
    const revisions = await db.query("SELECT command_type FROM ortho_clinical_workspace_revisions WHERE patient_id=$1 AND ortho_case_id=$2", [patient, caseId]);
    expect(revisions.rows).toEqual([{ command_type: "save_ceph_draft" }]);
  } finally {
    await db.end();
  }
}, 90_000);
