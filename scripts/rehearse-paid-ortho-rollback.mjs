// Run with Node 22, two worktrees with standalone builds and a disposable PostgreSQL 18 server.
// NODE_ENV=test DATABASE_ENVIRONMENT=test TEST_DATABASE_URL=postgresql://...@127.0.0.1:PORT/aqlan_rollback_test \
// node scripts/rehearse-paid-ortho-rollback.mjs /path/to/previous /path/to/candidate
// Add --stage-governance for published Stage (#660) and the additive 0146 candidate.
// Build each clean checkout with npm run build. For just the release routes used here:
// npx next build --experimental-build-mode compile --debug-build-paths 'app/api/services/*/route.ts,app/api/finance/commissions/route.ts,app/api/hr/payroll/runs/route.ts'
// The local test role needs CREATEDB. The runner creates and removes only uniquely named fixture databases.
// Each phase boots the selected checkout in a new Node process against the same database and document store.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { validateLocalVerificationTarget, validateOperationalVerificationEnvironment } from '../lib/verification-target-policy.mjs';

const script = fileURLToPath(import.meta.url);
const stageGovernance = process.argv.includes('--stage-governance');
const addedVersions = stageGovernance ? ['0146'] : ['0140', '0145'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const app = tree => createRequire(join(tree, 'package.json'));
const registryQuery = 'SELECT version,name,checksum,adopted FROM schema_migrations ORDER BY version';
function source(tree) {
  if (!stageGovernance) return execFileSync('git', ['rev-parse', 'HEAD'], {cwd:tree, encoding:'utf8'}).trim();
  const buildId = readFileSync(join(tree, '.next/BUILD_ID'), 'utf8').trim();
  const facts = { buildId, dbSourceSha256: hash(readFileSync(join(tree, 'lib/db.ts'))),
    lockfileSha256: hash(readFileSync(join(tree, 'package-lock.json'))) };
  if (existsSync(join(tree, '.git'))) facts.commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:tree, encoding:'utf8'}).trim();
  return facts;
}
const namedConstraint = e => e?.code === '23514' && e.constraint === 'invoiced_service_category_locked';
const newPatient = fullName => ({ fullName, gender: 'unknown', phone: null, altPhone: null, birthYear: null,
  birthDate: null, address: null, medicalAlert: null, note: null });

async function run(previous, candidate) {
  validateOperationalVerificationEnvironment(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATABASE_ENVIRONMENT, 'test');
  const target = validateLocalVerificationTarget(process.env.TEST_DATABASE_URL, process.env,
    { varName: 'TEST_DATABASE_URL', databaseName: 'aqlan_rollback_test' });
  const { Client } = app(previous)('pg');
  const admin = new Client({ connectionString: target.href });
  await admin.connect();
  const directory = await mkdtemp(join(tmpdir(), 'aqlan-ortho-rollback-'));
  const prefix = `ortho_rb_${randomBytes(6).toString('hex')}`;
  const owned = [];
  const reports = [];
  async function createDatabase(suffix) {
    const name = `${prefix}_${suffix}`;
    await admin.query(`CREATE DATABASE "${name}"`);
    owned.push(name);
    const connection = new URL(target);
    connection.pathname = name;
    return connection.href;
  }
  function phase(tree, action, connection, documents) {
    const loader = app(tree).resolve('tsx');
    execFileSync(process.execPath, ['--import', loader, script, '--worker', action, directory, ...(stageGovernance ? ['--stage-governance'] : [])], {
      cwd: tree, stdio: 'inherit', env: { PATH: process.env.PATH, HOME: tmpdir(), NODE_ENV: 'test',
        SESSION_SECRET: 'isolated-orthodontic-rollback-rehearsal-only', DATABASE_ENVIRONMENT: 'test',
        DATABASE_URL: connection, SKIP_SEED: 'true', DOCUMENTS_DIR: join(directory, documents), TZ: 'Asia/Aden',
        TSX_TSCONFIG_PATH: join(tree, 'tsconfig.json') },
    });
    reports.push({ phase: action, source: source(tree) });
  }
  try {
    const { rows: [pg] } = await admin.query('SELECT current_database() AS db, current_setting(\'server_version\') AS version');
    assert.equal(pg.db, 'aqlan_rollback_test');
    assert.match(pg.version, /^18\./);
    const live = await createDatabase('live');
    phase(previous, 'baseline', live, 'live-documents');
    phase(candidate, 'upgrade', live, 'live-documents');
    phase(candidate, 'restart', live, 'live-documents');
    phase(previous, 'rollback', live, 'live-documents');
    phase(candidate, 'roll-forward', live, 'live-documents');
    for (const archive of ['baseline', 'upgraded']) {
      const restored = await createDatabase(archive);
      phase(candidate, `restore-${archive}`, restored, `${archive}-documents`);
      phase(previous, `read-${archive}`, restored, `${archive}-documents`);
    }
    console.log(JSON.stringify({ postgres: pg.version, node: process.version, directory, reports }, null, 2));
  } finally {
    for (const name of owned.reverse()) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}

async function worker(action, directory) {
  const tree = process.cwd();
  const load = app(tree);
  const target = validateLocalVerificationTarget(process.env.DATABASE_URL, process.env, { varName: 'DATABASE_URL' });
  assert.match(target.pathname, /^\/ortho_rb_[0-9a-f]{12}_(live|baseline|upgraded)$/);
  assert.equal(process.env.DATABASE_ENVIRONMENT, 'test');
  const db = load('./lib/db.ts');
  const files = load('./lib/files.ts');
  const payroll = load('./lib/hr-payroll.ts');
  const pool = db.getPool();
  const rows = async (sql, args = []) => (await pool.query(sql, args)).rows;
  const one = async (sql, args = []) => (await rows(sql, args))[0];
  const save = (name, value) => writeFile(join(directory, `${name}.json`), JSON.stringify(value));
  const read = async name => JSON.parse(await readFile(join(directory, `${name}.json`), 'utf8'));
  const admin = { userId: 1, username: 'rehearsal-admin', role: 'admin', expiresAt: Date.now() + 3_600_000,
    credentialVersion: load('./lib/auth.ts').sessionCredentialVersion('synthetic-digest') };
  const facts = {};
  const immutableFinance = async () => {
    const evidence = {};
    for (const table of ['invoices', 'invoice_items', 'payments', 'expenses', 'visits', 'lab_orders', 'payables', 'hr_payroll_disbursements']) {
      evidence[table] = hash(JSON.stringify(await rows(`SELECT to_jsonb(t) FROM ${table} t ORDER BY id`)));
    }
    return evidence;
  };
  const clinicalState = async () => {
    const documents = await rows('SELECT id,sha256,storage_key,parent_document_id,ortho_case_id FROM patient_documents ORDER BY id');
    for (const document of documents) {
      const bytes = await files.readFileByKey(document.storage_key);
      assert.ok(bytes, `Missing document ${document.id}`);
      assert.equal(hash(bytes), document.sha256);
    }
    return { documents, workspaces: await rows('SELECT to_jsonb(w) AS data FROM ortho_clinical_workspaces w ORDER BY id'),
      revisions: await rows('SELECT to_jsonb(r) AS data FROM ortho_clinical_workspace_revisions r ORDER BY id') };
  };
  async function saveImage(title, bytes, caseId = null, parentId = null) {
    const file = await files.putFile(bytes, 'png');
    const saved = await db.recordDocument({ patientId: 1, visitId: null, kind: 'photo', title, mimeType: 'image/png', sizeBytes: file.sizeBytes,
      sha256: file.sha256, storageKey: file.key, uploadedBy: admin.username, note: null, takenOn: null,
      orthoCaseId: caseId, parentDocumentId: parentId });
    return { id: saved.id, sha256: file.sha256 };
  }
  async function archive(label) {
    const sourceClient = await pool.connect();
    try {
      const blocks = [];
      for await (const block of load('./lib/fullBackup.ts').fullBackupBlocks({ source: sourceClient })) blocks.push(block);
      await writeFile(join(directory, `${label}.tar.gz`), gzipSync(Buffer.concat(blocks)));
    } finally { sourceClient.release(); }
  }
  async function finance(month, due) {
    const period = await payroll.getOrCreatePayrollPeriod(month, admin);
    const report = (await db.commissionReport(period.startDate, period.endDate)).find(r => r.doctorId === 1 && r.currency === 'YER');
    assert.ok(report);
    assert.equal(report.paidMinor, 1200);
    assert.equal(report.dueMinor, due);
    const draft = await payroll.calculatePayrollRun(period.id, 'YER', admin);
    const [item] = await payroll.listPayrollItems(draft.id);
    assert.equal(draft.status, 'draft');
    assert.deepEqual(item.blockerCodes, []);
    assert.equal(item.commissionsMinor, due);
    assert.equal(item.remainingMinor, due);
    const voucher = await one("SELECT count(*)::int AS n,sum(amount_minor)::int AS paid FROM expenses WHERE category='commission' AND party_id=1 AND currency='YER'");
    assert.deepEqual(voucher, { n: 1, paid: 1200 });
    return { reportPaid: report.paidMinor, reportDue: report.dueMinor, monthlyDraftCommission: item.commissionsMinor, vouchers: voucher.n };
  }
  async function httpBalances(guarded, older) {
    const reservation = createServer();
    await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { port } = reservation.address();
    await new Promise(resolve => reservation.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const server = spawn(process.execPath, [join(tree, '.next/standalone/server.js')], { cwd: tree,
      env: { ...process.env, PORT: String(port), APP_ORIGIN: origin, HOSTNAME: '127.0.0.1', NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = once(server, 'exit');
    let logs = '';
    server.stdout.on('data', chunk => { logs = (logs + chunk).slice(-2500); });
    server.stderr.on('data', chunk => { logs = (logs + chunk).slice(-2500); });
    const auth = load('./lib/auth.ts');
    const cookie = `${auth.SESSION_COOKIE}=${auth.createSessionToken(admin)}`;
    const request = (path, method = 'GET', body) => fetch(origin + path, { method, headers: {
      cookie, origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    try {
      const deadline = Date.now() + 20_000;
      let response;
      while (!response && Date.now() < deadline && server.exitCode === null) {
        try { response = await request('/api/finance/commissions'); } catch { await pause(100); }
      }
      assert.equal(response?.status, 200, `Standalone commission response: ${response?.status}. ${logs}`);
      const report = (await response.json()).rows.find(row => row.doctorId === 1 && row.currency === 'YER');
      assert.deepEqual([report.paidMinor, report.dueMinor], [1200, 0]);
      const result = { paid: report.paidMinor, due: report.dueMinor };
      if (stageGovernance) {
        const original = ['baseline', 'upgrade', 'restore-baseline', 'read-baseline'].includes(action);
        const expected = await read(original ? 'baseline-clinical' : 'clinical');
        const verifiedCases = [];
        for (const caseId of [1, 2]) {
          const response = await request(`/api/ortho/workspace/1?orthoCaseId=${caseId}`);
          assert.equal(response.status, 200);
          const { workspace } = await response.json();
          assert.equal(workspace.orthoCaseId, caseId);
          assert.equal(workspace.diagnosisSummary.finalDiagnosisAr, clinicalText(caseId).diagnosis);
          assert.equal(workspace.revision, expected.workspaces.find(w => w.data.ortho_case_id === caseId).data.revision);
          verifiedCases.push([caseId, workspace.revision]);
        }
        const documents = await request('/api/patients/1/documents');
        assert.equal(documents.status, 200);
        const listing = (await documents.json()).documents;
        assert.equal(listing.length, 5);
        for (const doc of expected.documents) {
          const listed = listing.find(item => item.id === doc.id);
          assert.deepEqual([listed?.orthoCaseId, listed?.parentDocumentId], [doc.ortho_case_id, doc.parent_document_id]);
          const download = await request(`/api/documents/${doc.id}`);
          assert.equal(download.status, 200);
          assert.equal(hash(Buffer.from(await download.arrayBuffer())), doc.sha256);
        }
        result.verifiedCaseRevisions = verifiedCases;
        result.verifiedImageDownloads = listing.length;
      }
      if (guarded) {
        const before = await db.getService(1);
        const denied = await request('/api/services/1', 'PATCH', { category: 'unrated', price: '900' });
        assert.equal(denied.status, older && !stageGovernance ? 500 : 409);
        assert.deepEqual(await db.getService(1), before);
        const unused = await db.createService({ name: `Synthetic API ${action}`, category: null, priceMinor: 500 });
        const changed = await request(`/api/services/${unused.id}`, 'PATCH', { category: 'new_unused' });
        assert.equal(changed.status, 200);
        assert.equal((await changed.json()).category, 'new_unused');
        result.invoicedEditStatus = denied.status;
        result.unusedEditStatus = changed.status;
      }
      const run = await request('/api/hr/payroll/runs', 'POST', { action: 'calculate', periodId: '1', currency: 'YER' });
      assert.equal(run.status, 201);
      const draft = await run.json();
      assert.equal(draft.status, 'draft');
      assert.equal(draft.totalCommissionsMinor, 0);
      const details = await request(`/api/hr/payroll/runs?id=${draft.id}`);
      assert.equal(details.status, 200);
      const item = (await details.json()).items[0];
      assert.deepEqual(item.blockerCodes, []);
      assert.equal(item.commissionsMinor, 0);
      result.monthlyDraftCommission = item.commissionsMinor;
      facts.http = result;
    } finally {
      if (server.exitCode === null) server.kill('SIGTERM');
      const terminate = setTimeout(() => server.kill('SIGKILL'), 3000);
      try { await stop; } finally { clearTimeout(terminate); }
    }
  }
  async function baseline() {
    await db.ensureSchema();
    const patient = await db.createPatient(newPatient('Synthetic rollback patient'));
    assert.equal(patient.id, 1);
    await rows("INSERT INTO ortho_cases(patient_id,created_by) VALUES (1,$1)", [admin.username]);
    await rows("INSERT INTO users(username,display_name,password_hash,role) VALUES ($1,'Synthetic admin','synthetic-digest','admin')", [admin.username]);
    const doctor = await db.createParty({ name: 'Synthetic doctor', kind: 'doctor', commissionPercent: 40, phone: null, note: null });
    assert.equal(doctor.id, 1);
    const staff = await load('./lib/hr.ts').createStaff({ fullName: 'Synthetic payroll doctor', jobTitle: 'Doctor', department: 'doctors',
      hireDate: '2000-01-01', workStatus: 'active', endDate: null, contractKind: 'commission', payTerms: null, phone: null, note: null }, admin);
    const user = await one("INSERT INTO users(username,display_name,password_hash,role,party_id) VALUES('synth-doctor','Synthetic doctor','synthetic-digest','doctor',1) RETURNING id");
    await rows('UPDATE hr_staff SET user_id=$1 WHERE id=$2', [user.id, staff.id]);
    await rows('INSERT INTO cashier_shifts(opened_by,opening_yer) VALUES ($1,10000)', [admin.username]);
    await rows("INSERT INTO settings(key,value) VALUES ('finance.commission_material_rate','on') ON CONFLICT(key) DO UPDATE SET value='on'");
    await rows("INSERT INTO material_rate_history(category,rate_bp,effective_from,recorded_by) VALUES ('synthetic',2000,'2000-01-01',$1)", [admin.username]);
    await db.createService({ name: 'Synthetic service', category: 'synthetic', priceMinor: 10000 });
    await rows("INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,created_by) VALUES ('TEST-INVOICE',1,10000,0,'YER',$1)", [admin.username]);
    await rows("INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor,doctor_id,service_id) VALUES (1,'Synthetic work',1,10000,10000,1,1)");
    await rows("INSERT INTO visits(patient_name,patient_id,doctor_id,status,invoice_id,arrived_at,signed_at,signed_by) VALUES ('Synthetic patient',1,1,'done',1,NOW(),NOW(),$1)", [admin.username]);
    await rows("INSERT INTO lab_orders(patient_id,lab_name,work_type,due_date,status,visit_id,doctor_id,cost_minor,cost_currency) VALUES (1,'Synthetic lab','Synthetic work',CURRENT_DATE,'sent',1,1,2000,'YER')");
    await rows("INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,kind,amount_minor,currency,exchange_rate,base_amount_minor,base_currency,method,created_by) VALUES ('TEST-RECEIPT',1,1,1,'payment',10000,'YER',1,10000,'YER','cash',$1)", [admin.username]);
    const pre = (await db.commissionReport('1970-01-01', '2099-12-31')).find(r => r.doctorId === 1 && r.currency === 'YER');
    assert.equal(pre.dueMinor, 1200);
    const payment = await db.recordExpense({ category: 'commission', partyId: 1, payeeText: null, amountMinor: 1200, currency: 'YER',
      baseCurrency: 'YER', exchangeRate: 1, payableId: null, note: 'Synthetic commission', createdBy: admin.username });
    assert.ok(payment.expense?.id);
    const { month } = await one("SELECT to_char(created_at AT TIME ZONE $1,'YYYY-MM') AS month FROM expenses WHERE id=$2", [db.CLINIC_TIME_ZONE, payment.expense.id]);
    facts.settled = await finance(month, 0);
    if (stageGovernance) {
      // Both deployed generations already reject recategorizing an invoiced service.
      await assert.rejects(db.updateService(1, { category: 'unrated' }), namedConstraint);
      assert.equal((await db.getService(1)).category, 'synthetic');
      facts.previousControl = await finance(month, 0);
      const closed = await db.closeOrthoCase({ id:1, status:'discontinued', actor:admin.username, note:'Synthetic prior case' });
      assert.equal(closed.ok, true);
      await rows("INSERT INTO ortho_cases(patient_id,created_by) VALUES (1,$1)", [admin.username]);
    } else {
      // Positive control: the actual older writer and the same month's recalculation expose the defect before protection exists.
      await db.updateService(1, { category: 'unrated' });
      facts.previousControl = await finance(month, 2000);
      await db.updateService(1, { category: 'synthetic' });
      await finance(month, 0);
    }
    const legacyBytes = await load('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#557799' } }).png().toBuffer();
    const original = await saveImage('Legacy image', legacyBytes);
    await save('baseline', { month, patientNumber: patient.patientNumber, registry: await rows(registryQuery),
      finance: await immutableFinance(), legacySha: original.sha256 });
    if (stageGovernance) {
      await clinicalSave(1);
      await clinicalSave(2);
      await save('baseline-clinical', await clinicalState());
    }
    await archive('baseline');
    await httpBalances(stageGovernance, true);
  }
  function clinicalText(caseId) {
    const suffix = caseId === 1 ? '' : ' case ' + caseId;
    return { complaint: 'Synthetic baseline complaint' + suffix, diagnosis: 'Synthetic saved diagnosis' + suffix };
  }
  async function clinicalSave(caseId = 1) {
    const { complaint, diagnosis } = clinicalText(caseId);
    const store = load('./lib/ortho-workspace-store.ts');
    const options = { orthoCaseId: caseId, actorRole: 'admin', authorize: async client =>
      (await client.query("SELECT id FROM users WHERE id=$1 AND role='admin'", [admin.userId])).rows.length === 1 };
    const first = await store.saveOrthoWorkspaceRecord(1, { questionnaire: { chiefComplaint: complaint } },
      admin.username, 0, options);
    assert.equal(first.ok, true);
    const originalBytes = await load('sharp')({ create: { width: 4, height: 3, channels: 3, background: caseId === 1 ? '#3377aa' : '#77aa33' } }).png().toBuffer();
    const cropBytes = await load('sharp')(originalBytes).extract({ left: 1, top: 1, width: 2, height: 1 }).png().toBuffer();
    const original = await saveImage('Synthetic original', originalBytes, caseId);
    const crop = await saveImage('Synthetic crop', cropBytes, caseId, original.id);
    assert.notEqual(crop.sha256, original.sha256);
    const second = await store.saveOrthoWorkspaceRecord(1, { diagnosisSummary: { finalDiagnosisAr: diagnosis } },
      admin.username, first.record.revision, options);
    assert.equal(second.ok, true);
    const state = await clinicalState();
    const revisions = stageGovernance ? state.revisions.filter(r => r.data.ortho_case_id === caseId) : state.revisions;
    assert.deepEqual(revisions.map(r => r.data.revision), [1, 2]);
    assert.equal(revisions[0].data.snapshot.questionnaire.chiefComplaint, complaint);
    assert.equal(revisions[0].data.snapshot.diagnosisSummary.finalDiagnosisAr, '');
    assert.equal(revisions[1].data.snapshot.diagnosisSummary.finalDiagnosisAr, diagnosis);
    const links = stageGovernance ? state.documents.filter(d => d.ortho_case_id === null || d.ortho_case_id === caseId) : state.documents;
    assert.deepEqual(links.map(d => [d.id, d.ortho_case_id, d.parent_document_id]), [[1, null, null], [original.id, caseId, null], [crop.id, caseId, original.id]]);
    assert.equal(state.documents[0].sha256, (await read('baseline')).legacySha);
    await assert.rejects(pool.query('DELETE FROM ortho_clinical_workspace_revisions WHERE revision=1'), /immutable/i);
    await save('clinical', state);
  }
  async function catalog() {
    const before = await db.getService(1);
    await assert.rejects(db.updateService(1, { category: 'unrated', priceMinor: 8000 }), namedConstraint);
    assert.deepEqual(await db.getService(1), before);
    // An edit to the price and availability with an identical category is still legitimate.
    const updated = await db.updateService(1, { priceMinor: before.priceMinor + 1, category: before.category, isActive: !before.isActive });
    assert.equal(updated.category, 'synthetic');
    assert.equal(updated.priceMinor, before.priceMinor + 1);
    assert.equal(updated.isActive, !before.isActive);
    const unused = await db.createService({ name: `Synthetic unused ${action}`, category: null, priceMinor: 500 });
    assert.equal((await db.updateService(unused.id, { category: 'unrated' })).category, 'unrated');
    assert.equal((await db.updateService(unused.id, { category: null })).category, null);
    facts.catalog = { invoicedCategory: updated.category, usedChangeRefused: true, usedPriceAndAvailabilityEdited: true, unusedCategoryEdited: true };
  }
  async function races() {
    // Run after restore assertions in a disposable copy. Zero-value lines keep the original financial witness independent.
    const editor = await pool.connect();
    const invoicer = await pool.connect();
    const probe = async client => (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const edit = (service, client) => client.query("UPDATE services SET category='after' WHERE id=$1", [service]);
    const invoice = (service, client) => client.query("INSERT INTO invoice_items(invoice_id,service_id,description,quantity,unit_price_minor,total_minor) VALUES(1,$1,'Synthetic race',1,0,0)", [service]);
    const service = async label => (await db.createService({ name: `Synthetic ${label}`, category: 'before', priceMinor: 100 })).id;
    async function waiting(waiter, blocker) {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if ((await one('SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked', [blocker, waiter])).blocked) return;
        await pause(15);
      }
      assert.fail('Expected competing invoice/catalog backend to wait on the other transaction');
    }
    try {
      const editorPid = await probe(editor), invoicerPid = await probe(invoicer);
      const usedFirst = await service('invoice wins');
      await invoicer.query('BEGIN');
      await invoice(usedFirst, invoicer);
      const attempted = edit(usedFirst, editor).then(() => null, error => error);
      await waiting(editorPid, invoicerPid);
      await invoicer.query('COMMIT');
      assert.ok(namedConstraint(await attempted));
      assert.equal((await db.getService(usedFirst)).category, 'before');

      const editedFirst = await service('catalog wins');
      await editor.query('BEGIN');
      await edit(editedFirst, editor);
      const pendingInvoice = invoice(editedFirst, invoicer);
      await waiting(invoicerPid, editorPid);
      await editor.query('COMMIT');
      assert.equal((await pendingInvoice).rowCount, 1);
      assert.equal((await db.getService(editedFirst)).category, 'after');
      await assert.rejects(editor.query("UPDATE services SET category='later' WHERE id=$1", [editedFirst]), namedConstraint);

      for (const isolation of ['REPEATABLE READ', 'SERIALIZABLE']) {
        const stale = await service(`stale ${isolation}`);
        await editor.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        await editor.query('SELECT id FROM services WHERE id=$1', [stale]);
        await invoice(stale, invoicer);
        await assert.rejects(edit(stale, editor), e => namedConstraint(e) || e.code === '40001');
        await editor.query('ROLLBACK');
        assert.equal((await db.getService(stale)).category, 'before');
      }
      facts.concurrent = { invoiceFirst: 'refused', catalogFirst: 'edit then invoice', repeatableRead: 'refused', serializable: 'refused' };
    } finally {
      await editor.query('ROLLBACK');
      await invoicer.query('ROLLBACK');
      editor.release(); invoicer.release();
    }
  }
  async function verify() {
    if (action === 'baseline') return baseline();
    const baselineState = await read('baseline');
    const live = target.pathname.endsWith('_live');
    const older = action === 'rollback' || action.startsWith('read-');
    // The first candidate request must bootstrap the upgrade itself, before this worker runs any app query.
    if (live) await httpBalances(true, older);
    if (action.startsWith('restore-')) {
      const label = action.slice('restore-'.length);
      const restored = await load('./lib/restore/staging.ts').stagedRestore({ archivePath: join(directory, `${label}.tar.gz`),
        targetUrl: target.href, stagingDir: process.env.DOCUMENTS_DIR });
      assert.deepEqual(restored.errors, []);
      assert.deepEqual(restored.validationErrors, []);
      assert.equal(restored.ok, true);
      assert.equal(restored.verification.migrationConsistent, true);
      assert.equal(restored.documentsVerified, stageGovernance ? 5 : label === 'upgraded' ? 3 : 1);
      facts.restoredDocuments = restored.documentsVerified;
    }
    await db.ensureSchema();
    const registry = await rows(registryQuery);
    // App bootstrap registers its runtime subset. An empty restore target runs the full numbered chain.
    const legacyVersions = new Set(baselineState.registry.map(r => r.version));
    assert.deepEqual(registry.filter(r => live ? !addedVersions.includes(r.version) : legacyVersions.has(r.version)), baselineState.registry);
    assert.deepEqual(registry.filter(r => addedVersions.includes(r.version)).map(r => r.version), addedVersions);
    assert.equal((await one("SELECT to_regclass('service_material_rate_history') IS NULL AND to_regclass('service_category_history') IS NULL AND to_regclass('commission_material_switch_history') IS NULL AS absent")).absent, true);
    assert.deepEqual(await immutableFinance(), baselineState.finance);
    assert.equal((await db.getPatient(1)).patientNumber, baselineState.patientNumber);
    const status = await load('./lib/migrations.ts').migrationStatus(pool);
    assert.deepEqual(status.unknownApplied.map(r => r.version), older ? addedVersions : []);
    if (action === 'upgrade') {
      await catalog();
      if (stageGovernance) {
        const store = load('./lib/ortho-workspace-store.ts');
        assert.deepEqual(await clinicalState(), await read('baseline-clinical'));
        const before = await store.loadOrthoWorkspaceRecord(1, 2);
        const update = await store.saveOrthoWorkspaceRecord(1, { questionnaire: { chiefComplaint: 'Synthetic updated second case' } },
          admin.username, before.revision, { orthoCaseId:2, actorRole:'admin', authorize:async client =>
            (await client.query("SELECT 1 FROM users WHERE id=$1 AND role='admin' AND is_active", [admin.userId])).rows.length === 1 });
        assert.equal(update.ok,true);
        const state = await clinicalState();
        const previous = await read('baseline-clinical');
        assert.deepEqual(state.documents, previous.documents);
        assert.deepEqual(state.revisions.slice(0, previous.revisions.length), previous.revisions);
        assert.deepEqual(state.revisions.at(-1).data.ortho_case_id, 2);
        assert.equal(state.revisions.at(-1).data.revision, 3);
        assert.equal(state.revisions.at(-1).data.snapshot.questionnaire.chiefComplaint, 'Synthetic updated second case');
        assert.deepEqual(state.workspaces.filter(w=>w.data.ortho_case_id===1),previous.workspaces.filter(w=>w.data.ortho_case_id===1));
        await save('clinical',state);
      } else await clinicalSave();
      await archive('upgraded');
    }
    if (action === 'rollback') {
      await catalog();
      const p = await db.createPatient(newPatient('Synthetic write by previous code'));
      assert.ok(p.id > 1);
    }
    facts.settled = await finance(baselineState.month, 0);
    const clinical = await clinicalState();
    if (stageGovernance) {
      const baselineArchive = action.endsWith('-baseline');
      assert.deepEqual(clinical, await read(baselineArchive ? 'baseline-clinical' : 'clinical'));
      assert.equal(clinical.documents.length, 5);
      assert.equal(clinical.revisions.length, baselineArchive ? 4 : 5);
      for (const caseId of [1,2]) {
        const record = await load('./lib/ortho-workspace-store.ts').loadOrthoWorkspaceRecord(1, caseId);
        assert.equal(record.revision, caseId === 2 && !baselineArchive ? 3 : 2);
        assert.equal(record.diagnosisSummary.finalDiagnosisAr, clinicalText(caseId).diagnosis);
      }
    } else if (action.endsWith('-baseline')) {
      assert.deepEqual(clinical.revisions, []);
      assert.equal(clinical.documents.length, 1);
      assert.equal(clinical.documents[0].sha256, baselineState.legacySha);
    } else {
      assert.deepEqual(clinical, await read('clinical'));
      if (!older) {
        const restored = await load('./lib/ortho-workspace-store.ts').loadOrthoWorkspaceRecord(1, 1);
        assert.equal(restored.revision, 2);
        assert.equal(restored.diagnosisSummary.finalDiagnosisAr, 'Synthetic saved diagnosis');
      }
    }
    facts.clinical = { documents: clinical.documents.length, revisions: clinical.revisions.length, originalsAndLineageVerified: true };
    if (stageGovernance && !live) await httpBalances(false, older);
    if (action === 'read-upgraded') await races();
  }
  try {
    await verify();
    console.log(JSON.stringify({ phase: action, source: source(tree), ...facts }));
  } finally { await db.resetPoolForTesting(); }
}

if (process.argv[2] === '--worker') await worker(process.argv[3], process.argv[4]);
else {
  const paths = process.argv.slice(2).filter(value => value !== '--stage-governance');
  assert.equal(paths.length, 2, 'Pass previous checkout and candidate checkout, optionally --stage-governance');
  await run(resolve(paths[0]), resolve(paths[1]));
}
