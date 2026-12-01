import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { hashPassword } from "../../lib/auth";
import { authedMutation, baseUrl, harness, loginStaff, type Session } from "./_server";

/**
 * رحلة HTTP الحية على التطبيق المبني لحساب استقبال تجريبي متصل (#637):
 * - فصل رقم الملف الورقي القصير عن المعرّف الداخلي `patients.id`
 * - مطابقة دقيقة لرقم `BRW` من قاعدة البيانات
 * - عدم اختيار ملف بالتخمين عند اشتراك أفراد أسرة في هاتف واحد
 * - التزام المساعد بصلاحيات الاستقبال الحية + رفض 403 فوري عند سحب الصلاحية
 * - عدم ظهور الرصيد المستحق بعملة أجنبية (`SAR` / `USD`) كأنه مسدّد
 * - بدون مفتاح مزود خارجي (`api_key_enc = NULL`) وبدون إرسال أي بيانات مرضى
 */

const stamp = Date.now();
let db: Client;
let recSession: Pick<Session, "cookie">;
let removablePatientIds: number[] = [];
let recUserId = 0;

interface ChatPayload {
  ok?: boolean;
  answer?: string;
  reply?: string;
  intent?: string;
  sourceType?: string;
  patientIdAccessed?: number;
  cards?: Array<{ title: string; value: string; tone?: string }>;
  actions?: Array<{ label: string; href: string; actionType: string }>;
  confirmation?: unknown;
  message?: string;
}

async function chat(message: string) {
  const res = await authedMutation("/api/ai/chat", recSession, "POST", JSON.stringify({ message }));
  const payload = (await res.json().catch(() => ({}))) as ChatPayload;
  return { status: res.status, payload };
}

beforeAll(async () => {
  await harness();
  const state = JSON.parse(readFileSync(join(process.cwd(), ".sec-http-state.json"), "utf8")) as { dbUrl: string };
  db = new Client({ connectionString: state.dbUrl, ssl: false });
  await db.connect();

  // تعطيل أي مفتاح خارجي في ai_settings و ai_providers لضمان صفر اتصال خارجي
  await db.query(
    `INSERT INTO ai_settings (id, enabled, provider, base_url, model, api_key_enc, updated_by, updated_at)
     VALUES (1, TRUE, 'custom', '', 'local-deterministic', NULL, 'b3-sec-http', NOW())
     ON CONFLICT (id) DO UPDATE SET enabled = TRUE, api_key_enc = NULL, base_url = ''`,
  );
  await db.query(`DELETE FROM ai_providers WHERE id LIKE 'b3-%' OR id = 'sec-forced-fail'`);
  await db.query(
    `INSERT INTO settings (key, value)
     VALUES ('finance.rate.SAR', '140'), ('finance.rate.USD', '530'), ('ai.clinical_external', 'false')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );

  const recUsername = `b3_live_reception_${stamp}`;
  const passHash = await hashPassword("SecB3Rec#2026");
  const { rows: [uRow] } = await db.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
     VALUES ($1, 'استقبال الاختبار المتصل', $2, 'reception', TRUE, $3)
     RETURNING id`,
    [recUsername, passHash, JSON.stringify({ canUseAiChat: true, canCollectPayments: true })],
  );
  recUserId = uRow.id;
  recSession = await loginStaff(recUsername, "SecB3Rec#2026");

  // مريضان بمعرّف داخلي صريح عالٍ بعيد عن متسلسلة الاختبارات (89045 / 89046) ومريض آخر رقمه الورقي القصير '89045'
  const p1 = await db.query<{ id: number }>(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert)
     OVERRIDING SYSTEM VALUE
     VALUES (89045, 'BRW-B3-89045', 'مراجع المعرف الداخلي 89045', '778189045', 'male', NULL)
     RETURNING id`,
  );
  const p2 = await db.query<{ id: number }>(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert)
     OVERRIDING SYSTEM VALUE
     VALUES (89046, 'BRW-B3-89046', 'مراجع المعرف الداخلي 89046', '778189046', 'male', NULL)
     RETURNING id`,
  );
  const pPaper = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, phone, gender, medical_alert)
     VALUES ('89045', 'مراجع الرقم الورقي القصير 89045', '778289045', 'male', 'تنبيه طبي سري للاستقبال')
     RETURNING id`,
  );
  const pSar = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, phone, gender)
     VALUES ('BRW-01500', 'مراجع الرصيد السعودي', '778301500', 'male')
     ON CONFLICT (patient_number) DO UPDATE SET full_name = EXCLUDED.full_name
     RETURNING id`,
  );
  const pUsd = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, phone, gender)
     VALUES ('BRW-7000', 'مراجعة الرصيد الدولاري', '778307000', 'female')
     ON CONFLICT (patient_number) DO UPDATE SET full_name = EXCLUDED.full_name
     RETURNING id`,
  );
  const f1 = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, phone, gender)
     VALUES ('BRW-03101', 'والد الأسرة المشتركة', '778555111', 'male')
     RETURNING id`,
  );
  const f2 = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, phone, gender)
     VALUES ('BRW-03102', 'والدة الأسرة المشتركة', '0778555111', 'female')
     RETURNING id`,
  );
  const f3 = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name, guardian_phone, gender)
     VALUES ('319', 'طفل الأسرة المشتركة', '+967 778 555 111', 'male')
     RETURNING id`,
  );
  removablePatientIds = [p1.rows[0].id, p2.rows[0].id, pPaper.rows[0].id, f1.rows[0].id, f2.rows[0].id, f3.rows[0].id];

  for (let i = 1; i <= 10; i += 1) {
    const filler = await db.query<{ id: number }>(
      `INSERT INTO patients (patient_number, full_name, phone, gender)
       VALUES ($1, $2, $3, 'male') RETURNING id`,
      [`BRW-B3F-${String(i).padStart(2, "0")}`, `حشد هاتف ${i}`, `7789045${String(i).padStart(2, "0")}`],
    );
    removablePatientIds.push(filler.rows[0].id);
  }

  // قراءة الوردية المفتوحة القائمة أولاً، ولا تُفتح وردية جديدة إلا إذا لم توجد وردية مفتوحة
  let openShiftRow = (
    await db.query<{ id: number }>(
      `SELECT id FROM cashier_shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1`,
    )
  ).rows[0];
  if (!openShiftRow) {
    const insertedShift = await db.query<{ id: number }>(
      `INSERT INTO cashier_shifts (opened_by, opening_yer, opening_sar, opening_usd, status)
       VALUES ($1, 0, 0, 0, 'open')
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [recUsername],
    );
    openShiftRow =
      insertedShift.rows[0] ??
      (
        await db.query<{ id: number }>(
          `SELECT id FROM cashier_shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1`,
        )
      ).rows[0];
  }

  await db.query(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency, created_at)
     VALUES ('B3-HTTP-SAR', $1, 35000, 0, 'open', 'SAR', '2024-03-10T10:00:00Z')
     ON CONFLICT (invoice_number) DO NOTHING`,
    [pSar.rows[0].id],
  );
  await db.query(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency, created_at)
     VALUES ('B3-HTTP-YER', $1, 20000, 0, 'paid', 'YER', '2024-03-10T10:00:00Z')
     ON CONFLICT (invoice_number) DO NOTHING`,
    [pUsd.rows[0].id],
  );
  const { rows: [yerPaid] } = await db.query<{ id: number }>(
    `SELECT id FROM invoices WHERE invoice_number = 'B3-HTTP-YER' LIMIT 1`,
  );
  await db.query(
    `INSERT INTO payments (receipt_number, shift_id, patient_id, invoice_id, amount_minor, currency, exchange_rate, base_amount_minor, method, kind, created_at)
     VALUES ('B3-HTTP-R-YER', $1, $2, $3, 20000, 'YER', 1, 20000, 'cash', 'payment', '2024-03-10T10:05:00Z')
     ON CONFLICT (receipt_number) DO NOTHING`,
    [openShiftRow.id, pUsd.rows[0].id, yerPaid.id],
  );
  await db.query(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency, created_at)
     VALUES ('B3-HTTP-USD', $1, 15000, 0, 'open', 'USD', '2024-03-10T10:10:00Z')
     ON CONFLICT (invoice_number) DO NOTHING`,
    [pUsd.rows[0].id],
  );
}, 240_000);

afterAll(async () => {
  if (db) {
    // حذف المرضى غير المرتبطين بقيود محاسبية append-only فقط لتجنب إطلاق قوادح الحماية أو تعارض المفاتيح
    if (removablePatientIds.length > 0) {
      await db.query(`DELETE FROM patients WHERE id = ANY($1::int[])`, [removablePatientIds]).catch(() => null);
    }
    if (recUserId > 0) {
      await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [recUserId]).catch(() => null);
    }
    await db.query(`UPDATE ai_settings SET enabled = FALSE, api_key_enc = NULL WHERE id = 1`).catch(() => null);
    await db.end().catch(() => null);
  }
});

describe("Built-app HTTP journey: connected Reception account (#637)", () => {
  it("separates short paper number from internal ID, matches BRW prefixes exactly, never guesses on shared family phones, enforces reception RBAC, and shows foreign-currency debt accurately", async () => {
    expect(baseUrl).toContain("127.0.0.1");

    const paper = await chat("ملف 89045");
    expect(paper.status).toBe(200);
    expect(paper.payload.answer).toContain("مراجع الرقم الورقي القصير 89045");
    expect(JSON.stringify(paper.payload)).not.toContain("مراجع المعرف الداخلي 89045");
    expect(JSON.stringify(paper.payload)).not.toContain("تنبيه طبي سري للاستقبال");
    expect(paper.payload.actions?.some((a) => a.actionType === "print")).toBe(false);
    expect(paper.payload.sourceType).not.toBe("external_ai");

    const unmatchedInternal = await chat("89046");
    expect(unmatchedInternal.status).toBe(200);
    expect(unmatchedInternal.payload.patientIdAccessed).toBeUndefined();
    expect(JSON.stringify(unmatchedInternal.payload)).not.toContain("مراجع المعرف الداخلي 89046");

    const brwSar = await chat("BRW-01500");
    expect(brwSar.status).toBe(200);
    expect(brwSar.payload.cards?.find((c) => c.title === "الحساب الحالي")?.tone).toBe("warn");
    expect(JSON.stringify(brwSar.payload)).toContain("350.00 ر.س");
    expect(JSON.stringify(brwSar.payload)).not.toContain("مسدّد");

    const brwUsd = await chat("ملف BRW-7000");
    expect(brwUsd.status).toBe(200);
    expect(brwUsd.payload.cards?.find((c) => c.title === "الحساب الحالي")?.tone).toBe("warn");
    expect(JSON.stringify(brwUsd.payload)).toContain("150.00 $");
    expect(JSON.stringify(brwUsd.payload)).not.toContain("مسدّد");

    const family = await chat("778555111");
    expect(family.status).toBe(200);
    expect(family.payload.patientIdAccessed).toBeUndefined();
    expect(family.payload.answer).toContain("BRW-03101");
    expect(family.payload.answer).toContain("BRW-03102");
    expect(family.payload.answer).toContain("319");

    const deniedFinance = await chat("كم دخل المركز اليوم؟");
    expect(deniedFinance.status).toBe(200);
    expect(deniedFinance.payload.answer).toMatch(/تنبيه أمني|غير مصرح/);

    const deniedClinical = await chat("ما هي جرعة أموكسيسيلين للبالغين؟");
    expect(deniedClinical.status).toBe(200);
    expect(deniedClinical.payload.intent).toBe("clinical_scope_rejection");

    await db.query(`UPDATE users SET permissions = $1 WHERE id = $2`, [
      JSON.stringify({ canUseAiChat: false }),
      recUserId,
    ]);
    const revoked = await chat("ملف 89045");
    expect(revoked.status).toBe(403);
  });
});
