import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(), accessPatient: vi.fn(), findUser: vi.fn(), chart: vi.fn(),
  diagnosis: vi.fn(), endo: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: h.session }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: h.accessPatient }));
vi.mock("@/lib/db", () => ({
  findUserByUsername: h.findUser, recordToothCondition: h.chart,
  recordPatientDiagnosis: h.diagnosis, recordAudit: h.audit,
}));
vi.mock("@/lib/endodontics-db", () => ({ openEndoTreatment: h.endo }));

import { POST as chart } from "../app/api/patients/[id]/chart/route";
import { POST as diagnosis } from "../app/api/patients/[id]/diagnoses/route";
import { POST as endo } from "../app/api/patients/[id]/endo/route";

const doctor = { userId: 7, role: "doctor", username: "synthetic-clinician" };
const params = { params: Promise.resolve({ id: "21" }) };
const scenarios = [
  { area: "chart", handler: chart, write: h.chart, body: { toothCode: 36, condition: "caries" }},
  { area: "diagnoses", handler: diagnosis, write: h.diagnosis, body: { content: { dental: "Synthetic finding" } }},
  { area: "endo", handler: endo, write: h.endo, body: { toothCode: 36, caseId: 31 }},
];
const input = (area: string, body: object) =>
  new Request("https://example.test/api/patients/21/" + area, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
const account = (permissions: Record<string, boolean>) => ({
  id: doctor.userId, role: doctor.role, username: doctor.username, isActive: true, permissions,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.session.mockResolvedValue(doctor);
  h.accessPatient.mockResolvedValue(true);
  h.findUser.mockResolvedValue(account({}));
  h.chart.mockResolvedValue({ id: 43, surfaces: null });
  h.diagnosis.mockResolvedValue({ id: 44, version: 1 });
  h.endo.mockResolvedValue({ ok: true, treatment: { id: 45 } });
  h.audit.mockResolvedValue(undefined);
});

it.each(scenarios)("$area applies a current grant and revocation without changing legacy default", async ({ area, handler, write, body }) => {
  expect((await handler(input(area, body), params)).status).toBe(201);
  h.findUser.mockResolvedValue(account({ canDocumentClinicalVisit: false }));
  expect((await handler(input(area, body), params)).status).toBe(403);
  expect(write).toHaveBeenCalledTimes(1);
  h.findUser.mockResolvedValue(account({ canDocumentClinicalVisit: true }));
  expect((await handler(input(area, body), params)).status).toBe(201);
  expect(write).toHaveBeenCalledTimes(2);
});

it.each(scenarios)("$area keeps role and patient scope even with the right enabled", async ({ area, handler, write, body }) => {
  h.findUser.mockResolvedValue(account({ canDocumentClinicalVisit: true }));
  h.accessPatient.mockResolvedValueOnce(false);
  expect((await handler(input(area, body), params)).status).toBe(403);
  h.session.mockResolvedValue({ ...doctor, role: "reception" });
  expect((await handler(input(area, body), params)).status).toBe(403);
  expect(write).not.toHaveBeenCalled();
});
