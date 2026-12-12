import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  requireSession: vi.fn(),
  recordAudit: vi.fn(),
  ensureSchema: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  ensureSchema: mocks.ensureSchema,
  getPool: () => ({ query: mocks.query }),
  journalEntries: vi.fn(),
  recordAudit: mocks.recordAudit,
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));

import { GET } from "../app/api/export/route";

const request = (table: string) =>
  new Request("http://localhost/api/export?table=" + table + "&from=2026-12-01&to=2026-12-12");

describe("CSV financial units (synthetic rows only)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireSession.mockResolvedValue({ username: "synthetic-admin", role: "admin" });
  });

  it("labels invoice minors and exports each invoice's original currency", async () => {
    mocks.query.mockResolvedValue({ rows: [
      { invoice_number: "TEST-1", full_name: "Synthetic", date: "2026-12-01", total_minor: 12500, discount_minor: 500, greatest: 12000, status: "paid", created_by: "test", base_currency: "SAR" },
      { invoice_number: "TEST-2", full_name: "Synthetic", date: "2026-12-01", total_minor: 12500, discount_minor: 500, greatest: 12000, status: "paid", created_by: "test", base_currency: "YER" },
    ] });
    const res = await GET(request("invoices"));
    expect(res.status).toBe(200);
    expect(mocks.query.mock.calls[0][0]).toContain("i.created_by, i.base_currency");
    const lines = (await res.text()).split("\r\n");
    expect(lines[0]).toContain("الإجمالي (وحدات صغرى)");
    expect(lines[0]).toMatch(/,العملة$/);
    expect(lines[1]).toBe("TEST-1,Synthetic,2026-12-01,12500,500,12000,paid,test,SAR");
    expect(lines[2]).toBe("TEST-2,Synthetic,2026-12-01,12500,500,12000,paid,test,YER");
  });

  it("inherits currency from the parent invoice for line items", async () => {
    mocks.query.mockResolvedValue({ rows: [{ invoice_number: "TEST-1", full_name: "Synthetic", date: "2026-12-01", description: "Test", quantity: 2, unit_price_minor: 125, total_minor: 250, name: "Doctor", base_currency: "USD" }] });
    const res = await GET(request("invoice_items"));
    expect(res.status).toBe(200);
    expect(mocks.query.mock.calls[0][0]).toContain("d.name, i.base_currency");
    const lines = (await res.text()).split("\r\n");
    expect(lines[0]).toContain("سعر الوحدة (وحدات صغرى)");
    expect(lines[0]).toMatch(/,العملة$/);
    expect(lines[1]).toBe("TEST-1,Synthetic,2026-12-01,Test,2,125,250,Doctor,USD");
  });

  it.each(["payments", "expenses", "payables"])("labels the recorded YER equivalent for %s without converting data", async (table) => {
    mocks.query.mockResolvedValue({ rows: [] });
    const res = await GET(request(table));
    expect(res.status).toBe(200);
    const header = (await res.text()).split("\r\n")[0];
    expect(header).toContain("المبلغ (وحدات صغرى)");
    expect(header).toContain("المكافئ (YER، وحدات صغرى)");
  });

  it.each([["opening_balances", "المبلغ"], ["lab_orders", "التكلفة"]])("labels native units for %s", async (table, label) => {
    mocks.query.mockResolvedValue({ rows: [] });
    const res = await GET(request(table));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(label + " (وحدات صغرى)");
  });

  it("does not allow reception to download financial exports", async () => {
    mocks.requireSession.mockResolvedValue({ username: "synthetic-reception", role: "reception" });
    expect((await GET(request("invoices"))).status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.recordAudit).not.toHaveBeenCalled();
  });
});
