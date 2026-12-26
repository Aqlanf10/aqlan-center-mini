import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "../lib/roles";
import { sessionCredentialVersion, type SessionPayload } from "../lib/auth";
import type { EvaluatedOwnerAuthority } from "../lib/owner-proof-runtime";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), query: vi.fn(), session: vi.fn(), audit: vi.fn(), sql: vi.fn(),
  fullBlocks: vi.fn(), documents: vi.fn(),
}));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mocks.auth }));
vi.mock("@/lib/db", () => ({
  getPool: () => ({ query: mocks.query }), recordAudit: mocks.audit, insertAuditRow: mocks.audit, backupSqlLines: mocks.sql,
  documentsForArchive: mocks.documents,
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/fullBackup", () => ({ fullBackupBlocks: mocks.fullBlocks }));
vi.mock("@/lib/files", () => ({ storageStatus: vi.fn(), readFileByKey: vi.fn() }));

import { fullBackupDownloadDecision, fullBackupGrantMatches, makeFullBackupGrant, type FullBackupGrantRow } from "../lib/full-backup-grant";
import { GET as full } from "../app/api/backup/full/route";
import { GET as sql } from "../app/api/backup/route";
import { GET as docs } from "../app/api/backup/documents/route";

const version = () => sessionCredentialVersion("synthetic-hash");
const owner = () => ({
  isVerifiedOwner: true, proofState: "active", state: "bound_self", boundOwnerUserId: 1, bindingGeneration: "7",
  scope: { clinic: "mini", environment: "staging" },
  account: { id: 1, role: "admin", credentialVersion: version() },
} as EvaluatedOwnerAuthority);
function row(role: string): FullBackupGrantRow {
  return { id: 2, role, is_active: true, password_hash: "synthetic-hash", full_backup_download_grant: null };
}
function delegated(role: string): EvaluatedOwnerAuthority {
  return { ...owner(), isVerifiedOwner: false, state: "bound_other",
    account: { ...owner().account!, id: 2, role, credentialVersion: version() } };
}
function session(role: string): SessionPayload {
  return { userId: 2, username: "synthetic", role, expiresAt: Date.now()+10000 };
}

beforeEach(() => {
  process.env.SESSION_SECRET = "synthetic-secret-for-backup-grant-unit-tests";
  vi.resetAllMocks();
});

describe("Independent backup download authority", () => {
  it.each(ROLES)("denies %s by default and allows only its fresh explicit owner grant", async role => {
    const r = row(role);
    mocks.auth.mockResolvedValue(delegated(role));
    mocks.query.mockResolvedValue({ rows: [r] });
    expect(await fullBackupDownloadDecision(session(role))).toBe(403);
    r.full_backup_download_grant = makeFullBackupGrant(r, owner());
    expect(await fullBackupDownloadDecision(session(role))).toBe(200);
    r.full_backup_download_grant = null;
    expect(await fullBackupDownloadDecision(session(role))).toBe(403);
  });

  it("owner admitted; unauthenticated, rotated binding and wrong scope never grant", async () => {
    mocks.auth.mockResolvedValue(owner());
    expect(await fullBackupDownloadDecision({ ...session("admin"), userId: 1 })).toBe(200);
    expect(await fullBackupDownloadDecision(null)).toBe(401);
    const r = row("assistant");
    r.full_backup_download_grant = makeFullBackupGrant(r, owner());
    expect(fullBackupGrantMatches(r, { ...delegated("assistant"), bindingGeneration: "8" })).toBe(false);
    expect(fullBackupGrantMatches(r, { ...delegated("assistant"), scope: { clinic: "mini", environment: "production" } })).toBe(false);
    expect(fullBackupGrantMatches({ ...r, password_hash: "rotated" }, delegated("assistant"))).toBe(false);
    expect(fullBackupGrantMatches({ ...r, is_active: false }, delegated("assistant"))).toBe(false);
    expect(fullBackupGrantMatches({ ...r, role: "doctor" }, delegated("doctor"))).toBe(false);
    mocks.auth.mockResolvedValue({ ...delegated("assistant"), proofState: "unreachable" });
    expect(await fullBackupDownloadDecision(session("assistant"))).toBe(503);
    mocks.auth.mockResolvedValue({ ...delegated("assistant"), proofState: "unconfigured", boundOwnerUserId: null });
    expect(await fullBackupDownloadDecision(session("assistant"))).toBe(403);
  });

  it("all three download endpoints deny before audit or reading bytes without independent grant", async () => {
    mocks.session.mockResolvedValue(session("admin"));
    mocks.auth.mockResolvedValue(delegated("admin"));
    mocks.query.mockResolvedValue({ rows: [row("admin")] });
    for (const action of [() => full(new Request("https://synthetic.invalid/api/backup/full")), sql, docs]) {
      expect((await action()).status).toBe(403);
    }
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.fullBlocks).not.toHaveBeenCalled();
    expect(mocks.documents).not.toHaveBeenCalled();
  });
  it("even the owner cannot stream a full backup if the initiation audit cannot be recorded", async () => {
    mocks.session.mockResolvedValue({...session("admin"), userId: 1});
    mocks.auth.mockResolvedValue(owner());
    mocks.audit.mockRejectedValue(new Error("synthetic audit unavailable"));
    expect((await full(new Request("https://synthetic.invalid/api/backup/full"))).status).toBe(503);
    expect(mocks.fullBlocks).not.toHaveBeenCalled();
  });

});
