import { describe, expect, it } from "vitest";
import {
  compareSyntheticRestoreWitness, type SyntheticRestoreWitness,
} from "../scripts/synthetic-restore-witness";

function witness(): SyntheticRestoreWitness {
  return {
    counts: { patients: "2", payments: "2", expenses: "2" },
    finance: {
      payments: [
        { currency: "SAR", base_currency: "YER", kind: "payment", count: "1",
          native_minor: "20000", base_minor: "132000" },
        { currency: "SAR", base_currency: "YER", kind: "refund", count: "1",
          native_minor: "-5000", base_minor: "-33000" },
      ],
      expenses: [
        { currency: "YER", base_currency: "YER", is_reversal: false, count: "1",
          native_minor: "9007199254740993", base_minor: "9007199254740993" },
        { currency: "YER", base_currency: "YER", is_reversal: true, count: "1",
          native_minor: "-9007199254740993", base_minor: "-9007199254740993" },
      ],
      invoices: [{ base_currency: "YER", count: "1", total_minor: "132000", discount_minor: "0" }],
      payables: [],
    },
    media: {
      patientDocuments: [{ id: "1", patient_id: "2", sha256: "synthetic-document-sha", size_bytes: "12" }],
      expenseAttachments: [{ id: "1", expense_id: "2", sha256: "synthetic-expense-sha", size_bytes: "5" }],
      loginPhoto: null,
    },
    numbering: {
      patientNumbers: [{ id: "1", patient_number: "P-07000" }, { id: "2", patient_number: "P-07001" }],
      lastValue: "7002", isCalled: true,
    },
  };
}

describe("synthetic archive restore witness", () => {
  it("accepts only matching independent source and restored projections", () => {
    expect(compareSyntheticRestoreWitness(witness(), witness())).toEqual({
      exactRowCountsMatched: true,
      financialTotalsMatched: true,
      mediaMapMatched: true,
      fileNumberStateMatched: true,
    });
  });

  it("detects one minor unit above the JavaScript safe integer limit", () => {
    const target = witness();
    target.finance.expenses[0].native_minor = "9007199254740992";
    expect(compareSyntheticRestoreWitness(witness(), target).financialTotalsMatched).toBe(false);
  });

  it("does not let unchanged native currency totals conceal changed base settlement", () => {
    const target = witness();
    target.finance.payments[1].base_minor = "-32999";
    expect(compareSyntheticRestoreWitness(witness(), target).financialTotalsMatched).toBe(false);
  });

  it("detects a wrongly unsigned refund even with identical row counts", () => {
    const target = witness();
    target.finance.payments[1].native_minor = "5000";
    const checks = compareSyntheticRestoreWitness(witness(), target);
    expect(checks.exactRowCountsMatched).toBe(true);
    expect(checks.financialTotalsMatched).toBe(false);
  });

  it("detects changed attachment linkage with the same file count and hash", () => {
    const target = witness();
    target.media.expenseAttachments[0].expense_id = "999";
    expect(compareSyntheticRestoreWitness(witness(), target).mediaMapMatched).toBe(false);
  });

  it("rejects reissued or uncalled retired patient number with identical existing rows", () => {
    const lower = witness();
    lower.numbering.lastValue = "7001";
    expect(compareSyntheticRestoreWitness(witness(), lower).fileNumberStateMatched).toBe(false);
    const uncalled = witness();
    uncalled.numbering.isCalled = false;
    expect(compareSyntheticRestoreWitness(witness(), uncalled).fileNumberStateMatched).toBe(false);
  });

  it("reports a missing restored row even if aggregate financial values happen to match", () => {
    const target = witness();
    target.counts.patients = "1";
    const checks = compareSyntheticRestoreWitness(witness(), target);
    expect(checks.exactRowCountsMatched).toBe(false);
    expect(checks.financialTotalsMatched).toBe(true);
  });
});
