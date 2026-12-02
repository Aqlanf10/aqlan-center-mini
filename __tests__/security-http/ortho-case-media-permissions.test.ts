import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { storageKey } from "../../lib/storage";
import { authedGet, authedMutation, baseUrl, harness, TEST_USERS, type Session } from "./_server";

// Distinct one-pixel RGB PNGs provide byte-level assertions on the exported presentation.
const sourceA = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYqe8LAALaATb4YyjrAAAAAElFTkSuQmCC";
const sourceB = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQMbgMAAG7ATD2amn6AAAAAElFTkSuQmCC";
const derivative = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgbo0GAAGKAOy8SsHIAAAAAElFTkSuQmCC";

let db: Client, sessions: Awaited<ReturnType<typeof harness>>["sessions"];
let patient: number, selectedCase: number, otherCase: number;
const workspace = () => `/api/ortho/workspace/${patient}?orthoCaseId=${selectedCase}`;
const permissions = () => `/api/ortho/my-permissions?patientId=${patient}&orthoCaseId=${selectedCase}`;

beforeAll(async () => {
  const state = await harness();
  const target = new URL(state.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
  expect(target.pathname).toBe("/aqlan_sec_http");
  sessions = state.sessions;
  db = new Client({ connectionString: state.seeded.dbUrl, ssl: false });
  await db.connect();
  const { rows: [{ party_id: doctor }] } = await db.query<{ party_id: number }>(
    "SELECT party_id FROM users WHERE username=$1 AND role='doctor'", [TEST_USERS.doctorA.username],
  );
  const { rows: [record] } = await db.query<{ id: number }>(
    "INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'Synthetic media permission patient',$2) RETURNING id",
    ["SYN-MEDIA-" + randomUUID(), doctor],
  );
  patient = record.id;
  const { rows: cases } = await db.query<{ id: number; status: string }>(
    `INSERT INTO ortho_cases(patient_id,status,start_date,responsible_doctor_id,created_by)
     VALUES($1,'completed','2024-01-01',$2,$3),($1,'active','2025-01-01',$2,$3) RETURNING id,status`,
    [patient, doctor, TEST_USERS.doctorA.username],
  );
  selectedCase = cases.find(row => row.status === "active")!.id;
  otherCase = cases.find(row => row.status === "completed")!.id;
}, 120_000);
afterAll(async () => { await db?.end(); });

function presentation(session: Session, documentId?: number) {
  return authedMutation(`/api/ortho/presentation/${patient}`, session, "POST", JSON.stringify({
    format: "pptx", orthoCaseId: selectedCase, anonymize: false,
    selectedMediaIds: documentId ? [`doc-${documentId}`] : [],
  }));
}

function save(session: Session, revision: number, record: Record<string, unknown>) {
  return authedMutation(workspace(), session, "PUT", JSON.stringify({
    expectedRevision: revision, workspace: { orthoCaseId: selectedCase, ...record },
  }));
}

async function upload(caseId: number, encoded: string, parentId?: number) {
  const form = new FormData();
  form.set("kind", "photo");
  form.set("orthoCaseId", String(caseId));
  form.set("photoView", "intraoral_frontal");
  form.set("file", new Blob([Uint8Array.from(Buffer.from(encoded, "base64"))], { type: "image/png" }), "synthetic.png");
  if (parentId !== undefined) form.set("parentDocumentId", String(parentId));
  return fetch(`${baseUrl}/api/patients/${patient}/documents`, {
    method: "POST", headers: { Cookie: sessions.doctorA.cookie, Origin: baseUrl, "Sec-Fetch-Site": "same-origin" }, body: form,
  });
}

async function sourceImage(encoded: string) {
  const response = await upload(selectedCase, encoded);
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json() as { id: number }).id;
}

it("keeps reception and an unassigned doctor out of case records, edits and presentations", async () => {
  for (const session of [sessions.reception, sessions.doctorB]) {
    for (const response of [await authedGet(workspace(), session), await save(session, 0, {}), await presentation(session)]) {
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).not.toHaveProperty("workspace");
    }
  }
  expect((await authedGet(permissions(), sessions.reception)).status).toBe(403);
  const unassigned = await authedGet(permissions(), sessions.doctorB);
  expect(unassigned.status).toBe(200);
  expect(await unassigned.json()).toEqual({ moduleVisible: false, isOwner: false, permissions: {}, sections: {}, fields: {} });
  const authorized = await authedGet(permissions(), sessions.doctorA);
  expect(authorized.status).toBe(200);
  expect(await authorized.json()).toMatchObject({ moduleVisible: true, permissions: { "photos.view": true } });
});

it("embeds the selected original PNG when metadata names another same-case original as its derivative", async () => {
  const a = await sourceImage(sourceA), b = await sourceImage(sourceB);
  const before = await authedGet(workspace(), sessions.doctorA);
  expect(before.status).toBe(200);
  const { revision } = (await before.json()).workspace;
  const originalUrl = `/api/documents/${a}`, derivedUrl = `/api/documents/${b}`;
  const saved = await save(sessions.doctorA, revision, { orthoCoreCase: { media: [
    { id: `doc-${a}`, orthoCaseId: selectedCase, originalUrl, derivedUrl, mediaKind: "photo", viewType: "intraoral_frontal" },
  ] } });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect((await saved.json()).workspace.orthoCoreCase.media[0]).toMatchObject({ originalUrl, derivedUrl });
  const deck = await presentation(sessions.doctorA, a);
  expect(deck.status, deck.status === 200 ? "" : await deck.clone().text()).toBe(200);
  expect(deck.headers.get("content-type")).toContain("application/vnd.openxmlformats-officedocument.presentationml.presentation");
  const dir = mkdtempSync(join(tmpdir(), "ortho-selected-media-"));
  try {
    const path = join(dir, "selected.pptx");
    writeFileSync(path, Buffer.from(await deck.arrayBuffer()));
    const members = execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).trim().split("\n");
    const images = members.filter(name => name.startsWith("ppt/media/"));
    expect(images).toHaveLength(1);
    expect(images[0]).toMatch(/\.png$/);
    const bytes = execFileSync("unzip", ["-p", path, images[0]]);
    expect(bytes).toEqual(Buffer.from(sourceA, "base64"));
    expect(bytes).not.toEqual(Buffer.from(sourceB, "base64"));
    const relationships = execFileSync("unzip", ["-p", path, "ppt/slides/_rels/slide*.xml.rels"], { encoding: "utf8" });
    expect(relationships).toContain(`Target="../${images[0].slice(4)}"`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects a derivative linked across cases before adding a document or storing its bytes", async () => {
  const parent = await sourceImage("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOYOGkyAANuAbftPJQxAAAAAElFTkSuQmCC");
  const count = async () => (await db.query("SELECT id FROM patient_documents WHERE patient_id=$1", [patient])).rowCount;
  const before = await count();
  const hash = createHash("sha256").update(Buffer.from(derivative, "base64")).digest("hex");
  const path = join(process.cwd(), ".sec-http-storage", "documents", storageKey(hash, "png"));
  expect(existsSync(path)).toBe(false);
  const response = await upload(otherCase, derivative, parent);
  expect(response.status, await response.clone().text()).toBe(400);
  expect(await count()).toBe(before);
  expect(existsSync(path)).toBe(false);
});

it("retains the signed diagnosis and revision when its approving clinician tries a generic overwrite", async () => {
  const before = await authedGet(workspace(), sessions.doctorA);
  expect(before.status).toBe(200);
  const { workspace: current } = await before.json();
  const signed = await save(sessions.doctorA, current.revision, {
    diagnosisSummary: { ...current.diagnosisSummary, finalDiagnosisAr: "Synthetic signed diagnosis", approvedAt: "2025-01-01T00:00:00Z" },
  });
  expect(signed.status, await signed.clone().text()).toBe(200);
  const { workspace: approved } = await signed.json();
  expect(approved.diagnosisSummary.approvedBy).toBe(TEST_USERS.doctorA.username);
  const denied = await save(sessions.doctorA, approved.revision, {
    diagnosisSummary: { ...approved.diagnosisSummary, finalDiagnosisAr: "Synthetic replacement" },
  });
  expect(denied.status).toBe(403);
  const read = await authedGet(workspace(), sessions.doctorA);
  expect(read.status).toBe(200);
  expect((await read.json()).workspace).toMatchObject({ revision: approved.revision, diagnosisSummary: approved.diagnosisSummary });
});

it("revokes an assigned doctor's authored photograph across workspace, file, PDF and PPTX using the same session", async () => {
  const original = await sourceImage(sourceA);
  const initial = await (await authedGet(workspace(), sessions.doctorA)).json();
  const authored = await save(sessions.doctorA, initial.workspace.revision, {
    orthoCoreCase: { ...initial.workspace.orthoCoreCase, media: [{ id: `doc-${original}`, originalUrl: `/api/documents/${original}` }] },
  });
  expect(authored.status).toBe(200);
  const { rows: [actor] } = await db.query("SELECT id,staff_access FROM users WHERE username=$1", [TEST_USERS.doctorA.username]);
  try {
    await db.query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1", [actor.id, JSON.stringify({
      revision: 1, overrides: { "clinical.documents.view": false, "clinical.chart.view": false }, delegable: [],
    })]);
    const response = await authedGet(workspace(), sessions.doctorA);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.workspace.orthoCoreCase.media).toEqual([]);
    expect(body.workspace.clinicalExam.teeth).toEqual({});
    expect(body.access.fields).toMatchObject({ previousPhotos: false, toothChart: false });
    expect((await authedGet(`/api/documents/${original}`, sessions.doctorA)).status).toBe(403);
    for (const format of ["pdf", "pptx"]) {
      const exportResult = await authedMutation(`/api/ortho/presentation/${patient}`, sessions.doctorA, "POST",
        JSON.stringify({ format, orthoCaseId: selectedCase, selectedMediaIds: [`doc-${original}`] }));
      expect(exportResult.status).toBe(403);
    }
  } finally {
    await db.query("UPDATE users SET staff_access=$2::jsonb WHERE id=$1", [actor.id, actor.staff_access]);
  }
  expect((await authedGet(`/api/documents/${original}`, sessions.doctorA)).status).toBe(200);
});
