import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createSessionToken, SESSION_COOKIE } from "../lib/auth";
import { proxy } from "../proxy";

/**
 * خصوصية تكلفة مواد المريض (P0.13/P0.16): الطبيب بلا canViewCostPrices يرى
 * الكميات دون القيمة؛ والمدير يرى القيمة. إذن التحصيل يخص رصيد المريض،
 * ولا يغيّر حدود رؤية تكلفة المواد الداخلية للاستقبال.
 */

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  canAccessPatient: vi.fn(),
  findUserByUsername: vi.fn(),
  issuedCostForPatient: vi.fn(),
  hasStaffPermission: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.canAccessPatient }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.hasStaffPermission,
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/db")>();
  return {
    ...actual,
    findUserByUsername: mocks.findUserByUsername,
    issuedCostForPatient: mocks.issuedCostForPatient,
  };
});

import { GET as patientCost } from "../app/api/inventory/patient-cost/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canAccessPatient.mockResolvedValue(true);
  mocks.hasStaffPermission.mockResolvedValue(true);
  mocks.issuedCostForPatient.mockResolvedValue({
    materialCostMinor: 3_500_000,
    issuedCount: 7,
    firstIssuedAt: "2026-08-01",
  });
});

describe("Doctor A يرى تكلفة مريض B — الحجب", () => {
  it("طبيب بلا canViewCostPrices: الكمية بلا قيمة", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "dr.amjad", role: "doctor", partyId: 5 });
    mocks.findUserByUsername.mockResolvedValue({
      id: 2, username: "dr.amjad", isActive: true, partyId: 5,
      permissions: { canViewCostPrices: false },
    });
    const response = await patientCost(
      new Request("http://localhost/api/inventory/patient-cost?patientId=42"),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.issuedCount).toBe(7);
    expect(data.firstIssuedAt).toBe("2026-08-01");
    expect(data.materialCostMinor).toBeNull();
    expect(data.costHidden).toBe(true);
  });

  it("طبيب لا يملك المريض: 403 — العزل قبل الحجب", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "dr.amjad", role: "doctor", partyId: 5 });
    mocks.canAccessPatient.mockResolvedValue(false);
    const response = await patientCost(
      new Request("http://localhost/api/inventory/patient-cost?patientId=77"),
    );
    expect(response.status).toBe(403);
    expect(mocks.issuedCostForPatient).not.toHaveBeenCalled();
  });

  it("المدير يرى القيمة كاملة", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 1, username: "owner", role: "admin" });
    const response = await patientCost(
      new Request("http://localhost/api/inventory/patient-cost?patientId=42"),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.materialCostMinor).toBe(3_500_000);
    expect(data.costHidden).toBeUndefined();
  });

  it("المدير المقيّد بلا canViewInventoryValue تُحجب عنه التكلفة وتبقى الكمية", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 9, username: "delegated-admin", role: "admin" });
    // Grant operational quantity visibility independently; revoke valuation only.
    mocks.hasStaffPermission.mockImplementation(async (_session, key) => key === "canViewInventory");
    const response = await patientCost(
      new Request("http://localhost/api/inventory/patient-cost?patientId=42"),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.issuedCount).toBe(7);
    expect(data.materialCostMinor).toBeNull();
    expect(data.costHidden).toBe(true);
    expect(mocks.hasStaffPermission).toHaveBeenCalledWith(expect.objectContaining({role:"admin"}), "canViewInventory");
    expect(mocks.hasStaffPermission).toHaveBeenCalledWith(expect.objectContaining({role:"admin"}), "canViewInventoryValue");
  });

  it.each(["admin", "doctor", "reception"])("denies %s when operational stock read is withdrawn even if costing is granted", async role => {
    mocks.requireSession.mockResolvedValue({userId:9,username:"synthetic-staff",role});
    mocks.hasStaffPermission.mockImplementation(async (_session,key) => key !== "canViewInventory");
    const response=await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=42"));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.canAccessPatient).not.toHaveBeenCalled();
    expect(mocks.issuedCostForPatient).not.toHaveBeenCalled();
    expect(mocks.findUserByUsername).not.toHaveBeenCalled();
  });

  it("طبيب بمنحة صريحة (canViewCostPrices) يرى القيمة", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "dr.amjad", role: "doctor", partyId: 5 });
    mocks.findUserByUsername.mockResolvedValue({
      id: 2, username: "dr.amjad", isActive: true, partyId: 5,
      permissions: { canViewCostPrices: true },
    });
    const response = await patientCost(
      new Request("http://localhost/api/inventory/patient-cost?patientId=42"),
    );
    const data = await response.json();
    expect(data.materialCostMinor).toBe(3_500_000);
  });
});

describe("Reception patient amounts stay separate from inventory costing", () => {
  it.each([false, true])("preserves issue metadata and hides cost, canCollectPayments=%s", async (canCollectPayments) => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "synthetic.desk", role: "reception", canCollectPayments });
    // Extra internal financial data in a future source DTO must not escape
    // the explicit public shape.
    mocks.issuedCostForPatient.mockResolvedValue({
      materialCostMinor: 3_500_000,
      unitCostMinor: 500_000,
      issuedCount: 7,
      firstIssuedAt: "2026-08-01",
    });
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=42"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issuedCount: 7, firstIssuedAt: "2026-08-01", materialCostMinor: null, costHidden: true,
    });
    expect(mocks.issuedCostForPatient).toHaveBeenCalledExactlyOnceWith(42);
    expect(mocks.findUserByUsername).not.toHaveBeenCalled();
  });

  it("preserves the no-issues result without showing a zero-valued internal cost", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "synthetic.desk", role: "reception" });
    mocks.issuedCostForPatient.mockResolvedValue({ materialCostMinor: 0, issuedCount: 0, firstIssuedAt: null });
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=42"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issuedCount: 0, firstIssuedAt: null, materialCostMinor: null, costHidden: true,
    });
  });

  it.each([false, true])("denies a patient outside reception scope before cost reads, canCollectPayments=%s", async (canCollectPayments) => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "synthetic.desk", role: "reception", canCollectPayments });
    mocks.canAccessPatient.mockResolvedValue(false);
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=77"));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.issuedCostForPatient).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ message: "غير مصرّح لك بالوصول لهذا الملف." });
  });

  it("keeps the existing private, no-store policy on the admitted API path", async () => {
    vi.stubEnv("SESSION_SECRET", "synthetic-patient-inventory-privacy-fixture-no-live-session");
    vi.stubEnv("NODE_ENV", "production");
    try {
      const token = createSessionToken({
        userId: 3, username: "synthetic.desk", role: "reception", expiresAt: Date.now() + 60_000,
      });
      const request = new NextRequest("https://synthetic.invalid/api/inventory/patient-cost?patientId=42", {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
      const response = await proxy(request);
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["", "0", "1.25", "not-an-id", "1e2", "0x2a", "%2B42", "%2042", "9007199254740992", "9007199254740993", "42.000000000000001"])("rejects an invalid patient ID before either database read: %j", async (id) => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "synthetic.desk", role: "reception" });
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=" + id));
    expect(response.status).toBe(400);
    expect(mocks.canAccessPatient).not.toHaveBeenCalled();
    expect(mocks.issuedCostForPatient).not.toHaveBeenCalled();
  });
});

describe("Patient inventory cost handler cache policy", () => {
  it.each([200, 400, 401, 403, 500])("marks direct response %s private and no-store", async (status) => {
    mocks.requireSession.mockResolvedValue(status === 401 ? null : {
      userId: 1, username: "synthetic.admin", role: "admin",
    });
    mocks.canAccessPatient.mockResolvedValue(status !== 403);
    if (status === 500) mocks.issuedCostForPatient.mockRejectedValueOnce(new Error("synthetic read failure"));
    const id = status === 400 ? "invalid" : "42";
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=" + id));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks a masked reception response private and no-store too", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 3, username: "synthetic.desk", role: "reception" });
    const response = await patientCost(new Request("http://localhost/api/inventory/patient-cost?patientId=42"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).materialCostMinor).toBeNull();
  });
});

describe("Patient inventory cost handler role allowlist", () => {
  it.each(["assistant", "cashier", "accountant"] as const)(
    "rejects %s before patient scope or cost reads, even without proxy",
    async (role) => {
      mocks.requireSession.mockResolvedValue({ userId: 4, username: "synthetic.staff", role });
      const response = await patientCost(
        new Request("http://localhost/api/inventory/patient-cost?patientId=42"),
      );
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(mocks.canAccessPatient).not.toHaveBeenCalled();
      expect(mocks.issuedCostForPatient).not.toHaveBeenCalled();
      expect(mocks.findUserByUsername).not.toHaveBeenCalled();
      expect(await response.json()).toEqual({ message: "غير مصرّح لك بالوصول لهذا الملف." });
    },
  );
});
