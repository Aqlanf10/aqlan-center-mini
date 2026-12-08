import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  user: vi.fn(),
  file: vi.fn(),
  ledger: vi.fn(),
  plans: vi.fn(),
  search: vi.fn(),
  exactFile: vi.fn(),
  exactPhone: vi.fn(),
}));
vi.mock("../lib/db", () => ({
  getPatientFile: mocks.file,
  findUserByUsername: mocks.user,
  findPatientsByExactFileNumber: mocks.exactFile,
  findPatientsByExactPhone: mocks.exactPhone,
  searchPatients: mocks.search,
  patientLedger: mocks.ledger,
  openingMinorsOf: vi.fn(() => ({})),
  listPatientPlans: mocks.plans,
  listAppointmentsByDate: vi.fn(),
}));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: mocks.access }));
import { getPatientSummary, searchPatient } from "../lib/ai-tools/patient-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "reception", userId: 11, username: "synthetic-user", isDbConnected: true };
const patient = {
  id: 123, patientNumber: "P-07000", fullName: "Synthetic patient", phone: "",
  medicalAlert: "synthetic-private-alert", gender: "female",
  privateField: "synthetic-private-field",
};
describe("AI patient summary minimizes scoped data", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.user.mockResolvedValue({ id: 11, role: "reception", isActive: true });
    mocks.access.mockResolvedValue(true);
    mocks.file.mockResolvedValue({ patient, visits: [] });
    mocks.ledger.mockResolvedValue({ invoices: [], payments: [], openings: [] });
    mocks.plans.mockResolvedValue([]);
  });
  it("fails closed offline without reading identities or echoing the requested patient ID", async () => {
    const offline = { ...ctx, isDbConnected: false };
    const first = await getPatientSummary({ patientId: 123 }, offline);
    const second = await getPatientSummary({ patientId: 999 }, offline);
    expect(first).toEqual(second);
    expect(first.success).toBe(false);
    expect(first.patientIdAccessed).toBeUndefined();
    expect(first.data).toBeUndefined();
    expect(first.actions).toBeUndefined();
    expect(JSON.stringify(first)).not.toMatch(/123|999/);
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.plans).not.toHaveBeenCalled();
  });
  it("returns patient-level balance only to reception and never raw clinical data or a statement link", async () => {
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(true);
    expect(result.data.patient).toEqual({ id: 123, patientNumber: "P-07000", fullName: "Synthetic patient", phone: "" });
    expect(result.data.balanceText).toEqual(expect.any(String));
    expect(result.data.balance).toBeUndefined();
    expect(result.data.plansCount).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("synthetic-private");
    expect(result.textSummary).not.toContain("المفوتر");
    expect(result.actions?.some(a => a.actionType === "print")).toBe(false);
  });
  it.each(["SAR", "USD"] as const)("warns reception about outstanding %s even when YER is settled", async (currency) => {
    mocks.ledger.mockResolvedValue({
      invoices: [
        { id: 1, totalMinor: 20000, discountMinor: 0, status: "paid", baseCurrency: "YER" },
        { id: 2, totalMinor: 12500, discountMinor: 0, status: "open", baseCurrency: currency },
      ],
      payments: [
        {
          id: 10,
          amountMinor: 20000,
          currency: "YER",
          exchangeRate: 1,
          baseAmountMinor: 20000,
          kind: "payment",
          invoiceId: 1,
          planId: null,
          openingCurrency: null,
        },
      ],
      openings: [],
    });
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(true);
    expect(result.cards?.find(card => card.title === "الحساب الحالي")?.tone).toBe("warn");
    expect(result.data.balanceText).toContain("على المريض");
    expect(result.data.balanceText).not.toContain("مسدّد");
    expect(result.textSummary).not.toContain("مسدّد");
    expect(result.data.balance).toBeUndefined();
  });
  it("keeps the balance card positive when there is genuinely no outstanding debt", async () => {
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(true);
    expect(result.cards?.find(card => card.title === "الحساب الحالي")?.tone).toBe("good");
  });
  it("does not read or return finances for a doctor without the live permission", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true, partyId: 5 });
    mocks.access.mockImplementation(async (_session, _id, permission) => !permission);
    const result = await getPatientSummary({ patientId: 123 }, { ...ctx, role: "doctor", permissions: { canViewPatientPayments: true } });
    expect(result.success).toBe(true);
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.plans).not.toHaveBeenCalled();
    expect(result.data.balance).toBeUndefined();
    expect(result.data.balanceText).toBeUndefined();
    expect(result.actions?.some(a => a.actionType === "print")).toBe(false);
    expect(JSON.stringify(result)).not.toContain("synthetic-private-field");
  });
  it("rejects absent or stale identity before reading a patient", async () => {
    const absent = await getPatientSummary({ patientId: 123 }, { ...ctx, userId: undefined });
    expect(absent.success).toBe(false);
    mocks.user.mockResolvedValue({ id: 99, role: "reception", isActive: true });
    const stale = await getPatientSummary({ patientId: 123 }, ctx);
    expect(stale.success).toBe(false);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("rejects an out-of-scope patient before reading any patient or finance data", async () => {
    mocks.access.mockResolvedValue(false);
    expect((await getPatientSummary({ patientId: 123 }, ctx)).success).toBe(false);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("rejects a mismatched returned file before reading ledger or plans", async () => {
    mocks.file.mockResolvedValue({ patient: { ...patient, id: 124, fullName: "Wrong synthetic identity", patientNumber: "P-07001" }, visits: [] });
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.patientIdAccessed).toBeUndefined();
    expect(result.actions).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/Wrong synthetic identity|P-07001|123/);
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.plans).not.toHaveBeenCalled();
  });
  it("does not query financial data when the authorized file is missing or unreadable", async () => {
    mocks.file.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("synthetic-private-sql"));
    const absent = await getPatientSummary({ patientId: 123 }, ctx);
    const failed = await getPatientSummary({ patientId: 123 }, ctx);
    expect(absent.success).toBe(false);
    expect(failed).toEqual(absent);
    expect(absent.data).toBeUndefined();
    expect(JSON.stringify(failed)).not.toMatch(/synthetic-private-sql|123/);
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.plans).not.toHaveBeenCalled();
  });
  it("never turns a failed ledger read into a settled balance or exposes SQL errors", async () => {
    mocks.ledger.mockRejectedValue(new Error("synthetic-private-sql"));
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("synthetic-private-sql");
  });
});

describe("AI patient search respects live scope and minimizes matches", () => {
  const another = { ...patient, id: 124, patientNumber: "P-07001", fullName: "Synthetic second" };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.user.mockResolvedValue({ id: 11, role: "reception", isActive: true });
    mocks.access.mockResolvedValue(true);
    mocks.file.mockResolvedValue({ patient, visits: [] });
    mocks.ledger.mockResolvedValue({ invoices: [], payments: [], openings: [] });
    mocks.plans.mockResolvedValue([]);
    mocks.search.mockResolvedValue([patient, another]);
    mocks.exactFile.mockResolvedValue([]);
    mocks.exactPhone.mockResolvedValue([]);
  });
  it("fails closed offline without echoing a patient name, phone or file number", async () => {
    const offline = { ...ctx, isDbConnected: false };
    const first = await searchPatient({ term: "Synthetic private name" }, offline);
    for (const term of ["P-07000", "777123456"]) {
      expect(await searchPatient({ term }, offline)).toEqual(first);
    }
    expect(first.success).toBe(false);
    expect(first.cards).toBeUndefined();
    expect(first.data).toBeUndefined();
    expect(JSON.stringify(first)).not.toContain("Synthetic private name");
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("projects identity only in multi-match results and never includes medical alerts or raw fields", async () => {
    const result = await searchPatient({ term: "Synthetic" }, ctx);
    expect(result.success).toBe(true);
    expect(result.data).toEqual([patient, another].map(({ id, patientNumber, fullName, phone }) => ({ id, patientNumber, fullName, phone })));
    expect(JSON.stringify(result)).not.toContain("synthetic-private");
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("uses current doctor scope even when context claims an all-patient grant", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllPatients: false } });
    mocks.access.mockImplementation(async (_session, id, permission) => id === 123 && !permission);
    const result = await searchPatient({ term: "Synthetic" }, { ...ctx, role: "doctor", canViewAllPatients: true, doctorPartyId: 99 });
    expect(mocks.search).toHaveBeenCalledWith("Synthetic", 8, 5);
    expect(result.success).toBe(true);
    expect(result.patientIdAccessed).toBe(123);
    expect(JSON.stringify(result)).not.toContain("Synthetic second");
  });
  it("fails closed for a doctor without a live party link", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true });
    const result = await searchPatient({ term: "Synthetic" }, { ...ctx, role: "doctor", canViewAllPatients: true });
    expect(result.success).toBe(false);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
  });
  it("never treats a staff-typed short number as an internal database ID (patients.id)", async () => {
    // Patient `patient` has internal id=123 and visible patientNumber="P-07000".
    // Typing "123" or "00123" must query visible patient_number ("123"/"00123"), NEVER getPatientFile(123).
    mocks.exactFile.mockResolvedValue([]);
    for (const term of ["123", "00123"]) {
      const result = await searchPatient({ term }, ctx);
      expect(result.success).toBe(false);
      expect(result.patientIdAccessed).toBeUndefined();
      expect(result.data).toBeUndefined();
    }
    expect(mocks.exactFile).toHaveBeenCalledWith("123");
    expect(mocks.exactFile).toHaveBeenCalledWith("00123");
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it("matches a short paper visible file number exactly from DB without fuzzy substitution or internal-ID collision", async () => {
    const paperPatient = { ...patient, id: 502, patientNumber: "45", fullName: "Synthetic paper patient" };
    mocks.exactFile.mockImplementation(async (num: string) => (num === "45" ? [paperPatient] : []));
    mocks.file.mockImplementation(async (id: number) =>
      id === 502 ? { patient: paperPatient, visits: [] } : { patient: { ...patient, id: 45, patientNumber: "BRW-09999" }, visits: [] },
    );
    const result = await searchPatient({ term: "45" }, ctx);
    expect(result.success).toBe(true);
    expect(result.patientIdAccessed).toBe(502);
    expect(mocks.exactFile).toHaveBeenCalledWith("45");
    expect(mocks.file).toHaveBeenCalledWith(502);
    expect(mocks.file).not.toHaveBeenCalledWith(45);
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it("returns the same non-enumerating denial for inaccessible and absent short paper file numbers", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllPatients: false } });
    mocks.access.mockResolvedValue(false);
    const doctor = { ...ctx, role: "doctor" as const, canViewAllPatients: true };
    mocks.exactFile.mockResolvedValueOnce([{ ...patient, id: 502, patientNumber: "45" }]).mockResolvedValueOnce([]);
    const denied = await searchPatient({ term: "45" }, doctor);
    const absent = await searchPatient({ term: "99" }, doctor);
    expect(denied.success).toBe(false);
    expect(absent).toEqual(denied);
    expect(denied.textSummary).toContain("ليس لديك صلاحية");
    expect(JSON.stringify(denied)).not.toContain("45");
    expect(JSON.stringify(absent)).not.toContain("99");
    expect(denied.data).toBeUndefined();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("never guesses when family members share a single phone number", async () => {
    const family = [
      { id: 301, patientNumber: "BRW-03001", fullName: "Synthetic parent", phone: "777555111", medicalAlert: "secret-alert" },
      { id: 302, patientNumber: "BRW-03002", fullName: "Synthetic child one", phone: "777555111", medicalAlert: null },
      { id: 303, patientNumber: "45", fullName: "Synthetic child two", phone: "777555111", medicalAlert: null },
    ];
    mocks.exactPhone.mockResolvedValue(family);
    const result = await searchPatient({ term: "777555111" }, ctx);
    expect(result.success).toBe(true);
    expect(result.patientIdAccessed).toBeUndefined();
    expect(result.data).toEqual(family.map(({ id, patientNumber, fullName, phone }) => ({ id, patientNumber, fullName, phone })));
    expect(JSON.stringify(result)).not.toContain("secret-alert");
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it("rejects stale identity before any patient query", async () => {
    mocks.user.mockResolvedValue({ id: 99, role: "reception", isActive: true });
    expect((await searchPatient({ term: "123" }, ctx)).success).toBe(false);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.exactFile).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it("uses exact DB file-number lookup instead of bounded fuzzy search", async () => {
    mocks.exactFile.mockResolvedValue([patient]);
    const result = await searchPatient({ term: "P-07000" }, ctx);
    expect(result.success).toBe(true);
    expect(result.patientIdAccessed).toBe(123);
    expect(mocks.exactFile).toHaveBeenCalledWith("P-07000");
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.file).toHaveBeenCalledWith(123);
  });
  it("does not substitute another patient when the complete archive number is absent", async () => {
    mocks.exactFile.mockResolvedValue([]);
    const result = await searchPatient({ term: "P-07000" }, ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("does not substitute an accessible patient when the exact archive number is denied", async () => {
    mocks.exactFile.mockResolvedValue([patient]);
    mocks.access.mockImplementation(async (_session, id) => id === 124);
    const result = await searchPatient({ term: "P-07000" }, ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("accepts a lowercase full file prefix without substituting another patient", async () => {
    mocks.exactFile.mockResolvedValue([patient]);
    const result = await searchPatient({ term: "p-07000" }, ctx);
    expect(result.success).toBe(true);
    expect(result.patientIdAccessed).toBe(123);
    expect(mocks.exactFile).toHaveBeenCalledWith("p-07000");
  });
  it("rejects ambiguous case-variant archive identities without selecting a patient", async () => {
    mocks.exactFile.mockResolvedValueOnce([]);
    const absent = await searchPatient({ term: "P-07000" }, ctx);
    mocks.exactFile.mockResolvedValue([patient, { ...another, patientNumber: "p-07000" }]);
    for (const term of ["P-07000", "p-07000"]) {
      const result = await searchPatient({ term }, ctx);
      expect(result.success).toBe(false);
      expect(result).toEqual(absent);
      expect(result.patientIdAccessed).toBeUndefined();
      expect(result.data).toBeUndefined();
      expect(result.actions).toBeUndefined();
      expect(JSON.stringify(result)).not.toMatch(/P-07000|p-07000|Synthetic/);
    }
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("does not substitute the other case-variant when one conflicting identity is denied", async () => {
    mocks.user.mockResolvedValue({ id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllPatients: false } });
    mocks.exactFile.mockResolvedValue([patient, { ...another, patientNumber: "p-07000" }]);
    mocks.access.mockImplementation(async (_session, id) => id === 124);
    const result = await searchPatient({ term: "P-07000" }, { ...ctx, role: "doctor" });
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("applies the same exact archive rule to configurable BRW prefixes including 4-digit and 5-digit numbers", async () => {
    const brwPatient = { ...patient, id: 700, patientNumber: "BRW-7000" };
    mocks.exactFile.mockImplementation(async (num: string) => (num.toUpperCase() === "BRW-7000" ? [brwPatient] : []));
    mocks.file.mockResolvedValue({ patient: brwPatient, visits: [] });
    expect((await searchPatient({ term: "BRW-07429" }, ctx)).success).toBe(false);
    expect(mocks.file).not.toHaveBeenCalled();
    const matched = await searchPatient({ term: "brw-7000" }, ctx);
    expect(matched.success).toBe(true);
    expect(matched.patientIdAccessed).toBe(700);
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it("does not return internal database errors to the caller", async () => {
    mocks.search.mockRejectedValue(new Error("synthetic-private-sql"));
    const result = await searchPatient({ term: "Synthetic" }, ctx);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("synthetic-private-sql");
  });
});
