import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { sessionCredentialVersion, sessionPermissionVersion, type SessionPayload } from "../../lib/auth";
import { referralActions as action } from "../../lib/staff-access-referrals";
const admitted = vi.hoisted(() => ({ value: null as SessionPayload | null }));
vi.mock("../../lib/session", async (original) => ({
  ...(await original<typeof import("../../lib/session")>()),
  requireSession: async () => admitted.value,
}));
const url = assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const { issueStaffReferral, closeStaffReferral, stepStaffReferral, readReferralDesk } = await import(
  "../../lib/staff-referral-authority"
);
const { readStaffActionOverrides, staffAccessTarget, updateStaffAccess } = await import(
  "../../lib/staff-access-store"
);
const q = async (sql: string, values: unknown[] = []) => (await db.getPool().query(sql, values)).rows;
let owner: SessionPayload,
  desk: SessionPayload,
  doctor: SessionPayload,
  receiver: SessionPayload,
  assistant: SessionPayload;
let patient: number, other: number, receivingParty: number;
const fileNumber = "REFERRAL-GOV-TEST";
async function user(name: string, role: string, partyId: number | null = null): Promise<SessionPayload> {
  const [row] = await q(
    "INSERT INTO users(username,display_name,password_hash,role,party_id) VALUES($1,$1,'synthetic',$2,$3) RETURNING id",
    [name, role, partyId],
  );
  return {
    userId: row.id,
    username: name,
    role,
    partyId,
    expiresAt: Date.now() + 86400000,
    credentialVersion: sessionCredentialVersion("synthetic"),
    ...(role === "cashier" ? { permissionVersion: sessionPermissionVersion(role, undefined) } : {}),
  };
}
async function grant(account: SessionPayload, grants: Record<string, boolean>) {
  const target = await staffAccessTarget(owner, account.userId);
  await updateStaffAccess(owner, account.userId, { expectedRevision: target.revision, grants });
  account.staffAccessOverrides = (await readStaffActionOverrides(account)) ?? {};
}
beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "synthetic-referral-governance-account-proof");
  await dropPublicSchema(url);
  await db.ensureSchema();
  const parties = await q(
    "INSERT INTO parties(kind,name) VALUES('doctor','Synthetic referrer'),('doctor','Synthetic receiver') RETURNING id",
  );
  receivingParty = parties[1].id;
  [owner, desk, doctor, receiver, assistant] = await Promise.all([
    user("ref-gov-owner", "admin"),
    user("ref-gov-desk", "cashier"),
    user("ref-gov-doctor", "doctor", parties[0].id),
    user("ref-gov-receiver", "doctor", receivingParty),
    user("ref-gov-assistant", "assistant"),
  ]);
  const [binding] = await q(
    "SELECT encode(sha256(convert_to(id::text||':'||username||':'||(extract(epoch from created_at)*1000000)::bigint::text,'UTF8')),'hex') AS value FROM users WHERE id=$1",
    [owner.userId],
  );
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", String(owner.userId));
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", binding.value);
  [patient, other] = (
    await q(
      "INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'Sensitive patient name',$2),('REFERRAL-OTHER','Other',$2) RETURNING id",
      [fileNumber, parties[0].id],
    )
  ).map((r) => r.id);
});
afterAll(async () => {
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
});
const external = {
  toName: "Private destination",
  toSpecialty: "oral_surgery",
  reason: "private referral reason",
  teeth: "14",
};
const internal = {
  kind: "internal",
  toPartyId: 0,
  toSpecialty: "oral_surgery",
  reason: "private internal reason",
  teeth: "14",
};
it("scopes issuer, patient and immutable replay fingerprint and writes the letter audit atomically", async () => {
  const key = "synthetic-referral-issue-a";
  const result = await Promise.all([
    issueStaffReferral(doctor, patient, external, key),
    issueStaffReferral(doctor, patient, external, key),
  ]);
  expect(result[0].id).toBe(result[1].id);
  expect(result[0].doctorPartyId).toBe(doctor.partyId);
  await expect(issueStaffReferral(doctor, other, external, key)).rejects.toMatchObject({ status: 409 });
  await expect(issueStaffReferral(owner, patient, external, "synthetic-no-clinician")).rejects.toMatchObject({
    status: 403,
  });
  await expect(issueStaffReferral(receiver, other, external, key)).rejects.toMatchObject({ status: 403 });
  await expect(issueStaffReferral(desk, patient, external, key)).rejects.toMatchObject({ status: 403 });
  expect(
    await q("SELECT id FROM audit_log WHERE action='referral.create' AND details->>'الإحالة'=$1", [
      String(result[0].id),
    ]),
  ).toHaveLength(1);
  await q(
    "CREATE FUNCTION refuse_referral_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced synthetic audit failure'; END; $$; CREATE TRIGGER refuse_referral_audit BEFORE INSERT ON audit_log FOR EACH ROW WHEN (NEW.action='referral.create') EXECUTE FUNCTION refuse_referral_audit()",
  );
  try {
    await expect(issueStaffReferral(doctor, other, external, "synthetic-audit-failure")).rejects.toThrow();
    expect(await q("SELECT id FROM patient_referrals WHERE patient_id=$1", [other])).toHaveLength(0);
  } finally {
    await q("DROP TRIGGER refuse_referral_audit ON audit_log; DROP FUNCTION refuse_referral_audit()");
  }
});
it("gives an explicitly granted employee only task fields and confines steps to their state and correct appointment", async () => {
  await expect(readReferralDesk(desk, fileNumber)).rejects.toMatchObject({ status: 403 });
  await grant(desk, { [action.desk]: true, [action.schedule]: true, [action.close]: true });
  const active = await issueStaffReferral(
    doctor,
    patient,
    { ...internal, toPartyId: receivingParty },
    "synthetic-internal-create",
  );
  const appointment = (
    await q(
      "INSERT INTO appointments(patient_id,doctor_id,scheduled_date,scheduled_time,status) VALUES($1,$2,CURRENT_DATE+7,'13:00','booked'),($3,$2,CURRENT_DATE+8,'13:00','booked') RETURNING id",
      [patient, receivingParty, other],
    )
  ).map((r) => r.id);
  const view = await readReferralDesk(desk, fileNumber);
  expect(JSON.stringify(view)).not.toMatch(
    /private|sensitive|teeth|outcome|procedure|urgency|doctorName|patientName/i,
  );
  const row = view.referrals.find((r) => r.id === active.id)!;
  expect(row.appointments.map((a) => a.id)).toEqual([appointment[0]]);
  const expected = { status: row.status, workflowState: row.workflowState, appointmentId: row.appointmentId };
  await expect(
    stepStaffReferral(desk, active.id, {
      action: "schedule",
      expected,
      appointmentId: appointment[0],
      procedurePerformed: "unauthorized clinical field",
    }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(stepStaffReferral(desk, active.id, { action: "accept", expected })).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    stepStaffReferral(desk, active.id, { action: "schedule", expected, appointmentId: appointment[1] }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    stepStaffReferral(desk, active.id, { action: "schedule", appointmentId: appointment[0] }),
  ).rejects.toMatchObject({ status: 400 });
  const success = await stepStaffReferral(desk, active.id, {
    action: "schedule",
    expected,
    appointmentId: appointment[0],
  });
  expect(success).toEqual({
    id: active.id,
    status: "sent",
    workflowState: "scheduled",
    appointmentId: appointment[0],
  });
  await expect(
    stepStaffReferral(desk, active.id, { action: "schedule", expected, appointmentId: appointment[0] }),
  ).rejects.toMatchObject({ status: 409 });
  const externalRow = view.referrals.find((r) => r.kind === "external")!;
  expect(await closeStaffReferral(desk, externalRow.id, { action: "complete", expected: externalRow })).toEqual(
    { id: externalRow.id, status: "completed" },
  );
  await expect(
    closeStaffReferral(desk, externalRow.id, { action: "complete", expected: externalRow }),
  ).rejects.toMatchObject({ status: 409 });
  await grant(assistant, { [action.desk]: true });
  await expect(readReferralDesk(assistant, fileNumber)).rejects.toMatchObject({ status: 404 });
  const before = { ...desk };
  await grant(desk, { [action.schedule]: false });
  await expect(
    stepStaffReferral(before, active.id, {
      action: "schedule",
      expected: success,
      appointmentId: appointment[0],
    }),
  ).rejects.toMatchObject({ status: 403 });
});

it("separates letter issue, file history, the printable medical alert, and the print permission", async () => {
  const history = await import("../../app/api/patients/[id]/referrals/route");
  const print = (await import("../../app/print/referral/[id]/page")).default;
  const context = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
  const request = new Request("http://fixture.invalid/");
  const letter = await issueStaffReferral(doctor, patient, external, "synthetic-print-referral");
  await q("UPDATE patients SET medical_alert='sensitive-vitals-marker' WHERE id=$1", [patient]);
  admitted.value = doctor;
  expect(JSON.stringify(await print(context(letter.id)))).toContain("sensitive-vitals-marker");
  admitted.value = { ...doctor, staffAccessOverrides: { "clinical.vitals.view": false } };
  expect(JSON.stringify(await print(context(letter.id)))).not.toContain("sensitive-vitals-marker");
  await grant(doctor, { [action.print]: false });
  admitted.value = doctor;
  await expect(print(context(letter.id))).rejects.toThrow();
  expect((await history.GET(request, context(patient))).status).toBe(200);
  await grant(doctor, { [action.view]: false, [action.issue]: false, [action.transition]: false });
  expect((await history.GET(request, context(patient))).status).toBe(403);
  await expect(issueStaffReferral(doctor, patient, external, "synthetic-print-referral")).rejects.toMatchObject(
    { status: 403 },
  );
  admitted.value = desk;
  expect((await history.GET(request, context(patient))).status).toBe(403);
  await expect(print(context(letter.id))).rejects.toThrow();
});
