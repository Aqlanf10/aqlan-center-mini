import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), orders: vi.fn() }));
vi.mock("../lib/db", () => ({ findUserByUsername: mocks.user, listLabOrders: mocks.orders }));
import { getLabCases } from "../lib/ai-tools/lab-tools";
import type { AiToolContext } from "../lib/ai-tools/types";

const ctx: AiToolContext = { role: "doctor", userId: 11, username: "synthetic-doctor", isDbConnected: true };
const doctor = { id: 11, role: "doctor", isActive: true, partyId: 5, permissions: { canViewAllPatients: false } };
const order = { patientName: "Synthetic patient", labName: "Synthetic lab", dueDate: "2026-12-01", status: "sent",
  serviceName: "Synthetic crown", shade: "A1", costMinor: 998877, payableId: 42, note: "private-note", patientPhone: "private-phone" };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(doctor);
  mocks.orders.mockResolvedValue([order]);
});
describe("AI lab summary authorization and data minimization", () => {
  it("uses persisted scope even with stale broad grants", async () => {
    const result = await getLabCases({}, { ...ctx, canViewAllPatients: true, doctorPartyId: 99 });
    expect(result.success).toBe(true);
    expect(mocks.orders).toHaveBeenCalledWith(expect.objectContaining({ scopeDoctorPartyId: 5 }));
    expect(result.data[0]).toEqual({ patientName: order.patientName, labName: order.labName, dueDate: order.dueDate, status: order.status, work: order.serviceName, shade: order.shade });
    expect(JSON.stringify(result)).not.toMatch(/998877|payableId|private-note|private-phone/);
  });
  it("denies a doctor missing a bound party before querying", async () => {
    mocks.user.mockResolvedValue({ ...doctor, partyId: null });
    expect((await getLabCases({}, ctx)).success).toBe(false);
    expect(mocks.orders).not.toHaveBeenCalled();
  });
  it("denies stale identity", async () => {
    mocks.user.mockResolvedValue({ ...doctor, id: 99 });
    expect((await getLabCases({}, ctx)).success).toBe(false);
    expect(mocks.orders).not.toHaveBeenCalled();
  });
  it("keeps desk operational status without clinical work, shade or financial detail", async () => {
    mocks.user.mockResolvedValue({ ...doctor, role: "reception" });
    const result = await getLabCases({}, { ...ctx, role: "reception" });
    expect(result.success).toBe(true);
    expect(result.data).toEqual([{ patientName: order.patientName, labName: order.labName, dueDate: order.dueDate, status: order.status }]);
    expect(JSON.stringify(result)).not.toMatch(/Synthetic crown|A1|998877|payableId|private-note|private-phone/);
  });
  it("does not disguise a database failure as an empty successful report", async () => {
    mocks.orders.mockRejectedValue(new Error("private-sql"));
    const result = await getLabCases({}, ctx);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private-sql");
  });
  it("does not claim successful live retrieval when disconnected", async () => {
    expect((await getLabCases({}, { ...ctx, isDbConnected: false })).success).toBe(false);
    expect(mocks.orders).not.toHaveBeenCalled();
  });
});
