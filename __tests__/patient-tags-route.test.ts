import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  session: vi.fn(), edit: vi.fn(), scope: vi.fn(), query: vi.fn(), audit: vi.fn(),
}));
vi.mock("../lib/session", () => ({ requireSession: deps.session }));
vi.mock("../lib/patient-tags", () => ({ mayEditPatientTags: deps.edit }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: deps.scope }));
vi.mock("../lib/db", () => ({ getPool: () => ({}), insertAuditRow: deps.audit }));
vi.mock("../lib/transactions", () => ({ withTransaction: (_pool: unknown, run: (client: unknown) => unknown) => run({ query: deps.query }) }));
import { GET, PATCH } from "../app/api/patients/[id]/tags/route";
import { patientTagStaffActions } from "../lib/staff-access-patient-tags";
import { DEFAULT_DOCTOR_PERMISSIONS } from "../lib/doctor-permissions";

const context = { params: Promise.resolve({ id: "12" }) };
const get = () => GET(new Request("http://localhost/api/patients/12/tags"), context);
const patch = (body: unknown) => PATCH(new Request("http://localhost/api/patients/12/tags", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}), context);
beforeEach(() => {
  vi.resetAllMocks();
  deps.session.mockResolvedValue({ username: "synthetic", role: "reception", userId: 34 });
  deps.edit.mockResolvedValue(true);
  deps.scope.mockResolvedValue(true);
  deps.query.mockImplementation(async (text: string) => ({
    rows: text.startsWith("SELECT flags") ? [{ flags: ["قديم", "VIP"] }] : text.includes("FROM settings") ? [{ value: "VIP,جديد" }] : [],
  }));
});

describe("patient tag workspace", () => {
  it("returns only flags, available choices and edit state for the addressed patient", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ id: 12, flags: ["قديم", "VIP"], options: ["VIP", "جديد"], editable: true });
    expect(deps.query.mock.calls[0][0]).toBe("SELECT flags FROM patients WHERE id=$1");
  });
  it("adds an allowed tag or removes a retired one without touching contact, financial, or clinical columns", async () => {
    for (const flags of [["قديم", "VIP", "جديد"], ["VIP"]]) {
      const response = await patch({ flags, expectedFlags: ["قديم", "VIP"] });
      expect(response.status).toBe(200);
      expect(deps.query).toHaveBeenCalledWith("UPDATE patients SET flags=$2::text[] WHERE id=$1", [12, flags]);
      expect(deps.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor: "synthetic", entityId: 12 }));
    }
  });
  it.each([
    [409, { flags: ["VIP"], expectedFlags: ["VIP"] }],
    [400, { flags: [], expectedFlags: null }],
    [400, { flags: [] }],
    [400, { flags: ["اختيار غير مسجل"], expectedFlags: ["قديم", "VIP"] }],
    [400, { flags: ["VIP"], expectedFlags: ["قديم", "VIP"], medicalAlert: "synthetic" }],
  ])("refuses invalid or stale edits before the mutation and audit", async (status, body) => {
    expect((await patch(body)).status).toBe(status);
    expect(deps.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
    expect(deps.audit).not.toHaveBeenCalled();
  });
  it("retains a read-only desk view on revocation and refuses a forged write", async () => {
    deps.edit.mockResolvedValue(false);
    expect(await (await get()).json()).toMatchObject({ editable: false });
    deps.query.mockClear();
    expect((await patch({ flags: [], expectedFlags: ["قديم", "VIP"] })).status).toBe(403);
    expect(deps.query).not.toHaveBeenCalled();
  });
  it("protects another patient's labels when the user has no admission", async () => {
    deps.session.mockResolvedValue({ role: "assistant" });
    deps.edit.mockResolvedValue(false);
    expect((await get()).status).toBe(403);
    expect(deps.query).not.toHaveBeenCalled();
  });
  it("matches native editing only for desk, admin and permitted doctors", () => {
    const [action] = patientTagStaffActions;
    const permissions = { ...DEFAULT_DOCTOR_PERMISSIONS, canEditPatient: true };
    for (const role of ["reception", "admin", "doctor"]) expect(action.legacy(role, permissions)).toBe(true);
    for (const role of ["assistant", "cashier", "accountant"]) expect(action.legacy(role, permissions)).toBe(false);
    expect(action.legacy("doctor", { ...permissions, canEditPatient: false })).toBe(false);
  });
});
