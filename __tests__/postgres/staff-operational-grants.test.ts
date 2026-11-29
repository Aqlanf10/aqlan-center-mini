import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { sessionPermissionVersion, type SessionPayload } from "../../lib/auth";
import { INVENTORY_PURCHASE_PROTOCOL } from "../../lib/inventory-purchase-protocol";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { validatePostgresTestTarget } from "./_safe-target";
import { dropPublicSchema, stubPostgresEnv } from "./_setup";

const target = validatePostgresTestTarget(process.env);
stubPostgresEnv();
vi.mock("server-only", () => ({}));
const principal = vi.hoisted(() => ({ current: null as SessionPayload | null }));
vi.mock("@/lib/session", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/session")>(),
  requireSession: async () => {
    if (!principal.current) return null;
    const { readStaffActionOverrides } = await import("../../lib/staff-access-store");
    const overrides = await readStaffActionOverrides(principal.current);
    return overrides && { ...principal.current, staffAccessOverrides: overrides };
  },
}));

const db = await import("../../lib/db");
const policy = await import("../../lib/staff-access-store");
const inventory = await import("../../app/api/inventory/route");
const receiptWriter = await import("../../app/api/inventory/[id]/movements/route");
const receiptList = await import("../../app/api/inventory/purchase-receipts/route");
const waitList = await import("../../app/api/waiting-list/route");
const waitEntry = await import("../../app/api/waiting-list/[id]/route");
const services = await import("../../app/api/settings/appointment-services/route");
const serviceChanges = await import("../../app/api/settings/appointment-services/[id]/route");

let owner: SessionPayload, employee: SessionPayload;
beforeAll(async () => {
  await dropPublicSchema(target.testUrl.toString());
  await db.ensureSchema();
  owner = await purchaseTestSession("operations-test-owner", "admin");
  employee = await purchaseTestSession("operations-test-cashier", "cashier");
  employee.permissionVersion = sessionPermissionVersion("cashier", undefined);
  const fingerprint = await db.getPool().query<{ value: string }>(
    "SELECT encode(sha256(convert_to(id::text||':'||username||':'||(extract(epoch from created_at)*1000000)::bigint::text,'UTF8')),'hex') AS value FROM users WHERE id = $1",
    [owner.userId],
  );
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", String(owner.userId));
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", fingerprint.rows[0].value);
  principal.current = employee;
});
afterAll(async () => { principal.current = null; await db.resetPoolForTesting(); vi.unstubAllEnvs(); });

async function grant(grants: Record<string, boolean>) {
  const current = await policy.staffAccessTarget(owner, employee.userId);
  await policy.updateStaffAccess(owner, employee.userId, { expectedRevision: current.revision, grants });
}
const context = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const request = (method: string, body: unknown, headers?: Record<string, string>) => new Request("http://localhost/unit", {
  method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});

it("records only an authorized stock receipt, lists its limited fields, and revokes replay", async () => {
  const item = await db.createInventoryItem({ name: "Synthetic gloves", category: "other", unit: "box", minLevel: 1, note: null, createdBy: owner.username });
  const key = randomUUID();
  const expiryDate = "2001-11-11";
  const receive = () => receiptWriter.POST(request("POST", {
    protocol: INVENTORY_PURCHASE_PROTOCOL, purchase: { kind: "in", qty: 2, unitCost: "3", expiryDate },
  }, { "Idempotency-Key": key, "X-Purchase-Actor": employee.username, "X-Purchase-Actor-Id": String(employee.userId) }), context(item.id));
  expect((await receive()).status).toBe(403);
  await grant({ "inventory.references.view": true, "inventory.purchases.record": true, "inventory.purchase-receipts.view": true });
  const accepted = await receive();
  expect(accepted.status).toBe(201);
  const result = await accepted.json();
  expect(result).toMatchObject({ status: "committed", payableCreated: false, replayed: false, result: { movement: { expiryDate } } });
  expect(await (await receive()).json()).toMatchObject({ movementId: result.movementId, replayed: true, result: { movement: { expiryDate } } });
  const originalZone = process.env.TZ;
  try {
    for (const hostZone of ["UTC", "Asia/Aden"]) {
      vi.stubEnv("TZ", hostZone);
      const directory = await inventory.GET();
      expect(directory.status).toBe(200);
      expect((await directory.json()).alerts.expired).toContainEqual(expect.objectContaining({ itemId: item.id, expiryDate }));
    }
  } finally {
    vi.stubEnv("TZ", originalZone);
  }
  const { receipts } = await (await receiptList.GET()).json();
  expect(Object.keys(receipts[0]).sort()).toEqual(["movementId", "name", "quantity", "receivedAt", "unit"].sort());
  expect(receipts[0]).toMatchObject({ name: "Synthetic gloves", unit: "box", movementId: result.movementId });
  await grant({ "inventory.purchases.record": false });
  expect((await receive()).status).toBe(403);
  expect((await receiptList.GET()).status).toBe(200);
  expect((await db.getInventoryItemDetail(item.id))?.item.balance).toBe(2);

  const desk = await purchaseTestSession("receipt-list-test-desk", "reception");
  principal.current = desk;
  const receiptAction = "inventory.purchase-receipts.view";
  try {
    const initial = await policy.staffAccessTarget(owner, desk.userId);
    expect(initial.defaults[receiptAction]).toBe(false);
    expect(initial.grants["inventory.references.view"]).toBe(true);
    expect((await receiptList.GET()).status).toBe(403);
    const granted = await policy.updateStaffAccess(owner, desk.userId, {
      expectedRevision: initial.revision, grants: { [receiptAction]: true },
    });
    const allowed = await receiptList.GET();
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ receipts });
    await policy.updateStaffAccess(owner, desk.userId, {
      expectedRevision: granted.revision, grants: { [receiptAction]: null },
    });
    expect((await receiptList.GET()).status).toBe(403);
    const itemDetail = await import("../../app/api/inventory/[id]/route");
    const detail = await itemDetail.GET(new Request("http://localhost/unit"), context(item.id));
    expect(detail.status).toBe(200);
    expect((await detail.json()).movements).toContainEqual(expect.objectContaining({ id: result.movementId }));
  } finally {
    principal.current = employee;
  }
});

it("separates waiting creation, preference and closure on a real patient", async () => {
  const patient = await db.createPatient({ fullName: "Synthetic Waiting", phone: "730001234", altPhone: null,
    gender: "female", birthYear: 1990, address: null, medicalAlert: null, note: null });
  await grant({ "waiting.patient-list": true, "waiting.entries.create": true });
  const created = await waitList.POST(request("POST", { patientId: patient.id }));
  expect(created.status).toBe(201);
  const entry = await created.json();
  expect(Object.keys(entry).sort()).toEqual(["id", "status"]);
  const change = (body: unknown) => waitEntry.PATCH(request("PATCH", body), context(entry.id));
  expect((await change({ action: "preferences", preferredPeriod: "morning" })).status).toBe(403);
  await grant({ "waiting.entries.edit-preferences": true });
  expect((await change({ action: "preferences", preferredPeriod: "morning" })).status).toBe(200);
  expect((await db.getWaitingEntry(entry.id))?.preferredPeriod).toBe("morning");
  expect((await change({ action: "cancelled", reason: "Synthetic" })).status).toBe(403);
  await grant({ "waiting.entries.close": true });
  expect((await change({ action: "cancelled", reason: "Synthetic" })).status).toBe(200);
  expect((await db.getWaitingEntry(entry.id))?.status).toBe("cancelled");
  expect((await waitEntry.GET(new Request("http://localhost/"), context(entry.id))).status).toBe(403);
});

it("creates a service and independently authorizes editing details and disabling it", async () => {
  await grant({ "settings.appointment-services.view": true, "settings.appointment-services.create": true });
  const created = await services.POST(request("POST", { code: "staff_booking_test", nameAr: "خدمة تجريبية",
    specialty: "general", defaultDurationMinutes: 20, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    requiresProvider: true, requiresChair: true, allowsConcurrentProviderWork: false, consumesEmergencyReserve: false,
    priority: 10, sortOrder: 1, isActive: true }));
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const change = (body: unknown) => serviceChanges.PATCH(request("PATCH", body), context(id));
  await grant({ "settings.appointment-services.edit": true });
  expect((await change({ nameAr: "تعديل تجريبي", isActive: false })).status).toBe(403);
  expect((await change({ nameAr: "تعديل تجريبي" })).status).toBe(200);
  await grant({ "settings.appointment-services.edit": false, "settings.appointment-services.set-active": true });
  expect((await change({ isActive: false })).status).toBe(200);
  expect(await db.getAppointmentService(id)).toMatchObject({ nameAr: "تعديل تجريبي", isActive: false });
});
