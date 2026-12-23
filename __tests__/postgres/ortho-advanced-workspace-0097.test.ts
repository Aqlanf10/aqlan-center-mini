import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword, sessionCredentialVersion, type SessionPayload } from "@/lib/auth";
import type { MeasurementAnalysis, PatientCase } from "@/lib/orthocore/types";
import { detectVerifiedOrthoMediaExtension } from "@/lib/ortho-media-verify";
import { validatePostgresTestTarget } from "./_safe-target";

let mockedSession: SessionPayload | null = null;
vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return {
    ...actual,
    requireSession: vi.fn(async () => mockedSession),
  };
});

const { ensureSchema, getPool, resetPoolForTesting } = await import("@/lib/db");
const { linkAdjustmentPhoto, setAdjustmentLock } = await import("@/lib/ortho-adjustment-photos-db");
const { createOrthoPermissionRuleDb } = await import("@/lib/ortho-privacy-db");
const { getHydratedOrthoWorkspace } = await import("@/lib/ortho-workspace-db");

const nativeWorkspaceRoute = await import("@/app/api/ortho/workspace/[patientId]/route");
const workspaceRoute = await import("@/app/api/ortho/[id]/workspace/route");
const mediaRoute = await import("@/app/api/ortho/[id]/media/route");
const derivedRoute = await import("@/app/api/ortho/[id]/media/derived/route");
const draftRoute = await import("@/app/api/ortho/[id]/adjustments/draft/route");
const localAiRoute = await import("@/app/api/ai/aqlan-ortho/route");

let adminClient: Client;
let dbName = "";
let tempDocsDir = "";

const envKeys = ["DATABASE_URL", "SKIP_SEED", "DB_POOL_MAX", "DOCUMENTS_DIR"] as const;
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

interface TestUser {
  id: number;
  username: string;
  role: SessionPayload["role"];
  passwordHash: string;
  partyId: number | null;
  session: SessionPayload;
}

let doctor1: TestUser;
let doctor2: TestUser;
let unrelatedDoctor: TestUser;
let receptionUser: TestUser;
let patientId: number;
let caseId: number;

// Valid minimal 1x1 PNG with IHDR chunk (passes strict PNG magic-byte + IHDR verification)
const VALID_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString("base64")}`;

const TWENTY_FIVE_CEPH_LANDMARKS: Record<string, { x: number; y: number }> = {
  S: { x: 0.43, y: 0.36 },
  N: { x: 0.72, y: 0.35 },
  Ba: { x: 0.29, y: 0.51 },
  Po: { x: 0.31, y: 0.43 },
  Or: { x: 0.69, y: 0.45 },
  Ar: { x: 0.35, y: 0.49 },
  Co: { x: 0.34, y: 0.46 },
  ANS: { x: 0.75, y: 0.52 },
  PNS: { x: 0.5, y: 0.52 },
  A: { x: 0.73, y: 0.56 },
  B: { x: 0.69, y: 0.72 },
  Pog: { x: 0.7, y: 0.77 },
  D: { x: 0.68, y: 0.75 },
  Gn: { x: 0.68, y: 0.8 },
  Me: { x: 0.64, y: 0.81 },
  Go: { x: 0.37, y: 0.68 },
  U1Tip: { x: 0.76, y: 0.63 },
  U1Apex: { x: 0.71, y: 0.54 },
  L1Tip: { x: 0.73, y: 0.61 },
  L1Apex: { x: 0.69, y: 0.71 },
  U6: { x: 0.57, y: 0.59 },
  L6: { x: 0.57, y: 0.61 },
  Pn: { x: 0.85, y: 0.52 },
  Sn: { x: 0.78, y: 0.55 },
  Ls: { x: 0.79, y: 0.59 },
  Li: { x: 0.78, y: 0.66 },
  PogS: { x: 0.76, y: 0.78 },
};

async function createUser(input: {
  username: string;
  displayName: string;
  role: SessionPayload["role"];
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
  const passwordHash = await hashPassword("ClinicalPass#2026");
  const { rows: [user] } = await pool.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, party_id, permissions)
     VALUES ($1, $2, $3, $4, TRUE, $5, $6)
     RETURNING id`,
    [
      input.username,
      input.displayName,
      passwordHash,
      input.role,
      partyId,
      input.permissions ? JSON.stringify(input.permissions) : null,
    ],
  );
  const session: SessionPayload = {
    userId: Number(user.id),
    username: input.username,
    role: input.role,
    partyId,
    credentialVersion: sessionCredentialVersion(passwordHash),
    expiresAt: Date.now() + 3_600_000,
  };
  return { id: Number(user.id), username: input.username, role: input.role, passwordHash, partyId, session };
}

beforeAll(async () => {
  const target = validatePostgresTestTarget(process.env, { allowDatabaseUrlFallback: true });
  adminClient = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
  await adminClient.connect();
  dbName = `aqlan_ortho_0097_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await adminClient.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
  const dbUrl = new URL(target.testUrl.toString());
  dbUrl.pathname = `/${dbName}`;
  tempDocsDir = mkdtempSync(join(tmpdir(), "aqlan-ortho-0097-docs-"));

  process.env.DATABASE_URL = dbUrl.toString();
  process.env.SESSION_SECRET ||= "test-session-secret-ortho-0097-abcdefghijklmnopqrstuvwxyz012345";
  process.env.SKIP_SEED = "true";
  process.env.DB_POOL_MAX = "6";
  process.env.DOCUMENTS_DIR = tempDocsDir;

  await resetPoolForTesting();
  await ensureSchema();

  doctor1 = await createUser({
    username: "dr_primary",
    displayName: "د. أول تقويم",
    role: "doctor",
    withDoctorParty: true,
    permissions: {
      canViewAllPatients: true,
      canEditPatient: true,
      canViewPlans: true,
      canEditPlans: true,
      canViewXrays: true,
      canUploadXrays: true,
      canUseAiChat: true,
    },
  });
  doctor2 = await createUser({
    username: "dr_second",
    displayName: "د. ثانٍ مراجع",
    role: "doctor",
    withDoctorParty: true,
    permissions: {
      canViewAllPatients: true,
      canEditPatient: true,
      canViewPlans: true,
      canEditPlans: true,
      canViewXrays: true,
      canUploadXrays: true,
      canUseAiChat: true,
    },
  });
  unrelatedDoctor = await createUser({
    username: "dr_unrelated",
    displayName: "د. خارج النطاق",
    role: "doctor",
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
    username: "reception_0097",
    displayName: "استقبال",
    role: "reception",
  });

  const pool = getPool();
  const { rows: [p] } = await pool.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, primary_doctor_id) VALUES ('P-9701', 'مريض التقويم المتقدم', $1) RETURNING id`,
    [doctor1.partyId],
  );
  patientId = Number(p.id);
  const { rows: [c] } = await pool.query<{ id: number }>(
    `INSERT INTO ortho_cases (patient_id, responsible_doctor_id, created_by) VALUES ($1, $2, 'dr_primary') RETURNING id`,
    [patientId, doctor1.partyId],
  );
  caseId = Number(c.id);
}, 180_000);

beforeEach(async () => {
  mockedSession = null;
  const pool = getPool();
  await pool.query(`DELETE FROM ortho_case_workspaces`);
  await pool.query(`DELETE FROM ortho_permission_rules`);
});

afterAll(async () => {
  try {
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
    if (tempDocsDir) {
      rmSync(tempDocsDir, { recursive: true, force: true });
    }
  } finally {
    await adminClient?.end();
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

describe("Advanced Ortho Workspace, Media & Local-Only AI (Classic 0097 parity in Mini)", () => {
  it("enforces optimistic concurrency (409 version_conflict), idempotency, diagnosis/plan approval locks, and default FALSE photo consent", async () => {
    mockedSession = doctor1.session;

    // Initial GET hydrates baseline with educational_photo_consent = FALSE
    const getRes = await workspaceRoute.GET(new Request(`http://localhost/api/ortho/${caseId}/workspace`), {
      params: Promise.resolve({ id: String(caseId) }),
    });
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as {
      version: number;
      governance: { educationalPhotoConsent: boolean };
      workspace: PatientCase;
    };
    expect(initial.version).toBe(1);
    expect(initial.governance.educationalPhotoConsent).toBe(false);
    expect(initial.workspace.consents.photoEducationalConsent).toBe(false);

    // Generic save attempting to sneak photoEducationalConsent = true MUST NOT flip educational_photo_consent!
    const ws1: PatientCase = {
      ...initial.workspace,
      consents: { ...initial.workspace.consents, photoEducationalConsent: true },
      diagnosis: {
        ...initial.workspace.diagnosis,
        skeletalClass: "Class II",
        dentalClass: "Class II div 1",
        objectiveFindingsSummary: "Overjet 5mm",
      },
    };
    const save1Res = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "update_diagnosis",
          expectedVersion: 1,
          clientRequestId: "req-ws-1",
          workspace: ws1,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(save1Res.status).toBe(200);
    const save1 = (await save1Res.json()) as { version: number; workspace: PatientCase };
    expect(save1.version).toBe(1);
    expect(save1.workspace.consents.photoEducationalConsent).toBe(false);

    // Check DB column directly: educational_photo_consent is still FALSE
    const { rows: [dbWs1] } = await getPool().query<{ educational_photo_consent: boolean }>(
      `SELECT educational_photo_consent FROM ortho_case_workspaces WHERE case_id = $1`,
      [caseId],
    );
    expect(dbWs1.educational_photo_consent).toBe(false);

    // Idempotent replay with same clientRequestId succeeds without bumping version
    const replayRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "update_diagnosis",
          expectedVersion: 1,
          clientRequestId: "req-ws-1",
          workspace: ws1,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(replayRes.status).toBe(200);
    const replay = (await replayRes.json()) as { idempotentReplay: boolean; version: number };
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.version).toBe(1);

    // Approve diagnosis -> bumps version to 2 and audits ortho.diagnosis.approve
    const approveDiagRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_diagnosis",
          expectedVersion: 1,
          workspace: save1.workspace,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(approveDiagRes.status).toBe(200);
    const diagApproved = (await approveDiagRes.json()) as { version: number; workspace: PatientCase };
    expect(diagApproved.version).toBe(2);
    expect(diagApproved.workspace.diagnosis.approvedBy).toBe(doctor1.username);

    // Stale expectedVersion = 1 => 409 version_conflict!
    const staleRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "update_plan",
          expectedVersion: 1,
          workspace: diagApproved.workspace,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(staleRes.status).toBe(409);
    const staleBody = (await staleRes.json()) as { code: string; currentVersion: number };
    expect(staleBody.code).toBe("version_conflict");
    expect(staleBody.currentVersion).toBe(2);

    // Modifying approved diagnosis without reopen permission => 409 locked_diagnosis
    const editLockedDiag = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "update_diagnosis",
          expectedVersion: 2,
          workspace: {
            ...diagApproved.workspace,
            diagnosis: { ...diagApproved.workspace.diagnosis, skeletalClass: "Class III" },
          },
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(editLockedDiag.status).toBe(409);

    // Approve treatment plan -> version 3
    const approvePlanRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_plan",
          expectedVersion: 2,
          workspace: diagApproved.workspace,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(approvePlanRes.status).toBe(200);
    const planApproved = (await approvePlanRes.json()) as { version: number; workspace: PatientCase };
    expect(planApproved.version).toBe(3);
    expect(planApproved.workspace.treatmentPlan.approvedBy).toBe(doctor1.username);

    // Explicit update_consent flips educational_photo_consent = TRUE and writes ortho.consent.update audit
    const consentRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "update_consent",
          expectedVersion: 3,
          educationalPhotoConsent: true,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(consentRes.status).toBe(200);
    const consentBody = (await consentRes.json()) as { version: number; workspace: PatientCase };
    expect(consentBody.version).toBe(4);
    expect(consentBody.workspace.consents.photoEducationalConsent).toBe(true);

    const { rows: audits } = await getPool().query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity = 'ortho_case' AND entity_id = $1`,
      [String(caseId)],
    );
    const actions = audits.map((a) => a.action);
    expect(actions).toContain("ortho.diagnosis.approve");
    expect(actions).toContain("ortho.plan.approve");
    expect(actions).toContain("ortho.consent.update");
  });

  it("enforces calibrated >= 24 landmarks and one responsible clinician with optional distinct second cephalometric approval (approve_ceph)", async () => {
    mockedSession = doctor1.session;
    const base = (await getHydratedOrthoWorkspace(caseId))!.workspace;

    // 1. Uncalibrated ceph rejected
    const uncalibratedCeph: MeasurementAnalysis = {
      id: "ceph-t0-1",
      version: 1,
      stage: "T0",
      analysisType: "cephalometric",
      analysisSystem: "steiner",
      templateName: "Steiner",
      normSource: "Steiner 1953",
      calibrationValid: false,
      calibrationSource: "none",
      landmarks: TWENTY_FIVE_CEPH_LANDMARKS,
      metrics: [],
      examiner: doctor1.username,
      createdAt: new Date().toISOString(),
    };
    const badCalRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_ceph",
          expectedVersion: 1,
          workspace: { ...base, analyses: [uncalibratedCeph] },
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(badCalRes.status).toBe(400);

    // 2. Fewer than 24 landmarks rejected
    const fewLandmarks = Object.fromEntries(Object.entries(TWENTY_FIVE_CEPH_LANDMARKS).slice(0, 15));
    const badLmRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_ceph",
          expectedVersion: 1,
          workspace: {
            ...base,
            analyses: [{ ...uncalibratedCeph, calibrationValid: true, pixelsPerMm: 6.2, landmarks: fewLandmarks }],
          },
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(badLmRes.status).toBe(400);

    // 3. Valid calibrated 27-landmark ceph: Doctor 1 signs 1st approval -> pending_second_approval (NOT fully approved yet!)
    const validCeph: MeasurementAnalysis = {
      ...uncalibratedCeph,
      calibrationValid: true,
      pixelsPerMm: 6.2,
      calibrationSource: "30mm ruler",
      landmarks: TWENTY_FIVE_CEPH_LANDMARKS,
    };
    const firstAppRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_ceph",
          expectedVersion: 1,
          workspace: { ...base, analyses: [validCeph] },
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(firstAppRes.status).toBe(200);
    const firstBody = (await firstAppRes.json()) as { version: number; workspace: PatientCase };
    const firstCeph = firstBody.workspace.analyses.find((a) => a.id === "ceph-t0-1")!;
    expect(firstCeph.approvedBy).toBe(doctor1.username);
    expect(firstCeph.secondaryApprovedBy).toBeUndefined();
    expect(firstCeph.approvalStatus).toBe("approved");

    const { rows: [rowAfterFirst] } = await getPool().query<{
      ceph_calibrated: boolean;
      ceph_landmark_count: number;
      ceph_clinician_approved: boolean;
      ceph_approved_by: string | null;
      ceph_approved_by_user_id: number | null;
      ceph_second_approved_by: string | null;
    }>(`SELECT ceph_calibrated, ceph_landmark_count, ceph_clinician_approved, ceph_approved_by, ceph_approved_by_user_id, ceph_second_approved_by FROM ortho_case_workspaces WHERE case_id = $1`, [caseId]);
    expect(rowAfterFirst.ceph_calibrated).toBe(true);
    expect(rowAfterFirst.ceph_landmark_count).toBeGreaterThanOrEqual(24);
    expect(rowAfterFirst.ceph_clinician_approved).toBe(true);
    expect(rowAfterFirst.ceph_approved_by).toBe(doctor1.username);
    expect(rowAfterFirst.ceph_approved_by_user_id).toBe(doctor1.id);
    expect(rowAfterFirst.ceph_second_approved_by).toBeNull();

    // 4. Same clinician (doctor1) attempting 2nd approval MUST fail (400 dual_approval_same_clinician)
    const sameDocRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_ceph",
          expectedVersion: firstBody.version,
          workspace: firstBody.workspace,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(sameDocRes.status).toBe(400);
    expect(((await sameDocRes.json()) as { code: string }).code).toBe("dual_approval_same_clinician");

    // 5. Distinct second clinician (doctor2) signs 2nd approval -> ceph_clinician_approved = TRUE!
    mockedSession = doctor2.session;
    const secondAppRes = await workspaceRoute.PUT(
      new Request(`http://localhost/api/ortho/${caseId}/workspace`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "approve_ceph",
          expectedVersion: firstBody.version,
          workspace: firstBody.workspace,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(secondAppRes.status).toBe(200);
    const secondBody = (await secondAppRes.json()) as { version: number; workspace: PatientCase };
    const secondCeph = secondBody.workspace.analyses.find((a) => a.id === "ceph-t0-1")!;
    expect(secondCeph.approvedBy).toBe(doctor1.username);
    expect(secondCeph.secondaryApprovedBy).toBe(doctor2.username);
    expect(secondCeph.approvalStatus).toBe("approved");

    const { rows: [rowAfterSecond] } = await getPool().query<{
      ceph_clinician_approved: boolean;
      ceph_approved_by_user_id: number | null;
      ceph_second_approved_by: string | null;
      ceph_second_approved_by_user_id: number | null;
    }>(
      `SELECT ceph_clinician_approved, ceph_approved_by_user_id, ceph_second_approved_by, ceph_second_approved_by_user_id FROM ortho_case_workspaces WHERE case_id = $1`,
      [caseId],
    );
    expect(rowAfterSecond.ceph_clinician_approved).toBe(true);
    expect(rowAfterSecond.ceph_approved_by_user_id).toBe(doctor1.id);
    expect(rowAfterSecond.ceph_second_approved_by).toBe(doctor2.username);
    expect(rowAfterSecond.ceph_second_approved_by_user_id).toBe(doctor2.id);

    // 6. DB CHECK constraint directly prevents forged single-doctor approval
    await expect(
      getPool().query(
        `UPDATE ortho_case_workspaces SET ceph_second_approved_by = ceph_approved_by WHERE case_id = $1`,
        [caseId],
      ),
    ).rejects.toThrow();
  });

  it("handles idempotent draft adjustments, binary media verification, non-destructive derived media, and locked-adjustment 409", async () => {
    // Unit check binary magic-byte verifier for DICOM, STL, OBJ, PLY, and spoofed files
    const dcmBytes = Buffer.alloc(140);
    dcmBytes.write("DICM", 128, "ascii");
    expect(detectVerifiedOrthoMediaExtension("scan.dcm", "application/octet-stream", dcmBytes)).toBe("dcm");
    const asciiStl = Buffer.from("solid mesh\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nendloop\nendfacet\nendsolid\n");
    expect(detectVerifiedOrthoMediaExtension("arch.stl", "application/octet-stream", asciiStl)).toBe("stl");
    const objBytes = Buffer.from("v 0.0 1.0 2.0\nv 1.0 0.0 0.0\nv 0.0 0.0 1.0\nf 1 2 3\n");
    expect(detectVerifiedOrthoMediaExtension("cast.obj", "text/plain", objBytes)).toBe("obj");
    const plyBytes = Buffer.from("ply\nformat ascii 1.0\nelement vertex 1\nend_header\n0 0 0\n");
    expect(detectVerifiedOrthoMediaExtension("cast.ply", "application/octet-stream", plyBytes)).toBe("ply");
    expect(detectVerifiedOrthoMediaExtension("fake.png", "image/png", Buffer.from("not a png executable payload"))).toBeNull();

    // Reception blocked from draft adjustment and media routes (preserve Mini restriction)
    mockedSession = receptionUser.session;
    const recDraft = await draftRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/adjustments/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientRequestKey: "rec-should-fail" }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(recDraft.status).toBe(403);

    // Unrelated doctor blocked by canAccessPatient
    mockedSession = unrelatedDoctor.session;
    const unrelDraft = await draftRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/adjustments/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientRequestKey: "unrel-should-fail" }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(unrelDraft.status).toBe(403);

    // Doctor 1 creates idempotent draft adjustment
    mockedSession = doctor1.session;
    const draft1Res = await draftRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/adjustments/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientRequestKey: "draft-key-001" }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(draft1Res.status).toBe(201);
    const draft1 = (await draft1Res.json()) as { adjustmentId: number; idempotentHit: boolean; isDraft: boolean };
    expect(draft1.idempotentHit).toBe(false);
    expect(draft1.isDraft).toBe(true);

    const draft2Res = await draftRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/adjustments/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientRequestKey: "draft-key-001" }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(draft2Res.status).toBe(200);
    const draft2 = (await draft2Res.json()) as { adjustmentId: number; idempotentHit: boolean };
    expect(draft2.idempotentHit).toBe(true);
    expect(draft2.adjustmentId).toBe(draft1.adjustmentId);

    // Spoofed PNG upload rejected with 415
    const badForm = new FormData();
    badForm.set("file", new File([Buffer.from("MZ-fake-executable-bytes")], "evil.png", { type: "image/png" }));
    const badUpload = await mediaRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media`, { method: "POST", body: badForm }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(badUpload.status).toBe(415);

    // Valid PNG upload succeeds and binds to draft adjustment
    const okForm = new FormData();
    okForm.set("file", new File([VALID_PNG_BYTES], "frontal.png", { type: "image/png" }));
    okForm.set("title", "Frontal Photo");
    okForm.set("adjustmentId", String(draft1.adjustmentId));
    const okUpload = await mediaRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media`, { method: "POST", body: okForm }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(okUpload.status).toBe(201);
    const uploaded = (await okUpload.json()) as { documentId: number };

    // Link adjustment photo
    await linkAdjustmentPhoto({
      adjustmentId: draft1.adjustmentId,
      caseId,
      patientId,
      documentId: uploaded.documentId,
      photoStage: "progress",
      capturePhase: "after_procedure",
      photoView: "intraoral_frontal",
      caption: "Original",
      isDerived: false,
      uploadedBy: doctor1.username,
    });

    // Derived photo save succeeds on unlocked adjustment & preserves parent_document_id
    const derivedOkRes = await derivedRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media/derived`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dataUrl: VALID_PNG_DATA_URL,
          baseName: "frontal-cropped",
          parentDocumentId: uploaded.documentId,
          adjustmentId: draft1.adjustmentId,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(derivedOkRes.status).toBe(201);
    const derivedOk = (await derivedOkRes.json()) as { documentId: number; parentDocumentId: number };
    expect(derivedOk.documentId).not.toBe(uploaded.documentId);
    expect(derivedOk.parentDocumentId).toBe(uploaded.documentId);

    // Reception blocked from derived media
    mockedSession = receptionUser.session;
    const recDerived = await derivedRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media/derived`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dataUrl: VALID_PNG_DATA_URL,
          parentDocumentId: uploaded.documentId,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(recDerived.status).toBe(403);

    // Lock the adjustment -> derived media save MUST return 409!
    mockedSession = doctor1.session;
    await setAdjustmentLock({ adjustmentId: draft1.adjustmentId, locked: true, actor: doctor1.username });
    const derivedLockedRes = await derivedRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media/derived`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dataUrl: VALID_PNG_DATA_URL,
          baseName: "should-fail-locked",
          parentDocumentId: uploaded.documentId,
          adjustmentId: draft1.adjustmentId,
        }),
      }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(derivedLockedRes.status).toBe(409);

    // Direct upload to locked adjustment MUST ALSO return 409!
    const lockedForm = new FormData();
    lockedForm.set("file", new File([VALID_PNG_BYTES], "locked.png", { type: "image/png" }));
    lockedForm.set("adjustmentId", String(draft1.adjustmentId));
    const lockedUploadRes = await mediaRoute.POST(
      new Request(`http://localhost/api/ortho/${caseId}/media`, { method: "POST", body: lockedForm }),
      { params: Promise.resolve({ id: String(caseId) }) },
    );
    expect(lockedUploadRes.status).toBe(409);
  });

  it("enforces local-only AI: rejects external mode (403 external_ai_forbidden), logs append-only local usage, and NEVER auto-approves", async () => {
    mockedSession = doctor1.session;

    // 1. Reject external_educational mode
    const extRes = await localAiRoute.POST(
      new Request("http://localhost/api/ai/aqlan-ortho", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "external_educational", action: "general_education", query: "Steiner ANB" }),
      }),
    );
    expect(extRes.status).toBe(403);
    expect(((await extRes.json()) as { code: string }).code).toBe("external_ai_forbidden");

    // 2. Reject external cloud provider flag
    const cloudRes = await localAiRoute.POST(
      new Request("http://localhost/api/ai/aqlan-ortho", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "local_deterministic", provider: "gemini", action: "templates" }),
      }),
    );
    expect(cloudRes.status).toBe(403);
    expect(((await cloudRes.json()) as { code: string }).code).toBe("external_ai_forbidden");

    // 3. Local completeness_audit runs strictly locally, returns draftOnly: true, autoApproved: false
    const auditRes = await localAiRoute.POST(
      new Request("http://localhost/api/ai/aqlan-ortho", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "local_deterministic", action: "completeness_audit", caseId }),
      }),
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      mode: string;
      providerId: string;
      draftOnly: boolean;
      autoApproved: boolean;
      report: { draftOnly: boolean; autoApproved: boolean; scorePct: number };
    };
    expect(auditBody.mode).toBe("local_deterministic");
    expect(auditBody.providerId).toBe("local");
    expect(auditBody.draftOnly).toBe(true);
    expect(auditBody.autoApproved).toBe(false);
    expect(auditBody.report.draftOnly).toBe(true);
    expect(auditBody.report.autoApproved).toBe(false);

    // 4. Verify AI usage row logged with mode='local_deterministic' and provider_id='local', and append-only trigger holds!
    const { rows: aiRows } = await getPool().query<{ id: string; mode: string; provider_id: string }>(
      `SELECT id, mode, provider_id FROM ortho_ai_usage_logs WHERE case_id = $1 ORDER BY timestamp DESC LIMIT 1`,
      [caseId],
    );
    expect(aiRows.length).toBe(1);
    expect(aiRows[0].mode).toBe("local_deterministic");
    expect(aiRows[0].provider_id).toBe("local");

    await expect(
      getPool().query(`UPDATE ortho_ai_usage_logs SET summary = 'tampered' WHERE id = $1`, [aiRows[0].id]),
    ).rejects.toThrow(/append-only/i);
    await expect(
      getPool().query(`DELETE FROM ortho_ai_usage_logs WHERE id = $1`, [aiRows[0].id]),
    ).rejects.toThrow(/append-only/i);

    // DB CHECK constraints reject any non-local insert
    await expect(
      getPool().query(
        `INSERT INTO ortho_ai_usage_logs (id, actor_username, actor_role, mode, action, provider_id)
         VALUES ('bad-ext', 'dr_primary', 'doctor', 'external_educational', 'test', 'local')`,
      ),
    ).rejects.toThrow();

    // 5. Verify AI never created or flipped any clinical approval
    const { rows: wsAfterAi } = await getPool().query<{
      diagnosis_approved: boolean;
      plan_approved: boolean;
      ceph_clinician_approved: boolean;
    }>(
      `SELECT diagnosis_approved, plan_approved, ceph_clinician_approved FROM ortho_case_workspaces WHERE case_id = $1`,
      [caseId],
    );
    if (wsAfterAi[0]) {
      expect(wsAfterAi[0].diagnosis_approved).toBe(false);
      expect(wsAfterAi[0].plan_approved).toBe(false);
      expect(wsAfterAi[0].ceph_clinician_approved).toBe(false);
    }

    // 6. Verify 0095 deny rule on ortho.ai.use blocks local AI immediately
    await createOrthoPermissionRuleDb({
      subjectType: "user",
      subjectKey: String(doctor1.id),
      permissionKey: "ortho.ai.use",
      effect: "deny",
      scopeType: "global",
      reason: "Disable AI for doctor1",
      createdBy: "owner",
      grantedByIsOwner: true,
    });
    const deniedAiRes = await localAiRoute.POST(
      new Request("http://localhost/api/ai/aqlan-ortho", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "local_deterministic", action: "templates" }),
      }),
    );
    expect(deniedAiRes.status).toBe(403);
  });
});

describe("native Mini single-clinician trace review", () => {
  it("signs the saved calibrated trace only, rejects other roles, stale revision and self-second review; records the revision", async () => {
    const { rows: [raster] } = await getPool().query<{ id: number }>(`INSERT INTO patient_documents
      (patient_id,ortho_case_id,kind,title,mime_type,size_bytes,sha256,storage_key,uploaded_by,photo_view,photo_stage,width,height)
      VALUES ($1,$2,'xray','Synthetic trace source','image/png',67,$3,'synthetic-ceph.png','fixture','lateral_ceph','initial',1200,600) RETURNING id`,
      [patientId, caseId, "a".repeat(64)]);
    const { NextRequest } = await import("next/server");
    const post = (body: unknown) => nativeWorkspaceRoute.POST(new NextRequest(
      `http://localhost/api/ortho/workspace/${patientId}?orthoCaseId=${caseId}`,
      { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body) }),
      { params:Promise.resolve({ patientId:String(patientId) }) });
    mockedSession = doctor1.session;
    const draft = await post({ operation:"append-ceph-draft", expectedRevision:0, trace:{
      documentId:raster.id, stage:"T0", system:"steiner", landmarks:TWENTY_FIVE_CEPH_LANDMARKS,
      calibration:{first:{x:.1,y:.1},second:{x:.25,y:.1},mm:30},
    } });
    expect(draft.status).toBe(201);
    const saved = await draft.json();
    const review = { operation:"review-ceph-trace", expectedRevision:1, review:{ id:saved.draftId, version:1, review:"first" } };
    mockedSession = receptionUser.session;
    expect((await post(review)).status).toBe(403);
    mockedSession = doctor1.session;
    expect((await post({...review,expectedRevision:0})).status).toBe(409);
    expect((await post(review)).status).toBe(201);
    const second = {...review,expectedRevision:2,review:{...review.review,review:"second"}};
    expect((await post(second)).status).toBe(422);
    mockedSession = doctor2.session;
    expect((await post(second)).status).toBe(201);
    const { loadOrthoWorkspaceRecord } = await import("@/lib/ortho-workspace-store");
    const stored = await loadOrthoWorkspaceRecord(patientId, caseId);
    expect(stored.revision).toBe(3);
    expect(stored.orthoCoreCase?.analyses).toMatchObject([{ approvalStatus:"approved", approvedBy:doctor1.username,
      approvedByUserId:String(doctor1.id), secondaryApprovedBy:doctor2.username, secondaryApprovedByUserId:String(doctor2.id), approvedVersion:1 }]);
    const { rows } = await getPool().query("SELECT revision,command_type FROM ortho_clinical_workspace_revisions WHERE patient_id=$1 ORDER BY revision",[patientId]);
    expect(rows).toEqual([{revision:1,command_type:"save_ceph_draft"},{revision:2,command_type:"review_ceph_trace"},{revision:3,command_type:"review_ceph_trace"}]);
  });
});
