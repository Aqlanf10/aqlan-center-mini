/** Run from the candidate checkout with Node 22 and its installed dependencies.
* TEST_DATABASE_URL and STAFF_ROUNDTRIP_PROOF_TEST_DATABASE_URL must designate two
* separate disposable local PostgreSQL 18 test instances. The latter holds only the
* synthetic external owner proof. Both require the standard test target name.
* node --import tsx scripts/verify-staff-access-roundtrip.mjs OLD_SOURCE OLD_STANDALONE CANDIDATE_STANDALONE
* Supply prepared standalone directories containing server.js and .next/BUILD_ID.
*/
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as forward } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { openBackupTimestampFixture } from "../__tests__/postgres/_backup-timestamp-fixture.ts";
import { hashPassword } from "../lib/auth.ts";
import { backupSqlLines } from "../lib/db.ts";
import { fullBackupBlocks } from "../lib/fullBackup.ts";
import { stagedRestore } from "../lib/restore/staging.ts";
const args = process.argv.slice(2);
if (args.length !== 3)
  throw new Error("Expected OLD_SOURCE OLD_STANDALONE CANDIDATE_STANDALONE directories.");
const [oldSource, oldBinary, candidate] = args.map(arg => resolve(arg));
const adminTarget = new URL(process.env.TEST_DATABASE_URL || "");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(adminTarget.hostname), "Requires a loopback test database");
const buildId = async (binary) => (await readFile(join(binary, ".next/BUILD_ID"), "utf8")).trim();
const oldBuild = await buildId(oldBinary), newBuild = await buildId(candidate);
assert.notEqual(oldBuild, newBuild);
const proofTarget = new URL(process.env.STAFF_ROUNDTRIP_PROOF_TEST_DATABASE_URL);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(proofTarget.hostname), "Requires a loopback proof test database");
assert.notEqual(proofTarget.port || "5432", adminTarget.port || "5432", "The proof fixture requires a separate local instance");
const owned = await openBackupTimestampFixture(process.env);
const directory = await mkdtemp(join(tmpdir(), "staff-access-roundtrip-"));
const source = owned.source;
const sourceUrl = source.options.connectionString;
const sharedSecret = randomBytes(36).toString("base64url");
const password = randomBytes(20).toString("base64url");
let child, gateway, proofFixture, proofRoles, held = false, forwarded = 0;
const result = (phase, facts) => console.log(JSON.stringify({ phase, ...facts }));
async function listen(server) {
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  return `http://127.0.0.1:${server.address().port}`;
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null)
    return;
  const ended = once(child, "exit");
  child.kill("SIGTERM");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    await ended;
  } finally {
    clearTimeout(deadline);
  }
}
function binaryEnv(url, binding) {
  // Spawn with only the isolated app and restricted proof connections.
  return { PATH:process.env.PATH, TZ:"UTC", CLINIC_TIME_ZONE:"Asia/Aden",
    DATABASE_URL:url, TEST_DATABASE_URL:url, USE_LOCAL_DB:"false", SKIP_SEED:"true", SESSION_SECRET:sharedSecret,
    DURABLE_STORAGE_ROOT:directory, DOCUMENTS_DIR:join(directory,"documents"), ...binding };
}
function initializeSchema(cwd, url, binding) {
  const code = "import {ensureSchema,resetPoolForTesting} from './lib/db.ts'; import {resetOwnerProofPoolForTesting} from './lib/owner-proof-runtime.ts'; await ensureSchema(); await resetPoolForTesting(); await resetOwnerProofPoolForTesting()";
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
    cwd, env: { ...binaryEnv(url,binding), NODE_ENV:"test" },
  });
}
async function start(binary, url, origin, binding) {
  await stop();
  const env = { ...binaryEnv(url,binding), NODE_ENV:"production", HOSTNAME:"127.0.0.1", PORT:new URL(origin).port,
    CI:"false", APP_ORIGIN:origin };
  child = spawn(process.execPath, [join(binary, "server.js")], { cwd: binary, env, stdio: "ignore" });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("Isolated standalone exited before readiness.");
    if ((await fetch(origin + "/api/ping", { signal: AbortSignal.timeout(1200) }).catch(() => null))?.ok)
      return;
    await delay(200);
  }
  throw new Error("Isolated standalone readiness timed out.");
}
function api(origin, path, cookie = "", method = "GET", body, extraHeaders = {}) {
  return fetch(origin + path, { method, redirect: "manual", headers: { Cookie: cookie, Origin: origin,
      "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", ...extraHeaders }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function login(origin, username) {
  const reply = await api(origin, "/api/auth/login", "", "POST", { username, password });
  assert.equal(reply.status, 200, `Login failed for synthetic ${username}`);
  const cookie = reply.headers.getSetCookie().map(header => header.split(";")[0]).find(pair => pair.startsWith("aqlan_flow_session="));
  assert.ok(cookie);
  return cookie;
}
async function authorityRows(pool) {
  // Keep full JSON rows so an omitted audit field or lost timestamp digit is observable.
  const policy = await pool.query("SELECT id,role,party_id,permissions,staff_access FROM users ORDER BY id");
  const history = await pool.query(`SELECT to_jsonb(a) AS row FROM audit_log a
    WHERE action IN ('staff.access.update','user.finance-permissions.update','doctor.permissions.update','invoice.cancel')
    ORDER BY id`);
  return { policy: policy.rows, history: history.rows };
}
try {
  proofFixture = await openBackupTimestampFixture({ ...process.env, TEST_DATABASE_URL: proofTarget.href, DATABASE_URL: proofTarget.href });
  proofRoles = JSON.parse(execFileSync(process.execPath, [
    "scripts/owner-proof-authority.mjs", "provision-local", "--json",
  ], { env: { PATH: process.env.PATH, OWNER_PROOF_BOOTSTRAP_URL: proofFixture.source.options.connectionString }, encoding: "utf8" }));
  const binding = {
    OWNER_PROOF_REDEEMER_URL: proofRoles.redeemerUrl,
    OWNER_PROOF_CLINIC: "staff-roundtrip-" + randomBytes(5).toString("hex"),
    OWNER_PROOF_ENVIRONMENT: "synthetic",
  };
  initializeSchema(oldSource, sourceUrl, binding);
  const { rows: [{ exists }] } = await source.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='staff_access')");
  assert.equal(exists, false, "Previous schema already contains the new profile");
  const encoded = await hashPassword(password);
  const add = async (role, tag, permissions = null) => {
    const username = `roundtrip-${tag}`;
    const { rows: [{ id }] } = await source.query("INSERT INTO users(username,display_name,role,password_hash,permissions) VALUES($1,$1,$2,$3,$4) RETURNING id", [username, role, encoded, permissions && JSON.stringify(permissions)]);
    return { id, username, role };
  };
  const owner = await add("admin", "owner"), desk = await add("reception", "managed"), ordinaryAdmin = await add("admin", "ordinary");
  const peer = await add("reception", "legacy");
  const special = await add("reception", "legacy-collector", {canCollectPayments:true, canPrintOwnReceipts:true});
  const unchanged = [ordinaryAdmin, peer, special];
  for (const role of ["doctor", "assistant", "cashier", "accountant"]) unchanged.push(await add(role, role));
  const patient = (await source.query("INSERT INTO patients(patient_number,full_name) VALUES('ROUNDTRIP','مريض تجربة العودة') RETURNING id")).rows[0].id;
  const service = (await source.query("INSERT INTO services(name,price_minor,is_active,price_configured) VALUES('خدمة تجريبية',20000,true,true) RETURNING id")).rows[0].id;
  const holder = await add("reception", "cancellation-holder");
  const reservation = createServer();
  const privateOrigin = await listen(reservation);
  await new Promise(done => reservation.close(done));
  let publicOrigin;
  gateway = createServer((req, res) => {
    if (held) {
      res.writeHead(503, { "Retry-After": "60" });
      res.end("Maintenance");
      return;
    }
    forwarded++;
    const endpoint = new URL(privateOrigin);
    const headers = { ...req.headers, host: endpoint.host };
    if (headers.origin === publicOrigin)
      headers.origin = privateOrigin;
    const upstream = forward({ hostname: endpoint.hostname, port: endpoint.port, path: req.url, method: req.method, headers }, out => {
      res.writeHead(out.statusCode, out.headers);
      out.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  publicOrigin = await listen(gateway);
  const issue = cookie => api(privateOrigin, "/api/invoices", cookie, "POST", { patientId: patient, currency: "YER", items: [{ serviceId: service }], idempotencyKey: randomUUID() });
  const probe = async (cookie) => {
    const me = await api(privateOrigin, "/api/auth/me", cookie);
    assert.equal(me.status, 200);
    const { id, username, role, doctorPartyId, permissions } = await me.json();
    const endpoints = [`/api/patients/${patient}?projection=reception-money`, `/api/patients/${patient}/documents`,
      "/api/reports?report=daily", "/api/export?table=invoices", "/api/appointments?date=2026-01-15", "/api/visits", `/api/invoices?patientId=${patient}`];
    const reads = await Promise.all(endpoints.map(async (path) => (await api(privateOrigin, path, cookie)).status));
    return { id, username, role, doctorPartyId, permissions, reads };
  };
  const snapshots = new Map();
  // Compare real login, identity, parsed legacy permissions and published read admission.
  // Clinical content projection is covered by the separate privacy/orthodontic record journeys.
  async function compareAccounts(phase, database) {
    const statuses = {};
    for (const account of unchanged) {
      const freshCookie = await login(privateOrigin, account.username);
      const current = await probe(freshCookie);
      assert.equal(current.role, account.role);
      assert.equal(current.id, account.id);
      assert.ok(current.reads.every(status => [200,403].includes(status)), `${account.role} read did not yield an authorization decision: ${current.reads}`);
      if (phase === "previous") snapshots.set(account.username,{current, cookie:freshCookie});
      else {
        const initial = snapshots.get(account.username);
        assert.deepEqual(current, initial.current, `${phase} new login for ${account.role}`);
        assert.deepEqual(await probe(initial.cookie), initial.current, `${phase} existing cookie for ${account.role}`);
      }
      statuses[account.username.replace("roundtrip-", "")] = current.reads;
    }
    if (database) {
      const edited = await database.query("SELECT id FROM users WHERE id=ANY($1::int[]) AND staff_access IS NOT NULL",[unchanged.map(account=>account.id)]);
      assert.equal(edited.rowCount,0);
    }
    result("unchanged-accounts",{binaryPhase:phase, roles:6, legacyCollectors:1,
      endpointOrder:["patient account", "documents", "daily report", "invoice export", "appointments", "visits", "patient invoices"], admission:statuses});
  }
  let receiptId;
  async function receiptAccess() {
    const account = await api(privateOrigin,`/api/patients/${patient}?projection=reception-money`,snapshots.get(special.username).cookie);
    assert.equal(account.status,200);
    assert.equal((await account.json()).canCollect,true);
    const defaultAccount = await api(privateOrigin,`/api/patients/${patient}?projection=reception-money`,snapshots.get(peer.username).cookie);
    assert.equal((await defaultAccount.json()).canCollect,false);
    const own = await api(privateOrigin,`/print/receipt/${receiptId}`,snapshots.get(special.username).cookie);
    assert.equal(own.status,200);
    assert.equal((await api(privateOrigin,`/print/receipt/${receiptId}`,snapshots.get(peer.username).cookie)).status,404);
  }
  await start(oldBinary, sourceUrl, privateOrigin, binding);
  const ownerCookie = await login(privateOrigin, owner.username), deskCookie = await login(privateOrigin, desk.username);
  const peerCookie = await login(privateOrigin, peer.username), adminCookie = await login(publicOrigin, ordinaryAdmin.username);
  const ownerIdentity = async () => {
    const response = await api(privateOrigin, "/api/settings/owner-identity", ownerCookie);
    assert.equal(response.status, 200);
    return response.json();
  };
  const target = (await ownerIdentity()).enrollmentTarget.descriptor;
  const code = execFileSync(process.execPath, ["scripts/owner-proof-authority.mjs", "issue", "--target", target, "--code-only"], {
    env: { PATH: process.env.PATH, OWNER_PROOF_ISSUER_URL: proofRoles.issuerUrl }, encoding: "utf8",
  }).trim();
  const enrollment = await api(privateOrigin, "/api/settings/owner-identity", ownerCookie, "POST", { code });
  assert.equal(enrollment.status, 200);
  const ownerState = await ownerIdentity();
  assert.equal(ownerState.isOwner, true);
  const holderCookie = await login(privateOrigin, holder.username);
  const before = await probe(peerCookie);
  assert.deepEqual(before.reads.slice(0,4), [200, 403, 403, 403]);
  const issued = await issue(deskCookie);
  assert.equal(issued.status, 201);
  const invoiceId = (await issued.json()).id;
  await compareAccounts("previous");
  const cashPatient = (await source.query("INSERT INTO patients(patient_number,full_name) VALUES('ROUNDTRIP-CASH','مريض سند تجريبي') RETURNING id")).rows[0].id;
  await source.query("INSERT INTO cashier_shifts(opened_by) VALUES($1)",[special.username]);
  const collected = await api(privateOrigin,"/api/payments",snapshots.get(special.username).cookie,"POST",{
    patientId:cashPatient, currency:"YER", kind:"payment", method:"cash", amount:"7",
  },{"Idempotency-Key":randomUUID()});
  assert.equal(collected.status,201);
  receiptId=(await collected.json()).id;
  await receiptAccess();
  const cancel = {status:"cancelled",confirmed:true,reason:"اختبار منع إلغاء فاتورة دون تفويض"};
  const previousExample = await issue(deskCookie);
  assert.equal(previousExample.status,201);
  const historicalId = (await previousExample.json()).id;
  const registrationKey = randomUUID();
  const registrationBody = {fullName:"Synthetic Prior Registration", phone:"771543210", confirmDuplicate:true, openingBalance:{amount:"42",currency:"YER"}};
  const register = () => api(privateOrigin, "/api/patients", peerCookie, "POST", registrationBody, {"Idempotency-Key":registrationKey});
  // The published binary kept the patient and saved an acknowledgment when its opening balance failed.
  await source.query(`CREATE FUNCTION roundtrip_opening_failure() RETURNS trigger LANGUAGE plpgsql AS
    $$BEGIN RAISE EXCEPTION 'synthetic opening failure'; END$$;
    CREATE TRIGGER roundtrip_opening_failure BEFORE INSERT ON patient_opening_balances
    FOR EACH ROW EXECUTE FUNCTION roundtrip_opening_failure()`);
  let originalRegistration;
  try {
    const response = await register();
    assert.equal(response.status,201);
    originalRegistration = await response.json();
    assert.equal(typeof originalRegistration.warning, "string");
  } finally {
    await source.query("DROP TRIGGER roundtrip_opening_failure ON patient_opening_balances; DROP FUNCTION roundtrip_opening_failure()");
  }
  async function verifyPublishedRegistration(pool) {
    const before = await pool.query("SELECT last_value::text,is_called FROM public.patient_number_seq");
    const retry = await register();
    assert.equal(retry.status,201);
    assert.deepEqual(await retry.json(),originalRegistration);
    assert.deepEqual((await pool.query("SELECT last_value::text,is_called FROM public.patient_number_seq")).rows,before.rows);
    assert.equal((await pool.query("SELECT id FROM patient_opening_balance_history WHERE patient_id=$1",[originalRegistration.id])).rowCount,0);
    assert.equal((await pool.query("SELECT id FROM audit_log WHERE entity='patient' AND action='patient.create' AND entity_id=$1",[String(originalRegistration.id)])).rowCount,1);
  }
  assert.equal((await api(publicOrigin,`/api/invoices/${historicalId}`,adminCookie,"PATCH",cancel)).status,403);
  const grant = await api(privateOrigin, `/api/users/${holder.id}`, ownerCookie, "PATCH", { permissions: { canCancelMistakenInvoices: true } });
  assert.equal(grant.status,200);
  assert.equal((await api(publicOrigin,`/api/invoices/${historicalId}`,holderCookie,"PATCH",cancel)).status,200);
  result("previous", { buildId: oldBuild, legacyInvoice: 201, peerReads: before.reads });
  await stop();
  initializeSchema(process.cwd(), sourceUrl, binding);
  await start(candidate, sourceUrl, privateOrigin, binding);
  assert.deepEqual(await probe(peerCookie), before);
  await compareAccounts("upgrade",source);
  await verifyPublishedRegistration(source);
  await receiptAccess();
  assert.equal((await api(publicOrigin,`/api/invoices/${invoiceId}`,adminCookie,"PATCH",cancel)).status,403);
  assert.equal((await api(publicOrigin, `/api/invoices/${invoiceId}?view=cancellation`, holderCookie)).status,200);
  result("ordinary-admin-cancellation-policy",{previous:403, candidate:403, namedHolder:200});
  const path = `/api/staff-access/${desk.id}`;
  const current = await api(privateOrigin, path, ownerCookie);
  assert.equal(current.status, 200);
  const edit = await api(privateOrigin, path, ownerCookie, "PATCH", { expectedRevision: (await current.json()).revision, reason: "Synthetic rollback witness", grants: { "finance.invoices.create": false } });
  assert.equal(edit.status, 200);
  assert.equal((await issue(deskCookie)).status, 403);
  const saved = await authorityRows(source);
  assert.equal(saved.history.filter(({row}) => row.action === "staff.access.update").length, 1);
  assert.equal(saved.history.filter(({row}) => row.action === "invoice.cancel").length, 1);
  assert.ok(saved.history.some(({row}) => row.entity_id === String(holder.id) && row.actor === owner.username));
  result("upgrade", { buildId: newBuild, openSessionInvoice: 403, audits: saved.history.length });
  held = true;
  const watermark = forwarded;
  await stop();
  await source.query("UPDATE users SET is_active=false WHERE id=$1", [desk.id]);
  await start(oldBinary, sourceUrl, privateOrigin, binding);
  assert.equal((await api(publicOrigin, `/api/invoices/${invoiceId}`, adminCookie, "PATCH", cancel)).status, 503);
  assert.equal((await api(publicOrigin, "/api/auth/me", peerCookie)).status, 503);
  assert.equal(forwarded, watermark);
  assert.equal((await issue(deskCookie)).status, 401);
  await compareAccounts("private-previous-behind-hold",source);
  await receiptAccess();
  assert.deepEqual(await probe(peerCookie), before);
  assert.deepEqual(await authorityRows(source), saved);
  assert.equal((await ownerIdentity()).binding.bindingGeneration, ownerState.binding.bindingGeneration);
  assert.equal((await source.query("SELECT status FROM invoices WHERE id=$1", [invoiceId])).rows[0].status, "open");
  result("previous-behind-hold", { buildId: oldBuild, ordinaryAdminCancellation: 503, peerIngress: 503, forwarded: 0, privateManagedInvoice: 401, invoiceStatus: "open" });
  await stop();
  const archiveState = async pool => {
    const accounts = await pool.query("SELECT to_jsonb(u) AS row FROM users u ORDER BY id");
    const audits = await pool.query("SELECT to_jsonb(a) AS row FROM audit_log a ORDER BY id");
    const cursor = await pool.query("SELECT last_value::text, is_called FROM public.patient_number_seq");
    return { accounts: accounts.rows, audits: audits.rows, cursor: cursor.rows };
  };
  // Request traffic has stopped. Compare all stored account and audit columns at this instant.
  const archived = await archiveState(source);
  const client = await source.connect();
  const sqlFile = join(directory, "synthetic.sql"), archiveFile = join(directory, "synthetic.tar.gz");
  try {
    let sql = "";
    for await (const line of backupSqlLines(client))
      sql += line;
    await writeFile(sqlFile, sql, { mode: 0o600 });
    const blocks = [];
    for await (const block of fullBackupBlocks({ source: client, readDocument: async () => { throw new Error("Unexpected uploaded document in this fixture"); } }))
      blocks.push(block);
    await writeFile(archiveFile, gzipSync(Buffer.concat(blocks)), { mode: 0o600 });
  } finally {
    client.release();
  }
  const sqlUrl = owned.sqlTarget.options.connectionString;
  initializeSchema(process.cwd(), sqlUrl, binding);
  execFileSync(process.execPath, ["scripts/restore.mjs", sqlFile], { env: { ...binaryEnv(sqlUrl,binding), NODE_ENV:"test" } });
  assert.deepEqual(await authorityRows(owned.sqlTarget), saved);
  assert.deepEqual(await archiveState(owned.sqlTarget), archived);
  const restoredUrl = owned.archiveTarget.options.connectionString;
  const full = await stagedRestore({ archivePath: archiveFile, targetUrl: restoredUrl, stagingDir: join(directory, "restored-documents") });
  assert.ok(full.ok, JSON.stringify(full.errors));
  assert.ok(full.verification.criticalProbeOk);
  assert.deepEqual(await authorityRows(owned.archiveTarget), saved);
  assert.deepEqual(await archiveState(owned.archiveTarget), archived);
  assert.equal(full.readyForCutover, false);
  assert.equal(full.cutoverBlocker, "numbering-freshness-unverified");
  result("backup-restore", { applicationSql: true, fullArchive: true, savedPolicy: true, auditRows: archived.audits.length, accounts: archived.accounts.length, sameCursor: true, readyForCutover: full.readyForCutover });
  await start(candidate, restoredUrl, privateOrigin, binding);
  assert.equal((await api(publicOrigin, "/api/auth/me", adminCookie)).status, 503);
  await owned.archiveTarget.query("UPDATE users SET is_active=true WHERE id=$1", [desk.id]);
  assert.equal((await ownerIdentity()).binding.bindingGeneration, ownerState.binding.bindingGeneration);
  await verifyPublishedRegistration(owned.archiveTarget);
  assert.equal((await api(privateOrigin, `/api/invoices/${invoiceId}?view=cancellation`, holderCookie)).status,200);
  assert.equal((await issue(deskCookie)).status,403);
  assert.equal((await api(privateOrigin, `/api/invoices/${invoiceId}`, adminCookie, "PATCH", cancel)).status,403);
  held = false;
  assert.equal((await api(publicOrigin, "/api/auth/me", adminCookie)).status, 200);
  assert.equal((await api(publicOrigin, `/api/invoices/${invoiceId}`, adminCookie, "PATCH", cancel)).status, 403);
  assert.equal((await issue(await login(privateOrigin, desk.username))).status, 403);
  assert.deepEqual(await probe(peerCookie), before);
  await compareAccounts("restored-candidate",owned.archiveTarget);
  await receiptAccess();
  const invoices = await owned.archiveTarget.query("SELECT id,status FROM invoices WHERE patient_id=$1 ORDER BY id",[patient]);
  assert.deepEqual(invoices.rows,[{id:invoiceId,status:"open"},{id:historicalId,status:"cancelled"}]);
  result("restored-candidate", { buildId: newBuild, ordinaryAdminIdentity: 200, ordinaryAdminCancellation: 403, managedInvoice: 403, namedHolder: 200, externalOwnerBinding: true, publishedRegistrationReceipt: true, legacyPeerMatches: true, invoices: 2, legacyOwnReceipt: 200, otherReceipt: 404 });
}
finally {
  try {
    await stop();
    if (gateway)
      await new Promise(done => gateway.close(done));
  } finally {
    try {
      try {
        if (proofFixture && proofRoles) {
          for (const role of [proofRoles.issuerRole, proofRoles.redeemerRole]) {
            assert.match(role, /^owner_(issuer|redeemer)_[a-f0-9]{12}$/);
            await proofFixture.source.query(`DROP ROLE "${role}"`);
          }
        }
      } finally {
        try { await proofFixture?.close(); } finally { await owned.close(); }
      }
    }
    finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
