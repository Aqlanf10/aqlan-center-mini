import { beforeEach, describe, expect, it, vi } from "vitest";
import { canUseAiChat } from "../lib/roles";
import {
  parseDoctorPermissions,
  DEFAULT_DOCTOR_PERMISSIONS,
  RECEPTION_PERMISSIONS,
  ADMIN_PERMISSIONS,
} from "../lib/doctor-permissions";

const mocks = vi.hoisted(() => ({
  consumeSecurityLimit: vi.fn(),
  requireSession: vi.fn(),
  findUserByUsername: vi.fn(),
  recordAudit: vi.fn(),
  /* (P2-11) هذه الاختبارات تصف مسار الاستشارة السريرية حين يفعّلها المالك صراحةً —
     والافتراضي معطَّل (Claude للمهام الإدارية فقط، انظر ai-scope.test). */
  getSettingsSafe: vi.fn(async (): Promise<Record<string, string>> => ({ "ai.clinical_external": "true" })),
  personNameTokens: vi.fn(async () => new Set(["احمد", "علي"])),
  getAiSettings: vi.fn(),
  aiChat: vi.fn(),
}));

// These isolated chat contract tests assume a healthy quota; storage failure has dedicated tests.
vi.mock("@/lib/security-rate-limit", () => ({ consumeSecurityLimit: mocks.consumeSecurityLimit }));

vi.mock("@/lib/session", () => ({
  requireSession: mocks.requireSession,
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/db")>();
  return {
    ...actual,
    findUserByUsername: mocks.findUserByUsername,
    recordAudit: mocks.recordAudit,
    getSettingsSafe: mocks.getSettingsSafe,
    personNameTokens: mocks.personNameTokens,
  };
});

vi.mock("@/lib/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/ai")>();
  return {
    ...actual,
    getAiSettings: mocks.getAiSettings,
    aiChat: mocks.aiChat,
  };
});

import { POST as chatRoute, DENTAL_ASSISTANT_SYSTEM_PROMPT } from "../app/api/ai/chat/route";

describe("نظام صلاحيات المساعد الذكي (canUseAiChat & RBAC)", () => {
  it("المدير يملك الصلاحية دائمًا مهما كانت الكائنات الممررة", () => {
    expect(canUseAiChat("admin", null)).toBe(true);
    expect(canUseAiChat("admin", { canUseAiChat: false })).toBe(true);
    expect(canUseAiChat("admin")).toBe(true);
  });

  it("الطبيب يملك الصلاحية افتراضيًا وتُحجب عنه إذا عُطلت صراحة", () => {
    expect(canUseAiChat("doctor", null)).toBe(true);
    expect(canUseAiChat("doctor", undefined)).toBe(true);
    expect(canUseAiChat("doctor", { canUseAiChat: true })).toBe(true);
    expect(canUseAiChat("doctor", { canUseAiChat: false })).toBe(false);
  });

  it("الاستقبال محجوب افتراضيًا وتُفتح له الصلاحية فقط إذا فُعلت من الإدارة", () => {
    expect(canUseAiChat("reception", null)).toBe(false);
    expect(canUseAiChat("reception", undefined)).toBe(false);
    expect(canUseAiChat("reception", { canUseAiChat: false })).toBe(false);
    expect(canUseAiChat("reception", { canUseAiChat: true })).toBe(true);
  });

  it("أي دور غير معروف أو غير مصرح به يُرفض افتراضيًا", () => {
    expect(canUseAiChat("guest", null)).toBe(false);
    expect(canUseAiChat(null, null)).toBe(false);
    expect(canUseAiChat(undefined)).toBe(false);
  });
});

describe("تحليل الصلاحيات وقيمها الافتراضية (parseDoctorPermissions)", () => {
  it("القيم الافتراضية للأدوار تطابق الدستور الطبي", () => {
    expect(ADMIN_PERMISSIONS.canUseAiChat).toBe(true);
    expect(DEFAULT_DOCTOR_PERMISSIONS.canUseAiChat).toBe(true);
    expect(RECEPTION_PERMISSIONS.canUseAiChat).toBe(false);
  });

  it("parseDoctorPermissions يدعم تخصيص الصلاحية للطبيب والاستقبال", () => {
    // طبيب معطل
    const doctorDisabled = parseDoctorPermissions(JSON.stringify({ canUseAiChat: false }), "doctor");
    expect(doctorDisabled.canUseAiChat).toBe(false);

    // استقبال معطل افتراضيًا
    const receptionDefault = parseDoctorPermissions(null, "reception");
    expect(receptionDefault.canUseAiChat).toBe(false);

    // استقبال مفعل من قبل الإدارة
    const receptionEnabled = parseDoctorPermissions(JSON.stringify({ canUseAiChat: true }), "reception");
    expect(receptionEnabled.canUseAiChat).toBe(true);

    // مدير مفعل دائمًا
    const admin = parseDoctorPermissions(JSON.stringify({ canUseAiChat: false }), "admin");
    expect(admin.canUseAiChat).toBe(true);
  });
});

describe("مسار استدعاء المساعد الذكي (POST /api/ai/chat)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.consumeSecurityLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.getSettingsSafe.mockResolvedValue({ "ai.clinical_external": "true" });
    mocks.personNameTokens.mockResolvedValue(new Set(["احمد", "علي"]));
    mocks.requireSession.mockResolvedValue({
      userId: 1,
      username: "dr.ahmed",
      role: "doctor",
    });
    mocks.findUserByUsername.mockResolvedValue({
      id: 1,
      username: "dr.ahmed",
      displayName: "د. أحمد علي",
      role: "doctor",
      isActive: true,
      partyId: 3, /* طبيب مربوط بجهة طبيب — هوية سريرية للاستشارة السريرية النصية (مراجعة P0) */
      permissions: { canUseAiChat: true },
    });
    mocks.getAiSettings.mockResolvedValue({
      enabled: true,
      hasKey: true,
      model: "glm-4.6",
    });
    mocks.aiChat.mockResolvedValue({
      ok: true,
      content: "الجرعة المعتادة لأوجمنتين 1 جم مرتين يومياً لمدة 7 أيام.",
      model: "glm-4.6",
      latencyMs: 350,
    });
  });

  it("يرفض الطلب غير الموثق برمز 401", async () => {
    mocks.requireSession.mockResolvedValue(null);
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "مرحبا" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(401);
  });

  it("يرفض المستخدم غير النشط أو غير الموجود برمز 403", async () => {
    mocks.findUserByUsername.mockResolvedValue(null);
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "مرحبا" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(403);
  });

  it("يرفض المستخدم الذي لا يملك صلاحية المساعد الذكي برمز 403", async () => {
    // موظف استقبال بدون تفعيل الصلاحية
    mocks.requireSession.mockResolvedValue({
      userId: 2,
      username: "reception",
      role: "reception",
    });
    mocks.findUserByUsername.mockResolvedValue({
      id: 2,
      username: "reception",
      role: "reception",
      isActive: true,
      permissions: { canUseAiChat: false },
    });

    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "كيف أتعامل مع حالة طارئة؟" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.message).toContain("صلاحية");
  });

  it("يرفض الطلب بدون نص رسالة برمز 400", async () => {
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(400);
  });

  it("يرفض إذا كانت خدمة الذكاء الاصطناعي معطلة من الإعدادات برمز 503", async () => {
    mocks.getAiSettings.mockResolvedValue({
      enabled: false,
      hasKey: false,
      model: "glm-4.6",
    });
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "استفسار طبي" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(503);
  });

  it("يقبل استفسار الطبيب المصرح له ويحقن الدستور الطبي وحارس الخصوصية", async () => {
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "المريض هاتفه 0777123456 يعاني من ألم عصب شديد",
      }),
    });

    const res = await chatRoute(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.reply).toContain("أوجمنتين");

    // تحقق من الرسائل المرسلة لـ aiChat
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const callArg = mocks.aiChat.mock.calls[0][0];
    const msgs = callArg.messages;

    // حقن برومبت المساعد الدستوري (المادة 214)
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toBe(DENTAL_ASSISTANT_SYSTEM_PROMPT);
    expect(msgs[0].content).toContain("المادة 214");

    // تعقيم هاتف المريض قبل الخروج (حارس الخصوصية)
    expect(msgs[1].role).toBe("user");
    expect(msgs[1].content).not.toContain("0777123456");
    expect(msgs[1].content).toContain("•••");

    // تسجيل التدقيق
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai.chat",
        actor: "dr.ahmed",
      }),
    );
  });

  it("redacts registered names from every outbound clinical history message", async () => {
    mocks.personNameTokens.mockResolvedValue(new Set(["زهران", "تجريبي"]));
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: "المريض زهران يعاني من ألم" },
        { role: "assistant", content: "تاريخ الحالة: تجريبي" },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.personNameTokens).toHaveBeenCalledTimes(1);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent).toHaveLength(4);
    expect(JSON.stringify(sent)).not.toContain("زهران");
    expect(JSON.stringify(sent)).not.toContain("تجريبي");
    expect(sent[3].content).toContain("علاج العصب");
    expect((await res.json()).sourceType).toBe("external_ai");
  });

  it("redacts localized file numbers from outbound clinical history without masking ordinary measurements", async () => {
    const identifiers = ["P-07000", "P-٠٧٠٠١", "P-۰۷۰۰۲", "P– ٠7۰۰3", "م-٠٧٠٠٤"];
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: identifiers.join("، ") },
        { role: "assistant", content: "القياس 12 mm" },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(identifiers.map(() => "[ملف محمي]").join("، "));
    expect(sent[2].content).toContain("12 mm");
    expect(sent[3].content).toContain("علاج العصب");
  });

  it("redacts long numeric identifiers across mixed digit scripts in outbound clinical history", async () => {
    const identifiers = ["۷۱۲۳۴۵۶۷۸", "٧1۲3٤5۶7٨", "٠۱۲٣٤٥٦٧٨٩0123456"];
    const measurement = "القياس 12 mm و ١٢ mm و ۱۲ mm";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: identifiers.join("، ") },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(identifiers.map(() => "[رقم محمي] •••").join("، "));
    expect(sent[2].content).toContain(measurement);
  });

  it("redacts grouped Yemen mobile numbers before external clinical chat", async () => {
    const numbers = ["771 234 567", "٧٧١-٢٣٤-٥٦٧", "۷۷۱\u202f۲۳۴\u202f۵۶۷", "+٩٦٧ ٧7۱–٢3۴–٥6۷", "+٩٦٧٧٧١٢٣٤٥٦٧", "٠٠٩٦٧ ٧٧١-٢٣٤-٥٦٧", "+967771234567", "00967771234567", "۰۰۹۶۷۷۷۱۲۳۴۵۶۷", "+967 771234 567"];
    const measurement = "القياس 12 mm و ١٢ mm و ۱۲ mm";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: numbers.join("، ") },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(numbers.map(() => "[هاتف محمي] •••").join("، "));
    expect(sent[2].content).toContain(measurement);
  });

  it("redacts Unicode email addresses before external clinical chat", async () => {
    const addresses = ["اختبار@example.test", "test+tag@example.test", "تجريبي.abc@مثال.test", "te%st@example.test", "اختبار@مثال.اختبار"];
    const measurement = "القياس 12 mm و ١٢ mm";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: addresses.join("، ") },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(addresses.map(() => "[بريد محمي]").join("، "));
    expect(sent[2].content).toContain(measurement);
  });

  it("redacts identifiers split by invisible formatting controls before external clinical chat", async () => {
    mocks.personNameTokens.mockResolvedValue(new Set(["زهران"]));
    const measurement = "القياس 12 mm و ١٢ mm";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: "زهر\u200bان، P-\u200f07000، 771\u2060234567، test\u00ad@example.test" },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe("[اسم]، [ملف محمي]، [هاتف محمي] •••، [بريد محمي]");
    expect(sent[2].content).toBe(measurement);
    expect(sent[3].content).toContain("علاج العصب");
  });

  it("redacts canonical UUIDs before external clinical chat without altering measurements", async () => {
    const identifiers = ["patientId: 12345678-1234-4abc-8def-123456789abc", "ABCDEFAB-1234-4ABC-8DEF-123456789ABC"];
    const measurement = "FDI 42; 12 mm; ٢٥ mg";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: identifiers.join("، ") },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe("patientId: [معرف محمي]، [معرف محمي]");
    expect(sent[2].content).toBe(measurement);
  });

  it("redacts explicitly labelled short patient IDs while preserving clinical numbers", async () => {
    const identifiers = ["patientId: 42", "patient_id = ٧۲", "patient number # 1234567", "رقم المريض: ٠٧٠٠٠", "معرّف المريض: ۱۲"];
    const measurement = "FDI 42; 12 mm; ٢٥ mg";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: identifiers.join("، ") },
        { role: "assistant", content: measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(identifiers.map(() => "[معرف مريض محمي]").join("، "));
    expect(sent[2].content).toBe(measurement);
  });

  it("redacts explicit patient ID JSON scalars while preserving clinical numbers and valid JSON", async () => {
    const notes = [
      { patientId: 42, fdi: 42 },
      { patient_number: "٠٧٠٠٠", dose: "25 mg" },
      { "رقم المريضة": "P-07001", measurement: "12 mm" },
      { patientId: "12345678-1234-4abc-8def-123456789abc", fdi: 42 },
      { patient_id: -42, measurement: "12 mm" },
      { patientNumber: 1e21, fdi: 42 },
      { patientId: 'synthetic "alias"', fdi: 42 },
    ];
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: JSON.stringify(notes) },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(JSON.parse(sent[1].content)).toEqual([
      { patientId: "[معرف مريض محمي]", fdi: 42 },
      { patient_number: "[معرف مريض محمي]", dose: "25 mg" },
      { "رقم المريضة": "[معرف مريض محمي]", measurement: "12 mm" },
      { patientId: "[معرف مريض محمي]", fdi: 42 },
      { patient_id: "[معرف مريض محمي]", measurement: "12 mm" },
      { patientNumber: "[معرف مريض محمي]", fdi: 42 },
      { patientId: "[معرف مريض محمي]", fdi: 42 },
    ]);
  });

  it("redacts complete labelled address lines while preserving the next clinical line", async () => {
    const addresses = [
      "العنوان: Synthetic Street, Block B. Unit 3",
      "Patient address: Synthetic Avenue, Floor 2. Unit 4",
      "عنوانها： Synthetic Road، Block C",
    ];
    const measurement = "FDI 42; 12 mm; ٢٥ mg";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: addresses.join("\r\n") + "\r\n" + measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(addresses.map(() => "العنوان: [عنوان محمي]").join("\r\n") + "\r\n" + measurement);
  });

  it("redacts explicit unregistered patient-name fields without altering the next clinical line", async () => {
    const names = ["Patient name: Synthetic Person", "اسم المريضة: اسم افتراضي", "patient_full_name： Synthetic Example"];
    const measurement = "FDI 42; 12 mm; ٢٥ mg";
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: names.join("\n") + "\n" + measurement },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(sent[1].content).toBe(names.map(() => "[اسم مريض محمي]").join("\n") + "\n" + measurement);
  });

  it.each(["compact", "LF", "CRLF"])("redacts quoted patient-name JSON values while keeping adjacent clinical fields (%s)", async (format) => {
    const notes = [
      { patientName: "Synthetic Example", fdi: 42 },
      { patientFullName: 'Synthetic "Alias"', dose: "25 mg" },
      { "اسم المريضة": "اسم افتراضي", measurement: "12 mm" },
      { patient_full_name: "Synthetic Test", measurement: "12 mm" },
    ];
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: format === "compact" ? JSON.stringify(notes) : JSON.stringify(notes).replace(/":/g, format === "LF" ? '"\n:\n' : '"\r\n:\r\n') },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(JSON.parse(sent[1].content)).toEqual([
      { patientName: "[اسم مريض محمي]", fdi: 42 },
      { patientFullName: "[اسم مريض محمي]", dose: "25 mg" },
      { "اسم المريضة": "[اسم مريض محمي]", measurement: "12 mm" },
      { patient_full_name: "[اسم مريض محمي]", measurement: "12 mm" },
    ]);
  });

  it.each(["compact", "LF", "CRLF"])("redacts quoted patient-address JSON values while keeping adjacent clinical fields (%s)", async (format) => {
    const notes = [
      { patientAddress: "Synthetic Road, Block A.", fdi: 42 },
      { address: 'Synthetic "Block", Unit A.', dose: "25 mg" },
      { "العنوان": "عنوان افتراضي، مبنى تجريبي.", measurement: "12 mm" },
      { patient_address: "Synthetic Block B.", measurement: "12 mm" },
    ];
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: format === "compact" ? JSON.stringify(notes) : JSON.stringify(notes).replace(/":/g, format === "LF" ? '"\n:\n' : '"\r\n:\r\n') },
        { role: "user", content: "ما بروتوكول علاج العصب؟" },
      ] }),
    }));
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages;
    expect(JSON.parse(sent[1].content)).toEqual([
      { patientAddress: "[عنوان محمي]", fdi: 42 },
      { address: "[عنوان محمي]", dose: "25 mg" },
      { "العنوان": "[عنوان محمي]", measurement: "12 mm" },
      { patient_address: "[عنوان محمي]", measurement: "12 mm" },
    ]);
  });

  it("keeps clinical chat local if registered-name lookup fails", async () => {
    mocks.personNameTokens.mockRejectedValueOnce(new Error("synthetic lookup failure"));
    const res = await chatRoute(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "ما بروتوكول علاج العصب؟" }),
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.personNameTokens).toHaveBeenCalledTimes(1);
    expect(mocks.aiChat).not.toHaveBeenCalled();
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.sourceType).not.toBe("external_ai");
    expect(data.providerId).toBeUndefined();
  });

  it("يسمح لموظف الاستقبال عند تفعيل الصلاحية له صراحة", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: 3,
      username: "reception_lead",
      role: "reception",
    });
    mocks.findUserByUsername.mockResolvedValue({
      id: 3,
      username: "reception_lead",
      role: "reception",
      isActive: true,
      permissions: { canUseAiChat: true },
    });

    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "ما هي أوقات عمل العيادة في رمضان؟" }),
    });

    const res = await chatRoute(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });
});

describe("\u062d\u0627\u0631\u0633 \u0627\u0644\u0642\u0635\u062f \u0627\u0644\u0633\u0631\u064a\u0631\u064a \u0644\u0644\u0627\u0633\u062a\u0634\u0627\u0631\u0629 \u0627\u0644\u062e\u0627\u0631\u062c\u064a\u0629 (\u0645\u0631\u0627\u062c\u0639\u0629 P0)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.consumeSecurityLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.getSettingsSafe.mockResolvedValue({ "ai.clinical_external": "true" });
    mocks.personNameTokens.mockResolvedValue(new Set(["احمد", "علي"]));
    mocks.requireSession.mockResolvedValue({
      userId: 2,
      username: "reception2",
      role: "reception",
    });
    mocks.findUserByUsername.mockResolvedValue({
      id: 2,
      username: "reception2",
      role: "reception",
      isActive: true,
      partyId: null,
      permissions: { canUseAiChat: true }, /* \u0641\u0639\u0651\u0644 \u0644\u0647 \u0627\u0644\u0645\u0633\u0627\u0639\u062f \u0627\u0644\u0625\u062f\u0627\u0631\u064a \u0644\u0627 \u0627\u0644\u0642\u0631\u0627\u0631 \u0627\u0644\u0633\u0631\u064a\u0631\u064a */
    });
    mocks.getAiSettings.mockResolvedValue({
      enabled: true,
      hasKey: true,
      model: "glm-4.6",
    });
    mocks.aiChat.mockResolvedValue({
      ok: true,
      content: "\u0627\u0644\u062c\u0631\u0639\u0629 \u0627\u0644\u0645\u0639\u062a\u0627\u062f\u0629 \u0644\u0623\u0648\u062c\u0645\u0646\u062a\u064a\u0646 1 \u062c\u0645 \u0645\u0631\u062a\u064a\u0646 \u064a\u0648\u0645\u064a\u064b\u0627.",
      model: "glm-4.6",
      latencyMs: 100,
    });
  });

  it("\u0627\u0633\u062a\u0642\u0628\u0627\u0644 \u0645\u0639 canUseAiChat=true \u064a\u0633\u0623\u0644 \u0633\u0624\u0627\u0644\u064b\u0627 \u062f\u0648\u0627\u0626\u064a\u064b\u0627: \u0644\u0627 \u062a\u064f\u0633\u062a\u062f\u0639\u0649 \u0627\u0644\u0645\u0632\u0648\u062f \u0627\u0644\u062e\u0627\u0631\u062c\u064a \u0644\u0644\u0627\u0633\u062a\u0634\u0627\u0631\u0629 \u0627\u0644\u0633\u0631\u064a\u0631\u064a\u0629", async () => {
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "\u0645\u0627 \u0627\u0644\u0645\u0636\u0627\u062f \u0627\u0644\u062d\u064a\u0648\u064a \u0627\u0644\u0645\u0646\u0627\u0633\u0628 \u0644\u0644\u062e\u0631\u0627\u062c \u0645\u0639 \u0627\u0644\u062c\u0631\u0639\u0629\u061f" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(200);
    /* \u0644\u0627 \u064a\u0635\u0644 \u0627\u0644\u0645\u0632\u0648\u062f \u0627\u0644\u062e\u0627\u0631\u062c\u064a: \u0627\u0644\u0631\u062f \u0645\u0646 \u0627\u0644\u0645\u062d\u0631\u0643 \u0627\u0644\u0645\u062d\u0644\u064a \u0636\u0645\u0646 \u0635\u0644\u0627\u062d\u064a\u0627\u062a\u0647\u061b \u0648\u0644\u064a\u0633 \u062c\u0631\u0639\u0629 \u062f\u0648\u0627\u0621 \u0645\u0646 \u0646\u0645\u0648\u0630\u062c \u062e\u0627\u0631\u062c\u064a. */
    expect(mocks.aiChat).not.toHaveBeenCalled();
    const data = await res.json();
    expect(data.reply).not.toContain("\u0623\u0648\u062c\u0645\u0646\u062a\u064a\u0646");
    expect((data.warnings || []).some((w: string) => w.includes("هوية سريرية"))).toBe(true);
  });

  it("\u0627\u0644\u0637\u0628\u064a\u0628 \u0627\u0644\u0645\u0631\u0628\u0648\u0637 \u0628\u062c\u0647\u0629 \u0637\u0628\u064a\u0628 \u064a\u0635\u0644 \u0644\u0644\u0627\u0633\u062a\u0634\u0627\u0631\u0629 \u0627\u0644\u0633\u0631\u064a\u0631\u064a\u0629 \u0627\u0644\u062e\u0627\u0631\u062c\u064a\u0629 \u0643\u0627\u0644\u0639\u0627\u062f\u0629", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: 5,
      username: "dr.sara",
      role: "doctor",
      partyId: 9,
    });
    mocks.findUserByUsername.mockResolvedValue({
      id: 5,
      username: "dr.sara",
      role: "doctor",
      isActive: true,
      partyId: 9,
      permissions: { canUseAiChat: true },
    });
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "\u0645\u0627 \u0627\u0644\u0645\u0636\u0627\u062f \u0627\u0644\u062d\u064a\u0648\u064a \u0627\u0644\u0645\u0646\u0627\u0633\u0628 \u0644\u0644\u062e\u0631\u0627\u062c\u061f" }),
    });
    const res = await chatRoute(req);
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalled();
    const data = await res.json();
    expect(data.reply).toContain("\u0623\u0648\u062c\u0645\u0646\u062a\u064a\u0646");
  });
});

describe("(P2-11) Claude للمهام الإدارية فقط — عند تفعيل المزود الخارجي", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.consumeSecurityLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    // عند تفعيل المزود الخارجي من لوحة المالك مع بقاء الإرسال السريري معطَّلًا:
    mocks.getSettingsSafe.mockResolvedValue({
      "ai.clinical_external": "false",
      "ai.private_ai.config.v1": JSON.stringify({
        aiAssistantEnabled: true,
        privateAiEnabled: true,
        externalAiEnabled: true,
        externalAiFallback: true,
      }),
    });
    mocks.personNameTokens.mockResolvedValue(new Set(["احمد", "علي"]));
    mocks.getAiSettings.mockResolvedValue({ enabled: true, hasKey: true, model: "claude-haiku-4-5-20251001" });
    mocks.aiChat.mockResolvedValue({ ok: true, content: "إعلانٌ مهذب عن إغلاق يوم العيد.", model: "claude-haiku-4-5-20251001", latencyMs: 50 });
  });

  const asLinkedDoctor = () => {
    mocks.requireSession.mockResolvedValue({ userId: 5, username: "dr.sara", role: "doctor", partyId: 9 });
    mocks.findUserByUsername.mockResolvedValue({
      id: 5, username: "dr.sara", role: "doctor", isActive: true, partyId: 9, permissions: { canUseAiChat: true },
    });
  };
  const post = (body: unknown) => chatRoute(new Request("http://localhost/api/ai/chat", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));

  it("سؤالٌ سريري من طبيبٍ مربوط لا يخرج من المركز — ويُقال له ذلك", async () => {
    asLinkedDoctor();
    const res = await post({ message: "ما المضاد الحيوي المناسب للخراج؟" });
    expect(res.status).toBe(200);
    expect(mocks.aiChat).not.toHaveBeenCalled();
    const data = await res.json();
    expect((data.warnings || []).some((w: string) => w.includes("للمهام الإدارية فقط"))).toBe(true);
  });

  it("طلبٌ إداري يخرج إلى Claude برسالته الأخيرة وحدها وتعليماتٍ إدارية — لا سجلٌّ سريري سابق", async () => {
    asLinkedDoctor();
    const res = await post({
      messages: [
        { role: "user", content: "مريضتي عندها ألم وتورم بعد القلع" },
        { role: "assistant", content: "..." },
        { role: "user", content: "اكتب إعلانًا للمرضى أن المركز مغلق يوم العيد" },
      ],
    });
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = mocks.aiChat.mock.calls[0][0].messages as { role: string; content: string }[];
    expect(sent).toHaveLength(2);
    expect(sent[0].role).toBe("system");
    expect(sent[0].content).toContain("مساعدٌ إداري");
    expect(sent[1]).toEqual({ role: "user", content: "اكتب إعلانًا للمرضى أن المركز مغلق يوم العيد" });
    expect(JSON.stringify(sent)).not.toContain("القلع");
    const data = await res.json();
    expect(data.sourceType).toBe("external_ai");
  });

  it("keeps administrative chat local when the registered-name lookup fails", async () => {
    asLinkedDoctor();
    mocks.personNameTokens.mockRejectedValueOnce(new Error("synthetic lookup failure"));
    const res = await post({ message: "اكتب رسالة إلى أحمد علي أن المركز مغلق غدًا" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.personNameTokens).toHaveBeenCalledTimes(1);
    expect(mocks.aiChat).not.toHaveBeenCalled();
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.sourceType).not.toBe("external_ai");
    expect(data.providerId).toBeUndefined();
  });

  it("(review) reception reaches the administrative assistant, and registered names never leave", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "reception2", role: "reception" });
    mocks.findUserByUsername.mockResolvedValue({
      id: 2, username: "reception2", role: "reception", isActive: true, partyId: null, permissions: { canUseAiChat: true },
    });
    const res = await post({ message: "اكتب رسالة إلى أحمد علي أن المركز مغلق غدًا" });
    expect(res.status).toBe(200);
    expect(mocks.aiChat).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(mocks.aiChat.mock.calls[0][0].messages);
    expect(sent).not.toContain("أحمد");
    expect(sent).not.toContain("علي");
    expect(sent).toContain("المركز مغلق");
  });

  it("(AQLAN PRIVATE AI) الوضع الافتراضي PRIVATE MODE يمنع أي اتصال خارجي حتى مع وجود مفتاح API محفوظ", async () => {
    mocks.getSettingsSafe.mockResolvedValue({ "ai.clinical_external": "false" });
    asLinkedDoctor();
    const res = await post({ message: "اكتب إعلانًا للمرضى أن المركز مغلق يوم العيد" });
    expect(res.status).toBe(200);
    expect(mocks.aiChat).not.toHaveBeenCalled();
    const data = await res.json();
    expect(data.privateMode).toBe(true);
    expect(data.sourceType).not.toBe("external_ai");
  });
});
