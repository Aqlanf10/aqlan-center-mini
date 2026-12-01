import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * اختبارات هجوم عزل الطبيب في المساعد الذكي (P0.2/P0.3/P0.16):
 * الطبيب A يحاول الوصول لمريض الطبيب B عبر كل المسارات: بحث، معرّف مباشر،
 * تصادم أسماء، سياق محادثة مسموم، ومعرّفات موارد غير مباشرة (BOLA).
 */

const mocks = vi.hoisted(() => ({
  searchPatients: vi.fn(),
  getPatient: vi.fn(),
  findUserByUsername: vi.fn(),
  doctorOwnsPatient: vi.fn(),
  getAppointment: vi.fn(),
  listAppointmentsByDate: vi.fn(),
  arriveAppointment: vi.fn(),
  transitionAppointment: vi.fn(),
  getInvoice: vi.fn(),
  getLabOrderById: vi.fn(),
  getPlan: vi.fn(),
  getClinicalVisit: vi.fn(),
  getPrescription: vi.fn(),
  getPatientFile: vi.fn(),
  patientLedger: vi.fn(),
  listPatientPlans: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/db")>();
  return {
    ...actual,
    searchPatients: mocks.searchPatients,
    getPatient: mocks.getPatient,
    findUserByUsername: mocks.findUserByUsername,
    doctorOwnsPatient: mocks.doctorOwnsPatient,
    getAppointment: mocks.getAppointment,
    listAppointmentsByDate: mocks.listAppointmentsByDate,
    arriveAppointment: mocks.arriveAppointment,
    transitionAppointment: mocks.transitionAppointment,
    getInvoice: mocks.getInvoice,
    getLabOrderById: mocks.getLabOrderById,
    getPlan: mocks.getPlan,
    getClinicalVisit: mocks.getClinicalVisit,
    getPrescription: mocks.getPrescription,
    getPatientFile: mocks.getPatientFile,
    patientLedger: mocks.patientLedger,
    listPatientPlans: mocks.listPatientPlans,
    recordAudit: mocks.recordAudit,
  };
});

import { executeAiTool } from "../lib/ai-tools/registry";
import { updateAppointmentStatusAction } from "../lib/ai-tools/action-tools";
import { applyPatientScoping, resolvePatientForTool } from "../lib/ai-tools/authorization";
import { resolveToolPolicy } from "../lib/ai-tools/policy";
import type { AiToolContext } from "../lib/ai-tools/types";

/** الطبيب A — party 5، يملك المريض 42 فقط. المريض 77 (وكل موارده) للطبيب B. */
const DOCTOR_A: AiToolContext = {
  userId: 11,
  username: "dr.amjad",
  role: "doctor",
  doctorPartyId: 5,
  permissions: { canViewAllPatients: false },
  isDbConnected: true,
  todayISO: "2026-09-08",
};

const PATIENT_A = { id: 42, fullName: "سالم عبدالله", patientNumber: "P-00042", phone: "770000001", medicalAlert: null };
const PATIENT_B = { id: 77, fullName: "سالم عبدالله", patientNumber: "P-00077", phone: "770000002", medicalAlert: "حساسية بنسلين" };

beforeEach(() => {
  vi.clearAllMocks();
  /* ملكية الطبيب A: المريض 42 فقط. */
  mocks.doctorOwnsPatient.mockImplementation(async (partyId: number, patientId: number) =>
    partyId === 5 && patientId === 42);
  mocks.findUserByUsername.mockImplementation(async (username: string) =>
    username === "dr.amjad"
      ? { id: 11, username, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllPatients: false } }
      : { id: 99, username, isActive: true, partyId: null, permissions: {} });
  mocks.getPatient.mockImplementation(async (id: number) =>
    id === 42 ? PATIENT_A : id === 77 ? PATIENT_B : null);
  mocks.getPatientFile.mockImplementation(async (id: number) => ({
    patient: id === 42 ? PATIENT_A : id === 77 ? PATIENT_B : null,
    visits: [],
    plans: [],
    invoices: [],
    payments: [],
    documents: [],
  }));
  mocks.patientLedger.mockResolvedValue({ invoices: [], payments: [], openings: [] });
  mocks.listPatientPlans.mockResolvedValue([]);
  /* البحث غير المقيّد كان سيجد كليهما — المجال يرشّح قبل العودة. */
  mocks.searchPatients.mockImplementation(async (term: string, limit: number, scope?: number | null) => {
    const all = term.includes("77") || term.includes("P-00077") ? [PATIENT_B] : [PATIENT_A, PATIENT_B];
    return scope === 5 ? all.filter((p) => p.id === 42).slice(0, limit) : all.slice(0, limit);
  });
});

describe("Doctor A ← مريض الطبيب B: كل المسارات مغلقة", () => {
  it("معرّف مريض مباشر (Direct patientId bypass) يُرفض", async () => {
    const result = await executeAiTool("get_patient_summary", { patientId: 77 }, DOCTOR_A);
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("عزل الكادر");
    /* ولم تُقرأ بيانات المريض B أصلاً. */
    expect(mocks.getPatient).not.toHaveBeenCalledWith(77);
  });

  it("denies direct patient pinning if the authorized record no longer exists", async () => {
    mocks.getPatient.mockResolvedValue(null);
    expect(await resolvePatientForTool({ patientId: 42 }, DOCTOR_A)).toEqual({ kind: "denied" });
    const result = await executeAiTool("get_patient_summary", { patientId: 42 }, DOCTOR_A);
    expect(result.success).toBe(false);
    expect(mocks.getPatientFile).not.toHaveBeenCalled();
    expect(mocks.patientLedger).not.toHaveBeenCalled();
  });

  it("denies a mismatched persisted identity before reading financial or clinical details", async () => {
    mocks.getPatient.mockResolvedValue(PATIENT_B);
    expect(await resolvePatientForTool({ patientId: 42 }, DOCTOR_A)).toEqual({ kind: "denied" });
    const result = await executeAiTool("get_patient_summary", { patientId: 42 }, DOCTOR_A);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain(PATIENT_B.patientNumber);
    expect(mocks.getPatientFile).not.toHaveBeenCalled();
    expect(mocks.patientLedger).not.toHaveBeenCalled();
  });

  it.each([true, [42], "4.2e1", "0x2a", 0, -1, 42.5, Number.MAX_SAFE_INTEGER + 1].map(value => ({ value })))(
    "rejects malformed patient ID $value without falling back to the name",
    async ({ value: patientId }) => {
      expect(await resolvePatientForTool({ patientId, patientName: PATIENT_A.fullName }, DOCTOR_A))
        .toEqual({ kind: "denied" });
      expect(mocks.searchPatients).not.toHaveBeenCalled();
      expect(mocks.getPatient).not.toHaveBeenCalled();
    },
  );

  it("accepts a decimal string patient ID", async () => {
    expect(await resolvePatientForTool({ patientId: "42" }, DOCTOR_A))
      .toEqual({ kind: "pinned", patientId: 42, patientName: PATIENT_A.fullName });
  });

  it.each([true, [900], "9e2", "0x384", 0, -1, 900.5].map(value => ({ value })))(
    "refuses malformed appointment ID $value before resource or patient lookup",
    async ({ value: appointmentId }) => {
      const policy = resolveToolPolicy("update_appointment_status")!;
      const outcome = await applyPatientScoping(policy, { appointmentId, patientId: 42 }, DOCTOR_A);
      expect(outcome.refusal?.success).toBe(false);
      expect(mocks.getAppointment).not.toHaveBeenCalled();
      expect(mocks.getPatient).not.toHaveBeenCalled();
    },
  );

  it("normalizes a decimal string appointment ID before execution", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42, doctorId: 5 });
    const outcome = await applyPatientScoping(resolveToolPolicy("update_appointment_status")!,
      { appointmentId: "900", patientId: "42" }, DOCTOR_A);
    expect(outcome.refusal).toBeUndefined();
    expect(outcome.sanitizedParams.appointmentId).toBe(900);
    expect(outcome.patientId).toBe(42);
  });

  it("refuses a direct ID paired with a contradictory archive number", async () => {
    expect(await resolvePatientForTool({ patientId: 42, patientName: "P-00077" }, DOCTOR_A))
      .toEqual({ kind: "denied" });
    expect(mocks.searchPatients).not.toHaveBeenCalled();
  });

  it("accepts a matching archive number with a direct ID, ignoring prefix case", async () => {
    expect(await resolvePatientForTool({ patientId: 42, patientName: "p-00042" }, DOCTOR_A))
      .toEqual({ kind: "pinned", patientId: 42, patientName: PATIENT_A.fullName });
  });

  it("refuses an appointment paired with a contradictory archive number", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42, doctorId: 5 });
    const policy = resolveToolPolicy("update_appointment_status")!;
    const outcome = await applyPatientScoping(policy, { appointmentId: 900, patientName: "P-00077" }, DOCTOR_A);
    expect(outcome.refusal?.success).toBe(false);
    expect(outcome.patientId).toBeUndefined();
  });

  it("denies direct patient pinning on database read failure", async () => {
    mocks.getPatient.mockRejectedValue(new Error("Synthetic read failure"));
    expect(await resolvePatientForTool({ patientId: 42 }, DOCTOR_A)).toEqual({ kind: "denied" });
  });

  it("البحث بالاسم في مجال الطبيب لا يكشف مرضى الزملاء", async () => {
    const result = await executeAiTool("search_patient", { term: "سالم عبدالله" }, DOCTOR_A);
    /* النتائج مسموحة بالكامل: لا 77 ولا هاتفه ولا تنبيهه الطبي في الرد. */
    expect(result.success).toBe(true);
    expect(result.textSummary).not.toContain("P-00077");
    expect(result.textSummary).not.toContain("770000002");
    expect(result.textSummary).not.toContain("حساسية بنسلين");
    expect(result.textSummary).toContain("P-00042");
  });

  it("تصادم الاسم نفسه بين مريضين: التوضيح من المسموح به فقط", async () => {
    const resolution = await resolvePatientForTool({ patientName: "سالم عبدالله" }, DOCTOR_A);
    /* ضمن مجال الطبيب A نتيجة واحدة (مريضه) — لا قائمة تضم مريض الزميل. */
    expect(resolution.kind).toBe("pinned");
    expect(resolution.kind === "pinned" && resolution.patientId).toBe(42);
  });

  it("rechecks each name-search hit when the context or query returns an overly broad scope", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A, PATIENT_B]);
    const resolution = await resolvePatientForTool({ patientName: "سالم عبدالله" }, { ...DOCTOR_A, canViewAllPatients: true });
    expect(resolution).toEqual({ kind: "pinned", patientId: 42, patientName: PATIENT_A.fullName });
    expect(JSON.stringify(resolution)).not.toContain("P-00077");
  });

  it("denies an unauthorized sole name-search result before pinning its identity", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_B]);
    const resolution = await resolvePatientForTool({ patientName: "Synthetic query" }, DOCTOR_A);
    expect(resolution).toEqual({ kind: "denied" });
  });

  it("never substitutes another patient for a complete archive number", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A]);
    const resolution = await resolvePatientForTool({ patientName: "P-00077" }, DOCTOR_A);
    expect(resolution.kind).not.toBe("pinned");
    mocks.searchPatients.mockResolvedValue([PATIENT_A, PATIENT_B]);
    expect(await resolvePatientForTool({ patientName: "p-00042" }, DOCTOR_A))
      .toEqual({ kind: "pinned", patientId: 42, patientName: PATIENT_A.fullName });
  });

  it("denies a stale search hit whose persisted record has disappeared", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A]);
    mocks.getPatient.mockResolvedValue(null);
    expect(await resolvePatientForTool({ patientName: "P-00042" }, DOCTOR_A)).toEqual({ kind: "denied" });
  });

  it("denies a stale search hit whose persisted archive identity changed", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A]);
    mocks.getPatient.mockResolvedValue({ ...PATIENT_A, patientNumber: "P-07000" });
    expect(await resolvePatientForTool({ patientName: "P-00042" }, DOCTOR_A)).toEqual({ kind: "denied" });
  });

  it("denies a search hit when the persisted record cannot be read", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A]);
    mocks.getPatient.mockRejectedValue(new Error("Synthetic read failure"));
    expect(await resolvePatientForTool({ patientName: "P-00042" }, DOCTOR_A)).toEqual({ kind: "denied" });
  });

  it("denies case-variant duplicate archive identities before selecting an accessible row", async () => {
    mocks.searchPatients.mockResolvedValue([PATIENT_A, { ...PATIENT_B, patientNumber: "p-00042" }]);
    expect(await resolvePatientForTool({ patientName: "P-00042" }, DOCTOR_A)).toEqual({ kind: "denied" });
  });

  it("تثبيت المريض بعد الحلّ: المعاملات تحمل رقمًا دقيقًا لا اسمًا للبحث اللاحق", async () => {
    const policy = resolveToolPolicy("book_appointment")!;
    const scoping = await applyPatientScoping(policy, { patientName: "سالم عبدالله" }, DOCTOR_A);
    expect(scoping.refusal).toBeUndefined();
    expect(scoping.patientId).toBe(42);
    expect(scoping.sanitizedParams.patientId).toBe(42);
    expect(scoping.sanitizedParams.patientName).toBe("سالم عبدالله");
  });

  it("pins the exact patient appointment before signing, never a same-name patient", async () => {
    mocks.listAppointmentsByDate.mockResolvedValue([
      { id: 901, patientId: 77, patientName: PATIENT_B.fullName },
      { id: 900, patientId: 42, patientName: PATIENT_A.fullName },
    ]);
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42 });
    const outcome = await applyPatientScoping(resolveToolPolicy("update_appointment_status")!, { patientId: 42 }, DOCTOR_A);
    expect(outcome.refusal).toBeUndefined();
    expect(outcome.sanitizedParams.appointmentId).toBe(900);
    expect(mocks.getAppointment).toHaveBeenCalledWith(900);
  });

  it.each([
    { rows: [{ id: 901, patientId: 77, patientName: PATIENT_B.fullName }] },
    { rows: [{ id: 900, patientId: 42 }, { id: 902, patientId: 42 }] },
  ])("refuses zero or multiple exact appointment matches", async ({ rows }) => {
    mocks.listAppointmentsByDate.mockResolvedValue(rows);
    const outcome = await applyPatientScoping(resolveToolPolicy("update_appointment_status")!, { patientId: 42 }, DOCTOR_A);
    expect(outcome.refusal?.success).toBe(false);
    expect(mocks.getAppointment).not.toHaveBeenCalled();
  });

  it("rejects a changed appointment owner before the confirmation offer", async () => {
    mocks.listAppointmentsByDate.mockResolvedValue([{ id: 900, patientId: 42 }]);
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 77 });
    const outcome = await applyPatientScoping(resolveToolPolicy("update_appointment_status")!, { patientId: 42 }, DOCTOR_A);
    expect(outcome.refusal?.success).toBe(false);
  });

  it("never searches by name or writes when a pinned appointment is missing or changed", async () => {
    const missing = await updateAppointmentStatusAction({ patientId: 42, patientName: PATIENT_A.fullName, action: "cancel" }, DOCTOR_A);
    expect(missing.success).toBe(false);
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 77 });
    const changed = await updateAppointmentStatusAction({ appointmentId: 900, patientId: 42, action: "cancel" }, DOCTOR_A);
    expect(changed.success).toBe(false);
    expect(mocks.listAppointmentsByDate).not.toHaveBeenCalled();
    expect(mocks.transitionAppointment).not.toHaveBeenCalled();
    expect(mocks.arriveAppointment).not.toHaveBeenCalled();
  });

  it("updates only the exact pinned appointment on the successful path", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42 });
    mocks.transitionAppointment.mockResolvedValue({ ok: true });
    const result = await updateAppointmentStatusAction({ appointmentId: 900, patientId: 42, action: "done" }, DOCTOR_A);
    expect(result.success).toBe(true);
    expect(mocks.transitionAppointment).toHaveBeenCalledWith(900, "done", expect.any(Object));
    expect(mocks.listAppointmentsByDate).not.toHaveBeenCalled();
  });

  it("refuses an accessible appointment when it conflicts with the selected patient", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42, doctorId: 5 });
    const policy = resolveToolPolicy("update_appointment_status")!;
    const outcome = await applyPatientScoping(policy, { appointmentId: 900, patientId: 77 }, DOCTOR_A);
    expect(outcome.refusal?.success).toBe(false);
    expect(outcome.patientId).toBeUndefined();
    expect(mocks.getPatient).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome.refusal)).not.toContain(PATIENT_A.fullName);
  });

  it("retains the intended patient for a matching accessible appointment", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42, doctorId: 5 });
    const policy = resolveToolPolicy("update_appointment_status")!;
    const outcome = await applyPatientScoping(policy, { appointmentId: 900, patientId: 42 }, DOCTOR_A);
    expect(outcome.refusal).toBeUndefined();
    expect(outcome.patientId).toBe(42);
    expect(outcome.sanitizedParams.patientId).toBe(42);
  });

  it("still resolves an accessible appointment without an explicit patient identity", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 42, doctorId: 5 });
    const policy = resolveToolPolicy("update_appointment_status")!;
    const outcome = await applyPatientScoping(policy, { appointmentId: 900 }, DOCTOR_A);
    expect(outcome.refusal).toBeUndefined();
    expect(outcome.patientId).toBe(42);
  });

  it("appointmentId لموعد مريض B يُحلّ ثم يُرفض (BOLA)", async () => {
    mocks.getAppointment.mockResolvedValue({ id: 900, patientId: 77, doctorId: 6 });
    const result = await executeAiTool(
      "update_appointment_status",
      { appointmentId: 900, action: "cancel" },
      DOCTOR_A,
    );
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("عزل الكادر السريري");
    /* لم يصل إلى أي تنفيذ — لا claim ولا تنفيذ (أداة كتابة تتطلب تأكيدًا أصلًا،
       لكن العزل يسبق العرض نفسه). */
  });

  it.each([
    { tool: "update_appointment_status", param: "appointmentId", lookup: mocks.getAppointment },
    { tool: "draft_lab_order_form", param: "labOrderId", lookup: mocks.getLabOrderById },
    { tool: "draft_treatment_plan_form", param: "treatmentPlanId", lookup: mocks.getPlan },
  ])("uses identical public refusal for missing, inaccessible and unreadable $param", async ({ tool, param, lookup }) => {
    const policy = resolveToolPolicy(tool)!;
    const params = { [param]: 900 };
    lookup.mockResolvedValue(null);
    const missing = await applyPatientScoping(policy, params, DOCTOR_A);
    lookup.mockResolvedValue({ id: 900, patientId: 77 });
    const forbidden = await applyPatientScoping(policy, params, DOCTOR_A);
    lookup.mockRejectedValue(new Error("Synthetic read failure"));
    const unreadable = await applyPatientScoping(policy, params, DOCTOR_A);
    expect(missing.refusal?.success).toBe(false);
    expect(forbidden.refusal).toEqual(missing.refusal);
    expect(unreadable.refusal).toEqual(missing.refusal);
    expect(mocks.getPatient).not.toHaveBeenCalled();
  });

  it("الطبيب ممنوع من أداة الدفع أصلًا — الدور يُرفض قبل أي حلّ موارد", async () => {
    mocks.getInvoice.mockResolvedValue({ id: 555, patientId: 77 });
    const result = await executeAiTool(
      "record_patient_payment",
      { invoiceId: 555, amount: "1000", currency: "YER" },
      DOCTOR_A,
    );
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("غير مصرح");
    /* ولم يُستهلك شيء ولا حُلّ مورد — الرفض في البوابة قبل كل شيء. */
  });

  it("labOrderId لأمر معمل مريض B في صياغة النموذج يُرفض", async () => {
    mocks.getLabOrderById.mockResolvedValue({ id: 321, patientId: 77 });
    const result = await executeAiTool(
      "draft_lab_order_form",
      { labOrderId: 321, tooth: "16", shade: "A2" },
      DOCTOR_A,
    );
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("عزل الكادر السريري");
  });

  it("treatmentPlanId لخطة مريض B في صياغة الخطة يُرفض", async () => {
    mocks.getPlan.mockResolvedValue({ id: 88, patientId: 77 });
    const result = await executeAiTool(
      "draft_treatment_plan_form",
      { treatmentPlanId: 88, totalAmount: "400000" },
      DOCTOR_A,
    );
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("عزل الكادر السريري");
  });

  it("معرّف غير موجود لا يسرب شيئًا — رسالة عامة بلا كشف وجود المورد", async () => {
    mocks.getAppointment.mockResolvedValue(null);
    const result = await executeAiTool(
      "update_appointment_status",
      { appointmentId: 424242, action: "cancel" },
      DOCTOR_A,
    );
    expect(result.success).toBe(false);
    expect(result.textSummary).toContain("عزل الكادر السريري");
  });
});

describe("conversationPatientId مُسَمّم — حارس المسار", () => {
  it("سياق مريض الزميل يُسقط عند مدخل المحرك", async () => {
    /* عبر resolvePatientForTool — نفس ما يفعله مسار المحادثة قبل تمريره. */
    const resolution = await resolvePatientForTool({ patientId: 77 }, DOCTOR_A);
    expect(resolution.kind).toBe("denied");
  });

  it("مريض الطبيب نفسه يعبر — السلوك الطبيعي لا يُكسر", async () => {
    const result = await executeAiTool("get_patient_summary", { patientId: 42 }, DOCTOR_A);
    expect(result.success).toBe(true);
    expect(result.textSummary).toContain("سالم عبدالله");
  });
});

describe("Live persisted identity checks", () => {
  it("rejects a stale doctor role before reading an otherwise owned patient", async () => {
    mocks.findUserByUsername.mockResolvedValue({
      id: 11, username: "dr.amjad", role: "reception", isActive: true, partyId: 5,
      permissions: { canViewAllPatients: false },
    });
    const result = await executeAiTool("get_patient_summary", { patientId: 42 }, DOCTOR_A);
    expect(result.success).toBe(false);
    expect(mocks.getPatientFile).not.toHaveBeenCalled();
    expect(mocks.patientLedger).not.toHaveBeenCalled();
  });
});

describe("مسؤول إضافي: canViewAllPatients يفتح الرؤية الموثوقة فقط", () => {
  it("الطبيب بمنحٍ عامة يرى مريض الزميل — المنحة الصريحة تعمل", async () => {
    mocks.findUserByUsername.mockImplementation(async () => ({
      id: 11, username: "dr.amjad", role: "doctor", isActive: true, partyId: 5,
      permissions: { canViewAllPatients: true },
    }));
    const broad: AiToolContext = { ...DOCTOR_A, canViewAllPatients: true, permissions: { canViewAllPatients: true } };
    const result = await executeAiTool("get_patient_summary", { patientId: 77 }, broad);
    expect(result.success).toBe(true);
  });
});
