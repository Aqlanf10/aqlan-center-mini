import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import * as db from "../../lib/db";
import { staffAccessTarget, updateStaffAccess } from "../../lib/staff-access-store";
import { commandStaffShiftClose, commandStaffShiftOpen, readStaffShifts } from "../../lib/staff-shifts";

vi.mock("server-only", () => ({}));
let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let owner: SessionPayload, actor: SessionPayload, coworker: SessionPayload;
async function change(grants: Record<string, boolean>) {
  const { revision } = await staffAccessTarget(owner, actor.userId);
  await updateStaffAccess(owner, actor.userId, { reason: "SYN scope review", expectedRevision: revision, grants });
}
beforeAll(async () => {
  fixture = await openBackupTimestampFixture(process.env);
  vi.stubEnv("DATABASE_URL", fixture.source.options.connectionString!);
  vi.stubEnv("SKIP_SEED","true");
  vi.stubEnv("SESSION_SECRET","SYN-shift-scope-owner-credential-version-secret");
  await db.ensureSchema();
  async function actorFor(username:string,role:string): Promise<SessionPayload> {
    const {rows:[row]} = await fixture.source.query("INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$1,'synthetic-disabled',$2) RETURNING id",[username,role]);
    return {username,role,userId:row.id,credentialVersion:sessionCredentialVersion("synthetic-disabled"),expiresAt:Date.now()+3600_000};
  }
  owner=await actorFor("SYN-shift-owner","admin");
  actor=await actorFor("SYN-shift-assistant","assistant");
  coworker=await actorFor("SYN-shift-coworker","assistant");
  bindTestStaffOwner(owner.userId, owner.credentialVersion!);
}, 120_000);
afterAll(async () => { try { await db.resetPoolForTesting(); } finally { vi.unstubAllEnvs(); await fixture?.close(); } });

it("separates totals, independent details, blind closing and same-session revocation", async () => {
  await change({"finance.shifts.operate":true});
  await expect(commandStaffShiftOpen(coworker, {opening:{YER:"50"}})).rejects.toMatchObject({status:403});
  const open=await commandStaffShiftOpen(actor, {opening:{YER:"50"}});
  const blind=await readStaffShifts(actor);
  expect(blind.open).toEqual({id:open.id});
  expect(blind.drawer).toBeNull();
  const mismatched=await commandStaffShiftClose(actor,{id:open.id,counted:{YER:"10"}}).catch(error=>error);
  expect(mismatched).toMatchObject({code:"difference_reason_required"});
  expect(mismatched.expected).toBeUndefined();
  expect(mismatched.difference).toBeUndefined();

  await fixture.source.query(`INSERT INTO expenses(voucher_number,shift_id,category,payee_text,currency,amount_minor,exchange_rate,base_amount_minor,base_currency,note)
      VALUES('SYN-shift-voucher',$1,'rent','SYN-private-payee','YER',10,1,10,'YER','SYN-private-note')`,[open.id]);
  await change({"finance.shifts.view":true});
  const totals=await readStaffShifts(actor);
  expect(totals.drawer?.expected.YER).toBe(40);
  expect(totals).not.toHaveProperty("expenses");
  expect(totals).not.toHaveProperty("payments");
  expect(JSON.stringify(totals)).not.toContain("SYN-private-");
  await change({"finance.expenses.view":true});
  expect((await readStaffShifts(actor)).expenses?.map(row=>row.payeeText)).toEqual(["SYN-private-payee"]);
  await change({"finance.shifts.operate":false,"finance.expenses.view":false});
  await expect(commandStaffShiftClose(actor,{id:open.id,counted:{YER:"40"}})).rejects.toMatchObject({status:403});
  expect((await readStaffShifts(actor)).expenses).toBeUndefined();
  expect((await db.getShift(open.id))?.status).toBe("open");
  await commandStaffShiftClose(owner,{id:open.id,counted:{YER:"40"}});
  const audit=await fixture.source.query("SELECT action,actor FROM audit_log WHERE entity='shift' AND entity_id=$1 ORDER BY id",[String(open.id)]);
  expect(audit.rows).toEqual([{action:"shift.open",actor:actor.username},{action:"shift.close",actor:owner.username}]);
}, 90_000);
