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
const form = (path: string, body: Record<string, unknown>, key?: string) =>
  new Request("http://fixture.local" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: JSON.stringify(body),
  });
const register = (body: Record<string, unknown>, key?: string) => patients.POST(form("/api/patients", body, key));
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
  const saved = await register(identity, "synthetic-intake-key");
  expect(saved.status).toBe(201);
  const patient = await saved.json();
  expect(await (await register(identity, "synthetic-intake-key")).json()).toEqual(patient);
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
  expect((await register(identity, "synthetic-intake-key")).status).toBe(403);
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

it("keeps the released doctor booking entry point for a first appointment on a known patient id", async () => {
  const {
    rows: [doctorParty],
  } = await fixture.source.query(
    "INSERT INTO parties(name,kind) VALUES('Synthetic intake clinician','doctor') RETURNING id",
  );
  const {
    rows: [doctor],
  } = await fixture.source.query(
    "INSERT INTO users(username,display_name,role,password_hash,party_id) VALUES('intake-clinician','Intake doctor','doctor','synthetic',$1) RETURNING id",
    [doctorParty.id],
  );
  const {
    rows: [patient],
  } = await fixture.source.query(
    "INSERT INTO patients(patient_number,full_name) VALUES('SYN-INTAKE-FIRST','Synthetic first appointment') RETURNING id,patient_number",
  );
  sign({
    userId: doctor.id,
    username: "intake-clinician",
    role: "doctor",
    partyId: doctorParty.id,
    expiresAt: Date.now() + 3600000,
    credentialVersion: sessionCredentialVersion("synthetic"),
  });
  const slot = { date: "2027-03-04", time: "10:00" };
  expect((await book({ ...slot, patientNumber: patient.patient_number })).status).toBe(403);
  const fresh = (await fixture.source.query(
    "INSERT INTO patients(patient_number,full_name) VALUES('SYN-INTAKE-KNOWN-ID','Synthetic known file') RETURNING id"
  )).rows[0];
  expect((await book({ ...slot, date: "2027-03-07", patientId: fresh.id, doctorId: 0 })).status).toBe(201);
  await fixture.source.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time,duration_minutes) VALUES($1,$2,'12:00',20)", [patient.id, slot.date]);
  const proposal = { ...slot, patientId: patient.id, doctorId: 0 };
  const warning = await book(proposal);
  expect(warning.status).toBe(409);
  const minimal = await warning.json();
  expect(Object.keys(minimal).sort()).toEqual(["confirmationToken", "kind", "restricted"]);
  const wrongTime = await book({ ...proposal, time: "11:00", nearbyAppointmentConfirmation: minimal.confirmationToken });
  expect(wrongTime.status).toBe(409);
  const booked = await book({ ...proposal, nearbyAppointmentConfirmation: minimal.confirmationToken });
  expect(booked.status).toBe(201);
  expect(Object.keys(await booked.json()).sort()).toEqual(["date", "id", "time"]);
  expect((await fixture.source.query("SELECT doctor_id FROM appointments WHERE patient_id=$1 AND doctor_id IS NOT NULL", [patient.id])).rows).toEqual([
    { doctor_id: doctorParty.id },
  ]);
});

it("moves or cancels one ordinary appointment by exact file and current slot under independent grants", async () => {
  const { PATCH } = await import("../../app/api/appointments/[id]/route");
  const date = "2027-03-08";
  const patientNumber = "SYN-DESK-MOVE";
  const { rows: [patient] } = await fixture.source.query(
    "INSERT INTO patients(patient_number,full_name) VALUES ($1,'Synthetic desk move') RETURNING id", [patientNumber]);
  const insert = async (day: string, time: string) => (await fixture.source.query(
    "INSERT INTO appointments(patient_id,scheduled_date,scheduled_time,duration_minutes) VALUES($1,$2,$3,20) RETURNING id",
    [patient.id, day, time])).rows[0].id;
  const id = await insert(date, "10:00");
  const write = (body: Record<string, unknown>, desk = true) => PATCH(new Request("http://fixture.local/api/appointments/" + id + (desk ? "?view=scheduling" : ""), {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: String(id) }) });
  const cancellation = { action: "cancel", patientNumber, fromDate: date, fromTime: "10:00", reason: "Synthetic cancellation" };
  const move = { ...cancellation, action: "reschedule", date, time: "11:00" };
  sign(cashier);
  expect((await write(move)).status).toBe(403);
  await edit(cashier.userId, { "appointments.reschedule": true });
  expect((await write(cancellation)).status).toBe(403);
  expect((await write({ ...move, patientNumber: "SYN-WRONG-FILE" })).status).toBe(404);
  expect((await write({ ...move, doctorId: 12 })).status).toBe(400);
  expect((await write({ ...move, overrideReason: "unauthorized" })).status).toBe(400);
  await insert("2027-03-09", "09:00");
  const warning = await write(move);
  const minimal = await warning.json();
  expect(warning.status, JSON.stringify(minimal)).toBe(409);
  expect(Object.keys(minimal).sort()).toEqual(["confirmationToken", "kind", "restricted"]);
  const accepted = { ...move, nearbyAppointmentConfirmation: minimal.confirmationToken };
  await fixture.source.query(`CREATE FUNCTION fail_staff_move_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic move audit refusal'; END $$;
    CREATE TRIGGER staff_move_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW
    WHEN (NEW.action='appointment.reschedule') EXECUTE FUNCTION fail_staff_move_audit()`);
  try {
    expect((await write(accepted)).status).toBe(503);
    expect((await fixture.source.query("SELECT to_char(scheduled_time,'HH24:MI') t FROM appointments WHERE id=$1", [id])).rows[0].t).toBe("10:00");
  } finally {
    await fixture.source.query("DROP TRIGGER staff_move_audit_failure ON audit_log; DROP FUNCTION fail_staff_move_audit()");
  }

  const moved = await write(accepted);
  expect(moved.status).toBe(200);
  expect(await moved.json()).toEqual({ ok: true });
  expect((await write(accepted)).status).toBe(409);
  await edit(cashier.userId, { "appointments.reschedule": false, "appointments.cancel": true });
  expect((await write({ ...move, fromTime: "11:00", time: "12:00" })).status).toBe(403);
  expect((await write(cancellation)).status).toBe(409);
  expect((await write({ ...cancellation, action: "no_show" })).status).toBe(400);
  await edit(assistant.userId, { "appointments.cancel": true });
  sign(assistant);
  expect((await write({ ...cancellation, fromTime: "11:00" })).status).toBe(404);
  sign(cashier);
  const attached = (await fixture.source.query(
    "INSERT INTO visits(patient_id,patient_name,status,appointment_id) VALUES($1,'Synthetic linked visit','waiting',$2) RETURNING id", [patient.id,id])).rows[0];
  expect((await write({ ...cancellation, fromTime: "11:00" })).status).toBe(404);
  await fixture.source.query("DELETE FROM visits WHERE id=$1", [attached.id]);
  const cancelled = await write({ ...cancellation, fromTime: "11:00" });
  expect(cancelled.status).toBe(200);
  expect(await cancelled.json()).toEqual({ ok: true });
  expect((await write({ ...cancellation, fromTime: "11:00" })).status).toBe(409);
  expect((await fixture.source.query("SELECT count(*)::int AS n FROM appointment_status_log WHERE appointment_id=$1 AND to_status='cancelled'", [id])).rows[0].n).toBe(1);
});

it("keeps legacy startup linking for untouched doctors and protects reviewed identities, renames and role changes", async () => {
  const { rows } = await fixture.source.query(
    "INSERT INTO users(username,display_name,role,password_hash) VALUES('intake-managed-doc','Synthetic reviewed clinician','doctor','synthetic'),('intake-legacy-doc','Synthetic ordinary clinician','doctor','synthetic'),('intake-extra-admin','Synthetic manager','admin','synthetic') RETURNING id,username,role",
  );
  const [managed, legacy, admin] = rows;
  await edit(managed.id, { "patients.create": false });
  const other = {
    userId: admin.id,
    username: admin.username,
    role: admin.role,
    credentialVersion: sessionCredentialVersion("synthetic"),
    expiresAt: Date.now() + 3600000,
  };
  const client = await db.getPool().connect();
  try {
    await client.query("BEGIN");
    await expect(
      store.guardLegacyAccountWrite(client, other, legacy.id, "update", { displayName: "Choose another clinician" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      store.guardLegacyAccountWrite(client, owner, managed.id, "update", { role: "reception" }),
    ).rejects.toMatchObject({ code: "role-policy-review" });
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
  // The trusted binding is independent of role. Use the known verified owner row as a clinician for this final fixture.
  await fixture.source.query("UPDATE users SET role='doctor',party_id=NULL WHERE id=$1", [owner.userId]);
  await db.resetPoolForTesting();
  await db.ensureSchema();
  const after = await fixture.source.query("SELECT id,party_id FROM users WHERE id=ANY($1::int[]) ORDER BY id", [
    [owner.userId, managed.id, legacy.id],
  ]);
  expect(after.rows.find((row) => row.id === owner.userId)?.party_id).toBeNull();
  expect(after.rows.find((row) => row.id === managed.id)?.party_id).toBeNull();
  expect(after.rows.find((row) => row.id === legacy.id)?.party_id).toEqual(expect.any(Number));
});
