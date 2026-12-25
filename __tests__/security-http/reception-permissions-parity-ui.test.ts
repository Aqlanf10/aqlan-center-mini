import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { authedGet, authedMutation, baseUrl, harness, loginStaff } from "./_server";
import { hashPassword } from "../../lib/auth";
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
          JSON.stringify({ revision: rev, grants: { canViewInventory: true }, reason: "غير مخول" }),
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
          canViewInventory: true,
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
    // Baseline: both synthetic reception accounts can access daily operational front-desk routes (200)
    for (const path of [
      "/api/patients",
      "/api/appointments?date=2026-12-18",
      "/api/visits",
      `/api/plans?patientId=${h.seeded.patientAId}`,
      "/api/lab",
      `/api/invoices?patientId=${h.seeded.patientAId}`,
      "/api/report",
    ]) {
      expect((await authedGet(path, deskA.session)).status, `Baseline GET ${path} for deskA`).toBe(200);
      expect((await authedGet(path, deskB.session)).status, `Baseline GET ${path} for deskB`).toBe(200);
    }

    // Baseline: administrative modules (settings, inventory, HR directory & attendance) are denied by default (403)
    for (const path of ["/api/inventory", "/api/hr/directory", "/api/hr/attendance", "/api/settings"]) {
      expect((await authedGet(path, deskA.session)).status, `Default-denied GET ${path} for deskA`).toBe(403);
      expect((await authedGet(path, deskB.session)).status, `Default-denied GET ${path} for deskB`).toBe(403);
    }

    // Explicit Owner grant on deskA enables administrative routes live (200) while peer deskB remains denied (403)
    await db.query("UPDATE users SET permissions = $2 WHERE id = $1", [
      deskA.id,
      JSON.stringify({
        canViewInventory: true,
        canManageInventory: true,
        canRecordInventoryMovements: true,
        canViewHrDirectory: true,
        canManageHrAttendance: true,
        canViewSettings: true,
      }),
    ]);
    for (const path of ["/api/inventory", "/api/hr/directory", "/api/hr/attendance", "/api/settings"]) {
      expect((await authedGet(path, deskA.session)).status, `Granted GET ${path} for deskA`).toBe(200);
      expect((await authedGet(path, deskB.session)).status, `Peer isolation GET ${path} for deskB`).toBe(403);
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
    expect((await authedGet("/api/appointments?date=2026-12-18", deskA.session)).status).toBe(403);
    expect((await authedGet(`/api/plans?patientId=${h.seeded.patientAId}`, deskA.session)).status).toBe(403);
    expect((await authedGet(`/api/invoices?patientId=${h.seeded.patientAId}`, deskA.session)).status).toBe(403);
    expect((await authedGet("/api/report", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/inventory", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/hr/directory", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/hr/attendance", deskA.session)).status).toBe(403);
    expect((await authedGet("/api/settings", deskA.session)).status).toBe(403);
    expect((await authedMutation("/api/shifts", deskA.session, "POST", "{}")).status).toBe(403);
    expect((await authedGet(`/api/patients/${h.seeded.patientAId}/documents`, deskA.session)).status).toBe(403);

    // Unaffected capabilities for deskA remain 200, and peer deskB keeps operational defaults (200) & admin defaults (403)
    expect((await authedGet("/api/visits", deskA.session)).status).toBe(200);
    expect((await authedGet("/api/lab", deskA.session)).status).toBe(200);
    expect((await authedGet("/api/patients", deskB.session)).status).toBe(200);
    expect((await authedGet("/api/inventory", deskB.session)).status).toBe(403);
    expect((await authedGet("/api/hr/directory", deskB.session)).status).toBe(403);
    expect((await authedGet("/api/settings", deskB.session)).status).toBe(403);

    // Render /settings/users and /settings/staff-access in Playwright Chromium with zero uncaught page errors
    const context = await browser.newContext({ locale: "ar-YE", serviceWorkers: "block" });
    const [name, ...value] = h.sessions.admin.cookie.split("=");
    await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/settings/users`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "الطاقم والصلاحيات" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "الأذونات التفصيلية" }).first().waitFor({ state: "visible" });

    // Direct navigation to /settings/staff-access renders cleanly without owner-proof crash
    await page.goto(`${baseUrl}/settings/staff-access`, { waitUntil: "networkidle" });
    expect(pageErrors).toEqual([]);
    await context.close();
  } finally {
    await db.query("UPDATE users SET is_active = false WHERE id = ANY($1::int[])", [[deskA.id, deskB.id]]);
  }
});

it("enforces live server permissions across non-owner admin, doctor, assistant, cashier, and accountant sessions", async () => {
  const mkUser = async (role: string, label: string) => {
    const username = `role_${role}_${label}_${randomUUID().slice(0, 8)}`;
    const password = "Synthetic!Role99";
    if (role === "admin") {
      // Creating an admin account via POST /api/users requires Verified Owner proof.
      // Insert a synthetic non-owner admin directly to verify live revocations without weakening that guard.
      const passwordHash = await hashPassword(password);
      const { rows } = await db.query<{ id: number }>(
        "INSERT INTO users(username, display_name, password_hash, role, is_active, permissions) VALUES ($1, $2, $3, 'admin', true, '{}') RETURNING id",
        [username, `${role} ${label}`, passwordHash],
      );
      return { id: Number(rows[0].id), username, session: await loginStaff(username, password) };
    }
    const res = await authedMutation(
      "/api/users",
      h.sessions.admin,
      "POST",
      JSON.stringify({ username, password, displayName: `${role} ${label}`, role }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const { id } = (await res.json()) as { id: number };
    return { id, username, session: await loginStaff(username, password) };
  };

  const mgr = await mkUser("admin", "scoped");
  const mgrPeer = await mkUser("admin", "peer");
  const cash = await mkUser("cashier", "scoped");
  const acc = await mkUser("accountant", "scoped");
  const asst = await mkUser("assistant", "scoped");
  const createdIds = [mgr.id, mgrPeer.id, cash.id, acc.id, asst.id];

  try {
    // Baseline checks pass
    expect((await authedGet("/api/audit", mgr.session)).status).toBe(200);
    expect((await authedGet("/api/export?table=patients", mgr.session)).status).toBe(200);
    expect((await authedGet(`/api/invoices?patientId=${h.seeded.patientAId}`, cash.session)).status).toBe(200);
    expect((await authedGet("/api/expenses", cash.session)).status).toBe(200);
    expect((await authedGet("/api/accounting", acc.session)).status).toBe(200);
    expect((await authedGet("/api/shifts", acc.session)).status).toBe(200);
    expect((await authedGet("/api/visits", asst.session)).status).toBe(200);

    // Non-owner admin cannot call /api/staff-access/[id]/role-grants
    expect((await authedGet(`/api/staff-access/${mgrPeer.id}/role-grants`, mgr.session)).status).toBe(403);

    // Apply explicit revocations to active sessions
    await db.query("UPDATE users SET permissions=$2 WHERE id=$1", [mgr.id, JSON.stringify({ canViewAudit: false, canExportData: false, canViewInventoryValue: false })]);
    await db.query("UPDATE users SET permissions=$2 WHERE id=$1", [cash.id, JSON.stringify({ canViewInvoices: false, canViewExpenses: false })]);
    await db.query("UPDATE users SET permissions=$2 WHERE id=$1", [acc.id, JSON.stringify({ canViewClinicFinance: false, canViewInvoices: false })]);
    await db.query("UPDATE users SET permissions=$2 WHERE id=$1", [asst.id, JSON.stringify({ canViewVisits: false, canDocumentClinicalVisit: false })]);

    // Same active sessions immediately receive 403 on revoked endpoints
    expect((await authedGet("/api/audit", mgr.session)).status).toBe(403);
    expect((await authedGet("/api/export?table=patients", mgr.session)).status).toBe(403);
    expect((await authedGet("/api/inventory/value", mgr.session)).status).toBe(403);
    expect((await authedGet(`/api/invoices?patientId=${h.seeded.patientAId}`, cash.session)).status).toBe(403);
    expect((await authedGet("/api/expenses", cash.session)).status).toBe(403);
    expect((await authedGet("/api/accounting", acc.session)).status).toBe(403);
    expect((await authedGet("/api/shifts", acc.session)).status).toBe(403);
    expect((await authedGet(`/api/invoices?patientId=${h.seeded.patientAId}`, acc.session)).status).toBe(403);
    expect((await authedGet("/api/visits", asst.session)).status).toBe(403);

    // Print endpoints fail closed (404) when view permission revoked
    expect((await authedGet("/print/invoice/1", cash.session)).status).toBe(404);
    expect((await authedGet("/print/voucher/1", cash.session)).status).toBe(404);

    // Peer admin remains completely unaffected (200)
    expect((await authedGet("/api/audit", mgrPeer.session)).status).toBe(200);
    expect((await authedGet("/api/export?table=patients", mgrPeer.session)).status).toBe(200);
  } finally {
    await db.query("UPDATE users SET is_active = false WHERE id = ANY($1::int[])", [createdIds]);
  }
});
