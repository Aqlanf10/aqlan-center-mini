import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), appointments: vi.fn() }));
vi.mock("../lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  findUserByUsername: mocks.user,
  listAppointmentsByDate: mocks.appointments,
}));
import { getTodayAppointments } from "../lib/ai-tools/appointment-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "doctor", username: "synthetic-doctor", userId: 11, isDbConnected: true, todayISO: "2026-11-30" };
const doctor = { id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllAppointments: false } };
const own = { patientName: "Synthetic own", doctorName: "Synthetic doctor", doctorId: 5, scheduledTime: "09:00", appointmentType: "consultation", status: "booked", patientPhone: "private-phone", note: "private-note", cancelReason: "private-reason", patientId: 100, id: 200 };
const other = { ...own, patientName: "Synthetic other", doctorId: 9, patientId: 101 };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(doctor);
  mocks.appointments.mockResolvedValue([own, other]);
});

describe("AI appointment summary role scope and minimization", () => {
  it("uses current persisted grants, not stale session grants or identity", async () => {
    const result = await getTodayAppointments({}, { ...ctx, doctorPartyId: 9, permissions: { canViewAllAppointments: true } });
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data[0].patientName).toBe(own.patientName);
    expect(JSON.stringify(result)).not.toMatch(/Synthetic other|private-phone|private-note|private-reason|patientId/);
  });
  it("intersects caller doctor filter with current scope", async () => {
    const result = await getTodayAppointments({ doctorId: 9 }, ctx);
    expect(result.success).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Synthetic other");
    expect(result.cards?.[0].value).toBe("0");
  });
  it("denies an unbound doctor before fetching appointments", async () => {
    mocks.user.mockResolvedValue({ ...doctor, partyId: null });
    expect((await getTodayAppointments({}, ctx)).success).toBe(false);
    expect(mocks.appointments).not.toHaveBeenCalled();
  });
  it("denies a revoked or mismatched user", async () => {
    mocks.user.mockResolvedValue({ ...doctor, isActive: false });
    expect((await getTodayAppointments({}, ctx)).success).toBe(false);
    expect(mocks.appointments).not.toHaveBeenCalled();
  });
  it("keeps the desk schedule while suppressing raw records and arbitrary type labels", async () => {
    mocks.user.mockResolvedValue({ ...doctor, role: "reception" });
    mocks.appointments.mockResolvedValue([{ ...own, appointmentType: "private-diagnosis" }, other]);
    const result = await getTodayAppointments({}, { ...ctx, role: "reception" });
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toEqual({ scheduledTime: own.scheduledTime, patientName: own.patientName, appointmentType: "موعد", doctorName: own.doctorName, status: own.status });
    expect(JSON.stringify(result)).not.toMatch(/private-diagnosis|private-phone|private-note|private-reason/);
  });
  it("does not represent database errors as successful empty reports", async () => {
    mocks.appointments.mockRejectedValue(new Error("private-sql"));
    const result = await getTodayAppointments({}, ctx);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-sql");
  });
  it("does not claim live results when disconnected", async () => {
    expect((await getTodayAppointments({}, { ...ctx, isDbConnected: false })).success).toBe(false);
    expect(mocks.appointments).not.toHaveBeenCalled();
  });
});
