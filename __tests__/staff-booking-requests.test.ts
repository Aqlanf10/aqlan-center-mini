import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookingRequestAccess } from "../lib/staff-booking-requests";

const deps = vi.hoisted(() => ({
  session: vi.fn(), fresh: vi.fn(), override: vi.fn(), query: vi.fn(), list: vi.fn(), reject: vi.fn(),
  confirm: vi.fn(), existing: vi.fn(), judge: vi.fn(), user: vi.fn(), commit: vi.fn(),
}));
vi.mock("../lib/session", () => ({ requireSession: deps.session }));
vi.mock("../lib/staff-access-store", () => ({ readStaffActionOverrides: deps.fresh, readStaffActionOverride: deps.override }));
vi.mock("../lib/capacity-context", () => ({ loadCapacityContext: async () => ({}), resolveService: async () => null }));
vi.mock("../lib/book-appointment", async original => ({
  ...await original<typeof import("../lib/book-appointment")>(), judgeBookingInDay: deps.judge,
}));
vi.mock("../lib/db", () => ({
  ensureSchema: async () => {}, getPool: () => ({ connect: async () => ({ query: deps.query, release() {} }) }),
  listBookingRequests: deps.list, rejectBookingRequest: deps.reject, confirmBookingRequest: deps.confirm,
  existingPatientForBookingRequest: deps.existing, findUserByUsername: deps.user,
  writeAppointmentInDay: deps.commit,
}));
import { GET } from "../app/api/booking-requests/route";
import { PATCH } from "../app/api/booking-requests/[id]/route";

const url = "http://localhost/api/booking-requests";
const context = { params: Promise.resolve({ id: "42" }) };
const request = (action: string) => new Request(url + "/42", { method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action, date: "2027-02-01", time: "10:30", durationMinutes: 30, overrideReason: "synthetic" }),
});
const actor = { role: "reception", username: "desk", userId: 3, staffAccessOverrides: {} };

beforeEach(() => {
  vi.resetAllMocks();
  deps.session.mockResolvedValue(actor);
  deps.fresh.mockResolvedValue({});
  deps.query.mockResolvedValue({ rows: [] });
  deps.list.mockResolvedValue([{ id: 42 }]);
  deps.reject.mockResolvedValue({ id: 42, status: "rejected" });
  deps.user.mockResolvedValue({ permissions: { canOverrideCapacity: false } });
  deps.existing.mockResolvedValue(null);
  deps.judge.mockResolvedValue({ ok: true });
  deps.commit.mockImplementation(async ({ judge, commit }) => {
    const client = { query: deps.query };
    const verdict = await judge([], client);
    return verdict.ok ? { ok: true, value: await commit(client) } : verdict;
  });
  deps.confirm.mockImplementation(async (input, client) => {
    await input.authorizePatientCreate(client);
    return { appointmentId: 7, patientId: 5 };
  });
});

describe("desk booking requests", () => {
  it("keeps clinic-wide applicants restricted to front desk roles even with unrelated grants", async () => {
    for (const role of ["doctor", "assistant", "cashier", "accountant"]) {
      deps.session.mockResolvedValue({ ...actor, role, staffAccessOverrides: { "appointments.requests.view": true, "appointments.create": true } });
      expect((await GET(new Request(url))).status).toBe(403);
      expect((await PATCH(request("confirm"), context)).status).toBe(403);
    }
    expect(deps.list).not.toHaveBeenCalled();
    expect(deps.existing).not.toHaveBeenCalled();
  });
  it("rechecks queue access and clears write controls independent of the signed-in role", async () => {
    deps.fresh.mockResolvedValueOnce({ "appointments.requests.view": false });
    const denied = await GET(new Request(url));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toContain("no-store");
    expect(deps.list).not.toHaveBeenCalled();
    deps.fresh.mockResolvedValue({ "appointments.requests.reject": false, "appointments.create": false });
    const workspace = await GET(new Request(url + "?view=workspace"));
    expect(await workspace.json()).toEqual({ requests: [{ id: 42 }], access: { view: true, confirm: false, reject: false } });
    expect(await (await GET(new Request(url))).json()).toEqual([{ id: 42 }]);
  });
  it("rechecks reject inside the same transaction that updates the request", async () => {
    deps.fresh.mockResolvedValueOnce({ "appointments.requests.reject": false });
    expect((await PATCH(request("reject"), context)).status).toBe(403);
    expect(deps.reject).not.toHaveBeenCalled();
    expect((await PATCH(request("reject"), context)).status).toBe(200);
    expect(deps.reject.mock.calls[0][1]).toBe(deps.fresh.mock.calls[1][1]);
  });
  it.each(["appointments.requests.view", "appointments.requests.confirm", "appointments.create"])(
    "rejects a withdrawn %s before looking up a patient or computing a capacity warning", async key => {
      deps.fresh.mockResolvedValueOnce({ [key]: false });
      expect((await PATCH(request("confirm"), context)).status).toBe(403);
      expect(deps.existing).not.toHaveBeenCalled();
      expect(deps.confirm).not.toHaveBeenCalled();
      expect(deps.judge).not.toHaveBeenCalled();
    });
  it("uses current capacity rights and checks new-patient registration at the write", async () => {
    deps.override.mockResolvedValue(false);
    expect((await PATCH(request("confirm"), context)).status).toBe(403);
    expect(deps.override).toHaveBeenCalledWith(actor, "patients.create", deps.confirm.mock.calls[0][1]);
    expect(deps.judge.mock.calls[0][0].canOverride).toBe(false);
    expect(deps.user.mock.calls[0][1]).toBe(deps.confirm.mock.calls[0][1]);
  });
  it("preserves admin/reception defaults and supports read-only desk queues", () => {
    for (const role of ["admin", "reception"]) {
      expect(bookingRequestAccess(role)).toEqual({ view: true, confirm: true, reject: true });
      expect(bookingRequestAccess(role, { "appointments.requests.confirm": false, "appointments.requests.reject": false }))
        .toEqual({ view: true, confirm: false, reject: false });
    }
  });
});
