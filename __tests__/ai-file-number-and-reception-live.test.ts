import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { KpiCard, ActionButton } from "../lib/ai-tools/types";

/**
 * تحقق متكامل ببيانات اصطناعية على محرك SQL الحقيقي (PGlite) ومسار POST /api/ai/chat الفعلي:
 * 1. فصل رقم الملف الظاهر (`patients.patient_number`) عن المعرّف الداخلي (`patients.id`).
 * 2. مطابقة دقيقة من قاعدة البيانات للرقم الورقي القصير والرقم ذي البادئة `BRW` دون قائمة بحث تقريبية محدودة.
 * 3. عدم اختيار أي ملف بالتخمين عند الالتباس (أفراد أسرة يشتركون في هاتف واحد أو تضارب حالة الأحرف).
 * 4. التزام المساعد الحي بصلاحيات موظف الاستقبال المتصل والرفض الفوري عند سحب الصلاحية في نفس الجلسة.
 * 5. ظهور الرصيد المستحق بعملة أجنبية (`SAR` / `USD`) كمستحق دون أن يبدو مسدّداً حتى لو سُدّد حساب العملة الأساسية.
 * 6. صفر مفاتيح مزود خارجي وصفر طلبات شبكة خارجية.
 */

process.env.SESSION_SECRET = "batch3-synthetic-session-secret-0123456789abcdef";
process.env.USE_LOCAL_DB = "true";
process.env.DATABASE_URL = "";
delete process.env.RAILWAY_PROJECT_ID;

const authState = vi.hoisted(() => ({
  session: null as SessionPayload | null,
}));

vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/session")>()),
  requireSession: async () => authState.session,
}));

const db = await import("../lib/db");
const authLib = await import("../lib/auth");
const chatRoute = await import("../app/api/ai/chat/route");

interface ChatResponseBody {
  ok?: boolean;
  message?: string;
  reply?: string;
  answer?: string;
  intent?: string;
  sourceType?: string;
  patientIdAccessed?: number;
  cards?: KpiCard[];
  actions?: ActionButton[];
  confirmation?: unknown;
  data?: unknown;
}

const query = async <R = Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await db.getPool().query(sql, values)).rows as R[];

let receptionSession: SessionPayload;
let doctorASession: SessionPayload;
let adminSession: SessionPayload;
let outboundFetchCount = 0;
const originalFetch = globalThis.fetch;

async function postChat(
  session: SessionPayload,
  body: Record<string, unknown>,
): Promise<{ status: number; data: ChatResponseBody }> {
  authState.session = session;
  const response = await chatRoute.POST(
    new Request("http://127.0.0.1:3333/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const data = (await response.json()) as ChatResponseBody;
  return { status: response.status, data };
}

beforeAll(async () => {
  globalThis.fetch = (async () => {
    outboundFetchCount += 1;
    throw new Error("Outbound network call strictly forbidden during assistant test");
  }) as typeof fetch;

  await db.ensureSchema();

  // خدمة المساعد مفعّلة محلياً بدون أي مفتاح مزود خارجي (api_key_enc = NULL)
  await query(
    `INSERT INTO ai_settings (id, enabled, provider, base_url, model, api_key_enc, updated_by, updated_at)
     VALUES (1, TRUE, 'custom', '', 'local-deterministic', NULL, 'synthetic-setup', NOW())
     ON CONFLICT (id) DO UPDATE SET enabled = TRUE, api_key_enc = NULL, base_url = ''`,
  );
  await query(`DELETE FROM ai_providers`);
  await query(
    `INSERT INTO settings (key, value)
     VALUES ('finance.rate.SAR', '140'), ('finance.rate.USD', '530'), ('ai.clinical_external', 'false')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
  db.invalidateSettingsCache();

  const passwordHash = await authLib.hashPassword("Synthetic#Pass2026");

  const [{ id: doctorAPartyId }] = await query<{ id: number }>(
    `INSERT INTO parties (name, kind, is_active) VALUES ('طبيب اصطناعي أ', 'doctor', TRUE) RETURNING id`,
  );
  const [{ id: doctorBPartyId }] = await query<{ id: number }>(
    `INSERT INTO parties (name, kind, is_active) VALUES ('طبيب اصطناعي ب', 'doctor', TRUE) RETURNING id`,
  );

  const insertUser = async (
    username: string,
    role: string,
    partyId: number | null,
    permissions: Record<string, unknown> | null,
  ): Promise<SessionPayload> => {
    const [{ id }] = await query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, party_id, is_active, permissions)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6) RETURNING id`,
      [username, `حساب ${username}`, passwordHash, role, partyId, permissions ? JSON.stringify(permissions) : null],
    );
    return {
      userId: id,
      username,
      role,
      partyId,
      credentialVersion: authLib.sessionCredentialVersion(passwordHash),
      expiresAt: Date.now() + 3_600_000,
    };
  };

  adminSession = await insertUser("b3_admin", "admin", null, null);
  receptionSession = await insertUser("b3_reception", "reception", null, {
    canUseAiChat: true,
    canCollectPayments: true,
    canPrintOwnReceipts: true,
  });
  doctorASession = await insertUser("b3_doctor_a", "doctor", doctorAPartyId, {
    canUseAiChat: true,
    canViewAllPatients: false,
  });

  // أ) فصل المعرّف الداخلي عن رقم الملف الورقي القصير + حشد أرقام هواتف تحوي "45" لتجاوز أي LIMIT 8 تقريبي
  await query(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert, primary_doctor_id)
     OVERRIDING SYSTEM VALUE
     VALUES
       (45, 'BRW-09999', 'سالم المعرف الداخلي اصطناعي', '770100045', 'male', 'تنبيه داخلي 45', $1),
       (46, 'BRW-08888', 'خالد المعرف الداخلي اصطناعي', '770100046', 'male', NULL, $1)`,
    [doctorAPartyId],
  );

  for (let idx = 1; idx <= 14; idx += 1) {
    const fillerId = 200 + idx;
    const fillerPhone = `7700045${String(idx).padStart(2, "0")}`;
    await query(
      `INSERT INTO patients (id, patient_number, full_name, phone, gender)
       OVERRIDING SYSTEM VALUE
       VALUES ($1, $2, $3, $4, 'male')`,
      [fillerId, `BRW-02${String(idx).padStart(3, "0")}`, `مراجع تعبئة ${idx}`, fillerPhone],
    );
  }

  // المريض ذو الرقم الورقي القصير الظاهر '45' ومعرّفه الداخلي 502 (ومعه تنبيه وزيارة للتحقق من حجب السريريات عن الاستقبال)
  await query(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, medical_alert, primary_doctor_id)
     OVERRIDING SYSTEM VALUE
     VALUES (502, '45', 'نبيل الملف الورقي اصطناعي', '771999502', 'male', 'حساسية بنسلين سرية للغاية', $1)`,
    [doctorBPartyId],
  );
  await query(
    `INSERT INTO visits (patient_name, patient_id, doctor_id, status, note)
     VALUES ('نبيل الملف الورقي اصطناعي', 502, $1, 'done', 'ملاحظة سريرية داخلية خاصة')`,
    [doctorBPartyId],
  );

  // ب + هـ) ملفات ذات بادئة BRW مع مديونيات بالعملات الأجنبية (SAR و USD)
  await query(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, primary_doctor_id)
     OVERRIDING SYSTEM VALUE
     VALUES
       (601, 'BRW-01500', 'ماجد البادئة السعودي اصطناعي', '772601500', 'male', $1),
       (602, 'BRW-7000', 'هدى البادئة الدولار اصطناعية', '772607000', 'female', $1)`,
    [doctorAPartyId],
  );

  // ماجد (601): لا نشاط باليمني + فاتورة مفتوحة 350.00 ر.س (35000 هللة)
  await query(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('INV-B3-SAR-1', 601, 35000, 0, 'open', 'SAR')`,
  );

  // هدى (602): فاتورة يمنية سابقة مسدّدة بالكامل (20,000 ر.ي) + فاتورة دولارية مفتوحة غير مسدّدة (150.00 $ = 15000 سنت)
  const shift = await db.openShift({ openedBy: adminSession.username, opening: { YER: 0, SAR: 0, USD: 0 } });
  if (!shift) throw new Error("Failed to open synthetic cashier shift");
  const [{ id: paidYerInvoiceId }] = await query<{ id: number }>(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('INV-B3-YER-PAID', 602, 20000, 0, 'paid', 'YER') RETURNING id`,
  );
  await query(
    `INSERT INTO payments (receipt_number, shift_id, patient_id, invoice_id, amount_minor, currency, exchange_rate, base_amount_minor, method, kind)
     VALUES ('R-B3-YER-PAID', $1, 602, $2, 20000, 'YER', 1, 20000, 'cash', 'payment')`,
    [shift.id, paidYerInvoiceId],
  );
  await query(
    `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, status, base_currency)
     VALUES ('INV-B3-USD-OPEN', 602, 15000, 0, 'open', 'USD')`,
  );

  // ج) أسرة اصطناعية يشترك أفرادها الثلاثة في هاتف واحد (777555111) بصيغ إدخال مختلفة
  const [{ id: familyId }] = await query<{ id: number }>(
    `INSERT INTO patient_families (name, guarantor_name, guarantor_phone, created_by)
     VALUES ('أسرة الهاتف المشترك الاصطناعية', 'رب الأسرة الاصطناعي', '777555111', 'b3_reception')
     RETURNING id`,
  );
  await query(
    `INSERT INTO patients (id, patient_number, full_name, phone, guardian_phone, gender, family_id, family_role, medical_alert)
     OVERRIDING SYSTEM VALUE
     VALUES
       (701, 'BRW-03001', 'فؤاد الأسرة الأب اصطناعي', '777555111', NULL, 'male', $1, 'head', 'ضغط مرتفع سري'),
       (702, 'BRW-03002', 'سميرة الأسرة الأم اصطناعية', '0777555111', NULL, 'female', $1, 'spouse', NULL),
       (703, '312', 'ريان الأسرة الابن اصطناعي', NULL, '+967 777 555 111', 'male', $1, 'child', NULL)`,
    [familyId],
  );

  // تضارب أرشيفي بحالة الأحرف لرقمين مختلفين (للتحقق من الرفض المغلق دون تخمين)
  await query(
    `INSERT INTO patients (id, patient_number, full_name, phone, gender, primary_doctor_id)
     OVERRIDING SYSTEM VALUE
     VALUES
       (801, 'BRW-04444', 'ملف متضارب أول اصطناعي', '774000801', 'male', $1),
       (802, 'brw-04444', 'ملف متضارب ثان اصطناعي', '774000802', 'male', $2)`,
    [doctorAPartyId, doctorBPartyId],
  );

  await query(`SELECT setval(pg_get_serial_sequence('patients', 'id'), 1000, true)`);
}, 120_000);

beforeEach(async () => {
  // تصفير عدّاد حدّ المعدل بين سيناريوهات الاختبار مع الإبقاء على بيانات المرضى
  await query(`DELETE FROM login_limits`);
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await db.resetPoolForTesting();
});

describe("Batch 3 (#637): المساعد — فصل رقم الملف الظاهر، الدقة من القاعدة، منع التخمين، صلاحيات الاستقبال، والعملات الأجنبية", () => {
  it("أ) يفصل رقم الملف الورقي القصير عن المعرّف الداخلي ولا يضيع وسط نتائج الهاتف التقريبية", async () => {
    for (const msg of ["45", "ملف 45", "رقم الملف 45"]) {
      const { status, data } = await postChat(receptionSession, { message: msg });
      expect(status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.patientIdAccessed).toBe(502);
      expect(data.answer).toContain("نبيل الملف الورقي اصطناعي");
      expect(data.answer).toContain("`45`");
      // لا يفتح أبداً المريض ذا المعرّف الداخلي id=45 (BRW-09999)
      expect(data.answer).not.toContain("سالم المعرف الداخلي اصطناعي");
      expect(data.answer).not.toContain("BRW-09999");
      expect(data.sourceType).not.toBe("external_ai");
    }

    // المريض ذو id=46 رقمه الظاهر BRW-08888 ولا يوجد أي مريض رقمه الظاهر '46' => لا يُفتح id=46 أبداً
    for (const msg of ["46", "ملف 46", "المريض رقم 46"]) {
      const { status, data } = await postChat(receptionSession, { message: msg });
      expect(status).toBe(200);
      expect(data.patientIdAccessed).toBeUndefined();
      expect(JSON.stringify(data)).not.toContain("خالد المعرف الداخلي اصطناعي");
      expect(JSON.stringify(data)).not.toContain("BRW-08888");
    }

    // الطبيب أ لا يملك المريض 502 (المسند للطبيب ب) => رفض غير كاشف عند السؤال عن ملف 45
    const deniedDoctor = await postChat(doctorASession, { message: "ملف 45" });
    expect(deniedDoctor.status).toBe(200);
    expect(deniedDoctor.data.patientIdAccessed).toBeUndefined();
    expect(JSON.stringify(deniedDoctor.data)).not.toContain("نبيل الملف الورقي اصطناعي");
    expect(deniedDoctor.data.answer).toContain("ليس لديك صلاحية");
  });

  it("ب) يطابق الأرقام ذات البادئة BRW بدقة من قاعدة البيانات ويرفض غير الموجود أو المتضارب دون تخمين", async () => {
    for (const [msg, expectedId, expectedName, expectedCode] of [
      ["BRW-01500", 601, "ماجد البادئة السعودي اصطناعي", "BRW-01500"],
      ["brw-01500", 601, "ماجد البادئة السعودي اصطناعي", "BRW-01500"],
      ["ملف BRW-7000", 602, "هدى البادئة الدولار اصطناعية", "BRW-7000"],
    ] as const) {
      const { status, data } = await postChat(receptionSession, { message: msg });
      expect(status).toBe(200);
      expect(data.patientIdAccessed).toBe(expectedId);
      expect(data.answer).toContain(expectedName);
      expect(data.answer).toContain(expectedCode);
    }

    // رقم ذو بادئة غير مسجل => فشل مغلق بلا تعويض تقريبي
    const missingBrw = await postChat(receptionSession, { message: "BRW-09111" });
    expect(missingBrw.status).toBe(200);
    expect(missingBrw.data.patientIdAccessed).toBeUndefined();
    expect(missingBrw.data.cards).toBeUndefined();

    // تضارب حالة الأحرف (BRW-04444 و brw-04444) => لا تخمين ولا اختيار لأحدهما
    const conflictingBrw = await postChat(receptionSession, { message: "BRW-04444" });
    expect(conflictingBrw.status).toBe(200);
    expect(conflictingBrw.data.patientIdAccessed).toBeUndefined();
    expect(JSON.stringify(conflictingBrw.data)).not.toContain("ملف متضارب");
  });

  it("ج) عند اشتراك أفراد أسرة في هاتف واحد لا يختار ملفاً بالتخمين لا في الاستعلام ولا في الأوامر", async () => {
    for (const msg of ["777555111", "المريض صاحب الرقم 777555111", "+967 777 555 111"]) {
      const { status, data } = await postChat(receptionSession, { message: msg });
      expect(status).toBe(200);
      expect(data.patientIdAccessed).toBeUndefined();
      expect(data.cards).toBeUndefined();
      expect(data.answer).toContain("BRW-03001");
      expect(data.answer).toContain("BRW-03002");
      expect(data.answer).toContain("312");
      expect(data.answer).toContain("فؤاد الأسرة الأب اصطناعي");
      expect(data.answer).toContain("سميرة الأسرة الأم اصطناعية");
      expect(data.answer).toContain("ريان الأسرة الابن اصطناعي");
      // لا كشف للتنبيه الطبي في قائمة التمييز بين المشتركين بالهاتف
      expect(JSON.stringify(data)).not.toContain("ضغط مرتفع سري");
    }

    // أمر حجز موعد بالهاتف المشترك => لا يصدر عرض تأكيد لمريض مخمَّن بل يطلب تحديد رقم الملف
    const ambiguousBooking = await postChat(receptionSession, {
      message: "احجز موعد لرقم الهاتف 777555111 غداً الساعة 5 عصراً",
    });
    expect(ambiguousBooking.status).toBe(200);
    expect(ambiguousBooking.data.confirmation).toBeUndefined();
    expect(ambiguousBooking.data.answer).toContain("BRW-03001");
    expect(ambiguousBooking.data.answer).toContain("BRW-03002");
    expect(ambiguousBooking.data.answer).toContain("312");

    // عند تحديد رقم الملف الورقي القصير للابن (312) يصدر عرض التأكيد للمريض الصحيح وبالوقت الصحيح (17:00)
    const exactBooking = await postChat(receptionSession, {
      message: "احجز موعد لملف 312 غداً الساعة 5 عصراً",
    });
    expect(exactBooking.status).toBe(200);
    expect(exactBooking.data.confirmation).toBeDefined();
    expect(JSON.stringify(exactBooking.data.confirmation)).toContain("ريان الأسرة الابن اصطناعي");
    expect(JSON.stringify(exactBooking.data.confirmation)).toContain("17:00");
  });

  it("د + هـ) الرصيد الأجنبي المستحق (SAR / USD) لا يظهر كأنه مسدّد حتى عند سداد الريال اليمني", async () => {
    // 1. ماجد (BRW-01500): 0 يمني + 350.00 ر.س مستحقة
    const sarRes = await postChat(receptionSession, { message: "كم رصيد ملف BRW-01500؟" });
    expect(sarRes.status).toBe(200);
    expect(sarRes.data.patientIdAccessed).toBe(601);
    const sarCard = sarRes.data.cards?.find((c) => c.title === "الحساب الحالي");
    expect(sarCard?.tone).toBe("warn");
    expect(sarCard?.value).toContain("على المريض");
    expect(sarCard?.value).toContain("350.00 ر.س");
    expect(JSON.stringify(sarRes.data)).not.toContain("مسدّد");

    // 2. هدى (BRW-7000): فاتورة يمنية مسدّدة بالكامل (20,000 ر.ي) + فاتورة 150.00 $ مفتوحة
    const usdRes = await postChat(receptionSession, { message: "ملف BRW-7000" });
    expect(usdRes.status).toBe(200);
    expect(usdRes.data.patientIdAccessed).toBe(602);
    const usdCard = usdRes.data.cards?.find((c) => c.title === "الحساب الحالي");
    expect(usdCard?.tone).toBe("warn");
    expect(usdCard?.value).toContain("على المريض");
    expect(usdCard?.value).toContain("150.00 $");
    // لا يجوز أن يظهر نص «الحساب مسدّد» في أي موضع بينما ذمة الدولار مشغولة
    expect(JSON.stringify(usdRes.data)).not.toContain("مسدّد");

    // المدير يرى أيضاً تفصيل المفوتر والمسدد بعملتيهما الفعليتين دون إظهار الحساب مسدّداً
    const adminUsdRes = await postChat(adminSession, { message: "ملف BRW-7000" });
    expect(adminUsdRes.status).toBe(200);
    expect(adminUsdRes.data.answer).toContain("150.00 $");
    expect(adminUsdRes.data.answer).not.toContain("مسدّد");
  });

  it("و) حساب الاستقبال المتصل يلتزم بصلاحيات الموظف الحية ويُرفض بـ 403 فور سحب الصلاحية في نفس الجلسة", async () => {
    // 1. الاستقبال يرى رصيد المريض المسموح ولا يرى التنبيه الطبي أو الزيارات أو رابط طباعة كشف الحساب
    const allowedSummary = await postChat(receptionSession, { message: "ملف 45" });
    expect(allowedSummary.status).toBe(200);
    expect(allowedSummary.data.answer).toContain("رصيد المريض");
    expect(JSON.stringify(allowedSummary.data)).not.toContain("حساسية بنسلين سرية للغاية");
    expect(JSON.stringify(allowedSummary.data)).not.toContain("ملاحظة سريرية داخلية خاصة");
    expect(allowedSummary.data.answer).not.toContain("إجمالي الزيارات");
    expect(allowedSummary.data.actions?.some((a) => a.actionType === "print")).toBe(false);

    // 2. الاستقبال يُمنع من تقارير إيرادات وصندوق ومديونيات المركز العامة
    for (const forbiddenFinanceQuery of [
      "كم دخل المركز اليوم؟",
      "من أكثر عشرة مرضى عليهم مديونية؟",
      "كم إجمالي مديونيات المرضى المتأخرة لأكثر من 90 يوماً؟",
    ]) {
      const res = await postChat(receptionSession, { message: forbiddenFinanceQuery });
      expect(res.status).toBe(200);
      expect(res.data.answer).toMatch(/تنبيه أمني|غير مصرح/);
      expect(res.data.cards).toBeUndefined();
    }

    // 3. الاستقبال يُمنع من التحليل السيفالومتري حتى مع تمرير مريض
    const cephDenied = await postChat(receptionSession, {
      message: "اعطني تحليل سيفالومتري لملف 45",
      conversationPatientId: 502,
    });
    expect(cephDenied.status).toBe(200);
    expect(cephDenied.data.intent).toBe("ceph_analysis");
    expect(cephDenied.data.answer).toMatch(/غير مصرح|ليس لديك صلاحية/);

    // 4. الاستقبال يُمنع من الاستشارات الدوائية والسريرية
    const clinicalDenied = await postChat(receptionSession, {
      message: "ما هي جرعة أموكسيسيلين وفلاجيل للبالغين؟",
    });
    expect(clinicalDenied.status).toBe(200);
    expect(clinicalDenied.data.intent).toBe("clinical_scope_rejection");
    expect(clinicalDenied.data.answer).not.toContain("مجم/كجم");

    // 5. سحب صلاحية المساعد من موظف الاستقبال في قاعدة البيانات يوقف الوصول فوراً في نفس الجلسة (403)
    await query(
      `UPDATE users SET permissions = $1 WHERE username = 'b3_reception'`,
      [JSON.stringify({ canUseAiChat: false, canCollectPayments: true })],
    );
    try {
      const revokedRes = await postChat(receptionSession, { message: "ملف 45" });
      expect(revokedRes.status).toBe(403);
      expect(revokedRes.data.patientIdAccessed).toBeUndefined();
    } finally {
      await query(
        `UPDATE users SET permissions = $1 WHERE username = 'b3_reception'`,
        [JSON.stringify({ canUseAiChat: true, canCollectPayments: true, canPrintOwnReceipts: true })],
      );
    }

    // 6. تأكيد عدم خروج أي طلب شبكة خارجي طوال الاختبار
    expect(outboundFetchCount).toBe(0);
  });
});
