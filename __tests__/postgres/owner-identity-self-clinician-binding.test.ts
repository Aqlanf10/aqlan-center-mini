import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  SESSION_COOKIE,
  createSessionToken,
  hashPassword,
  sessionCredentialVersion,
} from "../../lib/auth";
import {
  resetOwnerProofPoolForTesting,
  setOwnerProofPoolForTesting,
} from "../../lib/owner-proof-runtime";
import { validatePostgresTestTarget } from "./_safe-target";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";

const target = validatePostgresTestTarget(process.env, { allowDatabaseUrlFallback: true });
assertRealPostgresUrl();
stubPostgresEnv();

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  process.env.SESSION_SECRET = randomBytes(48).toString("hex");
}

const cookieJar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (key: string) =>
      key === SESSION_COOKIE && cookieJar.token ? { value: cookieJar.token } : undefined,
  }),
  headers: async () => new Headers(),
}));

const db = await import("../../lib/db");
const {
  GET: getOwnerSetupRoute,
  POST: postOwnerSetupRoute,
} = await import("../../app/api/settings/owner-setup/route");
const {
  GET: getSelfClinicianBindingRoute,
  POST: postSelfClinicianBindingRoute,
} = await import("../../app/api/owner/self-clinician-binding/route");
const { POST: postPrescriptionsRoute } = await import("../../app/api/prescriptions/route");
const { POST: postVisitClinicalRoute } = await import("../../app/api/visits/[id]/clinical/route");

const ownerProofSql = readFileSync(
  new URL("../../schema/owner-proof-authority.sql", import.meta.url),
  "utf8",
);

let authorityQueue: Promise<unknown> = Promise.resolve();
function runAuthorityExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = authorityQueue.then(fn, fn);
  authorityQueue = next.catch(() => {});
  return next;
}

function pglitePoolAdapter(instance: PGlite, sessionRole?: string): Pool {
  const runQuery = async (sql: string, values?: unknown[]) =>
    runAuthorityExclusive(async () => {
      if (sessionRole) {
        await instance.exec(`SET ROLE ${sessionRole};`);
      } else {
        await instance.exec("RESET ROLE;");
      }
      try {
        const res = await instance.query(sql, values);
        const trimmed = sql.trimStart().toUpperCase();
        const command = trimmed.split(/\s+/)[0]?.replace(/;$/, "") ?? "SELECT";
        return {
          command,
          rows: res.rows as never[],
          rowCount: res.affectedRows ?? res.rows.length,
        };
      } finally {
        if (sessionRole) {
          await instance.exec("RESET ROLE;").catch(() => {});
        }
      }
    });

  return {
    query: runQuery as unknown as Pool["query"],
    connect: async () =>
      ({
        query: runQuery,
        release: () => {},
      }) as never,
    end: async () => {},
    on: () => {},
  } as unknown as Pool;
}

describe("Owner Identity Setup & Owner Self-Clinician Binding (PG18 Integration)", () => {
  const clinicSlug = "aqlan-mini-parity";
  const envSlug = "pg18-test";

  let authorityDb: PGlite;
  let issuerPool: Pool;
  let redeemerPool: Pool;

  let firstAdmin: { id: number; username: string; passwordHash: string };
  let drAqlanOwner: { id: number; username: string; passwordHash: string };
  let doctorUser: { id: number; username: string; passwordHash: string; partyId: number };
  let receptionUser: { id: number; username: string; passwordHash: string };

  let ownerDoctorPartyId: number;
  let secondEligibleDoctorPartyId: number;
  let claimedByActiveDoctorPartyId: number;
  let claimedByInactiveUserPartyId: number;
  let inactiveDoctorPartyId: number;
  let supplierPartyId: number;
  let ownerHrStaffId: number;
  let patientId: number;
  let serviceId: number;

  const originalOwnerDoctorName = "د. عقلان الكامل — استشاري تقويم الأسنان";

  function signSession(
    account: { id: number; username: string; passwordHash: string },
    role: string,
    partyId: number | null = null,
  ): string {
    return createSessionToken({
      userId: account.id,
      username: account.username,
      role,
      partyId,
      expiresAt: Date.now() + 600_000,
      credentialVersion: sessionCredentialVersion(account.passwordHash),
    });
  }

  beforeAll(async () => {
    authorityDb = new PGlite({ initialMemory: 128 * 1024 * 1024 });
    await authorityDb.exec(ownerProofSql);
    await authorityDb.exec(`
      CREATE ROLE ocb_issuer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_issuer;
      CREATE ROLE ocb_redeemer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_redeemer;
    `);
    issuerPool = pglitePoolAdapter(authorityDb, "ocb_issuer");
    redeemerPool = pglitePoolAdapter(authorityDb, "ocb_redeemer");

    await dropPublicSchema(target.testUrl.toString());
    await db.resetPoolForTesting();
    process.env.SKIP_SEED = "true";
    await db.ensureSchema();

    const pool = db.getPool();
    const [adminHash, ownerHash, doctorHash, receptionHash] = await Promise.all([
      hashPassword("AdminOne#Parity1"),
      hashPassword("DrAqlan#OwnerParity1"),
      hashPassword("Doctor#Parity1"),
      hashPassword("Reception#Parity1"),
    ]);

    const { rows: parties } = await pool.query<{ id: number; name: string }>(
      `INSERT INTO parties (name, kind, is_active)
       VALUES ($1, 'doctor', TRUE),
              ('د. طبيب احتياطي متاح', 'doctor', TRUE),
              ('د. طبيب مرتبط بنشط', 'doctor', TRUE),
              ('د. طبيب مرتبط بمعطّل', 'doctor', TRUE),
              ('د. طبيب غير نشط', 'doctor', FALSE),
              ('مورد مستلزمات سنية', 'supplier', TRUE)
       RETURNING id, name`,
      [originalOwnerDoctorName],
    );

    ownerDoctorPartyId = parties[0].id;
    secondEligibleDoctorPartyId = parties[1].id;
    claimedByActiveDoctorPartyId = parties[2].id;
    claimedByInactiveUserPartyId = parties[3].id;
    inactiveDoctorPartyId = parties[4].id;
    supplierPartyId = parties[5].id;

    // Make firstAdmin user #1 and drAqlanOwner user #2 so neither user ID ordering nor admin role confers ownership.
    const { rows: users } = await pool.query<{
      id: number;
      username: string;
      password_hash: string;
    }>(
      `INSERT INTO users (username, display_name, password_hash, role, party_id, is_active)
       VALUES ('first.admin', 'المدير الأول', $1, 'admin', NULL, TRUE),
              ('dr.aqlan', 'د. عقلان الكامل', $2, 'admin', NULL, TRUE),
              ('clinic.doctor', 'د. سارة', $3, 'doctor', $5, TRUE),
              ('desk.reception', 'موظف استقبال', $4, 'reception', NULL, TRUE),
              ('former.doctor', 'طبيب سابق معطّل', $3, 'doctor', $6, FALSE)
       RETURNING id, username, password_hash`,
      [
        adminHash,
        ownerHash,
        doctorHash,
        receptionHash,
        claimedByActiveDoctorPartyId,
        claimedByInactiveUserPartyId,
      ],
    );

    firstAdmin = {
      id: users[0].id,
      username: users[0].username,
      passwordHash: users[0].password_hash,
    };
    drAqlanOwner = {
      id: users[1].id,
      username: users[1].username,
      passwordHash: users[1].password_hash,
    };
    doctorUser = {
      id: users[2].id,
      username: users[2].username,
      passwordHash: users[2].password_hash,
      partyId: claimedByActiveDoctorPartyId,
    };
    receptionUser = {
      id: users[3].id,
      username: users[3].username,
      passwordHash: users[3].password_hash,
    };

    const { rows: [hrStaff] } = await pool.query<{ id: number }>(
      `INSERT INTO hr_staff (full_name, job_title, department, work_status, contract_kind, user_id, created_by)
       VALUES ('د. عقلان الكامل', 'استشاري تقويم الأسنان', 'doctors', 'active', 'commission', $1, 'test-setup')
       RETURNING id`,
      [drAqlanOwner.id],
    );
    ownerHrStaffId = hrStaff.id;

    const { rows: [patient] } = await pool.query<{ id: number }>(
      `INSERT INTO patients (patient_number, full_name, phone, gender, birth_year)
       VALUES ('P-99001', 'مريض اختبار الربط السريري', '770099001', 'male', 1995)
       RETURNING id`,
    );
    patientId = patient.id;

    const { rows: [service] } = await pool.query<{ id: number }>(
      `INSERT INTO services (name, category, price_minor, is_active, price_configured)
       VALUES ('كشف واستشارة تقويم', 'consultation', 15000, TRUE, TRUE)
       RETURNING id`,
    );
    serviceId = service.id;
  }, 180_000);

  afterAll(async () => {
    cookieJar.token = "";
    delete process.env.OWNER_PROOF_REDEEMER_URL;
    delete process.env.OWNER_PROOF_CLINIC;
    delete process.env.OWNER_PROOF_ENVIRONMENT;
    await resetOwnerProofPoolForTesting();
    await db.resetPoolForTesting();
    await authorityDb?.close();
  });

  it("enforces fail-closed auth on owner-setup & self-clinician-binding before proof configuration, then enrolls owner and clears session cookie for fresh login", async () => {
    delete process.env.OWNER_PROOF_REDEEMER_URL;
    delete process.env.OWNER_PROOF_CLINIC;
    delete process.env.OWNER_PROOF_ENVIRONMENT;
    setOwnerProofPoolForTesting(null);

    // 1. Unauthenticated -> 401
    cookieJar.token = "";
    expect((await getOwnerSetupRoute()).status).toBe(401);
    expect((await getSelfClinicianBindingRoute()).status).toBe(401);

    // 2. Reception -> 403
    cookieJar.token = signSession(receptionUser, "reception");
    expect((await getOwnerSetupRoute()).status).toBe(403);
    expect((await getSelfClinicianBindingRoute()).status).toBe(403);

    // 3. Unconfigured proof service -> 503 on self-clinician-binding, not eligible on owner-setup
    cookieJar.token = signSession(drAqlanOwner, "admin");
    const setupUnconfigured = await getOwnerSetupRoute();
    expect(setupUnconfigured.status).toBe(200);
    expect(await setupUnconfigured.json()).toMatchObject({
      ownerBound: false,
      currentUserIsOwner: false,
      currentUserEligible: false,
    });

    const bindingUnconfigured = await getSelfClinicianBindingRoute();
    expect(bindingUnconfigured.status).toBe(503);
    expect(await bindingUnconfigured.json()).toMatchObject({
      code: "owner_proof_unconfigured",
    });

    // 4. Configure independent owner_proof authority
    process.env.OWNER_PROOF_REDEEMER_URL =
      "postgresql://127.0.0.1:5432/synthetic_owner_proof?sslmode=disable";
    process.env.OWNER_PROOF_CLINIC = clinicSlug;
    process.env.OWNER_PROOF_ENVIRONMENT = envSlug;
    setOwnerProofPoolForTesting(redeemerPool);

    const setupEligible = await getOwnerSetupRoute();
    expect(setupEligible.status).toBe(200);
    expect(await setupEligible.json()).toMatchObject({
      ownerBound: false,
      currentUserIsOwner: false,
      currentUserEligible: true,
      environmentLabel: `${clinicSlug} / ${envSlug}`,
    });

    // Issue one-time 60s code for Dr. Aqlan (#2)
    const rawCode = randomBytes(32);
    const codeDigest = createHash("sha256").update(rawCode).digest();
    const {
      rows: [issued],
    } = await issuerPool.query<{ ok: boolean }>(
      "SELECT owner_proof.issue($1, $2, $3, $4, $5, 60) AS ok",
      [
        clinicSlug,
        envSlug,
        drAqlanOwner.id,
        sessionCredentialVersion(drAqlanOwner.passwordHash),
        codeDigest,
      ],
    );
    expect(issued.ok).toBe(true);

    // 5. Non-owner admin (#1) CANNOT redeem Dr. Aqlan's code
    cookieJar.token = signSession(firstAdmin, "admin");
    const hijackRes = await postOwnerSetupRoute(
      new Request("http://localhost/api/settings/owner-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: rawCode.toString("hex") }),
      }),
    );
    expect(hijackRes.status).toBe(403);

    // 6. Dr. Aqlan (#2) redeems via POST /api/settings/owner-setup -> 200 + requiresFreshLogin + cleared session cookie!
    cookieJar.token = signSession(drAqlanOwner, "admin");
    const setupRes = await postOwnerSetupRoute(
      new Request("http://localhost/api/settings/owner-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "localhost:3000" },
        body: JSON.stringify({ token: rawCode.toString("hex") }),
      }),
    );
    expect(setupRes.status).toBe(200);
    const setupBody = await setupRes.json();
    expect(setupBody).toMatchObject({
      ok: true,
      requiresFreshLogin: true,
      ownerUserId: drAqlanOwner.id,
      ownerUsername: drAqlanOwner.username,
      environmentLabel: `${clinicSlug} / ${envSlug}`,
    });
    const setCookie = setupRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toMatch(/Max-Age=0/i);

    // 7. GET /api/settings/owner-setup now reflects verified owner vs non-owner admin
    const statusAsOwner = await (await getOwnerSetupRoute()).json();
    expect(statusAsOwner).toMatchObject({
      ownerBound: true,
      currentUserIsOwner: true,
      currentUserEligible: false,
      ownerSummary: { username: drAqlanOwner.username },
    });

    cookieJar.token = signSession(firstAdmin, "admin");
    const statusAsAdmin = await (await getOwnerSetupRoute()).json();
    expect(statusAsAdmin).toMatchObject({
      ownerBound: true,
      currentUserIsOwner: false,
      currentUserEligible: false,
      ownerSummary: { username: drAqlanOwner.username },
    });
  });

  it("rejects non-owner admin & doctor on self-clinician-binding and enforces duplicate/invalid/forbidden-field/idempotency rules", async () => {
    // 1. Non-owner admin (#1) rejected (403) on GET and POST, with audit log recorded on POST
    cookieJar.token = signSession(firstAdmin, "admin");
    expect((await getSelfClinicianBindingRoute()).status).toBe(403);

    const adminPostDenied = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: ownerDoctorPartyId,
          reason: "محاولة مدير غير مالك",
          idempotencyKey: `denied-admin-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(adminPostDenied.status).toBe(403);
    expect(await adminPostDenied.json()).toMatchObject({
      code: "forbidden_not_protected_owner",
    });

    const { rows: deniedAudits } = await db
      .getPool()
      .query<{ action: string; actor: string }>(
        `SELECT action, actor FROM audit_log WHERE action = 'user.protected_owner.denied' AND actor = $1`,
        [firstAdmin.username],
      );
    expect(deniedAudits.length).toBeGreaterThanOrEqual(1);

    // 2. Non-owner doctor (#3) rejected (403) on GET and POST
    cookieJar.token = signSession(doctorUser, "doctor", doctorUser.partyId);
    expect((await getSelfClinicianBindingRoute()).status).toBe(403);
    const doctorPostDenied = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: ownerDoctorPartyId,
          reason: "محاولة طبيب غير مالك",
          idempotencyKey: `denied-doc-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(doctorPostDenied.status).toBe(403);

    // 3. Switch to Verified Owner (Dr. Aqlan)
    cookieJar.token = signSession(drAqlanOwner, "admin");

    // GET lists only eligible active doctor parties not claimed by active or inactive other users
    const initialGet = await getSelfClinicianBindingRoute();
    expect(initialGet.status).toBe(200);
    const initialState = await initialGet.json();
    expect(initialState).toMatchObject({
      bound: false,
      ownerUserId: drAqlanOwner.id,
      clinicianPartyId: null,
      hrStaffId: ownerHrStaffId,
      hrStaffName: "د. عقلان الكامل",
    });
    const eligibleIds = (initialState.eligibleDoctorParties as Array<{ id: number }>).map(
      (p) => p.id,
    );
    expect(eligibleIds).toContain(ownerDoctorPartyId);
    expect(eligibleIds).toContain(secondEligibleDoctorPartyId);
    expect(eligibleIds).not.toContain(claimedByActiveDoctorPartyId);
    expect(eligibleIds).not.toContain(claimedByInactiveUserPartyId);
    expect(eligibleIds).not.toContain(inactiveDoctorPartyId);
    expect(eligibleIds).not.toContain(supplierPartyId);

    // Forbidden mutation fields rejected (403)
    const forbiddenFieldRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: ownerDoctorPartyId,
          role: "doctor",
          reason: "محاولة تمرير حقل دور ممنوع",
          idempotencyKey: `forbid-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(forbiddenFieldRes.status).toBe(403);
    expect(await forbiddenFieldRes.json()).toMatchObject({
      code: "forbidden_owner_mutation_field",
    });

    // Duplicate binding to party claimed by ACTIVE user -> 409 duplicate_clinician_binding
    const dupActiveRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: claimedByActiveDoctorPartyId,
          reason: "محاولة ربط بجهة طبيب مستخدم آخر نشط",
          idempotencyKey: `dup-act-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(dupActiveRes.status).toBe(409);
    expect(await dupActiveRes.json()).toMatchObject({
      code: "duplicate_clinician_binding",
    });

    // Duplicate binding to party claimed by INACTIVE user -> 409 duplicate_clinician_binding
    const dupInactiveRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: claimedByInactiveUserPartyId,
          reason: "محاولة ربط بجهة طبيب مستخدم آخر معطّل",
          idempotencyKey: `dup-inact-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(dupInactiveRes.status).toBe(409);
    expect(await dupInactiveRes.json()).toMatchObject({
      code: "duplicate_clinician_binding",
    });

    // Non-doctor party and inactive doctor party -> 409 clinician_party_invalid
    for (const invalidId of [supplierPartyId, inactiveDoctorPartyId]) {
      const invalidRes = await postSelfClinicianBindingRoute(
        new Request("http://localhost/api/owner/self-clinician-binding", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "bind",
            clinicianPartyId: invalidId,
            reason: "محاولة ربط بجهة غير صالحة",
            idempotencyKey: `inv-${invalidId}-${randomUUID().slice(0, 12)}`,
          }),
        }),
      );
      expect(invalidRes.status).toBe(409);
      expect(await invalidRes.json()).toMatchObject({
        code: "clinician_party_invalid",
      });
    }

    // Before binding: owner (admin without party_id) CANNOT issue prescription -> 403!
    const preBindRx = await postPrescriptionsRoute(
      new Request("http://localhost/api/prescriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId,
          diagnosis: "فحص قبل الربط",
          instructionsLang: "ar",
          items: [
            {
              name: "Ibuprofen",
              dose: "400mg",
              frequency: "مرتين يوميًا",
              duration: "3 أيام",
              instructions: "بعد الأكل",
            },
          ],
        }),
      }),
    );
    expect(preBindRx.status).toBe(403);

    // 4. Valid bind of Verified Owner to active doctor party
    const bindKey = `bind-owner-${randomUUID().slice(0, 16)}`;
    const bindPayload = {
      action: "bind",
      clinicianPartyId: ownerDoctorPartyId,
      specialty: "استشاري تقويم الأسنان",
      reason: "ربط حساب المالك المحمي بملفه السريري كطبيب معالج",
      idempotencyKey: bindKey,
      expectedRevision: initialState.currentRevision,
    };

    const bindRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "localhost:3000" },
        body: JSON.stringify(bindPayload),
      }),
    );
    expect(bindRes.status).toBe(200);
    const bindBody = await bindRes.json();
    expect(bindBody).toMatchObject({
      ok: true,
      replayed: false,
      action: "bind",
      bound: true,
      ownerUserId: drAqlanOwner.id,
      clinicianPartyId: ownerDoctorPartyId,
      clinicianPartyIdBefore: null,
      clinicianPartyIdAfter: ownerDoctorPartyId,
      clinicianPartyName: originalOwnerDoctorName,
      specialty: "استشاري تقويم الأسنان",
      hrStaffIdBefore: ownerHrStaffId,
      hrStaffIdAfter: ownerHrStaffId,
    });

    // 5. Idempotent replay with exact same idempotencyKey + payload returns 200 & replayed: true
    const replayRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bindPayload),
      }),
    );
    expect(replayRes.status).toBe(200);
    const replayBody = await replayRes.json();
    expect(replayBody).toMatchObject({
      ok: true,
      replayed: true,
      runId: bindBody.runId,
      clinicianPartyIdAfter: ownerDoctorPartyId,
    });

    // 6. Conflicting idempotencyKey with different payload returns 409 idempotency_conflict
    const conflictRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...bindPayload,
          reason: "سبب مختلف تمامًا بنفس مفتاح الإعادة",
        }),
      }),
    );
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toMatchObject({
      code: "idempotency_conflict",
    });

    // 7. Attempting to bind to a second doctor party without unbinding first -> 409
    const switchWithoutUnbind = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bind",
          clinicianPartyId: secondEligibleDoctorPartyId,
          reason: "محاولة تبديل دون فك الربط",
          idempotencyKey: `switch-deny-${randomUUID().slice(0, 12)}`,
        }),
      }),
    );
    expect(switchWithoutUnbind.status).toBe(409);
    expect(await switchWithoutUnbind.json()).toMatchObject({
      code: "already_bound_to_other_clinician",
    });

    // 8. Verify append-only run row and atomic audit row exist, and trigger rejects UPDATE/DELETE
    const { rows: runRows } = await db
      .getPool()
      .query<{ id: string; action: string; clinician_party_id_after: number }>(
        `SELECT id::text AS id, action, clinician_party_id_after
           FROM owner_clinician_binding_runs
          WHERE owner_user_id = $1`,
        [drAqlanOwner.id],
      );
    expect(runRows).toHaveLength(1);
    expect(runRows[0]).toEqual({
      id: bindBody.runId,
      action: "bind",
      clinician_party_id_after: ownerDoctorPartyId,
    });

    const { rows: linkAudits } = await db
      .getPool()
      .query<{ action: string; details: Record<string, unknown> }>(
        `SELECT action, details FROM audit_log WHERE action = 'owner_identity.clinician_link'`,
      );
    expect(linkAudits).toHaveLength(1);
    expect(linkAudits[0].details).toMatchObject({
      runId: bindBody.runId,
      clinicianPartyIdAfter: ownerDoctorPartyId,
      historicalRecordsMutated: false,
    });

    await expect(
      db
        .getPool()
        .query(`UPDATE owner_clinician_binding_runs SET reason = 'tampered' WHERE id = $1`, [
          bindBody.runId,
        ]),
    ).rejects.toThrow(/append-only/i);

    await expect(
      db.getPool().query(`DELETE FROM owner_clinician_binding_runs WHERE id = $1`, [bindBody.runId]),
    ).rejects.toThrow(/append-only/i);
  });

  it("lets bound owner issue prescriptions & sign clinical visits with doctor identity, and preserves historical snapshots across doctor rename and unbind", async () => {
    // Re-sign session cleanly for bound Verified Owner (requireSession also projects users.party_id live)
    cookieJar.token = signSession(drAqlanOwner, "admin", ownerDoctorPartyId);

    // 1. Bound owner issues a prescription via POST /api/prescriptions -> 201
    const rxRes = await postPrescriptionsRoute(
      new Request("http://localhost/api/prescriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId,
          diagnosis: "تقييم تقويم أسنان شامل",
          instructionsLang: "ar",
          items: [
            {
              name: "Paracetamol",
              dose: "500mg",
              frequency: "عند اللزوم كل 8 ساعات",
              duration: "3 أيام",
              instructions: "بعد الأكل عند الألم",
            },
          ],
        }),
      }),
    );
    expect(rxRes.status).toBe(201);
    const createdRx = (await rxRes.json()) as { id: number };
    expect(createdRx.id).toBeGreaterThan(0);

    const savedRxBefore = await db.getPrescription(createdRx.id);
    expect(savedRxBefore).not.toBeNull();
    expect(savedRxBefore?.doctorPartyId).toBe(ownerDoctorPartyId);
    expect(savedRxBefore?.prescribingDoctorName).toBe(originalOwnerDoctorName);
    expect(savedRxBefore?.createdBy).toBe(drAqlanOwner.username);

    // 2. Bound owner documents and signs a clinical visit via POST /api/visits/[id]/clinical
    // Leave doctorId null on visit & procedure so signClinicalVisit resolves signerDoctorPartyId from the bound owner!
    const createdVisit = await db.addVisit({
      patientId,
      patientName: "مريض اختبار الربط السريري",
      patientPhone: "770099001",
      note: null,
    });

    const saveVisitRes = await postVisitClinicalRoute(
      new Request(`http://localhost/api/visits/${createdVisit.id}/clinical`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          chiefComplaint: "تقييم تقويم",
          diagnosis: "سوء إطباق من الدرجة الأولى",
          treatmentDone: "فحص وتشخيص كامل",
          doctorId: null,
          procedures: [
            {
              serviceId,
              quantity: 1,
              unitPriceMinor: 15000,
              doctorId: null,
              note: "كشف أولي بواسطة المالك الطبيب",
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: String(createdVisit.id) }) },
    );
    expect(saveVisitRes.status).toBe(200);

    const signVisitRes = await postVisitClinicalRoute(
      new Request(`http://localhost/api/visits/${createdVisit.id}/clinical`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign" }),
      }),
      { params: Promise.resolve({ id: String(createdVisit.id) }) },
    );
    expect(signVisitRes.status).toBe(200);
    const signedVisit = await signVisitRes.json();
    expect(signedVisit.status).toBe("signed");
    expect(signedVisit.signedBy).toBe(drAqlanOwner.username);
    expect(signedVisit.procedures).toHaveLength(1);
    expect(signedVisit.procedures[0].doctorId).toBe(ownerDoctorPartyId);

    const { rows: invoiceItemsBefore } = await db
      .getPool()
      .query<{ doctor_id: number | null }>(
        `SELECT doctor_id FROM invoice_items WHERE invoice_id = $1`,
        [signedVisit.invoiceId],
      );
    expect(invoiceItemsBefore).toEqual([{ doctor_id: ownerDoctorPartyId }]);

    // 3. Rename the doctor party in parties AND unbind the owner
    await db
      .getPool()
      .query(`UPDATE parties SET name = $2 WHERE id = $1`, [
        ownerDoctorPartyId,
        "د. عقلان الكامل — اسم محدّث بعد الوصفة",
      ]);

    const unbindKey = `unbind-owner-${randomUUID().slice(0, 16)}`;
    const unbindRes = await postSelfClinicianBindingRoute(
      new Request("http://localhost/api/owner/self-clinician-binding", {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "localhost:3000" },
        body: JSON.stringify({
          action: "unbind",
          reason: "فك ربط الهوية السريرية مع التحقق من بقاء اللقطات التاريخية",
          idempotencyKey: unbindKey,
        }),
      }),
    );
    expect(unbindRes.status).toBe(200);
    const unbindBody = await unbindRes.json();
    expect(unbindBody).toMatchObject({
      ok: true,
      replayed: false,
      action: "unbind",
      bound: false,
      clinicianPartyId: null,
      clinicianPartyIdBefore: ownerDoctorPartyId,
      clinicianPartyIdAfter: null,
      hrStaffIdBefore: ownerHrStaffId,
      hrStaffIdAfter: ownerHrStaffId,
    });

    // Verify users.party_id is now NULL while owner role & hr_staff link remain intact
    const { rows: [userAfterUnbind] } = await db
      .getPool()
      .query<{ role: string; party_id: number | null }>(
        `SELECT role, party_id FROM users WHERE id = $1`,
        [drAqlanOwner.id],
      );
    expect(userAfterUnbind).toEqual({ role: "admin", party_id: null });

    // Verify append-only run row + audit log row for unbind
    const { rows: runsAfter } = await db
      .getPool()
      .query<{ action: string; clinician_party_id_before: number | null; clinician_party_id_after: number | null }>(
        `SELECT action, clinician_party_id_before, clinician_party_id_after
           FROM owner_clinician_binding_runs
          WHERE owner_user_id = $1
          ORDER BY created_at ASC`,
        [drAqlanOwner.id],
      );
    expect(runsAfter).toEqual([
      {
        action: "bind",
        clinician_party_id_before: null,
        clinician_party_id_after: ownerDoctorPartyId,
      },
      {
        action: "unbind",
        clinician_party_id_before: ownerDoctorPartyId,
        clinician_party_id_after: null,
      },
    ]);

    const { rows: unlinkAudits } = await db
      .getPool()
      .query<{ action: string }>(
        `SELECT action FROM audit_log WHERE action = 'owner_identity.clinician_unlink'`,
      );
    expect(unlinkAudits).toHaveLength(1);

    // 4. Historical prescription snapshot & historical signed visit MUST remain completely untouched!
    const savedRxAfter = await db.getPrescription(createdRx.id);
    expect(savedRxAfter?.doctorPartyId).toBe(ownerDoctorPartyId);
    expect(savedRxAfter?.prescribingDoctorName).toBe(originalOwnerDoctorName);

    const historicalVisitAfter = await db.getClinicalVisit(createdVisit.id);
    expect(historicalVisitAfter?.signedBy).toBe(drAqlanOwner.username);
    expect(historicalVisitAfter?.procedures[0]?.doctorId).toBe(ownerDoctorPartyId);

    const { rows: invoiceItemsAfter } = await db
      .getPool()
      .query<{ doctor_id: number | null }>(
        `SELECT doctor_id FROM invoice_items WHERE invoice_id = $1`,
        [signedVisit.invoiceId],
      );
    expect(invoiceItemsAfter).toEqual([{ doctor_id: ownerDoctorPartyId }]);

    // 5. After unbinding, owner can no longer issue new prescriptions (403)
    const postUnbindRx = await postPrescriptionsRoute(
      new Request("http://localhost/api/prescriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId,
          diagnosis: "محاولة بعد فك الربط",
          instructionsLang: "ar",
          items: [
            {
              name: "Paracetamol",
              dose: "500mg",
              frequency: "كل 8 ساعات",
              duration: "3 أيام",
              instructions: "بعد الأكل",
            },
          ],
        }),
      }),
    );
    expect(postUnbindRx.status).toBe(403);
  });
});
