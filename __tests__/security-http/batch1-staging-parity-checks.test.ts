import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authedGet, authedMutation, baseUrl, harness } from "./_server";

let db: Client;
let browser: Browser;
let h: Awaited<ReturnType<typeof harness>>;

beforeAll(async () => {
  h = await harness();
  const target = new URL(h.seeded.dbUrl);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(target.hostname);
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    headless: true,
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await db?.end();
});

it("keeps device backup restore restricted to a verified owner", async () => {
  const unauthGet = await fetch(`${baseUrl}/api/settings/backup/device-restore`);
  expect(unauthGet.status).toBe(401);

  const unauthPost = await fetch(`${baseUrl}/api/settings/backup/device-restore`, {
    method: "POST",
    headers: {
      Origin: baseUrl,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
      "x-aqlan-restore-action": "start",
    },
    body: JSON.stringify({ bytes: 1024 }),
  });
  expect([401, 403]).toContain(unauthPost.status);

  // Non-owner admin and all other staff roles must be denied
  for (const session of [
    h.sessions.admin,
    h.sessions.doctorA,
    h.sessions.reception,
    h.sessions.cashier,
    h.sessions.accountant,
  ]) {
    const getRes = await authedGet("/api/settings/backup/device-restore", session);
    expect([401, 403]).toContain(getRes.status);

    const postRes = await fetch(`${baseUrl}/api/settings/backup/device-restore`, {
      method: "POST",
      headers: {
        Cookie: session.cookie,
        Origin: baseUrl,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
        "x-aqlan-restore-action": "start",
      },
      body: JSON.stringify({ bytes: 1024 }),
    });
    expect([401, 403]).toContain(postRes.status);
  }
});

it("enforces radiology role boundaries and idempotent non-duplicating issuance", async () => {
  const patientId = h.seeded.patientAId;
  const path = `/api/patients/${patientId}/radiology`;

  for (const session of [h.sessions.reception, h.sessions.cashier, h.sessions.accountant]) {
    expect((await authedGet(path, session)).status).toBe(403);
    expect(
      (
        await authedMutation(
          path,
          session,
          "POST",
          JSON.stringify({ center: "مركز محظور", study: "OPG", requestKey: randomUUID() }),
        )
      ).status,
    ).toBe(403);
  }

  const getDoc = await authedGet(path, h.sessions.doctorA);
  expect(getDoc.status).toBe(200);
  const docMeta = (await getDoc.json()) as { canIssue: boolean };
  expect(docMeta.canIssue).toBe(true);

  const requestKey = randomUUID();
  const payload = JSON.stringify({
    center: "مركز الأشعة التجريبي",
    study: "OPG Synthetic Verification",
    requestKey,
  });

  try {
    const firstRes = await authedMutation(path, h.sessions.doctorA, "POST", payload);
    expect(firstRes.status).toBe(201);
    const firstOrder = (await firstRes.json()) as { id: number; doctorName: string };
    expect(firstOrder.id).toBeGreaterThan(0);

    // Exact replay returns the same order ID without creating a duplicate row
    const replayRes = await authedMutation(path, h.sessions.doctorA, "POST", payload);
    expect(replayRes.status).toBe(201);
    const replayOrder = (await replayRes.json()) as { id: number };
    expect(replayOrder.id).toBe(firstOrder.id);

    const countRow = (
      await db.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM radiology_requests WHERE patient_id=$1 AND request_key=$2::uuid",
        [patientId, requestKey],
      )
    ).rows[0];
    expect(countRow.n).toBe("1");

    // Reusing the same requestKey with a different study is refused with 409
    const conflictRes = await authedMutation(
      path,
      h.sessions.doctorA,
      "POST",
      JSON.stringify({
        center: "مركز الأشعة التجريبي",
        study: "CBCT Conflicting Study",
        requestKey,
      }),
    );
    expect(conflictRes.status).toBe(409);

    const countAfterConflict = (
      await db.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM radiology_requests WHERE patient_id=$1 AND request_key=$2::uuid",
        [patientId, requestKey],
      )
    ).rows[0];
    expect(countAfterConflict.n).toBe("1");
  } finally {
    await db.query("DELETE FROM radiology_requests WHERE request_key=$1::uuid", [requestKey]);
  }
});

it("preserves historical prescribing doctor name on reprint and keeps legacy NULL prescriptions truthful", async () => {
  const patientId = h.seeded.patientAId;
  const party = (
    await db.query<{ id: number }>(
      "INSERT INTO parties (name, kind, is_active) VALUES ('د. تاريخي محفوظ', 'doctor', true) RETURNING id",
    )
  ).rows[0];
  const items = JSON.stringify([
    { name: "Paracetamol 500mg", dose: "1 tab", freq: "BID", duration: "3 days", qty: "6" },
  ]);
  let snapshotRxId = 0;
  let legacyRxId = 0;

  try {
    snapshotRxId = (
      await db.query<{ id: number }>(
        `INSERT INTO prescriptions
           (patient_id, diagnosis, notes, instructions_lang, items, created_by, doctor_party_id, prescribing_doctor_name)
         VALUES ($1, 'وصفة بلقطة تاريخية', '', 'ar', $2::jsonb, 'secadmin', $3, 'د. تاريخي محفوظ')
         RETURNING id`,
        [patientId, items, party.id],
      )
    ).rows[0].id;

    legacyRxId = (
      await db.query<{ id: number }>(
        `INSERT INTO prescriptions
           (patient_id, diagnosis, notes, instructions_lang, items, created_by, doctor_party_id, prescribing_doctor_name)
         VALUES ($1, 'وصفة قديمة بلا لقطة', '', 'ar', $2::jsonb, 'secadmin', $3, NULL)
         RETURNING id`,
        [patientId, items, party.id],
      )
    ).rows[0].id;

    // Rename the doctor party after issuance
    await db.query("UPDATE parties SET name='د. اسم محدث لاحقا' WHERE id=$1", [party.id]);

    const snapshotRes = await authedGet(
      `/print/prescription/${patientId}?rx=${snapshotRxId}`,
      h.sessions.admin,
    );
    expect(snapshotRes.status).toBe(200);
    const snapshotHtml = await snapshotRes.text();
    expect(snapshotHtml).toContain("د. تاريخي محفوظ");
    expect(snapshotHtml).not.toContain("د. اسم محدث لاحقا");

    const legacyRes = await authedGet(
      `/print/prescription/${patientId}?rx=${legacyRxId}`,
      h.sessions.admin,
    );
    expect(legacyRes.status).toBe(200);
    const legacyHtml = await legacyRes.text();
    expect(legacyHtml).toContain("اسم الطبيب غير موثق في الوصفة المحفوظة");
  } finally {
    const ids = [snapshotRxId, legacyRxId].filter((id) => id > 0);
    if (ids.length) {
      await db.query("DELETE FROM prescriptions WHERE id = ANY($1::int[])", [ids]);
    }
    await db.query("DELETE FROM parties WHERE id=$1", [party.id]);
  }
});

it("keeps the Staging staff permissions panel accessible in Chromium without errors", async () => {
  const context = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
  const [name, ...value] = h.sessions.admin.cookie.split("=");
  await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/settings/users`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "الطاقم والصلاحيات" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "الأذونات التفصيلية" }).first().waitFor({ state: "visible" });
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
