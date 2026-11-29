import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as catalogue, POST as createItem } from "../app/api/inventory/route";
import { PATCH as changeService } from "../app/api/settings/appointment-services/[id]/route";

const state = vi.hoisted(() => ({
  role: "assistant",
  grants: new Set<string>(),
  revokedInTransaction: new Set<string>(),
  transaction: { query: vi.fn() },
  createItem: vi.fn(), inventory: vi.fn(), alerts: vi.fn(), readService: vi.fn(), writeService: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ username: "operator", role: state.role }) }));
vi.mock("@/lib/transactions", () => ({
  withTransaction: (_pool: unknown, work: (tx: unknown) => Promise<unknown>) => work(state.transaction),
}));
vi.mock("@/lib/staff-action-access", () => ({
  staffActionAllowed: (_session: unknown, key: string, _legacy: boolean, tx?: unknown) =>
    state.grants.has(key) && !(tx && state.revokedInTransaction.has(key)),
}));
vi.mock("@/lib/db", () => ({
  getPool: () => ({}),
  getAppointmentService: state.readService, updateAppointmentService: state.writeService,
  createInventoryItem: state.createItem, listInventoryItems: state.inventory, inventoryAlerts: state.alerts,
}));

const patch = (body: unknown) => changeService(new Request("http://localhost/api/settings/appointment-services/1",
  { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "1" }) });
const post = () => createItem(new Request("http://localhost/api/inventory", {
  method: "POST", body: JSON.stringify({ name: "Test item", minLevel: 0 }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "assistant"; state.grants.clear(); state.revokedInTransaction.clear();
  state.readService.mockResolvedValue({
    id: 1, code: "VISIT", nameAr: "جلسة", specialty: "general", defaultDurationMinutes: 20,
    bufferBeforeMinutes: 0, bufferAfterMinutes: 0, requiresProvider: true, requiresChair: true,
    allowsConcurrentProviderWork: false, consumesEmergencyReserve: false, priority: 50, sortOrder: 1, isActive: true,
  });
  state.writeService.mockResolvedValue({ ok: true, service: { id: 1 } });
  state.createItem.mockResolvedValue({ id: 2, category: "other" });
});

describe("operational staff execution boundaries", () => {
  it("returns only catalogue fields and alerts to a newly admitted restricted role", async () => {
    expect((await catalogue()).status).toBe(403);
    expect(state.inventory).not.toHaveBeenCalled();
    state.grants.add("inventory.references.view");
    state.inventory.mockResolvedValue([{ id: 2, name: "Item", balance: 4, note: "private", createdBy: "staff" }]);
    state.alerts.mockResolvedValue({ lowItems: [], expired: [], soon: [] });
    const data = await (await catalogue()).json();
    expect(data.items).toEqual([{ id: 2, name: "Item", balance: 4 }]);
    expect((await post()).status).toBe(403);
  });

  it("checks the creation grant again on the writer's transaction", async () => {
    state.grants.add("inventory.items.create");
    state.revokedInTransaction.add("inventory.items.create");
    expect((await post()).status).toBe(403);
    expect(state.createItem).not.toHaveBeenCalled();
    state.revokedInTransaction.clear();
    expect((await post()).status).toBe(201);
    expect(state.createItem).toHaveBeenCalledWith(expect.objectContaining({ createdBy: "operator" }), state.transaction);
  });

  it("applies the activation grant only to activation, using the locked current service", async () => {
    state.grants.add("settings.appointment-services.set-active");
    expect((await patch({ isActive: false, nameAr: "جديد" })).status).toBe(403);
    expect(state.readService).not.toHaveBeenCalled();
    expect((await patch({ isActive: false })).status).toBe(200);
    expect(state.readService).toHaveBeenCalledWith(1, state.transaction);
    expect(state.writeService).toHaveBeenCalledWith(1, expect.objectContaining({ nameAr: "جلسة", isActive: false }),
      { actor: "operator", actorRole: "assistant" }, state.transaction);
  });

  it("refuses active-state fields for a details-only editor", async () => {
    state.grants.add("settings.appointment-services.edit");
    expect((await patch({ isActive: false })).status).toBe(403);
    expect((await patch({ nameAr: "جديد" })).status).toBe(200);
    expect(state.writeService).toHaveBeenCalledWith(1, expect.objectContaining({ nameAr: "جديد", isActive: true }),
      expect.anything(), state.transaction);
  });
});
