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
} from "../../lib/patient-numbering";
import { prepareBackupSql } from "../../lib/restore/sql.mjs";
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

const SAFE_ID_RE = /^aqlan_a1200_[a-z0-9_]{3,48}$/;

function assertSafeId(name: string): string {
  if (!SAFE_ID_RE.test(name)) {
    throw new Error(`UNSAFE_A1200_IDENTIFIER: ${name}`);
  }
  return name;
}

function buildDbUrl(base: URL, dbName: string): string {
  assertSafeId(dbName);
  const next = new URL(base.toString());
  next.pathname = `/${dbName}`;
  return next.toString();
}

async function runNodeCliJson(
  scriptPath: string,
  args: string[],
  envOverrides: Record<string, string> = {},
) {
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
 * Fallback cross-DB sync used ONLY when running on test binaries without the compiled
 * C `dblink` extension. Real PostgreSQL 18 integration exercises `install-clinic-bridge`
 * directly over `dblink`.
 */
async function syncNonDblinkBridge(
  clinicPool: Pool,
  authorityOperatorPool: Pool,
  lineage: string,
  expectedGeneration: string,
  options: { syncChoiceFromAuthority?: boolean } = {},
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

  if (options.syncChoiceFromAuthority) {
    await clinicPool.query(
      `INSERT INTO public.patient_numbering_policy (singleton, prefix, first_number)
       VALUES (true, $1, $2::bigint)
       ON CONFLICT (singleton) DO UPDATE SET prefix = EXCLUDED.prefix, first_number = EXCLUDED.first_number`,
      [summary.active_prefix, String(summary.active_first)],
    );
  }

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
}

function buildPreRestoreShimSql(): string {
  return `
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
    DROP TRIGGER IF EXISTS patient_number_insert_begin ON public.patients;
    CREATE TRIGGER patient_number_insert_begin BEFORE INSERT ON public.patients FOR EACH STATEMENT EXECUTE FUNCTION public.aqlan_begin_patient_insert();
    CREATE OR REPLACE FUNCTION public.aqlan_guard_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f2$ BEGIN RETURN NEW; END; $f2$;
    DROP TRIGGER IF EXISTS patient_number_guard ON public.patients;
    CREATE TRIGGER patient_number_guard BEFORE INSERT OR UPDATE OF patient_number ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_guard_patient_number();
    CREATE OR REPLACE FUNCTION public.aqlan_reconcile_inserted_patient_number() RETURNS trigger LANGUAGE plpgsql AS $f3$ BEGIN RETURN NULL; END; $f3$;
    DROP TRIGGER IF EXISTS patient_number_reconcile_insert ON public.patients;
    CREATE TRIGGER patient_number_reconcile_insert AFTER INSERT ON public.patients FOR EACH ROW EXECUTE FUNCTION public.aqlan_reconcile_inserted_patient_number();
  `;
}

describe("Numbering Activation Closure Rehearsal (Owner Binding + External Watermark + A-01200 + Restore Cutover)", () => {
  const target = validatePostgresTestTarget(process.env, { allowDatabaseUrlFallback: true });
  const runSuffix = `${process.pid}_${randomBytes(3).toString("hex")}`.toLowerCase();

  const ownerAuthDb = assertSafeId(`aqlan_a1200_own_${runSuffix}`);
  const numAuthDb = assertSafeId(`aqlan_a1200_num_${runSuffix}`);
  const srcClinicDb = assertSafeId(`aqlan_a1200_src_${runSuffix}`);
  const dstAfterDb = assertSafeId(`aqlan_a1200_dst1_${runSuffix}`);
  const dstBeforeDb = assertSafeId(`aqlan_a1200_dst2_${runSuffix}`);

  const issuerRole = assertSafeId(`aqlan_a1200_iss_${runSuffix}`);
  const redeemerRole = assertSafeId(`aqlan_a1200_red_${runSuffix}`);
  const operatorRole = assertSafeId(`aqlan_a1200_op_${runSuffix}`);
  const reserverRole = assertSafeId(`aqlan_a1200_res_${runSuffix}`);

  const ownerAuthUrl = buildDbUrl(target.testUrl, ownerAuthDb);
  const numAuthUrl = buildDbUrl(target.testUrl, numAuthDb);
  const srcClinicUrl = buildDbUrl(target.testUrl, srcClinicDb);
  const dstAfterUrl = buildDbUrl(target.testUrl, dstAfterDb);
  const dstBeforeUrl = buildDbUrl(target.testUrl, dstBeforeDb);

  const clinicSlug = `aqlan-a1200-pg-${runSuffix.replaceAll("_", "-")}`;
  const envSlug = "a1200-rehearsal";
  const lineage = `aqlan_a1200_lin_${runSuffix}`;
  const gen1 = `aqlan_a1200_gen1_${runSuffix}`;
  const gen2 = `aqlan_a1200_gen2_${runSuffix}`;
  const gen3 = `aqlan_a1200_gen3_${runSuffix}`;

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
      for (const dbName of [ownerAuthDb, numAuthDb, srcClinicDb, dstAfterDb, dstBeforeDb]) {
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

    numProvisioned = await runNodeCliJson(NUMBERING_CLI, [
      "provision-local",
      "--bootstrap-url",
      numAuthUrl,
      "--lineage",
      lineage,
      "--generation",
      gen1,
      "--initial-p-watermark",
      "7000",
      "--first-number",
      "7000",
      "--operator-role",
      operatorRole,
      "--reserver-role",
      reserverRole,
      "--json",
    ]);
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
      for (const dbName of [ownerAuthDb, numAuthDb, srcClinicDb, dstAfterDb, dstBeforeDb]) {
        await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      }
      for (const roleName of [issuerRole, redeemerRole, operatorRole, reserverRole]) {
        await maint.query(`DROP ROLE IF EXISTS "${roleName}"`).catch(() => {});
      }
    } finally {
      await maint.end();
    }
  });

  it("closes Owner binding (existing account), old-binary/old-generation transition fencing, A-01200 issuance, P- preservation, and older-backup restore resumption at A-01204+", async () => {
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
      const [adminHash, ownerHash] = await Promise.all([
        hashPassword("FirstAdmin#A1200"),
        hashPassword("DrAqlan#A1200Owner"),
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

      // Seed historical P- patients + financial records before numbering change
      const historicalNumbers = ["P-00045", "P-06999", "P-07000"] as const;
      const insertedHistIds: number[] = [];
      for (let i = 0; i < historicalNumbers.length; i += 1) {
        const {
          rows: [row],
        } = await srcPool.query<{ id: number }>(
          "INSERT INTO patients (patient_number, full_name, phone) VALUES ($1, $2, $3) RETURNING id",
          [historicalNumbers[i], `مريض تاريخي ${i + 1}`, `77000010${i}`],
        );
        insertedHistIds.push(row.id);
      }

      const histInvoice = await db.createInvoice({
        patientId: insertedHistIds[0],
        baseCurrency: "YER",
        discountMinor: 0,
        note: "فاتورة قديمة",
        createdBy: "dr.aqlan",
        items: [{ serviceId: null, doctorId: null, description: "استشارة", quantity: 1, unitPriceMinor: 10000 }],
      });
      if (!histInvoice) throw new Error("Expected invoice");
      await db.openShift({ openedBy: "dr.aqlan", opening: { YER: 0, SAR: 0, USD: 0 } });
      const histPayment = await db.recordPayment({
        patientId: insertedHistIds[0],
        invoiceId: histInvoice.id,
        kind: "payment",
        amountMinor: 5000,
        currency: "YER",
        baseCurrency: "YER",
        exchangeRate: 1,
        method: "cash",
        note: "قبض قديم",
        createdBy: "dr.aqlan",
      });
      const histExpense = await db.recordExpense({
        category: "other",
        partyId: null,
        payeeText: "مصروف قديم",
        amountMinor: 1000,
        currency: "YER",
        baseCurrency: "YER",
        exchangeRate: 1,
        payableId: null,
        note: "سند صرف قديم",
        createdBy: "dr.aqlan",
      });

      // Sync patient_number_seq with historical P-07000, take an even-earlier snapshot BEFORE switching to A
      await srcPool.query("SELECT setval('public.patient_number_seq', 7000, true)");

      let backupBeforeA = "";
      for await (const line of db.backupSqlLines()) {
        backupBeforeA += line;
      }

      // 1. Owner binding via one-time code on existing `dr.aqlan` account — zero extra users created
      expect(await inspectPatientNumberingReadiness(srcPool)).toMatchObject({
        ready: false,
        code: "numbering_policy_unprovisioned",
      });

      const drSession = {
        userId: drAqlan.id,
        username: drAqlan.username,
        role: "admin",
        partyId: null,
        expiresAt: Date.now() + 300_000,
        credentialVersion: sessionCredentialVersion(drAqlan.password_hash),
      };
      const otherSession = {
        userId: firstAdmin.id,
        username: firstAdmin.username,
        role: "admin",
        partyId: null,
        expiresAt: Date.now() + 300_000,
        credentialVersion: sessionCredentialVersion(firstAdmin.password_hash),
      };

      const targetDesc = `aqlan-owner-target:v1:${clinicSlug}:${envSlug}:${drAqlan.id}:${drSession.credentialVersion}`;
      const issued = await runNodeCliJson(
        OWNER_PROOF_CLI,
        ["issue", "--target", targetDesc, "--ttl", "60", "--json"],
        { OWNER_PROOF_ISSUER_URL: ownerProvisioned.issuerUrl },
      );
      expect(await redeemOwnerIdentityCode(otherSession, issued.code)).toMatchObject({ ok: false, status: 403 });
      expect(await redeemOwnerIdentityCode(drSession, issued.code)).toMatchObject({ ok: true, status: 200 });
      // Replaying the consumed one-time code must fail closed
      expect(await redeemOwnerIdentityCode(drSession, issued.code)).toMatchObject({ ok: false, status: 403 });
      expect((await evaluateOwnerAuthorityForSession(drSession)).kind).toBe("verified_owner");
      expect((await evaluateOwnerAuthorityForSession(otherSession)).kind).toBe("unverified");
      // Strictly NO second user account or password created!
      expect((await srcPool.query<{ n: number }>("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(2);

      // 2. Read-only `verify-prereqs` accurately inspects clinic + authority + owner_proof separation & dblink
      const {
        rows: [ext],
      } = await srcPool.query<{ has_dblink: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'dblink') AS has_dblink",
      );
      hasDblink = ext.has_dblink;

      const prereqs = await runNodeCliJson(NUMBERING_CLI, [
        "verify-prereqs",
        "--clinic-url",
        srcClinicUrl,
        "--authority-url",
        numProvisioned.operatorUrl,
        "--owner-proof-url",
        ownerProvisioned.redeemerUrl,
        "--lineage",
        lineage,
        "--json",
      ]);
      expect(prereqs.authority).toMatchObject({
        distinctFromClinic: true,
        authoritySchemaPresent: true,
        authorityPublicEmpty: true,
        lineagePresent: true,
      });
      expect(prereqs.ownerProof).toMatchObject({
        distinctFromClinic: true,
        ownerProofSchemaPresent: true,
        ownerProofPublicEmpty: true,
      });
      if (hasDblink) {
        expect(prereqs.readyForStagingActivation).toBe(true);
        expect(prereqs.missingPrereqs).toEqual([]);
      } else {
        expect(prereqs.missingPrereqs).toContain("clinic_postgres_dblink_extension_unavailable");
      }

      // 3. Install clinic bridge (`gen1`)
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
          gen1,
          "--json",
        ]);
        expect(installed).toMatchObject({ ok: true, lineage, generation: gen1 });
      } else {
        await syncNonDblinkBridge(srcPool, numOpPool, lineage, gen1);
      }

      expect(await inspectPatientNumberingReadiness(srcPool)).toMatchObject({ ready: true });

      // 4. Configure `A` starting at `1200` (`A-01200`) — notice 1200 < 7000 succeeds for non-P prefix!
      const cfgClient = await srcPool.connect();
      let configured;
      try {
        await cfgClient.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
        configured = await configurePatientNumbering(
          cfgClient,
          { prefix: "A", firstNumber: "1200", requestId: randomUUID() },
          { userId: drAqlan.id, username: drAqlan.username, role: "admin" },
        );
        await cfgClient.query("COMMIT");
      } catch (err) {
        await cfgClient.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        cfgClient.release();
      }
      expect(configured).toEqual({ prefix: "A", nextNumber: "1200", perPrefix: true });
      if (!hasDblink) {
        await numResPool.query("SELECT * FROM numbering_authority.select_prefix($1, $2, 'A', 1200)", [
          lineage,
          gen1,
        ]);
      }

      // Historical P- patients and financial numbers remain untouched and immutable (23514)
      const histAfterConfig = await srcPool.query<{ patient_number: string }>(
        "SELECT patient_number FROM patients WHERE id = ANY($1::int[]) ORDER BY id",
        [insertedHistIds],
      );
      expect(histAfterConfig.rows.map((r) => r.patient_number)).toEqual([...historicalNumbers]);
      await expect(
        srcPool.query("UPDATE patients SET patient_number = 'A-00045' WHERE id = $1", [insertedHistIds[0]]),
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        (await srcPool.query("SELECT invoice_number FROM invoices WHERE id = $1", [histInvoice.id])).rows[0]
          .invoice_number,
      ).toBe(histInvoice.invoiceNumber);
      expect(
        (await srcPool.query("SELECT receipt_number FROM payments WHERE id = $1", [histPayment.payment!.id])).rows[0]
          .receipt_number,
      ).toBe(histPayment.payment!.receiptNumber);
      expect(
        (await srcPool.query("SELECT voucher_number FROM expenses WHERE id = $1", [histExpense.expense!.id])).rows[0]
          .voucher_number,
      ).toBe(histExpense.expense!.voucherNumber);

      // 5. Issue A-01200 (with idempotent replay check) and A-01201, then take backup!
      const replayKey = `register:${randomUUID()}`;
      const a01200Attempt1 = await db.createPatientWithDuplicateReview(
        {
          fullName: "أول مريض بالسلسلة الجديدة",
          phone: "772001200",
          altPhone: null,
          gender: "male",
          birthYear: 1995,
          address: null,
          medicalAlert: null,
          note: null,
        },
        false,
        { actor: "dr.aqlan", actorId: drAqlan.id, actorRole: "admin", key: replayKey },
      );
      expect(a01200Attempt1.ok).toBe(true);
      if (!a01200Attempt1.ok) throw new Error("A-01200 creation failed");
      expect(a01200Attempt1.patient.patientNumber).toBe("A-01200");
      if (!hasDblink) {
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 0, 1200)",
          [lineage, gen1],
        );
      }

      const a01200Replay = await db.createPatientWithDuplicateReview(
        {
          fullName: "أول مريض بالسلسلة الجديدة",
          phone: "772001200",
          altPhone: null,
          gender: "male",
          birthYear: 1995,
          address: null,
          medicalAlert: null,
          note: null,
        },
        false,
        { actor: "dr.aqlan", actorId: drAqlan.id, actorRole: "admin", key: replayKey },
      );
      expect(a01200Replay).toEqual({ ...a01200Attempt1, replayed: true });

      const a01201 = await db.createPatient({
        fullName: "ثاني مريض قبل النسخة",
        phone: "772001201",
        altPhone: null,
        gender: "female",
        birthYear: 1998,
        address: null,
        medicalAlert: null,
        note: null,
      });
      expect(a01201.patientNumber).toBe("A-01201");
      if (!hasDblink) {
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1200, 1201)",
          [lineage, gen1],
        );
      }

      let backupAtA01201 = "";
      for await (const line of db.backupSqlLines()) {
        backupAtA01201 += line;
      }
      expect(backupAtA01201).toContain("A-01201");
      expect(backupAtA01201).not.toContain("numbering_authority");

      // 6. Issue A-01202 and A-01203 concurrently AFTER backup!
      const concurrentPost = await Promise.all([
        db.createPatient({
          fullName: "ثالث مريض بعد النسخة",
          phone: "772001202",
          altPhone: null,
          gender: "male",
          birthYear: 1991,
          address: null,
          medicalAlert: null,
          note: null,
        }),
        db.createPatient({
          fullName: "رابع مريض بعد النسخة",
          phone: "772001203",
          altPhone: null,
          gender: "female",
          birthYear: 1994,
          address: null,
          medicalAlert: null,
          note: null,
        }),
      ]);
      expect(concurrentPost.map((p) => p.patientNumber).sort()).toEqual(["A-01202", "A-01203"]);
      if (!hasDblink) {
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1201, 1202)",
          [lineage, gen1],
        );
        await numResPool.query(
          "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1202, 1203)",
          [lineage, gen1],
        );
      }

      // External authority persists high-water mark 1203 outside clinic backup archive
      const authorityStatus = await runNodeCliJson(NUMBERING_CLI, [
        "status",
        "--operator-url",
        numProvisioned.operatorUrl,
        "--lineage",
        lineage,
      ]);
      expect(authorityStatus.summary.watermarks.A.reservedThrough).toBe("1203");

      // Prove old-binary INSERT SQL (bypassing `aqlan_next_patient_number()`) is fenced with `23514`
      await expect(
        srcPool.query(
          `INSERT INTO patients (patient_number, full_name, phone) VALUES (${PATIENT_NUMBER_SQL}, 'إدراج نسخة قديمة مرفوض', '779001111')`,
        ),
      ).rejects.toMatchObject({ code: "23514" });

      // Cutover authority from `gen1` to `gen2` during transition -> `gen1` CANNOT issue during/after cutover!
      const cutoverToGen2 = await runNodeCliJson(NUMBERING_CLI, [
        "cutover-generation",
        "--operator-url",
        numProvisioned.operatorUrl,
        "--lineage",
        lineage,
        "--generation",
        gen2,
        "--json",
      ]);
      expect(cutoverToGen2).toMatchObject({ ok: true, previousGeneration: gen1, activeGeneration: gen2 });
      if (!hasDblink) {
        await syncNonDblinkBridge(srcPool, numOpPool, lineage, gen1);
      }

      await expect(
        db.createPatient({
          fullName: "إصدار من الجيل القديم أثناء الانتقال",
          phone: "779002222",
          altPhone: null,
          gender: "unknown",
          birthYear: null,
          address: null,
          medicalAlert: null,
          note: null,
        }),
      ).rejects.toMatchObject({ code: "55000" });

      // 7. Restore older backup (`backupAtA01201`, highest A-01201) onto clean `dstAfterDb`, bridge on `gen2`
      process.env.DATABASE_URL = dstAfterUrl;
      await db.resetPoolForTesting();
      await db.ensureSchema();

      const dstAfterPool = new Pool({ connectionString: dstAfterUrl, ssl: false, max: 4 });
      try {
        await dstAfterPool.query(buildPreRestoreShimSql());
        await dstAfterPool.query(POLICY_RANGE_SQL);
        await dstAfterPool.query(`BEGIN;\nSET CONSTRAINTS ALL DEFERRED;\n${prepareBackupSql(backupAtA01201).dataSql}\nCOMMIT;`);

        const restoredRows = await dstAfterPool.query<{ patient_number: string }>(
          "SELECT patient_number FROM patients ORDER BY id",
        );
        expect(restoredRows.rows.map((r) => r.patient_number)).toEqual([
          "P-00045",
          "P-06999",
          "P-07000",
          "A-01200",
          "A-01201",
        ]);

        if (hasDblink) {
          await runNodeCliJson(NUMBERING_CLI, [
            "install-clinic-bridge",
            "--clinic-url",
            dstAfterUrl,
            "--reserver-url",
            numProvisioned.reserverUrl,
            "--lineage",
            lineage,
            "--generation",
            gen2,
            "--json",
          ]);
        } else {
          await syncNonDblinkBridge(dstAfterPool, numOpPool, lineage, gen2);
        }

        expect(await readPatientNumbering(dstAfterPool)).toEqual({
          prefix: "A",
          nextNumber: "1204",
          perPrefix: true,
        });

        // Next patient after restoring older backup resumes strictly at `A-01204`, NEVER reusing A-01202/A-01203!
        const p1204 = await db.createPatient({
          fullName: "أول مريض بعد استعادة النسخة الأقدم",
          phone: "772001204",
          altPhone: null,
          gender: "male",
          birthYear: 1992,
          address: null,
          medicalAlert: null,
          note: null,
        });
        const p1205 = await db.createPatient({
          fullName: "ثاني مريض بعد استعادة النسخة الأقدم",
          phone: "772001205",
          altPhone: null,
          gender: "female",
          birthYear: 1996,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(p1204.patientNumber).toBe("A-01204");
        expect(p1205.patientNumber).toBe("A-01205");
        if (!hasDblink) {
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1201, 1204)",
            [lineage, gen2],
          );
          await numResPool.query(
            "SELECT * FROM numbering_authority.reserve_patient_number($1, $2, 'A', 1200, 1204, 1205)",
            [lineage, gen2],
          );
        }

        const finalNumbers = (
          await dstAfterPool.query<{ patient_number: string }>("SELECT patient_number FROM patients ORDER BY id")
        ).rows.map((r) => r.patient_number);
        expect(finalNumbers).toEqual([
          "P-00045",
          "P-06999",
          "P-07000",
          "A-01200",
          "A-01201",
          "A-01204",
          "A-01205",
        ]);
        expect(finalNumbers).not.toContain("A-01202");
        expect(finalNumbers).not.toContain("A-01203");
      } finally {
        await dstAfterPool.end();
      }

      // 8. Also prove restoring an older backup taken BEFORE `A-01200` was even selected (`backupBeforeA`)
      //    refuses silent mismatch by default, and when explicitly bridged with `--sync-choice-from-authority`
      //    on `gen3`, adopts `A` / `1200` cleanly and resumes directly at `A-01206`!
      await runNodeCliJson(NUMBERING_CLI, [
        "cutover-generation",
        "--operator-url",
        numProvisioned.operatorUrl,
        "--lineage",
        lineage,
        "--generation",
        gen3,
        "--json",
      ]);

      process.env.DATABASE_URL = dstBeforeUrl;
      await db.resetPoolForTesting();
      await db.ensureSchema();

      const dstBeforePool = new Pool({ connectionString: dstBeforeUrl, ssl: false, max: 4 });
      try {
        await dstBeforePool.query(buildPreRestoreShimSql());
        await dstBeforePool.query(POLICY_RANGE_SQL);
        await dstBeforePool.query(`BEGIN;\nSET CONSTRAINTS ALL DEFERRED;\n${prepareBackupSql(backupBeforeA).dataSql}\nCOMMIT;`);

        if (hasDblink) {
          // Default install fails closed (55000) because backupBeforeA still had no A/1200 policy row
          await expect(
            runNodeCliJson(NUMBERING_CLI, [
              "install-clinic-bridge",
              "--clinic-url",
              dstBeforeUrl,
              "--reserver-url",
              numProvisioned.reserverUrl,
              "--lineage",
              lineage,
              "--generation",
              gen3,
              "--json",
            ]),
          ).rejects.toThrow();

          await runNodeCliJson(NUMBERING_CLI, [
            "install-clinic-bridge",
            "--clinic-url",
            dstBeforeUrl,
            "--reserver-url",
            numProvisioned.reserverUrl,
            "--lineage",
            lineage,
            "--generation",
            gen3,
            "--sync-choice-from-authority",
            "--json",
          ]);
        } else {
          await syncNonDblinkBridge(dstBeforePool, numOpPool, lineage, gen3, {
            syncChoiceFromAuthority: true,
          });
        }

        expect(await readPatientNumbering(dstBeforePool)).toEqual({
          prefix: "A",
          nextNumber: "1206",
          perPrefix: true,
        });

        const p1206 = await db.createPatient({
          fullName: "أول مريض من نسخة أقدم من اختيار A",
          phone: "772001206",
          altPhone: null,
          gender: "male",
          birthYear: 1990,
          address: null,
          medicalAlert: null,
          note: null,
        });
        expect(p1206.patientNumber).toBe("A-01206");
      } finally {
        await dstBeforePool.end();
      }
    } finally {
      await Promise.all([srcPool.end(), numOpPool.end(), numResPool.end()]);
    }
  });
});
