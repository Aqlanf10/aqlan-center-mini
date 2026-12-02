import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import type { DbPool } from "../../lib/db";
import { vi } from "vitest";

/** Money route fixtures cross a real, locked users row at commit. */
export async function seedFinanceActor(db: DbPool, username: string): Promise<SessionPayload> {
  if (!process.env.SESSION_SECRET) vi.stubEnv("SESSION_SECRET", "synthetic-only-transaction-staff-credential-key");
  const passwordHash = "unused-synthetic-password-hash";
  const {rows: [user]} = await db.query<{id:number}>(
    "INSERT INTO users(username,display_name,password_hash,role) VALUES($1,'Synthetic finance employee',$2,'admin') RETURNING id",
    [username, passwordHash]);
  return { userId: user.id, username, role: "admin", expiresAt: Date.now() + 3600000,
    credentialVersion: sessionCredentialVersion(passwordHash) };
}
