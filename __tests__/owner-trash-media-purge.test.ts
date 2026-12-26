import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";
import { AUDIT_LABEL, SENSITIVE_ACTIONS } from "../lib/audit";
import { putFile, statFileByKey } from "../lib/files";
import { HR_PAYROLL_SQL } from "../lib/hr-payroll-schema";
import { HTTP_PERMISSIONS } from "../lib/http-permissions";
import {
  isValidPurgeConfirmPhrase,
  jsonValueReferencesDocument,
  OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
} from "../lib/owner-trash-media-purge";
import { OWNER_RESERVED_OPERATIONS } from "../lib/staff-role-permissions-catalog";

const mock = vi.hoisted(() => ({ owner: vi.fn(), session: vi.fn(), revalidate: vi.fn() }));
vi.mock("../lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mock.owner }));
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
    query: (sql: string, values?: unknown[]) => db.query(sql, values),
  }),
  insertAuditRow: async (
    client: DbClient,
    input: {
      action: string;
      entity?: string | null;
      entityId: number;
      entityLabel?: string | null;
      details?: Record<string, unknown> | null;
      actor?: string;
    },
  ) => {
    await client.query(
      "INSERT INTO qa_audit(action, entity, entity_id, entity_label, details, actor) VALUES($1, $2, $3, $4, $5::jsonb, $6)",
      [
        input.action,
        input.entity ?? null,
        input.entityId,
        input.entityLabel ?? null,
        JSON.stringify(input.details ?? null),
        input.actor ?? "syn-owner",
      ],
    );
  },
}));

import { GET, POST } from "../app/api/owner/trash/media-purge/route";

let db: PGlite;
let tempDocsDir: string;
let prevDocsDir: string | undefined;
let patientId = 0;

const ownerSession: SessionPayload = {
  userId: 101,
  username: "syn-owner",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v1",
};
const delegatedAdminWithBackupSession: SessionPayload = {
  userId: 102,
  username: "syn-admin-backup",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-v2",
};
const verifiedOwner = {
  isVerifiedOwner: true,
  boundOwnerUserId: 101,
  authorizationFingerprint: "syn-fp-owner-101",
};

const postJson = (data: object) =>
  POST(
    new Request("http://synthetic.invalid/api/owner/trash/media-purge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  );

beforeAll(async () => {
  prevDocsDir = process.env.DOCUMENTS_DIR;
  tempDocsDir = mkdtempSync(join(tmpdir(), "aqlan-media-purge-unit-"));
  process.env.DOCUMENTS_DIR = tempDocsDir;

  db = new PGlite();
  await db.exec(`
    CREATE TABLE patients (
      id serial PRIMARY KEY,
      patient_number text NOT NULL UNIQUE,
      full_name text NOT NULL,
      photo_document_id integer
    );
    CREATE TABLE visits (
      id serial PRIMARY KEY,
      patient_id integer NOT NULL REFERENCES patients(id),
      status text NOT NULL DEFAULT 'waiting',
      signed_at timestamptz,
      invoice_id integer
    );
    CREATE TABLE patient_documents (
      id serial PRIMARY KEY,
      patient_id integer NOT NULL REFERENCES patients(id),
      visit_id integer REFERENCES visits(id),
      ortho_case_id integer,
      adjustment_id integer,
      parent_document_id integer REFERENCES patient_documents(id),
      kind text NOT NULL DEFAULT 'photo',
      title text NOT NULL,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL,
      sha256 text NOT NULL,
      storage_key text NOT NULL,
      note text,
      uploaded_by text NOT NULL DEFAULT 'syn-owner',
      uploaded_at timestamptz NOT NULL DEFAULT NOW(),
      removed_at timestamptz,
      removed_by text,
      removed_note text
    );
    CREATE TABLE ceph_analyses (
      id serial PRIMARY KEY,
      document_id integer NOT NULL REFERENCES patient_documents(id),
      status text NOT NULL DEFAULT 'draft'
    );
    CREATE TABLE expense_attachments (
      id serial PRIMARY KEY,
      storage_key text NOT NULL,
      sha256 text NOT NULL
    );
    CREATE TABLE settings (
      key text PRIMARY KEY,
      value text NOT NULL
    );
    CREATE TABLE qa_audit (
      id serial PRIMARY KEY,
      action text NOT NULL,
      entity text,
      entity_id integer NOT NULL,
      entity_label text,
      details jsonb,
      actor text NOT NULL
    );
  `);
  const hrSettingsSql = HR_PAYROLL_SQL.match(/CREATE TABLE IF NOT EXISTS hr_settings \([\s\S]+?\);/)?.[0];
  if (!hrSettingsSql) throw new Error("Missing hr_settings DDL");
  await db.exec(hrSettingsSql);

  const { rows: [p] } = await db.query<{ id: number }>(
    "INSERT INTO patients(patient_number, full_name) VALUES ('SYN-MP-1', 'SYN مريض اختبار الوسائط') RETURNING id",
  );
  patientId = p.id;

  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
}, 45000);

afterAll(async () => {
  await db?.close();
  if (prevDocsDir === undefined) delete process.env.DOCUMENTS_DIR;
  else process.env.DOCUMENTS_DIR = prevDocsDir;
  rmSync(tempDocsDir, { recursive: true, force: true });
});

describe("Safe permanent media purge — unit, security & contract checks", () => {
  it("registers HTTP permissions, audit labels, sensitive actions, and owner-reserved catalog entry", () => {
    expect(HTTP_PERMISSIONS["/api/owner/trash/media-purge"]).toEqual({
      GET: ["admin"],
      POST: ["admin"],
    });
    expect(AUDIT_LABEL["document.restore"]).toMatch(/[؀-ۿ]/);
    expect(AUDIT_LABEL["document.permanent_purge_pending"]).toMatch(/[؀-ۿ]/);
    expect(AUDIT_LABEL["document.permanent_purge"]).toMatch(/[؀-ۿ]/);
    expect(AUDIT_LABEL["document.permanent_purge_failed"]).toMatch(/[؀-ۿ]/);
    expect(SENSITIVE_ACTIONS).toContain("document.permanent_purge_pending");
    expect(SENSITIVE_ACTIONS).toContain("document.permanent_purge");
    expect(SENSITIVE_ACTIONS).toContain("document.permanent_purge_failed");
    expect(OWNER_RESERVED_OPERATIONS.map((o) => o.key)).toContain(
      "owner.trash.media_permanent_purge",
    );
  });

  it("matches exact structured JSONB document references without false substring matches", () => {
    expect(jsonValueReferencesDocument({ documentId: 42 }, 42)).toBe(true);
    expect(jsonValueReferencesDocument({ linkedMediaId: "doc-42" }, 42)).toBe(true);
    expect(jsonValueReferencesDocument({ cbct: { imageDocumentId: "42" } }, 42)).toBe(true);
    expect(jsonValueReferencesDocument({ model_3d: { fileDocumentId: 42 } }, 42)).toBe(true);
    expect(jsonValueReferencesDocument({ presentation: { slides: [{ mediaId: "doc-42" }] } }, 42)).toBe(true);
    expect(jsonValueReferencesDocument({ refs: [{ kind: "document", id: 42, version: "sha256:abc" }] }, 42)).toBe(true);
    // Must NEVER false-match digits inside larger IDs or unrelated text
    expect(jsonValueReferencesDocument({ documentId: 420, phone: "7742000", note: "doc-420" }, 42)).toBe(false);
    expect(jsonValueReferencesDocument({ id: 42, kind: "visit" }, 42)).toBe(false);
  });

  it("validates explicit confirmation phrases strictly", () => {
    expect(isValidPurgeConfirmPhrase(OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR)).toBe(true);
    expect(isValidPurgeConfirmPhrase("  حذف   نهائي ")).toBe(true);
    expect(isValidPurgeConfirmPhrase("PERMANENT DELETE")).toBe(true);
    expect(isValidPurgeConfirmPhrase("")).toBe(false);
    expect(isValidPurgeConfirmPhrase("حذف")).toBe(false);
    expect(isValidPurgeConfirmPhrase(null)).toBe(false);
  });

  it("denies unauthenticated (401), all 5 non-admin roles (403), and delegated admin even with backup grant (403) before reading body", async () => {
    mock.session.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);

    for (const role of ["doctor", "reception", "assistant", "cashier", "accountant"] as const) {
      mock.session.mockResolvedValueOnce({
        userId: 200,
        username: `syn-${role}`,
        role,
        expiresAt: Date.now() + 3_600_000,
        credentialVersion: "syn-v",
      });
      const req = new Request("http://synthetic.invalid/api/owner/trash/media-purge", {
        method: "POST",
        body: "must-not-be-read",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      expect(req.bodyUsed).toBe(false);
    }

    // Delegated admin (even if they hold canDownloadFullBackup in DB) has isVerifiedOwner=false -> MUST be denied 403!
    mock.session.mockResolvedValueOnce(delegatedAdminWithBackupSession);
    mock.owner.mockResolvedValueOnce({
      isVerifiedOwner: false,
      boundOwnerUserId: 101,
      authorizationFingerprint: null,
    });
    const req = new Request("http://synthetic.invalid/api/owner/trash/media-purge", {
      method: "POST",
      body: "must-not-be-read",
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(req.bodyUsed).toBe(false);
  });

  it("rolls back both DB row and staged physical file if owner proof rotates mid-transaction", async () => {
    const stored = await putFile(Buffer.from("SYN-IMAGE-PROOF-ROTATION-PAYLOAD-001"), "jpg");
    const { rows: [doc] } = await db.query<{ id: number }>(
      `INSERT INTO patient_documents(patient_id, kind, title, mime_type, size_bytes, sha256, storage_key, removed_at, removed_by, removed_note)
       VALUES ($1, 'photo', 'SYN صورة دوران إثبات الملكية', 'image/jpeg', $2, $3, $4, NOW(), 'syn-owner', 'SYN نقل للسلة')
       RETURNING id`,
      [patientId, stored.sizeBytes, stored.sha256, stored.key],
    );

    const prevRes = await postJson({ operation: "preview", documentId: doc.id });
    expect(prevRes.status).toBe(200);
    const preview = await prevRes.json();
    expect(preview.eligible).toBe(true);
    expect(preview.expectedReclaimableBytes).toBe(stored.sizeBytes);

    // Rotate owner proof on the 3rd (post-action pre-commit) verification
    mock.owner
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce({ ...verifiedOwner, authorizationFingerprint: "syn-fp-rotated-999" });

    const purgeRes = await postJson({
      operation: "purge",
      documentId: doc.id,
      purgeToken: preview.purgeToken,
      reason: "SYN اختبار دوران إثبات المالك",
      confirmPermanentDelete: true,
      confirmPhrase: OWNER_MEDIA_PURGE_CONFIRM_PHRASE_AR,
      idempotencyKey: "syn-idem-rotate-1",
    });
    expect(purgeRes.status).toBe(403);
    // Physical file MUST have been rolled back intact!
    expect((await statFileByKey(stored.key)).exists).toBe(true);
    // DB row MUST remain intact!
    expect((await db.query("SELECT id FROM patient_documents WHERE id = $1", [doc.id])).rows).toHaveLength(1);
  });

  it("keeps GET /api/owner/trash/media-purge strictly side-effect-free for pending_unlink items and only unlinks on explicit POST reconcile", async () => {
    const payload = Buffer.from("SYN-GET-SIDE-EFFECT-FREE-TEST-PAYLOAD-999");
    const stored = await putFile(payload, "jpg");
    const purgeId = "syn-pending-get-test-1";
    const receipt = {
      purgeId,
      status: "pending_unlink",
      documentId: 99911,
      patientId,
      patientNumber: "SYN-MP-1",
      patientName: "SYN مريض اختبار الوسائط",
      title: "SYN ملف معلّق لا يُحذف بـ GET",
      kind: "photo",
      mimeType: "image/jpeg",
      estimatedFileBytes: stored.sizeBytes,
      bytesFreed: 0,
      verifiedBytesFreed: 0,
      pendingBytesToFree: stored.sizeBytes,
      dbSizeBytes: stored.sizeBytes,
      storageKey: stored.key,
      sha256: stored.sha256,
      storageKeyPrefix: stored.key.slice(0, 14),
      sha256Prefix: stored.sha256.slice(0, 12),
      reason: "SYN اختبار عدم وجود آثار جانبية في GET",
      purgedAt: new Date().toISOString(),
      finalizedAt: null,
      purgedBy: "syn-owner",
      idempotencyKey: "syn-idem-get-readonly",
      unlinkAttempts: 0,
      lastUnlinkError: "deferred_for_active_backup",
    };
    await db.query(
      `INSERT INTO hr_settings (key, value, description, updated_by)
       VALUES ('owner_media_purge_ledger_v1', $1::jsonb, 'syn-test', 'syn-owner')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify({ version: 1, items: [receipt] })],
    );

    // Calling GET twice MUST NOT delete the file or mutate the ledger!
    for (let i = 0; i < 2; i++) {
      const getRes = await GET();
      expect(getRes.status).toBe(200);
      const view = await getRes.json();
      expect(view.pendingUnlinkItems).toHaveLength(1);
      expect(view.pendingUnlinkItems[0].purgeId).toBe(purgeId);
      expect(view.pendingUnlinkItems[0].bytesFreed).toBe(0);
      expect(view.pendingUnlinkItems[0].verifiedBytesFreed).toBe(0);
      expect(view.pendingUnlinkItems[0].estimatedFileBytes).toBe(stored.sizeBytes);
      expect(view.totals.verifiedBytesFreed).toBe(0);
      expect(view.totals.pendingUnlinkEstimatedBytes).toBe(stored.sizeBytes);
      expect((await statFileByKey(stored.key)).exists).toBe(true);
    }

    const auditsBefore = await db.query(
      "SELECT action FROM qa_audit WHERE entity_id = $1 AND action = 'document.permanent_purge'",
      [99911],
    );
    expect(auditsBefore.rows).toHaveLength(0);

    // Explicit authorized POST reconcile MUST now perform physical unlink & record verified bytesFreed!
    const recRes = await postJson({ operation: "reconcile", purgeId });
    expect(recRes.status).toBe(200);
    const recJson = await recRes.json();
    expect(recJson.ok).toBe(true);
    expect(recJson.completed).toBe(1);
    expect(recJson.bytesFreedNow).toBe(stored.sizeBytes);
    expect((await statFileByKey(stored.key)).exists).toBe(false);

    const viewAfter = await (await GET()).json();
    expect(viewAfter.pendingUnlinkItems).toHaveLength(0);
    expect(viewAfter.totals.verifiedBytesFreed).toBe(stored.sizeBytes);
    expect(viewAfter.purgedHistory[0].pendingBytesToFree).toBe(0);

    const auditsAfter = await db.query(
      "SELECT action, details FROM qa_audit WHERE entity_id = $1 AND action = 'document.permanent_purge'",
      [99911],
    );
    expect(auditsAfter.rows).toHaveLength(1);
  });

  it("wires OwnerTrashModal media purge tab cleanly without mount-time /api/owner/trash/media-purge fetch on settings pages", () => {
    const modalSrc = readFileSync(join(process.cwd(), "components/hr/OwnerTrashModal.tsx"), "utf8");
    const panelSrc = readFileSync(join(process.cwd(), "components/hr/OwnerTrashMediaPurgePanel.tsx"), "utf8");
    const settingsSrc = readFileSync(join(process.cwd(), "app/settings/page.tsx"), "utf8");
    const usersSrc = readFileSync(join(process.cwd(), "app/settings/users/page.tsx"), "utf8");

    expect(modalSrc).toContain('data-testid="owner-trash-media-tab"');
    expect(modalSrc).toContain("OwnerTrashMediaPurgePanel");
    expect(panelSrc).toContain('data-testid="owner-media-reclaimable-bytes"');
    expect(panelSrc).toContain('data-testid="owner-media-purge-reason"');
    expect(panelSrc).toContain('data-testid="owner-media-purge-checkbox"');
    expect(panelSrc).toContain('data-testid="owner-media-purge-phrase"');
    expect(panelSrc).toContain('data-testid="owner-media-purge-confirm-btn"');
    expect(settingsSrc).not.toContain("/api/owner/trash/media-purge");
    expect(usersSrc).not.toContain("/api/owner/trash/media-purge");
  });
});
