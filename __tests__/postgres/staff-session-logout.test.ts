import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
const transport = vi.hoisted(() => ({ headers: new Headers(), cookie: "" }));
vi.mock("next/headers", () => ({ headers: async () => transport.headers,
  cookies: async () => ({ get: () => transport.cookie ? { value: transport.cookie } : undefined }) }));
assertRealPostgresUrl(); stubPostgresEnv();
vi.stubEnv("SESSION_SECRET","synthetic-staff-logout-pg-secret-0123456789");
const db = await import("../../lib/db");
const auth = await import("../../lib/auth");
const { requireSession, revalidateSessionInTransaction } = await import("../../lib/session");
const { requireBackupAdminReadOnly } = await import("../../lib/backupReadOnly");
const { POST } = await import("../../app/api/auth/logout/route");
let userId: number, credentialVersion: string;
beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await db.ensureSchema();
  const hash = await auth.hashPassword("synthetic-staff-logout-test-password");
  credentialVersion = auth.sessionCredentialVersion(hash);
  const { rows } = await db.getPool().query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES('logout-synthetic','Synthetic Logout',$1,'admin',TRUE) RETURNING id", [hash]);
  userId=rows[0].id;
}, 180_000);
afterAll(async () => db.resetPoolForTesting());
it("persists revoked legacy/new token, denies both transports and read-only backup while retaining independent sessions", async () => {
  const base = { userId, username: "logout-synthetic", role: "admin", expiresAt: Date.now()+60_000, credentialVersion };
  const second = { ...base, sessionId: auth.newStaffSessionId() };
  const third = { ...base, sessionId: auth.newStaffSessionId() };
  const token = auth.createSessionToken(base), secondToken = auth.createSessionToken(second), thirdToken = auth.createSessionToken(third);
  transport.cookie = token;
  expect(await requireSession()).toMatchObject({ userId });
  expect((await requireBackupAdminReadOnly()).ok).toBe(true);
  const out = () => POST(new Request("https://clinic.example/api/auth/logout",{ method:"POST",headers:{ Cookie:`aqlan_flow_session=${token}` } }));
  expect((await out()).status).toBe(200);
  expect((await out()).status).toBe(200);
  expect(await requireSession()).toBeNull();
  expect((await requireBackupAdminReadOnly()).ok).toBe(false);
  transport.headers = new Headers({Authorization:`Bearer ${token}`});
  transport.cookie = secondToken;
  expect(await requireSession()).toBeNull();
  expect((await requireBackupAdminReadOnly()).ok).toBe(false);
  const client=await db.getPool().connect();
  try {
    await client.query("BEGIN");
    expect(await revalidateSessionInTransaction(base,client)).toBeNull();
    expect(await revalidateSessionInTransaction(second,client)).toMatchObject({ userId });
    await client.query("ROLLBACK");
  } finally { client.release(); }
  transport.headers = new Headers();
  expect(await requireSession()).toMatchObject({userId});
  expect((await requireBackupAdminReadOnly()).ok).toBe(true);
  expect((await POST(new Request("https://clinic.example/api/auth/logout",{method:"POST",headers:{Authorization:`Bearer ${secondToken}`, Cookie:`aqlan_flow_session=${thirdToken}`}}))).status).toBe(200);
  expect(await requireSession()).toBeNull();
  transport.cookie=thirdToken;
  expect(await requireSession()).toMatchObject({userId});
  const {rows}=await db.getPool().query("SELECT session_key FROM staff_session_logout_revocations ORDER BY session_key");
  expect(rows.map(r=>r.session_key)).toEqual([auth.sessionRevocationKey(base),auth.sessionRevocationKey(second)].sort());
});
