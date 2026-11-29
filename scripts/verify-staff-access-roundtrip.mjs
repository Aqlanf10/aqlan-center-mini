/** Run from the candidate checkout with Node 22 and its installed dependencies.
* TEST_DATABASE_URL must designate the repository's local PostgreSQL 18 test target.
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
const owned = await openBackupTimestampFixture(process.env);
const directory = await mkdtemp(join(tmpdir(), "staff-access-roundtrip-"));
const source = owned.source;
const sourceUrl = source.options.connectionString;
const sharedSecret = randomBytes(36).toString("base64url");
const password = randomBytes(20).toString("base64url");
let child, gateway, held = false, forwarded = 0;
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
function initializeSchema(cwd, url) {
  const code = "import {ensureSchema,resetPoolForTesting} from './lib/db.ts'; await ensureSchema(); await resetPoolForTesting()";
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
    cwd, env: { ...process.env, DATABASE_URL: url, USE_LOCAL_DB: "false", NODE_ENV: "test", SKIP_SEED: "true" },
  });
}
async function start(binary, url, origin, binding = {}) {
  await stop();
  const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: new URL(origin).port,
    DATABASE_URL: url, TEST_DATABASE_URL: url, CI: "false", APP_ORIGIN: origin, USE_LOCAL_DB: "false",
    SESSION_SECRET: sharedSecret, SKIP_SEED: "true", DURABLE_STORAGE_ROOT: directory, DOCUMENTS_DIR: join(directory, "documents") };
  delete env.STAFF_VERIFIED_OWNER_USER_ID;
  delete env.STAFF_VERIFIED_OWNER_ACCOUNT_KEY;
  child = spawn(process.execPath, [join(binary, "server.js")], { cwd: binary, env: { ...env, ...binding }, stdio: "ignore" });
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
function api(origin, path, cookie = "", method = "GET", body) {
  return fetch(origin + path, { method, redirect: "manual", headers: { Cookie: cookie, Origin: origin,
      "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function login(origin, username) {
  const reply = await api(origin, "/api/auth/login", "", "POST", { username, password });
  assert.equal(reply.status, 200, `Login failed for synthetic ${username}`);
  const cookie = reply.headers.getSetCookie().map(header => header.split(";")[0]).find(pair => pair.startsWith("aqlan_flow_session="));
  assert.ok(cookie);
  return cookie;
}
async function authorityRows(pool, employeeId, ownerId) {
  const { rows: [{ policy }] } = await pool.query("SELECT staff_access AS policy FROM users WHERE id=$1", [employeeId]);
  const { rows: audit } = await pool.query("SELECT action,entity,entity_id,actor,details FROM audit_log WHERE action='staff.access.update' AND entity_id=$1 ORDER BY id", [String(employeeId)]);
  return { policy, audit, fingerprint: await accountKey(pool, ownerId) };
}
async function accountKey(pool, id) {
  const { rows: [{ key }] } = await pool.query(`SELECT encode(sha256(convert_to(id::text||':'||username||':'||
  (extract(epoch FROM created_at)*1000000)::bigint::text,'UTF8')),'hex') AS key FROM users WHERE id=$1`, [id]);
  return key;
}
try {
  initializeSchema(oldSource, sourceUrl);
  const { rows: [{ exists }] } = await source.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='staff_access')");
  assert.equal(exists, false, "Previous schema already contains the new profile");
  const encoded = await hashPassword(password);
  const add = async (role, tag) => {
    const username = `roundtrip-${tag}`;
    const { rows: [{ id }] } = await source.query("INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$1,$2,$3) RETURNING id", [username, role, encoded]);
    return { id, username };
  };
  const owner = await add("admin", "owner"), desk = await add("reception", "managed"), ordinaryAdmin = await add("admin", "ordinary");
  const peer = await add("reception", "legacy");
  const patient = (await source.query("INSERT INTO patients(patient_number,full_name) VALUES('ROUNDTRIP','مريض تجربة العودة') RETURNING id")).rows[0].id;
  const service = (await source.query("INSERT INTO services(name,price_minor,is_active,price_configured) VALUES('خدمة تجريبية',20000,true,true) RETURNING id")).rows[0].id;
  const binding = { STAFF_VERIFIED_OWNER_USER_ID: String(owner.id), STAFF_VERIFIED_OWNER_ACCOUNT_KEY: await accountKey(source, owner.id) };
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
    const endpoints = [`/api/patients/${patient}?projection=reception-money`, `/api/patients/${patient}/documents`, "/api/reports?report=daily", "/api/export?table=invoices"];
    const reads = await Promise.all(endpoints.map(async (path) => (await api(privateOrigin, path, cookie)).status));
    return { id, username, role, doctorPartyId, permissions, reads };
  };
  await start(oldBinary, sourceUrl, privateOrigin);
  const ownerCookie = await login(privateOrigin, owner.username), deskCookie = await login(privateOrigin, desk.username);
  const peerCookie = await login(privateOrigin, peer.username), adminCookie = await login(publicOrigin, ordinaryAdmin.username);
  const before = await probe(peerCookie);
  assert.deepEqual(before.reads, [200, 403, 403, 403]);
  const issued = await issue(deskCookie);
  assert.equal(issued.status, 201);
  const invoiceId = (await issued.json()).id;
  result("previous", { buildId: oldBuild, legacyInvoice: 201, peerReads: before.reads });
  await stop();
  initializeSchema(process.cwd(), sourceUrl);
  await start(candidate, sourceUrl, privateOrigin, binding);
  assert.deepEqual(await probe(peerCookie), before);
  const path = `/api/staff-access/${desk.id}`;
  const current = await api(privateOrigin, path, ownerCookie);
  assert.equal(current.status, 200);
  const edit = await api(privateOrigin, path, ownerCookie, "PATCH", { expectedRevision: (await current.json()).revision, grants: { "finance.invoices.create": false } });
  assert.equal(edit.status, 200);
  assert.equal((await issue(deskCookie)).status, 403);
  const saved = await authorityRows(source, desk.id, owner.id);
  assert.equal(saved.audit.length, 1);
  result("upgrade", { buildId: newBuild, openSessionInvoice: 403, audits: saved.audit.length });
  held = true;
  const watermark = forwarded;
  await stop();
  await source.query("UPDATE users SET is_active=false WHERE id=$1", [desk.id]);
  await start(oldBinary, sourceUrl, privateOrigin);
  const cancel = { status: "cancelled", confirmed: true, reason: "فاتورة اختبار أثناء الرجوع" };
  assert.equal((await api(publicOrigin, `/api/invoices/${invoiceId}`, adminCookie, "PATCH", cancel)).status, 503);
  assert.equal((await api(publicOrigin, "/api/auth/me", peerCookie)).status, 503);
  assert.equal(forwarded, watermark);
  assert.equal((await issue(deskCookie)).status, 401);
  assert.deepEqual(await probe(peerCookie), before);
  assert.deepEqual(await authorityRows(source, desk.id, owner.id), saved);
  assert.equal((await source.query("SELECT status FROM invoices WHERE id=$1", [invoiceId])).rows[0].status, "open");
  result("previous-behind-hold", { buildId: oldBuild, ordinaryAdminCancellation: 503, peerIngress: 503, forwarded: 0, privateManagedInvoice: 401, invoiceStatus: "open" });
  await stop();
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
  initializeSchema(process.cwd(), sqlUrl);
  execFileSync(process.execPath, ["scripts/restore.mjs", sqlFile], { env: { ...process.env, DATABASE_URL: sqlUrl, SKIP_SEED: "true" } });
  assert.deepEqual(await authorityRows(owned.sqlTarget, desk.id, owner.id), saved);
  const restoredUrl = owned.archiveTarget.options.connectionString;
  const full = await stagedRestore({ archivePath: archiveFile, targetUrl: restoredUrl, stagingDir: join(directory, "restored-documents") });
  assert.ok(full.ok, JSON.stringify(full.errors));
  assert.ok(full.verification.criticalProbeOk);
  assert.deepEqual(await authorityRows(owned.archiveTarget, desk.id, owner.id), saved);
  result("backup-restore", { applicationSql: true, fullArchive: true, ownerBinding: true, savedPolicy: true, auditRows: saved.audit.length });
  await start(candidate, restoredUrl, privateOrigin, binding);
  assert.equal((await api(publicOrigin, "/api/auth/me", adminCookie)).status, 503);
  await owned.archiveTarget.query("UPDATE users SET is_active=true WHERE id=$1", [desk.id]);
  held = false;
  assert.equal((await api(publicOrigin, "/api/auth/me", adminCookie)).status, 200);
  assert.equal((await api(publicOrigin, `/api/invoices/${invoiceId}`, adminCookie, "PATCH", cancel)).status, 403);
  assert.equal((await issue(await login(privateOrigin, desk.username))).status, 403);
  assert.deepEqual(await probe(peerCookie), before);
  const count = await owned.archiveTarget.query("SELECT count(*)::int AS n FROM invoices WHERE patient_id=$1", [patient]);
  assert.equal(count.rows[0].n, 1);
  result("restored-candidate", { buildId: newBuild, ordinaryAdminIdentity: 200, ordinaryAdminCancellation: 403, managedInvoice: 403, legacyPeerMatches: true, invoices: 1 });
}
finally {
  try {
    await stop();
    if (gateway)
      await new Promise(done => gateway.close(done));
  } finally {
    try {
      await owned.close();
    }
    finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
