import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { createSessionToken, sessionCredentialVersion, sessionPermissionVersion, type SessionPayload } from "../../lib/auth";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
const jar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: jar.token }) }),
  headers: async () => new Headers(),
}));
let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let db: typeof import("../../lib/db");
let store: typeof import("../../lib/staff-access-store");
let patients: typeof import("../../app/api/patients/route");
let appointments: typeof import("../../app/api/appointments/route");
let owner: SessionPayload, cashier: SessionPayload, assistant: SessionPayload;
const sign = (u: SessionPayload) => {
  jar.token = createSessionToken(u);
};
const form = (path: string, body: Record<string, unknown>) =>
  new Request("http://fixture.local" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const register = (body: Record<string, unknown>) => patients.POST(form("/api/patients", body));
const book = (body: Record<string, unknown>) => appointments.POST(form("/api/appointments", body));
const edit = async (id: number, grants: Record<string, boolean>) => {
  const view = await store.staffAccessTarget(owner, id);
  await store.updateStaffAccess(owner, id, { expectedRevision: view.revision, grants });
};
beforeAll(async () => {
  fixture = await openBackupTimestampFixture({ ...process.env });
  vi.stubEnv("DATABASE_URL", fixture.source.options.connectionString!);
  vi.stubEnv("DB_POOL_MAX", "7");
  vi.stubEnv("SKIP_SEED", "false");
  vi.stubEnv("SESSION_SECRET", "staff-intake-synthetic-server-session-credential");
  db = await import("../../lib/db");
  await db.resetPoolForTesting();
  await db.ensureSchema();
  store = await import("../../lib/staff-access-store");
  patients = await import("../../app/api/patients/route");
  appointments = await import("../../app/api/appointments/route");
  const { rows } = await fixture.source.query(
    `INSERT INTO users(username,display_name,password_hash,role) VALUES ('intake-owner','Owner','synthetic','admin'),('intake-cashier','Cashier','synthetic','cashier'),('intake-assistant','Assistant','synthetic','assistant') RETURNING *`,
  );
  [owner, cashier, assistant] = rows.map((row) => ({
    userId: row.id,
    role: row.role,
    username: row.username,
    credentialVersion: sessionCredentialVersion(row.password_hash),
    expiresAt: Date.now() + 3600000,
    ...(row.role === "cashier" ? { permissionVersion: sessionPermissionVersion(row.role, undefined) } : {}),
  }));
  const {
    rows: [{ value }],
  } = await fixture.source.query(
    `SELECT encode(sha256(convert_to(id::text||':'||username||':'||(extract(epoch from created_at)*1000000)::bigint::text,'UTF8')),'hex') AS value FROM users WHERE id=$1`,
    [owner.userId],
  );
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", String(owner.userId));
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", value);
});
afterAll(async () => {
  try {
    await db?.resetPoolForTesting();
    await fixture?.close();
  } finally {
    vi.unstubAllEnvs();
  }
});
it("admits a basic individual intake grant, masks duplicate data and closes booking and registration on revocation", async () => {
  sign(cashier);
  const identity = { fullName: "Synthetic Intake Patient", phone: "771234875" };
  expect((await register(identity)).status).toBe(403);
  await edit(cashier.userId, { "patients.create": true });
  expect((await register({ ...identity, medicalAlert: "private-canary" })).status).toBe(403);
  expect((await register({ ...identity, openingBalance: { amount: 1500 } })).status).toBe(403);
  const saved = await register(identity);
  expect(saved.status).toBe(201);
  const patient = await saved.json();
  expect(Object.keys(patient).sort()).toEqual(["fullName", "id", "patientNumber", "phone"]);
  const duplicate = await register(identity);
  expect(duplicate.status).toBe(409);
  expect(Object.keys(await duplicate.json()).sort()).toEqual(["code", "message"]);
  const request = { patientNumber: patient.patientNumber, date: "2027-03-01", time: "10:00" };
  expect((await book(request)).status).toBe(403);
  await edit(cashier.userId, { "appointments.create": true });
  expect((await book({ ...request, overrideReason: "not authorized" })).status).toBe(403);
  const booked = await book(request);
  const receipt = await booked.json();
  expect(booked.status, JSON.stringify(receipt)).toBe(201);
  expect(Object.keys(receipt).sort()).toEqual(["date", "id", "time"]);
  await edit(assistant.userId, { "appointments.create": true });
  sign(assistant);
  expect((await book({ ...request, time: "11:00" })).status).toBe(403);
  await edit(cashier.userId, { "patients.create": false, "appointments.create": false });
  sign(cashier);
  expect((await register(identity)).status).toBe(403);
  expect((await book({ ...request, time: "11:00" })).status).toBe(403);
  expect(
    (await fixture.source.query("SELECT count(*)::int AS n FROM appointments WHERE patient_id=$1", [patient.id])).rows[0].n,
  ).toBe(1);
});

it.each(["patients.create", "appointments.create"] as const)(
  "locks the live %s account grant after a wait on its domain lock",
  async (action) => {
    sign(cashier);
    await edit(cashier.userId, { [action]: true });
    const date = "2027-03-03";
    const patient = (await fixture.source.query("SELECT id FROM patients ORDER BY id LIMIT 1")).rows[0];
    const sql = action === "patients.create" ? "SELECT count(*) FROM patients" : "SELECT count(*) FROM appointments";
    const before = (await fixture.source.query(sql)).rows;
    const blocker = await fixture.source.connect();
    let pending: Promise<Response> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        action === "patients.create" ? "patient_import" : `appointments-day:${date}`,
      ]);
      const {
        rows: [{ pid }],
      } = await blocker.query("SELECT pg_backend_pid() AS pid");
      pending =
        action === "patients.create"
          ? register({ fullName: "Synthetic blocked registrant", phone: "771243678" })
          : book({ patientId: patient.id, date, time: "10:00" });
      await expect
        .poll(
          async () =>
            (
              await db
                .getPool()
                .query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])
            ).rows[0].waiting,
        )
        .toBe(true);
      await edit(cashier.userId, { [action]: false });
      await blocker.query("COMMIT");
      expect((await pending).status).toBe(403);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await pending;
    }
    expect((await fixture.source.query(sql)).rows).toEqual(before);
  },
);
