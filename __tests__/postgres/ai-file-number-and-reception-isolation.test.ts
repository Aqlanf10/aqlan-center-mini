import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminClient, assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";
import type { SessionPayload } from "../../lib/auth";
import type { ActionButton, KpiCard } from "../../lib/ai-tools/types";

/**
 * تكامل PostgreSQL 18 المعزول (`aqlan_b3_assistant_isolation`) للمساعد (#637):
 * يتحقق على محرك PostgreSQL الفعلي من فصل المعرّف الداخلي عن رقم الملف الظاهر،
 * والمطابقة الدقيقة للرقم الورقي القصير والبادئة `BRW`، ومنع التخمين عند اشتراك الأسرة
 * في هاتف واحد، وإنفاذ صلاحيات الاستقبال الحية، وعدم إظهار المديونية الأجنبية كأنها مسدّدة،
 * مع إسقاط القاعدة المؤقتة حتماً عند الانتهاء.
 */

const DB_NAME = "aqlan_b3_assistant_isolation";
assertRealPostgresUrl();
stubPostgresEnv();
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "batch3-pg-session-secret-0123456789abcdef";
process.env.DATABASE_URL = await createIsolatedDatabase(DB_NAME);

const authState = vi.hoisted(() => ({
  session: null as SessionPayload | null,
}));

vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/session")>()),
  requireSession: async () => authState.session,
}));

const db = await import("../../lib/db");
const authLib = await import("../../lib/auth");
const chatRoute = await import("../../app/api/ai/chat/route");

interface ChatBody {
  ok?: boolean;
  answer?: string;
  reply?: string;
  intent?: string;
  sourceType?: string;
  patientIdAccessed?: number;
  cards?: KpiCard[];
  actions?: ActionButton[];
  confirmation?: unknown;
}

const q = async <R = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await db.getPool().query(sql, values)).rows as R[];

let receptionSession: SessionPayload;
let outboundFetchCalls = 0;
const savedFetch = globalThis.fetch;

async function ask(session: SessionPayload, body: Record<string, unknown>) {
  authState.session = session;
  const response = await chatRoute.POST(
    new Request("http://127.0.0.1:3334/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    data: (await response.json()) as ChatBody,
  };
}

beforeAll(async () => {
  globalThis.fetch = (async () => {
    outboundFetchCalls += 1;
    throw new Error("External network call prohibited");
  }) as typeof fetch;

  await db.ensureSchema();
  await q(
    `INSERT INTO ai_settings (id, enabled, provider, base_url, model, api_key_enc, updated_by, updated_at)
     VALUES (1, TRUE, 'custom', '', 'local-deterministic', NULL, 'b3-pg', NOW())
     ON CONFLICT (id) DO UPDATE SET enabled = TRUE, api_key_enc = NULL, base_url = ''`,
  );
  await q(`DELETE FROM ai_providers`);
  await q(
    `INSERT INTO settings (key, value)
     VALUES ('finance.rate.SAR', '140'), ('finance.rate.USD', '530'), ('ai.clinical_external', 'false')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
  db.invalidateSettingsCache();

  const hash = await authLib.hashPassword("SyntheticPg#2026");
  const [{ id: recId }] = await q<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
     VALUES ('b3_pg_reception', 'استقبال تجريبي', $1, 'reception', TRUE, $2) RETURNING id`,
    [hash, JSON.stringify({ canUseAiChat: true, canCollectPayments: true })],
  );
  receptionSession = {
    userId: recId,
    username: "b3_pg_reception",
    role: "reception",
    credentialVersion: authLib.sessionCredentialVersion(hash),
    expiresAt: Date.now() + 3_600_000,
  };

  await q(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert)
     OVERRIDING SYSTEM VALUE
     VALUES
       (45, 'BRW-09999', 'سالم المعرف الداخلي PG', '770100045', 'male', 'تنبيه داخلي'),
       (46, 'BRW-08888', 'خالد المعرف الداخلي PG', '770100046', 'male', NULL),
       (502, '45', 'نبيل الملف الورقي PG', '771999502', 'male', 'حساسية بنسلين سرية PG'),
       (601, 'BRW-01500', 'ماجد السعودي PG', '772601500', 'male', NULL),
       (602, 'BRW-7000', 'هدى الدولار PG', '772607000', 'female', NULL),
       (701, 'BRW-03001', 'فؤاد الأب PG', '777555111', 'male', NULL),
       (702, 'BRW-03002', 'سميرة الأم PG', '0777555111', 'female', NULL),
       (703, '312', 'ريان الابن PG', NULL, 'male', NULL)`,
  );
  await q(`UPDATE patients SET guardian_phone = '+967 777 555 111' WHERE id = 703`);
  for (let i = 1; i <= 12; i += 1) {
    await q(
      `INSERT INTO patients (id, patient_number, full_name, phone, gender)
       OVERRIDING SYSTEM VALUE
       VALUES ($1, $2, $3, $4, 'male')`,
      [200 + i, `BRW-02${String(i).padStart(3, "0")}`, `تعبئة PG ${i}`, `7700045${String(i).padStart(2, "0")}`],
    );
  }
  await q(`SELECT setval(pg_get_serial_sequence('patients', 'id'), 1000, true)`);

  await q(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('PG-SAR-1', 601, 35000, 0, 'open', 'SAR')`,
  );
  const shift = await db.openShift({ openedBy: "b3_pg_reception", opening: { YER: 0, SAR: 0, USD: 0 } });
  if (!shift) throw new Error("Failed to open synthetic cashier shift");
  const [{ id: yerInv }] = await q<{ id: number }>(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('PG-YER-PAID', 602, 20000, 0, 'paid', 'YER') RETURNING id`,
  );
  await q(
    `INSERT INTO payments (receipt_number, shift_id, patient_id, invoice_id, amount_minor, currency, exchange_rate, base_amount_minor, method, kind)
     VALUES ('PG-R-YER', $1, 602, $2, 20000, 'YER', 1, 20000, 'cash', 'payment')`,
    [shift.id, yerInv],
  );
  await q(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('PG-USD-OPEN', 602, 15000, 0, 'open', 'USD')`,
  );
}, 180_000);

beforeEach(async () => {
  await q(`DELETE FROM login_limits`);
});

afterAll(async () => {
  globalThis.fetch = savedFetch;
  try {
    await db.resetPoolForTesting();
  } finally {
    const admin = adminClient("postgres");
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }
});

describe("PostgreSQL 18 isolation: Batch 3 (#637) assistant verification", () => {
  it("resolves short paper and BRW file numbers from DB without internal-ID confusion, guesses nothing on shared phones, enforces reception RBAC, and preserves foreign-currency debt", async () => {
    const paper = await ask(receptionSession, { message: "ملف 45" });
    expect(paper.status).toBe(200);
    expect(paper.data.patientIdAccessed).toBe(502);
    expect(paper.data.answer).toContain("نبيل الملف الورقي PG");
    expect(JSON.stringify(paper.data)).not.toContain("BRW-09999");
    expect(JSON.stringify(paper.data)).not.toContain("حساسية بنسلين سرية PG");
    expect(paper.data.actions?.some((a) => a.actionType === "print")).toBe(false);

    const internalOnly = await ask(receptionSession, { message: "46" });
    expect(internalOnly.data.patientIdAccessed).toBeUndefined();
    expect(JSON.stringify(internalOnly.data)).not.toContain("BRW-08888");

    const brwSar = await ask(receptionSession, { message: "BRW-01500" });
    expect(brwSar.data.patientIdAccessed).toBe(601);
    expect(brwSar.data.cards?.find((c) => c.title === "الحساب الحالي")?.tone).toBe("warn");
    expect(JSON.stringify(brwSar.data)).toContain("350.00 ر.س");
    expect(JSON.stringify(brwSar.data)).not.toContain("مسدّد");

    const brwUsd = await ask(receptionSession, { message: "ملف BRW-7000" });
    expect(brwUsd.data.patientIdAccessed).toBe(602);
    expect(brwUsd.data.cards?.find((c) => c.title === "الحساب الحالي")?.tone).toBe("warn");
    expect(JSON.stringify(brwUsd.data)).toContain("150.00 $");
    expect(JSON.stringify(brwUsd.data)).not.toContain("مسدّد");

    const sharedPhone = await ask(receptionSession, { message: "777555111" });
    expect(sharedPhone.data.patientIdAccessed).toBeUndefined();
    expect(sharedPhone.data.answer).toContain("BRW-03001");
    expect(sharedPhone.data.answer).toContain("BRW-03002");
    expect(sharedPhone.data.answer).toContain("312");

    const deniedFinance = await ask(receptionSession, { message: "كم دخل المركز اليوم؟" });
    expect(deniedFinance.data.answer).toMatch(/تنبيه أمني|غير مصرح/);

    await q(`UPDATE users SET permissions = $1 WHERE username = 'b3_pg_reception'`, [
      JSON.stringify({ canUseAiChat: false }),
    ]);
    const revoked = await ask(receptionSession, { message: "ملف 45" });
    expect(revoked.status).toBe(403);

    expect(outboundFetchCalls).toBe(0);
  });
});
