import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import {
  buildHrOnboardingPlanPreview,
  contractKindRequiresSalary,
} from "../lib/hr-onboarding-preview";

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

import { GET as getOnboarding, POST as postOnboarding } from "../app/api/hr/onboarding/route";
import { POST as postReconcile } from "../app/api/hr/identity-reconcile/route";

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
const verifiedOwner = {
  isVerifiedOwner: true,
  boundOwnerUserId: 1,
  authorizationFingerprint: "syn-fp-owner-1",
};

const postJson = (url: string, data: object) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE users(id serial PRIMARY KEY, username text NOT NULL, display_name text, role text NOT NULL, is_active boolean DEFAULT true, party_id integer);
    CREATE TABLE parties(id serial PRIMARY KEY, name text NOT NULL, kind text NOT NULL, is_active boolean DEFAULT true);
    CREATE TABLE hr_staff(id serial PRIMARY KEY, full_name text NOT NULL, job_title text, department text NOT NULL, work_status text NOT NULL, user_id integer);
    INSERT INTO users(username, display_name, role) VALUES ('syn-owner', 'SYN المالك', 'admin');
    INSERT INTO parties(name, kind) VALUES ('SYN د. طرف مالي', 'doctor');
    INSERT INTO hr_staff(full_name, job_title, department, work_status, user_id) VALUES ('SYN موظف تجريبي', 'طبيب', 'doctors', 'active', 1);
  `);
  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
}, 45000);

afterAll(async () => {
  await db?.close();
});

describe("Unified Onboarding preview & Identity Reconcile guard (synthetic)", () => {
  it("enforces salary requirement strictly by contractKind and blocks privilege escalation keys", () => {
    expect(contractKindRequiresSalary("commission")).toBe(false);
    expect(contractKindRequiresSalary("unspecified")).toBe(false);
    expect(contractKindRequiresSalary("salary")).toBe(true);
    expect(contractKindRequiresSalary("salary_commission")).toBe(true);

    const salaryMissing = buildHrOnboardingPlanPreview({
      personKind: "staff",
      fullName: "SYN موظف براتب",
      contractKind: "salary",
    });
    expect(salaryMissing.blockers.map((b) => b.code)).toContain("salary_required");

    const commissionOk = buildHrOnboardingPlanPreview({
      personKind: "doctor",
      fullName: "SYN طبيب نسبة",
      contractKind: "commission",
      accountMode: "none",
    });
    expect(commissionOk.blockers).toEqual([]);
    expect(commissionOk.commitEnabled).toBe(false);

    const createAcct = buildHrOnboardingPlanPreview({
      personKind: "doctor",
      fullName: "SYN طبيب حساب جديد",
      contractKind: "commission",
      accountMode: "create_new",
    });
    expect(createAcct.blockers.map((b) => b.code)).toContain("b2_account_create_reserved");

    expect(() =>
      buildHrOnboardingPlanPreview({
        personKind: "staff",
        fullName: "SYN تصعيد",
        isOwner: true,
      }),
    ).toThrow(/الصلاحيات/);
  });

  it("refuses non-owner admin (403) on onboarding and identity-reconcile endpoints", async () => {
    mock.session.mockResolvedValueOnce(adminOnlySession);
    mock.owner.mockResolvedValueOnce({ isVerifiedOwner: false, boundOwnerUserId: 1, authorizationFingerprint: null });
    expect((await getOnboarding()).status).toBe(403);

    mock.session.mockResolvedValueOnce(adminOnlySession);
    mock.owner.mockResolvedValueOnce({ isVerifiedOwner: false, boundOwnerUserId: 1, authorizationFingerprint: null });
    expect((await postReconcile(postJson("http://synthetic.invalid", { operation: "apply" }))).status).toBe(403);
  });

  it("serves read-only onboarding catalog/preview and blocks live commit (409) & unmigrated reconcile (409)", async () => {
    const catRes = await getOnboarding();
    expect(catRes.status).toBe(200);
    expect(await catRes.json()).toMatchObject({
      identityCutoverActive: false,
      b2AccountCreateReserved: true,
      mutationMode: "preview_only",
      staff: [expect.objectContaining({ fullName: "SYN موظف تجريبي" })],
    });

    const escRes = await postOnboarding(
      postJson("http://synthetic.invalid", { operation: "preview", fullName: "SYN X", permissions: {} }),
    );
    expect(escRes.status).toBe(400);

    const commitRes = await postOnboarding(postJson("http://synthetic.invalid", { operation: "commit" }));
    expect(commitRes.status).toBe(409);
    expect((await commitRes.json()).code).toBe("onboarding_commit_requires_identity_cutover");

    const recStatus = await (await postReconcile(postJson("http://synthetic.invalid", { operation: "status" }))).json();
    expect(recStatus).toMatchObject({ readOnly: true, schemaReady: false, mutationEnabled: false });

    const recApply = await postReconcile(postJson("http://synthetic.invalid", { operation: "apply" }));
    expect(recApply.status).toBe(409);
    expect((await recApply.json()).code).toBe("identity_reconcile_requires_schema_0107");
  });
});
