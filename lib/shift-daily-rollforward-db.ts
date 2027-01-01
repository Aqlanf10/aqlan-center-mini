import { getPool } from "./db";
import { buildShiftDailyRollforward, type ShiftDailyAggregateRow } from "./shift-daily-rollforward";

interface SnapshotRow {
  id: number;
  opened_day: string;
  today: string;
  observed_at: string | Date;
  opening_yer: string;
  opening_sar: string;
  opening_usd: string;
  day: string | null;
  currency: string | null;
  cash_in: string | null;
  cash_refunds: string | null;
  non_cash_in: string | null;
  non_cash_refunds: string | null;
  spent: string | null;
}

/**
 * One PostgreSQL statement = one MVCC snapshot: opening, movements, and
 * current shift status cannot come from different commits. No row locks,
 * schema writes, patient identities, or cash mutations. Restrict to the exact
 * still-open shift; a stale/closed or unknown shift returns no report.
 */
export async function readOpenShiftDailyRollforward(
  shiftId: number,
  clinicTimeZone: string,
  range: { from?: string; to?: string } = {},
) {
  const { rows } = await getPool().query<SnapshotRow>(
    `WITH target AS (
         SELECT id, opening_yer::text, opening_sar::text, opening_usd::text,
                to_char(opened_at AT TIME ZONE $2, 'YYYY-MM-DD') AS opened_day,
                to_char(statement_timestamp() AT TIME ZONE $2, 'YYYY-MM-DD') AS today,
                statement_timestamp() AS observed_at
           FROM cashier_shifts
          WHERE id = $1 AND status = 'open'
       ), movements AS (
         SELECT to_char(p.created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, p.currency,
                CASE WHEN COALESCE(NULLIF(p.method, ''), 'cash') = 'cash' AND p.kind <> 'refund'
                     THEN p.amount_minor ELSE 0 END AS cash_in,
                CASE WHEN COALESCE(NULLIF(p.method, ''), 'cash') = 'cash' AND p.kind = 'refund'
                     THEN p.amount_minor ELSE 0 END AS cash_refunds,
                CASE WHEN COALESCE(NULLIF(p.method, ''), 'cash') <> 'cash' AND p.kind <> 'refund'
                     THEN p.amount_minor ELSE 0 END AS non_cash_in,
                CASE WHEN COALESCE(NULLIF(p.method, ''), 'cash') <> 'cash' AND p.kind = 'refund'
                     THEN p.amount_minor ELSE 0 END AS non_cash_refunds,
                0::bigint AS spent
           FROM payments p JOIN target t ON p.shift_id = t.id
         UNION ALL
         SELECT to_char(e.created_at AT TIME ZONE $2, 'YYYY-MM-DD'), e.currency,
                0::bigint, 0::bigint, 0::bigint, 0::bigint, e.amount_minor
           FROM expenses e JOIN target t ON e.shift_id = t.id
       ), daily AS (
         SELECT day, currency, SUM(cash_in)::text AS cash_in, SUM(cash_refunds)::text AS cash_refunds,
                SUM(non_cash_in)::text AS non_cash_in, SUM(non_cash_refunds)::text AS non_cash_refunds,
                SUM(spent)::text AS spent
           FROM movements
          GROUP BY day, currency
       )
       SELECT t.*, d.* FROM target t LEFT JOIN daily d ON TRUE ORDER BY d.day, d.currency`,
    [shiftId, clinicTimeZone],
  );
  const first = rows[0];
  if (!first) return null;
  const aggregates: ShiftDailyAggregateRow[] = rows.flatMap((row) => {
    if (row.day === null && row.currency === null) return [];
    if (row.day === null || row.currency === null || row.cash_in === null || row.cash_refunds === null ||
        row.non_cash_in === null || row.non_cash_refunds === null || row.spent === null) {
      throw new Error("Incomplete shift aggregate");
    }
    return [{
      day: row.day, currency: row.currency, cash_in: row.cash_in, cash_refunds: row.cash_refunds,
      non_cash_in: row.non_cash_in, non_cash_refunds: row.non_cash_refunds, spent: row.spent,
    }];
  });
  return buildShiftDailyRollforward({
    shiftId: first.id,
    openedDay: first.opened_day,
    today: first.today,
    observedAt: new Date(first.observed_at).toISOString(),
    clinicTimeZone,
    opening: { YER: first.opening_yer, SAR: first.opening_sar, USD: first.opening_usd },
    aggregates,
  }, range);
}
