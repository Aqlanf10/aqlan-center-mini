import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { Client } from "pg";
import { authedGet, authedMutation, baseUrl, harness, TEST_USERS } from "./_server";

let h: Awaited<ReturnType<typeof harness>>, db: Client, browser: Browser, doctorId: number;
beforeAll(async () => {
  h = await harness();
  const target = new URL(h.seeded.dbUrl);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
  expect(target.pathname).toBe("/aqlan_sec_http");
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  const doctor = (await db.query("SELECT role, party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0];
  expect(doctor.role).toBe("doctor");
  doctorId = doctor.party_id;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
}, 120_000);
afterAll(async () => { await browser?.close(); await db?.end(); });

async function patientCases() {
  const patient = (await db.query<{ id: number }>(`INSERT INTO patients(patient_number, full_name, primary_doctor_id)
    VALUES ($1,'Synthetic clinical acceptance',$2) RETURNING id`, [`SYN-ORTHO-${randomUUID()}`, doctorId])).rows[0].id;
  const [a, b] = (await db.query<{ id: number }>(`INSERT INTO ortho_cases
    (patient_id,status,start_date,created_by,responsible_doctor_id)
    VALUES ($1,'completed','2024-01-01',$2,$3),($1,'active','2025-01-01',$2,$3) RETURNING id`,
  [patient, TEST_USERS.doctorA.username, doctorId])).rows.map(row => row.id);
  return { patient, a, b };
}

async function doctorPage() {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  const [name, ...value] = h.sessions.doctorA.cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === baseUrl || url.protocol === "blob:" ? route.continue() : route.abort();
  });
  return context.newPage();
}

const patientUrl = (patient: number, tab: string) => `${baseUrl}/patients/${patient}?tab=treatment&sub=ortho&orthoTab=${tab}`;
const workspacePath = (patient: number, caseId: number) => `/api/ortho/workspace/${patient}?orthoCaseId=${caseId}`;
const complaint = (page: Page) => page.getByPlaceholder(/سبب الزيارة بكلمات المريض|Patient chief complaint/);
const switcher = (page: Page) => page.getByTestId("ortho-case-switcher");

async function savedEdit(page: Page, patient: number, caseId: number, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PUT" && r.url() === baseUrl + workspacePath(patient, caseId)),
    action(),
  ]);
  expect(response.status(), await response.text()).toBe(200);
  const { workspace } = await response.json();
  expect(workspace).toMatchObject({ patientId: patient, orthoCaseId: caseId });
  return workspace;
}

it("saves both cases as their treating doctor and reopens their distinct histories", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    await page.goto(patientUrl(patient, "questionnaire"));
    await complaint(page).waitFor();
    expect(await switcher(page).inputValue()).toBe(String(b));
    await savedEdit(page, patient, b, () => complaint(page).fill("Synthetic history B"));
    await switcher(page).selectOption(String(a));
    await expect.poll(() => complaint(page).inputValue()).toBe("");
    await savedEdit(page, patient, a, () => complaint(page).fill("Synthetic history A"));
    await switcher(page).selectOption(String(b));
    await expect.poll(() => complaint(page).inputValue()).toBe("Synthetic history B");
    await page.reload();
    await expect.poll(() => complaint(page).inputValue()).toBe("Synthetic history B");
    await switcher(page).selectOption(String(a));
    await expect.poll(() => complaint(page).inputValue()).toBe("Synthetic history A");
    for (const [caseId, chiefComplaint] of [[a, "Synthetic history A"], [b, "Synthetic history B"]] as const) {
      const read = await authedGet(workspacePath(patient, caseId), h.sessions.doctorA);
      expect(read.status).toBe(200);
      expect((await read.json()).workspace).toMatchObject({ orthoCaseId: caseId, revision: 1, questionnaire: { chiefComplaint } });
    }
  } finally { await page.context().close(); }
}, 90_000);

it("queues Arabic typing during a slow PUT without losing focus, cursor, text or case revision", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const endpoint = baseUrl + workspacePath(patient, b);
  const revisions: number[] = [];
  try {
    await page.route(endpoint, async route => {
      if (route.request().method() !== "PUT") return route.continue();
      const { expectedRevision } = route.request().postDataJSON();
      revisions.push(expectedRevision);
      if (revisions.length === 1) await gate;
      await route.continue();
    });
    await page.goto(patientUrl(patient, "questionnaire"));
    const field = complaint(page);
    await field.waitFor();
    const initial = "ملاحظة اختبار";
    await field.fill(initial);
    await expect.poll(() => revisions).toEqual([0]);
    expect(await field.isEnabled()).toBe(true);
    expect(await switcher(page).isDisabled()).toBe(true);
    const documentToken = randomUUID();
    await page.evaluate(token => { document.documentElement.dataset.autosaveTest = token; }, documentToken);
    await field.focus();
    await field.evaluate(el => (el as HTMLInputElement).setSelectionRange(0, 0));
    await page.keyboard.insertText("جديدة ");
    const latest = "جديدة " + initial;
    expect(await field.inputValue()).toBe(latest);
    expect(await field.evaluate(el => el === document.activeElement)).toBe(true);
    const caret = await field.evaluate(el => (el as HTMLInputElement).selectionStart);
    // A pending PUT must serialize later edits, not send using stale revision.
    await page.waitForTimeout(850);
    expect(revisions).toEqual([0]);
    const first = page.waitForResponse(r => r.request().method() === "PUT" && r.url() === endpoint);
    release();
    expect((await first).status()).toBe(200);
    await expect.poll(() => revisions).toEqual([0, 1]);
    expect(await field.inputValue()).toBe(latest);
    expect(await field.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await field.evaluate(el => (el as HTMLInputElement).selectionStart)).toBe(caret);
    await page.getByText("تم الحفظ", { exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dataset.autosaveTest)).toBe(documentToken);
    expect(await field.inputValue()).toBe(latest);
    expect(await field.evaluate(el => (el as HTMLInputElement).selectionStart)).toBe(caret);
    expect(await switcher(page).isEnabled()).toBe(true);

    const persisted = await authedGet(workspacePath(patient, b), h.sessions.doctorA);
    expect(persisted.status).toBe(200);
    expect((await persisted.json()).workspace).toMatchObject({
      orthoCaseId: b, revision: 2, questionnaire: { chiefComplaint: latest },
    });
    const other = await authedGet(workspacePath(patient, a), h.sessions.doctorA);
    expect((await other.json()).workspace).toMatchObject({ orthoCaseId: a, revision: 0 });
    await page.reload();
    await expect.poll(() => complaint(page).inputValue()).toBe(latest);
  } finally { release(); await page.context().close(); }
}, 90_000);

it("keeps newer edits after a network failure and retries on Save Now without a duplicate revision", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const endpoint = baseUrl + workspacePath(patient, b);
  const revisions: number[] = [];
  try {
    await page.route(endpoint, async route => {
      if (route.request().method() !== "PUT") return route.continue();
      revisions.push(route.request().postDataJSON().expectedRevision);
      if (revisions.length === 1) { await gate; return route.abort("failed"); }
      await route.continue();
    });
    await page.goto(patientUrl(patient, "questionnaire"));
    const field = complaint(page);
    await field.waitFor();
    await field.fill("ملاحظة");
    await expect.poll(() => revisions).toEqual([0]);
    await page.keyboard.insertText(" قبل انقطاع الاتصال");
    release();
    await page.getByRole("alert").filter({ hasText: "تعديلاتك غير المحفوظة باقية" }).waitFor();
    expect(await field.inputValue()).toBe("ملاحظة قبل انقطاع الاتصال");
    await page.keyboard.insertText(" وبعده");
    expect(await field.inputValue()).toBe("ملاحظة قبل انقطاع الاتصال وبعده");
    await page.waitForTimeout(850);
    expect(revisions).toEqual([0]); // no ambiguous automatic retry
    expect(await switcher(page).isDisabled()).toBe(true);
    const result = await savedEdit(page, patient, b, () => page.getByRole("button", { name: "حفظ الآن", exact: true }).click());
    expect(result).toMatchObject({ revision: 1, questionnaire: { chiefComplaint: "ملاحظة قبل انقطاع الاتصال وبعده" } });
    await page.getByText("تم الحفظ", { exact: true }).waitFor();
    expect(revisions).toEqual([0, 0]); // only the second request could reach PostgreSQL
    expect(await switcher(page).isEnabled()).toBe(true);
    await page.reload();
    await expect.poll(() => complaint(page).inputValue()).toBe("ملاحظة قبل انقطاع الاتصال وبعده");
  } finally { release(); await page.context().close(); }
}, 90_000);

it("preserves the visible unsaved draft on a concurrent revision conflict and never rebases a 409", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const endpoint = baseUrl + workspacePath(patient, b);
  const revisions: number[] = [];
  try {
    await page.route(endpoint, async route => {
      if (route.request().method() !== "PUT") return route.continue();
      revisions.push(route.request().postDataJSON().expectedRevision);
      await gate; await route.continue();
    });
    await page.goto(patientUrl(patient, "questionnaire"));
    const field = complaint(page);
    await field.waitFor();
    await field.fill("المسودة المحلية");
    await expect.poll(() => revisions).toEqual([0]);
    await page.keyboard.insertText(" الجديدة");
    const other = await authedMutation(workspacePath(patient, b), h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCaseId: b, orthoCoreCase: { chiefComplaintPatientWords: "تعديل متزامن" } },
    }));
    expect(other.status).toBe(200);
    const response = page.waitForResponse(r => r.request().method() === "PUT" && r.url() === endpoint);
    release();
    expect((await response).status()).toBe(409);
    await page.getByRole("alert").filter({ hasText: "تعديلاتك غير المحفوظة باقية" }).waitFor();
    expect(await field.inputValue()).toBe("المسودة المحلية الجديدة");
    expect(await switcher(page).isDisabled()).toBe(true);
    await page.waitForTimeout(850);
    expect(revisions).toEqual([0]);
    const persisted = await authedGet(workspacePath(patient, b), h.sessions.doctorA);
    expect((await persisted.json()).workspace).toMatchObject({
      revision: 1, orthoCoreCase: { chiefComplaintPatientWords: "تعديل متزامن" },
    });
  } finally { release(); await page.context().close(); }
}, 90_000);

it("preserves a case's saved media while optional documents are delayed and its questionnaire is edited", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const photo = await uploadPhoto(page, patient, b, "Existing delayed image", "#6890aa");
    const media = { id: `doc-${photo.id}`, originalUrl: `/api/documents/${photo.id}`, orthoCaseId: b,
      title: photo.title, mediaKind: "photo", editorState: { annotations: [{ id: "old-point", type: "point", x1: 0.3, y1: 0.4 }] } };
    const seeded = await authedMutation(workspacePath(patient, b), h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCaseId: b, orthoCoreCase: { media: [media] } },
    }));
    expect(seeded.status).toBe(200);
    const docPath = `/api/patients/${patient}/documents`;
    await page.route(url => url.pathname === docPath, async route => {
      await gate; await route.continue().catch(() => {});
    });
    await Promise.all([
      page.waitForRequest(request => request.method() === "GET" && new URL(request.url()).pathname === docPath),
      page.goto(patientUrl(patient, "questionnaire"), { waitUntil: "domcontentloaded" }),
    ]);
    const saved = await savedEdit(page, patient, b, () => complaint(page).fill("Edited before documents arrived"));
    expect(saved.orthoCoreCase.media).toEqual(expect.arrayContaining([expect.objectContaining({ id: media.id, editorState: media.editorState })]));
    const listed = page.waitForResponse(r => new URL(r.url()).pathname === docPath);
    release();
    expect((await listed).status()).toBe(200);
    await page.reload();
    await expect.poll(() => complaint(page).inputValue()).toBe("Edited before documents arrived");
    const persisted = await authedGet(workspacePath(patient, b), h.sessions.doctorA);
    expect((await persisted.json()).workspace.orthoCoreCase.media[0].editorState).toEqual(media.editorState);
  } finally { release(); await page.context().close(); }
}, 90_000);

async function uploadPhoto(page: Page, patient: number, caseId: number, title: string, color: string) {
  const encoded = await page.evaluate(color => {
    const canvas = document.createElement("canvas");
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color; ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, color);
  const bytes = Buffer.from(encoded, "base64");
  const upload = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
    headers: { Origin: baseUrl },
    multipart: { file: { name: title + ".png", mimeType: "image/png", buffer: bytes },
      kind: "photo", title, takenOn: "2024-01-02", orthoCaseId: String(caseId), photoStage: "initial", photoView: "intraoral_frontal" },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const { id } = await upload.json();
  expect(Number.isSafeInteger(id)).toBe(true);
  return { id: id as number, bytes, title };
}

function originalEditor(page: Page, title: string) {
  return page.getByRole("heading", { name: title, exact: true }).locator("../..").getByRole("button", { name: "تحرير وتعليق", exact: true });
}

it("edits photos in both cases and reopens each original with its own crop and annotation", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    const older = await uploadPhoto(page, patient, a, "Historical photo A", "#a42f39");
    const current = await uploadPhoto(page, patient, b, "Current photo B", "#32549d");
    const cases = [
      { caseId: a, photo: older, otherTitle: current.title, ratio: "1:1", size: [64, 64], annotation: { type: "point" } },
      { caseId: b, photo: current, otherTitle: older.title, ratio: "4:3", size: [85, 64], annotation: { type: "text", text: "Only B" } },
    ] as const;
    const canvas = page.getByTestId("photo-editor-canvas");
    const dimensions = () => canvas.evaluate(el => [(el as HTMLCanvasElement).width, (el as HTMLCanvasElement).height]);
    const pixels = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL());
    const editedPixels = new Map<number, string>();
    await page.goto(patientUrl(patient, "media"), { waitUntil: "domcontentloaded" });

    for (const { caseId, photo, otherTitle, ratio, size, annotation } of cases) {
      await switcher(page).selectOption(String(caseId));
      await originalEditor(page, photo.title).click();
      expect(await originalEditor(page, otherTitle).count()).toBe(0);
      await expect.poll(dimensions).toEqual([96, 64]);
      await page.getByRole("button", { name: "القص والتدوير", exact: true }).click();
      await page.getByRole("button", { name: ratio, exact: true }).click();
      await page.getByRole("button", { name: "الرسم والتعليق", exact: true }).click();
      await expect.poll(dimensions).toEqual(size);
      const cropped = await pixels();
      if (annotation.type === "point") {
        await page.getByRole("button", { name: "نقطة", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "نص", exact: true }).click();
        await page.getByPlaceholder("اكتب نص التعليق ثم انقر على الصورة...").fill(annotation.text);
      }
      await canvas.click();
      await page.getByRole("button", { name: /مسح جميع التعليقات \(1\)/ }).waitFor();
      await expect.poll(pixels).not.toBe(cropped);
      editedPixels.set(caseId, await pixels());
      const saved = await savedEdit(page, patient, caseId, () => page.getByRole("button", { name: "حفظ كنسخة مشتقة", exact: true }).click());
      const derivative = saved.orthoCoreCase.media.find((entry: { parentMediaId?: string }) => entry.parentMediaId === `doc-${photo.id}`);
      expect(derivative).toBeDefined();
      const derivedId = Number(new URL(derivative.originalUrl, baseUrl).pathname.split("/").pop());
      expect((await db.query("SELECT patient_id, ortho_case_id, parent_document_id FROM patient_documents WHERE id=$1", [derivedId])).rows)
        .toEqual([{ patient_id: patient, ortho_case_id: caseId, parent_document_id: photo.id }]);
      expect(await (await page.request.get(`${baseUrl}/api/documents/${photo.id}`)).body()).toEqual(photo.bytes);
      const derivedDimensions = await page.evaluate(async url => {
        const image = new Image(); image.src = url; await image.decode(); return [image.naturalWidth, image.naturalHeight];
      }, derivative.originalUrl as string);
      expect(derivedDimensions).toEqual(size);
    }

    for (const { caseId, photo, otherTitle, size, ratio, annotation } of cases) {
      await page.reload();
      await switcher(page).selectOption(String(caseId));
      await originalEditor(page, photo.title).click();
      expect(await originalEditor(page, otherTitle).count()).toBe(0);
      await page.getByRole("button", { name: "الرسم والتعليق", exact: true }).click();
      await expect.poll(dimensions).toEqual(size);
      await page.getByRole("button", { name: /مسح جميع التعليقات \(1\)/ }).waitFor();
      await expect.poll(pixels).toBe(editedPixels.get(caseId));
      const response = await authedGet(workspacePath(patient, caseId), h.sessions.doctorA);
      expect(response.status).toBe(200);
      const { workspace } = await response.json();
      expect(workspace.revision).toBe(1);
      const media = workspace.orthoCoreCase.media as Array<{ id: string; orthoCaseId: number; parentMediaId?: string }>;
      expect(media).toHaveLength(2);
      expect(media.every(item => item.orthoCaseId === caseId)).toBe(true);
      expect(media.find(item => item.id === `doc-${photo.id}`)).toMatchObject({
        editorState: { advanced: { aspectPreset: ratio }, annotations: [expect.objectContaining(annotation)] },
      });
      expect(media.find(item => item.parentMediaId === `doc-${photo.id}`)).toBeDefined();
    }
  } finally { await page.context().close(); }
}, 90_000);

it("downloads and inspects zero-photo and one-old-photo presentations for the chosen case", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    const selected = await uploadPhoto(page, patient, a, "Old photo to include", "#922921");
    const second = await uploadPhoto(page, patient, a, "Old photo to exclude", "#777922");
    const foreign = await uploadPhoto(page, patient, b, "Other case photo", "#14346b");
    await page.goto(patientUrl(patient, "reports"), { waitUntil: "domcontentloaded" });
    await switcher(page).selectOption(String(a));
    const picture = page.getByRole("button").filter({ has: page.getByRole("img", { name: selected.title, exact: true }) });
    await picture.waitFor();
    expect(await page.getByRole("img", { name: foreign.title, exact: true }).count()).toBe(0);
    const selectAll = page.getByRole("button", { name: "تحديد الكل", exact: true });
    expect(await picture.getAttribute("aria-pressed")).toBe("true");
    await page.getByRole("button", { name: "تحديد/إلغاء الكل", exact: true }).click();
    await selectAll.waitFor();
    const exportFile = async (ids: string[], detailed = false) => {
      const [download, response] = await Promise.all([
        page.waitForEvent("download"),
        page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === `/api/ortho/presentation/${patient}`),
        page.getByRole("button", { name: /تصدير عرض حالة \(\.pptx\)/ }).click(),
      ]);
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({ orthoCaseId: a, selectedMediaIds: ids });
      expect(download.suggestedFilename()).toMatch(/\.pptx$/);
      const file = (await download.path())!;
      const members = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n");
      const slides = members.filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name));
      expect(slides.length).toBeGreaterThan(0);
      const slidesXml = execFileSync("unzip", ["-p", file, "ppt/slides/slide*.xml"], { encoding: "utf8" });
      const media = members.filter(name => name.startsWith("ppt/media/"));
      const slideRels = execFileSync("unzip", ["-p", file, "ppt/slides/_rels/slide*.xml.rels"], { encoding: "utf8" });
      const targets = [...slideRels.matchAll(/Target="(\.\.\/media\/[^"]+)"/g)].map(match => match[1].replace("../", "ppt/"));
      expect([...new Set(targets)].sort()).toEqual(media.slice().sort());
      expect(slidesXml.includes("<p:pic>")).toBe(ids.length > 0);
      expect(media).toHaveLength(ids.length);
      if (ids.length === 1) expect(execFileSync("unzip", ["-p", file, media[0]])).toEqual(selected.bytes);
      expect(slidesXml.includes("مجمع الصور الأولية المختارة (T0)")).toBe(ids.length === 2);
      if (ids.length === 2) {
        expect(slidesXml.match(/<p:pic>/g)).toHaveLength(detailed ? 4 : 2);
        const embedded = media.map(name => execFileSync("unzip", ["-p", file, name]));
        expect(embedded).toContainEqual(selected.bytes);
        expect(embedded).toContainEqual(second.bytes);
      }
    };
    await exportFile([]);
    await picture.click();
    await exportFile([`doc-${selected.id}`]);
    await page.getByRole("button").filter({ has: page.getByRole("img", { name: second.title, exact: true }) }).click();
    // Document order is set by the patient file.
    const ordered = await page.getByRole("button", { pressed: true }).locator("img").evaluateAll(images =>
      images.map(image => image.getAttribute("alt")));
    const selectedIds = ordered.filter(name => name === selected.title || name === second.title)
      .map(name => `doc-${name === selected.title ? selected.id : second.id}`);
    await exportFile(selectedIds);
    await page.getByRole("checkbox", { name: "عرض PowerPoint تفصيلي مع الملاحق" }).check();
    await exportFile(selectedIds, true);
  } finally { await page.context().close(); }
}, 90_000);

it("records today's adjustment and books the current doctor's return without moving past invoice or commission attribution", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  const performer = (await db.query<{ id: number }>(`INSERT INTO parties(name,kind,commission_percent)
    VALUES ('Synthetic historical performer','doctor',30) RETURNING id`)).rows[0].id;
  expect(performer).not.toBe(doctorId);
  const invoice = (await db.query<{ id: number }>(`INSERT INTO invoices(invoice_number,patient_id,total_minor,created_at)
    VALUES ($1,$2,10000,'2024-03-10T07:00:00Z') RETURNING id`, [`SYN-HIST-${randomUUID()}`, patient])).rows[0].id;
  await db.query(`INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id)
    VALUES ($1,'Historical orthodontic procedure',1,10000,10000,$2)`, [invoice, performer]);
  const shift = (await db.query<{ id: number }>(`INSERT INTO cashier_shifts
    (opened_by,status,opened_at,closed_by,closed_at,counted_yer,counted_sar,counted_usd)
    VALUES ('synthetic','closed','2024-03-10T06:00:00Z','synthetic','2024-03-10T18:00:00Z',10000,0,0) RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,kind,amount_minor,currency,
    exchange_rate,base_amount_minor,base_currency,method,created_by,created_at)
    VALUES ($1,$2,$3,$4,'payment',10000,'YER',1,10000,'YER','cash','synthetic','2024-03-10T12:00:00Z')`,
  [`SYN-PAID-${randomUUID()}`, patient, invoice, shift]);
  const historical = async () => {
    const response = await authedGet(`/api/finance/commissions?detail=1&doctorId=${performer}&from=2024-03-10&to=2024-03-10`, h.sessions.admin);
    expect(response.status).toBe(200);
    const { lines } = await response.json();
    return { lines: lines.filter((line: { invoiceId: number }) => line.invoiceId === invoice),
      item: (await db.query("SELECT to_jsonb(i) AS row FROM invoice_items i WHERE invoice_id=$1", [invoice])).rows[0].row };
  };
  try {
    const before = await historical();
    expect(before.item.doctor_id).toBe(performer);
    expect(before.lines).toEqual([expect.objectContaining({ doctorId: performer, amountMinor: 10000, percent: 30 })]);
    await page.goto(patientUrl(patient, "sessions"));
    await page.getByRole("button", { name: "⚡ سجّل شدّة وجلسة جديدة الآن", exact: true }).click();
    await page.getByRole("textbox", { name: "ما نُفّذ في الشدّة", exact: true }).fill("Synthetic daily adjustment");
    const [adjustment] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === `${baseUrl}/api/ortho/${b}`),
      page.getByRole("button", { name: "احفظ الشدّة والصور", exact: true }).click(),
    ]);
    expect(adjustment.status(), await adjustment.text()).toBe(201);
    const { id } = await adjustment.json();
    expect((await db.query("SELECT case_id, recorded_by, done FROM ortho_adjustments WHERE id=$1", [id])).rows)
      .toEqual([{ case_id: b, recorded_by: TEST_USERS.doctorA.username, done: "Synthetic daily adjustment" }]);
    // Another clinician takes responsibility after the adjustment, before the booking preview opens.
    const current = (await db.query<{ party_id: number }>("SELECT party_id FROM users WHERE username=$1", [TEST_USERS.doctorB.username])).rows[0].party_id;
    expect(new Set([doctorId, current, performer]).size).toBe(3);
    expect((await db.query("UPDATE ortho_cases SET responsible_doctor_id=$1 WHERE id=$2 AND responsible_doctor_id=$3", [current, b, doctorId])).rowCount).toBe(1);
    await page.getByRole("button", { name: /حجز الموعد المقترح الآن/ }).click();
    const [booking] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + "/api/appointments"),
      page.getByRole("button", { name: "أكّد الحجز", exact: true }).click(),
    ]);
    expect(booking.status(), await booking.text()).toBe(201);
    expect(booking.request().postDataJSON().orthoReturn).toMatchObject({ caseId: b, adjustmentId: id, fingerprint: expect.any(String) });
    await page.getByText("تم حجز الجلسة القادمة بنجاح", { exact: true }).waitFor();
    expect((await db.query("SELECT doctor_id, appointment_type FROM appointments WHERE patient_id=$1", [patient])).rows)
      .toEqual([{ doctor_id: current, appointment_type: "follow_up" }]);
    expect(await historical()).toEqual(before);
  } finally { await page.context().close(); }
}, 90_000);

it("saves and reloads tracing from unified analysis with the matching lateral radiograph", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    await page.goto(patientUrl(patient, "media"));
    const b64 = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 240;
      canvas.height = 120;
      const ctx = canvas.getContext("2d")!;
      const gradient = ctx.createLinearGradient(0, 0, 240, 120);
      gradient.addColorStop(0, "#202d40");
      gradient.addColorStop(1, "#6c8295");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 240, 120);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const upload = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: { file: { name: "synthetic-lateral.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") },
        kind: "xray", title: "Synthetic lateral radiograph", orthoCaseId: String(b), photoStage: "initial", photoView: "lateral_ceph" },
    });
    expect(upload.status(), await upload.text()).toBe(201);
    const doc = (await upload.json()).id;
    await page.goto(patientUrl(patient, "analysis"));
    const area = page.getByTestId("mini-ceph-raster");
    await area.waitFor();
    const byName = (name: string) => page.getByRole("button", { name, exact: true });
    await expect.poll(() => byName("معايرة نقطتين").isEnabled()).toBe(true);
    const place = (x: number, y: number) => area.evaluate((element, { x, y }) => {
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0,
        clientX: bounds.left + bounds.width * x, clientY: bounds.top + bounds.height * y }));
    }, { x, y });
    const loupe = page.getByTestId("mini-ceph-loupe");
    const move = (pointerType: string, x: number) => area.evaluate((element, { pointerType, x }) => {
      const r = element.getBoundingClientRect();
      element.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType,
        clientX: r.left + x * r.width, clientY: r.top + 0.6 * r.height }));
      return r.width / r.height;
    }, { pointerType, x });
    expect(await move("mouse", 0.25)).toBeCloseTo(2, 1);
    await loupe.waitFor();
    expect(Number(await loupe.getAttribute("data-loupe-nx"))).toBeCloseTo(0.25, 2);
    await byName("العدسة").click();
    await move("mouse", 0.4);
    expect(await loupe.count()).toBe(0);
    await byName("العدسة").click();
    expect(await loupe.count()).toBe(0); // Re-enabling must not resurrect the previous mouse position.
    await move("touch", 0.72);
    await loupe.waitFor();
    expect(Number(await loupe.getAttribute("data-loupe-nx"))).toBeCloseTo(0.72, 2);
    expect(Number(await loupe.getAttribute("data-loupe-ny"))).toBeCloseTo(0.6, 2);
    await page.getByTestId("mini-ceph-suggest-btn").click();
    await page.getByTestId("mini-ceph-unreviewed-guard").waitFor();
    expect(await byName("حفظ مسودة السيفالو").isEnabled()).toBe(false);
    await page.getByTestId("mini-ceph-discard-suggested-btn").click();
    await byName("معايرة نقطتين").click();
    await place(0.1, 0.7);
    await place(0.2, 0.7);
    for (const [point, x, y] of [["S", 0.3, 0.3], ["N", 0.5, 0.3], ["A", 0.4, 0.5], ["B", 0.4, 0.7], ["Gn", 0.55, 0.8]] as const) {
      await page.getByRole("button").filter({ hasText: new RegExp(`^${point}( ✓)?$`) }).click();
      await place(x, y);
    }
    const wits = page.locator("dt").filter({ hasText: "ويتس على خط الإطباق المرسوم" }).locator("..");
    await wits.getByText(/غير متاح.*OcclP.*OcclA/).waitFor();
    const response = page.waitForResponse(result => result.request().method() === "POST" && result.url() === baseUrl + workspacePath(patient, b));
    await byName("حفظ مسودة السيفالو").click();
    const saved = await response;
    expect(saved.status(), await saved.text()).toBe(201);
    await page.getByText("حُفظت مسودة الرسم والقياسات في هذه الحالة.").waitFor();
    const receipt = await saved.json();
    const state = await authedGet(workspacePath(patient, b), h.sessions.doctorA);
    const row = (await state.json()).workspace.orthoCoreCase.analyses[0];
    expect(row).toMatchObject({ id: receipt.draftId, linkedMediaId: `doc-${doc}`, stage: "T0", approvalStatus: "draft",
      rasterWidth: 240, rasterHeight: 120, calibrationValid: true });
    expect(row.metrics.find((metric: { key: string }) => metric.key === "SNA").value).toBeCloseTo(45, 0);
    // 60px horizontally and vertically from S to Gn, and horizontal SN.
    expect(row.metrics.find((metric: { key: string }) => metric.key === "YAXIS").value).toBeCloseTo(45, 0);
    await page.reload();
    await byName("فتح مسودة 1").waitFor();
    expect(await page.getByText("45 deg", { exact: true }).count()).toBeGreaterThan(0);
    const lines = area.locator("svg line");
    const count = await lines.count();
    await byName("الخطوط").click();
    expect(await lines.count()).toBeLessThan(count);
    await byName("الخطوط").click();
    expect(await lines.count()).toBe(count);
    await page.getByTestId("mini-ceph-print-btn").click();
    const dialog = page.getByRole("dialog", { name: "معاينة طباعة التحليل السيفالومتري" });
    await dialog.waitFor();
    expect(await dialog.innerText()).toContain("45°");
    expect(await dialog.innerText()).toContain("محور Y");
    expect((await page.pdf()).subarray(0, 5).toString()).toBe("%PDF-");
    await dialog.getByRole("button", { name: "إغلاق" }).click();
    const later = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: { file: { name: "follow-up.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") },
        kind: "xray", title: "Synthetic follow-up", orthoCaseId: String(b), photoStage: "progress", photoView: "lateral_ceph" },
    });
    expect(later.status(), await later.text()).toBe(201);
    await page.reload();
    const image = page.getByLabel("صورة السيفالو", { exact: true });
    await image.selectOption(String((await later.json()).id));
    expect(await byName("فتح مسودة 1").count()).toBe(0);
    await image.selectOption(String(doc));
    await byName("فتح مسودة 1").waitFor();
    const sections = page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" });
    await sections.getByRole("button", { name: "التقارير والطباعة", exact: true }).click();
    const downloadXml = async () => {
      const [file] = await Promise.all([page.waitForEvent("download"), byName("تصدير عرض حالة (.pptx)").click()]);
      return execFileSync("unzip", ["-p", (await file.path())!, "ppt/slides/slide*.xml"], { encoding: "utf8" });
    };
    const standard = await downloadXml();
    expect(standard).not.toContain("Landmark-Gn");
    expect(standard).not.toContain("محور Y");
    await page.getByRole("checkbox", { name: "نسخة مراجعة تشمل المسودات المحفوظة" }).check();
    const review = await downloadXml();
    expect(review).toContain("Landmark-Gn");
    expect(review).toContain("محور Y");
    expect(review).toContain("الفك العلوي لقاعدة الجمجمة");
    expect(review).toContain("مسودة للمراجعة");
    expect(review.match(/name="Point-Gn"/g)).toHaveLength(1);
    const detail = page.getByRole("checkbox", {name:"عرض PowerPoint تفصيلي مع الملاحق"});
    expect(await detail.isChecked()).toBe(false);
    await detail.check();
    const detailed = await downloadXml();
    expect(detailed).toContain("ملحق الطرق والمراجع");
    expect(detailed).toContain("Landmark-Gn");
    expect(review).not.toContain("ملحق الطرق والمراجع");
    expect(detailed.length).toBeGreaterThan(review.length);
    await detail.uncheck();
    const [teaching] = await Promise.all([page.waitForEvent("download"), byName("عرض تعليمي بلا هوية (.pptx)").click()]);
    expect(teaching.suggestedFilename()).toBe("Ortho-Teaching.pptx");
    const teachPath = (await teaching.path())!;
    expect(execFileSync("unzip", ["-Z1", teachPath], { encoding: "utf8" })).not.toContain("ppt/media/");
    const teachXml = execFileSync("unzip", ["-p", teachPath, "*.xml", "*.rels"], { encoding: "utf8" });
    expect(teachXml).toContain("<a:t>SNA</a:t>");
    expect(teachXml).toContain("مسودة للمراجعة");
    expect(teachXml).not.toMatch(/Synthetic lateral|Synthetic follow|doc-\d|Landmark-|<p:pic>/);

    await byName("معاينة الشرائح / PDF").click();
    const preview = page.getByRole("dialog", { name: "معاينة الطباعة", exact: true });
    const annotated = preview.locator(`[data-presentation-slide="photo-${doc}"]`);
    const marks = annotated.getByTestId("presentation-trace");
    await marks.waitFor();
    expect(await marks.locator("circle").count()).toBe(5);
    expect(await preview.getByTestId("presentation-trace").count()).toBe(1);
    expect(await annotated.innerText()).toContain("T0");
    await preview.getByText("محور Y — SGn مع SN", { exact: true }).waitFor();
    const printed = execFileSync("pdftotext", ["-", "-"], { input: await page.pdf({ format: "A4" }), encoding: "utf8" });
    expect(printed).toContain("SGn");
    await preview.getByRole("button", { name: "إغلاق", exact: true }).click();
    await page.getByRole("button").filter({has: page.getByRole("img", {name:"Synthetic lateral radiograph",exact:true})}).click();
    const deselected = await downloadXml();
    expect(deselected).not.toContain("Landmark-Gn");
    expect(deselected).not.toContain("محور Y");
    await byName("معاينة الطباعة / PDF").click();
    await preview.waitFor();
    expect(await preview.getByTestId("print-analyses-group-ceph").count()).toBe(0);
    expect(await preview.getByTestId("presentation-trace").count()).toBe(0);
    await preview.getByRole("button", { name: "إغلاق", exact: true }).click();
    await switcher(page).selectOption(String(a));
    await sections.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click();
    await page.getByText("لا توجد أشعة سيفالومترية جانبية صالحة لهذه الحالة.", { exact: false }).waitFor();
    expect(await byName("فتح مسودة 1").count()).toBe(0);
    expect((await authedGet(workspacePath(patient, b), h.sessions.reception)).status).toBe(403);
  } finally { await page.context().close(); }
}, 90_000);

it("nudges, removes, and restores a selected ceph landmark without touching other measurements or cases", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    const photo = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 240; canvas.height = 120;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#7c8794"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const upload = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: {
        file: { name: "edit-ceph.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64") },
        kind: "xray", title: "Synthetic positional correction", orthoCaseId: String(b),
        photoStage: "initial", photoView: "lateral_ceph",
      },
    });
    expect(upload.status(), await upload.text()).toBe(201);
    const { id: documentId } = await upload.json();
    const route = workspacePath(patient, b);
    const draft = await authedMutation(route, h.sessions.doctorA, "POST", JSON.stringify({
      operation: "append-ceph-draft", expectedRevision: 0,
      trace: {
        documentId, stage: "T0", system: "steiner", calibration: null,
        landmarks: { S: { x: 0.3, y: 0.3 }, N: { x: 0.5, y: 0.3 }, A: { x: 0.4, y: 0.5 }, B: { x: 0.4, y: 0.7 } },
      },
    }));
    expect(draft.status, await draft.text()).toBe(201);
    await page.goto(patientUrl(patient, "analysis"));
    const raster = page.getByTestId("mini-ceph-raster");
    const s = raster.locator('[data-landmark="S"]'), n = raster.locator('[data-landmark="N"]');
    const x = () => s.getAttribute("cx").then(Number);
    await expect.poll(() => raster.getAttribute("tabindex")).toBe("0");
    await expect.poll(x).toBeCloseTo(72, 6);
    await raster.press("ArrowRight");
    await expect.poll(x).toBeCloseTo(73, 6);
    await raster.press("Shift+ArrowRight");
    await expect.poll(x).toBeCloseTo(78, 6);
    await page.getByRole("button", { name: "تراجع عن تعديل المعلم" }).click();
    await expect.poll(x).toBeCloseTo(73, 6);
    await page.getByRole("button", { name: "إزالة المعلم المحدد" }).click();
    await expect.poll(() => s.count()).toBe(0);
    await page.getByRole("button", { name: "تراجع عن تعديل المعلم" }).click();
    await expect.poll(x).toBeCloseTo(73, 6);
    expect(Number(await n.getAttribute("cx"))).toBeCloseTo(120, 6);
    const [save] = await Promise.all([
      page.waitForResponse(r => r.url() === baseUrl + route && r.request().method() === "POST"),
      page.getByRole("button", { name: "حفظ مسودة السيفالو" }).click(),
    ]);
    expect(save.status(), await save.text()).toBe(201);
    await page.reload();
    await expect.poll(x).toBeCloseTo(73, 6);
    await switcher(page).selectOption(String(a));
    await expect.poll(() => raster.count()).toBe(0);
    await switcher(page).selectOption(String(b));
    await expect.poll(x).toBeCloseTo(73, 6);
  } finally { await page.context().close(); }
}, 90_000);

async function checkCastPrint(page: Page, metrics: Record<string, string>) {
  await page.getByRole("button", { name: "التقارير والطباعة", exact: true }).first().click();
  await page.getByRole("button", { name: "معاينة الطباعة / PDF" }).click();
  for (const [metric, value] of Object.entries(metrics)) {
    const row = page.locator(`[data-print-metric="${metric}"]`).first();
    await row.waitFor({ state: "attached", timeout: 6000 });
    expect(await row.locator("td").nth(1).textContent(), metric).toContain(value);
  }
  expect((await page.pdf()).subarray(0, 5).toString()).toBe("%PDF-");
  await page.getByRole("dialog", { name: "معاينة الطباعة", exact: true }).getByRole("button", { name: "إغلاق", exact: true }).click();
  await page.getByRole("checkbox", {name:"نسخة مراجعة تشمل المسودات المحفوظة"}).check();
  await page.getByRole("button", { name: "إلغاء الكل", exact: true }).click();
  await page.getByRole("checkbox", {name:"قياسات النماذج", exact:true}).check();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", {name:"تصدير عرض حالة (.pptx)"}).click()]);
  const xml = execFileSync("unzip", ["-p", (await file.path())!, "ppt/slides/slide*.xml"], {encoding:"utf8"});
  expect(xml).toContain("مسودة للمراجعة");
  expect(xml).toContain("<a:tbl>");
  if ("CAREY_NET_LOWER" in metrics) {
    expect(xml).toContain("عروض الأسنان");
    expect(xml).toContain("16 · 8");
    expect(xml).toContain("46 · 7");
  }
  if ("HIXON_PRED_LL" in metrics) {
    expect(xml).toContain("مويرز");
    expect(xml).toContain("أشعة هوكابا");
    expect(xml).toContain("محيط القوس العلوي");
    expect(xml).toContain("<a:t>72.5</a:t>");
    expect(xml).toContain("42 · 5.5");
    const rows = xml.match(/<a:tr [\s\S]*?<\/a:tr>/g) ?? [];
    const cells = rows.map(row => [...row.matchAll(/<a:t>(.*?)<\/a:t>/g)].map(x=>x[1]));
    expect(cells).toContainEqual(["سفلي أيمن","20","8","10","8","14"]);
    expect(cells).toContainEqual(["سفلي أيسر","21","9","10","8","15"]);
  }
  if ("SCAN_CALIPER_1" in metrics) {
    expect(xml).toContain("OBJ · T0 · v2");
    expect(xml).toContain("إدخال يدوي");
    expect(xml).not.toContain("من النموذج المعاير");
    expect(xml).not.toContain("doc-");
  }
  for (const number of Object.values(metrics)) expect(xml).toContain(`<a:t>${number}</a:t>`);
}

it("resumes a permanent cast draft without overwriting its historical measurements", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    const path = workspacePath(patient, b);
    const seed = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "normal", value: "أسنان دائمة مكتملة (Permanent Dentition)" },
      } } } },
    }));
    expect(seed.status, await seed.clone().text()).toBe(200);
    await page.goto(patientUrl(patient, "analysis"));
    const openCastTab = async () => {
      await page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" }).getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    };
    await openCastTab();
    const pane = page.getByTestId("mini-cast-workstation");
    await pane.waitFor();
    expect(await pane.innerText()).toContain("الأسنان الدائمة");
    await pane.getByLabel(/البروز الأفقي/).fill("٠");
    await pane.getByLabel(/التراكب العمودي/).fill("-١٫٥");
    for (const q of [1, 2, 3, 4]) {
      for (const tooth of [1, 2, 3, 4, 5, 6]) {
        if (q === 4 && tooth === 6) continue;
        await pane.getByLabel(`عرض السن ${q * 10 + tooth} (مم)`, { exact: true }).fill(q < 3 ? "8" : "7");
      }
    }
    const receipt = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + path);
    await pane.getByRole("button", { name: "حفظ مسودة القالب", exact: true }).click();
    const response = await receipt;
    expect(response.status(), await response.text()).toBe(201);
    const readDrafts = async () => (await (await authedGet(path, h.sessions.doctorA)).json()).workspace.orthoCoreCase.miniCastDrafts;
    const [original] = await readDrafts();
    expect(Object.keys(original.input.toothWidths)).toHaveLength(23);
    await page.reload();
    await openCastTab();
    const history = pane.getByRole("list", { name: "مسودات القوالب المحفوظة" });
    const resume = history.getByRole("button", { name: "متابعة من هذه المسودة" });
    await resume.waitFor();
    await pane.getByLabel(/البروز الأفقي/).fill("4");
    page.once("dialog", dialog => dialog.dismiss());
    await resume.click();
    expect(await pane.getByLabel(/البروز الأفقي/).inputValue()).toBe("4");
    page.once("dialog", dialog => dialog.accept());
    await resume.click();
    expect(await pane.getByLabel(/البروز الأفقي/).inputValue()).toBe("0");
    expect(await pane.getByLabel(/التراكب العمودي/).inputValue()).toBe("-1.5");
    const button = pane.getByRole("button", { name: "حفظ مسودة القالب", exact: true });
    expect(await button.isEnabled()).toBe(false);
    expect(await pane.getByLabel("عرض السن 11 (مم)", { exact: true }).inputValue()).toBe("8");
    expect(await pane.getByLabel("عرض السن 46 (مم)", { exact: true }).inputValue()).toBe("");
    await pane.getByLabel("عرض السن 46 (مم)", { exact: true }).fill("7");
    await pane.getByLabel(/المسافة العلوية المتاحة/).fill("80");
    await pane.getByLabel(/المسافة السفلية المتاحة/).fill("68");
    await pane.getByLabel(/عمق منحنى سبي/).fill("2");
    await pane.getByLabel(/العرض القاعدي عند الضواحك/).fill("40");
    await pane.getByLabel(/العرض الشفوي اللساني للسن 41/).fill("8");
    const contacts = pane.getByLabel(/انزياح نقطة التماس/);
    for (const [index, mm] of [0, 0, 1, 2, 3].entries()) await contacts.nth(index).fill(String(mm));
    const secondReceipt = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + path);
    await button.click();
    expect((await secondReceipt).status()).toBe(201);
    await history.getByText("نسبة بولتون الكلية (12)", { exact: true }).waitFor();
    for (const metric of ["BOLTON_ANT_RATIO", "BOLTON_ALL_RATIO"]) {
      expect(await history.getByRole("listitem").first().locator(`[data-cast-metric="${metric}"]`).innerText()).toContain("87.5%");
    }
    const [completed, historical] = await readDrafts();
    expect(Object.keys(completed.input.toothWidths)).toHaveLength(24);
    expect(historical).toEqual(original);
    expect(completed.id).not.toBe(original.id);
    await checkCastPrint(page, {
      BOLTON_ALL_RATIO: "87.5", BOLTON_ANT_EXCESS: "4.9", BOLTON_ALL_EXCESS: "4", CAREY_NET_LOWER: "-3",
      PONT_MOLAR_IDEAL: "50", LINDER_PREMOLAR_IDEAL: "37.6", KORKHAUS_IDEAL_LU: "20",
      ASHLEY_HOWE_PCT: "41.7", LITTLE_SUM: "6", PECK_41: "87.5",
    });
    await page.goto(patientUrl(patient, "analysis"));
    await openCastTab();
    await switcher(page).selectOption(String(a));
    await pane.getByTestId("cast-stage-mismatch-notice").waitFor();
    expect(await history.getByRole("listitem").count()).toBe(0);
  } finally { await page.context().close(); }
}, 90_000);

it("requires the mixed-stage inputs explicitly and reopens Tanaka–Johnston from its case", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  try {
    const path = workspacePath(patient, b);
    const seed = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "finding", value: "أسنان مختلطة مبكرة (Early Mixed Dentition)" },
      } } } },
    }));
    expect(seed.status, await seed.clone().text()).toBe(200);
    await page.goto(patientUrl(patient, "analysis"));
    const openCastTab = async () => {
      await page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" }).getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    };
    await openCastTab();
    const pane = page.getByTestId("mini-cast-workstation");
    await pane.waitFor();
    expect(await pane.innerText()).toContain("الأسنان المختلطة");
    for (const key of ["sex", "confidence", "space-mode", "canine-source"]) {
      expect(await pane.getByTestId(`mixed-${key}-select`).inputValue()).toBe("");
    }
    await pane.getByTestId("cast-toggle-example-btn").click();
    await pane.getByTestId("cast-isolated-example-panel").waitFor();
    await pane.getByTestId("cast-toggle-example-btn").click();
    expect(await pane.getByLabel("عرض السن 42 (مم)", { exact: true }).inputValue()).toBe("");
    for (const tooth of [42, 41, 31, 32]) {
      await pane.getByLabel(`عرض السن ${tooth} (مم)`, { exact: true }).fill("5.5");
    }
    const button = pane.getByRole("button", { name: "حفظ مسودة القالب", exact: true });
    expect(await button.isEnabled()).toBe(false);
    await pane.getByTestId("mixed-sex-select").selectOption("female");
    expect(await button.isEnabled()).toBe(false);
    await pane.getByTestId("mixed-confidence-select").selectOption("85");
    await pane.getByTestId("mixed-space-mode-select").selectOption("arch_perimeter");
    await pane.getByTestId("mixed-canine-source-select").selectOption("radiographic");
    await pane.getByLabel("محيط القوس العلوي (مم)", { exact: true }).fill("72.5");
    await pane.getByLabel("محيط القوس السفلي (مم)", { exact: true }).fill("64");
    await pane.getByLabel(/مجموع عرض القواطع اللبنية السفلية/).fill("19");
    for (const [side, premolar, actual, cde] of [["أيمن", "14", "8", "20"], ["أيسر", "15", "9", "21"]]) {
      const fill = (name: string, value: string) => pane.getByLabel(`${name} · سفلي ${side} (مم)`, { exact: true }).fill(value);
      await fill("عرض السن المرجعي على القالب", actual);
      await fill("عرض السن المرجعي على الأشعة", "10");
      await fill("عرض الناب على الأشعة", "8");
      await fill("مجموع عرض الضاحكين على الأشعة", premolar);
      await fill("مجموع عرض الأسنان اللبنية CDE", cde);
    }
    const receipt = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + path);
    await button.click();
    const response = await receipt;
    expect(response.status(), await response.text()).toBe(201);
    const history = pane.getByRole("list", { name: "مسودات القوالب المحفوظة" });
    const upper = history.locator('[data-cast-metric="TJ_PRED_U"]');
    const lower = history.locator('[data-cast-metric="TJ_PRED_L"]');
    await upper.getByText("22 mm", { exact: true }).waitFor();
    await page.reload();
    await openCastTab();
    await lower.getByText("21.5 mm", { exact: true }).waitFor();
    await pane.getByRole("button", { name: "متابعة من هذه المسودة" }).click();
    expect(await pane.getByTestId("mixed-sex-select").inputValue()).toBe("female");
    expect(await pane.getByTestId("mixed-confidence-select").inputValue()).toBe("85");
    expect(await pane.getByTestId("mixed-space-mode-select").inputValue()).toBe("arch_perimeter");
    expect(await pane.getByTestId("mixed-canine-source-select").inputValue()).toBe("radiographic");
    expect(await pane.getByLabel("محيط القوس العلوي (مم)", { exact: true }).inputValue()).toBe("72.5");
    await checkCastPrint(page, {
      TJ_PRED_U: "22", HIXON_PRED_LR: "19.7", HIXON_PRED_LL: "20.3", STALEY_PRED_LR: "20",
      STALEY_PRED_LL: "20.7", LEEWAY_TOTAL_L: "2.7", INCISOR_LIAB_L: "3",
    });
    const { revision } = await response.json();
    const newStage = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: revision, workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "normal", value: "أسنان دائمة مكتملة (Permanent Dentition)" },
      } } } },
    }));
    expect(newStage.status, await newStage.clone().text()).toBe(200);
    await page.reload();
    await openCastTab();
    await pane.getByText("الأسنان الدائمة").first().waitFor();
    await lower.getByText("21.5 mm", { exact: true }).waitFor(); // Historical draft is still readable.
    expect(await pane.getByRole("button", { name: "متابعة من هذه المسودة" }).count()).toBe(0);
    expect((await authedGet(path, h.sessions.reception)).status).toBe(403);
  } finally { await page.context().close(); }
}, 90_000);

it("opens unlinked legacy reports from either case without moving the study or including other case records", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  const unrelated = await patientCases();
  try {
    await page.goto(patientUrl(patient, "media"));
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 60;
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const studyDocs = new Map<number, number>();
    async function seedStudy(owner: number, caseId: number | null, fileCase: number) {
      const upload = await page.request.post(`${baseUrl}/api/patients/${owner}/documents`, {
        headers: { Origin: baseUrl },
        multipart: { file: { name: "synthetic-legacy.png", mimeType: "image/png", buffer: Buffer.from(encoded, "base64") },
          kind: "xray", title: "Synthetic archived radiograph", orthoCaseId: String(fileCase),
          photoStage: "initial", photoView: "lateral_ceph" },
      });
      expect(upload.status(), await upload.text()).toBe(201);
      const doc = (await upload.json()).id;
      const result = await db.query<{ id: string }>(`INSERT INTO ceph_analyses
        (patient_id, document_id, ortho_case_id, status, created_by, xray_date)
        VALUES ($1,$2,$3,'draft',$4,'2023-07-13') RETURNING id`, [owner, doc, caseId, TEST_USERS.doctorA.username]);
      // End the fixture's draft so each case can have its own historical study.
      await db.query("UPDATE ceph_analyses SET status='completed', completed_by=$2, completed_at=now() WHERE id=$1",
        [result.rows[0].id, TEST_USERS.doctorA.username]);
      studyDocs.set(Number(result.rows[0].id), doc);
      return Number(result.rows[0].id);
    }
    const old = await seedStudy(patient, null, a);
    const studyA = await seedStudy(patient, a, a);
    const studyB = await seedStudy(patient, b, b);
    const other = await seedStudy(unrelated.patient, null, unrelated.b);
    const listed = await page.request.get(`${baseUrl}/api/patients/${patient}/ceph`);
    expect(listed.status()).toBe(200);
    const { analyses } = await listed.json();
    expect(analyses.map((item: { id: number | string }) => Number(item.id)).sort((x: number, y: number) => x - y))
      .toEqual([old, studyA, studyB]);
    const rows = async () => (await db.query("SELECT * FROM ceph_analyses WHERE patient_id=$1 ORDER BY id", [patient])).rows;
    const before = await rows();
    await page.goto(patientUrl(patient, "analysis"));
    const archive = page.getByRole("button", { name: "الدراسات السيفالومترية المحفوظة سابقًا", exact: true });
    const matched = page.getByRole("region", { name: "دراسات مرتبطة بالحالة المحددة" });
    const unlinked = page.getByRole("region", { name: "دراسات قديمة في ملف المريض غير مرتبطة بحالة" });
    const link = (id: number) => `a[href="/print/ceph/${id}"]`;
    await archive.click();
    await unlinked.locator(link(old)).waitFor();
    expect(await matched.locator(link(studyB)).count()).toBe(1);
    expect(await page.locator(link(studyA)).count()).toBe(0);
    expect(await page.locator(link(other)).count()).toBe(0);
    const [report] = await Promise.all([page.waitForEvent("popup"), unlinked.locator(link(old)).click()]);
    await report.getByText(/تقرير التحليل السيفالومتري الرقمي/).first().waitFor();
    expect(new URL(report.url()).pathname).toBe(`/print/ceph/${old}`);
    await report.close();
    await switcher(page).selectOption(String(a));
    await expect.poll(() => archive.getAttribute("aria-expanded")).toBe("false");
    await archive.click();
    await matched.locator(link(studyA)).waitFor();
    expect(await unlinked.locator(link(old)).count()).toBe(1);
    expect(await page.locator(link(studyB)).count()).toBe(0);
    await page.goto(`${baseUrl}/ceph/${old}`);
    const edit = page.getByRole("link", { name: "فتح في محرر السيفالو الموحّد" });
    expect(await edit.count()).toBe(0);
    await page.goto(`${baseUrl}/ceph/${studyA}`);
    await edit.click();
    const image = page.getByLabel("صورة السيفالو", { exact: true });
    await image.waitFor();
    expect(await image.inputValue()).toBe(String(studyDocs.get(studyA)));
    expect(await switcher(page).inputValue()).toBe(String(a));
    expect(await page.getByTestId("mini-ceph-raster").count()).toBe(1);
    expect(await rows()).toEqual(before);
    const denied = await authedGet(`/api/patients/${patient}/ceph`, h.sessions.reception);
    expect(denied.status).toBe(403);
    const deniedPrint = await authedGet(`/print/ceph/${old}`, h.sessions.reception);
    expect(await deniedPrint.text()).not.toContain("Digital Cephalometric Report");
  } finally { await page.context().close(); }
}, 90_000);

it("saves a presentation copy from patient files without changing or replacing the original raster", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  let step = "open patient files";
  page.setDefaultTimeout(8_000);
  const title = "Synthetic ceph raster for document editor";
  try {
    await page.goto(`${baseUrl}/patients/${patient}?tab=files`,{waitUntil:"domcontentloaded"});
    step = "generate synthetic raster";
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 120; canvas.height = 80;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#38bdf8"; ctx.fillRect(0, 0, 120, 80);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const originalBytes = Buffer.from(encoded, "base64");
    const collection = `${baseUrl}/api/patients/${patient}/documents`;
    step = "upload original";
    const uploaded = await page.request.post(collection, {
      headers: { Origin: baseUrl }, timeout:8_000,
      multipart: { file: {name:"source.png", mimeType:"image/png", buffer:originalBytes},
        kind:"xray", title, orthoCaseId:String(b), photoStage:"initial", photoView:"lateral_ceph", takenOn:"2025-01-15" },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const original = await uploaded.json();
    step = "read original bytes";
    const read = async (id: number) => (await page.request.get(`${baseUrl}/api/documents/${id}`,{timeout:8_000})).body();
    expect(await read(original.id)).toEqual(originalBytes);
    step = "reload and find editor";
    await page.reload();
    const edit = page.getByRole("button",{name:`تحرير نسخة من ${title}`,exact:true});
    step = "open editor";
    await edit.click();
    const editor = page.getByRole("dialog",{name:/محرر الصور والأشعة/});
    const save = editor.getByRole("button",{name:"حفظ كنسخة مشتقة",exact:true});
    step = "wait for a raster-ready canvas";
    await expect.poll(() => save.isEnabled()).toBe(true);
    step = "mask eyes";
    await editor.getByRole("button",{name:"المسح والتمويه",exact:true}).click();
    await editor.getByRole("button",{name:"شريط حجب منطقة العينين",exact:true}).click();
    await editor.getByText(/حجب العينين لا يجعل الصورة مجهولة الهوية/).waitFor();
    step = "save presentation copy";
    const [res] = await Promise.all([page.waitForResponse(r=>r.url()===collection && r.request().method()==="POST",
      {timeout:8_000}),save.click()]);
    expect(res.status()).toBe(201);
    step = "verify presentation badge and derivative and original files";
    await page.getByText("نسخة عرض، ليست للقياس",{exact:true}).waitFor();
    expect(await editor.count()).toBe(0);
    const list = await page.request.get(collection,{timeout:8_000});
    expect(list.status()).toBe(200);
    const { documents } = await list.json();
    const copies = documents.filter((doc: {parentDocumentId: number | null}) => doc.parentDocumentId === original.id);
    expect(copies).toHaveLength(1);
    const derivative = copies[0];
    expect(derivative.id).not.toBe(original.id);
    expect(derivative).toMatchObject({parentDocumentId:original.id,orthoCaseId:b,photoStage:null,photoView:"edited_copy",
      visitId:null,adjustmentId:null,kind:"photo",takenOn:"2025-01-15",title:"نسخة عرض مع حجب العينين"});
    expect(await read(original.id)).toEqual(originalBytes);
    expect(await read(derivative.id)).not.toEqual(originalBytes);
    step = "save appearance on the same source without another document";
    await edit.click();
    await editor.getByRole("button",{name:"المسح والتمويه",exact:true}).click();
    await editor.getByRole("button",{name:"شريط حجب منطقة العينين",exact:true}).click();
    const appearanceUrl = `${baseUrl}/api/documents/${original.id}/appearance`;
    const [same] = await Promise.all([page.waitForResponse(r=>r.url()===appearanceUrl && r.request().method()==="PUT",
      {timeout:8_000}), editor.getByRole("button",{name:"حفظ على نفس الصورة",exact:true}).click()]);
    expect(same.status()).toBe(200);
    await page.getByRole("img",{name:`مظهر محفوظ: ${title}`,exact:true}).waitFor();
    const published = await page.request.get(appearanceUrl,{timeout:8_000});
    expect(await published.json()).toMatchObject({revision:1,state:{anonymizeBar:{enabled:true}}});
    const stale = await page.request.put(appearanceUrl, { headers:{Origin:baseUrl},
      data:{expectedRevision:0,state:null}, timeout:8_000 });
    expect(stale.status()).toBe(409);
    const afterState = await page.request.get(collection,{timeout:8_000});
    expect((await afterState.json()).documents).toHaveLength(documents.length);
    expect(await read(original.id)).toEqual(originalBytes);
    const deniedAppearance = await authedGet(`/api/documents/${original.id}/appearance`,h.sessions.reception);
    expect(deniedAppearance.status).toBe(403);
    await edit.click();
    const [restored] = await Promise.all([page.waitForResponse(r=>r.url()===appearanceUrl && r.request().method()==="PUT",
      {timeout:8_000}), editor.getByRole("button",{name:"استعد عرض الصورة الأصلية",exact:true}).click()]);
    expect(restored.status()).toBe(200);
    const current = await page.request.get(appearanceUrl,{timeout:8_000});
    expect(await current.json()).toEqual({revision:2,state:null});
    expect(await read(original.id)).toEqual(originalBytes);
    step = "verify diagnostic selector excludes copy";
    await page.goto(patientUrl(patient,"analysis"));
    await page.getByRole("option",{name:new RegExp(title)}).waitFor({state:"attached"});
    expect(await page.getByRole("option",{name:/نسخة عرض مع حجب العينين/}).count()).toBe(0);
    // Reception continues to lack media-read permission; no live account or patient used.
    expect((await authedGet(`/api/patients/${patient}/documents`,h.sessions.reception)).status).toBe(403);
  } catch (error) {
    console.error(`Synthetic presentation copy step: ${step}`, error);
    throw new Error(`Synthetic presentation copy step: ${step}`, {cause:error});
  } finally { await page.context().close(); }
}, 90_000);


it("retains unsaved cast inputs when the stage save fails", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  try {
    await page.goto(patientUrl(patient, "analysis"));
    await page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" }).getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    const pane = page.getByTestId("mini-cast-workstation");
    const stage = pane.getByTestId("cast-stage-select");
    await stage.selectOption({ label: "أسنان دائمة مكتملة (Permanent Dentition)" });
    const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url() === baseUrl + workspacePath(patient, b));
    await pane.getByTestId("cast-save-stage-btn").click();
    expect((await saved).status()).toBe(200);
    const tooth = pane.getByLabel("عرض السن 11 (مم)", { exact: true });
    await tooth.fill("8.25");
    await page.route(baseUrl + workspacePath(patient, b), route => route.request().method() === "PUT"
      ? route.fulfill({ status: 503, json: { error: "Synthetic temporary failure" } }) : route.continue());
    await stage.selectOption({ label: "أسنان مختلطة مبكرة (Early Mixed Dentition)" });
    await pane.getByTestId("cast-save-stage-btn").click();
    await pane.getByTestId("cast-stage-error").waitFor({ timeout: 6000 });
    expect(await tooth.inputValue()).toBe("8.25");
    expect(await pane.getByTestId("cast-recorded-stage-badge").innerText()).toContain("دائمة");
  } finally { await page.context().close(); }
}, 90_000);

it("reopens a calibrated OBJ measurement only with its source document and case", async () => {
  const { patient, b, a } = await patientCases(), page = await doctorPage();
  try {
    const path = workspacePath(patient, b);
    const seed = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "normal", value: "أسنان دائمة مكتملة (Permanent Dentition)" },
      } } } },
    }));
    expect(seed.status).toBe(200);
    const upload = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: { file: { name: "triangle.obj", mimeType: "model/obj", buffer: Buffer.from("v 0 0 0\nv 3 0 0\nv 0 4 0\nf 1 2 3\n") },
        kind: "other", title: "triangle.obj", orthoCaseId: String(b), photoStage: "initial" },
    });
    expect(upload.status(), await upload.text()).toBe(201);
    const doc = (await upload.json()).id;
    const openViewer = async () => {
      await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
      const sessions = page.getByRole("button", { name: /الشدّات والجلسات/ });
      await sessions.waitFor();
      expect(await sessions.getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click({ timeout: 5000 });
      await page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" }).getByRole("button", { name: /النماذج 3D/ }).click();
    };
    await openViewer();
    const viewer = page.getByTestId("model3d-viewer");
    const btn = (name: string) => viewer.getByRole("button", { name, exact: true });
    await viewer.getByTestId("model3d-calibration-status").waitFor({ timeout: 6000 });
    await btn("أمامي").click();
    await btn("أدوات القياس 3D").click();
    const vertex = (x: number, y: number) => viewer.locator("canvas").evaluate((el, { x, y }) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true,
        clientX: r.left + r.width * (0.5 + (x - 1.5) * 55.8 / 760),
        clientY: r.top + r.height * (0.5 - (y - 2) * 55.8 / 360) }));
    }, { x, y });
    await vertex(0, 0);
    await vertex(3, 0);
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false);
    await viewer.getByLabel(/الطول المعلوم/).fill("6");
    await btn("اعتماد المعايرة").click({ timeout: 4000 });
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false); // Calibration is not a measurement.
    await vertex(0, 0);
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false);
    await vertex(0, 4);
    expect(await viewer.getByPlaceholder("mm", { exact: true }).inputValue()).toBe("8");
    const history = page.getByTestId("scanner-history");
    const summary = history.first();
    const read = async () => (await (await authedGet(path, h.sessions.doctorA)).json()).workspace.orthoCoreCase.analyses;
    const save = async (version: number, button = "حفظ ضمن الحالة") => {
      const saved = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + path);
      await btn(button).click();
      const response = await saved;
      expect(response.status(), await response.text()).toBe(201);
      await viewer.getByText(`حُفظت مسودة القياسات رقم ${version}`, { exact: true }).waitFor({ timeout: 9000 });
    };
    await save(1);
    await openViewer();
    await summary.waitFor({ timeout: 9000 });
    expect(await summary.innerText()).toContain(`v1 · T0 · doc-${doc}`);
    expect(await summary.innerText()).toContain("2 mm/unit");
    expect(await summary.innerText()).toContain("8 mm");
    const [first] = await read();
    expect(first).toMatchObject({ version: 1, analysisType: "model3d_mesh", stage: "T0", linkedMediaId: `doc-${doc}`,
      examiner: TEST_USERS.doctorA.username, approvalStatus: "draft", landmarks: {},
      scannerValues: [{ source: "mesh", valueMm: 8, rawLength: 4, calibration: { knownMm: 6, rawLength: 3, mmPerUnit: 2 } }] });
    expect(Number.isFinite(Date.parse(first.createdAt))).toBe(true);
    expect(first.scannerValues[0]).not.toHaveProperty("points");
    await summary.getByRole("button", { name: "فتح القيم" }).click();
    const measurement = viewer.getByPlaceholder("mm", { exact: true });
    expect(await measurement.inputValue()).toBe("8");
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false);
    await measurement.fill("8.25");
    await save(2);
    await openViewer();
    await summary.waitFor();
    expect(await summary.innerText()).toContain("8.25 mm");
    expect(await history.count()).toBe(2);
    const [edited, old] = await read();
    expect(edited).toMatchObject({ version: 2, previousId: first.id, scannerValues: [{ source: "manual", valueMm: 8.25 }] });
    expect(old).toEqual(first);
    await checkCastPrint(page, { SCAN_CALIPER_1: "8.25" });
    const second = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: { file: { name: "small.stl", mimeType: "model/stl", buffer: Buffer.from(
        "solid small\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 0.003 0 0\nvertex 0 0.004 0\nendloop\nendfacet\nendsolid small\n") },
        kind: "other", title: "small.stl", orthoCaseId: String(b), photoStage: "progress" },
    });
    expect(second.status(), await second.text()).toBe(201);
    await openViewer();
    const select = page.locator("select").filter({ has: page.locator("option", { hasText: "small.stl" }) });
    await select.selectOption({ label: "small.stl" });
    await viewer.getByTestId("model3d-calibration-status").waitFor();
    expect(await summary.count()).toBe(0);
    await btn("أمامي").click();
    await btn("أدوات القياس 3D").click();
    await vertex(0, 0);
    await vertex(3, 0);
    await viewer.getByLabel(/الطول المعلوم/).fill("6");
    await btn("اعتماد المعايرة").click();
    await vertex(0, 0);
    await vertex(0, 4);
    expect(await viewer.getByPlaceholder("mm", { exact: true }).inputValue()).toBe("8");
    // Switching the tool must not relabel the previous caliper distance as a tooth width.
    const fdi = viewer.getByPlaceholder("FDI", { exact: true });
    await btn("عرض سن FDI").click();
    expect(await measurement.inputValue()).toBe("");
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false);
    await fdi.fill("21");
    await vertex(0, 0);
    await vertex(0, 4);
    expect(await measurement.inputValue()).toBe("8");
    expect(await viewer.locator('input[type="text"]').first().inputValue()).toContain("#21");
    expect(await btn("تسجيل عرض السن").isEnabled()).toBe(true);
    await fdi.fill("22");
    expect(await measurement.inputValue()).toBe("");
    await fdi.fill("2");
    await measurement.fill("7");
    expect(await btn("تسجيل عرض السن").isEnabled()).toBe(false);
    expect(await btn("حفظ القياس").isEnabled()).toBe(false);
    expect(await btn("حفظ ضمن الحالة").isEnabled()).toBe(false);
    await btn("مسافة نقطتين").click();
    expect(await measurement.inputValue()).toBe("");
    await btn("عرض سن FDI").click();
    await fdi.fill("11");
    await vertex(0, 0);
    await vertex(0, 4);
    await save(1, "تسجيل عرض السن");
    expect(await summary.innerText()).toContain("v1 · T1");
    await fdi.fill("12");
    await measurement.fill("7.25");
    expect(await btn("تسجيل عرض السن").isEnabled()).toBe(false);
    await save(2);
    const [stl] = await read();
    expect(stl).toMatchObject({ version: 2, linkedMediaId: `doc-${(await second.json()).id}`, stage: "T1",
      scannerValues: [{ fdi: "11", source: "mesh", valueMm: 8 }, { fdi: "12", source: "manual", valueMm: 7.25 }] });
    const nav = page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" });
    await nav.getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    await page.getByTestId("mini-cast-import-scanner-btn").click();
    expect(await page.getByLabel("عرض السن 11 (مم)", { exact: true }).inputValue()).toBe("8");
    expect(await page.getByLabel("عرض السن 12 (مم)", { exact: true }).inputValue()).toBe("");
    page.once("dialog", dialog => dialog.accept());
    await nav.getByRole("button", { name: /النماذج 3D/ }).click();
    await select.selectOption({ label: "triangle.obj" });
    await summary.waitFor();
    expect(await summary.innerText()).toContain("8.25 mm");
    await switcher(page).selectOption(String(a));
    await summary.waitFor({ state: "detached", timeout: 6000 });
  } finally { await page.context().close(); }
}, 120_000);

it("transfers 24 calibrated mesh widths through the patient chart and saves the raw Bolton sums", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  try {
    const path = workspacePath(patient, b);
    const seed = await authedMutation(path, h.sessions.doctorA, "PUT", JSON.stringify({
      expectedRevision: 0, workspace: { orthoCoreCase: { clinicalExam: { intraoral: {
        dentitionStage: { status: "normal", value: "أسنان دائمة مكتملة (Permanent Dentition)" },
      } } } },
    }));
    expect(seed.status).toBe(200);
    // Authored in centimetres, with a 1 cm vertical reference and independent horizontal gauges.
    const obj = ["v 0 0 0", "v 0 1 0", ...["0.6", "0.65", "0.7", "0.8", "0.9", "1"].map(x => "v " + x + " 0 0"),
      ...[3, 4, 5, 6, 7, 8].map(i => "f 1 " + i + " 2")].join("\n");
    await page.goto(patientUrl(patient, "media"));
    const [upload, workspace] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === `${baseUrl}/api/patients/${patient}/documents`),
      page.waitForResponse(r => r.request().method() === "PUT" && r.url() === baseUrl + path),
      page.locator('input[type=file][accept*=".obj"][multiple]').setInputFiles({
        name: "gauges.obj", mimeType: "model/obj", buffer: Buffer.from(obj),
      }),
    ]);
    expect(upload.status(), await upload.text()).toBe(201);
    expect(workspace.status(), await workspace.text()).toBe(200);
    await page.goto(patientUrl(patient, "analysis"));
    const nav = page.getByRole("navigation", { name: "أقسام القياسات والتحليلات" });
    await nav.getByRole("button", { name: /النماذج 3D/ }).click();
    const viewer = page.getByTestId("model3d-viewer");
    const btn = (name: string) => viewer.getByRole("button", { name, exact: true });
    await viewer.getByTestId("model3d-calibration-status").waitFor();
    await btn("أمامي").click();
    await btn("أدوات القياس 3D").click();
    const vertex = (x: number, y: number) => viewer.locator("canvas").evaluate((el, { x, y }) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true,
        clientX: r.left + r.width * (0.5 + (x - 0.5) * 223.2 / 760),
        clientY: r.top + r.height * (0.5 - (y - 0.5) * 223.2 / 360) }));
    }, { x, y });
    await vertex(0, 0);
    await vertex(0, 1);
    await viewer.getByLabel(/الطول المعلوم/).fill("10");
    await btn("اعتماد المعايرة").click();
    await btn("عرض سن FDI").click();
    let version = 0;
    for (const q of [1, 2, 3, 4]) {
      const gauges = q <= 2 ? [0.8, 0.8, 0.9, 0.7, 0.8, 1] : [0.6, 0.65, 0.7, 0.8, 0.8, 1];
      for (const [i, gauge] of gauges.entries()) {
        await viewer.getByPlaceholder("FDI", { exact: true }).fill(String(q * 10 + i + 1));
        await vertex(0, 0);
        await vertex(gauge, 0);
        await btn("تسجيل عرض السن").click();
        await viewer.getByText(`حُفظت مسودة القياسات رقم ${++version}`, { exact: true }).waitFor({ timeout: 9000 });
      }
    }
    await page.reload();
    await nav.getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    const pane = page.getByTestId("mini-cast-workstation");
    await pane.getByTestId("mini-cast-import-scanner-btn").click();
    expect(await pane.getByLabel("عرض السن 32 (مم)", { exact: true }).inputValue()).toBe("6.5");
    const receipt = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + path);
    await pane.getByRole("button", { name: "حفظ مسودة القالب", exact: true }).click();
    expect((await receipt).status()).toBe(201);
    await page.reload();
    await nav.getByRole("button", { name: /القياسات اليدوية والنماذج/ }).click();
    const saved = pane.getByRole("list", { name: "مسودات القوالب المحفوظة" });
    const expected = { BOLTON_U6: "50", BOLTON_L6: "39", BOLTON_U12: "100", BOLTON_L12: "91" };
    for (const [key, value] of Object.entries(expected)) {
      await saved.locator(`[data-cast-metric="${key}"]`).getByText(value + " mm", { exact: true }).waitFor({ timeout: 7000 });
    }
    // A routine non-scanner edit must retain all versions, without resending their payload.
    const stage = pane.getByTestId("cast-stage-select");
    await stage.selectOption({ label: "أسنان مختلطة مبكرة (Early Mixed Dentition)" });
    const changed = page.waitForResponse(r => r.request().method() === "PUT" && r.url() === baseUrl + path);
    await pane.getByTestId("cast-save-stage-btn").click();
    const updated = await changed;
    expect(updated.status(), await updated.text()).toBe(200);
    expect(updated.request().postDataJSON().workspace.orthoCoreCase.analyses).toEqual([]);
    const rows = (await updated.json()).workspace.orthoCoreCase.analyses;
    expect(rows).toHaveLength(24);
    expect(rows[0]).toMatchObject({ version: 24, stage: "T0", approvalStatus: "draft" });
    await expect.poll(() => pane.getByTestId("cast-recorded-stage-badge").innerText()).toContain("مختلطة");
    await checkCastPrint(page, expected);
  } finally { await page.context().close(); }
}, 180_000);

it("saves incomplete ceph drafts through the patient file without mixing images or stages", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 240; canvas.height = 120;
      canvas.getContext("2d")!.fillRect(0, 0, 240, 120);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const ids: number[] = [];
    for (const [index, stage] of ["initial", "initial", "progress"].entries()) {
      const upload = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
        headers: { Origin: baseUrl },
        multipart: { file: { name: `synthetic-${index}.png`, mimeType: "image/png", buffer: Buffer.from(encoded, "base64") },
          kind: "xray", title: `Synthetic partial ${index}`, orthoCaseId: String(b), photoStage: stage, photoView: "lateral_ceph" },
      });
      expect(upload.status(), await upload.text()).toBe(201);
      ids.push((await upload.json()).id);
    }
    await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
    // The doctor's ordinary entry still starts on adjustments.
    await page.getByRole("button", { name: /سجّل شدّة وجلسة جديدة الآن/ }).waitFor();
    expect(await page.getByRole("button", { name: "الشدّات والجلسات", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await page.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click();
    const area = page.getByTestId("mini-ceph-raster");
    const image = page.getByRole("region", { name: "مساحة رسم السيفالو", exact: true }).getByRole("combobox").first();
    const save = page.getByRole("button", { name: "حفظ مسودة السيفالو", exact: true });
    const place = async (x: number, y: number) => {
      const bounds = await area.boundingBox();
      if (!bounds) throw Error("Missing tracing canvas");
      await area.click({ position: { x: bounds.width * x, y: bounds.height * y } });
    };
    const saveAndRead = async () => {
      await expect.poll(() => save.isEnabled()).toBe(true);
      const response = page.waitForResponse(r => r.request().method() === "POST" && r.url() === baseUrl + workspacePath(patient, b));
      await save.click();
      const saved = await response;
      expect(saved.status(), await saved.text()).toBe(201);
      await page.getByText("حُفظت مسودة الرسم والقياسات في هذه الحالة.", { exact: true }).waitFor();
      return (await (await authedGet(workspacePath(patient, b), h.sessions.doctorA)).json()).workspace;
    };
    for (const [index, id] of ids.entries()) {
      await image.selectOption(String(id));
      await expect.poll(() => area.getAttribute("tabindex")).toBe("0");
      expect(await area.locator("circle[data-landmark]").count()).toBe(0);
      expect(await page.getByRole("button", { name: "فتح مسودة 1", exact: true }).count()).toBe(0);
      const bounds = await area.boundingBox();
      expect(bounds!.width / bounds!.height).toBeCloseTo(2, 2);
      await place(0.2 + index * 0.1, 0.3);
      const workspace = await saveAndRead();
      const latest = workspace.orthoCoreCase.analyses[0];
      expect(latest).toMatchObject({ linkedMediaId: `doc-${id}`, stage: index === 2 ? "T1" : "T0",
        version: 1, approvalStatus: "draft", calibrationPoints: null });
      expect(latest.landmarks.S.x).toBeCloseTo(0.2 + index * 0.1, 2);
      expect(latest.metrics.every((metric: { value: number | null }) => metric.value === null)).toBe(true);
    }
    await page.reload();
    await page.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click();
    for (const [index, id] of ids.entries()) {
      await image.selectOption(String(id));
      await page.getByRole("button", { name: "فتح مسودة 1", exact: true }).waitFor();
      await expect.poll(async () => Number(await area.locator('[data-landmark="S"]').getAttribute("cx"))).toBeCloseTo((0.2 + index * 0.1) * 240, 0);
    }
    await image.selectOption(String(ids[0]));
    await page.getByRole("button", { name: "معايرة نقطتين", exact: true }).click();
    await page.getByLabel("طول المسطرة بالملم").fill("10");
    await place(0.1, 0.7); await place(0.2, 0.7);
    await page.getByRole("button", { name: "إزالة المعلم المحدد", exact: true }).click();
    const calibrated = (await saveAndRead()).orthoCoreCase.analyses[0];
    expect(calibrated).toMatchObject({ version: 2, landmarks: {}, calibrationValid: true });
    expect(calibrated.pixelsPerMm).toBeCloseTo(2.4, 1);
    await page.reload();
    await page.getByRole("button", { name: "القياسات والتحليلات", exact: true }).click();
    await image.selectOption(String(ids[0]));
    await page.getByRole("button", { name: "فتح مسودة 2", exact: true }).waitFor();
    expect(await area.locator("circle[data-landmark]").count()).toBe(0);
    await page.getByText("2.40 px/mm", { exact: true }).waitFor();
    await switcher(page).selectOption(String(a));
    await page.getByText("لا توجد أشعة سيفالومترية جانبية صالحة لهذه الحالة.", { exact: false }).waitFor();
  } finally { await page.context().close(); }
}, 120_000);

it("reopens a recorded adjustment and preserves its recorded phase in print preview and PowerPoint", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  try {
    await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
    const sessions=page.getByRole("button",{name:"الشدّات والجلسات",exact:true});
    await page.getByRole("button",{name:/سجّل شدّة وجلسة جديدة الآن/}).waitFor();
    expect(await sessions.getAttribute("aria-pressed")).toBe("true");
    const phaseChange=page.waitForResponse(r=>r.request().method()==="PATCH"&&r.url()===`${baseUrl}/api/ortho/${b}`);
    await page.getByRole("button",{name:"المرحلة العاملة",exact:true}).click();
    expect((await phaseChange).status()).toBe(200);
    await page.getByRole("button",{name:/سجّل شدّة وجلسة جديدة الآن/}).click();
    await page.getByLabel("السلك العلوي",{exact:true}).selectOption("014 NiTi");
    await page.getByLabel("السلك السفلي",{exact:true}).selectOption("016 NiTi");
    await page.getByRole("textbox",{name:"ما نُفّذ في الشدّة",exact:true}).fill("Synthetic session report check");
    await page.getByText("تفاصيل الجلسة والمتابعة",{exact:true}).click();
    await page.getByLabel("تفاصيل التفعيل",{exact:true}).fill("Spring +2 mm");
    await page.getByLabel("الأعراض أو الأعطال",{exact:true}).fill("Bracket 12");
    await page.getByLabel("خطة الزيارة القادمة",{exact:true}).fill("Review space 13");
    const saved=page.waitForResponse(r=>r.request().method()==="POST"&&r.url()===`${baseUrl}/api/ortho/${b}`);
    await page.getByRole("button",{name:"احفظ الشدّة والصور",exact:true}).click();
    const receipt=await saved; expect(receipt.status(),await receipt.text()).toBe(201);
    const {id}=await receipt.json();
    const record=async ()=>(await db.query("SELECT case_id,phase,upper_wire,lower_wire,done,recorded_by FROM ortho_adjustments WHERE id=$1",[id])).rows[0];
    const original=await record();
    expect(original).toMatchObject({case_id:b,phase:"working",upper_wire:"014 NiTi",lower_wire:"016 NiTi",done:"Synthetic session report check"});
    await page.reload();
    await page.getByText("Synthetic session report check",{exact:true}).first().waitFor();
    await page.getByText(/Spring \+2 mm.*Bracket 12.*Review space 13/s).first().waitFor();
    // A later change to the case phase must not rewrite the recorded session snapshot.
    const laterPhase=page.waitForResponse(r=>r.request().method()==="PATCH"&&r.url()===`${baseUrl}/api/ortho/${b}`);
    await page.getByRole("button",{name:"الإنهاء",exact:true}).click();
    expect((await laterPhase).status()).toBe(200);
    expect(await record()).toEqual(original);
    // Synthetic historical session: no known phase, despite the case now being finishing.
    const unknownId=(await db.query("INSERT INTO ortho_adjustments(case_id,done_on,phase,done,next_weeks,recorded_by) VALUES ($1,'2024-01-02',NULL,'Synthetic unknown phase',4,$2) RETURNING id",[b,TEST_USERS.doctorA.username])).rows[0].id;
    await page.reload();
    await page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" }).getByRole("button",{name:"التقارير والطباعة",exact:true}).click();
    await page.getByRole("button",{name:"تقرير تقدم العلاج",exact:true}).click();
    const progress = await page.getByLabel("نص التقرير السريري").inputValue();
    expect(progress.split("\n").find(line => line.includes("Synthetic session report check"))).toContain("المرحلة العاملة");
    expect(progress.split("\n").find(line => line.includes("Synthetic unknown phase"))).not.toContain("الإنهاء");
    await page.getByRole("button",{name:"معاينة الطباعة / PDF",exact:true}).click();
    const preview=page.getByRole("dialog",{name:"معاينة الطباعة",exact:true});
    await preview.getByText("المرحلة · المرحلة العاملة",{exact:true}).waitFor();
    for(const text of ["السلك العلوي · 014 NiTi","السلك السفلي · 016 NiTi","الإجراء · Synthetic session report check"])
      await preview.getByText(text,{exact:true}).waitFor();
    // The preview is the print document; verify the same phase remains under print media.
    await page.emulateMedia({media:"print"});
    expect(await preview.getByText("المرحلة · المرحلة العاملة",{exact:true}).isVisible()).toBe(true);
    expect(await preview.getByText("المرحلة · working",{exact:true}).count()).toBe(0);
    const unknown=preview.locator("section").filter({hasText:"الإجراء · Synthetic unknown phase"});
    expect(await unknown.count()).toBe(1);
    expect(await unknown.getByText(/^المرحلة ·/).count()).toBe(0);
    await page.evaluate(async () => { await document.fonts.ready; });
    const pdf=await page.pdf({format:"A4",printBackground:true});
    expect(pdf.subarray(0,5).toString()).toBe("%PDF-");
    const pdfText=execFileSync("pdftotext",["-","-"],{input:pdf,encoding:"utf8"});
    expect(pdfText).toContain("المرحلة");
    expect(pdfText).toContain("العاملة");
    expect(pdfText).not.toContain("working");
    expect(pdfText).toContain("Synthetic unknown phase");
    await page.emulateMedia({media:"screen"});
    await preview.getByRole("button",{name:"إغلاق",exact:true}).click();
    const [download]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:/تصدير عرض حالة \(\.pptx\)/}).click()]);
    const xml=execFileSync("unzip",["-p",(await download.path())!,"ppt/slides/slide*.xml"],{encoding:"utf8"});
    expect(xml).toContain("المرحلة · المرحلة العاملة");
    expect(xml).toContain("014 NiTi"); expect(xml).toContain("016 NiTi");
    expect(xml).toContain("Synthetic session report check");
    for(const line of ["تفاصيل التفعيل · Spring +2 mm","الأعراض أو الأعطال · Bracket 12","خطة الزيارة القادمة · Review space 13"])
      expect(xml).toContain(line);
    expect(xml).not.toContain("المرحلة · working");
    const unknownSlide=xml.split("<?xml").find(part=>part.includes("Synthetic unknown phase"));
    expect(unknownSlide).toBeDefined();
    expect(unknownSlide).not.toContain("المرحلة ·");
    expect((await db.query("SELECT phase FROM ortho_adjustments WHERE id=$1",[unknownId])).rows[0].phase).toBeNull();
    expect(await record()).toEqual(original);
    await switcher(page).selectOption(String(a));
    await page.getByRole("button",{name:"معاينة الطباعة / PDF",exact:true}).click();
    await preview.waitFor();
    expect(await preview.getByText("الإجراء · Synthetic session report check",{exact:true}).count()).toBe(0);
  } finally { await page.context().close(); }
},90_000);

it("carries an exam finding into diagnosis, report history, isolated print and the editable deck", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  page.setDefaultTimeout(12_000);
  const nav = page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" });
  const tab = (name: string) => nav.getByRole("button", { name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const report = page.getByLabel("نص التقرير السريري");
  const marker = "SYN-OVJ-7";
  try {
    await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
    await tab("الفحص").click();
    const field = page.getByText("البروز الأفقي (Overjet)", { exact: true }).locator("../..");
    await savedEdit(page, patient, b, async () => {
      await field.getByRole("button", { name: "نتيجة / ملاحظة", exact: true }).click();
      await field.getByRole("textbox").fill(marker);
    });
    await tab("المشكلات والتشخيص").click();
    const finding = page.getByText(/خلل البروز الأفقي.*SYN-OVJ-7/);
    await finding.waitFor();
    await page.reload();
    await tab("المشكلات والتشخيص").click();
    await finding.waitFor();
    await tab("التقارير والطباعة").click();
    expect(await report.inputValue()).toContain(marker);
    expect(await report.inputValue()).not.toContain("خطة العلاج المعتمدة");
    const lang = page.getByLabel("لغة العرض");
    await lang.selectOption("en");
    expect(await report.inputValue()).toContain("Diagnosis & Treatment Plan");
    await report.fill("SYN-EDITED-NARRATIVE");
    await lang.selectOption("ar");
    expect(await report.inputValue()).toBe("SYN-EDITED-NARRATIVE");
    const saved = await savedEdit(page, patient, b, () => button("حفظ نسخة التقرير بالسجل").click());
    expect(saved.orthoCoreCase.customReports[0].body).toBe("SYN-EDITED-NARRATIVE");
    await page.reload();
    await tab("التقارير والطباعة").click();
    await page.getByRole("button", { name: /التشخيص وخطة العلاج ·/ }).click();
    expect(await report.inputValue()).toBe("SYN-EDITED-NARRATIVE");
    await button("معاينة التقرير فقط").click();
    const preview = page.getByRole("dialog", { name: "معاينة الطباعة", exact: true });
    await preview.getByText("SYN-EDITED-NARRATIVE", { exact: true }).waitFor();
    const pdf = await page.pdf({ format: "A4" });
    const printed = execFileSync("pdftotext", ["-", "-"], { input: pdf, encoding: "utf8" });
    expect(printed).toContain("SYN-EDITED-NARRATIVE");
    expect(printed).not.toContain(marker);
    await preview.getByRole("button", { name: "إغلاق", exact: true }).click();
    await button("إلغاء الكل").click();
    await page.getByRole("checkbox", { name: "الفحص السريري", exact: true }).check();
    const [file] = await Promise.all([page.waitForEvent("download"), button("تصدير عرض حالة (.pptx)").click()]);
    const xml = execFileSync("unzip", ["-p", (await file.path())!, "ppt/slides/slide*.xml"], { encoding: "utf8" });
    expect(xml).toContain(marker);
    expect(xml).not.toContain("SYN-EDITED-NARRATIVE");
    expect(xml).not.toContain("عرض حالة تقويم الأسنان");
    await button("الترتيب القياسي").click();
    await switcher(page).selectOption(String(a));
    await expect.poll(() => report.inputValue()).not.toContain(marker);
    expect(await page.getByRole("button", { name: /التشخيص وخطة العلاج ·/ }).count()).toBe(0);
  } finally { await page.context().close(); }
}, 90_000);

it("reopens a plan and retention protocol and exports only the selected retention details", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  page.setDefaultTimeout(12_000);
  const nav = page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" });
  const tab = (name: string) => nav.getByRole("button", { name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const duration = page.getByText("المدة التقديرية (بالأشهر)", { exact: true }).locator("../input");
  const upper = page.getByText("المثبت العلوي (Upper Arch)", { exact: true }).locator("../input");
  const wear = page.getByText("تعليمات الارتداء والعناية", { exact: true }).locator("../textarea");
  const report = page.getByLabel("نص التقرير السريري");
  try {
    await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
    await tab("خطة العلاج والأجهزة").click();
    await savedEdit(page, patient, b, () => duration.fill("19"));
    await page.getByPlaceholder("الهدف العلاجي الجديد...").fill("SYN-OBJECTIVE");
    await page.getByPlaceholder("الإجراء المخطط...").fill("SYN-PROCEDURE");
    await savedEdit(page, patient, b, () => button("ربط هدف جديد").click());
    await tab("التثبيت").click();
    await savedEdit(page, patient, b, () => upper.fill("SYN-UPPER-RET"));
    await savedEdit(page, patient, b, () => wear.fill("SYN-WEAR-NIGHT"));
    await page.reload();
    await tab("خطة العلاج والأجهزة").click();
    expect(await duration.inputValue()).toBe("19");
    await tab("التثبيت").click();
    expect(await wear.inputValue()).toBe("SYN-WEAR-NIGHT");
    await tab("التقارير والطباعة").click();
    expect(await report.inputValue()).toContain("19");
    expect(await report.inputValue()).toContain("مسودة للمراجعة");
    expect(await report.inputValue()).toContain("SYN-OBJECTIVE · SYN-PROCEDURE");
    await button("معاينة الطباعة / PDF").click();
    const preview = page.getByRole("dialog", { name: "معاينة الطباعة", exact: true });
    await preview.locator("ol li").filter({ hasText: "SYN-OBJECTIVE · SYN-PROCEDURE" }).waitFor();
    const printed = execFileSync("pdftotext", ["-", "-"], { input: await page.pdf({ format: "A4" }), encoding: "utf8" });
    expect(printed).toContain("SYN-PROCEDURE");
    await preview.getByRole("button", { name: "إغلاق", exact: true }).click();
    await button("إنهاء العلاج والتثبيت").click();
    expect(await report.inputValue()).toContain("SYN-WEAR-NIGHT");
    expect(await report.inputValue()).toContain("SYN-UPPER-RET");
    await button("إلغاء الكل").click();
    await page.getByRole("checkbox", { name: "التثبيت", exact: true }).check();
    const [file] = await Promise.all([page.waitForEvent("download"), button("تصدير عرض حالة (.pptx)").click()]);
    const xml = execFileSync("unzip", ["-p", (await file.path())!, "ppt/slides/slide*.xml"], { encoding: "utf8" });
    expect(xml).toContain("SYN-WEAR-NIGHT");
    expect(xml).toContain("SYN-UPPER-RET");
    expect(xml).not.toContain("خطة العلاج المعتمدة");
    expect(xml).not.toContain("SYN-PROCEDURE");
    await tab("خطة العلاج والأجهزة").click();
    const signed = await savedEdit(page, patient, b, () => button("اعتماد وحفظ نسخة الخطة").click());
    expect(signed.treatmentPlan.approvedAt).toBeTruthy();
    await page.reload();
    await tab("التقارير والطباعة").click();
    const [approved] = await Promise.all([page.waitForEvent("download"), button("تصدير عرض حالة (.pptx)").click()]);
    const signedXml = execFileSync("unzip", ["-p", (await approved.path())!, "ppt/slides/slide*.xml"], { encoding: "utf8" });
    expect(signedXml).toContain("SYN-OBJECTIVE");
    expect(signedXml).toContain("SYN-PROCEDURE");
    expect(signedXml).toContain("خطة العلاج المعتمدة");
  } finally { await page.context().close(); }
}, 90_000);

it("binds the saved FDI chart to the chosen panorama and keeps the masked export gate closed", async () => {
  const { patient, a, b } = await patientCases(), page = await doctorPage();
  page.setDefaultTimeout(12000);
  const sections = page.getByRole("navigation", { name: "أقسام وحدة تقويم الأسنان" });
  const tab = (name: string) => sections.getByRole("button", { name, exact:true });
  const exportButton = page.getByRole("button", {name:"تصدير عرض حالة (.pptx)"});
  const printButton = page.getByRole("button", {name:"معاينة الشرائح / PDF"});
  try {
    const png = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 300; c.height = 120;
      c.getContext("2d")!.fillRect(0,0,300,120);
      return c.toDataURL().split(",")[1];
    });
    for (const id of [a,b]) {
      const response = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
        headers: { Origin: baseUrl }, multipart: {
          file: { name: "synthetic-opg.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") },
          title: id === b ? "SYN-OPG" : "SYN-OTHER", kind: "xray", photoStage: "initial",
          photoView: "panoramic", orthoCaseId: String(id),
        },
      });
      expect(response.status(), await response.text()).toBe(201);
    }
    await page.goto(`${baseUrl}/patients/${patient}?tab=treatment&sub=ortho`);
    await tab("الفحص").click();
    await page.getByTitle(/^FDI #16 /).click();
    await savedEdit(page,patient,b,() => page.getByRole("button", {name:"ترميم / حشوة",exact:true}).click());
    await page.reload();
    await tab("التقارير والطباعة").click();
    await page.getByRole("img", {name:"SYN-OPG"}).waitFor();
    const mask = page.getByRole("checkbox", { name:/إخفاء اسم المريض/ });
    await mask.check();
    expect(await exportButton.isDisabled()).toBe(true);
    expect(await printButton.isDisabled()).toBe(true);
    await mask.uncheck();
    const [file] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
    const xml = execFileSync("unzip", ["-p", (await file.path())!, "ppt/slides/slide*.xml"], {encoding:"utf8"});
    expect(xml).toContain("SYN-OPG");
    expect(xml).not.toContain("SYN-OTHER");
    expect(xml).toContain("16 · ترميم");
    expect(xml).not.toContain("17 · موجود");
    await printButton.click();
    const dialog = page.getByRole("dialog", {name:"معاينة الطباعة"});
    await dialog.getByText("16 · ترميم", {exact:true}).waitFor();
    await dialog.getByRole("img", {name:"SYN-OPG"}).waitFor();
    const pdf = execFileSync("pdftotext", ["-", "-"], { input: await page.pdf({format:"A4"}), encoding:"utf8" });
    expect(pdf).toContain("FDI");
    expect(pdf).toContain("SYN-OPG");
    expect(pdf).not.toContain("SYN-OTHER");
  } finally { await page.context().close(); }
}, 90_000);

it("prints the reviewed nasolabial method and excludes pending Col from PDF and JPEG", async () => {
  const { patient, b } = await patientCases(), page = await doctorPage();
  try {
    await page.goto(patientUrl(patient, "media"));
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 240;
      canvas.height = 160;
      canvas.getContext("2d")!.fillRect(0, 0, 240, 160);
      return canvas.toDataURL().split(",")[1];
    });
    const response = await page.request.post(`${baseUrl}/api/patients/${patient}/documents`, {
      headers: { Origin: baseUrl },
      multipart: { file: { name: "synthetic-nasal.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") },
        kind: "xray", title: "Synthetic profile", orthoCaseId: String(b), photoStage: "initial", photoView: "lateral_ceph" },
    });
    expect(response.status(), await response.text()).toBe(201);
    await page.goto(patientUrl(patient, "analysis"));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const raster = page.getByTestId("mini-ceph-raster");
    await expect.poll(() => button("معايرة نقطتين").isEnabled()).toBe(true);
    const mark = async (key: string, x: number, y: number) => {
      await button(key).click();
      await raster.evaluate((el, [x, y]) => {
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0,
          clientX: r.left + r.width * x / 240, clientY: r.top + r.height * y / 160 }));
      }, [x, y]);
    };
    const jpeg = async () => {
      const [file] = await Promise.all([page.waitForEvent("download"), button("تصدير صورة").click()]);
      return (await import("node:fs")).readFileSync((await file.path())!);
    };
    const checkPrint = async (col: boolean) => {
      const method = col ? "Col–Sn–Ls" : "Pn–Sn–Ls";
      await page.locator("dt").filter({ hasText: method }).waitFor();
      await page.getByTestId("mini-ceph-print-btn").click();
      const dialog = page.locator("#ortho-ceph-print");
      await dialog.locator("img").evaluate(img => (img as HTMLImageElement).decode());
      const row = dialog.locator("tbody tr").filter({ hasText: method });
      expect(await row.locator("td").nth(1).innerText()).toBe(col ? "112.8°" : "145.4°");
      expect(await row.locator("td").nth(2).innerText()).toBe(col ? "95° – 110°" : "—");
      expect(await dialog.locator("svg text").filter({ hasText: /^Col$/ }).count()).toBe(col ? 1 : 0);
      const pdfText = execFileSync("pdftotext", ["-layout", "-", "-"], { input: await page.pdf(), encoding: "utf8" });
      expect(pdfText).toContain(method);
      expect(pdfText).toContain(col ? "112.8°" : "145.4°");
      await dialog.getByRole("button", { name: "إغلاق" }).click();
    };
    await mark("Sn", 100, 90);
    await mark("Ls", 110, 130);
    await mark("Pn", 130, 10);
    const original = await jpeg();
    await page.getByTestId("mini-ceph-suggest-btn").click();
    await raster.locator('[data-landmark="Col"]').waitFor();
    expect(await button("حفظ مسودة السيفالو").isDisabled()).toBe(true);
    expect((await jpeg()).equals(original)).toBe(true);
    await checkPrint(false);
    await page.getByTestId("mini-ceph-discard-suggested-btn").click();
    await mark("Col", 140, 60);
    await button("حفظ مسودة السيفالو").click();
    await page.getByText("حُفظت مسودة الرسم والقياسات في هذه الحالة.").waitFor();
    await page.reload();
    await button("فتح مسودة 1").waitFor();
    await checkPrint(true);
    expect((await jpeg()).equals(original)).toBe(false);
  } finally { await page.context().close(); }
}, 90_000);
