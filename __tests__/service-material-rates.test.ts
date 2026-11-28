import { describe, expect, it } from "vitest";
import { commissionForPatientAtEventTime, type MaterialPolicyAtCollection } from "../lib/commission";
import { commissionTimeKey } from "../lib/commission-time";
import { parseServiceMaterialRateChange, serviceMaterialRateAsOf } from "../lib/service-material-rates";

describe("service material rate policy history", () => {
  it("uses the exact event time, distinguishes explicit exemption and inheritance", () => {
    const t = (fraction: string) => `2026-09-15T11:00:00.${fraction}Z`;
    const timeline = new Map([[55, [
      { effectiveFrom: commissionTimeKey(t("000101")), rateBp: 2000 },
      { effectiveFrom: commissionTimeKey(t("000103")), rateBp: 0 },
      { effectiveFrom: commissionTimeKey(t("000105")), rateBp: null },
    ]]]);
    expect(["000100","000101","000102","000103","000104","000105"].map(f => serviceMaterialRateAsOf(timeline, 55, t(f))))
      .toEqual([null, 2000, 2000, 0, 0, null]);
    expect(serviceMaterialRateAsOf(timeline, 56, t("000102"))).toBeNull();
  });

  it("parses integer basis points and an explicit expected revision with a reason", () => {
    const input = { serviceId: 55, rateBp: 0, revision: "42", reason: "  synthetic change " };
    expect(parseServiceMaterialRateChange(input)).toEqual({ ...input, reason: "synthetic change" });
    expect(parseServiceMaterialRateChange({ ...input, rateBp: null, revision: null })).not.toBeNull();
    for (const bad of [
      { rateBp: -1 }, { rateBp: 10001 }, { rateBp: 0.02 }, { rateBp: "10" }, { rateBp: undefined },
      { serviceId: -1 }, { serviceId: 1.01 }, { serviceId: "55" }, { revision: "" },
      { revision: undefined }, { reason: "  " }, { reason: "x".repeat(301) },
    ]) expect(parseServiceMaterialRateChange({ ...input, ...bad })).toBeNull();
  });
});


describe("rounding across material policy revisions", () => {
  const early = "2026-01-01T10:00:00Z", late = "2026-01-02T10:00:00Z";
  function accrued(first: number, second: number, firstRule: MaterialPolicyAtCollection | undefined, secondRule: MaterialPolicyAtCollection) {
    const share = { doctorId: 1, amountMinor: 100, currency: "YER" as const };
    const chunks = [{ invoiceId: 7, amount: first, sourceTime: early }, { invoiceId: 7, amount: second, sourceTime: late }];
    const totals = { gross: 0, net: 0 };
    const row = commissionForPatientAtEventTime(
      [{ id: 7, createdAt: early, netMinor: 100, currency: "YER", doctorShares: [share] }],
      chunks, () => ({ percent: 1, config: null }), undefined, {
        materialAt: (_share, _policy, at) => at === early ? firstRule : secondRule,
        materialPart: (_share, part) => { totals.gross += part.grossMinor; totals.net += part.netMinor; },
      },
    ).get(1)!.YER;
    return { gross: row.earnedMinor, net: row.earnedMinor - totals.gross + totals.net };
  }
  it.each([
    [{ applied: false, rateBp: 1000 }, { applied: false, rateBp: 2000 }],
    [{ applied: false, rateBp: 0 }, { applied: true, rateBp: 0 }],
    [{ applied: true, rateBp: 1000 }, { applied: true, rateBp: 2000 }],
    [undefined, { applied: true, rateBp: 0 }],
  ] as const)("rounds two half receipts once, including after a refund or cutover", (before, after) => {
    expect(accrued(50, 50, before, after)).toEqual({ gross: 1, net: 1 });
    expect(accrued(0, 100, before, after)).toEqual({ gross: 1, net: 1 });
    expect(accrued(50, 0, before, after)).toEqual({ gross: 1, net: 1 });
    expect(accrued(0, 50, before, after)).toEqual({ gross: 1, net: 1 });
    expect(accrued(25, 24, before, after)).toEqual({ gross: 0, net: 0 });
  });
});
