import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), searchPatients: vi.fn() }));
vi.mock("../lib/db", () => ({
  ensureSchema: async () => {}, getPool: () => ({ query: mocks.query }), searchPatients: mocks.searchPatients,
}));
import { receptionPatientLookup } from "../lib/ai-tools/reception-patient";

const identity = { id: 100023, fullName: "Synthetic patient", patientNumber: "SYN-23", phone: null };
beforeEach(() => vi.resetAllMocks());

it("projects receptionist searches down to identity and uses the nonclinical search projection", async () => {
  mocks.searchPatients.mockResolvedValue([{ ...identity, medicalAlert: "PRIVATE_CLINICAL", amountMinor: 3700 }]);
  const result = await receptionPatientLookup("Synthetic");
  expect(result.matches).toEqual([identity]);
  expect(result.text).not.toMatch(/3700|PRIVATE_CLINICAL/);
  expect(mocks.searchPatients).toHaveBeenCalledWith("Synthetic", 8, null, "identity");
});
it("looks up an explicitly typed six-digit ID without reading the patient file", async () => {
  mocks.query.mockResolvedValue({ rows: [identity] });
  expect((await receptionPatientLookup(identity.id)).matches).toEqual([identity]);
  expect(mocks.query).toHaveBeenCalledWith('SELECT id, full_name AS "fullName", patient_number AS "patientNumber", phone FROM patients WHERE id=$1', [identity.id]);
  expect(mocks.searchPatients).not.toHaveBeenCalled();
});
it("does not substitute another patient for a missing explicit ID", async () => {
  mocks.query.mockResolvedValue({ rows: [] });
  expect((await receptionPatientLookup(23)).matches).toEqual([]);
  expect(mocks.searchPatients).not.toHaveBeenCalled();
});
