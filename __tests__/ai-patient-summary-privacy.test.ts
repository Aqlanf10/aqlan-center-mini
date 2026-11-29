import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  access: vi.fn(), user: vi.fn(), file: vi.fn(), ledger: vi.fn(), plans: vi.fn(),
}));
vi.mock("../lib/db", () => ({
  getPatientFile: mocks.file, findUserByUsername: mocks.user,
  searchPatients: vi.fn(), patientLedger: mocks.ledger,
  openingMinorsOf: vi.fn(() => ({})), listPatientPlans: mocks.plans,
  listAppointmentsByDate: vi.fn(),
}));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: mocks.access }));
import { getPatientSummary } from "../lib/ai-tools/patient-tools";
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
  it("never turns a failed ledger read into a settled balance or exposes SQL errors", async () => {
    mocks.ledger.mockRejectedValue(new Error("synthetic-private-sql"));
    const result = await getPatientSummary({ patientId: 123 }, ctx);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("synthetic-private-sql");
  });
});
