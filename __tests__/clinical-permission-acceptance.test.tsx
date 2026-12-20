import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), allowed: vi.fn(), access: vi.fn(), prescriptions: vi.fn(),
  suggestions: vi.fn(), prescription: vi.fn(), staff: vi.fn(), voidRx: vi.fn(),
  analysis: vi.fn(), patient: vi.fn(), settings: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.allowed,
  staffRolePermissionDenied: () => Response.json({ message: "denied" }, {
    status: 403, headers: { "Cache-Control": "private, no-store" },
  }),
}));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.access }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/db")>(),
  listPatientPrescriptions: mocks.prescriptions,
  prescribedBefore: mocks.suggestions,
  getPrescription: mocks.prescription,
  findUserByUsername: mocks.staff,
  voidPrescription: mocks.voidRx,
  getCephAnalysisForCompare: mocks.analysis,
  getPatient: mocks.patient,
  getSettingsSafe: mocks.settings,
}));
vi.mock("@/components/PrintHeader", () => ({ PrintHeader: () => null, PrintFooter: () => null }));
vi.mock("@/components/PrintButton", () => ({ PrintButton: () => null }));

import { GET as prescriptionHistory } from "../app/api/patients/[id]/prescriptions/route";
import { POST as prescriptionVoid } from "../app/api/prescriptions/[id]/void/route";
import CephComparePrintPage from "../app/print/ceph-compare/page";

const doctor = { userId: 2, username: "synthetic-clinician", role: "doctor", partyId: 5 };
const history = () => prescriptionHistory(new Request("http://localhost/api/patients/42/prescriptions"),
  { params: Promise.resolve({ id: "42" }) });
const voidRx = () => prescriptionVoid(new Request("http://localhost/api/prescriptions/311/void", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ reason: "Synthetic prescription void acceptance witness" }),
}), { params: Promise.resolve({ id: "311" }) });
const print = () => CephComparePrintPage({ searchParams: Promise.resolve({ first: "21", second: "22" }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(doctor);
  mocks.allowed.mockResolvedValue(true);
  mocks.access.mockResolvedValue(true);
  mocks.prescriptions.mockResolvedValue([]);
  mocks.suggestions.mockResolvedValue([]);
  mocks.prescription.mockResolvedValue({ patientId: 42, doctorPartyId: 5, createdBy: doctor.username });
  mocks.staff.mockResolvedValue({ ...doctor, isActive: true });
  mocks.voidRx.mockResolvedValue({ ok: true });
  mocks.analysis.mockImplementation(async (id: number) => ({
    id, patientId: 42, phase: "pretreatment", xrayDate: null, measurements: [],
  }));
  mocks.patient.mockResolvedValue({ fullName: "Synthetic patient", patientNumber: "S-42" });
  mocks.settings.mockResolvedValue({});
});

describe("existing individual clinical permissions are enforced at secondary entry points", () => {
  it("authorizes history after current grant and checks patient scope", async () => {
    expect((await history()).status).toBe(200);
    expect(mocks.allowed).toHaveBeenCalledWith(doctor, "canViewPrescriptions");
    expect(mocks.access).toHaveBeenCalledWith(doctor, 42);
    expect(mocks.prescriptions).toHaveBeenCalledWith(42);
    expect(mocks.suggestions).toHaveBeenCalledWith(42);
  });

  it("revokes history access on the same session without fetching clinical history", async () => {
    expect((await history()).status).toBe(200);
    mocks.prescriptions.mockClear();
    mocks.suggestions.mockClear();
    mocks.allowed.mockResolvedValue(false);
    expect((await history()).status).toBe(403);
    expect(mocks.prescriptions).not.toHaveBeenCalled();
    expect(mocks.suggestions).not.toHaveBeenCalled();
  });

  it("does not use an individual history grant to admit a non-clinical role", async () => {
    mocks.session.mockResolvedValue({ ...doctor, role: "reception" });
    expect((await history()).status).toBe(403);
    expect(mocks.prescriptions).not.toHaveBeenCalled();
  });

  it("denies prescription void when current write ability is withdrawn", async () => {
    mocks.allowed.mockResolvedValue(false);
    expect((await voidRx()).status).toBe(403);
    expect(mocks.allowed).toHaveBeenCalledWith(doctor, "canWritePrescriptions");
    expect(mocks.voidRx).not.toHaveBeenCalled();
  });

  it("retains issuer-specific void authority after current grant", async () => {
    expect((await voidRx()).status).toBe(200);
    expect(mocks.voidRx).toHaveBeenCalledTimes(1);
    mocks.prescription.mockResolvedValue({ patientId: 42, doctorPartyId: 9, createdBy: "synthetic-colleague" });
    expect((await voidRx()).status).toBe(403);
    expect(mocks.voidRx).toHaveBeenCalledTimes(1);
  });

  it("checks the print action, not merely X-ray read access, before opening comparison print", async () => {
    mocks.access.mockImplementation(async (...args: unknown[]) => args[5] !== "print");
    await expect(print()).rejects.toThrow();
    expect(mocks.access).toHaveBeenCalledWith(doctor, 42, "canViewXrays", undefined, undefined, "print");
    expect(mocks.patient).not.toHaveBeenCalled();
    expect(mocks.settings).not.toHaveBeenCalled();
  });
});
