import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { IdentityPreview } from "../lib/hr-identity-preview-shared";
import type { HrStaffView } from "../lib/hr-shared";
import {
  buildStaffDirectoryCsv,
  HrStaffPanel,
  STAFF_DIRECTORY_CSV_HEADERS,
} from "../components/hr/StaffPanel";
import {
  computeIdentityGapReport,
  HrIdentityPreviewPanel,
} from "../components/hr/IdentityPreviewPanel";
import {
  contractKindRequiresSalary,
  UnifiedOnboardingModal,
} from "../components/hr/UnifiedOnboardingModal";

const mock = vi.hoisted(() => ({
  owner: vi.fn(),
  session: vi.fn(),
  revalidate: vi.fn(),
}));

vi.mock("../lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: mock.owner,
}));
vi.mock("../lib/session", () => ({
  requireSession: mock.session,
  revalidateSessionInTransaction: mock.revalidate,
}));
vi.mock("../lib/db", () => ({
  getPool: () => ({
    connect: async () => ({
      query: (sql: string, values?: unknown[]) => db.query(sql, values),
      release: () => {},
    }),
  }),
}));

import { GET as getOnboarding, POST as postOnboarding } from "../app/api/hr/onboarding/route";

let db: PGlite;

const ownerSession: SessionPayload = {
  userId: 1,
  username: "syn-owner",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v1",
};

const nonOwnerAdminSession: SessionPayload = {
  userId: 2,
  username: "syn-admin-2",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v2",
};

const doctorSession: SessionPayload = {
  userId: 3,
  username: "syn-doc",
  role: "doctor",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v3",
};

const verifiedOwner = {
  isVerifiedOwner: true,
  boundOwnerUserId: 1,
  authorizationFingerprint: "syn-fp-owner-1",
};

const postJson = (body: object) =>
  new Request("http://synthetic.invalid/api/hr/onboarding", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE parties (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'doctor',
      phone TEXT,
      commission_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      party_id INTEGER REFERENCES parties(id),
      specialty TEXT,
      branch TEXT,
      permissions TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE hr_staff (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      job_title TEXT NOT NULL DEFAULT '',
      department TEXT NOT NULL DEFAULT 'other',
      work_status TEXT NOT NULL DEFAULT 'active',
      hire_date DATE,
      end_date DATE,
      contract_kind TEXT NOT NULL DEFAULT 'commission',
      salary_amount_minor BIGINT,
      salary_currency TEXT,
      salary_period TEXT,
      salary_effective_on DATE,
      user_id INTEGER UNIQUE REFERENCES users(id),
      user_linked_at TIMESTAMPTZ,
      phone TEXT,
      note TEXT,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE hr_settings (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE CHECK (length(btrim(key)) >= 2),
      value JSONB NOT NULL,
      description TEXT,
      effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
      updated_by TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE hr_staff_changes (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER NOT NULL REFERENCES hr_staff(id),
      actor TEXT NOT NULL,
      actor_role TEXT,
      action TEXT NOT NULL,
      field TEXT,
      old_value TEXT,
      new_value TEXT,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE audit_log (
      id SERIAL PRIMARY KEY,
      action TEXT NOT NULL,
      entity TEXT,
      entity_id TEXT,
      summary TEXT NOT NULL,
      details JSONB,
      actor TEXT NOT NULL,
      actor_role TEXT,
      source_ip TEXT,
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    INSERT INTO users(username, display_name, password_hash, role, is_active)
    VALUES
      ('syn-owner', 'المالك الموثق', 'scrypt:salt:owner', 'admin', TRUE),
      ('syn-unlinked-user', 'مستخدم غير مربوط', 'scrypt:salt:unlinked', 'doctor', TRUE),
      ('syn-already-linked', 'مستخدم مربوط', 'scrypt:salt:linked', 'reception', TRUE);

    INSERT INTO parties(name, kind, commission_percent, is_active)
    VALUES
      ('د. جهة قائمة غير مربوطة', 'doctor', 35, TRUE),
      ('د. جهة غير نشطة', 'doctor', 25, FALSE),
      ('جهة مورد غير طبيب', 'supplier', 0, TRUE);

    INSERT INTO hr_staff(full_name, job_title, department, work_status, contract_kind, user_id, created_by)
    VALUES
      ('موظف مربوط سابقًا', 'استقبال', 'secretariat', 'active', 'commission', 3, 'syn-owner'),
      ('موظف قائم بلا حساب', 'طبيب', 'doctors', 'active', 'commission', NULL, 'syn-owner');
  `);
  await db.exec(readFileSync(join(process.cwd(), "migrations/0176_owner_user_trash_guard.sql"), "utf8"));
}, 45000);

beforeEach(() => {
  mock.session.mockReset();
  mock.revalidate.mockReset();
  mock.owner.mockReset();
  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
});

afterAll(async () => {
  await db?.close();
});

describe("HR StaffPanel UI & CSV parity wiring", () => {
  it("exports StaffPanel, UnifiedOnboardingModal, and wires lifecycle button, account column, and unified onboarding button", () => {
    expect(typeof HrStaffPanel).toBe("function");
    expect(typeof UnifiedOnboardingModal).toBe("function");
    expect(contractKindRequiresSalary("commission")).toBe(false);
    expect(contractKindRequiresSalary("salary")).toBe(true);
    expect(contractKindRequiresSalary("salary_commission")).toBe(true);

    const staffPanelSource = readFileSync(
      join(process.cwd(), "components/hr/StaffPanel.tsx"),
      "utf8",
    );
    expect(staffPanelSource).toContain("StaffServiceLifecycleModal");
    expect(staffPanelSource).toContain("إنهاء / تفعيل الخدمة");
    expect(staffPanelSource).toContain("staff-lifecycle-btn-");
    expect(staffPanelSource).toContain("UnifiedOnboardingModal");
    expect(staffPanelSource).toContain("open-unified-onboarding");
    expect(staffPanelSource).toContain("توظيف موحّد");
    expect(staffPanelSource).toContain("ملف موظف جديد");
    expect(staffPanelSource).not.toContain("hidden overflow-x-auto");
    expect(staffPanelSource).toContain("overflow-x-auto rounded-xl");
    expect(staffPanelSource).toContain("مرتبط");
    expect(staffPanelSource).toContain("بلا حساب");
  });

  it("includes the الحساب column (مرتبط / بلا حساب) in CSV export headers and rows safely", () => {
    expect(STAFF_DIRECTORY_CSV_HEADERS).toContain("الحساب");
    const sampleRows: HrStaffView[] = [
      {
        id: 10,
        fullName: "د. سارة أحمد",
        jobTitle: "طبيب أسنان",
        department: "doctors",
        workStatus: "active",
        hireDate: "2026-01-15",
        endDate: null,
        contractKind: "commission",
        payTerms: null,
        userId: 5,
        phone: null,
        note: null,
        createdAt: "2026-01-15T00:00:00.000Z",
        updatedAt: "2026-01-15T00:00:00.000Z",
      },
      {
        id: 11,
        fullName: "=حارس بوابة",
        jobTitle: "حارس",
        department: "guard",
        workStatus: "active",
        hireDate: "2026-02-01",
        endDate: null,
        contractKind: "salary",
        payTerms: null,
        userId: null,
        phone: null,
        note: null,
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-01T00:00:00.000Z",
      },
    ];

    const csv = buildStaffDirectoryCsv(sampleRows);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("الرقم,الاسم الكامل,المسمى الوظيفي,القسم,حالة العمل,تاريخ الالتحاق,نوع التعاقد,الحساب");
    expect(csv).toContain("د. سارة أحمد");
    expect(csv).toContain(",مرتبط\r\n");
    expect(csv).toContain("'=حارس بوابة");
    expect(csv).toContain(",بلا حساب\r\n");
  });
});

describe("HR IdentityPreviewPanel gap report & zero extra network calls", () => {
  it("computes Gap Report purely from preview.sources and keeps zero extra fetch calls or apply buttons", () => {
    expect(typeof HrIdentityPreviewPanel).toBe("function");

    const preview: IdentityPreview = {
      version: 1,
      readOnly: true,
      sourceDigest: "digest-1",
      previewDigest: "p-digest-1",
      counts: { create: 1, link: 0, skip: 0, conflict: 0 },
      candidates: [],
      sources: {
        accounts: [
          { id: 1, label: "د. أمل", role: "doctor", active: true, partyId: 10 },
          { id: 2, label: "استقبال بلا ملف", role: "reception", active: true, partyId: null },
        ],
        parties: [
          { id: 10, label: "د. أمل", kind: "doctor", active: true },
          { id: 11, label: "د. خالد نشط بلا ملف", kind: "doctor", active: true },
          { id: 12, label: "د. قديم غير نشط", kind: "doctor", active: false },
          { id: 13, label: "مورد مستبعد", kind: "supplier", active: true },
        ],
        staff: [
          {
            id: 100,
            label: "د. أمل",
            userId: 1,
            workStatus: "active",
            hireDateRecorded: true,
            salaryTermsComplete: false,
            contractKind: "commission",
          },
          {
            id: 101,
            label: "موظف ناقص الروابط",
            userId: null,
            workStatus: "active",
            hireDateRecorded: true,
            salaryTermsComplete: false,
            contractKind: "commission",
          },
        ],
        contracts: [],
        payrollLinks: [],
      },
    };

    const report = computeIdentityGapReport(preview);
    expect(report.accountsWithoutStaff.map((a) => a.id)).toEqual([2]);
    expect(report.partiesWithoutStaff.map((p) => p.id)).toEqual([11, 12]);
    expect(report.activePartiesWithoutStaff.map((p) => p.id)).toEqual([11]);
    expect(report.staffMissingLinks).toHaveLength(1);
    expect(report.staffMissingLinks[0]).toMatchObject({
      staff: { id: 101 },
      missingAccount: true,
      missingParty: true,
    });

    const source = readFileSync(
      join(process.cwd(), "components/hr/IdentityPreviewPanel.tsx"),
      "utf8",
    );
    const fetchMatches = source.match(/\bfetch\s*\(/g) ?? [];
    expect(fetchMatches).toHaveLength(1);
    expect(source).toContain("/api/hr/identity-preview");
    expect(source).toContain("/settings/users");
    expect(source).toContain("/settings/owner-setup");
    expect(source).toContain("0107");
    expect(source).not.toMatch(/تطبيق|حفظ الربط/);
  });
});

describe("POST /api/hr/onboarding fail-closed auth, validation, and atomic commit", () => {
  it("returns 401 when unauthenticated and 403 for non-owner admin or non-admin roles", async () => {
    mock.session.mockResolvedValueOnce(null);
    expect((await postOnboarding(postJson({ operation: "preview", fullName: "د. اختبار" }))).status).toBe(401);

    mock.session.mockResolvedValueOnce(nonOwnerAdminSession);
    mock.owner.mockResolvedValueOnce({
      isVerifiedOwner: false,
      boundOwnerUserId: 1,
      authorizationFingerprint: null,
    });
    expect(
      (
        await postOnboarding(
          postJson({
            operation: "commit",
            fullName: "د. اختبار",
            department: "doctors",
            contractKind: "commission",
          }),
        )
      ).status,
    ).toBe(403);

    mock.session.mockResolvedValueOnce(doctorSession);
    expect((await getOnboarding()).status).toBe(403);
  });

  it("rejects invalid inputs and privilege escalation keys with 400", async () => {
    const invalidPayloads = [
      { operation: "commit", fullName: "أ", department: "doctors", contractKind: "commission" },
      { operation: "commit", fullName: "د. صالح", department: "unknown_dept", contractKind: "commission" },
      { operation: "commit", fullName: "د. صالح", department: "doctors", contractKind: "invalid_kind" },
      { operation: "commit", fullName: "د. صالح", department: "doctors", contractKind: "salary" },
      {
        operation: "commit",
        fullName: "د. صالح",
        department: "doctors",
        contractKind: "commission",
        accountMode: "create_new",
        username: "dr.saleh",
        password: "short",
        role: "doctor",
      },
      {
        operation: "commit",
        fullName: "د. صالح",
        department: "doctors",
        contractKind: "commission",
        accountMode: "create_new",
        username: "dr.saleh",
        password: "strong-password-123",
        role: "superowner",
      },
      {
        operation: "commit",
        fullName: "د. صالح",
        department: "doctors",
        contractKind: "commission",
        permissions: { canManageUsers: true },
      },
      {
        operation: "commit",
        fullName: "د. صالح",
        department: "doctors",
        contractKind: "commission",
        isOwner: true,
      },
    ];

    for (const payload of invalidPayloads) {
      const res = await postOnboarding(postJson(payload));
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }
  });

  it("atomically creates staff, doctor party, and login account with permissions=NULL and zero plaintext password in audit", async () => {
    const secretPassword = "VerySecret!Password2026";
    const res = await postOnboarding(
      postJson({
        operation: "commit",
        staffMode: "create_new",
        fullName: "د. طارق منصور",
        jobTitle: "أخصائي تقويم",
        department: "doctors",
        contractKind: "commission",
        hireDate: "2026-03-01",
        partyMode: "create_new",
        partyName: "د. طارق منصور",
        commissionPercent: 40,
        accountMode: "create_new",
        username: "dr.tareq",
        password: secretPassword,
        role: "doctor",
        specialty: "تقويم أسنان",
        reason: "توظيف طبيب جديد",
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      ok: boolean;
      staffId: number;
      userId: number;
      partyId: number;
      staffCreated: boolean;
      userCreated: boolean;
      partyCreated: boolean;
    };
    expect(body).toMatchObject({
      ok: true,
      staffCreated: true,
      userCreated: true,
      partyCreated: true,
    });

    const staffRow = (
      await db.query<{ work_status: string; user_id: number; user_linked_at: unknown; created_by: string }>(
        "SELECT work_status, user_id, user_linked_at, created_by FROM hr_staff WHERE id = $1",
        [body.staffId],
      )
    ).rows[0];
    expect(staffRow.work_status).toBe("active");
    expect(Number(staffRow.user_id)).toBe(body.userId);
    expect(staffRow.user_linked_at).not.toBeNull();
    expect(staffRow.created_by).toBe("syn-owner");

    const userRow = (
      await db.query<{
        username: string;
        role: string;
        party_id: number;
        permissions: string | null;
        is_active: boolean;
        password_hash: string;
      }>("SELECT username, role, party_id, permissions, is_active, password_hash FROM users WHERE id = $1", [
        body.userId,
      ])
    ).rows[0];
    expect(userRow.username).toBe("dr.tareq");
    expect(userRow.role).toBe("doctor");
    expect(Number(userRow.party_id)).toBe(body.partyId);
    expect(userRow.permissions).toBeNull();
    expect(userRow.is_active).toBe(true);
    expect(userRow.password_hash).toMatch(/^scrypt:/);
    expect(userRow.password_hash).not.toContain(secretPassword);

    const changes = (
      await db.query<{ action: string }>(
        "SELECT action FROM hr_staff_changes WHERE staff_id = $1 ORDER BY id ASC",
        [body.staffId],
      )
    ).rows;
    expect(changes.map((c) => c.action)).toEqual(["create", "link_user"]);

    const audits = (await db.query<{ action: string; details: unknown }>("SELECT action, details FROM audit_log")).rows;
    expect(JSON.stringify(audits)).not.toContain(secretPassword);
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["hr.staff.create", "party.create", "user.create", "hr.staff.link_user"]),
    );
  });

  it("rolls back completely on duplicate username (409) and already-linked user (409) and protected owner (403)", async () => {
    const countStaff = async () =>
      Number((await db.query<{ n: string }>("SELECT count(*)::text AS n FROM hr_staff")).rows[0].n);
    const countParties = async () =>
      Number((await db.query<{ n: string }>("SELECT count(*)::text AS n FROM parties")).rows[0].n);

    const beforeStaff = await countStaff();
    const beforeParties = await countParties();

    const dupRes = await postOnboarding(
      postJson({
        operation: "commit",
        staffMode: "create_new",
        fullName: "د. مكرر يجب التراجع",
        department: "doctors",
        contractKind: "commission",
        partyMode: "create_new",
        accountMode: "create_new",
        username: "dr.tareq",
        password: "another-password-123",
        role: "doctor",
      }),
    );
    expect(dupRes.status).toBe(409);
    expect((await dupRes.json()).code).toBe("username_exists");
    expect(await countStaff()).toBe(beforeStaff);
    expect(await countParties()).toBe(beforeParties);

    const linkedRes = await postOnboarding(
      postJson({
        operation: "commit",
        staffMode: "create_new",
        fullName: "موظف بحساب مستخدم مسبقًا",
        department: "secretariat",
        contractKind: "commission",
        accountMode: "link_existing",
        existingUserId: 3,
      }),
    );
    expect(linkedRes.status).toBe(409);
    expect((await linkedRes.json()).code).toBe("user_already_linked");
    expect(await countStaff()).toBe(beforeStaff);

    const ownerLinkRes = await postOnboarding(
      postJson({
        operation: "commit",
        staffMode: "link_existing",
        staffId: 2,
        accountMode: "link_existing",
        existingUserId: 1,
      }),
    );
    expect(ownerLinkRes.status).toBe(403);
    expect((await ownerLinkRes.json()).code).toBe("owner_account_protected");
  });

  it("refuses a recoverably archived user link and rolls back new staff creation", async () => {
    const archived = await db.query<{ id: number }>(
      "INSERT INTO users(username, display_name, password_hash, role, is_active) VALUES ('syn-archived-link', 'Archived synthetic user', 'scrypt:salt:archive', 'doctor', FALSE) RETURNING id",
    );
    const archivedId = archived.rows[0].id;
    await db.query(
      "INSERT INTO hr_settings(key, value, updated_by) VALUES ('owner_hr_trash_bin_v1', $1::jsonb, 'syn-owner')",
      [JSON.stringify({ items: [{ entityKind: "user", entityId: archivedId, restoredAt: null }] })],
    );
    const before = (await db.query<{ n: string }>("SELECT count(*)::text AS n FROM hr_staff")).rows[0].n;
    const res = await postOnboarding(postJson({
      operation: "commit", staffMode: "create_new", fullName: "Synthetic archived account link",
      department: "doctors", contractKind: "commission", accountMode: "link_existing", existingUserId: archivedId,
    }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("user_in_owner_trash");
    expect((await db.query<{ n: string }>("SELECT count(*)::text AS n FROM hr_staff")).rows[0].n).toBe(before);
    expect((await db.query("SELECT id FROM hr_staff WHERE user_id=$1", [archivedId])).rows).toEqual([]);
  });

  it("links existing staff + existing unlinked user + existing unclaimed active doctor party atomically", async () => {
    const res = await postOnboarding(
      postJson({
        operation: "commit",
        staffMode: "link_existing",
        staffId: 2,
        accountMode: "link_existing",
        existingUserId: 2,
        partyMode: "link_existing",
        existingPartyId: 1,
        reason: "ربط موحّد لملف قائم",
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      ok: true,
      staffId: 2,
      userId: 2,
      partyId: 1,
      staffCreated: false,
      userCreated: false,
      partyCreated: false,
    });

    const staff = (await db.query<{ user_id: number }>("SELECT user_id FROM hr_staff WHERE id = 2")).rows[0];
    const user = (await db.query<{ party_id: number }>("SELECT party_id FROM users WHERE id = 2")).rows[0];
    expect(Number(staff.user_id)).toBe(2);
    expect(Number(user.party_id)).toBe(1);
  });
});
