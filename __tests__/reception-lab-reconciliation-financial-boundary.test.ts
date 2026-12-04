import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic-only test: every backend reader is mocked; no real patients or shared DB access.
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  parties: vi.fn(),
  orders: vi.fn(),
  appointments: vi.fn(),
  balances: vi.fn(),
  schema: vi.fn(),
  settings: vi.fn(),
  audit: vi.fn(),
  settle: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  listParties: mocks.parties,
  listLabOrders: mocks.orders,
  listAppointmentsByDate: mocks.appointments,
  partyDueByCurrency: mocks.balances,
  ensureSchema: mocks.schema,
  getSettings: mocks.settings,
  ratesFromSettings: vi.fn(),
  recordAudit: mocks.audit,
  settleLabOrdersBatch: mocks.settle,
}));

import { GET } from "../app/api/finance/lab-reconciliation/route";
import { apiRouteVerdict } from "../lib/http-permissions";

const request = (query = "") =>
  new Request(`https://synthetic.invalid/api/finance/lab-reconciliation${query}`);
const readers = [
  mocks.parties, mocks.orders, mocks.appointments, mocks.balances,
  mocks.schema, mocks.settings, mocks.audit, mocks.settle,
];
function signIn(role: string) {
  mocks.session.mockResolvedValue({
    role, username: "synthetic-actor", userId: 7000, expiresAt: Date.now() + 60_000,
    financeAccess: role === "accountant" ? { viewReconciliation: true } : undefined,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.parties.mockResolvedValue([]);
  mocks.orders.mockResolvedValue([]);
  mocks.appointments.mockResolvedValue([]);
  mocks.balances.mockResolvedValue([]);
});

describe("P1: laboratory reconciliation financial read boundary", () => {
  it.each(["reception", "doctor", "cashier", "assistant"])(
    "rejects %s for every GET projection before any financial or patient-linked DB reads", async (role) => {
      signIn(role);
      for (const query of ["", "?partyId=17", "?view=lab-balances-v1"]) {
        const response = await GET(request(query));
        expect(response.status).toBe(403);
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        const text = JSON.stringify(await response.json());
        for (const secret of ["patientName", "systemCostMinor", "financialSummary", "orders", "risks"]) {
          expect(text).not.toContain(secret);
        }
      }
      for (const reader of readers) expect(reader).not.toHaveBeenCalled();
    },
  );

  it("rejects anonymous calls with no DB reads", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("?view=lab-balances-v1"))).status).toBe(401);
    for (const reader of readers) expect(reader).not.toHaveBeenCalled();
  });

  it.each(["admin", "accountant"])("retains %s access to synthetic legacy reconciliation", async role => {
    signIn(role);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.labs).toEqual([]);
    expect(body.risks).toEqual([]);
    expect(mocks.parties).toHaveBeenCalledWith("lab");
    expect(mocks.orders).toHaveBeenCalledWith({ limit: 300 });
    expect(mocks.appointments).toHaveBeenCalledTimes(3);
  });

  it("refuses accountant even in a direct route call when the owner disabled reconciliation", async () => {
    mocks.session.mockResolvedValue({
      role: "accountant", username: "synthetic-accountant", userId: 7000,
      expiresAt: Date.now() + 60_000, financeAccess: { viewReconciliation: false },
    });
    for (const suffix of ["", "?partyId=17", "?view=lab-balances-v1"]) {
      const response = await GET(request(suffix));
      expect(response.status).toBe(403);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    for (const reader of readers) expect(reader).not.toHaveBeenCalled();
  });

  it.each(["?partyId=", "?partyId=0", "?partyId=-1", "?partyId=NaN", "?partyId=1.5",
    "?partyId=1e2", "?partyId=0x11", "?partyId=%2017", "?partyId=2147483648",
    "?partyId=17&partyId=18", "?partyId=17&partyId=17"])(
    "rejects malformed or ambiguous detail selectors before any DB read: %s", async (query) => {
      signIn("admin");
      const response = await GET(request(query));
      expect(response.status).toBe(400);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      for (const reader of readers) expect(reader).not.toHaveBeenCalled();
    },
  );

  it("attributes linked orders only by party ID, preserving unique legacy name fallback", async () => {
    signIn("admin");
    mocks.parties.mockResolvedValue([
      { id: 17, name: "Synthetic Lab A", currency: "YER" },
      { id: 18, name: "Synthetic Lab B", currency: "YER" },
    ]);
    const order = (id: number, partyId: number | null, labName: string) => ({
      id, partyId, labName, patientId: id, patientName: "Synthetic patient", patientNumber: "TEST",
      workType: "crown", costMinor: 100, costCurrency: "YER", status: "sent", financialStatus: "pending_delivery",
      sentDate: "2026-12-04", dueDate: "2026-12-05",
    });
    mocks.orders.mockResolvedValue([
      { ...order(1, 18, "Synthetic Lab A"), patientId: 2 },
      order(2, 17, "Former laboratory name"),
      order(3, null, "Synthetic Lab A"),
    ]);
    mocks.appointments.mockResolvedValueOnce([{
      id: 42, patientId: 2, patientName: "Synthetic patient", scheduledDate: "2099-01-01",
      scheduledTime: "09:00", status: "booked",
    }]);
    const detail = await GET(request("?partyId=17"));
    expect(detail.status).toBe(200);
    const detailBody = await detail.json();
    expect(detailBody.orders.map((row: { orderId: number }) => row.orderId)).toEqual([2, 3]);
    expect(detailBody.risks.map((row: { labOrderId: number }) => row.labOrderId)).toEqual([2]);
    const overview = await GET(request());
    expect((await overview.json()).labs.map((row: { activeOrdersCount: number }) => row.activeOrdersCount)).toEqual([2, 1]);
  });

  it("does not assign ambiguous legacy names to either duplicate laboratory", async () => {
    signIn("admin");
    mocks.parties.mockResolvedValue([
      { id: 17, name: "Synthetic Lab", currency: "YER" },
      { id: 18, name: "Synthetic Lab", currency: "YER" },
    ]);
    mocks.orders.mockResolvedValue([
      { id: 1, partyId: null, labName: "Synthetic Lab", status: "sent" },
      { id: 2, partyId: 17, labName: "Synthetic Lab", status: "sent" },
    ]);
    for (const [id, expected] of [[17, [2]], [18, []]] as const) {
      const response = await GET(request(`?partyId=${id}`));
      expect(response.status).toBe(200);
      expect((await response.json()).orders.map((row: { orderId: number }) => row.orderId)).toEqual(expected);
    }
  });

  it("keeps the existing admin-only canonical balance view intact", async () => {
    signIn("admin");
    const response = await GET(request("?view=lab-balances-v1"));
    expect(response.status).toBe(200);
    expect(mocks.balances).toHaveBeenCalledOnce();
    signIn("accountant");
    const denied = await GET(request("?view=lab-balances-v1"));
    expect(denied.status).toBe(403);
    expect(mocks.balances).toHaveBeenCalledOnce();
  });

  it("matches fail-closed HTTP proxy and preserves receptionist patient collection", () => {
    expect(apiRouteVerdict("/api/finance/lab-reconciliation", "GET")).toEqual({
      kind: "registered", pattern: "/api/finance/lab-reconciliation", access: ["admin", "accountant"],
    });
    for (const [path, method] of [
      ["/api/payments", "POST"],
      ["/api/patients/17/ledger", "GET"],
    ] as const) {
      const verdict = apiRouteVerdict(path, method);
      expect(verdict.kind).toBe("registered");
      if (verdict.kind === "registered") expect(verdict.access).toContain("reception");
    }
  });
});
