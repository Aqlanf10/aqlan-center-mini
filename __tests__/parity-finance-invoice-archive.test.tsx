import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVOICE_ARCHIVE_MIGRATION_MESSAGE,
  INVOICE_ARCHIVE_POLICY_MESSAGE,
  invoiceArchiveEligibility,
  parseInvoiceArchiveCommand,
  type InvoiceArchiveView,
} from "../lib/invoice-archive";
import { readInvoiceArchiveView } from "../lib/invoice-maintenance-view";
import { InvoiceArchive } from "../components/InvoiceArchive";

const mockRequireSession = vi.fn();
const mockHasLiveStaffRolePermission = vi.fn();
const mockListInvoiceArchive = vi.fn();
const mockReadInvoiceArchive = vi.fn();
const mockChangeInvoiceArchive = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: (...args: unknown[]) => mockHasLiveStaffRolePermission(...args),
  staffRolePermissionDenied: (role: string, key: string) =>
    Response.json({ message: `denied:${role}:${key}` }, { status: 403 }),
}));

vi.mock("@/lib/invoice-archive-db", () => ({
  listInvoiceArchive: (...args: unknown[]) => mockListInvoiceArchive(...args),
  readInvoiceArchive: (...args: unknown[]) => mockReadInvoiceArchive(...args),
  changeInvoiceArchive: (...args: unknown[]) => mockChangeInvoiceArchive(...args),
}));

import { GET as LIST_GET } from "../app/api/invoices/archive/route";
import { GET as ONE_GET, POST as ONE_POST } from "../app/api/invoices/[id]/archive/route";

const settledView: InvoiceArchiveView = {
  invoiceId: 101,
  patientId: 7,
  invoiceNumber: "INV-0101",
  currency: "YER",
  status: "paid",
  version: 0,
  archived: false,
  latest: null,
  readiness: "ready",
  eligibility: { canArchive: true, code: null, message: null, remainingMinor: 0 },
};

describe("F2 Invoice Archive — domain logic & view validation", () => {
  it("allows archiving only when settlement remainingMinor is strictly 0", () => {
    expect(invoiceArchiveEligibility("paid", 0)).toEqual({
      canArchive: true,
      code: null,
      message: null,
      remainingMinor: 0,
    });
    expect(invoiceArchiveEligibility("paid", 500)).toMatchObject({
      canArchive: false,
      code: "policy_decision_required",
      message: INVOICE_ARCHIVE_POLICY_MESSAGE,
    });
    expect(invoiceArchiveEligibility("open", null)).toMatchObject({
      canArchive: false,
      code: "policy_decision_required",
    });
  });

  it("parses valid commands and rejects malformed or extra fields", () => {
    expect(
      parseInvoiceArchiveCommand({
        action: "archive",
        reason: "تنظيم إداري",
        idempotencyKey: "archive-key-0001",
        expectedVersion: 0,
      }),
    ).toEqual({
      action: "archive",
      reason: "تنظيم إداري",
      idempotencyKey: "archive-key-0001",
      expectedVersion: 0,
    });
    expect(() =>
      parseInvoiceArchiveCommand({
        action: "archive",
        reason: "ok",
        idempotencyKey: "archive-key-0001",
        expectedVersion: 0,
      }),
    ).toThrow();
    expect(() =>
      parseInvoiceArchiveCommand({
        action: "archive",
        reason: "سبب صحيح",
        idempotencyKey: "archive-key-0001",
        expectedVersion: 0,
        extra: true,
      }),
    ).toThrow();
  });

  it("rejects mismatched migration_pending archive view", () => {
    expect(readInvoiceArchiveView(settledView, 7, 101)).not.toBeNull();
    expect(readInvoiceArchiveView(settledView, 99, 101)).toBeNull();
    expect(
      readInvoiceArchiveView(
        {
          ...settledView,
          readiness: "migration_pending",
          eligibility: { canArchive: true, code: null, message: null, remainingMinor: null },
        },
        7,
        101,
      ),
    ).toBeNull();
  });
});

describe("F2 Invoice Archive — employee UI screen", () => {
  it("renders ready settled invoice archive form", () => {
    const html = renderToStaticMarkup(
      <InvoiceArchive
        patientId={7}
        invoiceId={101}
        actor="admin"
        allowed
        initialView={settledView}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("invoice-archive-panel");
    expect(html).toContain("INV-0101");
    expect(html).toContain("ضمن السجل الجاري");
    expect(html).toContain("تأكيد الأرشفة");
  });

  it("renders migration_pending status clearly without pretending archive state", () => {
    const html = renderToStaticMarkup(
      <InvoiceArchive
        patientId={7}
        invoiceId={101}
        actor="admin"
        allowed
        initialView={{
          ...settledView,
          readiness: "migration_pending",
          eligibility: {
            canArchive: false,
            code: "migration_pending",
            message: INVOICE_ARCHIVE_MIGRATION_MESSAGE,
            remainingMinor: null,
          },
        }}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("الهجرة المقترحة");
    expect(html).toContain(INVOICE_ARCHIVE_MIGRATION_MESSAGE);
  });
});

describe("F2 Invoice Archive — HTTP auth & 403 refusals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue(null);
    expect((await LIST_GET(new Request("http://localhost/api/invoices/archive?patientId=7"))).status).toBe(401);
    expect(
      (
        await ONE_GET(new Request("http://localhost/api/invoices/101/archive"), {
          params: Promise.resolve({ id: "101" }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await ONE_POST(
          new Request("http://localhost/api/invoices/101/archive", { method: "POST", body: "{}" }),
          { params: Promise.resolve({ id: "101" }) },
        )
      ).status,
    ).toBe(401);
  });

  it("returns 403 for unauthorized role and revoked live permission", async () => {
    mockRequireSession.mockResolvedValue({ userId: 2, username: "doc", role: "doctor" });
    expect((await LIST_GET(new Request("http://localhost/api/invoices/archive?patientId=7"))).status).toBe(403);
    expect(
      (
        await ONE_GET(new Request("http://localhost/api/invoices/101/archive"), {
          params: Promise.resolve({ id: "101" }),
        })
      ).status,
    ).toBe(403);

    mockRequireSession.mockResolvedValue({ userId: 3, username: "acct", role: "accountant" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await LIST_GET(new Request("http://localhost/api/invoices/archive?patientId=7"))).status).toBe(403);

    mockHasLiveStaffRolePermission.mockResolvedValue(true);
    mockListInvoiceArchive.mockResolvedValue({ readiness: "ready", invoices: [], archivedInvoices: [] });
    expect((await LIST_GET(new Request("http://localhost/api/invoices/archive?patientId=7"))).status).toBe(200);
    // Accountant cannot archive/restore
    expect(
      (
        await ONE_POST(
          new Request("http://localhost/api/invoices/101/archive", { method: "POST", body: "{}" }),
          { params: Promise.resolve({ id: "101" }) },
        )
      ).status,
    ).toBe(403);

    // Delegated admin with revoked canViewInvoices is refused
    mockRequireSession.mockResolvedValue({ userId: 4, username: "admin2", role: "admin" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect(
      (
        await ONE_POST(
          new Request("http://localhost/api/invoices/101/archive", { method: "POST", body: "{}" }),
          { params: Promise.resolve({ id: "101" }) },
        )
      ).status,
    ).toBe(403);

    mockHasLiveStaffRolePermission.mockResolvedValue(true);
    mockChangeInvoiceArchive.mockResolvedValue({
      receipt: null,
      current: settledView,
      replayed: false,
      noop: false,
      acknowledgment: { idempotencyKey: "k-12345678", action: "archive", expectedVersion: 0, actor: "admin2", invoiceId: 101, patientId: 7 },
    });
    const okRes = await ONE_POST(
      new Request("http://localhost/api/invoices/101/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "archive",
          reason: "تنظيم إداري",
          idempotencyKey: "k-12345678",
          expectedVersion: 0,
        }),
      }),
      { params: Promise.resolve({ id: "101" }) },
    );
    expect(okRes.status).toBe(201);
  });
});
