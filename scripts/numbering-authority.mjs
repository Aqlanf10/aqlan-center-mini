#!/usr/bin/env node
/**
 * أداة السجل الدائم المستقل لأرقام ملفات المرضى والتحويل المعزول (numbering_authority / numbering_bridge).
 *
 * مبادئ السلامة الصارمة:
 *  - لا تعمل هذه الأداة تلقائيًا أبدًا أثناء إقلاع التطبيق (`ensureSchema`).
 *  - أوامر التهيئة المحلية (`provision-local`, `install-clinic-bridge`, `rollback-clinic-bridge`)
 *    ترفض أي اتصال غير محلي (Loopback فقط) وترفض أي مؤشرات Railway أو إنتاج.
 *  - تحفظ أعلى رقم صدر لكل بادئة في قاعدة مستقلة خارج جداول `public` والنسخ الاحتياطية.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;

const AUTHORITY_SCHEMA_PATH = fileURLToPath(
  new URL("../schema/numbering-authority.sql", import.meta.url),
);
const POLICY_RANGE_SQL_PATH = fileURLToPath(
  new URL("../lib/restore/experimental-numbering-policy-range.sql", import.meta.url),
);
const ALLOCATOR_SQL_PATH = fileURLToPath(
  new URL("../lib/restore/experimental-numbering-allocator.sql", import.meta.url),
);

const LINEAGE_ID_RE = /^[A-Za-z0-9_-]{16,128}$/;
// PostgreSQL NAMEDATALEN is 64 bytes -> 1..63 ASCII identifier bytes, accepting
// short standard roles such as `ci` (2 chars) while rejecting reserved keywords/prefixes.
const PG_ROLE_ID_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const PG_RESERVED_ROLES = new Set([
  "public",
  "none",
  "current_user",
  "session_user",
  "current_role",
  "user",
]);

export function isValidPgRoleIdentifier(value) {
  return (
    typeof value === "string" &&
    PG_ROLE_ID_RE.test(value) &&
    !PG_RESERVED_ROLES.has(value) &&
    !value.startsWith("pg_")
  );
}

export function quotePgIdent(identifier) {
  if (!isValidPgRoleIdentifier(identifier)) {
    throw new Error(`معرّف دور PostgreSQL غير صالح: ${String(identifier)}`);
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

function isLoopbackOnlyUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = (parsed.hostname || "").toLowerCase();
    const socketHost = parsed.searchParams.get("host") || "";
    if (host.includes(".rlwy.net") || host.includes(".railway.internal")) {
      return false;
    }
    if (socketHost.startsWith("/")) return true;
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    const emptyHostMatch = /^postgres(?:ql)?:\/\/(?:[^/?#@]*@)?(\/.*)$/i.exec(rawUrl);
    if (!emptyHostMatch) return false;
    try {
      const parsed = new URL(`postgresql://localhost${emptyHostMatch[1]}`);
      return (parsed.searchParams.get("host") || "").startsWith("/");
    } catch {
      return false;
    }
  }
}

function assertNoProductionMarkers(env) {
  if (
    env.DATABASE_ENVIRONMENT === "production" ||
    env.RAILWAY_PROJECT_ID ||
    env.RAILWAY_ENVIRONMENT_ID
  ) {
    throw new Error("رفض أمان: لا يُسمح بتشغيل أوامر تهيئة الترقيم المعزولة في سياق الإنتاج أو Railway.");
  }
}

const DBLINK_SSL_MODES = new Set(["disable", "prefer", "require", "verify-ca", "verify-full"]);

function sslModeFromUrl(rawUrl) {
  const match = /[?&]sslmode=([a-z-]+)/i.exec(rawUrl);
  return match ? match[1].toLowerCase() : null;
}

function readTrustedRootCa(env = process.env) {
  const inline = (env.PGSSL_ROOT_CERT_PEM || "").trim();
  if (inline) {
    if (
      !inline.startsWith("-----BEGIN CERTIFICATE-----") ||
      !inline.endsWith("-----END CERTIFICATE-----")
    ) {
      throw new Error(
        "PGSSL_ROOT_CERT_PEM مضبوط لكن محتواه ليس شهادة PEM صالحة — التحقق الكامل لن يُخفَّض بصمت.",
      );
    }
    return `${inline}\n`;
  }
  const certPath = (env.PGSSL_ROOT_CERT || "").trim();
  if (!certPath) return null;
  try {
    return readFileSync(certPath, "utf8");
  } catch (error) {
    throw new Error(
      `PGSSL_ROOT_CERT مضبوط إلى «${certPath}» لكن تعذّرت قراءته (${error instanceof Error ? error.message : "خطأ غير معروف"}).`,
    );
  }
}

export function sslConfigFor(rawUrl, env = process.env) {
  const sslmode = sslModeFromUrl(rawUrl);
  if (sslmode === "disable") {
    if (isLoopbackOnlyUrl(rawUrl)) return false;
    const isProd =
      env.NODE_ENV === "production" ||
      env.DATABASE_ENVIRONMENT === "production" ||
      Boolean(env.RAILWAY_PROJECT_ID) ||
      Boolean(env.RAILWAY_ENVIRONMENT_ID);
    if (isProd) {
      throw new Error("رفض أمان TLS: sslmode=disable على مضيف بعيد في بيئة إنتاج أو Railway مرفوض.");
    }
    return false;
  }
  if (isLoopbackOnlyUrl(rawUrl)) return false;

  const ca = readTrustedRootCa(env);
  if (ca) {
    return { rejectUnauthorized: true, ca: [ca] };
  }
  if (sslmode === "verify-full" || sslmode === "verify-ca") {
    throw new Error(
      `sslmode=${sslmode} يطلب التحقق من الشهادة، لكن PGSSL_ROOT_CERT_PEM و PGSSL_ROOT_CERT غير مضبوطين.`,
    );
  }
  return { rejectUnauthorized: false };
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[arg.slice(2)] = next;
          i += 1;
        } else {
          flags[arg.slice(2)] = "true";
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] ?? "help", flags };
}

async function withClient(connectionString, work) {
  const client = new Client({
    connectionString,
    ssl: sslConfigFor(connectionString),
    connectionTimeoutMillis: 5000,
    statement_timeout: 20000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

function buildPolicySchemaSql() {
  return `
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
    DROP TRIGGER IF EXISTS patient_number_insert_begin ON public.patients;
    CREATE OR REPLACE FUNCTION public.aqlan_begin_patient_insert() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      RETURN NULL;
    END;
    $body$;
    CREATE TRIGGER patient_number_insert_begin
      BEFORE INSERT ON public.patients
      FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();

    DROP TRIGGER IF EXISTS patient_number_guard ON public.patients;
    CREATE OR REPLACE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.patient_number IS DISTINCT FROM OLD.patient_number THEN
        RAISE EXCEPTION 'Historical patient number is immutable' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT FROM public.patient_number_retirements WHERE patient_number = NEW.patient_number) THEN
        RAISE EXCEPTION 'Patient number is retired' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $body$;
    CREATE TRIGGER patient_number_guard
      BEFORE INSERT OR UPDATE OF patient_number ON public.patients
      FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();

    DROP TRIGGER IF EXISTS patient_number_reconcile_insert ON public.patients;
    CREATE OR REPLACE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      RETURN NULL;
    END;
    $body$;
    CREATE TRIGGER patient_number_reconcile_insert
      AFTER INSERT ON public.patients
      FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
  `;
}

export function buildDblinkBridgeSql({ host, port, database, lineage, generation, sslmode }) {
  const esc = (val) => String(val).replaceAll("'", "''");
  if (sslmode !== undefined && sslmode !== null && sslmode !== "") {
    if (!DBLINK_SSL_MODES.has(sslmode)) {
      throw new Error(`وضع TLS غير صالح لجسر dblink: ${String(sslmode)}`);
    }
  }
  const serverOptions = [
    `host '${esc(host)}'`,
    `port '${esc(port)}'`,
    `dbname '${esc(database)}'`,
    `connect_timeout '3'`,
    `options '-csearch_path=pg_catalog -cstatement_timeout=10000 -clock_timeout=5000'`,
  ];
  if (sslmode) {
    serverOptions.push(`sslmode '${esc(sslmode)}'`);
  }
  return `
    CREATE SCHEMA IF NOT EXISTS numbering_transport;
    CREATE SCHEMA IF NOT EXISTS numbering_bridge;
    CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA numbering_transport;
    REVOKE ALL ON SCHEMA numbering_transport, numbering_bridge FROM PUBLIC;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA numbering_transport FROM PUBLIC;
    REVOKE ALL ON FOREIGN DATA WRAPPER dblink_fdw FROM PUBLIC;
    DROP SERVER IF EXISTS numbering_reservation_ledger CASCADE;
    CREATE SERVER numbering_reservation_ledger FOREIGN DATA WRAPPER dblink_fdw
      OPTIONS (
        ${serverOptions.join(",\n        ")}
      );
    REVOKE ALL ON FOREIGN SERVER numbering_reservation_ledger FROM PUBLIC;
    GRANT USAGE ON FOREIGN SERVER numbering_reservation_ledger TO recovery_numbering_bridge;
    GRANT USAGE ON SCHEMA numbering_transport, numbering_bridge TO recovery_numbering_bridge;
    GRANT EXECUTE ON FUNCTION numbering_transport.dblink(text, text) TO recovery_numbering_bridge;

    CREATE OR REPLACE FUNCTION numbering_transport.call_ledger(sql_query text)
      RETURNS TABLE(p text, n bigint)
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $ledger$
      SELECT r.p, r.n
        FROM numbering_transport.dblink('numbering_reservation_ledger', $1) AS r(p text, n bigint);
    $ledger$;
    ALTER FUNCTION numbering_transport.call_ledger(text) OWNER TO recovery_numbering_bridge;
    REVOKE ALL ON FUNCTION numbering_transport.call_ledger(text) FROM PUBLIC, recovery_app;
    GRANT EXECUTE ON FUNCTION numbering_transport.call_ledger(text) TO recovery_numbering_bridge;

    CREATE OR REPLACE FUNCTION numbering_bridge.active_choice()
      RETURNS TABLE(active_prefix text, active_first bigint)
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      SELECT r.p, r.n INTO STRICT active_prefix, active_first
        FROM numbering_transport.call_ledger(
          format('SELECT * FROM numbering_authority.active_choice(%L::text, %L::text)', '${esc(lineage)}', '${esc(generation)}')
        ) AS r;
      IF active_prefix IS NULL OR active_prefix COLLATE "C" !~ '^[A-Z]{1,6}$'
         OR active_first IS NULL
         OR active_first NOT BETWEEN (CASE WHEN active_prefix = 'P' THEN 7000 ELSE 1 END)
                                 AND repeat('9', 19 - length(active_prefix))::bigint THEN
        RAISE EXCEPTION 'Invalid independent numbering choice' USING ERRCODE = '55000';
      END IF;
      RETURN NEXT;
    END;
    $body$;

    CREATE OR REPLACE FUNCTION numbering_bridge.next_available(requested_prefix text) RETURNS bigint
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      confirmed text;
      next_number bigint;
      max_plus_one numeric;
    BEGIN
      SELECT r.p, r.n INTO STRICT confirmed, next_number
        FROM numbering_transport.call_ledger(
          format('SELECT * FROM numbering_authority.next_available(%L::text, %L::text, %L::text)', '${esc(lineage)}', '${esc(generation)}', requested_prefix)
        ) AS r;
      max_plus_one := repeat('9', 19 - length(requested_prefix))::numeric + 1;
      IF confirmed IS NULL OR confirmed COLLATE "C" IS DISTINCT FROM requested_prefix
         OR next_number IS NULL
         OR next_number::numeric NOT BETWEEN (CASE WHEN confirmed = 'P' THEN 7000 ELSE 1 END)::numeric AND max_plus_one THEN
        RAISE EXCEPTION 'Invalid independent next number' USING ERRCODE = '55000';
      END IF;
      RETURN next_number;
    END;
    $body$;

    CREATE OR REPLACE FUNCTION numbering_bridge.select_prefix(requested_prefix text, requested_first bigint) RETURNS text
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      confirmed text;
      confirmed_first bigint;
    BEGIN
      IF NOT EXISTS (
        SELECT FROM public.patient_numbering_policy
         WHERE singleton AND prefix COLLATE "C" = requested_prefix AND first_number = requested_first
      ) THEN
        RAISE EXCEPTION 'Expected a corresponding local settings change' USING ERRCODE = '55000';
      END IF;
      SELECT r.p, r.n INTO STRICT confirmed, confirmed_first
        FROM numbering_transport.call_ledger(
          format('SELECT * FROM numbering_authority.select_prefix(%L::text, %L::text, %L::text, %L::bigint)', '${esc(lineage)}', '${esc(generation)}', requested_prefix, requested_first)
        ) AS r;
      IF confirmed IS NULL OR confirmed COLLATE "C" IS DISTINCT FROM requested_prefix
         OR confirmed_first IS NULL OR confirmed_first IS DISTINCT FROM requested_first THEN
        RAISE EXCEPTION 'Unconfirmed independent choice' USING ERRCODE = '55000';
      END IF;
      RETURN confirmed;
    END;
    $body$;

    CREATE OR REPLACE FUNCTION numbering_bridge.committed_consumed(requested_prefix text) RETURNS bigint
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      high bigint;
      ambiguous boolean;
      too_large boolean;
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
               ltrim(regexp_replace(patient_number, '[^0-9]', '', 'g'), '0') AS digits,
               patient_number
        FROM identifiers
      )
      SELECT coalesce(max(CASE WHEN length(digits) BETWEEN 1 AND 18 THEN digits::bigint END), 0),
        coalesce(bool_or(series IS NULL AND
          (requested_prefix <> 'P' OR octet_length(patient_number) <> length(patient_number))), false),
        coalesce(bool_or(length(digits) > 18 OR (series = requested_prefix AND length(digits) BETWEEN 1 AND 18 AND digits::bigint > prefix_max)), false)
        INTO high, ambiguous, too_large
        FROM projected WHERE series = requested_prefix OR series IS NULL;
      IF ambiguous THEN RAISE EXCEPTION 'Unreconciled historical patient number' USING ERRCODE = '55000'; END IF;
      IF too_large THEN RAISE EXCEPTION 'Historical number exceeds authority range' USING ERRCODE = '2200H'; END IF;
      RETURN high;
    END;
    $body$;

    CREATE OR REPLACE FUNCTION numbering_bridge.reserve(requested_prefix text, last_consumed bigint, pending_next bigint)
      RETURNS TABLE(confirmed_prefix text, reserved_number bigint)
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      local_prefix text;
      local_first bigint;
      prefix_max bigint;
      effective_consumed bigint;
    BEGIN
      SELECT p.prefix, p.first_number INTO local_prefix, local_first
        FROM public.patient_numbering_policy p WHERE p.singleton;
      IF NOT FOUND THEN local_prefix := 'P'; local_first := 7000; END IF;
      IF local_prefix COLLATE "C" IS DISTINCT FROM requested_prefix THEN
        RAISE EXCEPTION 'Unexpected local numbering choice' USING ERRCODE = '55000';
      END IF;
      IF last_consumed IS NULL OR last_consumed < 0 OR pending_next IS NULL OR pending_next <= last_consumed THEN
        RAISE EXCEPTION 'Outside the reservation range' USING ERRCODE = '22003';
      END IF;
      prefix_max := repeat('9', 19 - length(requested_prefix))::bigint;
      -- For P, last_consumed includes non-transactional patient_number_seq bumps from
      -- rejected 23514 attempts; pending_next is already strictly above last_consumed,
      -- while authority history coverage validates actual committed/retired rows.
      IF requested_prefix = 'P' THEN
        effective_consumed := LEAST(last_consumed, numbering_bridge.committed_consumed('P'));
      ELSE
        effective_consumed := last_consumed;
      END IF;
      SELECT r.p, r.n INTO STRICT confirmed_prefix, reserved_number
        FROM numbering_transport.call_ledger(
          format(
            'SELECT * FROM numbering_authority.reserve_patient_number(%L::text, %L::text, %L::text, %L::bigint, %L::bigint, %L::bigint) WHERE current_setting(''synchronous_commit'') = ''on''',
            '${esc(lineage)}', '${esc(generation)}', requested_prefix, local_first, effective_consumed, pending_next
          )
        ) AS r;
      IF confirmed_prefix IS NULL OR confirmed_prefix COLLATE "C" IS DISTINCT FROM requested_prefix
         OR reserved_number IS NULL OR pending_next IS NULL OR reserved_number < pending_next
         OR reserved_number NOT BETWEEN (CASE WHEN confirmed_prefix = 'P' THEN 7000 ELSE 1 END) AND prefix_max THEN
        RAISE EXCEPTION 'Unconfirmed independent reservation' USING ERRCODE = '55000';
      END IF;
      RETURN NEXT;
    END;
    $body$;

    ALTER FUNCTION numbering_bridge.active_choice() OWNER TO recovery_numbering_bridge;
    ALTER FUNCTION numbering_bridge.next_available(text) OWNER TO recovery_numbering_bridge;
    ALTER FUNCTION numbering_bridge.select_prefix(text, bigint) OWNER TO recovery_numbering_bridge;
    ALTER FUNCTION numbering_bridge.committed_consumed(text) OWNER TO recovery_numbering_bridge;
    ALTER FUNCTION numbering_bridge.reserve(text, bigint, bigint) OWNER TO recovery_numbering_bridge;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA numbering_bridge FROM PUBLIC;
    GRANT USAGE ON SCHEMA numbering_bridge TO recovery_app;
    GRANT EXECUTE ON FUNCTION
      numbering_bridge.active_choice(),
      numbering_bridge.next_available(text),
      numbering_bridge.select_prefix(text, bigint),
      numbering_bridge.committed_consumed(text)
    TO recovery_app;
  `;
}

async function runProvisionLocal(flags) {
  assertNoProductionMarkers(process.env);
  const bootstrapUrl = String(flags["bootstrap-url"] || process.env.NUMBERING_AUTHORITY_BOOTSTRAP_URL || "").trim();
  if (!bootstrapUrl || !isLoopbackOnlyUrl(bootstrapUrl)) {
    throw new Error("أمر provision-local يتطلّب رابط قاعدة محلية فارغة على Loopback فقط (--bootstrap-url).");
  }
  const lineage = String(flags.lineage || "").trim();
  const generation = String(flags.generation || "").trim();
  const initialWatermark = BigInt(flags["initial-p-watermark"] ?? "7000");
  const firstNumber = BigInt(flags["first-number"] ?? "7000");
  const completeCustomHistory = flags["complete-custom-history"] !== "false";

  if (!LINEAGE_ID_RE.test(lineage) || !LINEAGE_ID_RE.test(generation)) {
    throw new Error("معرّفات --lineage و --generation يجب أن تتكوّن من 16 إلى 128 خانة [A-Za-z0-9_-].");
  }

  const suffix = randomBytes(6).toString("hex");
  const operatorRole = flags["operator-role"] || `numbering_op_${suffix}`;
  const reserverRole = flags["reserver-role"] || `numbering_res_${suffix}`;
  if (
    !isValidPgRoleIdentifier(operatorRole) ||
    !isValidPgRoleIdentifier(reserverRole) ||
    operatorRole === reserverRole
  ) {
    throw new Error("أسماء أدوار السجل المستقل غير صالحة.");
  }
  const quotedOperator = quotePgIdent(operatorRole);
  const quotedReserver = quotePgIdent(reserverRole);
  const operatorPass = randomBytes(24).toString("hex");
  const reserverPass = randomBytes(24).toString("hex");
  const schemaSql = await readFile(AUTHORITY_SCHEMA_PATH, "utf8");

  await withClient(bootstrapUrl, async (client) => {
    const {
      rows: [check],
    } = await client.query(`
      SELECT
        current_database() AS current_db,
        (SELECT count(*)::int
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')) AS public_tables,
        pg_catalog.to_regnamespace('numbering_authority') IS NOT NULL AS has_authority
    `);
    if (check.public_tables > 0) {
      throw new Error("قاعدة السجل المستقل يجب أن تكون فارغة ومنفصلة تمامًا عن جداول العيادة (public).");
    }
    if (!check.has_authority) {
      await client.query(schemaSql);
    }
    const quotedDb = `"${String(check.current_db).replaceAll('"', '""')}"`;
    await client.query(
      `CREATE ROLE ${quotedOperator} LOGIN PASSWORD '${operatorPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE numbering_operator`,
    );
    await client.query(
      `CREATE ROLE ${quotedReserver} LOGIN PASSWORD '${reserverPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE numbering_reserver`,
    );
    await client.query(`ALTER ROLE ${quotedReserver} SET synchronous_commit = on`);
    await client.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${quotedOperator}, ${quotedReserver}`);
  });

  const buildRoleUrl = (username, password) => {
    const parsed = new URL(bootstrapUrl);
    parsed.username = username;
    parsed.password = password;
    return parsed.toString();
  };

  const operatorUrl = buildRoleUrl(operatorRole, operatorPass);
  const reserverUrl = buildRoleUrl(reserverRole, reserverPass);

  await withClient(operatorUrl, async (opClient) => {
    await opClient.query(
      "SELECT numbering_authority.enroll_lineage($1, $2, $3::bigint, $4::bigint, $5)",
      [lineage, generation, initialWatermark.toString(), firstNumber.toString(), completeCustomHistory],
    );
  });

  const result = {
    ok: true,
    lineage,
    generation,
    operatorUrl,
    reserverUrl,
    operatorRole,
    reserverRole,
  };
  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    console.log("✓ جُهِّزت قاعدة السجل الدائم المستقل لأرقام المرضى بنجاح.");
  }
}

async function runInstallClinicBridge(flags) {
  assertNoProductionMarkers(process.env);
  const clinicUrl = String(flags["clinic-url"] || "").trim();
  const reserverUrl = String(flags["reserver-url"] || "").trim();
  const lineage = String(flags.lineage || "").trim();
  const generation = String(flags.generation || "").trim();

  if (!clinicUrl || !isLoopbackOnlyUrl(clinicUrl) || !reserverUrl || !isLoopbackOnlyUrl(reserverUrl)) {
    throw new Error("أمر install-clinic-bridge مخصّص لقواعد الفحص المحلية المعزولة (Loopback فقط).");
  }
  if (!LINEAGE_ID_RE.test(lineage) || !LINEAGE_ID_RE.test(generation)) {
    throw new Error("مرّر --lineage و --generation صالحين.");
  }

  const parsedReserver = new URL(reserverUrl);
  const authHost = parsedReserver.hostname || "127.0.0.1";
  const authPort = parsedReserver.port || "5432";
  const authDb = parsedReserver.pathname.replace(/^\//, "");
  const authUser = decodeURIComponent(parsedReserver.username);
  const authPass = decodeURIComponent(parsedReserver.password);
  const reserverSslMode = sslModeFromUrl(reserverUrl) ?? undefined;
  const syncChoiceFromAuthority = flags["sync-choice-from-authority"] === "true";

  if (!isValidPgRoleIdentifier(authUser) || !authPass) {
    throw new Error("بيانات اعتماد دور الحجز في --reserver-url غير صالحة.");
  }

  if (new URL(clinicUrl).pathname.replace(/^\//, "") === authDb && new URL(clinicUrl).port === authPort) {
    throw new Error("يجب أن تكون قاعدة السجل المستقل منفصلة عن قاعدة العيادة.");
  }

  const [policyRangeSql, allocatorSql] = await Promise.all([
    readFile(POLICY_RANGE_SQL_PATH, "utf8"),
    readFile(ALLOCATOR_SQL_PATH, "utf8"),
  ]);

  await withClient(clinicUrl, async (client) => {
    const {
      rows: [ext],
    } = await client.query(`
      SELECT
        EXISTS (SELECT 1 FROM pg_catalog.pg_available_extensions WHERE name = 'dblink') AS has_dblink,
        current_user AS app_user,
        coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) AS app_is_super
    `);
    if (!ext.has_dblink) {
      throw new Error("إضافة PostgreSQL dblink مطلوبة لربط الجسر المستقل في قاعدة العيادة.");
    }
    const appUser = ext.app_user;
    const appIsSuper = Boolean(ext.app_is_super);
    if (!isValidPgRoleIdentifier(appUser)) {
      throw new Error("مستخدم اتصال قاعدة العيادة غير متوافق مع تهيئة الجسر.");
    }
    const quotedAppUser = quotePgIdent(appUser);

    await client.query("BEGIN");
    try {
      await client.query(`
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
        GRANT recovery_app TO ${quotedAppUser};
      `);
      await client.query("LOCK TABLE public.patients IN ACCESS EXCLUSIVE MODE");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('aqlan.patient_number.write', 0))");
      await client.query(buildPolicySchemaSql());
      await client.query(policyRangeSql);
      await client.query(
        buildDblinkBridgeSql({
          host: authHost,
          port: authPort,
          database: authDb,
          lineage,
          generation,
          sslmode: reserverSslMode,
        }),
      );
      await client.query("SELECT set_config('aqlan.reserver_password', $1, true)", [authPass]);
      await client.query(`
        DO $mapping$
        BEGIN
          EXECUTE format(
            'CREATE USER MAPPING FOR recovery_numbering_bridge SERVER numbering_reservation_ledger OPTIONS (user %L, password %L)',
            '${authUser.replaceAll("'", "''")}',
            current_setting('aqlan.reserver_password')
          );
        END;
        $mapping$;
      `);

      await client.query("SAVEPOINT aqlan_dblink_auth_probe");
      try {
        await client.query("SET LOCAL ROLE recovery_numbering_bridge");
        await client.query(
          `SELECT * FROM numbering_transport.call_ledger($sql$SELECT 'OK'::text, 1::bigint$sql$)`,
        );
        await client.query("RESET ROLE");
        await client.query("RELEASE SAVEPOINT aqlan_dblink_auth_probe");
      } catch (probeErr) {
        await client.query("ROLLBACK TO SAVEPOINT aqlan_dblink_auth_probe");
        await client.query("RESET ROLE");
        if (probeErr && probeErr.code === "2F003" && appIsSuper) {
          await client.query("SELECT set_config('aqlan.reserver_password', $1, true)", [authPass]);
          await client.query(`
            DO $mapping_super$
            BEGIN
              EXECUTE format(
                'CREATE USER MAPPING FOR %I SERVER numbering_reservation_ledger OPTIONS (user %L, password %L)',
                '${appUser.replaceAll("'", "''")}',
                '${authUser.replaceAll("'", "''")}',
                current_setting('aqlan.reserver_password')
              );
            END;
            $mapping_super$;
            ALTER FUNCTION numbering_transport.call_ledger(text) OWNER TO ${quotedAppUser};
            GRANT USAGE ON FOREIGN SERVER numbering_reservation_ledger TO ${quotedAppUser};
            REVOKE ALL ON FUNCTION numbering_transport.call_ledger(text) FROM PUBLIC, recovery_app;
            GRANT EXECUTE ON FUNCTION numbering_transport.call_ledger(text) TO recovery_numbering_bridge;
          `);
          await client.query("SET LOCAL ROLE recovery_numbering_bridge");
          const {
            rows: [verified],
          } = await client.query(`
            SELECT p = 'OK' AND n = 1 AS ok
              FROM numbering_transport.call_ledger(
                $sql$SELECT CASE WHEN session_user = '${authUser.replaceAll("'", "''")}' THEN 'OK' ELSE session_user END::text, 1::bigint$sql$
              )
          `);
          await client.query("RESET ROLE");
          await client.query("RELEASE SAVEPOINT aqlan_dblink_auth_probe");
          if (!verified?.ok) {
            throw new Error("تعذّر التحقق من هوية دور الحجز المستقل عبر الجسر المحلي.");
          }
        } else {
          throw probeErr;
        }
      }

      await client.query(`
        ALTER FUNCTION public.aqlan_managed_canonical_prefix(text) OWNER TO recovery_numbering_bridge;
        GRANT EXECUTE ON FUNCTION public.aqlan_managed_canonical_prefix(text) TO recovery_app, recovery_numbering_bridge;
        GRANT USAGE ON SCHEMA public TO recovery_numbering_bridge;
        GRANT SELECT, INSERT, UPDATE ON public.patients TO recovery_numbering_bridge;
        GRANT SELECT ON public.patient_number_retirements, public.patient_numbering_policy TO recovery_numbering_bridge;
        GRANT SELECT, UPDATE ON SEQUENCE public.patient_number_seq TO recovery_numbering_bridge;
      `);

      const {
        rows: [binding],
      } = await client.query(`
        SELECT chosen.active_prefix,
               chosen.active_first,
               chosen.active_prefix COLLATE "C" = coalesce(p.prefix, 'P')
                 AND chosen.active_first = coalesce(p.first_number, 7000) AS matches
          FROM numbering_bridge.active_choice() chosen
          LEFT JOIN public.patient_numbering_policy p ON p.singleton
      `);
      if (!binding?.matches) {
        if (!syncChoiceFromAuthority) {
          throw Object.assign(new Error("إعدادات الترقيم المحلية تختلف عن اختيار السجل الدائم المستقل."), {
            code: "55000",
          });
        }
        // Verify independent history covers committed local rows BEFORE adopting active_choice()
        // on an older restored snapshot taken prior to switching prefixes/floors.
        const {
          rows: [preCoverage],
        } = await client.query(`
          SELECT
            numbering_bridge.next_available('P') > numbering_bridge.committed_consumed('P') AS p_rows_covered,
            numbering_bridge.next_available(chosen.active_prefix) > numbering_bridge.committed_consumed(chosen.active_prefix) AS active_rows_covered
          FROM numbering_bridge.active_choice() chosen
        `);
        if (!preCoverage?.p_rows_covered || !preCoverage?.active_rows_covered) {
          throw Object.assign(new Error("السجل الدائم المستقل متأخر عن أعلى رقم صادر محليًا عند مزامنة الاختيار."), {
            code: "55000",
          });
        }
        await client.query(
          `INSERT INTO public.patient_numbering_policy (singleton, prefix, first_number)
           VALUES (true, $1, $2::bigint)
           ON CONFLICT (singleton) DO UPDATE SET prefix = EXCLUDED.prefix, first_number = EXCLUDED.first_number`,
          [binding.active_prefix, binding.active_first],
        );
      }

      await client.query(allocatorSql);
      await client.query(`
        ALTER FUNCTION public.aqlan_next_patient_number() OWNER TO recovery_numbering_bridge;
        REVOKE ALL ON FUNCTION public.aqlan_next_patient_number() FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION public.aqlan_next_patient_number() TO recovery_app;
      `);

      const {
        rows: [coverage],
      } = await client.query(`
        SELECT
          numbering_bridge.next_available('P') > numbering_bridge.committed_consumed('P') AS p_rows_covered,
          numbering_bridge.next_available(chosen.active_prefix) > numbering_bridge.committed_consumed(chosen.active_prefix)
            AND (
              chosen.active_prefix = 'P'
              OR numbering_bridge.next_available(chosen.active_prefix) > numbering_bridge.local_consumed(chosen.active_prefix)
            ) AS active_covered,
          chosen.active_prefix AS active_prefix
        FROM numbering_bridge.active_choice() chosen
      `);
      if (!coverage?.p_rows_covered) {
        throw Object.assign(new Error("السجل الدائم المستقل متأخر عن أعلى رقم صادر محليًا لبادئة P."), {
          code: "55000",
        });
      }
      if (!coverage?.active_covered) {
        throw Object.assign(
          new Error(`السجل الدائم المستقل متأخر عن أعلى رقم صادر محليًا للبادئة الفعالة (${coverage?.active_prefix ?? "?"}).`),
          { code: "55000" },
        );
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify({ ok: true, lineage, generation })}\n`);
  } else {
    console.log(`✓ رُبطت قاعدة العيادة بالسجل الدائم المستقل وفُعِّل حارس منع النسخة القديمة (جيل: ${generation}).`);
  }
}

async function runCutoverGeneration(flags) {
  assertNoProductionMarkers(process.env);
  const operatorUrl = String(flags["operator-url"] || process.env.NUMBERING_AUTHORITY_OPERATOR_URL || "").trim();
  const lineage = String(flags.lineage || "").trim();
  const newGeneration = String(flags.generation || "").trim();
  if (!operatorUrl || !LINEAGE_ID_RE.test(lineage) || !LINEAGE_ID_RE.test(newGeneration)) {
    throw new Error("مرّر --operator-url و --lineage و --generation صالحين لتنفيذ التحويل.");
  }

  const previousGeneration = await withClient(operatorUrl, async (client) => {
    const {
      rows: [row],
    } = await client.query("SELECT numbering_authority.switch_generation($1, $2) AS previous", [
      lineage,
      newGeneration,
    ]);
    return row.previous;
  });

  const payload = { ok: true, lineage, previousGeneration, activeGeneration: newGeneration };
  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    console.log(`✓ حُوِّل السجل الدائم المستقل من الجيل (${previousGeneration}) إلى (${newGeneration}) وأُقفل الجيل السابق.`);
  }
}

async function runRollbackClinicBridge(flags) {
  assertNoProductionMarkers(process.env);
  const clinicUrl = String(flags["clinic-url"] || "").trim();
  if (!clinicUrl || !isLoopbackOnlyUrl(clinicUrl)) {
    throw new Error("أمر rollback-clinic-bridge مخصّص لقواعد الفحص المحلية المعزولة (Loopback فقط).");
  }

  await withClient(clinicUrl, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("LOCK TABLE public.patients IN ACCESS EXCLUSIVE MODE");
      if (flags["force-rehearsal"] !== "true") {
        const {
          rows: [custom],
        } = await client.query(`
          SELECT EXISTS (
            SELECT 1 FROM public.patients
             WHERE pg_catalog.to_regprocedure('public.aqlan_managed_canonical_prefix(text)') IS NOT NULL
               AND public.aqlan_managed_canonical_prefix(patient_number) IS NOT NULL
               AND public.aqlan_managed_canonical_prefix(patient_number) <> 'P'
          ) AS has_custom
        `);
        if (custom?.has_custom) {
          throw Object.assign(
            new Error("يتعذّر التراجع إلى العدّاد القديم بعد إصدار ملفات ببادئة مخصّصة غير P."),
            { code: "55000" },
          );
        }
      }

      const {
        rows: [hasBridge],
      } = await client.query(
        "SELECT pg_catalog.to_regprocedure('numbering_bridge.next_available(text)') IS NOT NULL AS ok",
      );
      if (hasBridge?.ok) {
        const {
          rows: [nextP],
        } = await client.query("SELECT numbering_bridge.next_available('P') AS next_p");
        const highConsumedP = BigInt(nextP.next_p) - 1n;
        if (highConsumedP >= 7000n) {
          await client.query(
            "SELECT pg_catalog.setval('public.patient_number_seq'::regclass, greatest(last_value, $1::bigint), true) FROM public.patient_number_seq",
            [highConsumedP.toString()],
          );
        }
      }

      await client.query(`
        DROP TRIGGER IF EXISTS patient_number_insert_begin ON public.patients;
        DROP TRIGGER IF EXISTS patient_number_guard ON public.patients;
        DROP TRIGGER IF EXISTS patient_number_reconcile_insert ON public.patients;
        DROP TRIGGER IF EXISTS patient_number_insert_end ON public.patients;
        DROP FUNCTION IF EXISTS public.aqlan_next_patient_number();
        DROP FUNCTION IF EXISTS public.aqlan_begin_patient_insert();
        DROP FUNCTION IF EXISTS public.aqlan_guard_patient_number();
        DROP FUNCTION IF EXISTS public.aqlan_reconcile_inserted_patient_number();
        DROP FUNCTION IF EXISTS public.aqlan_managed_canonical_prefix(text);
        DROP TABLE IF EXISTS public.patient_numbering_policy;
        DROP TABLE IF EXISTS public.patient_number_retirements;
        DROP SERVER IF EXISTS numbering_reservation_ledger CASCADE;
        DROP EXTENSION IF EXISTS dblink CASCADE;
        DROP SCHEMA IF EXISTS numbering_bridge CASCADE;
        DROP SCHEMA IF EXISTS numbering_transport CASCADE;
      `);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify({ ok: true, rolledBack: true })}\n`);
  } else {
    console.log("✓ أُعيد مخطط القاعدة المعزولة إلى عقد خط الأساس مع حفظ أعلى موضع للعدّاد P.");
  }
}

function targetIdentity(rawUrl) {
  const parsed = new URL(rawUrl);
  return {
    host: (parsed.hostname || "").toLowerCase(),
    port: parsed.port || "5432",
    database: parsed.pathname.replace(/^\//, ""),
  };
}

function sameDatabaseTarget(a, b) {
  return a.host === b.host && a.port === b.port && a.database === b.database;
}

async function runVerifyPrereqs(flags) {
  const clinicUrl = String(flags["clinic-url"] || process.env.DATABASE_URL || "").trim();
  const authorityUrl = String(
    flags["authority-url"] || process.env.NUMBERING_AUTHORITY_OPERATOR_URL || "",
  ).trim();
  const ownerProofUrl = String(
    flags["owner-proof-url"] || process.env.OWNER_PROOF_REDEEMER_URL || "",
  ).trim();
  const lineage = flags.lineage ? String(flags.lineage).trim() : "";

  if (!clinicUrl || !authorityUrl) {
    throw new Error("مرّر --clinic-url و --authority-url لفحص جاهزية التفعيل (قراءة فقط).");
  }
  if (lineage && !LINEAGE_ID_RE.test(lineage)) {
    throw new Error("معرّف --lineage غير صالح.");
  }

  const clinicId = targetIdentity(clinicUrl);
  const authorityId = targetIdentity(authorityUrl);
  const ownerProofId = ownerProofUrl ? targetIdentity(ownerProofUrl) : null;

  const distinctClinicAndAuthority = !sameDatabaseTarget(clinicId, authorityId);
  const distinctClinicAndOwnerProof = ownerProofId ? !sameDatabaseTarget(clinicId, ownerProofId) : null;

  const clinicFacts = await withClient(clinicUrl, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      const {
        rows: [row],
      } = await client.query(`
        SELECT
          EXISTS (SELECT 1 FROM pg_catalog.pg_available_extensions WHERE name = 'dblink') AS dblink_available,
          pg_catalog.to_regclass('public.patients') IS NOT NULL AS has_patients_table,
          pg_catalog.to_regnamespace('numbering_bridge') IS NOT NULL AS has_bridge,
          (
            SELECT count(*)::int
              FROM pg_catalog.pg_trigger t
             WHERE t.tgrelid = pg_catalog.to_regclass('public.patients')
               AND NOT t.tgisinternal
               AND t.tgname IN (
                 'patient_number_insert_begin',
                 'patient_number_guard',
                 'patient_number_insert_end'
               )
          ) AS fence_triggers_count
      `);
      await client.query("COMMIT");
      return {
        dblinkAvailable: Boolean(row?.dblink_available),
        hasPatientsTable: Boolean(row?.has_patients_table),
        hasBridge: Boolean(row?.has_bridge),
        fenceTriggersCount: Number(row?.fence_triggers_count ?? 0),
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  const authorityFacts = await withClient(authorityUrl, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      const {
        rows: [row],
      } = await client.query(`
        SELECT
          pg_catalog.to_regnamespace('numbering_authority') IS NOT NULL AS authority_schema_present,
          (
            SELECT count(*)::int
              FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          ) AS public_tables_count
      `);
      let lineageSummary = null;
      if (row?.authority_schema_present && lineage) {
        const {
          rows: [summary],
        } = await client.query("SELECT * FROM numbering_authority.lineage_summary($1)", [lineage]);
        lineageSummary = summary ?? null;
      }
      await client.query("COMMIT");
      return {
        authoritySchemaPresent: Boolean(row?.authority_schema_present),
        authorityPublicEmpty: Number(row?.public_tables_count ?? 0) === 0,
        lineagePresent: lineage ? Boolean(lineageSummary) : null,
        lineageSummary,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  const ownerProofFacts = ownerProofUrl
    ? await withClient(ownerProofUrl, async (client) => {
        await client.query("BEGIN READ ONLY");
        try {
          const {
            rows: [row],
          } = await client.query(`
            SELECT
              pg_catalog.to_regnamespace('owner_proof') IS NOT NULL AS owner_proof_schema_present,
              (
                SELECT count(*)::int
                  FROM pg_catalog.pg_class c
                  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
              ) AS public_tables_count
          `);
          await client.query("COMMIT");
          return {
            ownerProofSchemaPresent: Boolean(row?.owner_proof_schema_present),
            ownerProofPublicEmpty: Number(row?.public_tables_count ?? 0) === 0,
          };
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        }
      })
    : null;

  const missingPrereqs = [];
  if (!distinctClinicAndAuthority) missingPrereqs.push("authority_database_not_isolated_from_clinic");
  if (!clinicFacts.hasPatientsTable) missingPrereqs.push("clinic_patients_table_missing");
  if (!clinicFacts.dblinkAvailable) missingPrereqs.push("clinic_postgres_dblink_extension_unavailable");
  if (!authorityFacts.authoritySchemaPresent) missingPrereqs.push("numbering_authority_schema_missing");
  if (!authorityFacts.authorityPublicEmpty) missingPrereqs.push("numbering_authority_public_schema_not_empty");
  if (lineage && !authorityFacts.lineagePresent) missingPrereqs.push("numbering_authority_lineage_missing");
  if (ownerProofUrl) {
    if (!distinctClinicAndOwnerProof) missingPrereqs.push("owner_proof_database_not_isolated_from_clinic");
    if (!ownerProofFacts?.ownerProofSchemaPresent) missingPrereqs.push("owner_proof_schema_missing");
    if (!ownerProofFacts?.ownerProofPublicEmpty) missingPrereqs.push("owner_proof_public_schema_not_empty");
  }

  const report = {
    ok: missingPrereqs.length === 0,
    readyForStagingActivation: missingPrereqs.length === 0,
    missingPrereqs,
    clinic: clinicFacts,
    authority: {
      distinctFromClinic: distinctClinicAndAuthority,
      ...authorityFacts,
    },
    ...(ownerProofFacts && {
      ownerProof: {
        distinctFromClinic: distinctClinicAndOwnerProof,
        ...ownerProofFacts,
      },
    }),
  };

  if (flags.json === "true") {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  console.log(JSON.stringify(report, null, 2));
}

async function runStatus(flags) {
  const operatorUrl = String(flags["operator-url"] || process.env.NUMBERING_AUTHORITY_OPERATOR_URL || "").trim();
  const lineage = String(flags.lineage || "").trim();
  if (!operatorUrl || !LINEAGE_ID_RE.test(lineage)) {
    throw new Error("مرّر --operator-url و --lineage صالحين.");
  }
  const summary = await withClient(operatorUrl, async (client) => {
    const { rows } = await client.query("SELECT * FROM numbering_authority.lineage_summary($1)", [lineage]);
    return rows[0] ?? null;
  });
  process.stdout.write(`${JSON.stringify({ ok: Boolean(summary), lineage, summary })}\n`);
}

function printHelp() {
  console.log(
    [
      "أداة السجل الدائم المستقل لأرقام المرضى والتحويل المعزول",
      "",
      "الأوامر:",
      "  1) تهيئة قاعدة سجل مستقل محلية:",
      "     node scripts/numbering-authority.mjs provision-local --bootstrap-url <url> --lineage <id> --generation <id> [--json]",
      "  2) ربط قاعدة عيادة معزولة بالسجل المستقل وتفعيل حارس منع النسخة القديمة:",
      "     node scripts/numbering-authority.mjs install-clinic-bridge --clinic-url <url> --reserver-url <url> --lineage <id> --generation <id> [--sync-choice-from-authority] [--json]",
      "  3) تحويل الجيل المعتمد وإقفال الجيل السابق ذريًا:",
      "     node scripts/numbering-authority.mjs cutover-generation --operator-url <url> --lineage <id> --generation <newGen> [--json]",
      "  4) التراجع الآمن إلى مخطط خط الأساس على قاعدة معزولة (قبل إصدار بادئات مخصّصة):",
      "     node scripts/numbering-authority.mjs rollback-clinic-bridge --clinic-url <url> [--json]",
      "  5) قراءة ملخص الحالة والأرقام العليا (بلا أسرار):",
      "     node scripts/numbering-authority.mjs status --operator-url <url> --lineage <id>",
      "  6) فحص متطلبات التفعيل في البيئة (قراءة فقط دون تعديل):",
      "     node scripts/numbering-authority.mjs verify-prereqs --clinic-url <url> --authority-url <url> [--owner-proof-url <url>] [--lineage <id>] [--json]",
    ].join("\n"),
  );
}

async function main() {
  const { command, flags } = parseFlags(process.argv.slice(2));
  if (command === "help" || command === "-h" || command === "--help" || flags.help === "true") {
    printHelp();
    return;
  }
  if (command === "provision-local") return runProvisionLocal(flags);
  if (command === "install-clinic-bridge") return runInstallClinicBridge(flags);
  if (command === "cutover-generation") return runCutoverGeneration(flags);
  if (command === "rollback-clinic-bridge") return runRollbackClinicBridge(flags);
  if (command === "status") return runStatus(flags);
  if (command === "verify-prereqs") return runVerifyPrereqs(flags);
  throw new Error(`أمر غير معروف: ${command}. استخدم --help لعرض الأوامر.`);
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    const safeMessage = error instanceof Error ? error.message : "فشل تنفيذ أمر أداة السجل المستقل.";
    console.error(`خطأ: ${safeMessage}`);
    process.exit(1);
  });
}
