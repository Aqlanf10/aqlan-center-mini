import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authedGet, authedMutation, baseUrl, harness, loginStaff } from "./_server";
import { receptionPermissionRevision } from "../../lib/reception-permissions-revision";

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

async function createSyntheticReceptionUser(label: string) {
  const username = `rec_parity_${label}_${randomUUID().slice(0, 8)}`;
  const password = "Synthetic!Rec99";
  const created = await authedMutation(
    "/api/users",
    h.sessions.admin,
    "POST",
    JSON.stringify({ username, password, displayName: `استقبال ${label}`, role: "reception" }),
  );
  expect(created.status, await created.clone().text()).toBe(201);
  const { id } = (await created.json()) as { id: number };
  const session = await loginStaff(username, password);
  return { id, username, session };
}

it("denies non-owner admins on /api/staff-access and central-only keys on legacy /api/users/[id]", async () => {
  const desk = await createSyntheticReceptionUser("owner_only");
  try {
    const rev = receptionPermissionRevision({
      id: desk.id,
      role: "reception",
      is_active: true,
      permissions: null,
    })!;

    // Non-owner admin (h.sessions.admin without owner-proof authority) is denied 403 on central panel APIs
    expect((await authedGet(`/api/staff-access/${desk.id}`, h.sessions.admin)).status).toBe(403);
    expect((await authedGet(`/api/staff-access/${desk.id}?view=audit`, h.sessions.admin)).status).toBe(403);
    expect(
      (
        await authedMutation(
          `/api/staff-access/${desk.id}`,
          h.sessions.admin,
          "PATCH",
          JSON.stringify({ revision: rev, grants: { canViewInventory: false }, reason: "غير مخول" }),
        )
      ).status,
    ).toBe(403);

    // Non-owner admin cannot sneak central-only permissions through legacy /api/users/[id]
    const legacyBypass = await authedMutation(
      `/api/users/${desk.id}`,
      h.sessions.admin,
      "PATCH",
      JSON.stringify({
        receptionPermissionRevision: rev,
        permissions: {
          canCollectPayments: false,
          canPrintOwnReceipts: false,
          canUseAiChat: false,
          canCancelMistakenInvoices: false,
          canViewInventory: false,
        },
      }),
    );
    expect(legacyBypass.status).toBe(403);
  } finally {
    await db.query("UPDATE users SET is_active = false WHERE id = $1", [desk.id]);
  }
});

it("enforces all newly toggled Reception module permissions live on active HTTP sessions and renders Chromium settings cleanly", async () => {
  const deskA = await createSyntheticReceptionUser("enforce_a");
  const deskB = await createSyntheticReceptionUser("enforce_b");
  const pageErrors: string[] = [];

  try {
    // Baseline: both synthetic reception accounts can access default opt-out routes
    for (const path of [
      "/api/patients",
      "/api/appointments",
      "/api/visits",
      "/api/plans",
      "/api/lab",
      `/api/invoices?patientId=${h.seeded.patientAId}`,
      "/api/report",
      "/api/inventory",
      "/api/hr/directory",
      "/api/hr/attendance",
      "/api/settings",
    ]) {
      expect((await authedGet(path, deskA.session)).status, `Baseline GET ${path} for deskA`).toBe(200);
      expect((await authedGet(path, deskB.session)).status, `Baseline GET ${path} for deskB`).toBe(200);
    }

    // Revoke selected multi-module permissions for deskA (keeping deskB untouched & keeping visits/lab untouched)
    // Also set canViewXrays: true directly to prove clinical media stays hard-blocked on server.
    await db.query("UPDATE users SET permissions = $2 WHERE id = $1", [
      deskA.id,
      JSON.stringify({
        canViewPatients: false,
        canViewAppointments: false,
        canViewPlans: false,
        canViewInvoices: false,
        canCreateInvoices: false,
        canViewOperationalReports: false,
        canViewInventory: false,
        canManageInventory: false,
        canRecordInventoryMovements: false,
        canViewHrDirectory: false,
        canManageHrAttendance: false,
        canViewSettings: false,
        canOperateShift: false,
        canViewXrays: true,
      }),
    ]);

    // Same open deskA HTTP session is immediately denied (403) on every revoked route
    expect((await authedGet("/api/patients", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/appointments", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/plans", deskA.session)).status).toBe(403);
    expect((await authedGet(`/api/invoices?patientId=${h.seeded.patientAId}`, deskA.session)).status).toBe(403);
    expect((await authedGet("/api/report", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/inventory", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/hr/directory", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/hr/attendance", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/settings", deskA.session)).status).toBe(403);
    expect((await authedMutation("/api/shifts", deskA.session, "POST", "{}")).status).toBe(403);
    expect((await authedGet(`/api/patients/${h.seeded.patientAId}/documents`, deskA.session)).status).toBe(403);

    // Unaffected capabilities for deskA remain 200, and peer deskB remains 200 everywhere
    expect((await authedGet("/api/visits", deskA.session)).status).toBe(200);
    expect((await authedGet("/api/lab", deskA.session)).status).toBe(200);
    expect((await authedGet("/api/patients", deskB.session)).status).toBe(200);
    expect((await authedGet("/api/inventory", deskB.session)).status).toBe(200);
    expect((await authedGet("/api/hr/directory", deskB.session)).status).toBe(200);

    // Render /settings/users and /settings/staff-access in Playwright Chromium with zero uncaught page errors
    const context = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
    const [name, ...value] = h.sessions.admin.cookie.split("=");
    await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/settings/users`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "صلاحيات الطاقم" }).first().waitFor({ state: "visible" });

    // Direct navigation to /settings/staff-access renders cleanly without owner-proof crash
    await page.goto(`${baseUrl}/settings/staff-access`, { waitUntil: "networkidle" });
    expect(pageErrors).toEqual([]);
    await context.close();
  } finally {
    await db.query("UPDATE users SET is_active = false WHERE id = ANY($1::int[])", [[deskA.id, deskB.id]]);
  }
});
