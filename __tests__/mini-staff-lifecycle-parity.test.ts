import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import {
  evaluateSecuritySuspensionDecision,
  evaluateServiceTerminationDecision,
  evaluateServiceTerminationTiming,
} from "../lib/staff-lifecycle-policy";

const mock = vi.hoisted(() => ({ owner: vi.fn(), session: vi.fn(), revalidate: vi.fn() }));
vi.mock("../lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mock.owner }));
vi.mock("../lib/session", () => ({ requireSession: mock.session, revalidateSessionInTransaction: mock.revalidate }));
vi.mock("../lib/db", () => ({
  getPool: () => ({
    connect: async () => ({
      query: (sql: string, values?: unknown[]) => db.query(sql, values),
      release: () => {},
    }),
  }),
}));

import { GET as getLifecycle, POST as postLifecycle } from "../app/api/hr/staff/[id]/lifecycle/route";
import { GET as getSuspension, POST as postSuspension } from "../app/api/users/[id]/suspension/route";

let db: PGlite;
const ownerSession: SessionPayload = {
  userId: 1,
  username: "syn-owner",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v1",
};
const adminOnlySession: SessionPayload = {
  userId: 2,
  username: "syn-admin",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v2",
};
const receptionSession: SessionPayload = {
  userId: 3,
  username: "syn-reception",
  role: "reception",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v3",
};
const verifiedOwner = {
  isVerifiedOwner: true,
  boundOwnerUserId: 1,
  authorizationFingerprint: "syn-fp-owner-1",
};

const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const jsonPost = (url: string, body: object) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE users(
      id serial PRIMARY KEY,
      username text NOT NULL,
      role text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE hr_staff(
      id serial PRIMARY KEY,
      full_name text NOT NULL,
      user_id integer REFERENCES users(id),
      work_status text NOT NULL DEFAULT 'active',
      end_date date
    );
    INSERT INTO users(username, role, is_active) VALUES
      ('syn-owner', 'admin', true),
      ('syn-admin', 'admin', true),
      ('syn-doctor', 'doctor', true);
    INSERT INTO hr_staff(full_name, user_id, work_status) VALUES
      ('SYN المالك المحمي', 1, 'active'),
      ('SYN د. اختبار دورة الحياة', 3, 'active');
  `);
  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
}, 45000);

afterAll(async () => {
  await db?.close();
});

describe("HR staff lifecycle & security suspension parity (synthetic)", () => {
  it("separates security suspension from service termination and preserves owner immutability in pure policy", () => {
    expect(() =>
      evaluateSecuritySuspensionDecision({
        targetUserId: 1,
        actorUserId: 2,
        protectedOwnerUserId: 1,
        targetRole: "admin",
        targetIsActive: true,
        activeAdminCount: 2,
        reason: "SYN محاولة تعليق المالك",
      }),
    ).toThrow(/محمي/);

    expect(() =>
      evaluateSecuritySuspensionDecision({
        targetUserId: 2,
        actorUserId: 2,
        protectedOwnerUserId: 1,
        targetRole: "admin",
        targetIsActive: true,
        activeAdminCount: 2,
        reason: "SYN محاولة تعليق النفس",
      }),
    ).toThrow(/حسابك الحالي/);

    expect(() =>
      evaluateSecuritySuspensionDecision({
        targetUserId: 2,
        actorUserId: 3,
        protectedOwnerUserId: 1,
        targetRole: "admin",
        targetIsActive: true,
        activeAdminCount: 1,
        reason: "SYN آخر مدير",
      }),
    ).toThrow(/آخر مدير/);

    const suspendOk = evaluateSecuritySuspensionDecision({
      targetUserId: 3,
      actorUserId: 1,
      protectedOwnerUserId: 1,
      targetRole: "doctor",
      targetIsActive: true,
      activeAdminCount: 2,
      reason: "SYN اشتباه أمني",
    });
    expect(suspendOk).toMatchObject({
      allowed: true,
      hrWorkStatusUntouched: true,
      financialPartyUntouched: true,
    });

    const future = evaluateServiceTerminationTiming({ effectiveDate: "2099-05-01" }, new Date("2026-12-20T09:00:00Z"));
    expect(future).toEqual({
      effectiveDate: "2099-05-01",
      status: "scheduled",
      cutsAccessImmediately: false,
    });

    const termOk = evaluateServiceTerminationDecision({
      staffId: 2,
      linkedUserIds: [3],
      protectedOwnerUserId: 1,
      reason: "SYN انتهاء التعاقد",
      effectiveDate: "2099-05-01",
      now: new Date("2026-12-20T09:00:00Z"),
    });
    expect(termOk).toMatchObject({
      allowed: true,
      status: "scheduled",
      cutsAccessImmediately: false,
      financialPartyPreserved: true,
      unpaidPayablesPreserved: true,
    });
  });

  it("refuses non-owner admin (403) and reception/staff (403) on lifecycle & suspension routes", async () => {
    mock.session.mockResolvedValueOnce(receptionSession);
    expect((await getLifecycle(new Request("http://synthetic.invalid"), ctx(2))).status).toBe(403);

    mock.session.mockResolvedValueOnce(adminOnlySession);
    mock.owner.mockResolvedValueOnce({ isVerifiedOwner: false, boundOwnerUserId: 1, authorizationFingerprint: null });
    expect((await getSuspension(new Request("http://synthetic.invalid"), ctx(3))).status).toBe(403);

    mock.session.mockResolvedValueOnce(adminOnlySession);
    mock.owner.mockResolvedValueOnce({ isVerifiedOwner: false, boundOwnerUserId: 1, authorizationFingerprint: null });
    expect(
      (await postLifecycle(jsonPost("http://synthetic.invalid", { action: "preview", reason: "SYN اختبار" }), ctx(2))).status,
    ).toBe(403);
  });

  it("protects verified owner account (403) across both lifecycle and suspension endpoints", async () => {
    const lifeGet = await (await getLifecycle(new Request("http://synthetic.invalid"), ctx(1))).json();
    expect(lifeGet).toMatchObject({ isProtectedOwner: true, mutationEnabled: false, mutationBlockedCode: "owner_account_protected" });

    const lifePost = await postLifecycle(
      jsonPost("http://synthetic.invalid", { action: "terminate", immediate: true, reason: "SYN محاولة إنهاء المالك" }),
      ctx(1),
    );
    expect(lifePost.status).toBe(403);

    const suspPost = await postSuspension(
      jsonPost("http://synthetic.invalid", { action: "suspend", reason: "SYN محاولة تعليق المالك" }),
      ctx(1),
    );
    expect(suspPost.status).toBe(403);
  });

  it("returns read-only preview for non-owner staff and fails closed (503) when lifecycle DDL is not installed", async () => {
    const previewRes = await postLifecycle(
      jsonPost("http://synthetic.invalid", { action: "preview", effectiveDate: "2099-01-15", reason: "SYN معاينة جدولة" }),
      ctx(2),
    );
    expect(previewRes.status).toBe(200);
    const previewData = await previewRes.json();
    expect(previewData).toMatchObject({
      readOnly: true,
      mutationEnabled: false,
      plan: { status: "scheduled", cutsAccessImmediately: false, financialPartyPreserved: true },
    });

    const termRes = await postLifecycle(
      jsonPost("http://synthetic.invalid", { action: "terminate", immediate: true, reason: "SYN محاولة تنفيذ قبل الترحيل" }),
      ctx(2),
    );
    expect(termRes.status).toBe(503);
    expect((await termRes.json()).code).toBe("lifecycle_schema_not_installed");

    const suspRes = await postSuspension(
      jsonPost("http://synthetic.invalid", { action: "suspend", reason: "SYN محاولة تعليق قبل الترحيل" }),
      ctx(3),
    );
    expect(suspRes.status).toBe(503);
    expect((await suspRes.json()).code).toBe("suspension_schema_not_installed");
  });
});
