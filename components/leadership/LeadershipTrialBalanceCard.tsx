"use client";

import { Icon } from "@/components/Icon";
import { CURRENCIES, CURRENCY_LABEL, formatMoney, isCurrency, type Currency } from "@/lib/money";
import { SourceState } from "./LeadershipOverview";
import { useLeadershipRead } from "./useLeadershipRead";
import styles from "./leadership.module.css";

type Totals = { debitMinor: number; creditMinor: number };
type CurrencyProof = Totals & { currency: Currency; sheetDifferenceMinor: number };
type BalanceSnapshot = { fromDay: string; throughDay: string; periodEntries: number; currencies: CurrencyProof[] };

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const minor = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const day = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isBalanced = ({ debitMinor, creditMinor, sheetDifferenceMinor }: CurrencyProof) =>
  debitMinor === creditMinor && sheetDifferenceMinor === 0;

/** Mini adapter: use the real cumulative account report, not a new writer or a duplicate ledger.
 * Reject partial currency coverage or unsafe money rather than showing a reassuring zero. */
export function decodeLeadershipTrialBalance(raw: unknown): BalanceSnapshot | null {
  const source = object(raw);
  if (!source || !day(source.from) || !day(source.to) || source.from > source.to
    || !minor(source.entryCount) || source.entryCount < 0
    || !Array.isArray(source.cumulativeBalances) || !Array.isArray(source.statements)) return null;

  const totals = new Map<Currency, Totals>();
  const accounts = new Set<string>();
  for (const item of source.cumulativeBalances) {
    const row = object(item);
    if (!row || !isCurrency(row.currency) || typeof row.code !== "string" || !row.code.trim()
      || !minor(row.debitMinor) || row.debitMinor < 0 || !minor(row.creditMinor) || row.creditMinor < 0) return null;
    const account = JSON.stringify([row.currency, row.code]);
    if (accounts.has(account)) return null;
    accounts.add(account);
    const prev = totals.get(row.currency) ?? { debitMinor: 0, creditMinor: 0 };
    const debitMinor = prev.debitMinor + row.debitMinor;
    const creditMinor = prev.creditMinor + row.creditMinor;
    if (!minor(debitMinor) || !minor(creditMinor)) return null;
    totals.set(row.currency, { debitMinor, creditMinor });
  }

  const sheets = new Map<Currency, number>();
  for (const item of source.statements) {
    const statement = object(item), sheet = object(statement?.sheet);
    if (!statement || !isCurrency(statement.currency) || sheets.has(statement.currency)
      || !totals.has(statement.currency) || !sheet || sheet.currency !== statement.currency
      || !minor(sheet.differenceMinor)) return null;
    sheets.set(statement.currency, sheet.differenceMinor);
  }

  const currencies: CurrencyProof[] = [];
  for (const currency of CURRENCIES) {
    const total = totals.get(currency);
    if (!total) continue;
    const sheetDifferenceMinor = sheets.get(currency);
    if (sheetDifferenceMinor === undefined) return null;
    currencies.push({ currency, ...total, sheetDifferenceMinor });
  }
  if (source.entryCount > 0 && currencies.length === 0) return null;
  return { fromDay: source.from, throughDay: source.to, periodEntries: source.entryCount, currencies };
}

export function LeadershipTrialBalanceReadout({ snapshot }: { snapshot: BalanceSnapshot }) {
  if (!snapshot.currencies.length) {
    return <p className={styles.sourceState}>لم يعرض الدفتر قيودًا حتى <bdi>{snapshot.throughDay}</bdi>.</p>;
  }

  const needsReview = snapshot.currencies.filter(row => !isBalanced(row));
  return <>
    <p className={needsReview.length ? styles.attention : styles.sourceLine}>
      {needsReview.length
        ? <>تحتاج المراجعة: {needsReview.map(row => CURRENCY_LABEL[row.currency]).join("، ")}.</>
        : "متوازن حسابيًا ضمن الأرصدة المتاحة لكل عملة."}
    </p>
    <p className={styles.sourceLine}>أرصدة تراكمية حتى <bdi>{snapshot.throughDay}</bdi> · كل عملة مستقلة.</p>
    <div className={styles.breakdownStrip}>
      {snapshot.currencies.map(({ currency, debitMinor, creditMinor, sheetDifferenceMinor }) => {
        const balanced = isBalanced({ currency, debitMinor, creditMinor, sheetDifferenceMinor });
        return <div key={currency} className={`${styles.breakdownCell} ${balanced ? "" : styles.breakdownCellAccent}`}>
          <span>{CURRENCY_LABEL[currency]} (<bdi>{currency}</bdi>)</span>
          <strong>{balanced ? "متوازن" : "غير متوازن"}</strong>
          <p className={styles.sourceLine}>
            مدين: <bdi>{formatMoney(debitMinor, currency)}</bdi> · دائن: <bdi>{formatMoney(creditMinor, currency)}</bdi>
          </p>
          {!balanced && <p className={styles.sourceLine}>
            فرق القيود: <bdi>{formatMoney(debitMinor - creditMinor, currency)}</bdi> ·
            فرق الميزانية: <bdi>{formatMoney(sheetDifferenceMinor, currency)}</bdi>
          </p>}
        </div>;
      })}
    </div>
    <p className={styles.footnote}>
      عدد القيود خلال الفترة <bdi>{snapshot.fromDay}</bdi> إلى <bdi>{snapshot.throughDay}</bdi>:{" "}
      <bdi>{snapshot.periodEntries.toLocaleString("en")}</bdi>. الأرصدة أعلاه تشمل الرصيد السابق للفترة.
    </p>
  </>;
}

export default function LeadershipTrialBalanceCard() {
  const read = useLeadershipRead("/api/accounting", decodeLeadershipTrialBalance);
  return <section className={styles.panel} data-testid="leadership-trial-balance">
    <div className={styles.sectionHeading}>
      <div>
        <p className={styles.eyebrow}>رقابة محاسبية · قراءة فقط</p>
        <h2>ميزان المراجعة حسب العملة</h2>
      </div>
      <div className={styles.inlineLinks}>
        <button type="button" className={styles.smallButton} disabled={read.loading} onClick={read.refresh}>
          <Icon name="check" className="h-4 w-4" /> تحديث القراءة
        </button>
        <a className={styles.textLink} href="/finance/accounting">فتح الدفاتر المحاسبية</a>
      </div>
    </div>
    <SourceState {...read} onRetry={read.refresh} />
    {read.data && <LeadershipTrialBalanceReadout snapshot={read.data} />}
    <p className={styles.footnote}>لا تُجمع عملتان. توازن المجاميع لا يعني فحص كل قيد منفردًا، وهذه القراءة لا تُسجّل فحصًا يوميًا في سجل التدقيق.</p>
  </section>;
}
