import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseFollowupCoverageCommand } from "@/lib/ortho-followup-coverage";
import {
  followupCoverageJournal,
  isFollowupCoverageRejection,
  readFollowupCoverageReceipt,
  restoreFollowupCoverage,
  type FollowupCoverageAttempt,
} from "@/lib/ortho-followup-coverage-recovery";

const mocks = vi.hoisted(() => ({
  session: null as null | {
    userId: number;
    username: string;
    role: string;
    expiresAt: number;
  },
  useSessionValue: null as null | { username: string; role: string },
  readFollowupCoverage: vi.fn(),
  appendFollowupCoverage: vi.fn(),
  readFollowupCoverageCommandStatus: vi.fn(),
  canAccessPatient: vi.fn(),
  liveGrant:vi.fn(),
  revalidateSessionInTransaction: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => mocks.session),
  revalidateSessionInTransaction: mocks.revalidateSessionInTransaction,
}));

vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: mocks.canAccessPatient,
}));

vi.mock("@/lib/staff-role-permissions-server", () => ({ hasLiveStaffRolePermission:mocks.liveGrant,
  staffRolePermissionDenied:()=>new Response(null,{status:403}) }));

vi.mock("@/components/SessionProvider", () => ({
  useSession: () => mocks.useSessionValue,
}));

vi.mock("@/lib/ortho-followup-coverage-db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ortho-followup-coverage-db")>();
  return {
    ...actual,
    readFollowupCoverage: mocks.readFollowupCoverage,
    appendFollowupCoverage: mocks.appendFollowupCoverage,
    readFollowupCoverageCommandStatus: mocks.readFollowupCoverageCommandStatus,
  };
});

import { GET, POST, PUT } from "@/app/api/ortho/[id]/followup-coverage/route";
import { OrthoFollowupCoveragePanel } from "@/components/OrthoFollowupCoveragePanel";
import { FollowupCoverageError } from "@/lib/ortho-followup-coverage-db";

const FP = "a".repeat(64);
const CMD_ID = "123e4567-e89b-42d3-a456-426614174000";

function validCommand(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    commandId: CMD_ID,
    expectedRevisionId: null,
    source: {
      patientId: 10,
      orthoCaseId: 20,
      clinicalCaseId: 30,
      planId: 40,
      planItemId: 50,
      invoiceId: 60,
    },
    expectedSourceFingerprint: FP,
    scope: "routine_adjustments",
    decision: "included",
    reason: "مشغولة ضمن الاتفاق المعتمد مع المريض",
    ...overrides,
  };
}

function makeReq(method: string, url: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("ortho follow-up coverage contract & recovery", () => {
  it("validates strict follow-up coverage commands and rejects malformed payloads", () => {
    const parsed = parseFollowupCoverageCommand(validCommand({ reason: "  اتفاق واضح  " }));
    expect(parsed).not.toBeNull();
    expect(parsed?.reason).toBe("اتفاق واضح");
    expect(parseFollowupCoverageCommand(validCommand({ extra: true }))).toBeNull();
    expect(parseFollowupCoverageCommand(validCommand({ commandId: "not-a-uuid" }))).toBeNull();
    expect(parseFollowupCoverageCommand(validCommand({ expectedSourceFingerprint: "short" }))).toBeNull();
    expect(parseFollowupCoverageCommand(validCommand({ reason: "ab" }))).toBeNull();
    expect(parseFollowupCoverageCommand(validCommand({ decision: "waived" }))).toBeNull();
  });

  it("round-trips journal entries and verifies immutable receipts and terminal rejections", () => {
    const command = parseFollowupCoverageCommand(validCommand())!;
    const attempt: FollowupCoverageAttempt = {
      actor: "admin_syn",
      patientId: 10,
      orthoCaseId: 20,
      command,
    };
    const journal = followupCoverageJournal(attempt);
    expect(restoreFollowupCoverage(journal, "admin_syn", 10)).toEqual(attempt);
    expect(restoreFollowupCoverage(journal, "other_user", 10)).toBeNull();

    const validReceipt = {
      id: "1",
      version: 1,
      supersedesRevisionId: null,
      source: command.source,
      sourceFingerprint: FP,
      decision: "included",
      reason: command.reason,
      createdAt: "2026-12-20T09:00:00.000Z",
      createdBy: "admin_syn",
      commandId: CMD_ID,
    };
    expect(readFollowupCoverageReceipt(validReceipt, attempt)).toEqual(validReceipt);
    expect(readFollowupCoverageReceipt({ ...validReceipt, decision: "excluded" }, attempt)).toBeNull();
    expect(readFollowupCoverageReceipt({ ...validReceipt, createdBy: "someone_else" }, attempt)).toBeNull();

    const rejection = {
      state: "rejected",
      rejection: {
        terminal: true,
        commandId: CMD_ID,
        actor: "admin_syn",
        patientId: 10,
        orthoCaseId: 20,
        code: "source_changed",
        message: "تغيّر المصدر",
        rejectedAt: "2026-12-20T09:01:00.000Z",
        command,
      },
    };
    expect(isFollowupCoverageRejection(rejection, attempt)).toBe(true);
    expect(
      isFollowupCoverageRejection(
        { state: "rejected", rejection: { ...rejection.rejection, terminal: false } },
        attempt,
      ),
    ).toBe(false);
  });
});

describe("/api/ortho/[id]/followup-coverage route permissions & responses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session = null;
    mocks.liveGrant.mockResolvedValue(true);
  });

  const ctx = (id = "20") => ({ params: Promise.resolve({ id }) });

  it("returns 401 when unauthenticated for GET/POST/PUT", async () => {
    for (const fn of [GET, POST, PUT]) {
      const res = await fn(
        makeReq("POST", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
        ctx("20"),
      );
      expect(res.status).toBe(401);
    }
  });

  it("returns 403 for non-admin roles (doctor, reception, assistant)", async () => {
    for (const role of ["doctor", "reception", "assistant"]) {
      mocks.session = { userId: 7, username: `${role}_syn`, role, expiresAt: Date.now() + 60_000 };
      const getRes = await GET(
        makeReq("GET", "http://localhost/api/ortho/20/followup-coverage?patientId=10"),
        ctx("20"),
      );
      expect(getRes.status).toBe(403);
      const postRes = await POST(
        makeReq("POST", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
        ctx("20"),
      );
      expect(postRes.status).toBe(403);
      const putRes = await PUT(
        makeReq("PUT", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
        ctx("20"),
      );
      expect(putRes.status).toBe(403);
    }
    expect(mocks.readFollowupCoverage).not.toHaveBeenCalled();
    expect(mocks.appendFollowupCoverage).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid case or patient id", async () => {
    mocks.session = { userId: 1, username: "admin_syn", role: "admin", expiresAt: Date.now() + 60_000 };
    const res = await GET(
      makeReq("GET", "http://localhost/api/ortho/abc/followup-coverage?patientId=10"),
      ctx("abc"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 200 read payload for admin including disabled flag before migration 0079", async () => {
    mocks.session = { userId: 1, username: "admin_syn", role: "admin", expiresAt: Date.now() + 60_000 };
    mocks.readFollowupCoverage.mockResolvedValue({
      patientId: 10,
      orthoCaseId: 20,
      enabled: false,
      canEdit: false,
      current: null,
      applicable: false,
      sources: [],
    });
    const res = await GET(
      makeReq("GET", "http://localhost/api/ortho/20/followup-coverage?patientId=10"),
      ctx("20"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      patientId: 10,
      orthoCaseId: 20,
      enabled: false,
      canEdit: false,
      current: null,
      applicable: false,
      sources: [],
    });
  });

  it("propagates 503 coverage_not_ready on POST/PUT before migration 0079 is active", async () => {
    mocks.session = { userId: 1, username: "admin_syn", role: "admin", expiresAt: Date.now() + 60_000 };
    mocks.appendFollowupCoverage.mockRejectedValue(
      new FollowupCoverageError(503, "coverage_not_ready", "غير مفعّل بعد"),
    );
    mocks.readFollowupCoverageCommandStatus.mockRejectedValue(
      new FollowupCoverageError(503, "coverage_not_ready", "غير مفعّل بعد"),
    );
    const postRes = await POST(
      makeReq("POST", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
      ctx("20"),
    );
    expect(postRes.status).toBe(503);
    expect((await postRes.json()).code).toBe("coverage_not_ready");

    const putRes = await PUT(
      makeReq("PUT", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
      ctx("20"),
    );
    expect(putRes.status).toBe(503);
  });

  it("returns 201 on new decision and 200 on replay", async () => {
    mocks.session = { userId: 1, username: "admin_syn", role: "admin", expiresAt: Date.now() + 60_000 };
    const rev = { id: "5", version: 1, decision: "included" };
    mocks.appendFollowupCoverage.mockResolvedValueOnce({ ok: true, replayed: false, revision: rev });
    mocks.appendFollowupCoverage.mockResolvedValueOnce({ ok: true, replayed: true, revision: rev });
    const created = await POST(
      makeReq("POST", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
      ctx("20"),
    );
    expect(created.status).toBe(201);
    const replayed = await POST(
      makeReq("POST", "http://localhost/api/ortho/20/followup-coverage?patientId=10", validCommand()),
      ctx("20"),
    );
    expect(replayed.status).toBe(200);
  });
});

describe("OrthoFollowupCoveragePanel UI rendering & role gating", () => {
  it("renders nothing for non-admin sessions (doctor / reception / unauthenticated)", () => {
    for (const session of [
      null,
      { username: "dr_syn", role: "doctor" },
      { username: "rec_syn", role: "reception" },
    ]) {
      mocks.useSessionValue = session;
      const html = renderToStaticMarkup(
        <OrthoFollowupCoveragePanel patientId={10} orthoCaseId={20} onSaved={() => {}} />,
      );
      expect(html).toBe("");
    }
  });

  it("renders toggle section for admin staff", () => {
    mocks.useSessionValue = { username: "admin_syn", role: "admin" };
    const html = renderToStaticMarkup(
      <OrthoFollowupCoveragePanel patientId={10} orthoCaseId={20} onSaved={() => {}} />,
    );
    expect(html).toContain("نطاق المتابعات الروتينية ضمن الاتفاق");
    expect(html).toContain('aria-label="نطاق المتابعات الروتينية للتقويم"');
  });
});
