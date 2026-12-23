import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { authedGet, authedMutation, harness, TEST_USERS } from "./_server";

it("keeps server-computed cast drafts private and intact after a scoped workspace save", async () => {
  const h = await harness();
  const url = new URL(h.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);
  expect(url.pathname).toBe("/aqlan_sec_http");
  const db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  try {
    const doctor = (await db.query("SELECT party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0].party_id;
    const patient = (await db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'Synthetic cast only',$2) RETURNING id",
      [`QA-CAST-${randomUUID()}`, doctor])).rows[0].id;
    const caseId = (await db.query("INSERT INTO ortho_cases(patient_id,status,start_date,created_by,responsible_doctor_id) VALUES($1,'active','2025-01-01',$2,$3) RETURNING id",
      [patient, TEST_USERS.doctorA.username, doctor])).rows[0].id;
    const path = `/api/ortho/workspace/${patient}?orthoCaseId=${caseId}`;
    const cast = { stage: "permanent", toothWidths: { "11": 8 }, measurements: { overjet: 0 } };
    const call = (expectedRevision: number) => authedMutation(path, h.sessions.doctorA, "POST",
      JSON.stringify({ operation: "append-cast-draft", expectedRevision, cast }));
    expect((await call(0)).status).toBe(422);
    const savedExam = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0,
      workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "normal", value: "أسنان دائمة مكتملة (Permanent Dentition)" },
      } } } },
    }));
    expect(savedExam.status, await savedExam.clone().text()).toBe(200);
    const saved = await call(1);
    expect(saved.status, await saved.clone().text()).toBe(201);
    const receipt = await saved.json();
    expect(receipt.revision).toBe(2);
    expect((await call(1)).status).toBe(409);
    expect((await authedGet(path, h.sessions.reception)).status).toBe(403);
    expect((await authedMutation(path, h.sessions.reception, "POST",
      JSON.stringify({ operation: "append-cast-draft", expectedRevision: 2, cast }))).status).toBe(403);
    const record = (await (await authedGet(path, h.sessions.doctorA)).json()).workspace;
    const drafts = record.orthoCoreCase.miniCastDrafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      id: receipt.draftId, status: "draft", input: { stage: "permanent", measurements: { overjet: 0, overbite: null } },
    });
    expect(record.approvedAnalyses).toEqual([]);
    const general = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 2, workspace: { orthoCoreCase: { ...record.orthoCoreCase, miniCastDrafts: [] } },
    }));
    expect(general.status, await general.clone().text()).toBe(200);
    const after = (await (await authedGet(path, h.sessions.doctorA)).json()).workspace;
    expect(after.orthoCoreCase.miniCastDrafts).toEqual(drafts);
    expect((await db.query("SELECT count(*)::int AS n FROM ortho_clinical_workspace_revisions WHERE patient_id=$1 AND ortho_case_id=$2 AND command_type='save_cast_draft'",
      [patient, caseId])).rows).toEqual([{ n: 1 }]);
  } finally {
    await db.end();
  }
}, 90_000);
