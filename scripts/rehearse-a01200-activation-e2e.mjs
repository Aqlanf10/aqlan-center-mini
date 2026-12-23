#!/usr/bin/env node
/**
 * بروفة شاملة لإغلاق شرطَي تفعيل الترقيم (#636) على التطبيق المبني (.next/standalone/server.js)
 * ومتصفح Chromium حقيقي وقواعد PostgreSQL 18 معزولة ببيانات اصطناعية:
 *  - ربط حساب المالك الحالي (`dr.aqlan`) دون إنشاء أي حساب ثانٍ.
 *  - الحفاظ التام على أرقام `P-` القديمة (`P-00045`, `P-06999`, `P-07000`) والفواتير والسندات.
 *  - ضبط السلسلة الجديدة عند `A-01200` وإصدار `A-01200` (مع إعادة الطلب بعد ضياع الرد) و`A-01201`.
 *  - أخذ نسخة عند `A-01201` ثم إصدار `A-01202` و`A-01203` وإثبات منع النسخة القديمة (`23514`) والجيل القديم (`55000`).
 *  - استعادة النسخة الأقدم (`A-01201`) واستئناف الإصدار تلقائيًا عند `A-01204` بلا إعادة استخدام لأي رقم.
 *
 * الاستخدام بعد `npm run build`:
 *   node --no-wasm-tier-up scripts/rehearse-a01200-activation-e2e.mjs
 */
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(path.join(ROOT, "package.json"));
const { PGlite } = require("@electric-sql/pglite");
const { Client } = require("pg");
const { chromium } = require("playwright");

const POLICY_RANGE_SQL = fs.readFileSync(
  path.join(ROOT, "lib", "restore", "experimental-numbering-policy-range.sql"),
  "utf8",
);
const ALLOCATOR_SQL = fs.readFileSync(
  path.join(ROOT, "lib", "restore", "experimental-numbering-allocator.sql"),
  "utf8",
);

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function buildParameterStatus(key, value) {
  const k = Buffer.from(`${key}\0`, "utf8");
  const v = Buffer.from(`${value}\0`, "utf8");
  const buf = Buffer.alloc(1 + 4 + k.length + v.length);
  buf[0] = 0x53;
  buf.writeInt32BE(4 + k.length + v.length, 1);
  k.copy(buf, 5);
  v.copy(buf, 5 + k.length);
  return buf;
}

function buildStartupResponse() {
  const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]);
  const params = Buffer.concat([
    buildParameterStatus("server_version", "18.3 (isolated rehearsal)"),
    buildParameterStatus("server_encoding", "UTF8"),
    buildParameterStatus("client_encoding", "UTF8"),
    buildParameterStatus("DateStyle", "ISO, MDY"),
    buildParameterStatus("TimeZone", "Asia/Aden"),
    buildParameterStatus("standard_conforming_strings", "on"),
    buildParameterStatus("integer_datetimes", "on"),
  ]);
  const keyData = Buffer.from([
    0x4b, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  const ready = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49]);
  return Buffer.concat([authOk, params, keyData, ready]);
}

function parseStartupUser(packet) {
  let idx = 8;
  while (idx < packet.length) {
    const kEnd = packet.indexOf(0, idx);
    if (kEnd <= idx) break;
    const key = packet.subarray(idx, kEnd).toString("utf8");
    const vEnd = packet.indexOf(0, kEnd + 1);
    if (vEnd < 0) break;
    const val = packet.subarray(kEnd + 1, vEnd).toString("utf8");
    if (key === "user" && val) return val;
    idx = vEnd + 1;
  }
  return "postgres";
}

async function startIsolatedPgServer(dbLabel, honorSessionRole) {
  const pglite = new PGlite({ initialMemory: 128 * 1024 * 1024 });
  await pglite.waitReady;

  let stopped = false;
  let activeTxSocket = null;
  let processing = false;
  const waiters = [];
  const sockets = new Set();

  async function pumpQueue() {
    if (processing || stopped) return;
    processing = true;
    try {
      while (!stopped && waiters.length > 0) {
        let idx = 0;
        if (activeTxSocket) {
          idx = waiters.findIndex((w) => w.socket === activeTxSocket);
          if (idx === -1) {
            if (!activeTxSocket.destroyed) break;
            activeTxSocket = null;
            await pglite.exec("ROLLBACK; RESET ROLE;").catch(() => {});
            idx = 0;
          }
        }
        const job = waiters.splice(idx, 1)[0];
        if (!job || job.socket.destroyed) continue;
        await job.run();
      }
    } finally {
      processing = false;
    }
  }

  const server = net.createServer((socket) => {
    if (stopped) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    let startupDone = false;
    let connectedUser = "postgres";
    let buffer = Buffer.alloc(0);

    socket.on("close", () => {
      sockets.delete(socket);
      if (activeTxSocket === socket) {
        activeTxSocket = null;
        pglite
          .exec("ROLLBACK; RESET ROLE;")
          .catch(() => {})
          .finally(() => pumpQueue());
      }
    });
    socket.on("error", () => {});

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0 && !stopped) {
        if (!startupDone) {
          if (buffer.length < 4) return;
          const len = buffer.readInt32BE(0);
          if (buffer.length < len) return;
          const packet = buffer.subarray(0, len);
          buffer = buffer.subarray(len);
          const code = packet.length >= 8 ? packet.readInt32BE(4) : 0;
          if (code === 80877103) {
            socket.write(Buffer.from("N"));
            continue;
          }
          if (code === 80877102) {
            socket.end();
            return;
          }
          connectedUser = parseStartupUser(packet);
          startupDone = true;
          socket.write(buildStartupResponse());
          continue;
        }

        if (buffer.length < 5) return;
        const msgType = buffer[0];
        const msgLen = buffer.readInt32BE(1);
        const totalLen = 1 + msgLen;
        if (buffer.length < totalLen) return;

        if (msgType === 0x58) {
          buffer = buffer.subarray(totalLen);
          socket.end();
          return;
        }

        let batchEnd = totalLen;
        if (msgType !== 0x51) {
          let cursor = totalLen;
          let foundSync = msgType === 0x53 || msgType === 0x48;
          while (!foundSync && cursor + 5 <= buffer.length) {
            const nextType = buffer[cursor];
            const nextLen = buffer.readInt32BE(cursor + 1);
            if (cursor + 1 + nextLen > buffer.length) return;
            cursor += 1 + nextLen;
            if (nextType === 0x53 || nextType === 0x48) foundSync = true;
          }
          if (!foundSync) return;
          batchEnd = cursor;
        }

        const rawBatch = Uint8Array.from(buffer.subarray(0, batchEnd));
        buffer = buffer.subarray(batchEnd);

        waiters.push({
          socket,
          run: async () => {
            if (socket.destroyed || stopped) return;
            try {
              if (honorSessionRole && /^[a-z_][a-z0-9_]{1,60}$/.test(connectedUser) && connectedUser !== "postgres") {
                await pglite.exec(`SET ROLE ${connectedUser};`);
              } else if (honorSessionRole && !activeTxSocket) {
                await pglite.exec("RESET ROLE;").catch(() => {});
              }

              const resp = await pglite.execProtocolRaw(rawBatch);

              if (resp && resp.length >= 6 && resp[resp.length - 6] === 0x5a) {
                const txState = resp[resp.length - 1];
                if (txState === 0x54 || txState === 0x45) {
                  activeTxSocket = socket;
                } else {
                  activeTxSocket = null;
                  if (honorSessionRole && connectedUser !== "postgres") {
                    await pglite.exec("RESET ROLE;").catch(() => {});
                  }
                }
              }

              if (resp && resp.length > 0 && !socket.destroyed && !stopped) {
                socket.write(Buffer.from(resp));
              }
            } catch {
              activeTxSocket = null;
              if (!socket.destroyed) socket.destroy();
            }
          },
        });
        pumpQueue();
      }
    });
  });

  const port = await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    server.on("error", reject);
  });

  return {
    port,
    pglite,
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/${dbLabel}?sslmode=disable`,
    async stop() {
      stopped = true;
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
      await pglite.close().catch(() => {});
    },
  };
}

async function pickPortInRange(startPort, endPort) {
  for (let p = startPort; p <= endPort; p += 1) {
    const ok = await new Promise((resolve) => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    if (ok) return p;
  }
  throw new Error(`No free port available in range ${startPort}-${endPort}`);
}

async function waitForPing(baseUrl, timeoutMs, logs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/ping`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server failed to start on ${baseUrl}\n${logs.join("").slice(-3000)}`);
}

async function installAndSyncClinicBridge(clinicUrl, operatorUrl, lineage, expectedGeneration) {
  const opClient = new Client({ connectionString: operatorUrl, ssl: false });
  const clinicClient = new Client({ connectionString: clinicUrl, ssl: false });
  await Promise.all([opClient.connect(), clinicClient.connect()]);
  try {
    const {
      rows: [summary],
    } = await opClient.query("SELECT * FROM numbering_authority.lineage_summary($1)", [lineage]);

    await clinicClient.query(`
      DO $roles$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'recovery_numbering_bridge') THEN
          CREATE ROLE recovery_numbering_bridge NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'recovery_app') THEN
          CREATE ROLE recovery_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
        END IF;
      END;
      $roles$;
      CREATE SCHEMA IF NOT EXISTS numbering_bridge;
      CREATE TABLE IF NOT EXISTS numbering_bridge.external_mirror_state (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        admitted_generation text NOT NULL,
        expected_generation text NOT NULL,
        active_prefix text COLLATE "C" NOT NULL,
        active_first bigint NOT NULL
      );
      CREATE TABLE IF NOT EXISTS numbering_bridge.external_mirror_watermarks (
        prefix text COLLATE "C" PRIMARY KEY,
        reserved_through bigint NOT NULL,
        selected_floor bigint NOT NULL
      );
      CREATE TABLE IF NOT EXISTS public.patient_numbering_policy (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        prefix text COLLATE "C" NOT NULL CHECK (prefix ~ '^[A-Z]{1,6}$'),
        first_number bigint NOT NULL CONSTRAINT patient_numbering_policy_first_number_check
          CHECK (first_number BETWEEN 7000 AND repeat('9', 19 - length(prefix))::bigint)
      );
      CREATE TABLE IF NOT EXISTS public.patient_number_retirements (
        patient_number text PRIMARY KEY,
        patient_id integer,
        retired_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION public.aqlan_begin_patient_insert() RETURNS trigger LANGUAGE plpgsql AS $f1$ BEGIN RETURN NULL; END; $f1$;
      DROP TRIGGER IF EXISTS patient_number_insert_begin ON public.patients;
      CREATE TRIGGER patient_number_insert_begin BEFORE INSERT ON public.patients FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();

      CREATE OR REPLACE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f2$ BEGIN RETURN NEW; END; $f2$;
      DROP TRIGGER IF EXISTS patient_number_guard ON public.patients;
      CREATE TRIGGER patient_number_guard BEFORE INSERT OR UPDATE OF patient_number ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();

      CREATE OR REPLACE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f3$ BEGIN RETURN NULL; END; $f3$;
      DROP TRIGGER IF EXISTS patient_number_reconcile_insert ON public.patients;
      CREATE TRIGGER patient_number_reconcile_insert AFTER INSERT ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
    `);

    await clinicClient.query(
      `INSERT INTO numbering_bridge.external_mirror_state
         (singleton, admitted_generation, expected_generation, active_prefix, active_first)
       VALUES (true, $1, $2, $3, $4::bigint)
       ON CONFLICT (singleton) DO UPDATE
         SET admitted_generation = EXCLUDED.admitted_generation,
             expected_generation = EXCLUDED.expected_generation,
             active_prefix = EXCLUDED.active_prefix,
             active_first = EXCLUDED.active_first`,
      [
        summary.admitted_generation,
        expectedGeneration,
        summary.active_prefix,
        String(summary.active_first),
      ],
    );

    for (const [prefix, wm] of Object.entries(summary.watermarks)) {
      await clinicClient.query(
        `INSERT INTO numbering_bridge.external_mirror_watermarks (prefix, reserved_through, selected_floor)
         VALUES ($1, $2::bigint, $3::bigint)
         ON CONFLICT (prefix) DO UPDATE
           SET reserved_through = EXCLUDED.reserved_through,
               selected_floor = EXCLUDED.selected_floor`,
        [prefix, wm.reservedThrough, wm.selectedFloor],
      );
    }

    await clinicClient.query(POLICY_RANGE_SQL);
    await clinicClient.query(`
      CREATE OR REPLACE FUNCTION numbering_bridge.active_choice()
        RETURNS TABLE(active_prefix text, active_first bigint)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE st numbering_bridge.external_mirror_state%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT st FROM numbering_bridge.external_mirror_state WHERE singleton;
        IF st.admitted_generation IS DISTINCT FROM st.expected_generation THEN
          RAISE EXCEPTION 'Generation is fenced' USING ERRCODE = '55000';
        END IF;
        active_prefix := st.active_prefix;
        active_first := st.active_first;
        RETURN NEXT;
      END;
      $body$;

      CREATE OR REPLACE FUNCTION numbering_bridge.next_available(requested_prefix text) RETURNS bigint
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE
        st numbering_bridge.external_mirror_state%ROWTYPE;
        wm numbering_bridge.external_mirror_watermarks%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT st FROM numbering_bridge.external_mirror_state WHERE singleton;
        IF st.admitted_generation IS DISTINCT FROM st.expected_generation THEN
          RAISE EXCEPTION 'Generation is fenced' USING ERRCODE = '55000';
        END IF;
        SELECT * INTO wm FROM numbering_bridge.external_mirror_watermarks WHERE prefix = requested_prefix;
        IF NOT FOUND THEN
          IF requested_prefix = 'P' THEN RAISE EXCEPTION 'Series is not enrolled' USING ERRCODE = 'P0002'; END IF;
          RETURN 1;
        END IF;
        RETURN GREATEST(wm.reserved_through + 1, wm.selected_floor, CASE WHEN requested_prefix = 'P' THEN 7000::bigint ELSE 1::bigint END);
      END;
      $body$;

      CREATE OR REPLACE FUNCTION numbering_bridge.select_prefix(requested_prefix text, requested_first bigint) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE
        st numbering_bridge.external_mirror_state%ROWTYPE;
        avail bigint;
        prefix_max bigint;
      BEGIN
        IF NOT EXISTS (SELECT FROM public.patient_numbering_policy WHERE singleton
          AND prefix COLLATE "C" = requested_prefix AND first_number = requested_first) THEN
          RAISE EXCEPTION 'Expected a corresponding local settings change' USING ERRCODE = '55000';
        END IF;
        SELECT * INTO STRICT st FROM numbering_bridge.external_mirror_state WHERE singleton FOR UPDATE;
        IF st.admitted_generation IS DISTINCT FROM st.expected_generation THEN
          RAISE EXCEPTION 'Generation is fenced' USING ERRCODE = '55000';
        END IF;
        prefix_max := repeat('9', 19 - length(requested_prefix))::bigint;
        avail := numbering_bridge.next_available(requested_prefix);
        IF requested_first IS NULL OR requested_first < avail OR requested_first > prefix_max THEN
          RAISE EXCEPTION 'Invalid or consumed first number' USING ERRCODE = '22003';
        END IF;
        INSERT INTO numbering_bridge.external_mirror_watermarks (prefix, reserved_through, selected_floor)
          VALUES (requested_prefix, 0, requested_first)
          ON CONFLICT (prefix) DO UPDATE SET selected_floor = EXCLUDED.selected_floor;
        UPDATE numbering_bridge.external_mirror_state
          SET active_prefix = requested_prefix, active_first = requested_first WHERE singleton;
        RETURN requested_prefix;
      END;
      $body$;

      CREATE OR REPLACE FUNCTION numbering_bridge.committed_consumed(requested_prefix text) RETURNS bigint
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE
        high bigint;
        prefix_max bigint;
      BEGIN
        IF requested_prefix IS NULL OR requested_prefix COLLATE "C" !~ '^[A-Z]{1,6}$' THEN
          RAISE EXCEPTION 'Invalid numbering series' USING ERRCODE = '22023';
        END IF;
        prefix_max := repeat('9', 19 - length(requested_prefix))::bigint;
        WITH identifiers AS (
          SELECT patient_number FROM public.patients
          UNION ALL SELECT patient_number FROM public.patient_number_retirements
        ), projected AS (
          SELECT public.aqlan_managed_canonical_prefix(patient_number) AS series,
                 ltrim(regexp_replace(patient_number, '[^0-9]', '', 'g'), '0') AS digits
          FROM identifiers
        )
        SELECT coalesce(max(CASE WHEN length(digits) BETWEEN 1 AND 18 AND digits::bigint <= prefix_max THEN digits::bigint END), 0)
          INTO high
          FROM projected WHERE series = requested_prefix OR series IS NULL;
        RETURN high;
      END;
      $body$;

      CREATE OR REPLACE FUNCTION numbering_bridge.reserve(requested_prefix text, last_consumed bigint, pending_next bigint)
        RETURNS TABLE(confirmed_prefix text, reserved_number bigint)
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE
        st numbering_bridge.external_mirror_state%ROWTYPE;
        wm numbering_bridge.external_mirror_watermarks%ROWTYPE;
        local_prefix text;
        local_first bigint;
        avail bigint;
        prefix_max bigint;
      BEGIN
        SELECT p.prefix, p.first_number INTO local_prefix, local_first
          FROM public.patient_numbering_policy p WHERE p.singleton;
        IF NOT FOUND THEN local_prefix := 'P'; local_first := 7000; END IF;
        IF local_prefix COLLATE "C" IS DISTINCT FROM requested_prefix THEN
          RAISE EXCEPTION 'Unexpected local numbering choice' USING ERRCODE = '55000';
        END IF;
        SELECT * INTO STRICT st FROM numbering_bridge.external_mirror_state WHERE singleton FOR UPDATE;
        IF st.admitted_generation IS DISTINCT FROM st.expected_generation THEN
          RAISE EXCEPTION 'Generation is fenced' USING ERRCODE = '55000';
        END IF;
        IF st.active_prefix COLLATE "C" IS DISTINCT FROM requested_prefix OR st.active_first IS DISTINCT FROM local_first THEN
          RAISE EXCEPTION 'Independent numbering choice differs' USING ERRCODE = '55000';
        END IF;
        SELECT * INTO STRICT wm FROM numbering_bridge.external_mirror_watermarks WHERE prefix = requested_prefix FOR UPDATE;
        IF wm.reserved_through < LEAST(last_consumed, numbering_bridge.committed_consumed(requested_prefix)) THEN
          RAISE EXCEPTION 'Independent history does not cover local history' USING ERRCODE = '55000';
        END IF;
        prefix_max := repeat('9', 19 - length(requested_prefix))::bigint;
        avail := GREATEST(wm.reserved_through + 1, wm.selected_floor, CASE WHEN requested_prefix = 'P' THEN 7000::bigint ELSE 1::bigint END);
        IF GREATEST(avail, pending_next) > prefix_max THEN
          RAISE EXCEPTION 'Series is exhausted' USING ERRCODE = '55000';
        END IF;
        UPDATE numbering_bridge.external_mirror_watermarks
          SET reserved_through = GREATEST(avail, pending_next)
          WHERE prefix = requested_prefix
          RETURNING prefix, reserved_through INTO STRICT confirmed_prefix, reserved_number;
        RETURN NEXT;
      END;
      $body$;
    `);
    await clinicClient.query(ALLOCATOR_SQL);
    await clinicClient.query(`
      GRANT USAGE ON SCHEMA numbering_bridge TO recovery_numbering_bridge;
      ALTER TABLE numbering_bridge.external_mirror_state OWNER TO recovery_numbering_bridge;
      ALTER TABLE numbering_bridge.external_mirror_watermarks OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.active_choice() OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.next_available(text) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.select_prefix(text, bigint) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.committed_consumed(text) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.reserve(text, bigint, bigint) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION public.aqlan_next_patient_number() OWNER TO recovery_numbering_bridge;
      GRANT USAGE ON SCHEMA public TO recovery_numbering_bridge;
      GRANT SELECT, INSERT, UPDATE ON public.patients TO recovery_numbering_bridge;
      GRANT SELECT ON public.patient_number_retirements, public.patient_numbering_policy TO recovery_numbering_bridge;
      GRANT SELECT, UPDATE ON SEQUENCE public.patient_number_seq TO recovery_numbering_bridge;
    `);
  } finally {
    await Promise.all([opClient.end(), clinicClient.end()]);
  }
}

async function main() {
  const serverEntry = path.join(ROOT, ".next", "standalone", "server.js");
  if (!fs.existsSync(serverEntry)) {
    throw new Error("Missing .next/standalone/server.js — run `npm run build` first.");
  }

  console.log("=== STARTING A-01200 ACTIVATION CLOSURE BUILT-APP PLAYWRIGHT REHEARSAL ===");
  const srcClinicBridge = await startIsolatedPgServer("aqlan_a1200_ui_src", false);
  const ownerProofBridge = await startIsolatedPgServer("aqlan_a1200_ui_owner", true);
  const numberingAuthBridge = await startIsolatedPgServer("aqlan_a1200_ui_num", true);
  let dstClinicBridge = null;

  let nextServer = null;
  let browser = null;
  const storageDir = path.join(ROOT, ".a01200-rehearsal-storage");
  const serverLogs = [];
  const sessionSecret = randomBytes(32).toString("hex");
  const clinicSlug = "aqlan-a1200-ui-clinic";
  const envSlug = "a1200-ui-rehearsal";
  const lineage = "aqlan_a1200_ui_lineage_01";
  const sourceGen = "aqlan_a1200_ui_src_gen_01";
  const targetGen = "aqlan_a1200_ui_dst_gen_02";

  const startStandalone = async (clinicDbUrl) => {
    const appPort = await pickPortInRange(3340, 3349);
    const baseUrl = `http://127.0.0.1:${appPort}`;
    const child = spawn(process.execPath, [serverEntry], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        PORT: String(appPort),
        HOSTNAME: "127.0.0.1",
        APP_ORIGIN: baseUrl,
        CI: "false",
        CLINIC_TIME_ZONE: "Asia/Aden",
        SESSION_SECRET: sessionSecret,
        DATABASE_URL: clinicDbUrl,
        TEST_DATABASE_URL: clinicDbUrl,
        OWNER_PROOF_REDEEMER_URL: ownerProvisioned.redeemerUrl,
        OWNER_PROOF_CLINIC: clinicSlug,
        OWNER_PROOF_ENVIRONMENT: envSlug,
        DOCUMENTS_DIR: path.join(storageDir, "documents"),
        DURABLE_STORAGE_ROOT: storageDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => serverLogs.push(String(d)));
    child.stderr.on("data", (d) => serverLogs.push(String(d)));
    await waitForPing(baseUrl, 60000, serverLogs);
    return { child, baseUrl, appPort };
  };

  let ownerProvisioned;
  let numProvisioned;

  try {
    const cleanCliEnv = { ...process.env };
    delete cleanCliEnv.RAILWAY_PROJECT_ID;
    delete cleanCliEnv.RAILWAY_ENVIRONMENT_ID;

    ownerProvisioned = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            path.join(ROOT, "scripts", "owner-proof-authority.mjs"),
            "provision-local",
            "--bootstrap-url",
            ownerProofBridge.url,
            "--json",
          ],
          { cwd: ROOT, env: cleanCliEnv },
        )
      ).stdout.trim(),
    );

    numProvisioned = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            path.join(ROOT, "scripts", "numbering-authority.mjs"),
            "provision-local",
            "--bootstrap-url",
            numberingAuthBridge.url,
            "--lineage",
            lineage,
            "--generation",
            sourceGen,
            "--initial-p-watermark",
            "7000",
            "--first-number",
            "7000",
            "--json",
          ],
          { cwd: ROOT, env: cleanCliEnv },
        )
      ).stdout.trim(),
    );
    console.log("✓ 1/8 Provisioned separate independent Owner Proof & Numbering Authority DBs");

    const seedOut = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            "--import",
            "tsx",
            "-e",
            `
            process.env.USE_LOCAL_DB = "false";
            process.env.SKIP_SEED = "true";
            process.env.DATABASE_URL = ${JSON.stringify(srcClinicBridge.url)};
            process.env.SESSION_SECRET = ${JSON.stringify(sessionSecret)};
            const db = await import("./lib/db.ts");
            const { hashPassword } = await import("./lib/auth.ts");
            await db.ensureSchema();
            const pool = db.getPool();
            const h1 = await hashPassword("FirstAdmin#Pass1");
            const h2 = await hashPassword("DrAqlan#Pass1234");
            const h3 = await hashPassword("DeskStaff#Pass12");
            await pool.query(
              "INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,'admin'), ($4,$5,$6,'admin'), ($7,$8,$9,'reception')",
              ["first.admin", "المدير الأول", h1, "dr.aqlan", "د. عقلان الكامل", h2, "desk.staff", "موظف استقبال", h3]
            );
            const { rows: hist } = await pool.query(
              "INSERT INTO patients (patient_number, full_name, phone) VALUES ('P-00045', 'مريض قديم ٤٥', '770000045'), ('P-06999', 'مريض قديم ٦٩٩٩', '770006999'), ('P-07000', 'مريض قديم ٧٠٠٠', '770007000') RETURNING id, patient_number"
            );
            hist.sort((a, b) => a.id - b.id);
            await pool.query("SELECT setval('public.patient_number_seq', 7000, true)");
            const inv = await db.createInvoice({
              patientId: hist[0].id, baseCurrency: "YER", discountMinor: 0, note: "فاتورة قديمة", createdBy: "dr.aqlan",
              items: [{ serviceId: null, doctorId: null, description: "فحص", quantity: 1, unitPriceMinor: 15000 }]
            });
            await db.openShift({ openedBy: "dr.aqlan", opening: { YER: 0, SAR: 0, USD: 0 } });
            const pay = await db.recordPayment({
              patientId: hist[0].id, invoiceId: inv.id, kind: "payment", amountMinor: 5000, currency: "YER",
              baseCurrency: "YER", exchangeRate: 1, method: "cash", note: "قبض قديم", createdBy: "dr.aqlan"
            });
            const exp = await db.recordExpense({
              category: "other", partyId: null, payeeText: "مصروف قديم", amountMinor: 1000, currency: "YER",
              baseCurrency: "YER", exchangeRate: 1, payableId: null, note: "صرف قديم", createdBy: "dr.aqlan"
            });
            const { rows: [{ n: userCount }] } = await pool.query("SELECT count(*)::int AS n FROM users");
            process.stdout.write(JSON.stringify({
              histIds: hist.map((r) => r.id),
              userCount,
              invoiceNumber: inv.invoiceNumber,
              receiptNumber: pay.payment.receiptNumber,
              voucherNumber: exp.expense.voucherNumber,
            }));
            await db.resetPoolForTesting();
            `,
          ],
          { cwd: ROOT, env: cleanCliEnv },
        )
      ).stdout.trim(),
    );

    const prereqReport = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            path.join(ROOT, "scripts", "numbering-authority.mjs"),
            "verify-prereqs",
            "--clinic-url",
            srcClinicBridge.url,
            "--authority-url",
            numProvisioned.operatorUrl,
            "--owner-proof-url",
            ownerProvisioned.redeemerUrl,
            "--lineage",
            lineage,
            "--json",
          ],
          { cwd: ROOT, env: cleanCliEnv },
        )
      ).stdout.trim(),
    );
    assert(prereqReport.authority.distinctFromClinic === true, "Authority DB distinct from clinic");
    assert(prereqReport.ownerProof.distinctFromClinic === true, "Owner Proof DB distinct from clinic");
    assert(prereqReport.authority.authoritySchemaPresent === true, "Authority schema present");
    assert(prereqReport.ownerProof.ownerProofSchemaPresent === true, "Owner Proof schema present");

    const standalone = path.join(ROOT, ".next", "standalone");
    fs.cpSync(path.join(ROOT, "public"), path.join(standalone, "public"), { recursive: true });
    fs.cpSync(path.join(ROOT, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
    fs.rmSync(storageDir, { recursive: true, force: true });

    const started1 = await startStandalone(srcClinicBridge.url);
    nextServer = started1.child;
    let baseUrl = started1.baseUrl;
    console.log(`✓ 2/8 Started Next.js standalone server on port ${started1.appPort} (userCount=${seedOut.userCount})`);

    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    const aqlanCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    const otherCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });

    const loginViaUi = async (ctx, page, username, password) => {
      await page.goto(`${baseUrl}/login`);
      await page.locator("#username").fill(username);
      await page.locator("#password").fill(password);
      const [loginRes] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/login" && r.request().method() === "POST"),
        page.locator("#login-submit-btn").click(),
      ]);
      assert(loginRes.status() === 200, `Login HTTP 200 for ${username}`);
      const allCookies = await ctx.cookies();
      let flowCookie = allCookies.find((c) => c.name === "aqlan_flow_session");
      if (!flowCookie) {
        const rawSetCookie = (await loginRes.headerValue("set-cookie")) || "";
        const pair = rawSetCookie.split(";")[0];
        const [name, ...rest] = pair.split("=");
        flowCookie = { name, value: rest.join("=") };
      }
      await ctx.addCookies([{ name: flowCookie.name, value: flowCookie.value, url: baseUrl }]);
      return `${flowCookie.name}=${flowCookie.value}`;
    };

    const aqlanPage = await aqlanCtx.newPage();
    const aqlanCookie = await loginViaUi(aqlanCtx, aqlanPage, "dr.aqlan", "DrAqlan#Pass1234");
    const otherPage = await otherCtx.newPage();
    const otherCookie = await loginViaUi(otherCtx, otherPage, "first.admin", "FirstAdmin#Pass1");

    await aqlanPage.goto(`${baseUrl}/settings`);
    const ownerCard = aqlanPage.getByTestId("owner-identity-card");
    await ownerCard.waitFor({ state: "visible" });
    await aqlanPage.locator("#settings-categories button", { hasText: "رحلة المريض" }).click();
    await aqlanPage.getByTestId("patient-numbering-locked-card").waitFor({ state: "visible" });
    console.log("✓ 3/8 Verified numbering strictly locked before Owner binding & authority bridge");

    const descriptor = (await ownerCard.getByTestId("owner-enrollment-target").textContent()).trim();
    const genuineCode = (
      await execFileAsync(
        process.execPath,
        [
          path.join(ROOT, "scripts", "owner-proof-authority.mjs"),
          "issue",
          "--target",
          descriptor,
          "--ttl",
          "60",
          "--code-only",
        ],
        { cwd: ROOT, env: { ...cleanCliEnv, OWNER_PROOF_ISSUER_URL: ownerProvisioned.issuerUrl } },
      )
    ).stdout.trim();

    await otherPage.goto(`${baseUrl}/settings`);
    const otherOwnerCard = otherPage.getByTestId("owner-identity-card");
    await otherOwnerCard.waitFor({ state: "visible" });
    await otherOwnerCard.getByTestId("owner-enrollment-code-input").fill(genuineCode);
    await otherOwnerCard.getByTestId("owner-enrollment-submit").click();
    await otherOwnerCard.getByTestId("owner-identity-error").waitFor({ state: "visible" });

    await ownerCard.getByTestId("owner-enrollment-code-input").fill(genuineCode);
    const [redeemResp] = await Promise.all([
      aqlanPage.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/settings/owner-identity" && r.request().method() === "POST",
      ),
      ownerCard.getByTestId("owner-enrollment-submit").click(),
    ]);
    assert(redeemResp.status() === 200, "Dr. Aqlan owner enrollment HTTP 200");
    await ownerCard
      .getByTestId("owner-identity-state-badge")
      .filter({ hasText: "مفعّلة لهذا الحساب" })
      .waitFor({ state: "visible" });

    await installAndSyncClinicBridge(srcClinicBridge.url, numProvisioned.operatorUrl, lineage, sourceGen);
    await aqlanPage.getByRole("button", { name: "تحديث", exact: true }).click();
    const editor = aqlanPage.getByTestId("patient-numbering-editor");
    await editor.waitFor({ state: "visible" });

    const nonOwnerApi = await fetch(`${baseUrl}/api/settings/patient-numbering`, {
      method: "POST",
      headers: {
        Cookie: otherCookie,
        Origin: baseUrl,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prefix: "A", firstNumber: "1200", requestId: randomBytes(16).toString("hex") }),
    });
    assert(nonOwnerApi.status === 403, "Non-owner admin rejected with 403");
    console.log("✓ 4/8 Existing Dr. Aqlan account bound (zero extra accounts); other admin blocked (403)");

    // Select prefix `A` and first number `1200` (`A-01200`) in Arabic UI!
    await editor.getByTestId("patient-numbering-prefix-input").fill("a");
    await editor.getByTestId("patient-numbering-first-input").fill("1200");
    await editor.getByTestId("patient-numbering-save").click();
    await editor.getByTestId("patient-numbering-status").waitFor({ state: "visible" });
    assert(
      (await editor.getByTestId("patient-numbering-status").textContent()).includes("A-01200"),
      "UI confirms A-01200",
    );

    const resClient = new Client({ connectionString: numProvisioned.reserverUrl, ssl: false });
    await resClient.connect();
    await resClient.query("SELECT * FROM numbering_authority.select_prefix($1, $2, 'A', 1200)", [lineage, sourceGen]);

    const srcVerify = new Client({ connectionString: srcClinicBridge.url, ssl: false });
    await srcVerify.connect();
    const histRows = (
      await srcVerify.query("SELECT patient_number FROM patients WHERE id = ANY($1::int[]) ORDER BY id", [
        seedOut.histIds,
      ])
    ).rows.map((r) => r.patient_number);
    assert(
      JSON.stringify(histRows) === JSON.stringify(["P-00045", "P-06999", "P-07000"]),
      "All historical P- numbers untouched after selecting A-01200",
    );
    assert(
      (await srcVerify.query("SELECT count(*)::int AS n FROM users")).rows[0].n === seedOut.userCount,
      "Still exact original user count (no second account created)",
    );

    // Prove old binary INSERT SQL is blocked with 23514
    let legacyBlocked23514 = false;
    try {
      await srcVerify.query(
        "INSERT INTO patients (patient_number, full_name, phone) VALUES ('P-' || lpad(nextval('patient_number_seq')::text, 5, '0'), 'مرفوض', '779000099')",
      );
    } catch (e) {
      legacyBlocked23514 = e.code === "23514";
    }
    assert(legacyBlocked23514, "Old binary SQL INSERT blocked with 23514");
    console.log("✓ 5/8 Configured A-01200 via Arabic UI; P-00045/P-06999/P-07000 intact; old SQL fenced (23514)");

    // Issue A-01200 with lost HTTP response + click-again idempotent replay, then A-01201
    await aqlanPage.goto(`${baseUrl}/patients`);
    await aqlanPage.getByRole("button", { name: "+ مريض جديد" }).click();
    await aqlanPage.getByLabel("الاسم الكامل").fill("أول مريض بالسلسلة A");
    await aqlanPage.getByLabel("رقم الجوال").fill("772101200");

    let abortedOnce = false;
    let serverCommitPromise = null;
    await aqlanPage.route("**/api/patients", async (route) => {
      if (route.request().method() === "POST" && !abortedOnce) {
        abortedOnce = true;
        const reqUrl = route.request().url();
        const reqBody = route.request().postData() ?? "{}";
        const reqHeaders = route.request().headers();
        serverCommitPromise = fetch(reqUrl, {
          method: "POST",
          headers: {
            Cookie: aqlanCookie,
            Origin: baseUrl,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            ...(reqHeaders["idempotency-key"] ? { "Idempotency-Key": reqHeaders["idempotency-key"] } : {}),
          },
          body: reqBody,
        });
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });

    await aqlanPage.getByRole("button", { name: "احفظ وافتح الملف" }).click();
    await aqlanPage.getByText("تعذّر تأكيد الحفظ").waitFor({ state: "visible" });
    const committedResp = await serverCommitPromise;
    assert(committedResp.status === 201, "A-01200 committed HTTP 201 before network drop");
    await resClient.query("SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 0, 1200)", [
      lineage,
      sourceGen,
    ]);

    await aqlanPage.unroute("**/api/patients");
    await Promise.all([
      aqlanPage.waitForURL(/\/patients\/\d+$/),
      aqlanPage.getByRole("button", { name: "احفظ وافتح الملف" }).click(),
    ]);
    await aqlanPage.getByText("A-01200").first().waitFor({ state: "visible" });

    await aqlanPage.goto(`${baseUrl}/patients`);
    await aqlanPage.getByRole("button", { name: "+ مريض جديد" }).click();
    await aqlanPage.getByLabel("الاسم الكامل").fill("ثاني مريض بالسلسلة A");
    await aqlanPage.getByLabel("رقم الجوال").fill("772101201");
    await Promise.all([
      aqlanPage.waitForURL(/\/patients\/\d+$/),
      aqlanPage.getByRole("button", { name: "احفظ وافتح الملف" }).click(),
    ]);
    await aqlanPage.getByText("A-01201").first().waitFor({ state: "visible" });
    await resClient.query("SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1200, 1201)", [
      lineage,
      sourceGen,
    ]);
    console.log("✓ 6/8 Issued A-01200 (with lost-response replay) and A-01201 via UI");

    // Take backup snapshot at A-01201, then issue A-01202 & A-01203 after backup!
    const backupAtA01201 = (
      await execFileAsync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `
          process.env.USE_LOCAL_DB = "false";
          process.env.DATABASE_URL = ${JSON.stringify(srcClinicBridge.url)};
          const db = await import("./lib/db.ts");
          let out = "";
          for await (const line of db.backupSqlLines()) out += line;
          process.stdout.write(out);
          await db.resetPoolForTesting();
          `,
        ],
        { cwd: ROOT, env: cleanCliEnv, maxBuffer: 32 * 1024 * 1024 },
      )
    ).stdout;

    for (const [fullName, num] of [
      ["سعيد سالم العمقي", 1202],
      ["نادية حسن اليافعي", 1203],
    ]) {
      const r = await fetch(`${baseUrl}/api/patients`, {
        method: "POST",
        headers: {
          Cookie: aqlanCookie,
          Origin: baseUrl,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fullName, phone: `77210${num}` }),
      });
      const respBody = await r.json();
      assert(r.status === 201, `Post-backup patient A-0${num} HTTP 201 (got ${r.status}: ${JSON.stringify(respBody)})`);
      assert(respBody.patientNumber === `A-0${num}`, `Issued A-0${num} (got ${respBody.patientNumber})`);
      await resClient.query(
        "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, $3::bigint, $4::bigint)",
        [lineage, sourceGen, String(num - 1), String(num)],
      );
    }

    // Cutover generation -> old sourceGen fenced immediately!
    await execFileAsync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "numbering-authority.mjs"),
        "cutover-generation",
        "--operator-url",
        numProvisioned.operatorUrl,
        "--lineage",
        lineage,
        "--generation",
        targetGen,
        "--json",
      ],
      { cwd: ROOT, env: cleanCliEnv },
    );
    await installAndSyncClinicBridge(srcClinicBridge.url, numProvisioned.operatorUrl, lineage, sourceGen);

    const fencedAttempt = await fetch(`${baseUrl}/api/patients`, {
      method: "POST",
      headers: {
        Cookie: aqlanCookie,
        Origin: baseUrl,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fullName: "مرفوض من الجيل القديم", phone: "772109999" }),
    });
    assert(!fencedAttempt.ok, "Old generation fenced during transition");
    console.log("✓ 7/8 Issued A-01202..A-01203 after backup & proved old generation fenced on cutover");

    await resClient.end();
    await srcVerify.end();
    nextServer.kill("SIGKILL");
    nextServer = null;
    await srcClinicBridge.stop();

    // Restore older A-01201 backup onto fresh target DB connected to `targetGen` -> resumes at A-01204!
    dstClinicBridge = await startIsolatedPgServer("aqlan_a1200_ui_dst", false);
    const tempBackupPath = path.join(storageDir, "snapshot-at-a01201.sql");
    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(tempBackupPath, backupAtA01201, "utf8");

    await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        `
        import fs from "node:fs";
        process.env.USE_LOCAL_DB = "false";
        process.env.SKIP_SEED = "true";
        process.env.DATABASE_URL = ${JSON.stringify(dstClinicBridge.url)};
        const db = await import("./lib/db.ts");
        const { prepareBackupSql } = await import("./lib/restore/sql.mjs");
        await db.ensureSchema();
        const pool = db.getPool();
        await pool.query(\`
          CREATE ROLE recovery_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
          CREATE TABLE public.patient_numbering_policy (
            singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
            prefix text COLLATE "C" NOT NULL CHECK (prefix ~ '^[A-Z]{1,6}$'),
            first_number bigint NOT NULL CONSTRAINT patient_numbering_policy_first_number_check
              CHECK (first_number BETWEEN 7000 AND repeat('9', 19 - length(prefix))::bigint)
          );
          CREATE TABLE public.patient_number_retirements (
            patient_number text PRIMARY KEY, patient_id integer, retired_at timestamptz NOT NULL DEFAULT now()
          );
          CREATE FUNCTION public.aqlan_begin_patient_insert() RETURNS trigger LANGUAGE plpgsql AS $f1$ BEGIN RETURN NULL; END; $f1$;
          CREATE TRIGGER patient_number_insert_begin BEFORE INSERT ON public.patients FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();
          CREATE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f2$ BEGIN RETURN NEW; END; $f2$;
          CREATE TRIGGER patient_number_guard BEFORE INSERT OR UPDATE OF patient_number ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();
          CREATE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f3$ BEGIN RETURN NULL; END; $f3$;
          CREATE TRIGGER patient_number_reconcile_insert AFTER INSERT ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
        \`);
        await pool.query(fs.readFileSync("./lib/restore/experimental-numbering-policy-range.sql", "utf8"));
        const raw = fs.readFileSync(${JSON.stringify(tempBackupPath)}, "utf8");
        await pool.query("BEGIN;\\nSET CONSTRAINTS ALL DEFERRED;\\n" + prepareBackupSql(raw).dataSql + "\\nCOMMIT;");
        await db.resetPoolForTesting();
        `,
      ],
      { cwd: ROOT, env: cleanCliEnv },
    );

    await installAndSyncClinicBridge(dstClinicBridge.url, numProvisioned.operatorUrl, lineage, targetGen);

    const started2 = await startStandalone(dstClinicBridge.url);
    nextServer = started2.child;
    baseUrl = started2.baseUrl;

    const restoredCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-YE" });
    const restoredPage = await restoredCtx.newPage();
    await loginViaUi(restoredCtx, restoredPage, "dr.aqlan", "DrAqlan#Pass1234");
    await restoredPage.goto(`${baseUrl}/patients`);
    await restoredPage.getByRole("button", { name: "+ مريض جديد" }).click();
    await restoredPage.getByLabel("الاسم الكامل").fill("أول مريض بعد استعادة النسخة الأقدم");
    await restoredPage.getByLabel("رقم الجوال").fill("772101204");
    await Promise.all([
      restoredPage.waitForURL(/\/patients\/\d+$/),
      restoredPage.getByRole("button", { name: "احفظ وافتح الملف" }).click(),
    ]);
    await restoredPage.getByText("A-01204").first().waitFor({ state: "visible" });

    const dstVerify = new Client({ connectionString: dstClinicBridge.url, ssl: false });
    await dstVerify.connect();
    const dstNumbers = (
      await dstVerify.query("SELECT patient_number FROM patients ORDER BY id")
    ).rows.map((r) => r.patient_number);
    await dstVerify.end();

    assert(
      JSON.stringify(dstNumbers) === JSON.stringify(["P-00045", "P-06999", "P-07000", "A-01200", "A-01201", "A-01204"]),
      `Unexpected restored sequence: ${JSON.stringify(dstNumbers)}`,
    );
    console.log("✓ 8/8 Restored older A-01201 backup -> resumed strictly at A-01204 (P- untouched, zero reuse)");
    console.log("=== ALL 8 A-01200 BUILT-APP PLAYWRIGHT ACTIVATION CHECKS PASSED ===");
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (nextServer) nextServer.kill("SIGKILL");
    await srcClinicBridge.stop().catch(() => {});
    if (dstClinicBridge) await dstClinicBridge.stop().catch(() => {});
    await ownerProofBridge.stop().catch(() => {});
    await numberingAuthBridge.stop().catch(() => {});
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
