import { describe, expect, it } from "vitest";
import { classifyContractOperationalState, filterOfficialContractAddenda, HR_CONTRACT_ROLE_TEMPLATES } from "@/lib/hr-contracts-attendance-shared";

const day = "2027-01-01";
const contract = { status: "approved", startDate: day, endDate: day } as const;
describe("Mini HR contracts", () => {
  it("counts an approved contract only while effective, including its last day", () => {
    expect(classifyContractOperationalState(contract, "2026-12-31")).toBe("approved_future");
    expect(classifyContractOperationalState(contract, day)).toBe("active_now");
    expect(classifyContractOperationalState(contract, "2027-01-02")).toBe("ended");
  });
  it("never treats draft, review, and terminated contracts as effective", () => {
    for(const status of ["draft","under_review","terminated"] as const) {
      expect(classifyContractOperationalState({...contract,status},day)).toBe(status);
    }
  });
  it("separates effective and future addenda and omits unapproved addenda", () => {
    const current = { ...contract, id: 1 };
    const draft = { ...contract, id: 2, status: "draft" as const };
    const future = { ...contract, id: 3, startDate: "2027-01-02", endDate: null };
    expect(filterOfficialContractAddenda([current, draft, future], day)).toEqual([
      {addendum: current, phase: "effective_now"},
      {addendum: future, phase: "future_approved"},
    ]);
  });
  it("provides opt-in Arabic clause drafts without concrete pay or schedule values", () => {
    expect(HR_CONTRACT_ROLE_TEMPLATES.doctor_pct.kind).toBe("doctor_percentage");
    expect(HR_CONTRACT_ROLE_TEMPLATES.hybrid.kind).toBe("doctor_hybrid");
    expect(HR_CONTRACT_ROLE_TEMPLATES.probation.clauses.join(" ")).toContain("الموضح في هذا العقد");
  });
});
