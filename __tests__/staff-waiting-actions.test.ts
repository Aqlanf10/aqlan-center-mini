import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET as detail, PATCH } from "../app/api/waiting-list/[id]/route";
import { POST } from "../app/api/waiting-list/route";

const s = vi.hoisted(() => ({
  grants: new Set<string>(), revoked: new Set<string>(), allowedPatient: 23,
  tx: { query: vi.fn() }, add: vi.fn(), update: vi.fn(), close: vi.fn(), offer: vi.fn(), history: vi.fn(),
  entry: { id: 7, patientId: 23, patientName: "private", patientPhone: "private", note: "private", status: "waiting" },
}));
vi.mock("@/lib/db", () => ({ getPool: () => ({}), getWaitingEntry: async () => s.entry, addWaitingEntry: s.add,
  updateWaitingPreferences: s.update, resolveWaitingEntry: s.close, markWaitingOffered: s.offer, listWaitingContactEvents: s.history }));
vi.mock("@/lib/session", () => ({ revalidateSessionInTransaction: async (session:unknown) => session, requireSession: async () => ({ username: "cash-operator", role: "cashier" }) }));
vi.mock("@/lib/transactions", () => ({ withTransaction: (_: unknown, work: (tx: unknown) => Promise<unknown>) => work(s.tx) }));
vi.mock("@/lib/staff-action-access", () => ({ staffActionAllowed: (_: unknown, key: string, _legacy: boolean, tx?: unknown) =>
  s.grants.has(key) && !(tx && s.revoked.has(key)) }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: async () => false }));
vi.mock("@/lib/staff-clinic-authority", () => ({ inStaffPatientScope: async (_: unknown, id: number) => id === s.allowedPatient }));
vi.mock("@/lib/waiting-list-match", () => ({}));
vi.mock("@/lib/waiting-list-booking", () => ({}));

const context = { params: Promise.resolve({ id: "7" }) };
const request = (method: string, body: unknown) => new Request("http://localhost/api/waiting-list",
  { method, body: JSON.stringify(body) });
beforeEach(() => {
  vi.clearAllMocks(); s.grants.clear(); s.revoked.clear(); s.allowedPatient = 23;
  s.tx.query.mockResolvedValue({ rows: [{ patient_id: 23 }] });
  s.add.mockResolvedValue({ ok: true, entry: s.entry }); s.update.mockResolvedValue({ ok: true, entry: s.entry });
  s.close.mockResolvedValue({ ok: true });
});

describe("patient-specific waiting commands", () => {
  it("writes only in scope and returns a restricted acknowledgment on success", async () => {
    s.grants.add("waiting.entries.create");
    expect((await POST(request("POST", { patientId: 24 }))).status).toBe(403);
    const response = await POST(request("POST", { patientId: 23 }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 7, status: "waiting" });
    expect(s.add).toHaveBeenCalledWith(expect.objectContaining({ patientId: 23 }),
      { actor: "cash-operator", actorRole: "cashier" }, s.tx);
  });
  it("checks the mutable entry's patient and the grant in the writer transaction", async () => {
    s.grants.add("waiting.entries.edit-preferences");
    s.revoked.add("waiting.entries.edit-preferences");
    const prefs = () => PATCH(request("PATCH", { action: "preferences", preferredPeriod: "morning" }), context);
    expect((await prefs()).status).toBe(403);
    s.revoked.clear();
    s.tx.query.mockResolvedValueOnce({ rows: [{ patient_id: 88 }] });
    expect((await prefs()).status).toBe(404);
    expect(s.update).not.toHaveBeenCalled();
    expect(await (await prefs()).json()).toEqual({ id: 7, status: "waiting" });
  });
  it("separates closing from preferences, contact history, offering and conversion", async () => {
    s.grants.add("waiting.entries.close");
    expect((await detail(new Request("http://localhost/"), context)).status).toBe(403);
    for (const action of ["preferences", "offer", "contact", "book", "booked"]) {
      expect((await PATCH(request("PATCH", { action }), context)).status).toBe(403);
    }
    expect((await PATCH(request("PATCH", { action: "cancelled" }), context)).status).toBe(400);
    expect((await PATCH(request("PATCH", { action: "cancelled", reason: "تم التواصل" }), context)).status).toBe(200);
    expect(s.close).toHaveBeenCalledTimes(1);
    expect(s.history).not.toHaveBeenCalled();
    expect(s.offer).not.toHaveBeenCalled();
  });
});
