import { CURRENCIES, requireCurrency, type Currency } from "./money";

type Amount = string | number;
export const SHIFT_DAILY_MAX_DAYS = 366;
const DEFAULT_DAYS = 120;
const DAY_MS = 86_400_000;

export class ShiftDailyRangeError extends Error {}

export interface ShiftDailyAggregateRow {
  day: string;
  currency: string;
  cash_in: Amount;
  cash_refunds: Amount;
  non_cash_in: Amount;
  non_cash_refunds: Amount;
  spent: Amount;
}

export interface ShiftDailySnapshot {
  shiftId: number;
  openedDay: string;
  today: string;
  observedAt: string;
  clinicTimeZone: string;
  opening: Record<Currency, Amount>;
  aggregates: ShiftDailyAggregateRow[];
}

export interface ShiftDailyRow {
  date: string;
  currency: Currency;
  expectedStart: number;
  cashIn: number;
  cashRefunds: number;
  nonCashIn: number;
  nonCashRefunds: number;
  spent: number;
  expectedEnd: number;
}

export interface ShiftDailyRollforward {
  shiftId: number;
  openedDay: string;
  today: string;
  observedAt: string;
  clinicTimeZone: string;
  from: string;
  to: string;
  rows: ShiftDailyRow[];
}

function dateIndex(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ShiftDailyRangeError("تاريخ غير صالح.");
  const instant = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== date) {
    throw new ShiftDailyRangeError("تاريخ غير صالح.");
  }
  return instant / DAY_MS;
}
const dateAt = (index: number) => new Date(index * DAY_MS).toISOString().slice(0, 10);

// Keep exact native minor units throughout; a corrupt/out-of-range ledger
// fails closed instead of truncating or silently rounding a financial report.
function integer(value: Amount): bigint {
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Unsafe minor units");
  if (!/^-?\d+$/.test(String(value))) throw new Error("Invalid minor units");
  return BigInt(value);
}
function safeNumber(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error("Unsafe rollforward total");
  return result;
}

type Movement = {
  cashIn: bigint;
  cashRefunds: bigint;
  nonCashIn: bigint;
  nonCashRefunds: bigint;
  spent: bigint;
};
const empty = (): Movement => ({
  cashIn: 0n, cashRefunds: 0n, nonCashIn: 0n, nonCashRefunds: 0n, spent: 0n,
});
// Identical drawer rule to shift-close.ts: no currency conversions and no
// transfers in the drawer. Signed expenses include linked reversals.
const delta = (value: Movement) => value.cashIn - value.cashRefunds - value.spent;

/**
 * Read-only rollforward by clinic-local ledger date. The first day's starting
 * amount is the theoretical balance from the shift opening and prior movements,
 * never an actual count. Dates with no movements are included.
 */
export function buildShiftDailyRollforward(
  snapshot: ShiftDailySnapshot,
  range: { from?: string; to?: string } = {},
): ShiftDailyRollforward {
  const opened = dateIndex(snapshot.openedDay);
  const today = dateIndex(snapshot.today);
  if (opened > today) throw new Error("Shift opening date is after snapshot");
  const end = range.to === undefined ? today : dateIndex(range.to);
  const start = range.from === undefined ? Math.max(opened, end - DEFAULT_DAYS + 1) : dateIndex(range.from);
  if (start < opened || end > today || end < start || end - start + 1 > SHIFT_DAILY_MAX_DAYS) {
    throw new ShiftDailyRangeError(`اختر فترة داخل الوردية لا تتجاوز ${SHIFT_DAILY_MAX_DAYS} يومًا.`);
  }
  const movements = new Map<string, Movement>();
  const carry = Object.fromEntries(CURRENCIES.map((currency) => [currency, integer(snapshot.opening[currency])])) as Record<Currency, bigint>;
  for (const row of snapshot.aggregates) {
    const currency = requireCurrency(row.currency, "مطابقة الوردية اليومية", snapshot.shiftId);
    const day = dateIndex(row.day);
    if (day < opened || day > today) throw new Error("Movement date outside open shift");
    const key = `${row.day}:${currency}`;
    if (movements.has(key)) throw new Error("Duplicate daily aggregate");
    const value: Movement = {
      cashIn: integer(row.cash_in),
      cashRefunds: integer(row.cash_refunds),
      nonCashIn: integer(row.non_cash_in),
      nonCashRefunds: integer(row.non_cash_refunds),
      spent: integer(row.spent),
    };
    movements.set(key, value);
    if (day < start) carry[currency] += delta(value);
  }

  const rows: ShiftDailyRow[] = [];
  for (let day = start; day <= end; day++) {
    const date = dateAt(day);
    for (const currency of CURRENCIES) {
      const value = movements.get(`${date}:${currency}`) ?? empty();
      const before = carry[currency];
      const after = before + delta(value);
      rows.push({
        date, currency,
        expectedStart: safeNumber(before),
        cashIn: safeNumber(value.cashIn),
        cashRefunds: safeNumber(value.cashRefunds),
        nonCashIn: safeNumber(value.nonCashIn),
        nonCashRefunds: safeNumber(value.nonCashRefunds),
        spent: safeNumber(value.spent),
        expectedEnd: safeNumber(after),
      });
      carry[currency] = after;
    }
  }
  return {
    shiftId: snapshot.shiftId,
    openedDay: snapshot.openedDay,
    today: snapshot.today,
    observedAt: snapshot.observedAt,
    clinicTimeZone: snapshot.clinicTimeZone,
    from: dateAt(start),
    to: dateAt(end),
    rows,
  };
}
