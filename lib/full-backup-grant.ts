import { createHash } from "node:crypto";
import { sessionCredentialVersion, type SessionPayload } from "./auth";
import { getPool, insertAuditRow, type DbClient, type AuditInput } from "./db";
import { evaluateOwnerAuthorityForSession, type EvaluatedOwnerAuthority } from "./owner-proof-runtime";
import { isRole } from "./roles";

export const FULL_BACKUP_GRANT_KEY = "canDownloadFullBackup";
export const FULL_BACKUP_NO_STORE = { "Cache-Control": "private, no-store" };
export interface FullBackupGrantRow {
  id: number;
  role: string;
  is_active: boolean;
  password_hash: string;
  full_backup_download_grant: unknown;
}
export const FULL_BACKUP_GRANT_SELECT = "SELECT id, role, is_active, password_hash, full_backup_download_grant FROM users";

export function fullBackupGrantRevision(row: FullBackupGrantRow): string {
  return createHash("sha256").update(JSON.stringify([
    row.id, row.role, row.is_active, sessionCredentialVersion(row.password_hash), row.full_backup_download_grant,
  ])).digest("hex");
}

export function fullBackupGrantMatches(row: FullBackupGrantRow, authority: EvaluatedOwnerAuthority): boolean {
  if (authority.proofState !== "active" || !authority.boundOwnerUserId || !authority.bindingGeneration ||
      !authority.scope || !row.is_active || !isRole(row.role)) return false;
  const grant = row.full_backup_download_grant;
  if (!grant || typeof grant !== "object" || Array.isArray(grant)) return false;
  const g = grant as Record<string, unknown>;
  return g.ownerId === authority.boundOwnerUserId &&
    g.generation === authority.bindingGeneration &&
    g.clinic === authority.scope.clinic && g.environment === authority.scope.environment &&
    g.targetId === row.id && g.targetCredential === sessionCredentialVersion(row.password_hash) &&
    g.role === row.role;
}

export function makeFullBackupGrant(row: FullBackupGrantRow, authority: EvaluatedOwnerAuthority) {
  if (!authority.isVerifiedOwner || !authority.boundOwnerUserId || !authority.bindingGeneration || !authority.scope ||
      !row.is_active || !isRole(row.role)) throw new Error("unverified full backup grant");
  return {
    ownerId: authority.boundOwnerUserId, generation: authority.bindingGeneration,
    clinic: authority.scope.clinic, environment: authority.scope.environment,
    targetId: row.id, targetCredential: sessionCredentialVersion(row.password_hash), role: row.role,
  };
}

export async function fullBackupDownloadDecision(session: SessionPayload | null, client?: DbClient): Promise<200 | 401 | 403 | 503> {
  if (!session) return 401;
  try {
    const authority = await evaluateOwnerAuthorityForSession(session, client);
    if (authority.proofState === "unreachable") return 503;
    if (!authority.account || authority.account.id !== session.userId || authority.account.role !== session.role) return 403;
    if (authority.isVerifiedOwner && authority.boundOwnerUserId === session.userId) return 200;
    if (authority.proofState !== "active" || authority.state !== "bound_other") return 403;
    const result = await (client ?? getPool()).query<FullBackupGrantRow>(
      FULL_BACKUP_GRANT_SELECT + " WHERE id=$1 AND is_active", [session.userId],
    );
    const row = result.rows[0];
    return row && row.role === session.role &&
      authority.account.credentialVersion === sessionCredentialVersion(row.password_hash) &&
      fullBackupGrantMatches(row, authority) ? 200 : 403;
  } catch { return 503; }
}

/** No sensitive export starts unless its initiation is auditable. */
export async function recordFullBackupStart(input: AuditInput): Promise<boolean> {
  try { await insertAuditRow(getPool(), input); return true; } catch { return false; }
}
