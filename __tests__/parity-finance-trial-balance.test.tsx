import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntry } from "../lib/accounting";
import { verifyLedgerEquilibrium } from "../lib/trial-balance-monitor";
import { TrialBalanceMonitorCard } from "../components/finance/TrialBalanceMonitorCard";

const mockRequireSession = vi.fn();
const mockHasLiveStaffRolePermission = vi.fn();
const mockReadStatus = vi.fn();
const mockRunVerification = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: (...args: unknown[]) => mockHasLiveStaffRolePermission(...args),
  staffRolePermissionDenied: (role: string, key: string) =>
    Response.json({ message: `denied:${role}:${key}` }, { status: 403 }),
}));

vi.mock("@/lib/trial-balance-monitor", async () => {
  const actual = await vi.importActual<typeof import("../lib/trial-balance-monitor")>(
    "../lib/trial-balance-monitor",
  );
  return {
    ...actual,
    readTrialBalanceMonitorStatus: (...args: unknown[]) => mockReadStatus(...args),
    runTrialBalanceVerification: (...args: unknown[]) => mockRunVerification(...args),
  };
});

import { GET, POST } from "../app/api/accounting/trial-balance-check/route";
import { POST as INTERNAL_POST } from "../app/api/internal/trial-balance/run/route";

describe("F1 Trial Balance Monitor — equilibrium verification", () => {
  it("passes balanced multi-currency synthetic ledger without mixing currencies", () => {
    const entries: JournalEntry[] = [
      {
        date: "2026-12-19",
        source: "manual",
        reference: "JM-1",
        description: "Opening balances",
        lines: [
          { accountCode: "1101", currency: "YER", amountMinor: 50_000, side: "debit" },
          { accountCode: "3101", currency: "YER", amountMinor: 50_000, side: "credit" },
          { accountCode: "1102", currency: "SAR", amountMinor: 10_000, side: "debit" },
          { accountCode: "3101", currency: "SAR", amountMinor: 10_000, side: "credit" },
        ],
      },
    ];
    const report = verifyLedgerEquilibrium({
      clinicDay: "2026-12-19",
      checkedAt: "2026-12-19T10:00:00.000Z",
      rawManualRows: [
        { id: 1, entryDate: "2026-12-19", description: "Opening", accountCode: "1101", currency: "YER", amountMinor: 50_000, side: "debit" },
        { id: 1, entryDate: "2026-12-19", description: "Opening", accountCode: "3101", currency: "YER", amountMinor: 50_000, side: "credit" },
      ],
      entries,
    });
    expect(report.balanced).toBe(true);
    expect(report.anomalies).toHaveLength(0);
    expect(report.anomalyFingerprint).toBeNull();
    expect(report.currencies.every((row) => row.balanced)).toBe(true);
  });

  it("detects unbalanced manual journal entry and never cancels opposite cross-currency errors", () => {
    const report = verifyLedgerEquilibrium({
      clinicDay: "2026-12-19",
      checkedAt: "2026-12-19T10:00:00.000Z",
      rawManualRows: [
        { id: 42, entryDate: "2026-12-19", description: "Broken manual", accountCode: "1101", currency: "YER", amountMinor: 1_500, side: "debit" },
        { id: 42, entryDate: "2026-12-19", description: "Broken manual", accountCode: "3101", currency: "YER", amountMinor: 1_000, side: "credit" },
        { id: 42, entryDate: "2026-12-19", description: "Broken manual", accountCode: "1102", currency: "SAR", amountMinor: 1_000, side: "debit" },
        { id: 42, entryDate: "2026-12-19", description: "Broken manual", accountCode: "3101", currency: "SAR", amountMinor: 1_500, side: "credit" },
      ],
      entries: [],
    });
    expect(report.balanced).toBe(false);
    expect(report.anomalyFingerprint).toMatch(/^[a-f0-9]{24}$/);
    expect(report.anomalies.filter((a) => a.kind === "unbalanced_manual_entry")).toHaveLength(2);
    expect(report.anomalies.map((a) => a.currency)).toEqual(["YER", "SAR"]);
    expect(report.anomalies.map((a) => a.differenceMinor)).toEqual([500, -500]);
  });

  it("flags single-sided manual journal entry with fewer than 2 lines", () => {
    const report = verifyLedgerEquilibrium({
      clinicDay: "2026-12-19",
      rawManualRows: [
        { id: 9, entryDate: "2026-12-19", description: "Orphan line", accountCode: "1101", currency: "USD", amountMinor: 250, side: "debit" },
      ],
      entries: [],
    });
    expect(report.balanced).toBe(false);
    expect(report.anomalies[0]).toMatchObject({
      kind: "unbalanced_manual_entry",
      reference: "JM-9",
    });
  });
});

describe("F1 Trial Balance Monitor — employee UI card", () => {
  it("renders unbalanced anomalies table and admin manual check button", () => {
    const report = verifyLedgerEquilibrium({
      clinicDay: "2026-12-19",
      checkedAt: "2026-12-19T12:00:00.000Z",
      rawManualRows: [
        { id: 7, entryDate: "2026-12-19", description: "Unbalanced adjustment", accountCode: "1101", currency: "YER", amountMinor: 500, side: "debit" },
        { id: 7, entryDate: "2026-12-19", description: "Unbalanced adjustment", accountCode: "3101", currency: "YER", amountMinor: 300, side: "credit" },
      ],
      entries: [],
    });
    const html = renderToStaticMarkup(
      <TrialBalanceMonitorCard
        canRunManualCheck
        initialData={{
          ...report,
          trigger: "status",
          dailyCheckRecorded: false,
          lastDailyCheckAt: null,
          adminAlerted: false,
          alertedAdminCount: 0,
        }}
      />,
    );
    expect(html).toContain("trial-balance-monitor-card");
    expect(html).toContain("trial-balance-run-check-btn");
    expect(html).toContain("JM-7");
    expect(html).toContain("trial-balance-anomalies");
    expect(html).toContain("قراءة فقط دون تسجيل");
  });

  it("hides manual check trigger for read-only accountant view", () => {
    const report = verifyLedgerEquilibrium({ clinicDay: "2026-12-19", entries: [] });
    const html = renderToStaticMarkup(
      <TrialBalanceMonitorCard
        canRunManualCheck={false}
        initialData={{
          ...report,
          trigger: "status",
          dailyCheckRecorded: true,
          lastDailyCheckAt: "2026-12-19T08:00:00.000Z",
          adminAlerted: false,
          alertedAdminCount: 0,
        }}
      />,
    );
    expect(html).not.toContain("trial-balance-run-check-btn");
    expect(html).toContain("سُجّل الفحص اليومي");
  });
});

describe("F1 Trial Balance Monitor — HTTP auth & 403 refusals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.INTERNAL_TRIAL_BALANCE_RUN_TOKEN;
  });

  it("returns 401 when unauthenticated on GET and POST", async () => {
    mockRequireSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await POST()).status).toBe(401);
  });

  it("returns 403 for unauthorized roles and revoked live permissions", async () => {
    mockRequireSession.mockResolvedValue({ userId: 2, username: "doc", role: "doctor" });
    expect((await GET()).status).toBe(403);
    expect((await POST()).status).toBe(403);

    mockRequireSession.mockResolvedValue({ userId: 3, username: "acct", role: "accountant" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await GET()).status).toBe(403);

    mockHasLiveStaffRolePermission.mockResolvedValue(true);
    mockReadStatus.mockResolvedValue({ balanced: true, entryCount: 0, anomalies: [], currencies: [] });
    expect((await GET()).status).toBe(200);
    // Accountant cannot run manual write check
    expect((await POST()).status).toBe(403);

    mockRequireSession.mockResolvedValue({ userId: 4, username: "delegated_admin", role: "admin" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await POST()).status).toBe(403);
  });

  it("guards internal cron route fail-closed (503 missing env, 401 wrong token, 200 valid token)", async () => {
    const req = () => new Request("http://localhost/api/internal/trial-balance/run", {
      method: "POST",
      headers: { authorization: "Bearer test-secret" },
    });
    expect((await INTERNAL_POST(req())).status).toBe(503);

    process.env.INTERNAL_TRIAL_BALANCE_RUN_TOKEN = "real-secret";
    expect((await INTERNAL_POST(req())).status).toBe(401);

    mockRunVerification.mockResolvedValue({
      busy: false,
      result: {
        clinicDay: "2026-12-19",
        checkedAt: "2026-12-19T06:00:00.000Z",
        balanced: true,
        entryCount: 4,
        anomalies: [],
        adminAlerted: false,
        alertedAdminCount: 0,
      },
    });
    const okReq = new Request("http://localhost/api/internal/trial-balance/run", {
      method: "POST",
      headers: { authorization: "Bearer real-secret" },
    });
    const res = await INTERNAL_POST(okReq);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, balanced: true, entryCount: 4 });
  });
});
