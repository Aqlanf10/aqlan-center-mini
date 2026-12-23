import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requireSessionStrict: vi.fn(),
  requirePortalSession: vi.fn(),
  readPortalSettings: vi.fn(),
  canAccessPatient: vi.fn(),
  evaluateOwnerAuthorityForSession: vi.fn(),
  resolveOwnerProofConfig: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
  listUsers: vi.fn(),
  updateUser: vi.fn(),
  createStaffUser: vi.fn(),
  findUserByUsername: vi.fn(),
  recordAudit: vi.fn(),
  consumeLoginAttemptFor: vi.fn(),
  authenticatePortalAccountWithPolicy: vi.fn(),
  getMessageAttachmentMeta: vi.fn(),
  fileMessagePayload: vi.fn(),
  voiceMessagePayload: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
  requireSessionStrict: mocks.requireSessionStrict,
}));
vi.mock("@/lib/portal-server", () => ({
  requirePortalSession: mocks.requirePortalSession,
}));
vi.mock("@/lib/portal-settings", () => ({
  readPortalSettings: mocks.readPortalSettings,
}));
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: mocks.canAccessPatient,
}));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: mocks.evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig: mocks.resolveOwnerProofConfig,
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
vi.mock("@/lib/loginLimit", () => ({
  consumeLoginAttemptFor: mocks.consumeLoginAttemptFor,
}));
vi.mock("@/lib/portal-security", () => ({
  authenticatePortalAccountWithPolicy: mocks.authenticatePortalAccountWithPolicy,
}));
vi.mock("@/lib/db", () => ({
  countActiveAdmins: vi.fn(async () => 2),
  linkUserDoctor: vi.fn(),
  listUsers: mocks.listUsers,
  readDoctorPermissionsPrecondition: vi.fn(),
  readReceptionPermissionsPrecondition: vi.fn(),
  recordAudit: mocks.recordAudit,
  updateUser: mocks.updateUser,
  createStaffUser: mocks.createStaffUser,
  findUserByUsername: mocks.findUserByUsername,
  getMessageAttachmentMeta: mocks.getMessageAttachmentMeta,
  fileMessagePayload: mocks.fileMessagePayload,
  voiceMessagePayload: mocks.voiceMessagePayload,
}));

const { POST: portalLoginPost } = await import("../app/api/portal/login/route");
const { GET: fileAttachmentGet } = await import("../app/api/messages/file/[id]/route");
const { GET: voiceAttachmentGet } = await import("../app/api/messages/voice/[id]/route");
const { PATCH: patchUser } = await import("../app/api/users/[id]/route");
const { POST: createUserPost } = await import("../app/api/users/route");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordAudit.mockResolvedValue(undefined);
  mocks.resolveOwnerProofConfig.mockReturnValue({ kind: "unconfigured" });
  mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
    kind: "unverified",
    proofState: "unconfigured",
    state: "unconfigured",
    isVerifiedOwner: false,
    boundOwnerUserId: null,
  });
  mocks.hasLiveStaffRolePermission.mockResolvedValue(true);
  mocks.canAccessPatient.mockResolvedValue(true);
  mocks.consumeLoginAttemptFor.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.readPortalSettings.mockResolvedValue({
    operatingMode: "sandbox_test",
    effectiveOperatingMode: "sandbox_test",
    showMessages: true,
  });
});

describe("H-2: Portal login enforces disabled operating mode", () => {
  it("returns 503 portal_disabled when portal operating mode is disabled", async () => {
    mocks.authenticatePortalAccountWithPolicy.mockResolvedValue({
      ok: false,
      reason: "portal_disabled",
    });
    const res = await portalLoginPost(
      new Request("https://clinic.example/api/portal/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "patient.one", password: "ValidPassword123!" }),
      }),
    );
    expect(res.status).toBe(503);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("portal_disabled");
  });
});

describe("H-3: Message file & voice routes enforce meta pre-check, deleted hiding, showMessages, and no-store", () => {
  it("returns 404 for deleted file/voice attachments without reading payload bytes", async () => {
    mocks.requirePortalSession.mockResolvedValue({
      patientId: 7,
      patientNumber: "P-7",
      fullName: "مريض",
      expiresAt: Date.now() + 60_000,
    });
    mocks.getMessageAttachmentMeta.mockResolvedValue({
      mime: "image/png",
      senderType: "patient",
      senderUserId: null,
      senderPatientId: 7,
      recipientType: "staff_all",
      recipientUserId: null,
      recipientPatientId: null,
      isDeleted: true,
    });

    const fileRes = await fileAttachmentGet(new Request("https://clinic.example/api/messages/file/11"), {
      params: Promise.resolve({ id: "11" }),
    });
    expect(fileRes.status).toBe(404);
    expect(mocks.fileMessagePayload).not.toHaveBeenCalled();

    const voiceRes = await voiceAttachmentGet(new Request("https://clinic.example/api/messages/voice/12"), {
      params: Promise.resolve({ id: "12" }),
    });
    expect(voiceRes.status).toBe(404);
    expect(mocks.voiceMessagePayload).not.toHaveBeenCalled();
  });

  it("returns 403 for portal sessions when showMessages is disabled", async () => {
    mocks.requirePortalSession.mockResolvedValue({
      patientId: 7,
      patientNumber: "P-7",
      fullName: "مريض",
      expiresAt: Date.now() + 60_000,
    });
    mocks.readPortalSettings.mockResolvedValue({ showMessages: false });
    mocks.getMessageAttachmentMeta.mockResolvedValue({
      mime: "application/pdf",
      senderType: "patient",
      senderUserId: null,
      senderPatientId: 7,
      recipientType: "staff_all",
      recipientUserId: null,
      recipientPatientId: null,
      isDeleted: false,
    });

    const res = await fileAttachmentGet(new Request("https://clinic.example/api/messages/file/15"), {
      params: Promise.resolve({ id: "15" }),
    });
    expect(res.status).toBe(403);
    expect(mocks.fileMessagePayload).not.toHaveBeenCalled();
  });

  it("sets Cache-Control: private, no-store on authorized active file and voice downloads", async () => {
    mocks.requirePortalSession.mockResolvedValue(null);
    mocks.requireSessionStrict.mockResolvedValue({
      userId: 1,
      username: "admin",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });
    mocks.getMessageAttachmentMeta.mockResolvedValue({
      mime: "image/png",
      senderType: "user",
      senderUserId: 1,
      senderPatientId: null,
      recipientType: "patient",
      recipientUserId: null,
      recipientPatientId: 7,
      isDeleted: false,
    });
    mocks.fileMessagePayload.mockResolvedValue({
      mime: "image/png",
      name: "scan.png",
      size: 4,
      data: Buffer.from("test").toString("base64"),
      senderType: "user",
      senderUserId: 1,
      senderPatientId: null,
      recipientType: "patient",
      recipientUserId: null,
      recipientPatientId: 7,
    });
    mocks.voiceMessagePayload.mockResolvedValue({
      mime: "audio/webm",
      data: Buffer.from("test").toString("base64"),
      senderType: "user",
      senderUserId: 1,
      senderPatientId: null,
      recipientType: "patient",
      recipientUserId: null,
      recipientPatientId: 7,
    });

    const fileRes = await fileAttachmentGet(new Request("https://clinic.example/api/messages/file/20"), {
      params: Promise.resolve({ id: "20" }),
    });
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("cache-control")).toBe("private, no-store");

    const voiceRes = await voiceAttachmentGet(new Request("https://clinic.example/api/messages/voice/21"), {
      params: Promise.resolve({ id: "21" }),
    });
    expect(voiceRes.status).toBe(200);
    expect(voiceRes.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("H-4 & H-5: User management privilege boundary fixes", () => {
  it("blocks PATCH /api/users/[id] when secondary admin lacks canManageUsers", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: 2,
      username: "admin2",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });
    mocks.hasLiveStaffRolePermission.mockResolvedValue(false);

    const res = await patchUser(
      new Request("https://clinic.example/api/users/3", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: "Edited" }),
      }),
      { params: Promise.resolve({ id: "3" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("blocks secondary admin self-escalation via permissions payload in PATCH /api/users/[id]", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: 2,
      username: "admin2",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });
    mocks.listUsers.mockResolvedValue([
      { id: 2, username: "admin2", displayName: "Admin 2", role: "admin", isActive: true, permissions: { canViewAudit: false } },
    ]);

    const res = await patchUser(
      new Request("https://clinic.example/api/users/2", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permissions: { canViewAudit: true, canExportData: true } }),
      }),
      { params: Promise.resolve({ id: "2" }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("blocks owner-only central reception keys and elevated doctor grants in POST /api/users", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: 2,
      username: "admin2",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });

    const centralReception = await createUserPost(
      new Request("https://clinic.example/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "rec.new",
          displayName: "استقبال",
          password: "StrongPassword123!",
          role: "reception",
          permissions: { canOverrideCapacity: true },
        }),
      }),
    );
    expect(centralReception.status).toBe(403);
    expect(mocks.createStaffUser).not.toHaveBeenCalled();

    const elevatedDoctor = await createUserPost(
      new Request("https://clinic.example/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "doc.new",
          displayName: "طبيب",
          password: "StrongPassword123!",
          role: "doctor",
          permissions: { canViewAllPatients: true },
        }),
      }),
    );
    expect(elevatedDoctor.status).toBe(403);
    expect(mocks.createStaffUser).not.toHaveBeenCalled();
  });
});
