import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ session: vi.fn(), user: vi.fn(), bookings: vi.fn(), reject: vi.fn(), deleteVisit: vi.fn(), defer: vi.fn(), authorizeVisit: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden", findUserByUsername: f.user, listBookingRequests: f.bookings,
  rejectBookingRequest: f.reject, deleteVisit: f.deleteVisit, deferVisitPayment: f.defer,
}));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: async () => ({ isVerifiedOwner: false }) }));
vi.mock("@/lib/operational-access", () => ({ authorizeVisit: f.authorizeVisit }));
import { GET as availability } from "../app/api/appointments/availability/route";
import { GET as personal } from "../app/api/appointments/mine/route";
import { GET as bookingRequests } from "../app/api/booking-requests/route";
import { PATCH as updateBookingRequest } from "../app/api/booking-requests/[id]/route";
import { POST as schedule } from "../app/api/planned-visits/[id]/schedule/route";
import { POST as rebook } from "../app/api/planned-visits/[id]/rebook/route";
import { GET as readiness } from "../app/api/visits/readiness/route";
import { GET as waiting, POST as addWaiting } from "../app/api/waiting-list/route";
import { PATCH as updateVisit, DELETE as deleteVisit } from "../app/api/visits/[id]/route";
import { POST as scheduleNext } from "../app/api/visits/[id]/next/route";
import { POST as handoff } from "../app/api/visits/[id]/reception-handoff/route";

const request = (path: string, method = "GET", json?: Record<string, unknown>) =>
  new Request("http://localhost/api/" + path, { method, ...(json ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
function permission(role: string, key: string, granted?: boolean) {
  const user = { id: 2, role, username: "synthetic", isActive: true, permissions: granted === undefined ? {} : { [key]: granted } };
  f.session.mockResolvedValue({ userId: user.id, username: user.username, role });
  f.user.mockResolvedValue(user);
}
beforeEach(() => {
  vi.resetAllMocks();
  f.bookings.mockResolvedValue([{ id: 1 }]);
  f.reject.mockResolvedValue({ id: 1 });
  f.deleteVisit.mockResolvedValue({ ok: true });
  f.defer.mockResolvedValue({ ok: true });
  f.authorizeVisit.mockResolvedValue({ ok: true, patientId: 1 });
});
describe("owner-controlled operational permissions", () => {
  const invalid = context("invalid");
  const cases = [
    ["availability", "admin", "canViewAppointments", () => availability(request("appointments/availability"))],
    ["personal", "admin", "canViewAppointments", () => personal(request("appointments/mine?other=1"))],
    ["booking request edit", "admin", "canEditAppointments", () => updateBookingRequest(request("booking-requests/invalid", "PATCH"), invalid)],
    ["plan schedule", "doctor", "canCreateAppointments", () => schedule(request("planned-visits/invalid/schedule", "POST"), invalid)],
    ["plan rebook", "doctor", "canEditAppointments", () => rebook(request("planned-visits/invalid/rebook", "POST"), invalid)],
    ["chair readiness, doctor", "doctor", "canViewVisits", () => readiness(request("visits/readiness?patientId=invalid"))],
    ["chair readiness, assistant", "assistant", "canViewVisits", () => readiness(request("visits/readiness?patientId=invalid"))],
    ["waiting add", "admin", "canCreateVisits", () => addWaiting(request("waiting-list", "POST", {}))],
    ["visit status", "doctor", "canEditVisits", () => updateVisit(request("visits/1", "PATCH", { action: "call" }), context("1"))],
    ["next visit", "doctor", "canEditVisits", () => scheduleNext(request("visits/invalid/next", "POST"), invalid)],
    ["reception handoff", "admin", "canEditVisits", () => handoff(request("visits/invalid/reception-handoff", "POST"), invalid)],
  ] as const;
  it.each(cases)("%s rechecks the flag and keeps ordinary validation", async (_name, role, key, invoke) => {
    permission(role, key, false);
    const denied = await invoke();
    expect(denied.status).toBe(403);
    expect(denied.headers.get("Cache-Control")).toContain("no-store");
    permission(role, key, true);
    expect((await invoke()).status).toBe(400);
  });
  it("keeps inherited request reads and stops reads after explicit revocation", async () => {
    permission("admin", "canViewAppointments");
    expect((await bookingRequests(request("booking-requests"))).status).toBe(200);
    permission("admin", "canViewAppointments", false);
    expect((await bookingRequests(request("booking-requests"))).status).toBe(403);
    expect(f.bookings).toHaveBeenCalledExactlyOnceWith("new");
  });
  it("denies the existing waiting-list read capability before reading rows", async () => {
    permission("admin", "canViewVisits", false);
    expect((await waiting(request("waiting-list"))).status).toBe(403);
  });
  it("does not apply the visit-status toggle to payment deferment", async () => {
    permission("admin", "canEditVisits", false);
    expect((await updateVisit(request("visits/1", "PATCH", { action: "defer" }), context("1"))).status).toBe(200);
    expect(f.defer).toHaveBeenCalledTimes(1);
  });
  it("gates existing admin visit deletion without widening the allowed roles", async () => {
    const invoke = () => deleteVisit(request("visits/1", "DELETE", {}), context("1"));
    permission("admin", "canDeleteVisits", false);
    expect((await invoke()).status).toBe(403);
    permission("doctor", "canDeleteVisits", true);
    expect((await invoke()).status).toBe(403);
    expect(f.deleteVisit).not.toHaveBeenCalled();
    permission("admin", "canDeleteVisits", true);
    expect((await invoke()).status).toBe(200);
    expect(f.deleteVisit).toHaveBeenCalledTimes(1);
  });
});
