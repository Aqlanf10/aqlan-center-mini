import { randomUUID } from "node:crypto";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword, sessionCredentialVersion, type SessionPayload } from "@/lib/auth";
import { validatePostgresTestTarget } from "./_safe-target";

let mockedSession: SessionPayload | null = null;
vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return {
    ...actual,
    requireSession: vi.fn(async () => mockedSession),
  };
});

const {
  ensureSchema,
  getPool,
  resetPoolForTesting,
} = await import("@/lib/db");
const {
  resetOwnerProofPoolForTesting,
  setOwnerProofPoolForTesting,
} = await import("@/lib/owner-proof-runtime");
const {
  applyOrthoPrivacyPresetDb,
  canSessionManagePermissionKey,
  createOrthoDelegationDb,
  createOrthoPermissionRuleDb,
  isSessionTrueOwner,
  logOrthoPrivacyAudit,
  resolveSessionOrthoPermissions,
  revokeOrthoDelegationDb,
  revokeOrthoPermissionRuleDb,
} = await import("@/lib/ortho-privacy-db");
const { evaluateOrthoPermission } = await import("@/lib/ortho-privacy-server");

const privacyRoute = await import("@/app/api/settings/ortho-privacy/route");
const rulesRoute = await import("@/app/api/settings/ortho-privacy/rules/route");
const ruleIdRoute = await import("@/app/api/settings/ortho-privacy/rules/[id]/route");
const delegationsRoute = await import("@/app/api/settings/ortho-privacy/delegations/route");
const delegationIdRoute = await import("@/app/api/settings/ortho-privacy/delegations/[id]/route");
const presetsRoute = await import("@/app/api/settings/ortho-privacy/presets/route");
const meRoute = await import("@/app/api/settings/ortho-privacy/me/route");

let adminClient: Client;
let dbName = "";
const envKeys = [
  "DATABASE_URL",
  "SKIP_SEED",
  "DB_POOL_MAX",
  "OWNER_PROOF_REDEEMER_URL",
  "OWNER_PROOF_CLINIC",
  "OWNER_PROOF_ENVIRONMENT",
] as const;
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

interface TestUser {
  id: number;
  username: string;
  role: SessionPayload["role"];
  passwordHash: string;
  partyId: number | null;
  session: SessionPayload;
}

let ownerUser: TestUser;
let managerAdmin: TestUser;
let doctorFull: TestUser;
let doctorNoXray: TestUser;
let otherDoctor: TestUser;
let receptionUser: TestUser;

let patientAId: number;
let patientBId: number;
let caseAId: number;
let caseBId: number;

function makeSession(u: {
  id: number;
  username: string;
  role: SessionPayload["role"];
  passwordHash: string;
  partyId: number | null;
}): SessionPayload {
  return {
    userId: u.id,
    username: u.username,
    role: u.role,
    partyId: u.partyId,
    credentialVersion: sessionCredentialVersion(u.passwordHash),
    expiresAt: Date.now() + 3_600_000,
  };
}

function makeFakeOwnerProofPool(boundUser: TestUser | null): Pool {
  const expectedCred = boundUser ? sessionCredentialVersion(boundUser.passwordHash) : null;
  const query = async (sql: string, params?: unknown[]) => {
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith("BEGIN") || trimmed.startsWith("COMMIT") || trimmed.startsWith("ROLLBACK")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("owner_proof.current_binding")) {
      const accountId = Number(params?.[2]);
      const credVer = String(params?.[3] ?? "");
      const matched = boundUser !== null && accountId === boundUser.id && credVer === expectedCred;
      return { rows: [{ version: matched ? "gen-1" : null }], rowCount: 1 };
    }
    if (sql.includes("owner_proof.bound_owner_account")) {
      if (!boundUser) return { rows: [], rowCount: 0 };
      return { rows: [{ owner_account_id: boundUser.id, binding_version: "gen-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    connect: async () => ({
      query,
      release: () => {},
    }),
    query,
    end: async () => {},
  } as unknown as Pool;
}

function configureOwnerProof(boundUser: TestUser | null) {
  if (!boundUser) {
    delete process.env.OWNER_PROOF_REDEEMER_URL;
    delete process.env.OWNER_PROOF_CLINIC;
    delete process.env.OWNER_PROOF_ENVIRONMENT;
    setOwnerProofPoolForTesting(null);
    return;
  }
  process.env.OWNER_PROOF_REDEEMER_URL = "postgresql://test-override/owner_proof";
  process.env.OWNER_PROOF_CLINIC = "aqlan-test-clinic";
  process.env.OWNER_PROOF_ENVIRONMENT = "test";
  setOwnerProofPoolForTesting(makeFakeOwnerProofPool(boundUser));
}

async function createUser(input: {
  username: string;
  displayName: string;
  role: SessionPayload["role"];
  branch?: string | null;
  permissions?: Record<string, unknown> | null;
  withDoctorParty?: boolean;
}): Promise<TestUser> {
  const pool = getPool();
  let partyId: number | null = null;
  if (input.withDoctorParty) {
    const { rows: [party] } = await pool.query<{ id: number }>(
      `INSERT INTO parties (name, kind, is_active) VALUES ($1, 'doctor', TRUE) RETURNING id`,
      [input.displayName],
    );
    partyId = Number(party.id);
  }
  const passwordHash = await hashPassword("StrongPass#2026");
  const { rows: [user] } = await pool.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, party_id, branch, permissions)
     VALUES ($1, $2, $3, $4, TRUE, $5, $6, $7)
     RETURNING id`,
    [
      input.username,
      input.displayName,
      passwordHash,
      input.role,
      partyId,
      input.branch ?? "branch-a",
      input.permissions ? JSON.stringify(input.permissions) : null,
    ],
  );
  const base = {
    id: Number(user.id),
    username: input.username,
    role: input.role,
    passwordHash,
    partyId,
  };
  return { ...base, session: makeSession(base) };
}

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env, { allowDatabaseUrlFallback: true });
  adminClient = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await adminClient.connect();
  dbName = `aqlan_ortho_0095_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await adminClient.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
  const dbUrl = new URL(target.testUrl.toString());
  dbUrl.pathname = `/${dbName}`;
  process.env.DATABASE_URL = dbUrl.toString();
  process.env.SESSION_SECRET ||= "test-session-secret-ortho-0095-abcdefghijklmnopqrstuvwxyz012345";
  process.env.SKIP_SEED = "true";
  process.env.DB_POOL_MAX = "6";

  await resetPoolForTesting();
  await ensureSchema();

  // First user is managerAdmin (intentionally NOT owner — proves owner is NEVER inferred from first user or role='admin')
  managerAdmin = await createUser({
    username: "manager_admin",
    displayName: "مدير العيادة",
    role: "admin",
    branch: "branch-a",
  });
  ownerUser = await createUser({
    username: "verified_owner",
    displayName: "د. عقلان المالك",
    role: "admin",
    branch: "branch-a",
  });
  doctorFull = await createUser({
    username: "dr_full",
    displayName: "د. سارة تقويم",
    role: "doctor",
    branch: "branch-a",
    withDoctorParty: true,
    permissions: {
      canViewAllPatients: false,
      canAddPatient: true,
      canEditPatient: true,
      canViewPlans: true,
      canEditPlans: true,
      canViewXrays: true,
      canUploadXrays: true,
      canUseAiChat: true,
    },
  });
  doctorNoXray = await createUser({
    username: "dr_no_xray",
    displayName: "د. بلا أشعة",
    role: "doctor",
    branch: "branch-a",
    withDoctorParty: true,
    permissions: {
      canViewAllPatients: true,
      canAddPatient: true,
      canEditPatient: true,
      canViewPlans: true,
      canEditPlans: false,
      canViewXrays: false,
      canUploadXrays: false,
      canUseAiChat: true,
    },
  });
  otherDoctor = await createUser({
    username: "dr_other",
    displayName: "د. آخر",
    role: "doctor",
    branch: "branch-b",
    withDoctorParty: true,
    permissions: {
      canViewAllPatients: false,
      canEditPatient: true,
      canViewPlans: true,
      canEditPlans: true,
      canViewXrays: true,
      canUploadXrays: true,
    },
  });
  receptionUser = await createUser({
    username: "reception_1",
    displayName: "استقبال المركز",
    role: "reception",
    branch: "branch-a",
  });

  const pool = getPool();
  const { rows: [pA] } = await pool.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, primary_doctor_id) VALUES ('P-9501', 'مريض أ', $1) RETURNING id`,
    [doctorFull.partyId],
  );
  patientAId = Number(pA.id);
  const { rows: [pB] } = await pool.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, primary_doctor_id) VALUES ('P-9502', 'مريض ب', $1) RETURNING id`,
    [otherDoctor.partyId],
  );
  patientBId = Number(pB.id);

  const { rows: [cA] } = await pool.query<{ id: number }>(
    `INSERT INTO ortho_cases (patient_id, responsible_doctor_id, created_by) VALUES ($1, $2, 'verified_owner') RETURNING id`,
    [patientAId, doctorFull.partyId],
  );
  caseAId = Number(cA.id);
  const { rows: [cB] } = await pool.query<{ id: number }>(
    `INSERT INTO ortho_cases (patient_id, responsible_doctor_id, created_by) VALUES ($1, $2, 'verified_owner') RETURNING id`,
    [patientBId, otherDoctor.partyId],
  );
  caseBId = Number(cB.id);
}, 180_000);

beforeEach(async () => {
  mockedSession = null;
  configureOwnerProof(ownerUser);
  const pool = getPool();
  await pool.query(`DELETE FROM ortho_permission_rules`);
  await pool.query(`DELETE FROM ortho_permission_delegations`);
});

afterAll(async () => {
  try {
    await resetOwnerProofPoolForTesting();
    await resetPoolForTesting();
    if (adminClient && dbName) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          await adminClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
          break;
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === "55006" && attempt < 9) {
            await new Promise((r) => setTimeout(r, 100));
            continue;
          }
          throw err;
        }
      }
    }
  } finally {
    await adminClient?.end();
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

describe("Ortho Privacy Engine (Classic 0095 parity in Mini)", () => {
  it("verifies owner authority strictly via owner-proof-runtime and NEVER infers owner from role='admin' or first user", async () => {
    // Unconfigured owner proof => fail-closed for everyone including admin
    configureOwnerProof(null);
    expect(await isSessionTrueOwner(ownerUser.session)).toBe(false);
    expect(await isSessionTrueOwner(managerAdmin.session)).toBe(false);

    // Configured proof bound to ownerUser (second created user, NOT first user managerAdmin!)
    configureOwnerProof(ownerUser);
    expect(await isSessionTrueOwner(ownerUser.session)).toBe(true);
    expect(await isSessionTrueOwner(managerAdmin.session)).toBe(false);
    expect(await isSessionTrueOwner(doctorFull.session)).toBe(false);

    // Non-owner admin CANNOT create delegations or apply presets
    const delAttempt = await createOrthoDelegationDb({
      delegateUserId: String(doctorFull.id),
      allowedPermissionKeys: ["ortho.report.export"],
      allowedBranches: ["branch-a"],
      reason: "Unauthorized manager delegation attempt",
      session: managerAdmin.session,
    });
    expect(delAttempt.ok).toBe(false);
    if (!delAttempt.ok) expect(delAttempt.status).toBe(403);

    const presetAttempt = await applyOrthoPrivacyPresetDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      preset: "hide_ortho_module",
      reason: "Unauthorized preset attempt",
      session: managerAdmin.session,
    });
    expect(presetAttempt.ok).toBe(false);
    if (!presetAttempt.ok) expect(presetAttempt.status).toBe(403);
  });

  it("enforces narrowing-only rule: allow rules NEVER widen access past Mini role/user/patient ceilings", async () => {
    // Owner inserts explicit ALLOW rules trying to grant media/finance/clinical permissions
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorNoXray.id),
      permissionKey: "ortho.media.view",
      effect: "allow",
      scopeType: "global",
      reason: "Attempt to allow media for doctor without canViewXrays",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorNoXray.id),
      permissionKey: "ortho.photo.edit",
      effect: "allow",
      scopeType: "global",
      reason: "Attempt to allow photo edit for doctor without canUploadXrays",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.finance.view",
      effect: "allow",
      scopeType: "global",
      reason: "Attempt to allow finance view for doctor",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });
    await createOrthoPermissionRuleDb({
      subjectType: "role",
      subjectKey: "reception",
      permissionKey: "ortho.media.view",
      effect: "allow",
      scopeType: "global",
      reason: "Attempt to widen reception into clinical media",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.data.read",
      effect: "allow",
      scopeType: "patient",
      scopeValue: String(patientBId),
      reason: "Attempt to widen doctor into another doctor's patient",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });

    // 1. Doctor without canViewXrays remains blocked from photos/media
    const drNoXrayPerms = await resolveSessionOrthoPermissions(doctorNoXray.session, {
      patientId: String(patientAId),
      caseId: String(caseAId),
    });
    expect(drNoXrayPerms.permissions["ortho.media.view"]).toBe(false);
    expect(drNoXrayPerms.permissions["ortho.photo.edit"]).toBe(false);
    expect(drNoXrayPerms.fieldMatrix.media.canRead).toBe(false);
    const miniNoXrayEval = await evaluateOrthoPermission(
      doctorNoXray.session,
      { permission: "photos.view" },
      { patientId: patientAId, orthoCaseId: caseAId },
    );
    expect(miniNoXrayEval.allowed).toBe(false);

    // 2. Doctor cannot gain finance view
    const drFullPerms = await resolveSessionOrthoPermissions(doctorFull.session, {
      patientId: String(patientAId),
      caseId: String(caseAId),
    });
    expect(drFullPerms.permissions["ortho.finance.view"]).toBe(false);
    expect(drFullPerms.fieldMatrix.finance.canRead).toBe(false);

    // 3. Reception cannot be widened into clinical ortho module or media
    const recPerms = await resolveSessionOrthoPermissions(receptionUser.session);
    expect(recPerms.permissions["ortho.module.access"]).toBe(false);
    expect(recPerms.permissions["ortho.media.view"]).toBe(false);
    expect(recPerms.permissions["ortho.photo.edit"]).toBe(false);
    const miniRecEval = await evaluateOrthoPermission(
      receptionUser.session,
      { permission: "records.read" },
      { patientId: patientAId },
    );
    expect(miniRecEval.allowed).toBe(false);
    expect(miniRecEval.reason).toBe("clinical_session_required");

    // 4. Patient scope boundary cannot be widened by an allow rule
    const crossPatientEval = await evaluateOrthoPermission(
      doctorFull.session,
      { permission: "records.read" },
      { patientId: patientBId, orthoCaseId: caseBId },
    );
    expect(crossPatientEval.allowed).toBe(false);
    expect(crossPatientEval.reason).toBe("patient_scope_denied");
  });

  it("narrows and blocks access across all 9 scopes (global, branch, doctor, patient, case, section, tab, field, operation)", async () => {
    const scopeChecks: Array<{
      scopeType: "global" | "branch" | "doctor" | "patient" | "case" | "section" | "tab" | "field" | "operation";
      scopeValue: string | null;
      permissionKey: "ortho.report.export" | "ortho.data.read" | "ortho.diagnosis.approve";
      matchingScope: Parameters<typeof resolveSessionOrthoPermissions>[1];
      nonMatchingScope: Parameters<typeof resolveSessionOrthoPermissions>[1];
    }> = [
      {
        scopeType: "global",
        scopeValue: null,
        permissionKey: "ortho.report.export",
        matchingScope: { patientId: String(patientAId), caseId: String(caseAId) },
        nonMatchingScope: { patientId: String(patientAId), caseId: String(caseAId) },
      },
      {
        scopeType: "branch",
        scopeValue: "branch-a",
        permissionKey: "ortho.report.export",
        matchingScope: { branchId: "branch-a" },
        nonMatchingScope: { branchId: "branch-b" },
      },
      {
        scopeType: "doctor",
        scopeValue: "د. سارة تقويم",
        permissionKey: "ortho.report.export",
        matchingScope: { doctorName: "د. سارة تقويم" },
        nonMatchingScope: { doctorName: "د. آخر" },
      },
      {
        scopeType: "patient",
        scopeValue: String(patientAId),
        permissionKey: "ortho.report.export",
        matchingScope: { patientId: String(patientAId) },
        nonMatchingScope: { patientId: String(patientBId) },
      },
      {
        scopeType: "case",
        scopeValue: `ORT-P-9501-${caseAId}`,
        permissionKey: "ortho.report.export",
        matchingScope: { caseId: String(caseAId), caseNumber: `ORT-P-9501-${caseAId}` },
        nonMatchingScope: { caseId: String(caseBId), caseNumber: `ORT-P-9502-${caseBId}` },
      },
      {
        scopeType: "section",
        scopeValue: "diagnosis",
        permissionKey: "ortho.data.read",
        matchingScope: { section: "diagnosis" },
        nonMatchingScope: { section: "exam" },
      },
      {
        scopeType: "tab",
        scopeValue: "plan",
        permissionKey: "ortho.data.read",
        matchingScope: { tab: "plan" },
        nonMatchingScope: { tab: "exam" },
      },
      {
        scopeType: "field",
        scopeValue: "medical_history",
        permissionKey: "ortho.data.read",
        matchingScope: { field: "medical_history" },
        nonMatchingScope: { field: "clinical_exam" },
      },
      {
        scopeType: "operation",
        scopeValue: "approve",
        permissionKey: "ortho.diagnosis.approve",
        matchingScope: { operation: "approve" },
        nonMatchingScope: { operation: "read" },
      },
    ];

    for (const sc of scopeChecks) {
      await getPool().query(`DELETE FROM ortho_permission_rules`);
      await createOrthoPermissionRuleDb({
        subjectType: "user",
        subjectKey: String(doctorFull.id),
        permissionKey: sc.permissionKey,
        effect: "deny",
        scopeType: sc.scopeType,
        scopeValue: sc.scopeValue,
        reason: `Test deny at scope ${sc.scopeType}`,
        createdBy: ownerUser.username,
        grantedByIsOwner: true,
      });

      const denied = await resolveSessionOrthoPermissions(doctorFull.session, sc.matchingScope);
      expect(denied.permissions[sc.permissionKey], `expected deny at scope=${sc.scopeType}`).toBe(false);

      if (sc.scopeType !== "global") {
        const allowed = await resolveSessionOrthoPermissions(doctorFull.session, sc.nonMatchingScope);
        expect(allowed.permissions[sc.permissionKey], `expected allow outside scope=${sc.scopeType}`).toBe(true);
      }
    }

    // Verify integration with Mini's `evaluateOrthoPermission` (narrowing-only on existing Ortho Studio)
    await getPool().query(`DELETE FROM ortho_permission_rules`);
    const beforeNarrow = await evaluateOrthoPermission(
      doctorFull.session,
      { permission: "reports.export" },
      { patientId: patientAId, orthoCaseId: caseAId },
    );
    expect(beforeNarrow.allowed).toBe(true);

    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.report.export",
      effect: "deny",
      scopeType: "patient",
      scopeValue: String(patientAId),
      reason: "Block export for patient A",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });

    const afterNarrow = await evaluateOrthoPermission(
      doctorFull.session,
      { permission: "reports.export" },
      { patientId: patientAId, orthoCaseId: caseAId },
    );
    expect(afterNarrow.allowed).toBe(false);
    expect(afterNarrow.reason).toBe("ortho_privacy_rule_denied");

    // Expired rule must have zero effect
    await getPool().query(`DELETE FROM ortho_permission_rules`);
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.report.export",
      effect: "deny",
      scopeType: "global",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      reason: "Already expired rule",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });
    const expiredCheck = await evaluateOrthoPermission(
      doctorFull.session,
      { permission: "reports.export" },
      { patientId: patientAId, orthoCaseId: caseAId },
    );
    expect(expiredCheck.allowed).toBe(true);
  });

  it("enforces bounded owner delegations, anti-self-escalation, and owner-rule protection", async () => {
    // Owner places a sovereign deny rule on doctorFull
    const ownerRuleId = await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.report.export",
      effect: "deny",
      scopeType: "branch",
      scopeValue: "branch-a",
      reason: "Owner sovereign restriction",
      createdBy: ownerUser.username,
      grantedByIsOwner: true,
    });

    // Owner grants bounded delegation to managerAdmin for ortho.report.export in branch-a ONLY
    const del = await createOrthoDelegationDb({
      delegateUserId: String(managerAdmin.id),
      allowedPermissionKeys: ["ortho.report.export"],
      allowedBranches: ["branch-a"],
      reason: "Branch A export governance",
      session: ownerUser.session,
    });
    expect(del.ok).toBe(true);

    // Delegate CAN manage ortho.report.export in branch-a for doctorFull
    const okGate = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "user",
      String(doctorFull.id),
      "branch",
      "branch-a",
    );
    expect(okGate.allowed).toBe(true);

    // Delegate CANNOT manage outside allowed branch
    const wrongBranch = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "user",
      String(doctorFull.id),
      "branch",
      "branch-b",
    );
    expect(wrongBranch.allowed).toBe(false);

    // Delegate CANNOT manage non-delegated permission
    const wrongPerm = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.diagnosis.approve",
      "user",
      String(doctorFull.id),
      "branch",
      "branch-a",
    );
    expect(wrongPerm.allowed).toBe(false);

    // Delegate CANNOT modify own permissions, admin role, or verified owner
    const selfGate = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "user",
      String(managerAdmin.id),
      "branch",
      "branch-a",
    );
    expect(selfGate.allowed).toBe(false);

    const adminRoleGate = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "role",
      "admin",
      "branch",
      "branch-a",
    );
    expect(adminRoleGate.allowed).toBe(false);

    const targetOwnerGate = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "user",
      String(ownerUser.id),
      "branch",
      "branch-a",
    );
    expect(targetOwnerGate.allowed).toBe(false);

    // Delegate CANNOT revoke owner-authored rule
    const revokeOwnerRule = await revokeOrthoPermissionRuleDb(ownerRuleId, managerAdmin.session);
    expect(revokeOwnerRule.ok).toBe(false);
    if (!revokeOwnerRule.ok) expect(revokeOwnerRule.status).toBe(403);

    // Delegate CAN create & revoke their own delegated rule
    const delegateRuleId = await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.report.export",
      effect: "deny",
      scopeType: "branch",
      scopeValue: "branch-a",
      reason: "Delegated rule",
      createdBy: managerAdmin.username,
      grantedByIsOwner: false,
    });
    const revokeOwn = await revokeOrthoPermissionRuleDb(delegateRuleId, managerAdmin.session);
    expect(revokeOwn.ok).toBe(true);

    // Owner revokes delegation -> delegate immediately loses management access
    if (del.ok) {
      const revDel = await revokeOrthoDelegationDb(del.id, ownerUser.session);
      expect(revDel.ok).toBe(true);
    }
    const afterRevokeGate = await canSessionManagePermissionKey(
      managerAdmin.session,
      "ortho.report.export",
      "user",
      String(doctorFull.id),
      "branch",
      "branch-a",
    );
    expect(afterRevokeGate.allowed).toBe(false);
  });

  it("enforces append-only immutability on ortho_permission_audit_logs (UPDATE, DELETE, TRUNCATE rejected)", async () => {
    const auditId = await logOrthoPrivacyAudit({
      actorId: String(ownerUser.id),
      actorName: ownerUser.username,
      actorRole: ownerUser.role,
      action: "DENY",
      subjectType: "user",
      subjectKey: String(doctorFull.id),
      permissionKey: "ortho.report.export",
      scopeType: "global",
      reason: "Immutable test row",
      details: "Audit immutability verification",
    });

    const pool = getPool();
    await expect(
      pool.query(`UPDATE ortho_permission_audit_logs SET reason = 'tampered' WHERE id = $1`, [auditId]),
    ).rejects.toThrow(/append-only/i);

    await expect(
      pool.query(`DELETE FROM ortho_permission_audit_logs WHERE id = $1`, [auditId]),
    ).rejects.toThrow(/append-only/i);

    await expect(pool.query(`TRUNCATE TABLE ortho_permission_audit_logs`)).rejects.toThrow(/append-only/i);
  });

  it("exercises all ortho-privacy HTTP routes with owner vs non-owner enforcement", async () => {
    // 1. Unauthenticated => 401
    mockedSession = null;
    const unauth = await privacyRoute.GET();
    expect(unauth.status).toBe(401);

    // 2. Non-owner manager without delegation => 403 on config & delegation creation
    mockedSession = managerAdmin.session;
    const mgrGet = await privacyRoute.GET();
    expect(mgrGet.status).toBe(403);

    const mgrDelPost = await delegationsRoute.POST(
      new Request("http://localhost/api/settings/ortho-privacy/delegations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          delegateUserId: String(doctorFull.id),
          allowedPermissionKeys: ["ortho.report.export"],
          allowedBranches: ["branch-a"],
          reason: "Manager cannot delegate",
        }),
      }),
    );
    expect(mgrDelPost.status).toBe(403);

    // 3. Verified Owner => 200 GET, 201 create rule, 200 DELETE rule, 201 create delegation, 200 DELETE delegation, 200 preset
    mockedSession = ownerUser.session;
    const ownerGet = await privacyRoute.GET();
    expect(ownerGet.status).toBe(200);
    const ownerCfg = (await ownerGet.json()) as { isOwner: boolean; staff: Array<{ username: string; is_owner: boolean }> };
    expect(ownerCfg.isOwner).toBe(true);
    expect(ownerCfg.staff.find((s) => s.username === ownerUser.username)?.is_owner).toBe(true);
    expect(ownerCfg.staff.find((s) => s.username === managerAdmin.username)?.is_owner).toBe(false);

    const createRuleRes = await rulesRoute.POST(
      new Request("http://localhost/api/settings/ortho-privacy/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subjectType: "user",
          subjectKey: String(doctorFull.id),
          permissionKey: "ortho.report.print",
          effect: "deny",
          scopeType: "patient",
          scopeValue: String(patientAId),
          reason: "Route test deny print",
        }),
      }),
    );
    expect(createRuleRes.status).toBe(201);
    const { id: createdRuleId } = (await createRuleRes.json()) as { id: string };

    // Verify /me reflects narrowed permission for doctorFull on patientA
    mockedSession = doctorFull.session;
    const meRes = await meRoute.GET(
      new Request(`http://localhost/api/settings/ortho-privacy/me?patientId=${patientAId}`),
    );
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as { permissions: Record<string, boolean> };
    expect(meData.permissions["ortho.report.print"]).toBe(false);
    expect(meData.permissions["ortho.data.read"]).toBe(true);

    // Owner revokes rule
    mockedSession = ownerUser.session;
    const delRuleRes = await ruleIdRoute.DELETE(
      new Request(`http://localhost/api/settings/ortho-privacy/rules/${createdRuleId}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Revoke after verification" }),
      }),
      { params: Promise.resolve({ id: createdRuleId }) },
    );
    expect(delRuleRes.status).toBe(200);

    // Owner creates and revokes delegation via routes
    const createDelRes = await delegationsRoute.POST(
      new Request("http://localhost/api/settings/ortho-privacy/delegations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          delegateUserId: String(managerAdmin.id),
          allowedPermissionKeys: ["ortho.report.export"],
          allowedBranches: ["branch-a"],
          reason: "Route delegation test",
        }),
      }),
    );
    expect(createDelRes.status).toBe(201);
    const { id: delId } = (await createDelRes.json()) as { id: string };

    const delDelRes = await delegationIdRoute.DELETE(
      new Request(`http://localhost/api/settings/ortho-privacy/delegations/${delId}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: delId }) },
    );
    expect(delDelRes.status).toBe(200);

    // Owner applies preset
    const presetRes = await presetsRoute.POST(
      new Request("http://localhost/api/settings/ortho-privacy/presets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subjectType: "user",
          subjectKey: String(doctorFull.id),
          preset: "hide_ortho_module",
          reason: "Test hide preset",
        }),
      }),
    );
    expect(presetRes.status).toBe(200);

    mockedSession = doctorFull.session;
    const meHiddenRes = await meRoute.GET(new Request("http://localhost/api/settings/ortho-privacy/me"));
    const meHidden = (await meHiddenRes.json()) as { permissions: Record<string, boolean> };
    expect(meHidden.permissions["ortho.module.access"]).toBe(false);
    expect(meHidden.permissions["ortho.data.read"]).toBe(false);
  });
});
