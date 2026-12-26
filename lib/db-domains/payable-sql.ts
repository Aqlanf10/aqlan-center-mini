
/**
 * (P0-2) المكافئ المخصوم من الالتزام بعملته لسند صرفٍ مرتبط — تعبير SQL واحد.
 *
 * السند الحديث يحمل لقطته (payable_settled_minor) فتُقرأ كما هي. والسند القديم بلا
 * لقطة (قبل 0013، أو أُدرج بـSQL مباشر) يُقرأ بقاعدة البذر نفسها حرفيًّا — فالرقم
 * واحدٌ قبل البذر وبعده.
 */
export function settledOnPayableSql(e: string, p: string): string {
  return `COALESCE(${e}.payable_settled_minor, CASE
    WHEN ${p}.currency = ${e}.currency THEN ${e}.amount_minor
    WHEN ${p}.currency = ${e}.base_currency THEN ${e}.base_amount_minor
    ELSE ROUND(${e}.base_amount_minor::numeric / NULLIF(${p}.exchange_rate, 0)
               * (CASE ${p}.currency WHEN 'YER' THEN 1 ELSE 100 END))::bigint
  END)`;
}

/** Optional report cutoff; parameter placeholders are bound by the caller. */
export interface PayableSqlCutoff { timeZoneParam: `$${number}`; dateParam: `$${number}` }
function payableCutoffSql(alias: string, cutoff?: PayableSqlCutoff): string {
  return cutoff ? ` AND (${alias}.created_at AT TIME ZONE ${cutoff.timeZoneParam})::date <= ${cutoff.dateParam}::date` : "";
}

/**
 * (P0-2) مجموع ما سُدّد من التزامٍ بعملته: سنداته المرتبطة به مباشرةً + ما وُزّع
 * عليه من سندات التسوية المجمّعة (expense_payable_allocations). الإبطالات بالسالب.
 */
export function payableSettledTotalSql(p: string, cutoff?: PayableSqlCutoff): string {
  return `(COALESCE((SELECT SUM(${settledOnPayableSql("se", p)}) FROM expenses se WHERE se.payable_id = ${p}.id${payableCutoffSql("se", cutoff)}), 0)
    + COALESCE((SELECT SUM(sa.settled_minor) FROM expense_payable_allocations sa WHERE sa.payable_id = ${p}.id${payableCutoffSql("sa", cutoff)}), 0))`;
}

/**
 * (FIA-1) قيمة الالتزام الفعلية بعملته: مبلغه الأصلي + تصحيحاته الإلحاقية. التصحيحات للرصيد
 * الافتتاحي وحده (payable_adjustments) — والتزام التشغيل بلا تصحيحات فقيمته مبلغه.
 */
export function payableAmountSql(p: string, cutoff?: PayableSqlCutoff): string {
  return `(${p}.amount_minor + COALESCE((SELECT SUM(pa.delta_minor) FROM payable_adjustments pa WHERE pa.payable_id = ${p}.id${payableCutoffSql("pa", cutoff)}), 0))`;
}

/** (FIA-1) مكافئ الالتزام الأساسي الفعلي: مكافئه المسجَّل + تصحيحاته بسعره الأصلي نفسه. */
export function payableBaseAmountSql(p: string): string {
  return `(${p}.base_amount_minor + COALESCE((SELECT ROUND(SUM(pa.delta_minor)::numeric * ${p}.exchange_rate
      / (CASE ${p}.currency WHEN 'YER' THEN 1 ELSE 100 END))::bigint FROM payable_adjustments pa WHERE pa.payable_id = ${p}.id), 0))`;
}

/** (FIA-1) مكافئ الأرصدة المقدَّمة السابقة (غير الملغاة) لجهةٍ — يُطرح من مستحقّها. */
export function partyAdvancesBaseSql(partyRef: string): string {
  return `COALESCE((SELECT SUM(o.base_amount_minor) FROM party_opening_advances o
      WHERE o.party_id = ${partyRef} AND o.voided_at IS NULL), 0)`;
}

