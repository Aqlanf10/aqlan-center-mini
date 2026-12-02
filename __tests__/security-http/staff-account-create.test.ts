import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { staffAccessFixture } from "./_staff-access-server";

let fixture: Awaited<ReturnType<typeof staffAccessFixture>>;
let browser: Browser;
let owner: BrowserContext;

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
});
beforeEach(async () => {
  fixture = await staffAccessFixture();
  owner = await fixture.signIn(browser, fixture.owner.username);
});
afterEach(async () => {
  try { await Promise.all(browser.contexts().map(context => context.close())); } finally { await fixture?.close(); }
});
afterAll(async () => { await browser?.close(); });

const submit = (actor: BrowserContext, username: string) => actor.request.post("/api/users", {
  headers: { Origin: fixture.origin },
  data: { username, displayName: username, password: "synthetic-password", role: "doctor",
    permissions: { canCancelMistakenInvoices: true } },
});

it("requires the verified owner to create a doctor with a cancellation grant and commits an attributable audit", async () => {
  const username = "http-created-doctor";
  const adminRow = await fixture.addStaff("admin", "create-admin", "مدير تجريبي");
  const admin = await fixture.signIn(browser, adminRow.username);
  expect((await submit(admin, username)).status()).toBe(403);
  const result = await submit(owner, username);
  expect(result.status(), await result.text()).toBe(201);
  const { id } = await result.json();
  const rows = await fixture.db.query(`SELECT u.permissions::jsonb AS grants, p.name, a.actor, a.details
    FROM users u JOIN parties p ON p.id=u.party_id JOIN audit_log a ON a.entity_id=u.id::text
    WHERE u.id=$1 AND a.action='user.create'`, [id]);
  expect(rows.rows).toMatchObject([{ grants: { canCancelMistakenInvoices: true }, name: username,
    actor: fixture.owner.username, details: { إلغاء_فاتورة_بالخطأ: true } }]);
});

it("returns an error and leaves no clinician, account or audit if the database refuses the audit write", async () => {
  const username = "http-failed-doctor";
  await fixture.db.query("ALTER TABLE audit_log ADD CONSTRAINT deny_user_create CHECK(action <> 'user.create') NOT VALID");
  try {
    expect((await submit(owner, username)).status()).toBe(500);
  } finally {
    await fixture.db.query("ALTER TABLE audit_log DROP CONSTRAINT deny_user_create");
  }
  await expectNoCreation(username);
});

async function expectNoCreation(username: string) {
  const { rows } = await fixture.db.query(`SELECT
    (SELECT count(*)::int FROM users WHERE username=$1) AS accounts,
    (SELECT count(*)::int FROM parties WHERE name=$1) AS parties,
    (SELECT count(*)::int FROM audit_log WHERE action='user.create' AND details->>'الاسم'=$1) AS audits`, [username]);
  expect(rows).toEqual([{ accounts: 0, parties: 0, audits: 0 }]);
}

it("rechecks the external issuer's revocation while the creation audit waits on the application database", async () => {
  const username = "http-revoked-doctor";
  const lock = 861951;
  try {
    await fixture.db.query(`CREATE FUNCTION wait_http_create() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_advisory_xact_lock(${lock}); RETURN NEW; END $$;
      CREATE TRIGGER wait_http_create BEFORE INSERT ON audit_log FOR EACH ROW
      WHEN (NEW.action='user.create') EXECUTE FUNCTION wait_http_create()`);
    await fixture.db.query("SELECT pg_advisory_lock($1)", [lock]);
    const pending = submit(owner, username);
    await expect.poll(async () => (await fixture.db.query(`SELECT EXISTS(
      SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`)).rows[0].waiting, { timeout: 10000 }).toBe(true);
    await fixture.revokeOwner();
    await fixture.db.query("SELECT pg_advisory_unlock($1)", [lock]);
    const denied = await pending;
    expect(denied.status()).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "owner-unverified" });
  } finally {
    await fixture.db.query("SELECT pg_advisory_unlock_all()");
    await fixture.db.query("DROP TRIGGER IF EXISTS wait_http_create ON audit_log");
  }
  await expectNoCreation(username);
});
