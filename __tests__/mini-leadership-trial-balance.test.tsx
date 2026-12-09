import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  decodeLeadershipTrialBalance, LeadershipTrialBalanceReadout,
} from "../components/leadership/LeadershipTrialBalanceCard";
import { accountingPeriod } from "../lib/accounting-reports";
import type { JournalEntry } from "../lib/accounting";

const day = "2026-12-09";
function feed(balanced = true) {
  const entry: JournalEntry = {
    date: "2026-12-08", source: "manual", reference: "QA-OPEN", description: "Synthetic opening only",
    lines: [
      { accountCode: "1101", currency: "YER", amountMinor: 1_000, side: "debit" },
      { accountCode: "3101", currency: "YER", amountMinor: balanced ? 1_000 : 800, side: "credit" },
      { accountCode: "1102", currency: "SAR", amountMinor: 2_000, side: "debit" },
      { accountCode: "2101", currency: "SAR", amountMinor: balanced ? 2_000 : 2_200, side: "credit" },
    ],
  };
  return { from: day, to: day, ...accountingPeriod([entry], day, day) };
}

it("reads cumulative opening-only balances from Mini's real accounting projection", () => {
  const report = feed();
  expect(report.entryCount).toBe(0);
  const snapshot = decodeLeadershipTrialBalance(report)!;
  expect(snapshot).toEqual({
    fromDay: day,
    throughDay: day,
    periodEntries: 0,
    currencies: [
      { currency: "YER", debitMinor: 1000, creditMinor: 1000, sheetDifferenceMinor: 0 },
      { currency: "SAR", debitMinor: 2000, creditMinor: 2000, sheetDifferenceMinor: 0 },
    ],
  });
  const html = renderToStaticMarkup(<LeadershipTrialBalanceReadout snapshot={snapshot} />);
  expect(html).toContain(day);
  expect(html).toContain("الأرصدة أعلاه تشمل الرصيد السابق للفترة.");
  expect(html).toContain("<bdi>0</bdi>");
  expect(html).not.toContain("USD");
  expect(html).not.toContain("غير متوازن");
  expect(html.match(/>متوازن</g)).toHaveLength(2);
});

it("never cancels opposite discrepancies across currencies", () => {
  const snapshot = decodeLeadershipTrialBalance(feed(false))!;
  expect(snapshot.currencies.map(row => row.debitMinor - row.creditMinor)).toEqual([200, -200]);
  const html = renderToStaticMarkup(<LeadershipTrialBalanceReadout snapshot={snapshot} />);
  expect(html.match(/غير متوازن/g)).toHaveLength(2);
  expect(html).toContain("تحتاج المراجعة");
  expect(html).not.toContain("متوازن حسابيًا");
});

it("rejects partial or duplicate evidence, unsafe amounts and conflicting statement currency", () => {
  const original = feed();
  expect(decodeLeadershipTrialBalance({ ...original, statements: original.statements.slice(1) })).toBeNull();
  expect(decodeLeadershipTrialBalance({ ...original, cumulativeBalances: [...original.cumulativeBalances, original.cumulativeBalances[0]] })).toBeNull();
  expect(decodeLeadershipTrialBalance({ ...original, cumulativeBalances: [{ ...original.cumulativeBalances[0], debitMinor: Number.MAX_SAFE_INTEGER + 1 }] })).toBeNull();
  expect(decodeLeadershipTrialBalance({ ...original, statements: original.statements.map(row => ({ ...row, sheet: { ...row.sheet, currency: "USD" } })) })).toBeNull();
});

it("renders genuinely empty evidence without claiming the ledger is balanced", () => {
  const snapshot = decodeLeadershipTrialBalance({ from: day, to: day, entryCount: 0, cumulativeBalances: [], statements: [] })!;
  const html = renderToStaticMarkup(<LeadershipTrialBalanceReadout snapshot={snapshot} />);
  expect(html).toContain("لم يعرض الدفتر قيودًا");
  expect(html).not.toContain("متوازن");
});

it("does not display a purported entry count on missing, inconsistent or invalid evidence", () => {
  expect(decodeLeadershipTrialBalance({ ...feed(), entryCount: undefined })).toBeNull();
  expect(decodeLeadershipTrialBalance({ ...feed(), entryCount: -1 })).toBeNull();
  expect(decodeLeadershipTrialBalance({ ...feed(), from: "2026-12-10" })).toBeNull();
  expect(decodeLeadershipTrialBalance({ from: day, to: day, entryCount: 1, cumulativeBalances: [], statements: [] })).toBeNull();
});
