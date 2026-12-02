import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  SESSION_COOKIE,
  createSessionToken,
  hashPassword,
  sessionCredentialVersion,
  sessionPermissionVersion,
} from "../lib/auth";
import { PATIENT_NUMBER_SQL } from "../lib/document-numbers";
import {
  resetOwnerProofPoolForTesting,
  setOwnerProofPoolForTesting,
} from "../lib/owner-proof-runtime";
import { PATIENT_NUMBERING_POLICY_SCHEMA_SQL } from "../lib/patient-numbering-schema";
import { createIndependentPgReservationBackend } from "../lib/restore/numbering-pg-reservation";
import { reserveRestoredNumber } from "../lib/restore/numbering-reservation";
import { prepareBackupSql } from "../lib/restore/sql.mjs";
import { introspectSchema, type SchemaContract } from "../scripts/schema-introspect";
import { structuralDiffs } from "../scripts/verify-schema-contract-drift";

// Isolated in-memory PGlite PG18.3 instances only — zero network or live clinic DB access.
vi.stubEnv("USE_LOCAL_DB", "true");
vi.stubEnv("NODE_ENV", "test");
vi.stubEnv("DATABASE_URL", "");
vi.stubEnv("POSTGRES_URL", "");
vi.stubEnv("POSTGRES_PRISMA_URL", "");
vi.stubEnv("POSTGRES_URL_NON_POOLING", "");
vi.stubEnv("TEST_DATABASE_URL", "");
vi.stubEnv("RAILWAY_PROJECT_ID", "");
vi.stubEnv("SESSION_SECRET", randomBytes(48).toString("hex"));

const cookieJar = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (key: string) => (key === SESSION_COOKIE && cookieJar.token ? { value: cookieJar.token } : undefined),
  }),
  headers: async () => new Headers(),
}));

const db = await import("../lib/db");
const { GET: getSettingsRoute } = await import("../app/api/settings/route");
const {
  GET: getOwnerIdentityRoute,
  POST: postOwnerIdentityRoute,
} = await import("../app/api/settings/owner-identity/route");
const {
  GET: getNumberingRoute,
  POST: postNumberingRoute,
  PUT: putNumberingRoute,
  PATCH: patchNumberingRoute,
} = await import("../app/api/settings/patient-numbering/route");
const { POST: postPatientsRoute } = await import("../app/api/patients/route");
const { readPatientNumbering } = await import("../lib/patient-numbering");

const ownerProofSql = readFileSync(new URL("../schema/owner-proof-authority.sql", import.meta.url), "utf8");
const numberingAuthoritySql = readFileSync(new URL("../schema/numbering-authority.sql", import.meta.url), "utf8");
const policyRangeSql = readFileSync(
  new URL("../lib/restore/experimental-numbering-policy-range.sql", import.meta.url),
  "utf8",
);
const allocatorSql = readFileSync(
  new URL("../lib/restore/experimental-numbering-allocator.sql", import.meta.url),
  "utf8",
);
const committedContract = JSON.parse(
  readFileSync(new URL("../schema/current-schema-contract.pg18.json", import.meta.url), "utf8"),
) as SchemaContract;

let authorityQueue: Promise<unknown> = Promise.resolve();
function runAuthorityExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = authorityQueue.then(fn, fn);
  authorityQueue = next.catch(() => {});
  return next;
}

function pglitePoolAdapter(instance: PGlite, sessionRole?: string): Pool {
  const runQuery = async (sql: string, values?: unknown[]) =>
    runAuthorityExclusive(async () => {
      if (sessionRole) {
        await instance.exec(`SET ROLE ${sessionRole};`);
      } else {
        await instance.exec("RESET ROLE;");
      }
      try {
        const res = await instance.query(sql, values);
        const trimmed = sql.trimStart().toUpperCase();
        const command = trimmed.split(/\s+/)[0]?.replace(/;$/, "") ?? "SELECT";
        return {
          command,
          rows: res.rows as never[],
          rowCount: res.affectedRows ?? res.rows.length,
        };
      } finally {
        if (sessionRole) {
          await instance.exec("RESET ROLE;").catch(() => {});
        }
      }
    });
  return {
    query: runQuery as unknown as Pool["query"],
    connect: async () =>
      ({
        query: runQuery,
        release: () => {},
      }) as never,
    end: async () => {},
    on: () => {},
  } as unknown as Pool;
}

function queryAuthoritySuper<T>(instance: PGlite, sql: string, values?: unknown[]) {
  return runAuthorityExclusive(async () => {
    await instance.exec("RESET ROLE;");
    return instance.query<T>(sql, values);
  });
}

/**
 * Connects a clinic PGlite instance's `numbering_bridge` schema to a genuinely
 * separate `PGlite` PostgreSQL 18.3 authority database running `schema/numbering-authority.sql`,
 * keeping durable watermarks completely outside the clinic heap and clinic backups.
 */
class IndependentAuthorityBridge {
  constructor(
    public readonly authorityDb: PGlite,
    public readonly lineage: string,
  ) {}

  async syncStateToClinicMirror(clinicPool: ReturnType<typeof db.getPool>, expectedGeneration: string) {
    const {
      rows: [summary],
    } = await queryAuthoritySuper<{
      admitted_generation: string;
      active_prefix: string;
      active_first: string;
      watermarks: Record<string, { reservedThrough: string; selectedFloor: string }>;
    }>(this.authorityDb, "SELECT * FROM numbering_authority.lineage_summary($1)", [this.lineage]);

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
      CREATE OR REPLACE FUNCTION numbering_bridge.active_choice()
        RETURNS TABLE(active_prefix text, active_first bigint)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      DECLARE
        st numbering_bridge.external_mirror_state%ROWTYPE;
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
        RETURN greatest(wm.reserved_through + 1, wm.selected_floor, CASE WHEN requested_prefix = 'P' THEN 7000 ELSE 1 END);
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
          SET active_prefix = requested_prefix, active_first = requested_first
          WHERE singleton;
        RETURN requested_prefix;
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
        IF wm.reserved_through < last_consumed THEN
          RAISE EXCEPTION 'Independent history does not cover local history' USING ERRCODE = '55000';
        END IF;
        prefix_max := repeat('9', 19 - length(requested_prefix))::bigint;
        avail := greatest(wm.reserved_through + 1, wm.selected_floor, CASE WHEN requested_prefix = 'P' THEN 7000 ELSE 1 END);
        IF greatest(avail, pending_next) > prefix_max THEN
          RAISE EXCEPTION 'Series is exhausted' USING ERRCODE = '55000';
        END IF;
        UPDATE numbering_bridge.external_mirror_watermarks
          SET reserved_through = greatest(avail, pending_next)
          WHERE prefix = requested_prefix
          RETURNING prefix, reserved_through INTO STRICT confirmed_prefix, reserved_number;
        RETURN NEXT;
      END;
      $body$;

      GRANT USAGE ON SCHEMA numbering_bridge TO recovery_numbering_bridge;
      ALTER TABLE numbering_bridge.external_mirror_state OWNER TO recovery_numbering_bridge;
      ALTER TABLE numbering_bridge.external_mirror_watermarks OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.active_choice() OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.next_available(text) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.select_prefix(text, bigint) OWNER TO recovery_numbering_bridge;
      ALTER FUNCTION numbering_bridge.reserve(text, bigint, bigint) OWNER TO recovery_numbering_bridge;
    `);
  }

  async commitSelectToIndependentAuthority(generation: string, prefix: string, firstNumber: bigint) {
    await queryAuthoritySuper(
      this.authorityDb,
      "SELECT * FROM numbering_authority.select_prefix($1, $2, $3, $4::bigint)",
      [this.lineage, generation, prefix, firstNumber.toString()],
    );
  }

  async commitReserveToIndependentAuthority(
    generation: string,
    prefix: string,
    expectedFirst: bigint,
    lastConsumed: bigint,
    pendingNext: bigint,
  ) {
    const {
      rows: [row],
    } = await queryAuthoritySuper<{ confirmed_prefix: string; reserved_number: string }>(
      this.authorityDb,
      "SELECT confirmed_prefix, reserved_number::text FROM numbering_authority.reserve_patient_number($1, $2, $3, $4::bigint, $5::bigint, $6::bigint)",
      [
        this.lineage,
        generation,
        prefix,
        expectedFirst.toString(),
        lastConsumed.toString(),
        pendingNext.toString(),
      ],
    );
    return row;
  }

  async installCutoverOnClinic(clinicPool: ReturnType<typeof db.getPool>, generation: string) {
    await this.syncStateToClinicMirror(clinicPool, generation);
    await clinicPool.query(policyRangeSql);
    const {
      rows: [binding],
    } = await clinicPool.query<{ matches: boolean }>(`
      SELECT chosen.active_prefix COLLATE "C" = coalesce(p.prefix, 'P')
         AND chosen.active_first = coalesce(p.first_number, 7000) AS matches
        FROM numbering_bridge.active_choice() chosen
        LEFT JOIN public.patient_numbering_policy p ON p.singleton
    `);
    if (!binding?.matches) {
      throw Object.assign(new Error("Restored settings differ from independent choice"), { code: "55000" });
    }
    await clinicPool.query(allocatorSql);
    await clinicPool.query(`
      ALTER FUNCTION public.aqlan_next_patient_number() OWNER TO recovery_numbering_bridge;
      GRANT USAGE ON SCHEMA public TO recovery_numbering_bridge;
      GRANT SELECT, INSERT, UPDATE ON public.patients TO recovery_numbering_bridge;
      GRANT SELECT ON public.patient_number_retirements, public.patient_numbering_policy TO recovery_numbering_bridge;
      GRANT SELECT, UPDATE ON SEQUENCE public.patient_number_seq TO recovery_numbering_bridge;
    `);
  }
}

describe("Batch 1 (#636) End-to-End Guarantees: Verified Owner, Unified Issuance, Concurrency, Replay, Restore & Old-Version Fence", () => {
  let authorityDb: PGlite;
  let bridge: IndependentAuthorityBridge;

  const clinicSlug = "aqlan-b1-clinic";
  const envSlug = "b1-rehearsal";
  const lineage = "synthetic_b1_clinic_lineage_01";
  const sourceGen = "synthetic_b1_source_gen_01";
  const targetGen = "synthetic_b1_target_gen_02";

  let firstAdmin: { id: number; username: string; passwordHash: string };
  let drAqlanOwner: { id: number; username: string; passwordHash: string };
  let receptionStaff: { id: number; username: string; passwordHash: string };
  let doctorStaff: { id: number; username: string; passwordHash: string };
  let assistantStaff: { id: number; username: string; passwordHash: string };
  let cashierStaff: { id: number; username: string; passwordHash: string; financeAccess: unknown };
  let accountantStaff: { id: number; username: string; passwordHash: string; financeAccess: unknown };

  let historicalPatient: { id: number; patientNumber: string };
  let historicalInvoiceNumber = "";
  let historicalReceiptNumber = "";
  let historicalVoucherNumber = "";

  function signSession(
    account: { id: number; username: string; passwordHash: string; financeAccess?: unknown },
    role: string,
    partyId: number | null = null,
  ) {
    return createSessionToken({
      userId: account.id,
      username: account.username,
      role,
      partyId,
      expiresAt: Date.now() + 300_000,
      credentialVersion: sessionCredentialVersion(account.passwordHash),
      ...(role === "cashier" || role === "accountant"
        ? { permissionVersion: sessionPermissionVersion(role, account.financeAccess) }
        : {}),
    });
  }

  beforeAll(async () => {
    authorityDb = new PGlite({ initialMemory: 128 * 1024 * 1024 });
    await authorityDb.exec(ownerProofSql);
    await authorityDb.exec(`
      CREATE ROLE b1_issuer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_issuer;
      CREATE ROLE b1_redeemer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS IN ROLE proof_redeemer;
    `);
    await authorityDb.exec(numberingAuthoritySql);
    await authorityDb.query(
      "SELECT numbering_authority.enroll_lineage($1, $2, 7000, 7000, true)",
      [lineage, sourceGen],
    );
    bridge = new IndependentAuthorityBridge(authorityDb, lineage);

    await db.resetPoolForTesting();
    vi.stubEnv("SKIP_SEED", "true");
    await db.ensureSchema();
    const pool = db.getPool();

    const [adminHash, ownerHash, recHash, docHash] = await Promise.all([
      hashPassword("FirstAdmin#Synthetic1"),
      hashPassword("DrAqlan#SyntheticOwner1"),
      hashPassword("Reception#Synthetic1"),
      hashPassword("Doctor#Synthetic1"),
    ]);

    const {
      rows: [doctorParty],
    } = await pool.query<{ id: number }>(
      "INSERT INTO parties (name, kind) VALUES ('د. طبيب اصطناعي', 'doctor') RETURNING id",
    );

    const allFinance = {
      operateShift: true,
      collectPayments: true,
      createExpenses: true,
      viewPatientLedger: true,
      viewReports: true,
      viewSuppliers: true,
      viewCommissions: true,
      viewReconciliation: true,
    };

    // Deliberately make firstAdmin user #1 and drAqlanOwner user #2 so first-account / admin role never confers ownership!
    const { rows: users } = await pool.query<{ id: number; username: string; password_hash: string }>(
      `INSERT INTO users (username, display_name, password_hash, role, party_id, permissions)
       VALUES ('first.admin', 'المدير الأول', $1, 'admin', NULL, NULL),
              ('dr.aqlan', 'د. عقلان الكامل', $2, 'admin', NULL, NULL),
              ('desk.reception', 'موظف استقبال', $3, 'reception', NULL, NULL),
              ('clinic.doctor', 'طبيب معالج', $4, 'doctor', $5, NULL),
              ('clinic.assistant', 'مساعد عيادة', $3, 'assistant', NULL, NULL),
              ('desk.cashier', 'أمين صندوق', $3, 'cashier', NULL, $6),
              ('desk.accountant', 'محاسب', $3, 'accountant', NULL, $6)
       RETURNING id, username, password_hash`,
      [
        adminHash,
        ownerHash,
        recHash,
        docHash,
        doctorParty.id,
        JSON.stringify({ financeAccess: allFinance, canUseAiChat: true }),
      ],
    );

    firstAdmin = { id: users[0].id, username: users[0].username, passwordHash: users[0].password_hash };
    drAqlanOwner = { id: users[1].id, username: users[1].username, passwordHash: users[1].password_hash };
    receptionStaff = { id: users[2].id, username: users[2].username, passwordHash: users[2].password_hash };
    doctorStaff = { id: users[3].id, username: users[3].username, passwordHash: users[3].password_hash };
    assistantStaff = { id: users[4].id, username: users[4].username, passwordHash: users[4].password_hash };
    cashierStaff = {
      id: users[5].id,
      username: users[5].username,
      passwordHash: users[5].password_hash,
      financeAccess: allFinance,
    };
    accountantStaff = {
      id: users[6].id,
      username: users[6].username,
      passwordHash: users[6].password_hash,
      financeAccess: allFinance,
    };

    // Seed historical patient P-00045 + historical invoice + payment receipt + expense voucher!
    const {
      rows: [p45],
    } = await pool.query<{ id: number; patient_number: string }>(
      "INSERT INTO patients (patient_number, full_name, phone) VALUES ('P-00045', 'مريض أرشيف تاريخي ٤٥', '770000045') RETURNING id, patient_number",
    );
    historicalPatient = { id: p45.id, patientNumber: p45.patient_number };

    const inv = await db.createInvoice({
      patientId: historicalPatient.id,
      baseCurrency: "YER",
      discountMinor: 0,
      note: "فاتورة تاريخية",
      createdBy: "dr.aqlan",
      items: [{ serviceId: null, doctorId: null, description: "كشف تقويم", quantity: 1, unitPriceMinor: 20000 }],
    });
    if (!inv) throw new Error("Expected invoice");
    historicalInvoiceNumber = inv.invoiceNumber;

    await db.openShift({ openedBy: "dr.aqlan", opening: { YER: 0, SAR: 0, USD: 0 } });
    const pay = await db.recordPayment({
      patientId: historicalPatient.id,
      invoiceId: inv.id,
      kind: "payment",
      amountMinor: 10000,
      currency: "YER",
      baseCurrency: "YER",
      exchangeRate: 1,
      method: "cash",
      note: "سند قبض تاريخي",
      createdBy: "dr.aqlan",
    });
    expect(pay.payment).not.toBeNull();
    historicalReceiptNumber = pay.payment!.receiptNumber!;

    const exp = await db.recordExpense({
      category: "other",
      partyId: null,
      payeeText: "مصروف تاريخي",
      amountMinor: 1500,
      currency: "YER",
      baseCurrency: "YER",
      exchangeRate: 1,
      payableId: null,
      note: "سند صرف تاريخي",
      createdBy: "dr.aqlan",
    });
    expect(exp.expense).not.toBeNull();
    historicalVoucherNumber = exp.expense!.voucherNumber!;
  }, 60_000);

  afterAll(async () => {
    cookieJar.token = "";
    await resetOwnerProofPoolForTesting();
    vi.restoreAllMocks();
    await db.resetPoolForTesting();
    await authorityDb?.close();
  });

  it("(a) keeps numbering activation strictly locked (503/403) and records the reason whenever owner_proof OR independent authority OR fence is missing", async () => {
    // 1. Unauthenticated -> 401
    cookieJar.token = "";
    expect((await getNumberingRoute()).status).toBe(401);
    expect(
      (
        await postNumberingRoute(
          new Request("http://localhost/api/settings/patient-numbering", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prefix: "BRW", firstNumber: "7000", requestId: randomUUID() }),
          }),
        )
      ).status,
    ).toBe(401);

    // 1b. Non-CLINICAL roles (reception, assistant, cashier, accountant) MUST receive 403 (never 503)
    // with an Arabic message across GET/POST/PUT/PATCH even when owner_proof is unconfigured!
    const arabicRe = /[؀-ۿ]/;
    for (const [deniedStaff, deniedRole] of [
      [receptionStaff, "reception"],
      [assistantStaff, "assistant"],
      [cashierStaff, "cashier"],
      [accountantStaff, "accountant"],
    ] as const) {
      cookieJar.token = signSession(deniedStaff, deniedRole);
      const getDenied = await getNumberingRoute();
      expect({ role: deniedRole, method: "GET", status: getDenied.status }).toEqual({
        role: deniedRole,
        method: "GET",
        status: 403,
      });
      expect(getDenied.headers.get("cache-control")).toBe("private, no-store");
      const getDeniedBody = (await getDenied.json()) as {
        locked?: boolean;
        code?: string;
        message?: string;
      };
      expect(getDeniedBody).toMatchObject({ locked: true, code: "forbidden" });
      expect(typeof getDeniedBody.message === "string" && arabicRe.test(getDeniedBody.message)).toBe(true);

      for (const [verb, handler] of [
        ["POST", postNumberingRoute],
        ["PUT", putNumberingRoute],
        ["PATCH", patchNumberingRoute],
      ] as const) {
        const writeDenied = await handler(
          new Request("http://localhost/api/settings/patient-numbering", {
            method: verb,
            headers: { "Content-Type": "application/json" },
            body: "{}",
          }),
        );
        expect({ role: deniedRole, method: verb, status: writeDenied.status }).toEqual({
          role: deniedRole,
          method: verb,
          status: 403,
        });
        expect(writeDenied.headers.get("cache-control")).toBe("private, no-store");
        const writeDeniedBody = (await writeDenied.json()) as {
          locked?: boolean;
          code?: string;
          message?: string;
        };
        expect(writeDeniedBody).toMatchObject({ locked: true, code: "forbidden" });
        expect(typeof writeDeniedBody.message === "string" && arabicRe.test(writeDeniedBody.message)).toBe(true);
      }
    }
    const { rows: preOwnerBlockedAudits } = await db
      .getPool()
      .query("SELECT id FROM audit_log WHERE action = 'patient_numbering.activation_blocked'");
    expect(preOwnerBlockedAudits).toEqual([]);

    // 2. Logged in as Dr. Aqlan while owner_proof is unconfigured -> 503 + lock reason recorded in audit_log!
    cookieJar.token = signSession(drAqlanOwner, "admin");
    const unconfiguredGet = await getNumberingRoute();
    expect(unconfiguredGet.status).toBe(503);
    expect(await unconfiguredGet.json()).toMatchObject({
      locked: true,
      code: "owner_proof_unconfigured",
    });

    const unconfiguredPost = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: "BRW", firstNumber: "7000", requestId: randomUUID() }),
      }),
    );
    expect(unconfiguredPost.status).toBe(503);
    expect(await unconfiguredPost.json()).toMatchObject({
      locked: true,
      code: "owner_proof_unconfigured",
    });

    const { rows: blockedAudits1 } = await db
      .getPool()
      .query(
        "SELECT details->>'السبب' AS reason FROM audit_log WHERE action = 'patient_numbering.activation_blocked' ORDER BY id",
      );
    expect(blockedAudits1).toContainEqual({ reason: "owner_proof_unconfigured" });

    // 3. Configure owner_proof authority and bind Dr. Aqlan (#2) via real /api/settings/owner-identity route!
    vi.stubEnv("OWNER_PROOF_REDEEMER_URL", "postgresql://127.0.0.1:5432/synthetic_owner_proof?sslmode=disable");
    vi.stubEnv("OWNER_PROOF_CLINIC", clinicSlug);
    vi.stubEnv("OWNER_PROOF_ENVIRONMENT", envSlug);
    setOwnerProofPoolForTesting(pglitePoolAdapter(authorityDb, "b1_redeemer"));

    // Before redeeming code: Dr. Aqlan is unbound -> 403 owner_unbound
    const unboundGet = await getNumberingRoute();
    expect(unboundGet.status).toBe(403);
    expect(await unboundGet.json()).toMatchObject({ locked: true, code: "owner_unbound" });

    // Inspect target descriptor from GET /api/settings/owner-identity
    const ownerStatusBefore = await (await getOwnerIdentityRoute()).json();
    expect(ownerStatusBefore.state).toBe("unbound");
    expect(ownerStatusBefore.numberingActivationLocked).toBe(true);

    // Issue one-time 60s code via proof_issuer role for Dr. Aqlan (#2)
    const issuerPool = pglitePoolAdapter(authorityDb, "b1_issuer");
    const rawCode = randomBytes(32);
    const codeDigest = createHash("sha256").update(rawCode).digest();
    const {
      rows: [issued],
    } = await issuerPool.query<{ ok: boolean }>(
      "SELECT owner_proof.issue($1, $2, $3, $4, $5, 60) AS ok",
      [
        clinicSlug,
        envSlug,
        drAqlanOwner.id,
        sessionCredentialVersion(drAqlanOwner.passwordHash),
        codeDigest,
      ],
    );
    expect(issued.ok).toBe(true);

    // Prove firstAdmin (#1, role=admin) CANNOT redeem Dr. Aqlan's code!
    cookieJar.token = signSession(firstAdmin, "admin");
    const hijackAttempt = await postOwnerIdentityRoute(
      new Request("http://localhost/api/settings/owner-identity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: rawCode.toString("hex") }),
      }),
    );
    expect(hijackAttempt.status).toBe(403);

    // Dr. Aqlan (#2) redeems the genuine one-time code!
    cookieJar.token = signSession(drAqlanOwner, "admin");
    const redeemRes = await postOwnerIdentityRoute(
      new Request("http://localhost/api/settings/owner-identity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: rawCode.toString("hex") }),
      }),
    );
    expect(redeemRes.status).toBe(200);
    const redeemedPayload = await redeemRes.json();
    expect(redeemedPayload.isOwner).toBe(true);
    // STILL LOCKED because independent numbering authority / cutover is NOT yet provisioned on clinic DB!
    expect(redeemedPayload.numberingActivationLocked).toBe(true);
    expect(redeemedPayload.numberingLockReason).toBe("numbering_policy_unprovisioned");

    const missingBridgePost = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: "BRW", firstNumber: "7000", requestId: randomUUID() }),
      }),
    );
    expect(missingBridgePost.status).toBe(503);
    expect(await missingBridgePost.json()).toMatchObject({
      locked: true,
      code: "numbering_policy_unprovisioned",
    });

    // Clinic default numbering still issues P-07000 untouched!
    const defaultP7000 = await db.createPatient({
      fullName: "مريض الترقيم الافتراضي قبل التحويل",
      phone: "771007000",
      altPhone: null,
      gender: "male",
      birthYear: 1992,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(defaultP7000.patientNumber).toBe("P-07000");
  });

  it("(b, c, d, e, f, h) unlocks ONLY for Verified Owner after cutover, preserves historical IDs, enforces 403 on non-owners, unifies all creation paths, passes concurrency & lost-response replay, and fences old SQL (23514)", async () => {
    const sourcePool = db.getPool();
    await sourcePool.query(PATIENT_NUMBERING_POLICY_SCHEMA_SQL);
    await bridge.installCutoverOnClinic(sourcePool, sourceGen);

    // (c) Non-owner admin (#1), reception, and doctor are strictly denied (403)!
    for (const [staff, role, partyId] of [
      [firstAdmin, "admin", null],
      [receptionStaff, "reception", null],
      [doctorStaff, "doctor", 1],
    ] as const) {
      cookieJar.token = signSession(staff, role, partyId);
      expect((await getNumberingRoute()).status).toBe(403);
      expect(Object.hasOwn(await (await getSettingsRoute()).json(), "__patientNumbering")).toBe(false);
      const deniedWrite = await postNumberingRoute(
        new Request("http://localhost/api/settings/patient-numbering", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefix: "BRW", firstNumber: "7000", requestId: randomUUID() }),
        }),
      );
      expect(deniedWrite.status).toBe(403);
    }

    // (b) Verified Owner (`dr.aqlan`) sees unlocked status and configures `brw` + `٧٠٠٠` -> `BRW` + `7000`!
    cookieJar.token = signSession(drAqlanOwner, "admin");
    const ownerIdentityNow = await (await getOwnerIdentityRoute()).json();
    expect(ownerIdentityNow.numberingActivationLocked).toBe(false);

    const statusBefore = await getNumberingRoute();
    expect(statusBefore.status).toBe(200);
    expect(await statusBefore.json()).toEqual({
      locked: false,
      canConfigure: true,
      prefix: "P",
      nextNumber: "7001",
      perPrefix: true,
    });

    // Enforce #636 prefix-specific upper bound: 6-letter ABCDEF max is 9999999999999 (13 digits); 14 digits -> 400!
    const overflowRes = await putNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: "ABCDEF", firstNumber: "10000000000000", requestId: randomUUID() }),
      }),
    );
    expect(overflowRes.status).toBe(400);

    const configRequestId = randomUUID();
    const configureRes = await patchNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": configRequestId },
        body: JSON.stringify({ prefix: "brw", firstNumber: "٧٠٠٠", requestId: configRequestId }),
      }),
    );
    expect(configureRes.status).toBe(200);
    expect(await configureRes.json()).toEqual({
      prefix: "BRW",
      nextNumber: "7000",
      perPrefix: true,
    });

    // Sync selection to the external authority DB (as dblink does automatically on native PG18)
    await bridge.commitSelectToIndependentAuthority(sourceGen, "BRW", 7000n);

    // Idempotent replay of settings change with same requestId returns 200; conflicting payload returns 409!
    const replayConfig = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: "BRW", firstNumber: "7000", requestId: configRequestId }),
      }),
    );
    expect(replayConfig.status).toBe(200);
    const conflictConfig = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: "BRW", firstNumber: "7005", requestId: configRequestId }),
      }),
    );
    expect(conflictConfig.status).toBe(409);

    // (b) Historical P-00045, invoice, receipt, and voucher numbers remain 100% untouched, and UPDATE is blocked (23514)!
    const {
      rows: [p45After],
    } = await sourcePool.query<{ patient_number: string }>("SELECT patient_number FROM patients WHERE id = $1", [
      historicalPatient.id,
    ]);
    expect(p45After.patient_number).toBe("P-00045");
    const {
      rows: [invAfter],
    } = await sourcePool.query<{ invoice_number: string }>("SELECT invoice_number FROM invoices LIMIT 1");
    const {
      rows: [payAfter],
    } = await sourcePool.query<{ receipt_number: string }>("SELECT receipt_number FROM payments LIMIT 1");
    const {
      rows: [expAfter],
    } = await sourcePool.query<{ voucher_number: string }>("SELECT voucher_number FROM expenses LIMIT 1");
    expect(invAfter.invoice_number).toBe(historicalInvoiceNumber);
    expect(payAfter.receipt_number).toBe(historicalReceiptNumber);
    expect(expAfter.voucher_number).toBe(historicalVoucherNumber);

    await expect(
      sourcePool.query("UPDATE patients SET patient_number = 'BRW-00045' WHERE id = $1", [historicalPatient.id]),
    ).rejects.toMatchObject({ code: "23514" });

    // (h) Prove OLD APPLICATION BINARY SQL (`456747b3` legacy INSERT & literal INSERT) is deterministically rejected with 23514!
    await expect(
      sourcePool.query(
        `INSERT INTO patients (patient_number, full_name, phone)
         VALUES (${PATIENT_NUMBER_SQL}, 'مريض نسخة قديمة ١', '779000001')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sourcePool.query(
        `INSERT INTO patients (patient_number, full_name, phone)
         VALUES ('P-' || lpad(nextval('patient_number_seq')::text, 5, '0'), 'مريض نسخة قديمة ٢', '779000002')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sourcePool.query(
        "INSERT INTO patients (patient_number, full_name, phone) VALUES ('BRW-07000', 'إدخال يدوي مرفوض', '779000003')",
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // (d & f) Unified issuance across ALL 5 patient creation paths + lost-response replay!
    cookieJar.token = signSession(receptionStaff, "reception");
    const replayKey1 = `register:${randomUUID()}`;
    const regPayload1 = {
      fullName: "مريض المسار الأول الاستقبال",
      phone: "772007000",
      requestId: replayKey1,
    };
    const res1 = await postPatientsRoute(
      new Request("http://localhost/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": replayKey1 },
        body: JSON.stringify(regPayload1),
      }),
    );
    expect(res1.status).toBe(201);
    const created1 = await res1.json();
    expect(created1.patientNumber).toBe("BRW-07000");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 0n, 7000n);

    // Lost-response replay with identical requestId returns exact same id & BRW-07000 without burning BRW-07001!
    const replayRes1 = await postPatientsRoute(
      new Request("http://localhost/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(regPayload1),
      }),
    );
    expect(replayRes1.status).toBe(201);
    expect(await replayRes1.json()).toEqual(created1);

    // Conflicting payload with same requestId is rejected with 409!
    const conflictReplay = await postPatientsRoute(
      new Request("http://localhost/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...regPayload1, fullName: "اسم مختلف لنفس المعرّف" }),
      }),
    );
    expect(conflictReplay.status).toBe(409);

    // Path 2: Online booking confirmation (`confirmBookingRequest`) -> BRW-07001
    const bookingReq = await db.createBookingRequest(
      {
        fullName: "مريض المسار الثاني الحجز الإلكتروني",
        phone: "772007001",
        reason: "استشارة تقويم",
        preferredDate: "2026-12-05",
        preferredPeriod: "morning",
      },
      null,
    );
    const confirmedBooking = await db.confirmBookingRequest({
      id: bookingReq.id,
      date: "2026-12-05",
      time: "10:00",
      durationMinutes: 30,
    });
    expect(confirmedBooking).not.toBeNull();
    const {
      rows: [bookedPatient],
    } = await sourcePool.query<{ patient_number: string }>("SELECT patient_number FROM patients WHERE id = $1", [
      confirmedBooking!.patientId,
    ]);
    expect(bookedPatient.patient_number).toBe("BRW-07001");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7000n, 7001n);

    // Path 3: Walk-in visit arrival (`openVisitPatientFile` -> `resolveVisitPatientDetailed`) -> BRW-07002
    const walkInVisit = await db.addVisit({
      patientName: "مريض المسار الثالث زيارة مباشرة",
      patientPhone: "772007002",
      note: null,
      patientId: null,
    });
    const openedWalkIn = await db.openVisitPatientFile(walkInVisit.id);
    expect(openedWalkIn).toMatchObject({ ok: true, created: true });
    if (!openedWalkIn.ok) throw new Error("Expected walk-in patient file");
    const {
      rows: [walkInPatient],
    } = await sourcePool.query<{ patient_number: string }>("SELECT patient_number FROM patients WHERE id = $1", [
      openedWalkIn.patientId,
    ]);
    expect(walkInPatient.patient_number).toBe("BRW-07002");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7001n, 7002n);

    // Path 4: CSV batch import (`commitPatientImport`) -> BRW-07003
    const imported = await db.commitPatientImport({
      rows: [
        ["الاسم", "الهاتف"],
        ["مريض المسار الرابع استيراد", "772007003"],
      ],
      fileSha256: createHash("sha256").update("synthetic-b1-import").digest("hex"),
      fileName: "synthetic-b1.csv",
      today: "2026-11-30",
      includePossibleDuplicates: false,
      actor: "dr.aqlan",
      actorRole: "admin",
    });
    expect(imported.ok).toBe(true);
    if (!imported.ok) throw new Error("Import failed");
    expect(imported.created[0].patientNumber).toBe("BRW-07003");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7002n, 7003n);

    // Path 5: Direct `createPatient` (used by AI tool / server actions) -> BRW-07004
    const directCreated = await db.createPatient({
      fullName: "مريض المسار الخامس المباشر",
      phone: "772007004",
      altPhone: null,
      gender: "female",
      birthYear: 1998,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(directCreated.patientNumber).toBe("BRW-07004");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7003n, 7004n);

    // (e) Concurrency test: 12 parallel POST /api/patients requests produce strictly contiguous unique BRW-07005..BRW-07016!
    // Independent identities let each unconfirmed request pass ordinary duplicate review,
    // including when some parallel writes commit before the remaining checks run.
    const concurrentNames = ["Cedar Ash", "Acacia Elm", "Willow Maple", "Linden Alder",
      "Birch Olive", "Laurel Cypress", "Apricot Fir", "Beech Juniper",
      "Aspen Yew", "Plum Palm", "Rowan Spruce", "Pine Oak"];
    const parallelResponses = await Promise.all(
      concurrentNames.map((fullName, idx) => {
        const reqId = `register:${randomUUID()}`;
        return postPatientsRoute(
          new Request("http://localhost/api/patients", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": reqId },
            body: JSON.stringify({
              fullName,
              phone: `7730070${String(idx + 5).padStart(2, "0")}`,
              requestId: reqId,
            }),
          }),
        );
      }),
    );
    expect(parallelResponses.map(response => response.status)).toEqual(concurrentNames.map(() => 201));
    const parallelNumbers = (await Promise.all(parallelResponses.map((r) => r.json())))
      .map((p: { patientNumber: string }) => p.patientNumber)
      .sort();
    expect(parallelNumbers).toEqual(
      Array.from({ length: 12 }, (_, idx) => `BRW-${String(7005 + idx).padStart(5, "0")}`),
    );
    for (let n = 7005n; n <= 7016n; n += 1n) {
      await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, n - 1n, n);
    }
  }, 60_000);

  it("(g) survives older-backup restore without reusing numbers issued after the snapshot, and fences the old generation", async () => {
    const sourcePool = db.getPool();

    // Capture full clinic backup snapshot while highest patient is BRW-07016!
    let olderBackupSql = "";
    for await (const line of db.backupSqlLines()) {
      olderBackupSql += line;
    }
    expect(olderBackupSql).toContain("Managed patient numbering archive requires the managed restore schema");

    // Issue BRW-07017 and BRW-07018 AFTER the backup was taken!
    const postBackup1 = await db.createPatient({
      fullName: "مريض بعد النسخة الاحتياطية ١",
      phone: "774007017",
      altPhone: null,
      gender: "male",
      birthYear: 1990,
      address: null,
      medicalAlert: null,
      note: null,
    });
    const postBackup2 = await db.createPatient({
      fullName: "مريض بعد النسخة الاحتياطية ٢",
      phone: "774007018",
      altPhone: null,
      gender: "female",
      birthYear: 1991,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(postBackup1.patientNumber).toBe("BRW-07017");
    expect(postBackup2.patientNumber).toBe("BRW-07018");
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7016n, 7017n);
    await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7017n, 7018n);

    // Also simulate a rolled-back clinic reservation BRW-07019 that committed in the durable authority!
    const tx = await sourcePool.connect();
    try {
      await tx.query("BEGIN");
      const {
        rows: [rolled],
      } = await tx.query<{ n: string }>("SELECT public.aqlan_next_patient_number() AS n");
      expect(rolled.n).toBe("BRW-07019");
      await bridge.commitReserveToIndependentAuthority(sourceGen, "BRW", 7000n, 7018n, 7019n);
      await tx.query("ROLLBACK");
    } finally {
      tx.release();
    }

    // Also verify createIndependentPgReservationBackend against our real numbering_authority schema!
    const pgBackend = createIndependentPgReservationBackend(pglitePoolAdapter(authorityDb), "numbering_authority");
    expect(
      await reserveRestoredNumber(
        {
          prefix: "BRW",
          allocatedThrough: 7016n,
          historicalThrough: 7016n,
          pendingNext: null,
          historyComplete: true,
          revision: "r-b1-older-backup",
        },
        { lineage, generation: sourceGen },
        pgBackend,
      ),
    ).toEqual({ ok: true, prefix: "BRW", reserved: "7020" });

    // Switch generation in the independent durable authority -> fence old `sourceGen`!
    await queryAuthoritySuper(authorityDb, "SELECT numbering_authority.switch_generation($1, $2)", [lineage, targetGen]);
    await bridge.syncStateToClinicMirror(sourcePool, sourceGen);

    // Prove old source generation CANNOT continue issuing numbers after cutover!
    await expect(
      db.createPatient({
        fullName: "محاولة إصدار من النسخة القديمة بعد التحويل",
        phone: "774999999",
        altPhone: null,
        gender: "unknown",
        birthYear: null,
        address: null,
        medicalAlert: null,
        note: null,
      }),
    ).rejects.toMatchObject({ code: "55000" });

    // Destroy source clinic DB and restore the OLDER backup (stopped at BRW-07016) onto a fresh target DB!
    await db.resetPoolForTesting();
    await db.ensureSchema();
    const restoredPool = db.getPool();
    await restoredPool.query(PATIENT_NUMBERING_POLICY_SCHEMA_SQL);
    await restoredPool.query(
      "DO $r$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='recovery_app') THEN CREATE ROLE recovery_app LOGIN; END IF; END; $r$;",
    );
    await restoredPool.query(policyRangeSql);
    await restoredPool.query(
      `BEGIN;\nSET CONSTRAINTS ALL DEFERRED;\n${prepareBackupSql(olderBackupSql).dataSql}\nCOMMIT;`,
    );
    await bridge.installCutoverOnClinic(restoredPool, targetGen);

    // Post-backup patients BRW-07017..07020 are NOT in the restored table, YET readPatientNumbering jumps straight to 7021!
    const { rows: postRowsInTarget } = await restoredPool.query(
      "SELECT patient_number FROM patients WHERE patient_number IN ('BRW-07017', 'BRW-07018', 'BRW-07019', 'BRW-07020')",
    );
    expect(postRowsInTarget).toEqual([]);
    expect(await readPatientNumbering(restoredPool)).toEqual({
      prefix: "BRW",
      nextNumber: "7021",
      perPrefix: true,
    });

    // Historical P-00045 and invoice/receipt/voucher survived restore 100% intact!
    expect(
      (await restoredPool.query("SELECT patient_number FROM patients WHERE id = $1", [historicalPatient.id])).rows[0]
        .patient_number,
    ).toBe("P-00045");

    // Next patient registered on the restored target gets BRW-07021 — zero number reuse!
    cookieJar.token = signSession(receptionStaff, "reception");
    const afterRestoreKey = `register:${randomUUID()}`;
    const afterRestoreRes = await postPatientsRoute(
      new Request("http://localhost/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": afterRestoreKey },
        body: JSON.stringify({
          fullName: "أول مريض بعد استعادة النسخة الأقدم",
          phone: "775007021",
          requestId: afterRestoreKey,
        }),
      }),
    );
    expect(afterRestoreRes.status).toBe(201);
    expect((await afterRestoreRes.json()).patientNumber).toBe("BRW-07021");
  }, 60_000);

  it("(i) verifies zero-drift baseline schema contract and safe pre-custom-series rollback compatibility", async () => {
    // 1. Fresh ensureSchema() has ZERO structural drift against schema/current-schema-contract.pg18.json!
    await db.resetPoolForTesting();
    await db.ensureSchema();
    const freshPool = db.getPool();
    const baselineFresh = await introspectSchema(freshPool);
    expect(structuralDiffs(committedContract, baselineFresh)).toEqual([]);

    // 2. Install cutover under P, issue P-07001, then rehearse rollback -> zero structural drift & sequence preserved!
    const rbLineage = "synthetic_b1_rollback_lineage_01";
    const rbGen = "synthetic_b1_rollback_gen_01";
    await queryAuthoritySuper(authorityDb, "SELECT numbering_authority.enroll_lineage($1, $2, 7000, 7000, true)", [
      rbLineage,
      rbGen,
    ]);
    const rbBridge = new IndependentAuthorityBridge(authorityDb, rbLineage);
    await freshPool.query(PATIENT_NUMBERING_POLICY_SCHEMA_SQL);
    await rbBridge.installCutoverOnClinic(freshPool, rbGen);

    const p1 = await db.createPatient({
      fullName: "مريض قبل التراجع ١",
      phone: "776007000",
      altPhone: null,
      gender: "male",
      birthYear: 1990,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(p1.patientNumber).toBe("P-07001");
    await rbBridge.commitReserveToIndependentAuthority(rbGen, "P", 7000n, 7000n, 7001n);

    // Sync sequence & drop cutover overlay (mirroring scripts/numbering-authority.mjs rollback-clinic-bridge)
    await freshPool.query(`
      SELECT pg_catalog.setval('public.patient_number_seq'::regclass, greatest(last_value, 7001), true)
        FROM public.patient_number_seq;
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
      DROP SCHEMA IF EXISTS numbering_bridge CASCADE;
    `);

    const afterRollbackContract = await introspectSchema(freshPool);
    expect(structuralDiffs(committedContract, afterRollbackContract)).toEqual([]);

    // Legacy allocator continues seamlessly from P-07002 without colliding with P-07001!
    const pAfterRollback = await db.createPatient({
      fullName: "مريض بعد التراجع إلى خط الأساس",
      phone: "776007002",
      altPhone: null,
      gender: "female",
      birthYear: 1995,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect(pAfterRollback.patientNumber).toBe("P-07002");
  }, 60_000);
});
