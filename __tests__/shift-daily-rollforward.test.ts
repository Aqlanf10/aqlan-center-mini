import { describe, expect, it } from "vitest";
import { buildShiftDailyRollforward, ShiftDailyRangeError, type ShiftDailySnapshot } from "../lib/shift-daily-rollforward";
import { drawerBreakdown } from "../lib/shift-close";

const snapshot: ShiftDailySnapshot = {
  shiftId: 809,
  openedDay: "2026-12-29", today: "2027-01-01", observedAt: "2027-01-01T18:00:00Z",
  clinicTimeZone: "Asia/Aden",
  opening: { YER: 1000, SAR: 100, USD: 500 },
  aggregates: [
    { day: "2026-12-29", currency: "YER", cash_in: "1000", cash_refunds: "100", non_cash_in: "9000", non_cash_refunds: "300", spent: "200" },
    { day: "2026-12-30", currency: "SAR", cash_in: 350, cash_refunds: 50, non_cash_in: 500, non_cash_refunds: 125, spent: 100 },
    { day: "2026-12-30", currency: "USD", cash_in: 100, cash_refunds: 0, non_cash_in: 250, non_cash_refunds: 0, spent: 10 },
    { day: "2027-01-01", currency: "YER", cash_in: 250, cash_refunds: 50, non_cash_in: 0, non_cash_refunds: 0, spent: -100 },
  ],
};

describe("daily open-shift native-currency theoretical rollforward", () => {
  it("carries each currency independently, preserves reversals/noncash, includes days without activity", () => {
    const report = buildShiftDailyRollforward(snapshot);
    const row = (date: string, currency: string) => report.rows.find((r) => r.date === date && r.currency === currency);
    expect(report.rows).toHaveLength(12);
    expect(row("2026-12-29", "YER")).toMatchObject({ expectedStart: 1000, cashIn: 1000, cashRefunds: 100, nonCashIn: 9000, nonCashRefunds: 300, spent: 200, expectedEnd: 1700 });
    expect(row("2026-12-30", "SAR")).toMatchObject({ expectedStart: 100, cashIn: 350, cashRefunds: 50, nonCashIn: 500, nonCashRefunds: 125, spent: 100, expectedEnd: 300 });
    expect(row("2026-12-31", "USD")).toMatchObject({ expectedStart: 590, expectedEnd: 590, cashIn: 0, spent: 0 });
    expect(row("2027-01-01", "YER")).toMatchObject({ expectedStart: 1700, spent: -100, expectedEnd: 2000 });
    const drawer = drawerBreakdown({ YER: 1000, SAR: 100, USD: 500 },
      [
        { currency: "YER", kind: "payment", amountMinor: 1250, method: "cash" },
        { currency: "YER", kind: "refund", amountMinor: 150, method: "cash" },
        { currency: "YER", kind: "payment", amountMinor: 9000, method: "transfer" },
        { currency: "YER", kind: "refund", amountMinor: 300, method: "transfer" },
        { currency: "SAR", kind: "payment", amountMinor: 350, method: null },
        { currency: "SAR", kind: "refund", amountMinor: 50, method: "cash" },
        { currency: "SAR", kind: "payment", amountMinor: 500, method: "transfer" },
        { currency: "SAR", kind: "refund", amountMinor: 125, method: "transfer" },
        { currency: "USD", kind: "payment", amountMinor: 100, method: "cash" },
      ], [{ currency: "YER", amountMinor: 100 }, { currency: "SAR", amountMinor: 100 }, { currency: "USD", amountMinor: 10 }]);
    expect(report.rows.filter((r) => r.date === "2027-01-01").map((r) => r.expectedEnd)).toEqual([drawer.expected.YER, drawer.expected.SAR, drawer.expected.USD]);
    expect(buildShiftDailyRollforward(snapshot, { from: "2027-01-01" }).rows).toEqual(report.rows.slice(-3));
  });

  it("bounds dates and defaults to the latest 120 days while including earlier movements in carry", () => {
    const older = { ...snapshot, openedDay: "2025-01-01", aggregates: [...snapshot.aggregates,
      { day: "2025-01-01", currency: "YER", cash_in: 400, cash_refunds: 0, non_cash_in: 0, non_cash_refunds: 0, spent: 0 }] };
    const report = buildShiftDailyRollforward(older);
    expect(report.rows).toHaveLength(120 * 3);
    expect(report.rows[0].expectedStart).toBe(1400);
    expect(() => buildShiftDailyRollforward(older, { from: "2025-01-01" })).toThrow(ShiftDailyRangeError);
    for (const from of ["2026-02-30", "2026-12-28", "2027-01-02"]) {
      expect(() => buildShiftDailyRollforward(snapshot, { from })).toThrow(ShiftDailyRangeError);
    }
  });

  it("fails closed on duplicate/corrupt or out-of-range ledger aggregates", () => {
    const aggregate = snapshot.aggregates[0];
    for (const invalid of [
      { ...aggregate, currency: "EUR" },
      { ...aggregate, day: "2026-12-28" },
      { ...aggregate, cash_in: "9007199254740992" },
      { ...aggregate, cash_in: "1.5" },
    ]) {
      expect(() => buildShiftDailyRollforward({ ...snapshot, aggregates: [invalid] })).toThrow();
    }
    expect(() => buildShiftDailyRollforward({ ...snapshot, aggregates: [aggregate, aggregate] })).toThrow();
  });
});
