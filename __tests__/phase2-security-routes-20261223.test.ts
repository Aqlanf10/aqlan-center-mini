import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  requireSession: vi.fn(),
  requireSessionStrict: vi.fn(),
  requirePortalSession: vi.fn(),
  readPortalSettings: vi.fn(),
  getPortalPatientProfileSummary: vi.fn(),
  verifyLivePortalPatientSession: vi.fn(),
  revokePortalSessionByPatient: vi.fn(),
  canAccessPatient: vi.fn(),
  evaluateOwnerAuthorityForSession: vi.fn(),
  resolveOwnerProofConfig: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
  consumeSecurityLimit: vi.fn(),
  consumeLoginAttemptFor: vi.fn(),
  clearAccountLoginAttempts: vi.fn(),
  authenticatePortalAccountWithPolicy: vi.fn(),
  findUserByUsername: vi.fn(),
  backupSqlLines: vi.fn(),
  recordAudit: vi.fn(),
  getSettings: vi.fn(),
  countRecentRequests: vi.fn(),
  createBookingRequest: vi.fn(),
  getCephAnalysis: vi.fn(),
  getAiSettings: vi.fn(),
  aiChat: vi.fn(),
  loadPrivateAiConfig: vi.fn(),
  probeLocalLlm: vi.fn(),
  savePrivateAiConfig: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
}));
vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
  requireSessionStrict: mocks.requireSessionStrict,
}));
vi.mock("@/lib/portal-server", () => ({
  requirePortalSession: mocks.requirePortalSession,
  verifyLivePortalPatientSession: mocks.verifyLivePortalPatientSession,
}));
vi.mock("@/lib/portal-settings", async () => {
  const actual = await vi.importActual<typeof import("../lib/portal-settings")>(
    "../lib/portal-settings",
  );
  return {
    ...actual,
    readPortalSettings: mocks.readPortalSettings,
  };
});
vi.mock("@/lib/portal-data", () => ({
  getPortalPatientProfileSummary: mocks.getPortalPatientProfileSummary,
}));
vi.mock("@/lib/portal-security", async () => {
  const actual = await vi.importActual<typeof import("../lib/portal-security")>(
    "../lib/portal-security",
  );
  return {
    ...actual,
    authenticatePortalAccountWithPolicy: mocks.authenticatePortalAccountWithPolicy,
    revokePortalSessionByPatient: mocks.revokePortalSessionByPatient,
  };
});
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: mocks.canAccessPatient,
}));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: mocks.evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig: mocks.resolveOwnerProofConfig,
  buildOwnerIdentityStatusPayload: vi.fn(),
  redeemOwnerIdentityCode: vi.fn(),
}));
vi.mock("@/lib/staff-role-permissions-server", async () => {
  const actual = await vi.importActual<typeof import("../lib/staff-role-permissions-server")>(
    "../lib/staff-role-permissions-server",
  );
  return {
    ...actual,
    hasLiveStaffRolePermission: mocks.hasLiveStaffRolePermission,
  };
});
vi.mock("@/lib/security-rate-limit", () => ({
  consumeSecurityLimit: mocks.consumeSecurityLimit,
  rateLimitResponse: (s: number) =>
    new Response(JSON.stringify({ message: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": String(s) },
    }),
}));
vi.mock("@/lib/loginLimit", async () => {
  const actual = await vi.importActual<typeof import("../lib/loginLimit")>("../lib/loginLimit");
  return {
    ...actual,
    consumeLoginAttemptFor: mocks.consumeLoginAttemptFor,
    clearAccountLoginAttempts: mocks.clearAccountLoginAttempts,
  };
});
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  backupSqlLines: mocks.backupSqlLines,
  clearAccountLoginAttempts: mocks.clearAccountLoginAttempts,
  recordAudit: mocks.recordAudit,
  findUserByUsername: mocks.findUserByUsername,
  getSettings: mocks.getSettings,
  countRecentRequests: mocks.countRecentRequests,
  createBookingRequest: mocks.createBookingRequest,
  getCephStudy: mocks.getCephAnalysis,
  getPatient: vi.fn(async (id: number) => ({ id, fullName: "Test Patient", birthYear: 2000, gender: "male" })),
  updateCephStudy: vi.fn(),
  updateCephLandmarks: vi.fn(async () => ({ ok: true })),
  updateCephDiagnosis: vi.fn(async () => ({ ok: true })),
  addPatientDiagnosis: vi.fn(),
  ensureSchema: vi.fn(async () => {}),
  getPool: vi.fn(),
  listAudit: vi.fn(async () => []),
  listUsers: vi.fn(async () => []),
  clinicResetPreview: vi.fn(),
  resetClinicData: vi.fn(),
  getSettingsSafe: mocks.getSettings,
  personNameTokens: vi.fn(() => []),
}));
vi.mock("@/lib/ceph/db", () => ({
  getCephAnalysis: mocks.getCephAnalysis,
  updateCephAnalysis: vi.fn(),
  saveCephDiagnosis: vi.fn(),
}));
vi.mock("@/lib/ai", () => ({
  aiChat: mocks.aiChat,
  getAiSettings: mocks.getAiSettings,
}));
vi.mock("@/lib/ai-private-config", async () => {
  const actual = await vi.importActual<typeof import("../lib/ai-private-config")>(
    "../lib/ai-private-config",
  );
  return {
    ...actual,
    loadPrivateAiConfig: mocks.loadPrivateAiConfig,
    savePrivateAiConfig: mocks.savePrivateAiConfig,
  };
});
vi.mock("@/lib/local-llm/client", () => ({
  probeLocalLlm: mocks.probeLocalLlm,
}));

const { GET: portalMeGet } = await import("../app/api/portal/me/route");
const { POST: portalLoginPost } = await import("../app/api/portal/login/route");
const { POST: portalLogoutPost } = await import("../app/api/portal/logout/route");
const { POST: staffLogoutPost } = await import("../app/api/auth/logout/route");
const { PUT: aiOperationsPut, POST: aiOperationsPost } = await import(
  "../app/api/ai/operations/route"
);
const { POST: cephAiAnalyzePost } = await import("../app/api/ceph/[id]/ai-analyze/route");
const { GET: backupGet } = await import("../app/api/backup/route");
const { POST: resetPost } = await import("../app/api/settings/reset/route");
const { POST: aiChatPost } = await import("../app/api/ai/chat/route");
const { GET: aiMemoryGet } = await import("../app/api/ai/memory/route");
const { POST: bookPost } = await import("../app/api/book/route");
const { POST: ownerSetupPost } = await import("../app/api/settings/owner-setup/route");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookies.mockResolvedValue({ get: vi.fn(() => undefined) });
  mocks.recordAudit.mockResolvedValue(undefined);
  mocks.consumeSecurityLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.consumeLoginAttemptFor.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.clearAccountLoginAttempts.mockResolvedValue(undefined);
  mocks.hasLiveStaffRolePermission.mockResolvedValue(true);
  mocks.canAccessPatient.mockResolvedValue(true);
  mocks.resolveOwnerProofConfig.mockReturnValue({ kind: "unconfigured" });
  mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
    kind: "unverified",
    proofState: "unconfigured",
    state: "unconfigured",
    isVerifiedOwner: false,
    boundOwnerUserId: null,
  });
  mocks.getSettings.mockResolvedValue({});
  mocks.countRecentRequests.mockResolvedValue({ byPhone: 0, bySource: 0 });
  mocks.createBookingRequest.mockResolvedValue({ id: 1 });
  mocks.getAiSettings.mockResolvedValue({ enabled: true });
  mocks.loadPrivateAiConfig.mockResolvedValue({
    aiAssistantEnabled: true,
    privateAiEnabled: true,
    externalAiEnabled: false,
    aiActionsEnabled: true,
    activeLocalModel: "qwen2.5-1.5b-instruct-q4_k_m",
  });
});

describe("M-1: /api/portal/me fails closed on portal settings error", () => {
  it("returns 503 instead of 200 without visibleSections when readPortalSettings throws", async () => {
    mocks.requirePortalSession.mockResolvedValue({
      patientId: 11,
      patientName: "مريض اختبار",
      username: "p.eleven",
      isAdminPreview: false,
    });
    mocks.getPortalPatientProfileSummary.mockResolvedValue({ id: 11, fullName: "مريض اختبار" });
    mocks.readPortalSettings.mockRejectedValue(new Error("db offline"));

    const res = await portalMeGet();
    expect(res.status).toBe(503);
  });
});

describe("M-3: Portal login clears account rate limit after successful login", () => {
  it("calls clearAccountLoginAttempts for the normalized portal username on login success", async () => {
    mocks.authenticatePortalAccountWithPolicy.mockResolvedValue({
      ok: true,
      patientId: 19,
      patientName: "مريض",
      username: "patient.ok",
      mustChangePassword: false,
      sessionVersion: 2,
    });
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
    try {
      const res = await portalLoginPost(
        new Request("https://clinic.example/api/portal/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: "  Patient.OK ", password: "ValidPassword123!" }),
        }),
      );
      expect(res.status).toBe(200);
      expect(mocks.clearAccountLoginAttempts).toHaveBeenCalledTimes(1);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});

describe("M-4: Portal logout and staff logout session hygiene", () => {
  it("does not revoke live portal sessions when given a stale/unverified portal cookie", async () => {
    mocks.cookies.mockResolvedValue({
      get: vi.fn((name: string) =>
        name === "aqlan_portal_session" ? { value: "stale-or-revoked-token" } : undefined,
      ),
    });
    mocks.verifyLivePortalPatientSession.mockResolvedValue(null);

    const res = await portalLogoutPost();
    expect(res.status).toBe(200);
    expect(mocks.revokePortalSessionByPatient).not.toHaveBeenCalled();
  });

  it("clears the portal admin preview cookie during staff logout", async () => {
    const res = await staffLogoutPost(
      new Request("https://clinic.example/api/auth/logout", { method: "POST" }),
    );
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""];
    const combined = setCookies.join("\n");
    expect(combined).toContain("aqlan_portal_preview=");
  });
});

describe("M-7: /api/ai/operations fails closed (503) when owner_proof is unavailable", () => {
  it("returns 503 on both PUT and POST when owner_proof is configured but unreachable", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "admin2", role: "admin" });
    mocks.resolveOwnerProofConfig.mockReturnValue({
      kind: "configured",
      config: { clinic: "aqlan", environment: "prod", redeemerUrl: "postgresql://x/y" },
    });
    mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
      kind: "unverified",
      proofState: "unreachable",
      state: "unreachable",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
    });

    const putRes = await aiOperationsPut(
      new Request("https://clinic.example/api/ai/operations", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalAiEnabled: true }),
      }),
    );
    expect(putRes.status).toBe(503);

    const postRes = await aiOperationsPost();
    expect(postRes.status).toBe(503);
  });
});

describe("M-8: /api/ceph/[id]/ai-analyze checks write permissions and canUseAiChat", () => {
  it("denies analysis when live canUseAiChat permission is revoked", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 5, username: "dr.one", role: "doctor" });
    mocks.getSettings.mockResolvedValue({ "ai.clinical_external": "true" });
    mocks.getCephAnalysis.mockResolvedValue({
      analysis: {
        id: 9,
        patientId: 77,
        analysisMethod: "steiner",
        scaleMmPerPx: 0.1,
      },
      landmarks: [],
      measurements: [
        { code: "SNA", labelAr: "SNA", value: 82, unit: "°", normMean: 82, normSd: 2, status: "normal" },
      ],
    });
    mocks.hasLiveStaffRolePermission.mockImplementation(
      async (_session: unknown, key: string) => key !== "canUseAiChat",
    );

    const res = await cephAiAnalyzePost(
      new Request("https://clinic.example/api/ceph/9/ai-analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "generate-diagnosis", useAiChat: true }),
      }),
      { params: Promise.resolve({ id: "9" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.aiChat).not.toHaveBeenCalled();
  });

  it("requires write access and canUploadXrays when save=true", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 5, username: "dr.one", role: "doctor" });
    mocks.getCephAnalysis.mockResolvedValue({
      analysis: {
        id: 9,
        patientId: 77,
        analysisMethod: "steiner",
        scaleMmPerPx: 0.1,
      },
      measurements: [
        { id: "SNA", nameAr: "SNA", value: 82, unit: "°", normalMean: 82, normalSd: 2, status: "normal" },
      ],
    });
    mocks.canAccessPatient.mockImplementation(
      async (
        _session: unknown,
        _patientId: number,
        permissionKey?: string,
        _client?: unknown,
        mode?: string,
      ) => permissionKey !== "canUploadXrays" && mode !== "write",
    );

    const res = await cephAiAnalyzePost(
      new Request("https://clinic.example/api/ceph/9/ai-analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ save: true }),
      }),
      { params: Promise.resolve({ id: "9" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.aiChat).not.toHaveBeenCalled();
  });
});

describe("M-9: Live role permissions on backup, clinic reset, and AI routes", () => {
  it("blocks non-owner admin from /api/backup when canExportData is revoked", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "admin3", role: "admin" });
    mocks.hasLiveStaffRolePermission.mockImplementation(
      async (_session: unknown, key: string) => key !== "canExportData",
    );

    const res = await backupGet();
    expect(res.status).toBe(403);
    expect(mocks.backupSqlLines).not.toHaveBeenCalled();
  });

  it("blocks non-owner admin from /api/settings/reset when owner is bound to another account", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "admin3", role: "admin" });
    mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
      kind: "unverified",
      proofState: "bound_other",
      state: "bound_other",
      isVerifiedOwner: false,
      boundOwnerUserId: 1,
    });

    const res = await resetPost(
      new Request("https://clinic.example/api/settings/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "امسح بيانات التجربة", password: "SecretPassword!" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("blocks non-owner admin from /api/ai/chat and /api/ai/memory when live canUseAiChat is revoked", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "admin3", role: "admin" });
    mocks.findUserByUsername.mockResolvedValue({
      id: 3,
      username: "admin3",
      role: "admin",
      isActive: true,
      permissions: { canUseAiChat: false },
    });
    mocks.hasLiveStaffRolePermission.mockImplementation(
      async (_session: unknown, key: string) => key !== "canUseAiChat",
    );

    const chatRes = await aiChatPost(
      new Request("https://clinic.example/api/ai/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "مرحبا" }),
      }),
    );
    expect(chatRes.status).toBe(403);

    const memRes = await aiMemoryGet(new Request("https://clinic.example/api/ai/memory"));
    expect(memRes.status).toBe(403);
  });
});

describe("M-11: Rate-limit DoS hardening on /api/book and /api/settings/owner-setup", () => {
  it("authenticates before consuming rate limit on POST /api/settings/owner-setup", async () => {
    mocks.requireSession.mockResolvedValue(null);

    const res = await ownerSetupPost(
      new Request("https://clinic.example/api/settings/owner-setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "TEST-CODE" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mocks.consumeSecurityLimit).not.toHaveBeenCalled();
  });

  it("scopes /api/book rate limit to phone (and trusted proxy IP) instead of a global public bucket", async () => {
    const prevProxy = process.env.TRUST_PROXY;
    delete process.env.TRUST_PROXY;
    try {
      const res = await bookPost(
        new Request("https://clinic.example/api/book", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.55",
          },
          body: JSON.stringify({
            fullName: "أحمد علي",
            phone: "777123456",
            reason: "فحص واستشارة",
          }),
        }),
      );
      expect(res.status).toBe(201);
      // Untrusted X-Forwarded-For must be ignored when TRUST_PROXY !== "true"
      expect(mocks.countRecentRequests).toHaveBeenCalledWith("967777123456", null);
      // Must NOT use constant "public" global bucket
      for (const call of mocks.consumeSecurityLimit.mock.calls) {
        const arg = call[0] as { identifier: string };
        expect(arg.identifier).not.toBe("public");
        expect(arg.identifier).toBe("phone:967777123456");
      }
    } finally {
      if (prevProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevProxy;
    }
  });
});
