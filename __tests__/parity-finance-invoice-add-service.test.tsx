import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  InvoiceAddService,
  type InvoiceAddServiceContext,
} from "../components/InvoiceAddService";

const mockRequireSession = vi.fn();
const mockHasLiveStaffRolePermission = vi.fn();
const mockReadAddService = vi.fn();
const mockPreviewAddService = vi.fn();
const mockAddService = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: (...args: unknown[]) => mockHasLiveStaffRolePermission(...args),
  staffRolePermissionDenied: (role: string, key: string) =>
    Response.json({ message: `denied:${role}:${key}` }, { status: 403 }),
}));

vi.mock("@/lib/invoice-add-service-db", async () => {
  const actual = await vi.importActual<typeof import("../lib/invoice-add-service-db")>(
    "../lib/invoice-add-service-db",
  );
  return {
    ...actual,
    readInvoiceAddService: (...args: unknown[]) => mockReadAddService(...args),
    previewInvoiceAddService: (...args: unknown[]) => mockPreviewAddService(...args),
    addInvoiceService: (...args: unknown[]) => mockAddService(...args),
  };
});

import { parseInvoiceAddServiceCommand } from "../lib/invoice-add-service-db";
import { GET, POST, PUT } from "../app/api/invoices/[id]/add-service/route";

const validHash = "a".repeat(64);

const sampleContext: InvoiceAddServiceContext = {
  original: {
    id: 55,
    invoiceNumber: "INV-0055",
    createdAt: "2026-12-19T09:00:00.000Z",
    patientId: 12,
    currency: "YER",
    netMinor: 15_000,
    settledMinor: 5_000,
    remainingMinor: 10_000,
  },
  sourceHash: validHash,
  services: [
    {
      id: 1,
      name: "تنظيف أسنان",
      category: "general",
      priceMinor: 5_000,
      priceSarMinor: 50,
      priceUsdMinor: 15,
      priceConfigured: true,
      priceProvisional: false,
    },
  ],
  doctors: [{ id: 10, name: "د. أحمد" }],
  planChoices: [{ id: 3, compatible: true }],
  sourceVisitIds: [8],
};

describe("F3 Invoice Add Service — command validation", () => {
  it("accepts a well-formed command and rejects invalid currency or unknown keys", () => {
    const parsed = parseInvoiceAddServiceCommand({
      idempotencyKey: "add-service-key-1",
      expectedSourceHash: validHash,
      reason: "إضافة إجراء علاجي جديد",
      serviceId: 1,
      currency: "YER",
      price: "5000",
      discount: "0",
    });
    expect(parsed.serviceId).toBe(1);
    expect(parsed.currency).toBe("YER");

    expect(() =>
      parseInvoiceAddServiceCommand({
        idempotencyKey: "add-service-key-1",
        expectedSourceHash: validHash,
        reason: "إضافة إجراء علاجي جديد",
        serviceId: 1,
        currency: "EUR",
        price: "5000",
        discount: "0",
      }),
    ).toThrow();

    expect(() =>
      parseInvoiceAddServiceCommand({
        idempotencyKey: "add-service-key-1",
        expectedSourceHash: validHash,
        reason: "إضافة إجراء",
        serviceId: 1,
        currency: "YER",
        price: "5000",
        discount: "0",
        injected: true,
      }),
    ).toThrow();
  });
});

describe("F3 Invoice Add Service — employee UI screen", () => {
  it("renders original invoice snapshot and separate-document service addition form", () => {
    const html = renderToStaticMarkup(
      <InvoiceAddService
        patientId={12}
        invoiceId={55}
        actor="admin"
        allowed
        initialContext={sampleContext}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("invoice-add-service-panel");
    expect(html).toContain("INV-0055");
    expect(html).toContain("تنظيف أسنان");
    expect(html).toContain("د. أحمد");
    expect(html).toContain("invoice-add-service-preview-btn");
    expect(html).toContain("تبقى بنود الأصل وسنداته وتوقيعاته محفوظة");
    expect(html).toContain("15,000 ر.ي");
  });
});

describe("F3 Invoice Add Service — HTTP auth & 403 refusals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated on GET/PUT/POST", async () => {
    mockRequireSession.mockResolvedValue(null);
    const ctx = { params: Promise.resolve({ id: "55" }) };
    expect((await GET(new Request("http://localhost/api/invoices/55/add-service"), ctx)).status).toBe(401);
    expect((await PUT(new Request("http://localhost/api/invoices/55/add-service", { method: "PUT", body: "{}" }), ctx)).status).toBe(401);
    expect((await POST(new Request("http://localhost/api/invoices/55/add-service", { method: "POST", body: "{}" }), ctx)).status).toBe(401);
  });

  it("returns 403 for non-admin roles and revoked canCreateInvoices permission", async () => {
    const ctx = { params: Promise.resolve({ id: "55" }) };
    mockRequireSession.mockResolvedValue({ userId: 2, username: "rec", role: "reception" });
    expect((await GET(new Request("http://localhost/api/invoices/55/add-service"), ctx)).status).toBe(403);
    expect((await PUT(new Request("http://localhost/api/invoices/55/add-service", { method: "PUT", body: "{}" }), ctx)).status).toBe(403);
    expect((await POST(new Request("http://localhost/api/invoices/55/add-service", { method: "POST", body: "{}" }), ctx)).status).toBe(403);

    mockRequireSession.mockResolvedValue({ userId: 3, username: "admin2", role: "admin" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await GET(new Request("http://localhost/api/invoices/55/add-service"), ctx)).status).toBe(403);
    expect((await PUT(new Request("http://localhost/api/invoices/55/add-service", { method: "PUT", body: "{}" }), ctx)).status).toBe(403);
    expect((await POST(new Request("http://localhost/api/invoices/55/add-service", { method: "POST", body: "{}" }), ctx)).status).toBe(403);

    mockHasLiveStaffRolePermission.mockResolvedValue(true);
    mockReadAddService.mockResolvedValue(sampleContext);
    expect((await GET(new Request("http://localhost/api/invoices/55/add-service"), ctx)).status).toBe(200);
  });
});
