import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDefaultOrthoWorkspace } from "../../lib/ortho-workspace-types";
import { authedGet, authedMutation, baseUrl, harness, TEST_USERS } from "./_server";

type SavedPhoto = { id: number; title: string; bytes: Buffer };
type SavedCase = { id: number; name: string; original: SavedPhoto; derived: SavedPhoto };
let db: Client, browser: Browser, page: Page, patientId: number;
let sessions: Awaited<ReturnType<typeof harness>>["sessions"];
let older: SavedCase, current: SavedCase;

const workspacePath = (caseId: number) => `/api/ortho/workspace/${patientId}?orthoCaseId=${caseId}`;

async function uploadOrdinaryPhoto(title: string, color: string): Promise<SavedPhoto> {
  const encoded = await page.evaluate(fill => {
    const canvas = document.createElement("canvas");
    canvas.width = 12;
    canvas.height = 8;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, color);
  const bytes = Buffer.from(encoded, "base64");
  const response = await page.request.post(`${baseUrl}/api/patients/${patientId}/documents`, {
    headers: { Origin: baseUrl },
    multipart: { kind: "photo", title, file: { name: title + ".png", mimeType: "image/png", buffer: bytes } },
  });
  expect(response.status(), await response.text()).toBe(201);
  return { id: (await response.json()).id, title, bytes };
}

// Install the state that the primary binary had already committed before the rollback.
// The fallback's public upload path supplies actual image bytes without writing a derivative.
const foreignTitle = "Stored foreign reference";
const foreignAnnotation = "Only on the other case";
const foreignCrop = "9:16";

async function seedCase(caseId: number, name: string, colors: [string, string], foreign?: SavedPhoto): Promise<SavedCase> {
  const original = await uploadOrdinaryPhoto(name + " original", colors[0]);
  const derived = await uploadOrdinaryPhoto(name + " derived", colors[1]);
  await db.query("UPDATE patient_documents SET ortho_case_id=$1 WHERE id IN ($2,$3)", [caseId, original.id, derived.id]);
  await db.query("UPDATE patient_documents SET parent_document_id=$1 WHERE id=$2", [original.id, derived.id]);
  const snapshots = [1, 2].map(revision => {
    const record = createDefaultOrthoWorkspace(patientId, caseId);
    record.revision = revision;
    record.updatedBy = TEST_USERS.doctorA.username;
    record.questionnaire.chiefComplaint = `${name} history ${revision}`;
    record.orthoCoreCase = {
      media: [
        { id: `doc-${original.id}`, orthoCaseId: caseId, title: original.title, mediaKind: "photo",
          originalUrl: `/api/documents/${original.id}`, editorState: { cropRatio: "1:1",
            annotations: [{ id: "point", type: "text", x1: 0.2, y1: 0.4, text: `${name} annotation ${revision}` }] } },
        { id: `doc-${derived.id}`, orthoCaseId: caseId, parentMediaId: `doc-${original.id}`,
          title: derived.title, mediaKind: "photo", originalUrl: `/api/documents/${derived.id}` },
      ],
      financial: { reference: "private accounting " + name },
    };
    if (foreign && revision === 1) {
      // The stored metadata claims B, but the original document is owned by A.
      (record.orthoCoreCase.media as unknown[]).push({
        id: `doc-${foreign.id}`, orthoCaseId: caseId, title: foreignTitle, mediaKind: "photo",
        originalUrl: `/api/documents/${foreign.id}`, editorState: { cropRatio: foreignCrop,
          annotations: [{ type: "text", x1: 0.4, y1: 0.2, text: foreignAnnotation }] },
      });
    }
    return record;
  });
  const saved = snapshots[1];
  const { rows: [workspace] } = await db.query(`INSERT INTO ortho_clinical_workspaces
    (patient_id,ortho_case_id,scope_key,revision,questionnaire,orthocore_case,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
  [patientId, caseId, `case:${caseId}`, saved.revision, saved.questionnaire, saved.orthoCoreCase, saved.updatedBy]);
  for (const snapshot of snapshots) {
    await db.query(`INSERT INTO ortho_clinical_workspace_revisions
      (workspace_id,patient_id,ortho_case_id,revision,command_type,actor_username,actor_role,snapshot)
      VALUES ($1,$2,$3,$4,'save_workspace',$5,'doctor',$6)`,
    [workspace.id, patientId, caseId, snapshot.revision, saved.updatedBy, snapshot]);
  }
  return { id: caseId, name, original, derived };
}

beforeAll(async () => {
  const h = await harness();
  sessions = h.sessions;
  const target = new URL(h.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
  expect(target.pathname).toBe("/aqlan_sec_http");
  db = new Client({ connectionString: target.toString(), ssl: false });
  await db.connect();
  const { rows: [doctor] } = await db.query("SELECT role, party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username]);
  expect(doctor.role).toBe("doctor");
  const { rows: [patient] } = await db.query(`INSERT INTO patients(patient_number,full_name,primary_doctor_id)
    VALUES ($1,'Synthetic fallback patient',$2) RETURNING id`, [`SYN-FALLBACK-${randomUUID()}`, doctor.party_id]);
  patientId = patient.id;
  const { rows: cases } = await db.query(`INSERT INTO ortho_cases(patient_id,status,start_date,responsible_doctor_id,created_by)
    VALUES ($1,'completed','2023-01-01',$2,$3),($1,'active','2025-01-01',$2,$3) RETURNING id`,
  [patientId, doctor.party_id, TEST_USERS.doctorA.username]);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const [name, ...value] = sessions.doctorA.cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  await context.route("**/*", route => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
  page = await context.newPage();
  older = await seedCase(cases[0].id, "Saved case A", ["#cf8031", "#efa124"]);
  current = await seedCase(cases[1].id, "Saved case B", ["#6759ad", "#57d794"], older.original);
}, 120_000);

afterAll(async () => { await browser?.close(); await db?.end(); });

it("reads each case and its historical revisions through the same doctor and patient privacy rules", async () => {
  for (const entry of [older, current]) {
    for (const revision of [1, 2]) {
      const path = workspacePath(entry.id) + "&revision=" + revision;
      const read = await authedGet(path, sessions.doctorA);
      expect(read.status).toBe(200);
      expect(read.headers.get("cache-control")).toContain("no-store");
      const { workspace, documents, revisions } = await read.json();
      expect([...revisions].sort()).toEqual([1, 2]);
      expect(documents.map((document: { id: number }) => document.id).sort((a: number, b: number) => a - b))
        .toEqual([entry.original.id, entry.derived.id]);
      expect(workspace).toMatchObject({ patientId, orthoCaseId: entry.id, revision,
        questionnaire: { chiefComplaint: `${entry.name} history ${revision}` },
        orthoCoreCase: { media: [expect.objectContaining({ editorState: expect.objectContaining({
          annotations: [expect.objectContaining({ text: `${entry.name} annotation ${revision}` })],
        }) }), expect.objectContaining({ parentMediaId: `doc-${entry.original.id}` })] } });
      expect(workspace.orthoCoreCase).not.toHaveProperty("financial");
      expect((await authedGet(path, sessions.doctorB)).status).toBe(403);
      expect((await authedGet(path, sessions.reception)).status).toBe(403);
      const adminRead = await authedGet(path, sessions.admin);
      expect(adminRead.status).toBe(200);
      if (entry === current && revision === 1) {
        for (const data of [{ workspace, documents }, await adminRead.json()]) {
          const body = JSON.stringify(data);
          for (const value of [foreignTitle, foreignCrop, foreignAnnotation, `/api/documents/${older.original.id}`]) {
            expect(body).not.toContain(JSON.stringify(value));
          }
        }
      }
    }
    expect((await authedGet(workspacePath(entry.id) + "&revision=3", sessions.doctorA)).status).toBe(404);
    expect((await authedGet(workspacePath(entry.id) + "&revision=1&revision=2", sessions.doctorA)).status).toBe(400);
    for (const photo of [entry.original, entry.derived]) {
      const path = "/api/documents/" + photo.id;
      const read = await authedGet(path, sessions.doctorA);
      expect(read.status).toBe(200);
      expect(Buffer.from(await read.arrayBuffer())).toEqual(photo.bytes);
      expect((await authedGet(path, sessions.doctorB)).status).toBe(403);
    }
  }
});

it("rechecks the treating doctor's photo grant on current records, past revisions and stored file requests", async () => {
  const doctor = TEST_USERS.doctorA.username;
  const { rows: [before] } = await db.query<{ permissions: string }>("SELECT permissions FROM users WHERE username=$1", [doctor]);
  const permissions = JSON.parse(before.permissions);
  expect(permissions.canViewXrays).toBe(true);
  try {
    await db.query("UPDATE users SET permissions=$1 WHERE username=$2", [JSON.stringify({ ...permissions, canViewXrays: false }), doctor]);
    for (const scope of [workspacePath(older.id), workspacePath(older.id) + "&revision=1"]) {
      const read = await authedGet(scope, sessions.doctorA);
      expect(read.status).toBe(200);
      const { workspace, documents } = await read.json();
      expect(workspace.questionnaire.chiefComplaint).toContain(older.name);
      expect(workspace.orthoCoreCase.media).toEqual([]);
      expect(documents).toEqual([]);
    }
    for (const photo of [older.original, older.derived]) {
      expect((await authedGet("/api/documents/" + photo.id, sessions.doctorA)).status).toBe(403);
    }
  } finally {
    await db.query("UPDATE users SET permissions=$1 WHERE username=$2", [before.permissions, doctor]);
  }
});

it("preserves the current records, revision rows and document links through write refusals", async () => {
  async function savedState() {
    const snapshots = await db.query("SELECT to_jsonb(r) AS row FROM ortho_clinical_workspace_revisions r WHERE patient_id=$1 ORDER BY id", [patientId]);
    const records = await db.query("SELECT to_jsonb(w) AS row FROM ortho_clinical_workspaces w WHERE patient_id=$1 ORDER BY id", [patientId]);
    const documents = await db.query("SELECT to_jsonb(d) AS row FROM patient_documents d WHERE patient_id=$1 ORDER BY id", [patientId]);
    return { snapshots: snapshots.rows, records: records.rows, documents: documents.rows };
  }
  const saved = await savedState();
  expect(saved.records).toHaveLength(2);
  expect(saved.snapshots).toHaveLength(4);
  expect(saved.documents).toHaveLength(4);
  const replacement = JSON.stringify({ expectedRevision: 2, workspace: { orthoCaseId: older.id, questionnaire: { chiefComplaint: "replacement" } } });
  for (const path of [workspacePath(older.id), workspacePath(older.id) + "&revision=1", `/api/ortho/workspace/${patientId}`]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const refused = await authedMutation(path, sessions.doctorA, method, replacement);
      expect(refused.status, method + " " + path).toBe(405);
    }
  }
  for (const session of [sessions.doctorA, sessions.admin]) {
    const refused = await authedMutation(`/api/ortho/presentation/${patientId}`, session, "POST",
      JSON.stringify({ orthoCaseId: older.id, selectedMediaIds: [`doc-${older.original.id}`] }));
    expect([404, 405]).toContain(refused.status);
    const update = await authedMutation(workspacePath(current.id), session, "PUT", replacement);
    expect(update.status).toBe(405);
  }
  for (const orthoCaseId of [undefined, String(older.id)]) {
    const refused = await page.request.post(`${baseUrl}/api/patients/${patientId}/documents`, {
      headers: { Origin: baseUrl }, multipart: {
        file: { name: "derived.png", mimeType: "image/png", buffer: older.original.bytes },
        title: "Proposed derivative", kind: "photo", parentDocumentId: String(older.original.id),
        ...(orthoCaseId ? { orthoCaseId } : {}),
      },
    });
    expect(refused.status()).toBe(403);
  }
  expect(await savedState()).toEqual(saved);
});

it("opens the saved case on the ordinary patient page and keeps old responses out of a later selection", async () => {
  const patientUrl = `${baseUrl}/patients/${patientId}?tab=treatment&sub=ortho`;
  await page.goto(patientUrl);
  await page.getByText("عرض سجل التقويم المحفوظ", { exact: true }).click();
  const viewer = page.getByTestId("ortho-readonly-viewer");
  const cases = viewer.getByTestId("ortho-case-switcher");
  const revisions = viewer.getByTestId("ortho-revision-switcher");
  for (const [entry, other] of [[current, older], [older, current]] as const) {
    await cases.selectOption(String(entry.id));
    await viewer.getByText(entry.name + " history 2", { exact: true }).first().waitFor();
    expect(await revisions.inputValue()).toBe("");
    await revisions.selectOption("1");
    await viewer.getByText(entry.name + " history 1", { exact: true }).first().waitFor();
    await viewer.getByRole("list", { name: "تعليقات الصورة" }).getByText(entry.name + " annotation 1", { exact: true }).waitFor();
    await viewer.getByText("1:1", { exact: true }).waitFor();
    for (const photo of [entry.original, entry.derived]) {
      await viewer.locator(`a[href="/api/documents/${photo.id}"]`).first().waitFor();
    }
    expect(await viewer.locator(`a[href="/api/documents/${other.original.id}"]`).count()).toBe(0);
    const renderedRecord = await viewer.textContent();
    for (const value of [foreignTitle, foreignCrop, foreignAnnotation]) expect(renderedRecord).not.toContain(value);
    expect(await viewer.getByRole("textbox").count()).toBe(0);
    expect(await viewer.locator("textarea, input[type=file], [contenteditable=true]").count()).toBe(0);
  }

  // Hold A's current snapshot until B is on screen, then release the older response.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const olderUrl = (url: URL) => url.pathname === `/api/ortho/workspace/${patientId}`
    && url.searchParams.get("orthoCaseId") === String(older.id) && !url.searchParams.has("revision");
  await page.route(olderUrl, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await Promise.all([
      page.waitForRequest(request => olderUrl(new URL(request.url()))),
      revisions.selectOption(""),
    ]);
    await cases.selectOption(String(current.id));
    await viewer.getByText(current.name + " history 2", { exact: true }).first().waitFor();
    release();
    await page.unrouteAll({ behavior: "wait" });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await cases.inputValue()).toBe(String(current.id));
    expect(await viewer.getByText(older.name + " history 2", { exact: true }).count()).toBe(0);
    expect(await viewer.locator(`a[href="/api/documents/${older.original.id}"]`).count()).toBe(0);
  } finally { release(); }
}, 90_000);
