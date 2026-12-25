import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  findUserByUsername: vi.fn(),
  doctorOwnsPatient: vi.fn(),
  listOpenPastAppointments: vi.fn(),
  listMissedAppointments: vi.fn(),
  listLapsedPatients: vi.fn(),
  markAppointmentFollowedUp: vi.fn(),
  markPatientRecalled: vi.fn(),
  recordAudit: vi.fn(),
  listAppointmentsByDate: vi.fn(),
  labWorkForPatients: vi.fn(),
  doctorOwnedPatientIds: vi.fn(),
  bookAppointment: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/db", () => ({ ...h, CLINIC_TIME_ZONE: "Asia/Aden" }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: vi.fn(async () => ({ isVerifiedOwner: false })) }));
vi.mock("@/lib/book-appointment", () => ({ bookAppointment: h.bookAppointment }));

import { GET as getRecall, POST as postRecall } from "@/app/api/recall/route";
import { GET as getAppointments } from "@/app/api/appointments/route";

type FixtureRole = "admin" | "reception" | "doctor";
const entries = [{ id: 31, patientId: 41 }, { id: 32, patientId: 42 }];
function staff(id: number, role: FixtureRole, permissions: Record<string, boolean> = {}) {
  return { id, username: `syn-governance-${id}`, role, isActive: true, partyId: role === "doctor" ? id : null, permissions };
}
function select(user: ReturnType<typeof staff>) {
  h.requireSession.mockResolvedValue({ userId: user.id, username: user.username, role: user.role, partyId: user.partyId });
}
const recallRequest = () => new Request("http://test.invalid/api/recall");
const appointmentRequest = () => new Request("http://test.invalid/api/appointments?date=2026-12-25");
const mark = (kind: string, id = 31) => postRecall(new Request("http://test.invalid/api/recall", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, id }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  h.listOpenPastAppointments.mockResolvedValue(entries);
  h.listMissedAppointments.mockResolvedValue(entries);
  h.listLapsedPatients.mockResolvedValue(entries);
  h.markAppointmentFollowedUp.mockResolvedValue(true);
  h.markPatientRecalled.mockResolvedValue(true);
  h.recordAudit.mockResolvedValue(undefined);
  h.listAppointmentsByDate.mockResolvedValue([{ ...entries[0], doctorId: 9 }]);
  h.labWorkForPatients.mockResolvedValue([]);
  h.doctorOwnsPatient.mockImplementation(async (_doctor, id) => id === 41);
  h.doctorOwnedPatientIds.mockResolvedValue(new Set([41]));
});
describe("Recall and appointment live authorization (synthetic route boundaries)", () => {
  it.each(["admin", "reception"] as const)("separates read, mark and scope for %s; withdrawal leaves the peer unchanged", async role => {
    const a = staff(1, role, { canMarkRecall: false, canViewAppointments: true, canViewPatients: true });
    const b = staff(2, role, { canMarkRecall: true, canViewAppointments: true, canViewPatients: true });
    h.findUserByUsername.mockImplementation(async username => username === a.username ? a : b);
    select(a);
    expect((await mark("missed")).status).toBe(403);
    expect(h.markAppointmentFollowedUp).not.toHaveBeenCalled();
    expect((await getRecall(recallRequest())).status).toBe(200);
    a.permissions.canMarkRecall = true;
    expect((await mark("missed")).status).toBe(200);
    a.permissions.canViewAppointments = false;
    expect((await mark("missed")).status).toBe(403);
    const partial = await (await getRecall(recallRequest())).json();
    expect(partial.missed).toEqual([]);
    expect(partial.openPast).toEqual([]);
    expect(partial.lapsed).toEqual(entries);
    expect((await mark("lapsed", 41)).status).toBe(200);
    a.permissions.canMarkRecall = false;
    expect((await mark("lapsed", 41)).status).toBe(403);
    select(b);
    expect((await mark("missed")).status).toBe(200);
  });

  it("only exposes the doctor's scoped patients and rejects revoked appointment reads", async () => {
    const doctor = staff(9, "doctor", { canViewAppointments: true, canViewPatients: true, canViewLabOrders: false });
    h.findUserByUsername.mockResolvedValue(doctor);
    select(doctor);
    const feed = await (await getRecall(recallRequest())).json();
    expect(feed.openPast).toEqual([entries[0]]);
    expect(feed.missed).toEqual([entries[0]]);
    expect(feed.lapsed).toEqual([entries[0]]);
    expect((await mark("missed")).status).toBe(403);
    expect((await getAppointments(appointmentRequest())).status).toBe(200);
    expect(h.labWorkForPatients).not.toHaveBeenCalled();
    doctor.permissions.canViewAppointments = false;
    expect((await getAppointments(appointmentRequest())).status).toBe(403);
  });
});
