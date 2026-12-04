import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, sessionCredentialVersion } from "../../lib/auth";
import { PATIENT_NUMBER_SQL } from "../../lib/document-numbers";
import {
  evaluateOwnerAuthorityForSession,
  redeemOwnerIdentityCode,
  resetOwnerProofPoolForTesting,
} from "../../lib/owner-proof-runtime";
import {
  configurePatientNumbering,
  inspectPatientNumberingReadiness,
  readPatientNumbering,
  reconcilePatientNumberingPolicy,
} from "../../lib/patient-numbering";
import { prepareBackupSql } from "../../lib/restore/sql.mjs";
import { introspectSchema, type SchemaContract } from "../../scripts/schema-introspect";
import { structuralDiffs } from "../../scripts/verify-schema-contract-drift";
import { validatePostgresTestTarget } from "./_safe-target";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OWNER_PROOF_CLI = path.join(ROOT, "scripts", "owner-proof-authority.mjs");
const NUMBERING_CLI = path.join(ROOT, "scripts", "numbering-authority.mjs");

const POLICY_RANGE_SQL = readFileSync(
  new URL("../../lib/restore/experimental-numbering-policy-range.sql", import.meta.url),
  "utf8",
);
const ALLOCATOR_SQL = readFileSync(
  new URL("../../lib/restore/experimental-numbering-allocator.sql", import.meta.url),
  "utf8",
);
const COMMITTED_CONTRACT = JSON.parse(
  readFileSync(new URL("../../schema/current-schema-contract.pg18.json", import.meta.url), "utf8"),
) as SchemaContract;

const B1_IDENTIFIER_RE = /^aqlan_b1_[a-z0-9_]{3,48}$/;

function assertB1Identifier(name: string): string {
  if (!B1_IDENTIFIER_RE.test(name)) {
    throw new Error(`BATCH1_UNSAFE_IDENTIFIER: ${name}`);
  }
  return name;
}

function buildDbUrl(base: URL, dbName: string): string {
  assertB1Identifier(dbName);
  const next = new URL(base.toString());
  next.pathname = `/${dbName}`;
  return next.toString();
}

async function runNodeCliJson(scriptPath: string, args: string[], envOverrides: Record<string, string> = {}) {
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env, ...envOverrides };
  delete cleanEnv.RAILWAY_PROJECT_ID;
  delete cleanEnv.RAILWAY_ENVIRONMENT_ID;
  if (cleanEnv.DATABASE_ENVIRONMENT === "production") {
    cleanEnv.DATABASE_ENVIRONMENT = "test";
  }
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    env: cleanEnv,
  });
  return JSON.parse(stdout.trim());
}

/**
 * Fallback cross-DB sync helper used ONLY when the local PostgreSQL binary does not
 * ship the compiled C `dblink` contrib extension (e.g. WASM PG18 test servers).
 * On CI (`postgres:18-alpine`) and native PG18 installations with `dblink`, this test
 * exercises `scripts/numbering-authority.mjs install-clinic-bridge` over real `dblink`.
 */
async function syncNonDblinkBridgeFromAuthority(
  clinicPool: Pool,
  authorityOperatorPool: Pool,
  lineage: string,
  expectedGeneration: string,
  options: { verifyInstallCoverage?: boolean } = {},
) {
  const {
    rows: [summary],
  } = await authorityOperatorPool.query<{
    admitted_generation: string;
    active_prefix: string;
    active_first: string;
    watermarks: Record<string, { reservedThrough: string; selectedFloor: string }>;
  }>("SELECT * FROM numbering_authority.lineage_summary($1)", [lineage]);

  await clinicPool.query(`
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
  `);

  await clinicPool.query(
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
    await clinicPool.query(
      `INSERT INTO numbering_bridge.external_mirror_watermarks (prefix, reserved_through, selected_floor)
       VALUES ($1, $2::bigint, $3::bigint)
       ON CONFLICT (prefix) DO UPDATE
         SET reserved_through = EXCLUDED.reserved_through,
             selected_floor = EXCLUDED.selected_floor`,
      [prefix, wm.reservedThrough, wm.selectedFloor],
    );
  }

  await clinicPool.query(`
    CREATE OR REPLACE FUNCTION public.patient_numbering_policy_Ensure() RETURNS void
    LANGUAGE sql AS $ens$
      SELECT 1;
    $ens$;
    DROP FUNCTION public.patient_numbering_policy_Ensure();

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
    CREATE OR REPLACE FUNCTION public.aqlan_begin_patient_insert() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $b1$ BEGIN RETURN NULL; END; $b1$;
    DROP TRIGGER IF EXISTS patient_number_insert_begin ON public.patients;
    CREATE TRIGGER patient_number_insert_begin BEFORE INSERT ON public.patients
      FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();

    CREATE OR REPLACE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $b2$ BEGIN RETURN NEW; END; $b2$;
    DROP TRIGGER IF EXISTS patient_number_guard ON public.patients;
    CREATE TRIGGER patient_number_guard BEFORE INSERT OR UPDATE OF patient_number ON public.patients
      FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();

    CREATE OR REPLACE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $b3$ BEGIN RETURN NULL; END; $b3$;
    DROP TRIGGER IF EXISTS patient_number_reconcile_insert ON public.patients;
    CREATE TRIGGER patient_number_reconcile_insert AFTER INSERT ON public.patients
      FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
  `);

  await clinicPool.query(POLICY_RANGE_SQL);
  await clinicPool.query(`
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
      st numbering_bridge.external_mirror_state%ROWTYPE;
      wm numbering_bridge.external_mirror_watermarks%ROWTYPE;
      local_prefix text;
      local_first bigint;
      avail bigint;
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
      IF requested_prefix = 'P' THEN
        effective_consumed := LEAST(last_consumed, numbering_bridge.committed_consumed('P'));
      ELSE
        effective_consumed := last_consumed;
      END IF;
      SELECT * INTO STRICT st FROM numbering_bridge.external_mirror_state WHERE singleton FOR UPDATE;
      IF st.admitted_generation IS DISTINCT FROM st.expected_generation THEN
        RAISE EXCEPTION 'Generation is fenced' USING ERRCODE = '55000';
      END IF;
      IF st.active_prefix COLLATE "C" IS DISTINCT FROM requested_prefix OR st.active_first IS DISTINCT FROM local_first THEN
        RAISE EXCEPTION 'Independent numbering choice differs' USING ERRCODE = '55000';
      END IF;
      SELECT * INTO STRICT wm FROM numbering_bridge.external_mirror_watermarks WHERE prefix = requested_prefix FOR UPDATE;
      IF wm.reserved_through < effective_consumed THEN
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
  await clinicPool.query(ALLOCATOR_SQL);
  await clinicPool.query(`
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

  if (options.verifyInstallCoverage !== false) {
    const {
      rows: [coverage],
    } = await clinicPool.query<{ p_rows_covered: boolean; active_covered: boolean }>(`
      SELECT
        numbering_bridge.next_available('P') > numbering_bridge.committed_consumed('P') AS p_rows_covered,
        numbering_bridge.next_available(chosen.active_prefix) > numbering_bridge.committed_consumed(chosen.active_prefix)
          AND (
            chosen.active_prefix = 'P'
            OR numbering_bridge.next_available(chosen.active_prefix) > numbering_bridge.local_consumed(chosen.active_prefix)
          ) AS active_covered
      FROM numbering_bridge.active_choice() chosen
    `);
    if (!coverage?.p_rows_covered) {
      throw Object.assign(new Error("السجل الدائم المستقل متأخر عن أعلى رقم صادر محليًا لبادئة P."), {
        code: "55000",
      });
    }
    if (!coverage?.active_covered) {
      throw Object.assign(new Error("السجل الدائم المستقل متأخر عن أعلى رقم صادر محليًا للبادئة الفعالة."), {
        code: "55000",
      });
    }
  }
}

describe("Batch 1 (#636) PostgreSQL Integration: Owner Authority, Independent Numbering Authority, Replay, Older-Backup Restore & 23514 Fence", () => {
  const target = validatePostgresTestTarget(process.env, { allowDatabaseUrlFallback: true });
  const runSuffix = `${process.pid}_${randomBytes(3).toString("hex")}`.toLowerCase();

  const ownerAuthDbName = assertB1Identifier(`aqlan_b1_own_${runSuffix}`);
  const numAuthDbName = assertB1Identifier(`aqlan_b1_num_${runSuffix}`);
  const srcClinicDbName = assertB1Identifier(`aqlan_b1_src_${runSuffix}`);
  const dstClinicDbName = assertB1Identifier(`aqlan_b1_dst_${runSuffix}`);
  const rbClinicDbName = assertB1Identifier(`aqlan_b1_rb_${runSuffix}`);

  const issuerRole = assertB1Identifier(`aqlan_b1_iss_${runSuffix}`);
  const redeemerRole = assertB1Identifier(`aqlan_b1_red_${runSuffix}`);
  const operatorRole = assertB1Identifier(`aqlan_b1_op_${runSuffix}`);
  const reserverRole = assertB1Identifier(`aqlan_b1_res_${runSuffix}`);

  const ownerAuthUrl = buildDbUrl(target.testUrl, ownerAuthDbName);
  const numAuthUrl = buildDbUrl(target.testUrl, numAuthDbName);
  const srcClinicUrl = buildDbUrl(target.testUrl, srcClinicDbName);
  const dstClinicUrl = buildDbUrl(target.testUrl, dstClinicDbName);
  const rbClinicUrl = buildDbUrl(target.testUrl, rbClinicDbName);

  const clinicSlug = `aqlan-b1-pg-${runSuffix.replaceAll("_", "-")}`;
  const envSlug = "pg-rehearsal";
  const lineage = `aqlan_b1_lineage_${runSuffix}`;
  const sourceGen = `aqlan_b1_src_gen_${runSuffix}`;
  const targetGen = `aqlan_b1_dst_gen_${runSuffix}`;

  const savedEnv: Record<string, string | undefined> = {};
  let hasDblink = false;
  let ownerProvisioned: { issuerUrl: string; redeemerUrl: string };
  let numProvisioned: { operatorUrl: string; reserverUrl: string };

  beforeAll(async () => {
    for (const k of [
      "DATABASE_URL",
      "USE_LOCAL_DB",
      "SKIP_SEED",
      "OWNER_PROOF_REDEEMER_URL",
      "OWNER_PROOF_CLINIC",
      "OWNER_PROOF_ENVIRONMENT",
      "SESSION_SECRET",
    ]) {
      savedEnv[k] = process.env[k];
    }
    if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
      process.env.SESSION_SECRET = randomBytes(48).toString("hex");
    }

    const maint = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
    await maint.connect();
    try {
      for (const dbName of [ownerAuthDbName, numAuthDbName, srcClinicDbName, dstClinicDbName, rbClinicDbName]) {
        await maint.query(`CREATE DATABASE "${dbName}"`);
      }
    } finally {
      await maint.end();
    }

    ownerProvisioned = await runNodeCliJson(OWNER_PROOF_CLI, [
      "provision-local",
      "--bootstrap-url",
      ownerAuthUrl,
      "--issuer-role",
      issuerRole,
      "--redeemer-role",
      redeemerRole,
      "--json",
    ]);
    expect(ownerProvisioned).toMatchObject({ ok: true });

    numProvisioned = await runNodeCliJson(NUMBERING_CLI, [
      "provision-local",
      "--bootstrap-url",
      numAuthUrl,
      "--lineage",
      lineage,
      "--generation",
      sourceGen,
      "--operator-role",
      operatorRole,
      "--reserver-role",
      reserverRole,
      "--json",
    ]);
    expect(numProvisioned).toMatchObject({ ok: true, lineage, generation: sourceGen });
  });

  afterAll(async () => {
    await resetOwnerProofPoolForTesting();
    const dbMod = await import("../../lib/db");
    await dbMod.resetPoolForTesting();

    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    const maint = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
    await maint.connect();
    try {
      for (const dbName of [ownerAuthDbName, numAuthDbName, srcClinicDbName, dstClinicDbName, rbClinicDbName]) {
        await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      }
      for (const roleName of [issuerRole, redeemerRole, operatorRole, reserverRole]) {
        await maint.query(`DROP ROLE IF EXISTS "${roleName}"`).catch(() => {});
      }
    } finally {
      await maint.end();
    }
  });

  it("enforces least-privilege role separation (42501) in both independent authority databases", async () => {
    const redClient = new Client({ connectionString: ownerProvisioned.redeemerUrl, ssl: false });
    await redClient.connect();
    try {
      await expect(redClient.query("SELECT * FROM owner_proof.scopes")).rejects.toMatchObject({ code: "42501" });
      await expect(
        redClient.query("SELECT owner_proof.issue('c', 'e', 1, 'v', decode('00', 'hex'), 60)"),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await redClient.end();
    }

    const resClient = new Client({ connectionString: numProvisioned.reserverUrl, ssl: false });
    await resClient.connect();
    try {
      await expect(resClient.query("SELECT * FROM numbering_authority.numbering_watermarks")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        resClient.query("SELECT numbering_authority.switch_generation($1, $2)", [lineage, targetGen]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await resClient.end();
    }

    const opClient = new Client({ connectionString: numProvisioned.operatorUrl, ssl: false });
    await opClient.connect();
    try {
      await expect(
        opClient.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'P', 7000, 7000, 7001)",
          [lineage, sourceGen],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await opClient.end();
    }
  });

  it("accepts 2-character PostgreSQL role names (such as `ci` / `b1` / `b2`) end-to-end on real PostgreSQL 18", async () => {
    const shortDbName = assertB1Identifier(`aqlan_b1_sh_${runSuffix}`);
    const shortDbUrl = buildDbUrl(target.testUrl, shortDbName);
    const candidates = ["b1", "b2", "q1", "q2", "z1", "z2", "x1", "x2"];
    const maint = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
    await maint.connect();
    let shortOp = "";
    let shortRes = "";
    try {
      await maint.query(`CREATE DATABASE "${shortDbName}"`);
      const bootstrapCheck = new Client({ connectionString: shortDbUrl, ssl: false });
      await bootstrapCheck.connect();
      try {
        const { rows: taken } = await bootstrapCheck.query<{ rolname: string }>(
          "SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1::text[])",
          [candidates],
        );
        const takenSet = new Set(taken.map((r) => r.rolname));
        const available = candidates.filter((c) => !takenSet.has(c));
        expect(available.length).toBeGreaterThanOrEqual(2);
        [shortOp, shortRes] = available;
      } finally {
        await bootstrapCheck.end();
      }

      const shortLineage = `aqlan_b1_short_lin_${runSuffix}`;
      const shortGen = `aqlan_b1_short_gen_${runSuffix}`;
      const provisionedShort = await runNodeCliJson(NUMBERING_CLI, [
        "provision-local",
        "--bootstrap-url",
        shortDbUrl,
        "--lineage",
        shortLineage,
        "--generation",
        shortGen,
        "--operator-role",
        shortOp,
        "--reserver-role",
        shortRes,
        "--json",
      ]);
      expect(provisionedShort).toMatchObject({
        ok: true,
        operatorRole: shortOp,
        reserverRole: shortRes,
      });

      const statusShort = await runNodeCliJson(NUMBERING_CLI, [
        "status",
        "--operator-url",
        provisionedShort.operatorUrl,
        "--lineage",
        shortLineage,
      ]);
      expect(statusShort).toMatchObject({ ok: true, lineage: shortLineage });
    } finally {
      await maint.query(`DROP DATABASE IF EXISTS "${shortDbName}" WITH (FORCE)`).catch(() => {});
      if (shortOp) await maint.query(`DROP ROLE IF EXISTS "${shortOp}"`).catch(() => {});
      if (shortRes) await maint.query(`DROP ROLE IF EXISTS "${shortRes}"`).catch(() => {});
      await maint.end();
    }
  });

  it("completes verified Owner binding, BRW+7000 selection, concurrency, replay, older-backup restore, and 23514 legacy writer fencing across isolated aqlan_b1_* databases", async () => {
    process.env.USE_LOCAL_DB = "false";
    process.env.SKIP_SEED = "true";
    process.env.DATABASE_URL = srcClinicUrl;
    process.env.OWNER_PROOF_REDEEMER_URL = ownerProvisioned.redeemerUrl;
    process.env.OWNER_PROOF_CLINIC = clinicSlug;
    process.env.OWNER_PROOF_ENVIRONMENT = envSlug;

    const db = await import("../../lib/db");
    await db.resetPoolForTesting();
    await db.ensureSchema();

    const srcPool = new Pool({ connectionString: srcClinicUrl, ssl: false, max: 6 });
    const numOpPool = new Pool({ connectionString: numProvisioned.operatorUrl, ssl: false, max: 2 });
    const numResPool = new Pool({ connectionString: numProvisioned.reserverUrl, ssl: false, max: 4 });

    try {
      // 1. Default clinic DB has numbering strictly locked before cutover!
      expect(await inspectPatientNumberingReadiness(srcPool)).toMatchObject({
        ready: false,
        code: "numbering_policy_unprovisioned",
      });

      const [adminHash, ownerHash] = await Promise.all([
        hashPassword("FirstAdmin#PgB1"),
        hashPassword("DrAqlan#PgOwnerB1"),
      ]);
      const { rows: users } = await srcPool.query<{ id: number; username: string; password_hash: string }>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ('first.admin', 'المدير الأول', $1, 'admin'),
                ('dr.aqlan', 'د. عقلان الكامل', $2, 'admin')
         RETURNING id, username, password_hash`,
        [adminHash, ownerHash],
      );
      const firstAdmin = users[0];
      const drAqlan = users[1];

      // Seed historical patient P-00045 + invoice + receipt + voucher
      const {
        rows: [p45],
      } = await srcPool.query<{ id: number; patient_number: string }>(
        "INSERT INTO patients (patient_number, full_name, phone) VALUES ('P-00045', 'مريض قديم ٤٥', '770000045') RETURNING id, patient_number",
      );
      const inv = await db.createInvoice({
        patientId: p45.id,
        baseCurrency: "YER",
        discountMinor: 0,
        note: "فاتورة قديمة",
        createdBy: "dr.aqlan",
        items: [{ serviceId: null, doctorId: null, description: "فحص", quantity: 1, unitPriceMinor: 15000 }],
      });
      if (!inv) throw new Error("Expected invoice");
      await db.openShift({ openedBy: "dr.aqlan", opening: { YER: 0, SAR: 0, USD: 0 } });
      const pay = await db.recordPayment({
        patientId: p45.id,
        invoiceId: inv.id,
        kind: "payment",
        amountMinor: 5000,
        currency: "YER",
        baseCurrency: "YER",
        exchangeRate: 1,
        method: "cash",
        note: "قبض قديم",
        createdBy: "dr.aqlan",
      });
      const exp = await db.recordExpense({
        category: "other",
        partyId: null,
        payeeText: "مصروف قديم",
        amountMinor: 1000,
        currency: "YER",
        baseCurrency: "YER",
        exchangeRate: 1,
        payableId: null,
        note: "صرف قديم",
        createdBy: "dr.aqlan",
      });

      // 2. Issue one-time Owner Proof code via CLI and bind dr.aqlan (#2)
      const drSession = {
        userId: drAqlan.id,
        username: drAqlan.username,
        role: "admin",
        partyId: null,
        expiresAt: Date.now() + 300_000,
        credentialVersion: sessionCredentialVersion(drAqlan.password_hash),
      };
      const firstAdminSession = {
        userId: firstAdmin.id,
        username: firstAdmin.username,
        role: "admin",
        partyId: null,
        expiresAt: Date.now() + 300_000,
        credentialVersion: sessionCredentialVersion(firstAdmin.password_hash),
      };

      const targetDesc = `aqlan-owner-target:v1:${clinicSlug}:${envSlug}:${drAqlan.id}:${drSession.credentialVersion}`;
      const issued = await runNodeCliJson(OWNER_PROOF_CLI, [
        "issue",
        "--target",
        targetDesc,
        "--ttl",
        "60",
        "--json",
      ], {
        OWNER_PROOF_ISSUER_URL: ownerProvisioned.issuerUrl,
      });
      expect(issued.code).toMatch(/^[0-9a-f]{64}$/);

      // Non-target admin cannot redeem Dr. Aqlan's code
      expect(await redeemOwnerIdentityCode(firstAdminSession, issued.code)).toMatchObject({
        ok: false,
        status: 403,
      });

      // Dr. Aqlan redeems and becomes the sole verified Owner
      expect(await redeemOwnerIdentityCode(drSession, issued.code)).toMatchObject({
        ok: true,
        status: 200,
      });
      expect((await evaluateOwnerAuthorityForSession(drSession)).kind).toBe("verified_owner");
      expect((await evaluateOwnerAuthorityForSession(firstAdminSession)).kind).toBe("unverified");

      // 3. Install clinic bridge (real dblink on native PG18; verified fallback when dblink C extension is absent)
      const {
        rows: [ext],
      } = await srcPool.query<{ has_dblink: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'dblink') AS has_dblink",
      );
      hasDblink = ext.has_dblink;

      if (hasDblink) {
        const installed = await runNodeCliJson(NUMBERING_CLI, [
          "install-clinic-bridge",
          "--clinic-url",
          srcClinicUrl,
          "--reserver-url",
          numProvisioned.reserverUrl,
          "--lineage",
          lineage,
          "--generation",
          sourceGen,
          "--json",
        ]);
        expect(installed).toMatchObject({ ok: true, lineage, generation: sourceGen });
      } else {
        await expect(
          runNodeCliJson(NUMBERING_CLI, [
            "install-clinic-bridge",
            "--clinic-url",
            srcClinicUrl,
            "--reserver-url",
            numProvisioned.reserverUrl,
            "--lineage",
            lineage,
            "--generation",
            sourceGen,
            "--json",
          ]),
        ).rejects.toThrow(/dblink/);
        await syncNonDblinkBridgeFromAuthority(srcPool, numOpPool, lineage, sourceGen);
      }

      expect(await inspectPatientNumberingReadiness(srcPool)).toMatchObject({ ready: true });

      // 4. Verified Owner configures BRW + 7000; historical IDs remain 100% untouched!
      const cfgClient = await srcPool.connect();
      let configured;
      try {
        await cfgClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        configured = await configurePatientNumbering(
          cfgClient,
          { prefix: "BRW", firstNumber: "7000", requestId: randomUUID() },
          { userId: drAqlan.id, username: drAqlan.username, role: "admin" },
        );
        await cfgClient.query("COMMIT");
      } catch (err) {
        await cfgClient.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        cfgClient.release();
      }
      expect(configured).toEqual({ prefix: "BRW", nextNumber: "7000", perPrefix: true });
      if (!hasDblink) {
        await numResPool.query("SELECT * FROM numbering_authority.select_prefix($1, $2, 'BRW', 7000)", [
          lineage,
          sourceGen,
        ]);
      }

      expect(
        (await srcPool.query("SELECT patient_number FROM patients WHERE id = $1", [p45.id])).rows[0].patient_number,
      ).toBe("P-00045");
      expect((await srcPool.query("SELECT invoice_number FROM invoices WHERE id = $1", [inv.id])).rows[0].invoice_number).toBe(
        inv.invoiceNumber,
      );
      expect(
        (await srcPool.query("SELECT receipt_number FROM payments WHERE id = $1", [pay.payment!.id])).rows[0]
          .receipt_number,
      ).toBe(pay.payment!.receiptNumber);
      expect(
        (await srcPool.query("SELECT voucher_number FROM expenses WHERE id = $1", [exp.expense!.id])).rows[0]
          .voucher_number,
      ).toBe(exp.expense!.voucherNumber);

      // 5. Prove old application binary SQL (`456747b3`) is rejected with 23514!
      await expect(
        srcPool.query(
          `INSERT INTO patients (patient_number, full_name, phone) VALUES (${PATIENT_NUMBER_SQL}, 'مريض قديم التوقيع', '778000001')`,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        srcPool.query(
          "INSERT INTO patients (patient_number, full_name, phone) VALUES ('P-' || lpad(nextval('patient_number_seq')::text, 5, '0'), 'مريض مباشر', '778000002')",
        ),
      ).rejects.toMatchObject({ code: "23514" });

      // 6. Issue BRW-07000 with idempotent requestId replay after lost response, plus concurrent BRW-07001..BRW-07004!
      const replayReqKey = `register:${randomUUID()}`;
      const regInput = {
        fullName: "مريض إعادة المحاولة بعد ضياع الرد",
        phone: "771117000",
        altPhone: null,
        gender: "male" as const,
        birthYear: 1993,
        address: null,
        medicalAlert: null,
        note: null,
      };
      const firstAttempt = await db.createPatientWithDuplicateReview(regInput, false, {
        actor: "dr.aqlan",
        actorId: drAqlan.id,
        actorRole: "admin",
        key: replayReqKey,
      });
      expect(firstAttempt.ok).toBe(true);
      if (!firstAttempt.ok) throw new Error("Registration failed");
      expect(firstAttempt.patient.patientNumber).toBe("BRW-07000");
      if (!hasDblink) {
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'BRW', 7000, 0, 7000)",
          [lineage, sourceGen],
        );
      }

      const replayedAttempt = await db.createPatientWithDuplicateReview(regInput, false, {
        actor: "dr.aqlan",
        actorId: drAqlan.id,
        actorRole: "admin",
        key: replayReqKey,
      });
      expect(replayedAttempt).toEqual({
        ...firstAttempt,
        replayed: true,
      });

      const distinctNames = [
        "خالد منصور الحميري",
        "سارة عبدالله الشرعبي",
        "يوسف نبيل الأصبحي",
        "هدى فؤاد المقطري",
      ];
      const concurrentBatch = await Promise.all(
        distinctNames.map((fullName, idx) =>
          db.createPatientWithDuplicateReview(
            {
              fullName,
              phone: `77111700${idx + 1}`,
              altPhone: null,
              gender: "female",
              birthYear: 1995,
              address: null,
              medicalAlert: null,
              note: null,
            },
            false,
            {
              actor: "dr.aqlan",
              actorId: drAqlan.id,
              actorRole: "admin",
              key: `register:${randomUUID()}`,
            },
          ),
        ),
      );
      const concurrentNumbers = concurrentBatch
        .map((r) => {
          if (!r.ok) throw new Error("Concurrent registration failed");
          return r.patient.patientNumber;
        })
        .sort();
      expect(concurrentNumbers).toEqual(["BRW-07001", "BRW-07002", "BRW-07003", "BRW-07004"]);
      if (!hasDblink) {
        for (let n = 7001n; n <= 7004n; n += 1n) {
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'BRW', 7000, $3::bigint, $4::bigint)",
            [lineage, sourceGen, (n - 1n).toString(), n.toString()],
          );
        }
      }

      // 7. Take backup snapshot at BRW-07004, then issue BRW-07005 and BRW-07006 AFTER backup!
      let backupAt7004 = "";
      for await (const line of db.backupSqlLines()) {
        backupAt7004 += line;
      }

      const post1 = await db.createPatient({
        fullName: "مريض بعد النسخة ١",
        phone: "771117005",
        altPhone: null,
        gender: "male",
        birthYear: 1990,
        address: null,
        medicalAlert: null,
        note: null,
      });
      const post2 = await db.createPatient({
        fullName: "مريض بعد النسخة ٢",
        phone: "771117006",
        altPhone: null,
        gender: "female",
        birthYear: 1991,
        address: null,
        medicalAlert: null,
        note: null,
      });
      expect(post1.patientNumber).toBe("BRW-07005");
      expect(post2.patientNumber).toBe("BRW-07006");
      if (!hasDblink) {
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'BRW', 7000, 7004, 7005)",
          [lineage, sourceGen],
        );
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'BRW', 7000, 7005, 7006)",
          [lineage, sourceGen],
        );
      }

      // 8. Cutover generation to `targetGen` via CLI -> fence `sourceGen`!
      const cutoverOut = await runNodeCliJson(NUMBERING_CLI, [
        "cutover-generation",
        "--operator-url",
        numProvisioned.operatorUrl,
        "--lineage",
        lineage,
        "--generation",
        targetGen,
        "--json",
      ]);
      expect(cutoverOut).toMatchObject({
        ok: true,
        previousGeneration: sourceGen,
        activeGeneration: targetGen,
      });
      if (!hasDblink) {
        await syncNonDblinkBridgeFromAuthority(srcPool, numOpPool, lineage, sourceGen, {
          verifyInstallCoverage: false,
        });
      }

      // Old generation is immediately fenced (55000) and CANNOT issue BRW-07007!
      await expect(
        db.createPatient({
          fullName: "مرفوض من الجيل القديم",
          phone: "771119999",
          altPhone: null,
          gender: "unknown",
          birthYear: null,
          address: null,
          medicalAlert: null,
          note: null,
        }),
      ).rejects.toMatchObject({ code: "55000" });

      // 9. Restore older backup (at BRW-07004) onto fresh `dstClinicDbName`, connect `targetGen`, and prove next patient is BRW-07007!
      process.env.DATABASE_URL = dstClinicUrl;
      await db.resetPoolForTesting();
      await db.ensureSchema();

      const dstPool = new Pool({ connectionString: dstClinicUrl, ssl: false, max: 4 });
      try {
        await dstPool.query(`
          DO $r$ BEGIN
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'recovery_app') THEN
              CREATE ROLE recovery_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
            END IF;
          END; $r$;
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
          CREATE TRIGGER patient_number_insert_begin BEFORE INSERT ON public.patients FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();
          CREATE OR REPLACE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f2$ BEGIN RETURN NEW; END; $f2$;
          CREATE TRIGGER patient_number_guard BEFORE INSERT OR UPDATE OF patient_number ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();
          CREATE OR REPLACE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f3$ BEGIN RETURN NULL; END; $f3$;
          CREATE TRIGGER patient_number_reconcile_insert AFTER INSERT ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
        `);
        await dstPool.query(POLICY_RANGE_SQL);
        await dstPool.query(`BEGIN;\nSET CONSTRAINTS ALL DEFERRED;\n${prepareBackupSql(backupAt7004).dataSql}\nCOMMIT;`);

        // Confirm the two rejected 23514 `nextval` attempts raised `patient_number_seq` to (7001, true)
        // without creating any P-07000/P-07001 row — and `install-clinic-bridge` accepts it cleanly!
        expect(
          (await dstPool.query("SELECT last_value::text, is_called FROM public.patient_number_seq")).rows[0],
        ).toEqual({ last_value: "7001", is_called: true });

        if (hasDblink) {
          await runNodeCliJson(NUMBERING_CLI, [
            "install-clinic-bridge",
            "--clinic-url",
            dstClinicUrl,
            "--reserver-url",
            numProvisioned.reserverUrl,
            "--lineage",
            lineage,
            "--generation",
            targetGen,
            "--json",
          ]);
        } else {
          await syncNonDblinkBridgeFromAuthority(dstPool, numOpPool, lineage, targetGen);
        }

        expect(await readPatientNumbering(dstPool)).toEqual({
          prefix: "BRW",
          nextNumber: "7007",
          perPrefix: true,
        });

        const afterRestore = await db.createPatient({
          fullName: "أول مريض على النسخة المستعادة",
          phone: "771117007",
          altPhone: null,
          gender: "male",
          birthYear: 1988,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(afterRestore.patientNumber).toBe("BRW-07007");
        if (!hasDblink) {
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'BRW', 7000, 7004, 7007)",
            [lineage, targetGen],
          );
        }

        // Also prove switching back from `BRW` to `P` after `patient_number_seq` was bumped to (7001, true)
        // reconciles cleanly and issues P-07002 with zero conflict!
        const switchBackClient = await dstPool.connect();
        try {
          await switchBackClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
          await reconcilePatientNumberingPolicy(switchBackClient);
          const switchedToP = await configurePatientNumbering(
            switchBackClient,
            { prefix: "P", firstNumber: "7002", requestId: randomUUID() },
            { userId: drAqlan.id, username: drAqlan.username, role: "admin" },
          );
          expect(switchedToP).toEqual({ prefix: "P", nextNumber: "7002", perPrefix: true });
          await switchBackClient.query("COMMIT");
        } catch (err) {
          await switchBackClient.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          switchBackClient.release();
        }
        if (!hasDblink) {
          await numResPool.query("SELECT * FROM numbering_authority.select_prefix($1, $2, 'P', 7002)", [
            lineage,
            targetGen,
          ]);
        }

        const resumedP = await db.createPatient({
          fullName: "مريض العودة إلى البادئة P بعد ارتفاع العداد",
          phone: "771117008",
          altPhone: null,
          gender: "female",
          birthYear: 1994,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(resumedP.patientNumber).toBe("P-07002");
        if (!hasDblink) {
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'P', 7002, 45, 7002)",
            [lineage, targetGen],
          );
        }

        // Rollback CLI still refuses rollback because historical custom BRW-* rows exist!
        await expect(
          runNodeCliJson(NUMBERING_CLI, ["rollback-clinic-bridge", "--clinic-url", dstClinicUrl, "--json"]),
        ).rejects.toThrow();
      } finally {
        await dstPool.end();
      }

      // 10. Verify rollback CLI restores 100% baseline schema contract on an isolated P-only DB!
      process.env.DATABASE_URL = rbClinicUrl;
      await db.resetPoolForTesting();
      await db.ensureSchema();
      const rbPool = new Pool({ connectionString: rbClinicUrl, ssl: false, max: 2 });
      try {
        const rbLineage = `aqlan_b1_rb_lin_${runSuffix}`;
        const rbGen = `aqlan_b1_rb_gen_${runSuffix}`;
        await numOpPool.query("SELECT numbering_authority.enroll_lineage($1, $2, 7000, 7000, true)", [
          rbLineage,
          rbGen,
        ]);
        if (hasDblink) {
          await runNodeCliJson(NUMBERING_CLI, [
            "install-clinic-bridge",
            "--clinic-url",
            rbClinicUrl,
            "--reserver-url",
            numProvisioned.reserverUrl,
            "--lineage",
            rbLineage,
            "--generation",
            rbGen,
            "--json",
          ]);
        } else {
          await syncNonDblinkBridgeFromAuthority(rbPool, numOpPool, rbLineage, rbGen);
        }
        const pIssued = await db.createPatient({
          fullName: "مريض P قبل التراجع",
          phone: "779997001",
          altPhone: null,
          gender: "male",
          birthYear: 1990,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(pIssued.patientNumber).toBe("P-07001");
        if (!hasDblink) {
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'P', 7000, 7000, 7001)",
            [rbLineage, rbGen],
          );
        }

        const rolledBack = await runNodeCliJson(NUMBERING_CLI, [
          "rollback-clinic-bridge",
          "--clinic-url",
          rbClinicUrl,
          "--json",
        ]);
        expect(rolledBack).toEqual({ ok: true, rolledBack: true });

        const freshContract = await introspectSchema(rbPool);
        expect(structuralDiffs(COMMITTED_CONTRACT, freshContract)).toEqual([]);

        const pNext = await db.createPatient({
          fullName: "مريض P بعد التراجع",
          phone: "779997002",
          altPhone: null,
          gender: "female",
          birthYear: 1992,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(pNext.patientNumber).toBe("P-07002");
      } finally {
        await rbPool.end();
      }

      // 11. Prove (a) unbacked `patient_number_seq` = (7000, true) is accepted when `next_available('P') = 7000`,
      // while (b) an actual `P-07000` row in `patients` OR `patient_number_retirements` is strictly rejected (55000)!
      const lagDbName = assertB1Identifier(`aqlan_b1_lag_${runSuffix}`);
      const lagClinicUrl = buildDbUrl(target.testUrl, lagDbName);
      const maintLag = new Client({ connectionString: target.maintenanceUrl.toString(), ssl: false });
      await maintLag.connect();
      try {
        await maintLag.query(`CREATE DATABASE "${lagDbName}"`);
        process.env.DATABASE_URL = lagClinicUrl;
        await db.resetPoolForTesting();
        await db.ensureSchema();

        const lagPool = new Pool({ connectionString: lagClinicUrl, ssl: false, max: 2 });
        try {
          const lagLineage = `aqlan_b1_lag_lin_${runSuffix}`;
          const lagGen = `aqlan_b1_lag_gen_${runSuffix}`;
          // `reserved_through = 6999, selected_floor = 7000` => `next_available('P') = 7000`
          await numOpPool.query("SELECT numbering_authority.enroll_lineage($1, $2, 6999, 7000, true)", [
            lagLineage,
            lagGen,
          ]);

          // (a) Simulate a rolled-back `nextval('patient_number_seq')` bumping sequence to (7000, true) with NO P-07000 row!
          await lagPool.query("SELECT nextval('public.patient_number_seq')");
          expect(
            (await lagPool.query("SELECT last_value::text, is_called FROM public.patient_number_seq")).rows[0],
          ).toEqual({ last_value: "7000", is_called: true });

          const installLagBridge = async () => {
            if (hasDblink) {
              return runNodeCliJson(NUMBERING_CLI, [
                "install-clinic-bridge",
                "--clinic-url",
                lagClinicUrl,
                "--reserver-url",
                numProvisioned.reserverUrl,
                "--lineage",
                lagLineage,
                "--generation",
                lagGen,
                "--json",
              ]);
            }
            return syncNonDblinkBridgeFromAuthority(lagPool, numOpPool, lagLineage, lagGen);
          };

          await installLagBridge();
          await runNodeCliJson(NUMBERING_CLI, ["rollback-clinic-bridge", "--clinic-url", lagClinicUrl, "--json"]);

          // (b1) Actual committed `P-07000` row in `public.patients` while `next_available('P') = 7000` MUST fail closed!
          await lagPool.query(
            "INSERT INTO public.patients (patient_number, full_name, phone) VALUES ('P-07000', 'مريض فعلي يسبق السلطة', '776667000')",
          );
          await expect(installLagBridge()).rejects.toThrow(/متأخر عن أعلى رقم صادر محليًا لبادئة P/);

          // (b2) Retired `P-07000` row in `public.patient_number_retirements` while `next_available('P') = 7000` MUST also fail closed!
          await lagPool.query("DELETE FROM public.patients WHERE patient_number = 'P-07000'");
          await lagPool.query(
            `CREATE TABLE IF NOT EXISTS public.patient_number_retirements (
               patient_number text PRIMARY KEY,
               patient_id integer,
               retired_at timestamptz NOT NULL DEFAULT now()
             );
             INSERT INTO public.patient_number_retirements (patient_number) VALUES ('P-07000');`,
          );
          await expect(installLagBridge()).rejects.toThrow(/متأخر عن أعلى رقم صادر محليًا لبادئة P/);
        } finally {
          await lagPool.end();
        }
      } finally {
        try {
          await db.resetPoolForTesting();
          // The pg pool can resolve end() before its backend has fully exited.
          // A normal DROP waits for departing sessions; FORCE can instead deliver
          // 57P01 to an idle client and make the entire Vitest run fail asynchronously.
          // Do not suppress cleanup failures: a genuinely leaked session must fail CI.
          await maintLag.query(`DROP DATABASE IF EXISTS "${lagDbName}"`);
        } finally {
          await maintLag.end();
        }
      }
    } finally {
      await Promise.all([srcPool.end(), numOpPool.end(), numResPool.end()]);
    }
  });
});
