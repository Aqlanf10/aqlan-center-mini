import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), summary: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/hr", () => ({ canManageStaff: (role: string) => role === "admin" }));
vi.mock("@/lib/hr-payroll", () => ({ getHrReportSummary: mocks.summary }));
import { GET } from "@/app/api/hr/reports/route";
afterEach(() => vi.resetAllMocks());
describe("Mini HR reports admission", () => {
  it.each([[null, 401], [{ role: "reception" }, 403], [{ role: "doctor" }, 403]])(
    "does not load or cache private report data for session %j", async (session, status) => {
      mocks.session.mockResolvedValue(session);
      const response = await GET();
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(mocks.summary).not.toHaveBeenCalled();
    },
  );
  it("returns but never caches the authorized report", async () => {
    mocks.session.mockResolvedValue({role:"admin"});
    const report = { payrollSummaryByCurrency: [] };
    mocks.summary.mockResolvedValue(report);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual(report);
  });
});
