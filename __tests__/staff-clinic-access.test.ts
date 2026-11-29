import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";
import { clinicStaffActions } from "../lib/staff-access-clinic";

const stubs = vi.hoisted(() => ({
  session: vi.fn(), scope: vi.fn(), query: vi.fn(), release: vi.fn(), arrive: vi.fn(), overrides: vi.fn(),
}));
vi.mock("../lib/session", () => ({ requireSession: stubs.session }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: stubs.scope }));
vi.mock("../lib/staff-access-store", () => ({ readStaffActionOverride: stubs.overrides }));
vi.mock("../lib/db", () => ({
  getPool: () => ({ connect: async () => ({ query: stubs.query, release: stubs.release }) }),
  arriveAppointment: stubs.arrive, CLINIC_TIME_ZONE: "Asia/Aden",
}));
import { GET, POST } from "../app/api/staff-clinic/patient/route";
import { documentAllowed } from "../lib/staff-clinic-authority";

const employee = (role: string, staffAccessOverrides: Record<string, boolean> = {}) => ({
  userId: 17, role, username: "synthetic", expiresAt: Date.now() + 60000, staffAccessOverrides,
});
const read = (section: string) => GET(new Request("https://clinic.test/api/staff-clinic/patient?number=P-42&view=" + section));
const arrival = () => POST(new Request("https://clinic.test/api/staff-clinic/patient", {
  method: "POST", body: JSON.stringify({ patientId: 42, appointmentId: 52 }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  stubs.overrides.mockImplementation(async (session, key) => session.staffAccessOverrides[key]);
  stubs.scope.mockResolvedValue(true);
  stubs.query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM patients")) return { rows: [{ id: 42, fullName: "Synthetic", patientNumber: "P-42", phone: null }] };
    if (sql.includes("FROM lab_orders")) return { rows: [{ id: 8, status: "needed", date: "2026-11-29", title: "TEST" }] };
    return { rows: [] };
  });
});

describe("employee patient work", () => {
  it("admits only the explicit clinical order projection for a cashier", async () => {
    stubs.session.mockResolvedValue(employee("cashier", { "clinical.lab.view": true }));
    expect((await read("waiting")).status).toBe(403);
    const result = await read("lab");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ rows: [{ id: 8, status: "needed", date: "2026-11-29", title: "TEST" }] });
    const selected = stubs.query.mock.calls.find(([sql]) => String(sql).includes("FROM lab_orders"));
    expect(selected?.[0]).toMatch(/^SELECT id, due_date::text AS date, work_type AS title, status/);
    expect(selected?.[1]).toEqual([42]);
  });

  it("keeps ownership and today's attendance independent of the assigned action", async () => {
    for (const role of ["assistant", "doctor"]) {
      stubs.session.mockResolvedValue(employee(role, { "clinical.lab.view": true }));
      stubs.scope.mockResolvedValue(false);
      expect((await read("lab")).status).toBe(404);
    }
    expect(stubs.query.mock.calls.every(([sql]) => !String(sql).includes("FROM lab_orders"))).toBe(true);
  });

  it("separates write-only upload, preview and scoped delegation", async () => {
    const cashier = employee("cashier", { "clinical.documents.upload": true });
    expect(await documentAllowed(cashier, 42, "upload")).toBe(true);
    expect(await documentAllowed(cashier, 42, "view")).toBe(false);
    const reception = employee("reception", { "clinical.documents.upload": false });
    expect(await documentAllowed(reception, 42, "upload")).toBe(false);
    expect(await documentAllowed(reception, 42, "view")).toBe(false);
    expect(clinicStaffActions.every(action => action.allowDelegation === false)).toBe(true);
  });

  it("revalidates arrival against the actual patient and current action before commit", async () => {
    const session = employee("cashier", { "appointments.arrive": true });
    stubs.session.mockResolvedValue(session);
    let actualPatient = 45;
    const client = {} as DbClient;
    stubs.arrive.mockImplementation(async (_id, _actor, authorize: (client: DbClient, id: number) => Promise<void>) => {
      await authorize(client, actualPatient);
      return true;
    });
    expect((await arrival()).status).toBe(403);
    actualPatient = 42;
    stubs.overrides.mockResolvedValue(false);
    expect((await arrival()).status).toBe(403);
    stubs.overrides.mockResolvedValue(true);
    expect((await arrival()).status).toBe(200);
    expect(stubs.overrides).toHaveBeenCalledWith(expect.objectContaining({ role: "cashier" } as Partial<SessionPayload>), "appointments.arrive", client);
  });
});
